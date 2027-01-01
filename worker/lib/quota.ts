// Storage used by a company = its builds + the space held by uploads in progress (upload_reservations).
import type { Env } from '../env'
import { ApiError } from './errors'
import { STORAGE_PER_COMPANY, STORAGE_TOTAL, UPLOAD_TTL } from './limits'

// A held upload outlives its URL a little, so a finalize at the last moment doesn't lose its file.
const GRACE = 10 * 60

const BUILDS_OF_COMPANY =
  '(SELECT COALESCE(SUM(b.size), 0) FROM builds b JOIN apps a ON a.id = b.app_id WHERE a.company_id = ?2)'

export async function storageUsed(env: Env, companyId: string, now = Date.now()) {
  const row = await env.DB.prepare(
    `SELECT ${BUILDS_OF_COMPANY} + (SELECT COALESCE(SUM(size), 0) FROM upload_reservations
       WHERE company_id = ?2 AND expires_at > ?1) AS used`,
  )
    .bind(now, companyId)
    .first<{ used: number }>()
  return row!.used
}

/** Drops expired uploads: first the file, then the hold, so the space is only freed once the file is gone. */
export async function releaseExpired(env: Env, now = Date.now()) {
  const { results } = await env.DB.prepare(
    'SELECT id, r2_key FROM upload_reservations WHERE expires_at <= ? LIMIT 100',
  )
    .bind(now)
    .all<{ id: string; r2_key: string }>()
  if (!results.length) return
  await env.BUILDS.delete(results.map((r) => r.r2_key))
  await env.DB.batch(results.map((r) => releaseStatement(env.DB, r.id)))
}

export const releaseStatement = (db: D1Database, uploadId: string) =>
  db.prepare('DELETE FROM upload_reservations WHERE id = ?').bind(uploadId)

/** Holds `size` bytes for an upload, or refuses. One statement, so two uploads can't both take the last space. */
export async function reserveStorage(env: Env, id: string, companyId: string, size: number, key: string) {
  const now = Date.now()
  await releaseExpired(env, now)
  const { meta } = await env.DB.prepare(
    `INSERT INTO upload_reservations (id, company_id, size, r2_key, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5
     WHERE ${BUILDS_OF_COMPANY}
         + (SELECT COALESCE(SUM(size), 0) FROM upload_reservations WHERE company_id = ?2) + ?3 <= ?6
       AND (SELECT COALESCE(SUM(size), 0) FROM builds)
         + (SELECT COALESCE(SUM(size), 0) FROM upload_reservations) + ?3 <= ?7`,
  )
    .bind(id, companyId, size, key, now + (UPLOAD_TTL + GRACE) * 1000, STORAGE_PER_COMPANY, STORAGE_TOTAL)
    .run()
  if (meta.changes) return
  if ((await storageUsed(env, companyId, now)) + size > STORAGE_PER_COMPANY) {
    throw new ApiError(
      409,
      'storage_full',
      `This upload would go over your company's ${STORAGE_PER_COMPANY / 1024 ** 3} GB of storage. Delete old builds and try again.`,
    )
  }
  throw new ApiError(
    409,
    'service_storage_full',
    'TestFlare is out of storage space. Please try again later.',
  )
}
