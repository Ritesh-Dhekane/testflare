import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { ApkError, MAX_APK_BYTES, readApkInfo } from '../../shared/apk'
import { CHANNELS, type Channel } from '../../shared/channels'
import { requireActor } from '../lib/actor'
import { auditStatement } from '../lib/audit'
import { prepareBuildEmails } from '../lib/buildEmails'
import { ApiError } from '../lib/errors'
import { clientIp, readJson } from '../lib/http'
import { UPLOAD_TTL } from '../lib/limits'
import { releaseStatement, reserveStorage } from '../lib/quota'
import { rateLimit } from '../lib/rateLimit'
import { buildKey, r2Reader } from '../lib/storage'
import { tokenAllowsApp } from '../lib/tokens'
import * as v from '../lib/validate'

export const TAGS = ['Bug fixes', 'Security update', 'New feature', 'Performance']

// Upload routes for the dashboard and for CI. The flow: start -> PUT the file -> finalize.
export const builds = new Hono<AppEnv>()
builds.use(requireActor)

interface Pending {
  appId: string
  companyId: string
  size: number
  key: string
}

/** The caller's app by slug or id. A token limited to one app can't see or touch any other. */
async function callerApp(c: Context<AppEnv>, ref: string) {
  const actor = c.get('actor')
  const app = await c.env.DB.prepare(
    'SELECT id, package_name, keep_builds, archived_at FROM apps WHERE (slug = ?1 OR id = ?1) AND company_id = ?2',
  )
    .bind(ref, actor.companyId)
    .first<{ id: string; package_name: string; keep_builds: number; archived_at: number | null }>()
  if (!app) throw new ApiError(404, 'not_found', 'App not found.')
  if (!tokenAllowsApp(actor.appScope, app.id)) {
    throw new ApiError(403, 'token_scope', 'This access token is limited to a different app.')
  }
  return app
}

async function pending(c: Context<AppEnv>) {
  const raw = await c.env.KV.get(`upload:${c.req.param('id')}`)
  const p = raw ? (JSON.parse(raw) as Pending) : null
  const actor = c.get('actor')
  // Same company and the token's app scope again, so an upload id alone is never enough.
  if (!p || p.companyId !== actor.companyId || !tokenAllowsApp(actor.appScope, p.appId)) {
    throw uploadNotFound()
  }
  // KV can still return a finished upload for a while. D1 is current: a published file is never written
  // again or removed by a repeated PUT or finalize.
  if (await published(c)) throw alreadyFinalized()
  // No held space (rejected, failed or expired) means no more writing, even if KV still has the upload.
  if (
    !(await c.env.DB.prepare('SELECT 1 FROM upload_reservations WHERE id = ?')
      .bind(c.req.param('id'))
      .first())
  ) {
    throw uploadNotFound()
  }
  return p
}

const uploadNotFound = () =>
  new ApiError(404, 'upload_not_found', 'Upload not found or expired. Start a new upload.')

const published = (c: Context<AppEnv>) =>
  c.env.DB.prepare('SELECT 1 FROM builds WHERE id = ?').bind(c.req.param('id')).first()
const alreadyFinalized = () => new ApiError(409, 'already_finalized', 'This upload is already finished.')

/** Runs after the response on Workers; where there is no execution context (tests), waits for it. */
function inBackground(c: Context<AppEnv>, work: Promise<unknown>) {
  try {
    c.executionCtx.waitUntil(work)
  } catch {
    return work
  }
}

const invalidChannel = () => new ApiError(400, 'invalid_channel', 'Channel is dev, qa or release.')
const isChannel = (value: unknown): value is Channel => CHANNELS.includes(value as Channel)

builds.get('/apps/:app/builds', async (c) => {
  const app = await callerApp(c, c.req.param('app'))
  const channel = c.req.query('channel')
  if (channel !== undefined && !isChannel(channel)) throw invalidChannel()
  const { results } = await c.env.DB.prepare(
    `SELECT b.id, b.version_name AS versionName, b.version_code AS versionCode, b.min_sdk AS minSdk,
            b.target_sdk AS targetSdk, b.size, b.notes, b.tags, b.channel, b.source, b.created_at AS createdAt,
            COALESCE(e.wanted - e.reserved, 0) AS notEmailed
     FROM builds b LEFT JOIN build_emails e ON e.build_id = b.id
     WHERE b.app_id = ?1 AND b.status = 'ready' AND (?2 IS NULL OR b.channel = ?2) ORDER BY b.created_at DESC`,
  )
    .bind(app.id, channel ?? null)
    .all<{ tags: string | null }>()
  return c.json({ builds: results.map((b) => ({ ...b, tags: b.tags ? JSON.parse(b.tags) : [] })) })
})

builds.post('/apps/:app/builds/:id/delete', async (c) => {
  const app = await callerApp(c, c.req.param('app'))
  const actor = c.get('actor')
  const id = c.req.param('id')
  const build = await c.env.DB.prepare(
    'SELECT r2_key, version_name AS versionName, version_code AS versionCode FROM builds WHERE id = ? AND app_id = ?',
  )
    .bind(id, app.id)
    .first<{ r2_key: string; versionName: string; versionCode: number }>()
  if (!build) throw new ApiError(404, 'not_found', 'Build not found.')
  await c.env.BUILDS.delete(build.r2_key)
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM builds WHERE id = ?').bind(id),
    auditStatement(c.env.DB, {
      action: 'build.delete',
      companyId: actor.companyId,
      userId: actor.userId,
      detail: { app: app.id, versionName: build.versionName, versionCode: build.versionCode },
      ip: clientIp(c),
    }),
  ])
  return c.json({ ok: true })
})

// 1. Start: says how big the file is and gets the URL to send it to.
builds.post('/apps/:app/builds', async (c) => {
  const body = await readJson(c)
  const app = await callerApp(c, c.req.param('app'))
  if (app.archived_at) throw new ApiError(409, 'app_archived', 'This app is archived. Restore it to upload.')
  const actor = c.get('actor')
  await rateLimit(c.env.KV, `upload:${actor.companyId}`, 60, 60 * 60)
  const size = body.size
  if (!Number.isInteger(size) || (size as number) < 1 || (size as number) > MAX_APK_BYTES) {
    throw new ApiError(
      400,
      'invalid_size',
      `Send the file size in bytes (1 to ${MAX_APK_BYTES}, that is ${MAX_APK_BYTES / 1024 / 1024} MB).`,
    )
  }
  const id = crypto.randomUUID()
  const p: Pending = {
    appId: app.id,
    companyId: actor.companyId,
    size: size as number,
    key: buildKey(actor.companyId, app.id, id),
  }
  await reserveStorage(c.env, id, actor.companyId, p.size, p.key) // refuses before any file is sent
  await c.env.KV.put(`upload:${id}`, JSON.stringify(p), { expirationTtl: UPLOAD_TTL })
  return c.json(
    {
      uploadId: id,
      uploadUrl: `${new URL(c.req.url).origin}/api/v1/uploads/${id}`,
      method: 'PUT',
      maxBytes: MAX_APK_BYTES,
      expiresInSeconds: UPLOAD_TTL,
    },
    201,
  )
})

// 2. The file itself, as the raw request body, exactly the size announced in step 1.
builds.put('/uploads/:id', async (c) => {
  const p = await pending(c).catch(async (err) => {
    await c.req.raw.body?.pipeTo(new WritableStream()).catch(() => {})
    throw err
  })
  const length = Number(c.req.header('Content-Length'))
  if (!c.req.raw.body || length !== p.size) {
    // Discard the unread body (without buffering it) so it can't break the next request on the connection.
    await c.req.raw.body?.pipeTo(new WritableStream()).catch(() => {})
    throw new ApiError(400, 'size_mismatch', `Send exactly ${p.size} bytes with a Content-Length header.`)
  }
  try {
    await c.env.BUILDS.put(p.key, c.req.raw.body, {
      httpMetadata: { contentType: 'application/vnd.android.package-archive' },
    })
  } catch (err) {
    await releaseStatement(c.env.DB, c.req.param('id')).run()
    throw err
  }
  return c.json({ ok: true })
})

// 3. Finalize: reads the APK's details, checks them and records the build.
builds.post('/uploads/:id/finalize', async (c) => {
  const body = await readJson(c)
  const p = await pending(c)
  const actor = c.get('actor')
  const notes = body.notes ? v.text(body.notes, 'notes', { max: 2000 }) : null
  const tags = body.tags === undefined ? [] : body.tags
  if (!Array.isArray(tags) || tags.some((t) => !TAGS.includes(t as string))) {
    throw new ApiError(400, 'invalid_tags', `Tags can be: ${TAGS.join(', ')}.`)
  }
  const channel = body.channel === undefined ? 'release' : body.channel
  if (!isChannel(channel)) throw invalidChannel()

  const db = c.env.DB
  const head = await c.env.BUILDS.head(p.key)
  if (!head)
    throw new ApiError(
      409,
      'not_uploaded',
      'The file has not been uploaded yet. PUT it to the upload URL first.',
    )
  const reject = async (status: 409 | 422, code: string, message: string) => {
    await c.env.BUILDS.delete(p.key)
    await c.env.KV.delete(`upload:${c.req.param('id')}`)
    await releaseStatement(db, c.req.param('id')).run()
    return new ApiError(status, code, message)
  }
  if (head.size !== p.size || head.size > MAX_APK_BYTES) {
    throw await reject(422, 'size_mismatch', 'The uploaded file does not match the announced size.')
  }
  let info
  try {
    info = await readApkInfo(r2Reader(c.env.BUILDS, p.key, head.size))
  } catch (err) {
    if (err instanceof ApkError) throw await reject(422, 'invalid_apk', err.message)
    throw err
  }
  const app = await db
    .prepare('SELECT package_name, keep_builds FROM apps WHERE id = ?')
    .bind(p.appId)
    .first<{ package_name: string; keep_builds: number }>()
  if (!app) throw await reject(422, 'invalid_apk', 'App not found.')
  if (info.packageName !== app.package_name) {
    throw await reject(
      422,
      'package_mismatch',
      `The APK is ${info.packageName}, but this app is ${app.package_name}.`,
    )
  }
  if (
    await db
      .prepare('SELECT 1 FROM builds WHERE app_id = ? AND version_code = ?')
      .bind(p.appId, info.versionCode)
      .first()
  ) {
    throw await reject(409, 'version_exists', `Version code ${info.versionCode} was already uploaded.`)
  }

  const id = c.req.param('id')
  const source = actor.userId ? 'web' : c.req.header('X-TestFlare-Client') === 'cli' ? 'cli' : 'api'
  const now = Date.now()
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO builds (id, app_id, version_name, version_code, min_sdk, target_sdk, size, r2_key, notes, tags, channel,
             source, status, uploaded_by_user, uploaded_by_token, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?)`,
        )
        .bind(
          id,
          p.appId,
          info.versionName,
          info.versionCode,
          info.minSdk,
          info.targetSdk,
          head.size,
          p.key,
          notes,
          JSON.stringify(tags),
          channel,
          source,
          actor.userId,
          actor.tokenId,
          now,
        ),
      releaseStatement(db, id), // the build row counts the space from here
      auditStatement(db, {
        action: 'build.upload',
        companyId: actor.companyId,
        userId: actor.userId,
        detail: { id, appId: p.appId, versionCode: info.versionCode, tokenId: actor.tokenId },
        ip: clientIp(c),
      }),
    ])
  } catch (err) {
    // Two uploads of the same version racing each other: the unique (app, versionCode) key decides.
    if (String(err).includes('UNIQUE')) {
      // The same upload finalized twice at once: the file now belongs to the published build.
      if (await published(c)) throw alreadyFinalized()
      throw await reject(409, 'version_exists', `Version code ${info.versionCode} was already uploaded.`)
    }
    throw err
  }
  await c.env.KV.delete(`upload:${id}`)

  // Keep only the newest `keep_builds` builds of the app.
  const { results: old } = await db
    .prepare(
      'SELECT id, r2_key FROM builds WHERE app_id = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?',
    )
    .bind(p.appId, app.keep_builds)
    .all<{ id: string; r2_key: string }>()
  if (old.length) {
    await c.env.BUILDS.delete(old.map((o) => o.r2_key))
    await db.batch(old.map((o) => db.prepare('DELETE FROM builds WHERE id = ?').bind(o.id)))
  }

  // Mail trouble must never fail an upload. The allowance is taken now, the sending happens after the reply.
  try {
    const send = await prepareBuildEmails(c.env, {
      id,
      appId: p.appId,
      companyId: actor.companyId,
      versionName: info.versionName,
      versionCode: info.versionCode,
      notes,
      origin: new URL(c.req.url).origin,
    })
    if (send) await inBackground(c, send().catch(console.error))
  } catch (err) {
    console.error(err)
  }

  return c.json({ id, ...info, size: head.size, notes, tags, channel, source }, 201)
})
