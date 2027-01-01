import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { auditStatement } from '../lib/audit'
import { ApiError } from '../lib/errors'
import { clientIp, readJson } from '../lib/http'
import { sendInvite } from '../lib/invites'
import { STORAGE_PER_COMPANY } from '../lib/limits'
import { storageUsed } from '../lib/quota'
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
  return (await adminMembership(c)).company_id
}

async function adminMembership(c: Context<AppEnv>) {
  const m = await c.env.DB.prepare(
    'SELECT company_id, role FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1',
  )
    .bind(c.get('user').id)
    .first<{ company_id: string; role: string }>()
  if (!m) throw new ApiError(404, 'no_company', 'You are not part of a company.')
  if (m.role === 'member')
    throw new ApiError(403, 'forbidden', 'Only the company owner or an admin can do this.')
  return m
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

company.post('/members/remove', async (c) => {
  const body = await readJson(c)
  const { company_id: companyId, role } = await adminMembership(c)
  const email = v.email(body.email)
  const db = c.env.DB
  const target = await db
    .prepare(
      'SELECT u.id, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = ? AND u.email = ?',
    )
    .bind(companyId, email)
    .first<{ id: string; role: string }>()
  if (!target) throw new ApiError(404, 'not_found', 'This person is not in your company.')
  if (target.id === c.get('user').id) {
    throw new ApiError(400, 'cannot_remove_self', 'You cannot remove yourself.')
  }
  if (target.role === 'owner') throw new ApiError(403, 'forbidden', 'The owner cannot be removed.')
  if (target.role === 'admin' && role !== 'owner') {
    throw new ApiError(403, 'forbidden', 'Only the owner can remove an admin.')
  }
  await db.batch([
    db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').bind(companyId, target.id),
    // Access tokens they made stop working too: they could still upload with a token they copied.
    db
      .prepare(
        'UPDATE api_tokens SET revoked_at = ? WHERE company_id = ? AND created_by = ? AND revoked_at IS NULL',
      )
      .bind(Date.now(), companyId, target.id),
    auditStatement(db, {
      action: 'team.remove',
      companyId,
      userId: c.get('user').id,
      detail: { email },
      ip: clientIp(c),
    }),
  ])
  return c.json({ ok: true })
})

const AUDIT_PAGE = 50
// Nothing secret is stored in audit details today; this keeps it that way if a later entry adds one.
const SECRET_KEY = /token$|^code$|secret|password|hash/i

function auditDetail(text: string | null): unknown {
  if (!text) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed).filter(([k]) => !SECRET_KEY.test(k)))
    }
    return parsed
  } catch {
    return null
  }
}

// The company's activity log, newest first, 50 per page. `before` is the id to continue from.
company.get('/audit', async (c) => {
  const companyId = await admin(c)
  const filter = c.req.query('action')
  if (filter !== undefined && !/^[a-z_.]{1,30}$/.test(filter)) {
    throw new ApiError(400, 'invalid_filter', 'Unknown activity filter.')
  }
  const beforeText = c.req.query('before')
  const before = beforeText === undefined ? Number.MAX_SAFE_INTEGER : Number(beforeText)
  if (!Number.isInteger(before) || before < 1) {
    throw new ApiError(400, 'invalid_before', 'Invalid page position.')
  }
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.action, a.detail, a.ip, a.at, u.email AS userEmail
     FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
     WHERE a.company_id = ? AND a.id < ? AND (? IS NULL OR a.action LIKE ? ESCAPE '\\')
     ORDER BY a.id DESC LIMIT ?`,
  )
    .bind(
      companyId,
      before,
      filter ?? null,
      filter === undefined ? null : `${filter.replace(/_/g, '\\_')}%`,
      AUDIT_PAGE,
    )
    .all<{
      id: number
      action: string
      detail: string | null
      ip: string | null
      at: number
      userEmail: string | null
    }>()
  const entries = results.map((r) => ({ ...r, detail: auditDetail(r.detail) }))
  return c.json({ entries, next: entries.length === AUDIT_PAGE ? entries[entries.length - 1].id : null })
})

async function companyInfo(c: Context<AppEnv>) {
  const m = await c.env.DB.prepare(
    `SELECT c.id, c.name, c.slug, m.role FROM memberships m JOIN companies c ON c.id = m.company_id
     WHERE m.user_id = ? ORDER BY m.created_at LIMIT 1`,
  )
    .bind(c.get('user').id)
    .first<{ id: string; name: string; slug: string; role: string }>()
  if (!m) throw new ApiError(404, 'no_company', 'You are not part of a company.')
  return m
}

// Any member of the company may see how full it is.
company.get('/storage', async (c) => {
  const { id } = await companyInfo(c)
  return c.json({ used: await storageUsed(c.env, id), limit: STORAGE_PER_COMPANY })
})

company.get('/settings', async (c) => {
  const info = await companyInfo(c)
  if (info.role === 'member') {
    throw new ApiError(403, 'forbidden', 'Only the company owner or an admin can do this.')
  }
  const sub = await c.env.DB.prepare(
    'SELECT starts_at, ends_at FROM subscriptions WHERE company_id = ? ORDER BY ends_at DESC LIMIT 1',
  )
    .bind(info.id)
    .first<{ starts_at: number; ends_at: number }>()
  return c.json({ name: info.name, slug: info.slug, role: info.role, subscription: subscriptionState(sub) })
})

// Renaming is for the owner only; the slug (and so every install link) stays as it is.
company.post('/settings', async (c) => {
  const body = await readJson(c)
  const info = await companyInfo(c)
  if (info.role !== 'owner') throw new ApiError(403, 'forbidden', 'Only the company owner can do this.')
  const name = v.text(body.name, 'company name', { min: 2, max: 60 })
  const db = c.env.DB
  await db.batch([
    db.prepare('UPDATE companies SET name = ? WHERE id = ?').bind(name, info.id),
    auditStatement(db, {
      action: 'company.rename',
      companyId: info.id,
      userId: c.get('user').id,
      detail: { from: info.name, to: name },
      ip: clientIp(c),
    }),
  ])
  return c.json({ name })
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
