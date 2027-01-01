import type { Env } from '../env'
import { releaseExpired } from './quota'

const ORPHAN_AGE_MS = 2 * 60 * 60 * 1000 // upload URLs live 1 hour, so anything older than 2 is abandoned
const MAX_LISTED = 5000

/**
 * Daily housekeeping: drops expired sessions and verification codes, and build files in R2 that no build
 * row points to (an upload that was started but never finalized).
 * shortcut: looks at the first 5000 objects per run, enough for the MVP; keep a list cursor in KV beyond that.
 */
export async function cleanup(env: Env, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM email_verifications WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM password_resets WHERE expires_at < ?').bind(now),
  ])
  await releaseExpired(env, now)
  let cursor: string | undefined
  let seen = 0
  do {
    const page = await env.BUILDS.list({ prefix: 'builds/', cursor, limit: 100 }) // D1 allows 100 bound values per query
    const old = page.objects.filter((o) => now - o.uploaded.getTime() > ORPHAN_AGE_MS)
    if (old.length) {
      const marks = old.map(() => '?').join(',')
      const { results } = await env.DB.prepare(`SELECT r2_key FROM builds WHERE r2_key IN (${marks})`)
        .bind(...old.map((o) => o.key))
        .all<{ r2_key: string }>()
      const used = new Set(results.map((r) => r.r2_key))
      const orphans = old.map((o) => o.key).filter((k) => !used.has(k))
      if (orphans.length) await env.BUILDS.delete(orphans)
    }
    seen += page.objects.length
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor && seen < MAX_LISTED)
}
