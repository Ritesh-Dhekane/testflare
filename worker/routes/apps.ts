import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { androidVersion } from '../../shared/android'
import { CHANNELS } from '../../shared/channels'
import { auditStatement } from '../lib/audit'
import { ApiError } from '../lib/errors'
import { clientIp, readJson } from '../lib/http'
import { createInstallLink, linkAllowsApp } from '../lib/installLinks'
import { sendInvite } from '../lib/invites'
import { parseRange } from '../lib/range'
import { rateLimit } from '../lib/rateLimit'
import { currentUser, requireUser, requireVerified } from '../lib/session'
import * as v from '../lib/validate'

export const ICON_MAX_BYTES = 512 * 1024

// Android package names: dot-separated segments, each starting with a letter, at least two segments.
const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/

/** Reads the type from the file's first bytes (never from the client's header), so only real images are stored. */
export function sniffImage(b: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const at = (i: number, s: string) => [...s].every((ch, k) => b[i + k] === ch.charCodeAt(0))
  if (b[0] === 0x89 && at(1, 'PNG')) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp'
  return null
}

const COLUMNS = `id, name, slug, package_name AS packageName, description, visibility, keep_builds AS keepBuilds,
  email_builds AS emailBuilds,
  icon_key IS NOT NULL AS hasIcon, archived_at AS archivedAt, created_at AS createdAt`

async function member(c: Context<AppEnv>) {
  const m = await c.env.DB.prepare(
    'SELECT company_id, role FROM memberships WHERE user_id = ? ORDER BY created_at LIMIT 1',
  )
    .bind(c.get('user').id)
    .first<{ company_id: string; role: string }>()
  if (!m) throw new ApiError(404, 'no_company', 'You are not part of a company.')
  return { companyId: m.company_id, canManage: m.role !== 'member' }
}

async function manager(c: Context<AppEnv>) {
  const m = await member(c)
  if (!m.canManage)
    throw new ApiError(403, 'forbidden', 'Only the company owner or an admin can manage apps.')
  return m.companyId
}

async function ownApp(c: Context<AppEnv>, companyId: string) {
  const row = await c.env.DB.prepare(
    'SELECT id, icon_key, archived_at FROM apps WHERE id = ? AND company_id = ?',
  )
    .bind(c.req.param('id'), companyId)
    .first<{ id: string; icon_key: string | null; archived_at: number | null }>()
  if (!row) throw new ApiError(404, 'not_found', 'App not found.')
  return row
}

function visibility(value: unknown) {
  if (value !== 'public' && value !== 'testers') {
    throw new ApiError(400, 'invalid_visibility', 'Visibility must be public or testers.')
  }
  return value
}

function keepBuilds(value: unknown) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 100) {
    throw new ApiError(400, 'invalid_keep_builds', 'Keep between 1 and 100 builds.')
  }
  return n
}

// Dashboard side: the company's apps.
export const apps = new Hono<AppEnv>()
apps.use(requireUser, requireVerified)

apps.get('/', async (c) => {
  const { companyId } = await member(c)
  const { results } = await c.env.DB.prepare(
    `SELECT ${COLUMNS} FROM apps WHERE company_id = ? ORDER BY created_at DESC`,
  )
    .bind(companyId)
    .all()
  return c.json({ apps: results })
})

apps.post('/', async (c) => {
  const body = await readJson(c)
  const companyId = await manager(c)
  const name = v.text(body.name, 'name', { max: 60 })
  const packageName = typeof body.packageName === 'string' ? body.packageName.trim() : ''
  if (packageName.length > 150 || !PACKAGE.test(packageName)) {
    throw new ApiError(400, 'invalid_package', 'Enter an Android package name, for example com.acme.app.')
  }
  const description = body.description ? v.text(body.description, 'description', { max: 300 }) : null
  const vis = visibility(body.visibility ?? 'public')
  await rateLimit(c.env.KV, `app-create:${companyId}`, 30, 60 * 60)
  const db = c.env.DB
  if (
    await db
      .prepare('SELECT 1 FROM apps WHERE company_id = ? AND package_name = ?')
      .bind(companyId, packageName)
      .first()
  ) {
    throw new ApiError(409, 'package_taken', 'This package name already has an app.')
  }
  // The slug is the public URL and never changes. A taken slug gets a random suffix.
  let slug = v.slugify(name)
  if (await db.prepare('SELECT 1 FROM apps WHERE slug = ?').bind(slug).first()) {
    slug = `${slug.slice(0, 33)}-${crypto.randomUUID().slice(0, 6)}`
  }
  const id = crypto.randomUUID()
  await db.batch([
    db
      .prepare(
        'INSERT INTO apps (id, company_id, name, slug, package_name, description, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(id, companyId, name, slug, packageName, description, vis, Date.now()),
    auditStatement(db, {
      action: 'app.create',
      companyId,
      userId: c.get('user').id,
      detail: { id, slug },
      ip: clientIp(c),
    }),
  ])
  return c.json({ id, slug }, 201)
})

// Name, description, visibility and the number of builds kept. The package name and slug stay fixed.
apps.post('/:id', async (c) => {
  const body = await readJson(c)
  const companyId = await manager(c)
  const app = await ownApp(c, companyId)
  const name = v.text(body.name, 'name', { max: 60 })
  const description = body.description ? v.text(body.description, 'description', { max: 300 }) : null
  const vis = visibility(body.visibility)
  // Left out = unchanged.
  if (body.emailBuilds !== undefined && typeof body.emailBuilds !== 'boolean') {
    throw new ApiError(400, 'invalid_email_builds', 'Email testers is on or off.')
  }
  const emailBuilds = body.emailBuilds === undefined ? null : Number(body.emailBuilds)
  await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE apps SET name = ?, description = ?, visibility = ?, keep_builds = ?, email_builds = COALESCE(?, email_builds) WHERE id = ?',
    ).bind(name, description, vis, keepBuilds(body.keepBuilds), emailBuilds, app.id),
    auditStatement(c.env.DB, {
      action: 'app.update',
      companyId,
      userId: c.get('user').id,
      detail: { id: app.id, visibility: vis },
      ip: clientIp(c),
    }),
  ])
  return c.json({ ok: true })
})

for (const [path, archived] of [
  ['archive', true],
  ['unarchive', false],
] as const) {
  apps.post(`/:id/${path}`, async (c) => {
    await readJson(c)
    const companyId = await manager(c)
    const app = await ownApp(c, companyId)
    await c.env.DB.prepare('UPDATE apps SET archived_at = ? WHERE id = ?')
      .bind(archived ? Date.now() : null, app.id)
      .run()
    await auditStatement(c.env.DB, {
      action: archived ? 'app.archive' : 'app.unarchive',
      companyId,
      userId: c.get('user').id,
      detail: { id: app.id },
      ip: clientIp(c),
    }).run()
    return c.json({ ok: true })
  })
}

// Testers of a testers-only app, by email. Access is granted when that (verified) email signs in, so the
// invitation is just a link to the app page; removing the row removes access at once.
apps.get('/:id/testers', async (c) => {
  const app = await ownApp(c, await manager(c))
  const { results } = await c.env.DB.prepare(
    'SELECT email, invited_at AS invitedAt, accepted_at AS acceptedAt FROM testers WHERE app_id = ? ORDER BY invited_at DESC',
  )
    .bind(app.id)
    .all()
  return c.json({ testers: results })
})

apps.post('/:id/testers', async (c) => {
  const body = await readJson(c)
  const companyId = await manager(c)
  const app = await ownApp(c, companyId)
  const email = v.email(body.email)
  await rateLimit(c.env.KV, `invite:${companyId}`, 50, 60 * 60)
  const db = c.env.DB
  const info = await db
    .prepare('SELECT name, slug FROM apps WHERE id = ?')
    .bind(app.id)
    .first<{ name: string; slug: string }>()
  await db.batch([
    db
      .prepare(
        'INSERT INTO testers (app_id, email, invited_by, invited_at) VALUES (?, ?, ?, ?) ON CONFLICT (app_id, email) DO UPDATE SET invited_at = excluded.invited_at',
      )
      .bind(app.id, email, c.get('user').id, Date.now()),
    auditStatement(db, {
      action: 'tester.invite',
      companyId,
      userId: c.get('user').id,
      detail: { appId: app.id, email },
      ip: clientIp(c),
    }),
  ])
  await sendInvite(c.env, email, `test ${info!.name}`, `${new URL(c.req.url).origin}/a/${info!.slug}`)
  return c.json({ ok: true }, 201)
})

apps.post('/:id/testers/remove', async (c) => {
  const body = await readJson(c)
  const companyId = await manager(c)
  const app = await ownApp(c, companyId)
  const email = v.email(body.email)
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM testers WHERE app_id = ? AND email = ?').bind(app.id, email),
    auditStatement(c.env.DB, {
      action: 'tester.remove',
      companyId,
      userId: c.get('user').id,
      detail: { appId: app.id, email },
      ip: clientIp(c),
    }),
  ])
  return c.json({ ok: true })
})

// A signed, time-limited link to a testers-only app. The token only appears in this response.
apps.post('/:id/links', async (c) => {
  const body = await readJson(c)
  const companyId = await manager(c)
  const app = await ownApp(c, companyId)
  const hours = Number(body.hours ?? 24)
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
    throw new ApiError(400, 'invalid_hours', 'Choose between 1 and 168 hours.')
  }
  await rateLimit(c.env.KV, `link:${companyId}`, 30, 60 * 60)
  const info = await c.env.DB.prepare('SELECT slug FROM apps WHERE id = ?')
    .bind(app.id)
    .first<{ slug: string }>()
  const { token, expiresAt } = await createInstallLink(c.env.KV, app.id, hours)
  await auditStatement(c.env.DB, {
    action: 'link.create',
    companyId,
    userId: c.get('user').id,
    detail: { appId: app.id, hours },
    ip: clientIp(c),
  }).run()
  return c.json({ path: `/a/${info!.slug}?k=${token}`, expiresAt }, 201)
})

// The icon is sent as the raw image (PNG, JPEG or WebP, up to 512 KB) and kept in R2.
apps.put('/:id/icon', async (c) => {
  const companyId = await manager(c)
  const app = await ownApp(c, companyId)
  await rateLimit(c.env.KV, `icon:${companyId}`, 30, 60 * 60)
  // Refuse by the announced size before buffering anything, and discard the unread body.
  if (!(Number(c.req.header('Content-Length')) <= ICON_MAX_BYTES)) {
    await c.req.raw.body?.pipeTo(new WritableStream()).catch(() => {})
    throw new ApiError(400, 'invalid_icon', 'Use a PNG, JPEG or WebP image up to 512 KB.')
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer())
  const type = sniffImage(bytes)
  if (!type || bytes.length > ICON_MAX_BYTES) {
    throw new ApiError(400, 'invalid_icon', 'Use a PNG, JPEG or WebP image up to 512 KB.')
  }
  const key = `icons/${companyId}/${app.id}`
  await c.env.BUILDS.put(key, bytes, { httpMetadata: { contentType: type } })
  await c.env.DB.prepare('UPDATE apps SET icon_key = ? WHERE id = ?').bind(key, app.id).run()
  return c.json({ ok: true })
})

// Public side: what the install page needs. A "testers" app is only visible to its company's members and
// invited testers (signed in); everyone else gets the same 404 as for an app that doesn't exist.
export const publicApps = new Hono<AppEnv>()

async function visibleApp(c: Context<AppEnv>) {
  const app = await c.env.DB.prepare(
    `SELECT id, company_id, name, slug, package_name AS packageName, description, visibility, icon_key
     FROM apps WHERE slug = ? AND archived_at IS NULL`,
  )
    .bind(c.req.param('slug'))
    .first<{
      id: string
      company_id: string
      name: string
      slug: string
      packageName: string
      description: string | null
      visibility: string
      icon_key: string | null
    }>()
  const notFound = new ApiError(404, 'not_found', 'App not found.')
  if (!app) throw notFound
  // A valid, unexpired link for this app opens it without signing in. Anything else falls through.
  const link = c.req.query('k') ?? c.req.header('X-Install-Key')
  if (app.visibility === 'testers' && !(await linkAllowsApp(c.env.KV, link, app.id))) {
    const user = await currentUser(c)
    const allowed =
      user?.emailVerified &&
      (await c.env.DB.prepare(
        `SELECT 1 FROM memberships WHERE user_id = ?1 AND company_id = ?2
         UNION SELECT 1 FROM testers WHERE app_id = ?3 AND email = ?4`,
      )
        .bind(user.id, app.company_id, app.id, user.email)
        .first())
    if (!allowed) throw notFound
    // First visit by an invited tester: record that the invitation was used.
    await c.env.DB.prepare(
      'UPDATE testers SET user_id = ?, accepted_at = ? WHERE app_id = ? AND email = ? AND accepted_at IS NULL',
    )
      .bind(user.id, Date.now(), app.id, user.email)
      .run()
  }
  return app
}

publicApps.get('/:slug', async (c) => {
  const app = await visibleApp(c)
  const { results } = await c.env.DB.prepare(
    `SELECT b.id, b.version_name AS versionName, b.version_code AS versionCode, b.min_sdk AS minSdk, b.size,
            b.notes, b.tags, b.channel, b.created_at AS createdAt,
            (SELECT COUNT(*) FROM downloads d WHERE d.build_id = b.id) AS downloads
     FROM builds b WHERE b.app_id = ? AND b.status = 'ready' ORDER BY b.created_at DESC, b.rowid DESC`,
  )
    .bind(app.id)
    .all<{ minSdk: number | null; tags: string | null; channel: string }>()
  // Counts over every ready build, so the page can show tabs; the page does the filtering.
  const channels: Record<string, number> = Object.fromEntries(CHANNELS.map((ch) => [ch, 0]))
  for (const b of results) channels[b.channel] = (channels[b.channel] ?? 0) + 1
  return c.json({
    name: app.name,
    slug: app.slug,
    packageName: app.packageName,
    description: app.description,
    visibility: app.visibility,
    hasIcon: app.icon_key !== null,
    channels,
    builds: results.map((b) => ({
      ...b,
      androidVersion: androidVersion(b.minSdk),
      tags: b.tags ? JSON.parse(b.tags) : [],
    })),
  })
})

// The install file. The app's visibility check runs on every request (no link to leak), then the build is
// streamed from R2 through the Worker. shortcut: no short-lived presigned R2 URL (needs an R2 S3 key);
// switch to one when those credentials exist, the access check above stays the same.
publicApps.get('/:slug/download/:buildId', async (c) => {
  const app = await visibleApp(c)
  await rateLimit(c.env.KV, `download:${clientIp(c)}`, 60, 60 * 60)
  const build = await c.env.DB.prepare(
    "SELECT id, r2_key, version_name FROM builds WHERE id = ? AND app_id = ? AND status = 'ready'",
  )
    .bind(c.req.param('buildId'), app.id)
    .first<{ id: string; r2_key: string; version_name: string }>()
  const head = build ? await c.env.BUILDS.head(build.r2_key) : null
  if (!build || !head) throw new ApiError(404, 'not_found', 'Build not found.')
  const range = parseRange(c.req.header('Range'), head.size)
  if (range === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } })
  }
  const object = await c.env.BUILDS.get(
    build.r2_key,
    range ? { range: { offset: range.start, length: range.end - range.start + 1 } } : undefined,
  )
  if (!object) throw new ApiError(404, 'not_found', 'Build not found.')
  // A resumed download (Range from a later byte) is the same download, so it isn't counted again.
  if (!range || range.start === 0) {
    await c.env.DB.prepare('INSERT INTO downloads (build_id, at, country) VALUES (?, ?, ?)')
      .bind(build.id, Date.now(), (c.req.raw as { cf?: { country?: string } }).cf?.country ?? null)
      .run()
  }
  return new Response(object.body, {
    status: range ? 206 : 200,
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(range ? range.end - range.start + 1 : head.size),
      ...(range && { 'Content-Range': `bytes ${range.start}-${range.end}/${head.size}` }),
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `attachment; filename="${app.slug}-${build.version_name.replace(/[^\w.-]/g, '_')}.apk"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  })
})

publicApps.get('/:slug/icon', async (c) => {
  const app = await visibleApp(c)
  const object = app.icon_key ? await c.env.BUILDS.get(app.icon_key) : null
  if (!object) throw new ApiError(404, 'not_found', 'App has no icon.')
  return new Response(object.body, {
    headers: {
      // Type was checked from the bytes on upload; nosniff stops a browser second-guessing it.
      'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': app.visibility === 'public' ? 'public, max-age=300' : 'private, no-store',
    },
  })
})
