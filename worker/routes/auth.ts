import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { auditStatement } from '../lib/audit'
import { DUMMY_HASH, hashPassword, verifyPassword } from '../lib/crypto'
import { verifyGoogleCredential } from '../lib/google'
import { ApiError } from '../lib/errors'
import { clientIp, readJson } from '../lib/http'
import { rateLimit } from '../lib/rateLimit'
import { endSession, requireUser, startSession } from '../lib/session'
import { subscriptionState } from '../lib/subscription'
import { passesTurnstile } from '../lib/turnstile'
import { resetPassword, sendPasswordReset } from '../lib/passwordReset'
import { sendVerification, verifyCode, verifyLink } from '../lib/verification'
import * as v from '../lib/validate'

export const auth = new Hono<AppEnv>()

async function uniqueSlug(db: D1Database, name: string) {
  const base = v.slugify(name)
  for (let i = 0; i < 20; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`
    if (!(await db.prepare('SELECT 1 FROM companies WHERE slug = ?').bind(slug).first())) return slug
  }
  return `${base}-${crypto.randomUUID().slice(0, 8)}`
}

// Sign up: creates the user, their company (they are its owner) and a session.
auth.post('/signup', async (c) => {
  const ip = clientIp(c)
  await rateLimit(c.env.KV, `signup:${ip}`, 10, 60 * 60)
  const body = await readJson(c)
  const email = v.email(body.email)
  const password = v.password(body.password)
  const name = v.text(body.name, 'name', { max: 80 })
  const companyName = v.text(body.companyName, 'company name', { min: 2, max: 60 })
  if (!(await passesTurnstile(body.turnstileToken, c.env.TURNSTILE_SECRET, ip))) {
    throw new ApiError(400, 'bot_check_failed', 'Please complete the security check and try again.')
  }

  const db = c.env.DB
  if (await db.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) {
    throw new ApiError(409, 'email_taken', 'An account with this email already exists. Sign in instead.')
  }
  const now = Date.now()
  const userId = crypto.randomUUID()
  const companyId = crypto.randomUUID()
  await db.batch([
    db
      .prepare('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(userId, email, name, await hashPassword(password), now),
    db
      .prepare('INSERT INTO companies (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
      .bind(companyId, companyName, await uniqueSlug(db, companyName), now),
    db
      .prepare("INSERT INTO memberships (company_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)")
      .bind(companyId, userId, now),
    auditStatement(db, { action: 'user.signup', companyId, userId, ip }),
  ])
  await startSession(c, userId)
  // A failed email must not fail sign-up: the verify screen has a resend button.
  await sendVerification(c, { id: userId, email }).catch((err) => console.error(err))
  return c.json({ ok: true }, 201)
})

// Google sign-in: the browser sends the ID token from Google Identity Services. Same email = same
// account. The email still has to be confirmed with the code or link (decided), so a new or linked
// account that was not verified before stays unverified.
auth.post('/google', async (c) => {
  const ip = clientIp(c)
  await rateLimit(c.env.KV, `google:${ip}`, 20, 15 * 60)
  const body = await readJson(c)
  const g = await verifyGoogleCredential(body.credential, c.env.GOOGLE_CLIENT_ID)
  const db = c.env.DB
  const existing = await db
    .prepare('SELECT id, google_sub, email_verified_at FROM users WHERE google_sub = ? OR email = ?')
    .bind(g.sub, g.email)
    .first<{ id: string; google_sub: string | null; email_verified_at: number | null }>()
  let userId: string
  if (existing) {
    if (existing.google_sub && existing.google_sub !== g.sub) {
      throw new ApiError(409, 'google_mismatch', 'This email is linked to a different Google account.')
    }
    userId = existing.id
    if (!existing.google_sub) {
      // Linking to an account nobody has proven the email of: drop its password, so whoever pre-registered
      // this address with a password of their own cannot keep access.
      await db
        .prepare(
          'UPDATE users SET google_sub = ?, password_hash = CASE WHEN email_verified_at IS NULL THEN NULL ELSE password_hash END WHERE id = ?',
        )
        .bind(g.sub, userId)
        .run()
      // Its sessions go too: whoever pre-registered the address must be signed out.
      if (existing.email_verified_at === null) {
        await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run()
      }
    }
    await auditStatement(db, { action: 'user.google_login', userId, ip }).run()
  } else {
    const now = Date.now()
    userId = crypto.randomUUID()
    const companyId = crypto.randomUUID()
    const companyName = `${g.name ?? g.email.split('@')[0]}'s team`.slice(0, 60)
    await db.batch([
      db
        .prepare('INSERT INTO users (id, email, name, google_sub, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(userId, g.email, g.name, g.sub, now),
      db
        .prepare('INSERT INTO companies (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
        .bind(companyId, companyName, await uniqueSlug(db, companyName), now),
      db
        .prepare("INSERT INTO memberships (company_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)")
        .bind(companyId, userId, now),
      auditStatement(db, { action: 'user.signup', companyId, userId, ip }),
    ])
  }
  await startSession(c, userId)
  if (!existing?.email_verified_at) {
    await sendVerification(c, { id: userId, email: g.email }).catch((err) => console.error(err))
  }
  return c.json({ ok: true }, existing ? 200 : 201)
})

auth.post('/login', async (c) => {
  const ip = clientIp(c)
  const body = await readJson(c)
  const email = v.email(body.email)
  await rateLimit(c.env.KV, `login:${ip}:${email}`, 10, 15 * 60)
  // Per address as well, so rotating IPs doesn't allow unlimited guesses at one account.
  await rateLimit(c.env.KV, `login-email:${email}`, 30, 60 * 60)
  if (!(await passesTurnstile(body.turnstileToken, c.env.TURNSTILE_SECRET, ip))) {
    throw new ApiError(400, 'bot_check_failed', 'Please complete the security check and try again.')
  }
  const user = await c.env.DB.prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string; password_hash: string | null }>()
  // Always hash once, even with no such account, so response time doesn't reveal which emails exist.
  const ok =
    typeof body.password === 'string' &&
    (await verifyPassword(body.password, user?.password_hash || DUMMY_HASH)) &&
    !!user?.password_hash
  if (!user || !ok) {
    await auditStatement(c.env.DB, { action: 'user.login_failed', userId: user?.id, ip }).run()
    throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.')
  }
  await auditStatement(c.env.DB, { action: 'user.login', userId: user.id, ip }).run()
  await startSession(c, user.id)
  return c.json({ ok: true })
})

// Forgot password: always answers the same, whether or not the address has an account.
auth.post('/forgot', async (c) => {
  const ip = clientIp(c)
  await rateLimit(c.env.KV, `forgot:${ip}`, 10, 60 * 60)
  const body = await readJson(c)
  const email = v.email(body.email)
  await rateLimit(c.env.KV, `forgot-email:${email}`, 3, 60 * 60)
  await sendPasswordReset(c, email, ip).catch((err) => console.error(err))
  return c.json({ ok: true })
})

auth.post('/reset', async (c) => {
  const ip = clientIp(c)
  await rateLimit(c.env.KV, `reset:${ip}`, 20, 15 * 60)
  const body = await readJson(c)
  const password = v.password(body.password)
  await resetPassword(c.env.DB, body.token, password, ip)
  return c.json({ ok: true })
})

auth.post('/logout', async (c) => {
  await endSession(c)
  return c.json({ ok: true })
})

// Who is signed in, their company and its access period.
auth.get('/me', requireUser, async (c) => {
  const user = c.get('user')
  const company = await c.env.DB.prepare(
    `SELECT c.id, c.name, c.slug, m.role FROM memberships m JOIN companies c ON c.id = m.company_id
     WHERE m.user_id = ? ORDER BY m.created_at LIMIT 1`,
  )
    .bind(user.id)
    .first<{ id: string; name: string; slug: string; role: string }>()
  const subscription = company
    ? await c.env.DB.prepare(
        'SELECT starts_at, ends_at FROM subscriptions WHERE company_id = ? ORDER BY ends_at DESC LIMIT 1',
      )
        .bind(company.id)
        .first<{ starts_at: number; ends_at: number }>()
    : null
  return c.json({ user, company, subscription: subscriptionState(subscription) })
})

// Email verification: a 6-digit code typed in, or the link from the same email.
auth.post('/verify/send', requireUser, async (c) => {
  const user = c.get('user')
  if (user.emailVerified) return c.json({ ok: true })
  await rateLimit(c.env.KV, `verify-send:${user.id}`, 10, 60 * 60)
  await readJson(c)
  await sendVerification(c, user)
  return c.json({ ok: true })
})

auth.post('/verify/code', requireUser, async (c) => {
  const user = c.get('user')
  const body = await readJson(c)
  if (!user.emailVerified) await verifyCode(c.env.DB, user.id, body.code)
  return c.json({ ok: true })
})

auth.post('/verify/link', requireUser, async (c) => {
  await rateLimit(c.env.KV, `verify-link:${clientIp(c)}`, 20, 15 * 60)
  const body = await readJson(c)
  await verifyLink(c.env.DB, c.get('user').id, body.token)
  return c.json({ ok: true })
})
