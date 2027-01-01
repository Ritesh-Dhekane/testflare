import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { randomToken, sha256 } from './crypto'
import { sendEmail } from './email'
import { ApiError } from './errors'

export const CODE_TTL_MS = 15 * 60 * 1000
export const RESEND_COOLDOWN_MS = 60 * 1000
export const MAX_ATTEMPTS = 5

const codeHash = (userId: string, code: string) => sha256(`${userId}:${code}`)

/** A uniformly random 6-digit code. */
export function newCode(): string {
  const max = 4_294_000_000 // largest multiple of 1,000,000 below 2^32, so the modulo has no bias
  const n = new Uint32Array(1)
  do crypto.getRandomValues(n)
  while (n[0] >= max)
  return String(n[0] % 1_000_000).padStart(6, '0')
}

/** Why a verification row can't be used any more, or null when it still can. */
export function rowProblem(row: { expires_at: number; attempts: number }, now: number) {
  if (row.expires_at <= now) return 'This code has expired. Request a new one.'
  if (row.attempts >= MAX_ATTEMPTS) return 'Too many wrong attempts. Request a new code.'
  return null
}

/** Emails a fresh code and link to the user, replacing any earlier ones. Enforces the resend cooldown. */
export async function sendVerification(c: Context<AppEnv>, user: { id: string; email: string }) {
  const db = c.env.DB
  const now = Date.now()
  const last = await db
    .prepare('SELECT MAX(created_at) AS at FROM email_verifications WHERE user_id = ?')
    .bind(user.id)
    .first<{ at: number | null }>()
  if (last?.at && now - last.at < RESEND_COOLDOWN_MS) {
    throw new ApiError(429, 'resend_cooldown', 'Please wait a minute before requesting another code.')
  }
  const code = newCode()
  const token = randomToken()
  await db.batch([
    db.prepare('DELETE FROM email_verifications WHERE user_id = ?').bind(user.id),
    db
      .prepare(
        'INSERT INTO email_verifications (id, user_id, code_hash, link_token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        await codeHash(user.id, code),
        await sha256(token),
        now + CODE_TTL_MS,
        now,
      ),
  ])
  const link = `${new URL(c.req.url).origin}/verify?token=${token}`
  await sendEmail(
    c.env,
    user.email,
    `${code} is your TestFlare verification code`,
    `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto">
<h2>Verify your email</h2>
<p>Enter this code in TestFlare:</p>
<p style="font-size:32px;letter-spacing:6px;font-weight:700">${code}</p>
<p>Or <a href="${link}">verify with one click</a> in the browser where you signed up. Both expire in 15 minutes. If you did not sign up, ignore this email.</p>
<p style="color:#666;font-size:13px">If you didn't create a TestFlare account, ignore this email.</p></div>`,
    `Your TestFlare verification code is ${code}.\nOr open ${link}\nBoth expire in 15 minutes. If you did not sign up, ignore this email.`,
  )
}

async function markVerified(db: D1Database, userId: string) {
  await db.batch([
    db
      .prepare('UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL')
      .bind(Date.now(), userId),
    db.prepare('DELETE FROM email_verifications WHERE user_id = ?').bind(userId),
  ])
}

/** Checks the 6-digit code typed by a signed-in user. */
export async function verifyCode(db: D1Database, userId: string, code: unknown) {
  const row = await db
    .prepare('SELECT id, code_hash, attempts, expires_at FROM email_verifications WHERE user_id = ?')
    .bind(userId)
    .first<{ id: string; code_hash: string; attempts: number; expires_at: number }>()
  if (!row) throw new ApiError(400, 'no_code', 'No code was sent. Request a new one.')
  const problem = rowProblem(row, Date.now())
  if (problem) throw new ApiError(400, 'code_unusable', problem)
  if (typeof code !== 'string' || !/^\d{6}$/.test(code) || (await codeHash(userId, code)) !== row.code_hash) {
    await db.prepare('UPDATE email_verifications SET attempts = attempts + 1 WHERE id = ?').bind(row.id).run()
    throw new ApiError(400, 'wrong_code', 'That code is not right.')
  }
  await markVerified(db, userId)
}

/**
 * Checks the token from the emailed link. Only for the signed-in owner of the account: a link that worked
 * for anyone would let a person sign up with someone else's address and have them confirm it by one click.
 */
export async function verifyLink(db: D1Database, userId: string, token: unknown) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) {
    throw new ApiError(400, 'invalid_link', 'This verification link is not valid.')
  }
  const row = await db
    .prepare('SELECT user_id, attempts, expires_at FROM email_verifications WHERE link_token_hash = ?')
    .bind(await sha256(token))
    .first<{ user_id: string; attempts: number; expires_at: number }>()
  if (!row || row.user_id !== userId)
    throw new ApiError(400, 'invalid_link', 'This verification link is not valid or was already used.')
  if (row.expires_at <= Date.now())
    throw new ApiError(400, 'code_unusable', 'This link has expired. Request a new one.')
  await markVerified(db, userId)
}
