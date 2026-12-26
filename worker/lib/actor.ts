import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../env'
import { ApiError } from './errors'
import { requireUser, requireVerified } from './session'
import { requireToken } from './tokens'

// For upload routes: either an access token (Authorization: Bearer, CI and CLI) or a signed-in member of
// the company (dashboard). Both need the company's access period to be running.
export const requireActor = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.header('Authorization')) {
    return requireToken(c, async () => {
      const t = c.get('token')
      c.set('actor', { companyId: t.companyId, userId: null, tokenId: t.id, appScope: t.appId })
      await next()
    })
  }
  return requireUser(c, async () => {
    await requireVerified(c, async () => {
      const db = c.env.DB
      const now = Date.now()
      const row = await db
        .prepare(
          `SELECT m.company_id, m.role, (SELECT MAX(ends_at) FROM subscriptions s WHERE s.company_id = m.company_id AND s.starts_at <= ?1) AS ends
           FROM memberships m WHERE m.user_id = ?2 ORDER BY m.created_at LIMIT 1`,
        )
        .bind(now, c.get('user').id)
        .first<{ company_id: string; role: string; ends: number | null }>()
      if (!row) throw new ApiError(404, 'no_company', 'You are not part of a company.')
      // Least privilege until the owner decides otherwise: plain members can't put builds in front of testers.
      if (row.role === 'member')
        throw new ApiError(403, 'forbidden', 'Only owners and admins can upload builds.')
      if (!row.ends || row.ends <= now) {
        throw new ApiError(403, 'access_ended', "Your company's access period has ended.")
      }
      c.set('actor', { companyId: row.company_id, userId: c.get('user').id, tokenId: null, appScope: null })
      await next()
    })
  })
})
