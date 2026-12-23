import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { auditStatement } from '../lib/audit'
import { ApiError } from '../lib/errors'
import { clientIp, readJson } from '../lib/http'
import { rateLimit } from '../lib/rateLimit'
import { requireUser, requireVerified } from '../lib/session'
import { newToken, requireToken, tokenExpiry } from '../lib/tokens'
import * as v from '../lib/validate'

// Dashboard side: owners and admins manage the company's tokens.
export const tokens = new Hono<AppEnv>()
tokens.use(requireUser, requireVerified)

async function adminMembership(c: { env: AppEnv['Bindings']; get: (k: 'user') => { id: string } }) {
  const m = await c.env.DB.prepare(
    'SELECT company_id, role FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1',
  )
    .bind(c.get('user').id)
    .first<{ company_id: string; role: string }>()
  if (!m) throw new ApiError(404, 'no_company', 'You are not part of a company.')
  if (m.role === 'member')
    throw new ApiError(403, 'forbidden', 'Only the company owner or an admin can manage tokens.')
  return m.company_id
}

tokens.get('/', async (c) => {
  const companyId = await adminMembership(c)
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.prefix, t.app_id AS appId, a.name AS appName, t.expires_at AS expiresAt,
            t.last_used_at AS lastUsedAt, t.revoked_at AS revokedAt, t.created_at AS createdAt
     FROM api_tokens t LEFT JOIN apps a ON a.id = t.app_id
     WHERE t.company_id = ? ORDER BY t.created_at DESC`,
  )
    .bind(companyId)
    .all()
  return c.json({ tokens: results })
})

tokens.post('/', async (c) => {
  const body = await readJson(c)
  const companyId = await adminMembership(c)
  const name = v.text(body.name, 'name', { max: 60 })
  await rateLimit(c.env.KV, `token-create:${companyId}`, 30, 60 * 60)
  const db = c.env.DB
  const now = Date.now()
  const access = await db
    .prepare('SELECT MAX(ends_at) AS ends FROM subscriptions WHERE company_id = ? AND starts_at <= ?')
    .bind(companyId, now)
    .first<{ ends: number | null }>()
  if (!access?.ends || access.ends <= now) {
    throw new ApiError(403, 'no_access', 'Start your 7-day access before creating tokens.')
  }
  let appId: string | null = null
  if (body.appId) {
    const app = await db
      .prepare('SELECT id FROM apps WHERE id = ? AND company_id = ?')
      .bind(body.appId, companyId)
      .first<{ id: string }>()
    if (!app) throw new ApiError(400, 'invalid_app', 'Choose one of your apps, or all apps.')
    appId = app.id
  }
  const expiresAt = tokenExpiry(now, body.expiresInDays, access.ends)
  const { token, prefix, hash } = await newToken()
  const id = crypto.randomUUID()
  await db.batch([
    db
      .prepare(
        'INSERT INTO api_tokens (id, company_id, name, prefix, token_hash, app_id, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(id, companyId, name, prefix, hash, appId, expiresAt, c.get('user').id, now),
    auditStatement(db, {
      action: 'token.create',
      companyId,
      userId: c.get('user').id,
      detail: { id, name, appId },
      ip: clientIp(c),
    }),
  ])
  // The only time the full token is returned.
  return c.json({ id, token, prefix, expiresAt }, 201)
})

tokens.post('/:id/revoke', async (c) => {
  await readJson(c)
  const companyId = await adminMembership(c)
  const id = c.req.param('id')
  const res = await c.env.DB.prepare(
    'UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND company_id = ? AND revoked_at IS NULL',
  )
    .bind(Date.now(), id, companyId)
    .run()
  if (!res.meta.changes) throw new ApiError(404, 'not_found', 'Token not found.')
  await auditStatement(c.env.DB, {
    action: 'token.revoke',
    companyId,
    userId: c.get('user').id,
    detail: { id },
    ip: clientIp(c),
  }).run()
  return c.json({ ok: true })
})

// For CI: confirms a token works and says what it may do. Upload routes use the same requireToken.
export const tokenCheck = new Hono<AppEnv>()
tokenCheck.get('/', requireToken, (c) => c.json({ ok: true, scope: c.get('token').appId ?? 'all' }))
