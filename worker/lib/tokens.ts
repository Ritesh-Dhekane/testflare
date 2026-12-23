import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../env'
import { randomToken, sha256 } from './crypto'
import { ApiError } from './errors'

// Access tokens (like IAM keys) for CI, the CLI and scripts. The full token is shown once; only its
// SHA-256 is stored. The prefix makes a leaked token recognisable (and scannable by secret scanners).
export const TOKEN_PREFIX = 'tf_live_'
const SHOWN_CHARS = 12 // stored to recognise a token in the list

export async function newToken() {
  const token = TOKEN_PREFIX + randomToken(24)
  return { token, prefix: token.slice(0, SHOWN_CHARS), hash: await sha256(token) }
}

/** A token never outlives the company's access period. */
export function tokenExpiry(now: number, requestedDays: unknown, accessEndsAt: number): number {
  const days = Number(requestedDays)
  if (requestedDays === undefined || requestedDays === null || requestedDays === '') return accessEndsAt
  if (!Number.isFinite(days) || days < 1 || days > 365) {
    throw new ApiError(400, 'invalid_expiry', 'Choose an expiry between 1 and 365 days.')
  }
  return Math.min(now + days * 24 * 60 * 60 * 1000, accessEndsAt)
}

export function bearer(header: string | undefined): string | null {
  const m = header?.match(/^Bearer\s+(\S+)$/i)
  return m && m[1].startsWith(TOKEN_PREFIX) ? m[1] : null
}

/** Whether a token created for `scopeAppId` (null = all apps) may act on `appId`. */
export const tokenAllowsApp = (scopeAppId: string | null, appId: string) =>
  scopeAppId === null || scopeAppId === appId

// For upload and other token-authenticated routes: checks hash, revocation, expiry and that the
// company's access period is still running, then records last use.
export const requireToken = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearer(c.req.header('Authorization'))
  const denied = () => new ApiError(401, 'invalid_token', 'The access token is missing, revoked or expired.')
  if (!token) throw denied()
  const now = Date.now()
  const db = c.env.DB
  const row = await db
    .prepare(
      `SELECT t.id, t.company_id, t.app_id,
        (SELECT MAX(ends_at) FROM subscriptions s WHERE s.company_id = t.company_id AND s.starts_at <= ?1) AS access_ends
       FROM api_tokens t WHERE t.token_hash = ?2 AND t.revoked_at IS NULL AND t.expires_at > ?1`,
    )
    .bind(now, await sha256(token))
    .first<{ id: string; company_id: string; app_id: string | null; access_ends: number | null }>()
  if (!row) throw denied()
  if (!row.access_ends || row.access_ends <= now) {
    throw new ApiError(403, 'access_ended', "Your company's access period has ended.")
  }
  await db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').bind(now, row.id).run()
  c.set('token', { id: row.id, companyId: row.company_id, appId: row.app_id })
  await next()
})
