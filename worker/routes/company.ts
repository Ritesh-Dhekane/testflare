import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { auditStatement } from '../lib/audit'
import { ApiError } from '../lib/errors'
import { clientIp, readJson } from '../lib/http'
import { sendInvite } from '../lib/invites'
import { rateLimit } from '../lib/rateLimit'
import * as v from '../lib/validate'
import { requireUser, requireVerified } from '../lib/session'
import { subscriptionState, trialPeriod } from '../lib/subscription'

export const company = new Hono<AppEnv>()
company.use(requireUser, requireVerified)

// Starts the company's 7-day access period. Owners and admins only; once per company for now.
company.post('/subscription/start', async (c) => {
  await readJson(c)
  const user = c.get('user')
  const db = c.env.DB
  const membership = await db
    .prepare('SELECT company_id, role FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1')
    .bind(user.id)
    .first<{ company_id: string; role: string }>()
  if (!membership) throw new ApiError(404, 'no_company', 'You are not part of a company.')
  if (membership.role === 'member') {
    throw new ApiError(403, 'forbidden', 'Only the company owner or an admin can start access.')
  }
  if (
    await db.prepare('SELECT 1 FROM subscriptions WHERE company_id = ?').bind(membership.company_id).first()
  ) {
    throw new ApiError(409, 'already_started', 'Your 7-day access has already been used.')
  }
  const now = Date.now()
  const period = trialPeriod(now)
  await db.batch([
    db
      .prepare(
        "INSERT INTO subscriptions (id, company_id, plan, starts_at, ends_at, created_at) VALUES (?, ?, 'trial', ?, ?, ?)",
      )
      .bind(crypto.randomUUID(), membership.company_id, period.startsAt, period.endsAt, now),
    auditStatement(db, {
      action: 'subscription.start',
      companyId: membership.company_id,
      userId: user.id,
      ip: clientIp(c),
    }),
  ])
  return c.json(
    { subscription: subscriptionState({ starts_at: period.startsAt, ends_at: period.endsAt }, now) },
    201,
  )
})

// Teammates: owners and admins invite by email; the invited person joins by signing in with that address.
async function admin(c: Context<AppEnv>) {
  const m = await c.env.DB.prepare(
    'SELECT company_id, role FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1',
  )
    .bind(c.get('user').id)
    .first<{ company_id: string; role: string }>()
  if (!m) throw new ApiError(404, 'no_company', 'You are not part of a company.')
  if (m.role === 'member')
    throw new ApiError(403, 'forbidden', 'Only the company owner or an admin can do this.')
  return m.company_id
}

company.get('/team', async (c) => {
  const companyId = await admin(c)
  const db = c.env.DB
  const [members, invites] = await db.batch([
    db
      .prepare(
        'SELECT u.email, u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = ? ORDER BY m.created_at',
      )
      .bind(companyId),
    db
      .prepare(
        'SELECT email, role, invited_at AS invitedAt FROM company_invites WHERE company_id = ? ORDER BY invited_at DESC',
      )
      .bind(companyId),
  ])
  return c.json({ members: members.results, invites: invites.results })
})

company.post('/invites', async (c) => {
  const body = await readJson(c)
  const companyId = await admin(c)
  const email = v.email(body.email)
  if (body.role !== 'admin' && body.role !== 'member') {
    throw new ApiError(400, 'invalid_role', 'Role must be admin or member.')
  }
  await rateLimit(c.env.KV, `invite:${companyId}`, 50, 60 * 60)
  const db = c.env.DB
  if (
    await db
      .prepare(
        'SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = ? AND u.email = ?',
      )
      .bind(companyId, email)
      .first()
  ) {
    throw new ApiError(409, 'already_member', 'This person is already in your company.')
  }
  const name = (await db
    .prepare('SELECT name FROM companies WHERE id = ?')
    .bind(companyId)
    .first<{ name: string }>())!.name
  await db.batch([
    db
      .prepare(
        'INSERT INTO company_invites (company_id, email, role, invited_by, invited_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (company_id, email) DO UPDATE SET role = excluded.role, invited_at = excluded.invited_at',
      )
      .bind(companyId, email, body.role, c.get('user').id, Date.now()),
    auditStatement(db, {
      action: 'team.invite',
      companyId,
      userId: c.get('user').id,
      detail: { email, role: body.role },
      ip: clientIp(c),
    }),
  ])
  await sendInvite(c.env, email, `join ${name}`, `${new URL(c.req.url).origin}/join`)
  return c.json({ ok: true }, 201)
})

company.post('/invites/revoke', async (c) => {
  const body = await readJson(c)
  const companyId = await admin(c)
  await c.env.DB.prepare('DELETE FROM company_invites WHERE company_id = ? AND email = ?')
    .bind(companyId, v.email(body.email))
    .run()
  return c.json({ ok: true })
})

// The signed-in, verified user joins every company that invited their email. The invitation is
// matched on the verified address only, so a link alone gives nothing to anyone else.
// shortcut: users have one active company (the oldest membership), so a joined company is stored as the
// oldest and becomes the active one; switching between companies comes with a later task.
company.post('/invites/accept', async (c) => {
  await readJson(c)
  const user = c.get('user')
  const db = c.env.DB
  const { results } = await db
    .prepare('SELECT company_id, role FROM company_invites WHERE email = ?')
    .bind(user.email)
    .all<{ company_id: string; role: string }>()
  if (!results.length) throw new ApiError(404, 'no_invite', 'There is no invitation for your email address.')
  await db.batch(
    results.flatMap((i) => [
      db
        .prepare(
          'INSERT OR IGNORE INTO memberships (company_id, user_id, role, created_at) VALUES (?, ?, ?, 0)',
        )
        .bind(i.company_id, user.id, i.role),
      db
        .prepare('DELETE FROM company_invites WHERE company_id = ? AND email = ?')
        .bind(i.company_id, user.email),
      auditStatement(db, { action: 'team.join', companyId: i.company_id, userId: user.id, ip: clientIp(c) }),
    ]),
  )
  return c.json({ joined: results.length })
})
