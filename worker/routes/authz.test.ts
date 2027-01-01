// Authorization tests against the real Worker app with local (simulated) D1, KV and R2.
/// <reference types="vite/client" />
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { app } from '../index'
import { cleanup } from '../lib/cleanup'
import { sha256 } from '../lib/crypto'
import { newToken } from '../lib/tokens'
import type { Env } from '../env'

let env: Env
let dispose: () => Promise<void>
const ORIGIN = 'http://localhost'
const DAY = 86_400_000
const cookies: Record<string, string> = {}
const ids: Record<string, string> = {}

async function user(name: string, company: string, role: string, verified = true) {
  const id = `u-${name}`
  const token = `session-${name}`
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO users (id, email, name, email_verified_at, created_at) VALUES (?,?,?,?,1)',
    ).bind(id, `${name}@x.test`, name, verified ? 1 : null),
    env.DB.prepare('INSERT INTO memberships (company_id, user_id, role, created_at) VALUES (?,?,?,1)').bind(
      company,
      id,
      role,
    ),
    env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,1)').bind(
      await sha256(token),
      id,
      Date.now() + DAY,
    ),
  ])
  cookies[name] = `__Host-tf_session=${token}`
}

async function token(company: string, appId: string | null, extra: { revoked?: boolean } = {}) {
  const t = await newToken()
  await env.DB.prepare(
    'INSERT INTO api_tokens (id, company_id, name, prefix, token_hash, app_id, expires_at, revoked_at, created_at) VALUES (?,?,?,?,?,?,?,?,1)',
  )
    .bind(
      crypto.randomUUID(),
      company,
      't',
      t.prefix,
      t.hash,
      appId,
      Date.now() + DAY,
      extra.revoked ? 1 : null,
    )
    .run()
  return t.token
}

function call(
  method: string,
  path: string,
  as?: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const h: Record<string, string> = { ...headers }
  if (as)
    h[as.startsWith('tf_live_') ? 'Authorization' : 'Cookie'] = as.startsWith('tf_live_')
      ? `Bearer ${as}`
      : cookies[as]
  if (body !== undefined) h['Content-Type'] = 'application/json'
  return app.fetch(
    new Request(`${ORIGIN}/api${path}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  )
}
const code = async (r: Response) => ((await r.json()) as { error?: string }).error

beforeAll(async () => {
  const proxy = await getPlatformProxy<Env>({ configPath: 'wrangler.jsonc', persist: false })
  env = { ...proxy.env, TURNSTILE_SECRET: 'test-secret' } // not in .dev.vars on GitHub
  dispose = proxy.dispose
  const files = import.meta.glob<string>('../../migrations/*.sql', {
    query: '?raw',
    import: 'default',
    eager: true,
  })
  for (const file of Object.keys(files).sort()) {
    const sql = files[file].replace(/--.*$/gm, '')
    for (const stmt of sql
      .split(';')
      .map((x) => x.trim())
      .filter(Boolean))
      await env.DB.prepare(stmt).run()
  }
  const now = Date.now()
  for (const c of ['A', 'B', 'C']) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO companies (id, name, slug, created_at) VALUES (?,?,?,1)').bind(
        c,
        c,
        c.toLowerCase(),
      ),
      env.DB.prepare(
        "INSERT INTO subscriptions (id, company_id, plan, starts_at, ends_at, created_at) VALUES (?,?,'trial',?,?,1)",
      ).bind(`s${c}`, c, now - DAY, c === 'C' ? now - 1000 : now + DAY),
    ])
  }
  await user('ownerA', 'A', 'owner')
  await user('memberA', 'A', 'member')
  await user('adminB', 'B', 'admin')
  await user('unverifiedA', 'A', 'admin', false)
  const addApp = (id: string, company: string, vis: string, pkg: string) =>
    env.DB.prepare(
      'INSERT INTO apps (id, company_id, name, slug, package_name, visibility, created_at) VALUES (?,?,?,?,?,?,1)',
    )
      .bind(id, company, id, id, pkg, vis)
      .run()
  await addApp('app1', 'A', 'public', 'com.a.one')
  await addApp('app2', 'A', 'public', 'com.a.two')
  await addApp('secret', 'A', 'testers', 'com.a.secret')
  await env.DB.prepare(
    "INSERT INTO builds (id, app_id, version_name, version_code, size, r2_key, source, status, created_at) VALUES ('b1','secret','1',1,3,'builds/A/secret/b1.apk','web','ready',1)",
  ).run()
  await env.BUILDS.put('builds/A/secret/b1.apk', new Uint8Array([1, 2, 3]))
  await env.DB.prepare(
    "INSERT INTO testers (app_id, email, invited_at) VALUES ('secret','ownerA@x.test',1)",
  ).run()
  ids.tokenApp1 = await token('A', 'app1')
  ids.tokenAll = await token('A', null)
  ids.tokenRevoked = await token('A', null, { revoked: true })
  ids.tokenB = await token('B', null)
  ids.tokenC = await token('C', null) // company C's access period is over
}, 60_000)
afterAll(() => dispose())

describe('sessions and roles', () => {
  it('needs a session', async () => {
    expect(await code(await call('GET', '/apps'))).toBe('unauthenticated')
    expect((await call('GET', '/auth/me')).status).toBe(401)
  })
  it('needs a verified email', async () => {
    expect(await code(await call('GET', '/apps', 'unverifiedA'))).toBe('email_unverified')
  })
  it('keeps managing to owners and admins', async () => {
    expect((await call('GET', '/apps', 'memberA')).status).toBe(200)
    expect(await code(await call('POST', '/apps', 'memberA', { name: 'x', packageName: 'com.x.y' }))).toBe(
      'forbidden',
    )
    expect(await code(await call('GET', '/tokens', 'memberA'))).toBe('forbidden')
    expect(await code(await call('GET', '/company/team', 'memberA'))).toBe('forbidden')
    expect(
      await code(await call('POST', '/company/invites', 'memberA', { email: 'a@b.co', role: 'admin' })),
    ).toBe('forbidden')
    expect((await call('GET', '/tokens', 'ownerA')).status).toBe(200)
  })
  it('keeps dashboard uploads to owners and admins', async () => {
    expect(await code(await call('POST', '/v1/apps/app1/builds', 'memberA', { size: 10 }))).toBe('forbidden')
    expect((await call('POST', '/v1/apps/app1/builds', 'ownerA', { size: 10 })).status).toBe(201)
  })
  it('answers a wrong password and an unknown email alike', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ success: true })) // the Turnstile check
    const wrong = await call('POST', '/auth/login', undefined, {
      email: 'ownera@x.test',
      password: 'nope-nope-nope',
      turnstileToken: 't',
    })
    const unknown = await call('POST', '/auth/login', undefined, {
      email: 'ghost@x.test',
      password: 'nope-nope-nope',
      turnstileToken: 't',
    })
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(await wrong.json()).toEqual(await unknown.json())
  })
})

describe('company scope', () => {
  it("never reaches another company's app, testers or tokens", async () => {
    expect(
      (await call('POST', '/apps/app1', 'adminB', { name: 'hijack', visibility: 'public', keepBuilds: 5 }))
        .status,
    ).toBe(404)
    expect((await call('POST', '/apps/app1/archive', 'adminB', {})).status).toBe(404)
    expect((await call('GET', '/apps/secret/testers', 'adminB')).status).toBe(404)
    expect(
      (await call('POST', '/apps/secret/testers/remove', 'adminB', { email: 'ownerA@x.test' })).status,
    ).toBe(404)
    expect((await call('PUT', '/apps/app1/icon', 'adminB', undefined)).status).toBe(404)
    const list = (await (await call('GET', '/apps', 'adminB')).json()) as { apps: unknown[] }
    expect(list.apps).toHaveLength(0)
    const row = await env.DB.prepare("SELECT visibility, archived_at FROM apps WHERE id = 'app1'").first()
    expect(row).toEqual({ visibility: 'public', archived_at: null })
  })
  it("won't create a token for another company's app", async () => {
    expect(await code(await call('POST', '/tokens', 'adminB', { name: 'x', appId: 'app1' }))).toBe(
      'invalid_app',
    )
    expect(await code(await call('POST', '/tokens', 'ownerA', { name: 'x', appId: 'nope' }))).toBe(
      'invalid_app',
    )
  })
  it("won't revoke another company's token", async () => {
    const id = (await env.DB.prepare('SELECT id FROM api_tokens WHERE company_id = ? LIMIT 1')
      .bind('A')
      .first<{ id: string }>())!.id
    expect((await call('POST', `/tokens/${id}/revoke`, 'adminB', {})).status).toBe(404)
  })
  it('records visibility changes in the audit log', async () => {
    const r = await call('POST', '/apps/app2', 'ownerA', {
      name: 'two',
      visibility: 'testers',
      keepBuilds: 5,
    })
    expect(r.status).toBe(200)
    const a = await env.DB.prepare("SELECT detail FROM audit_log WHERE action = 'app.update'").first<{
      detail: string
    }>()
    expect(JSON.parse(a!.detail)).toEqual({ id: 'app2', visibility: 'testers' })
  })
})

describe('access tokens', () => {
  const start = (as: string, app: string) => call('POST', `/v1/apps/${app}/builds`, as, { size: 10 })
  it('rejects missing, revoked and malformed tokens', async () => {
    expect(await code(await call('POST', '/v1/apps/app1/builds', undefined, { size: 10 }))).toBe(
      'unauthenticated',
    )
    expect(await code(await start(ids.tokenRevoked, 'app1'))).toBe('invalid_token')
    expect(await code(await start('tf_live_nonsense', 'app1'))).toBe('invalid_token')
  })
  it('limits a scoped token to its app', async () => {
    expect((await start(ids.tokenApp1, 'app1')).status).toBe(201)
    expect(await code(await start(ids.tokenApp1, 'app2'))).toBe('token_scope')
    expect((await start(ids.tokenAll, 'app2')).status).toBe(201)
  })
  it("never touches another company's apps or uploads", async () => {
    expect((await start(ids.tokenB, 'app1')).status).toBe(404)
    const started = (await (await start(ids.tokenAll, 'app2')).json()) as { uploadId: string }
    const put = (as: string) =>
      app.fetch(
        new Request(`${ORIGIN}/api/v1/uploads/${started.uploadId}/finalize`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${as}`, 'Content-Type': 'application/json' },
          body: '{}',
        }),
        env,
      )
    expect(await code(await put(ids.tokenB))).toBe('upload_not_found') // another company's upload id is useless
    expect(await code(await put(ids.tokenApp1))).toBe('upload_not_found') // scope is checked on the upload too
  })
  it('stops when the company access period has ended', async () => {
    expect(await code(await call('GET', '/token-check', ids.tokenC))).toBe('access_ended')
    expect((await call('GET', '/token-check', ids.tokenAll)).status).toBe(200)
  })
  it('rejects file sizes over the limit', async () => {
    const r = await call('POST', '/v1/apps/app1/builds', ids.tokenAll, { size: 101 * 1024 * 1024 })
    expect(await code(r)).toBe('invalid_size')
  })
})

describe('public pages', () => {
  it('hides a testers-only app from everyone but members and invited testers', async () => {
    expect(await code(await call('GET', '/public/apps/secret'))).toBe('not_found')
    expect((await call('GET', '/public/apps/secret/download/b1')).status).toBe(404)
    expect((await call('GET', '/public/apps/secret/download/b1', 'adminB')).status).toBe(404)
    expect((await call('GET', '/public/apps/secret/download/b1', 'ownerA')).status).toBe(200)
    expect((await call('GET', '/public/apps/secret', 'memberA')).status).toBe(200) // company member
  })
  it('serves byte ranges so a download can resume, and counts it once', async () => {
    const count = async () =>
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM downloads WHERE build_id = 'b1'").first<{
        n: number
      }>())!.n
    const before = await count()
    const part = await call('GET', '/public/apps/secret/download/b1', 'ownerA', undefined, {
      Range: 'bytes=1-',
    })
    expect(part.status).toBe(206)
    expect(part.headers.get('Content-Range')).toBe('bytes 1-2/3')
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(new Uint8Array([2, 3]))
    expect(await count()).toBe(before)
    const bad = await call('GET', '/public/apps/secret/download/b1', 'ownerA', undefined, {
      Range: 'bytes=9-',
    })
    expect(bad.status).toBe(416)
    const full = await call('GET', '/public/apps/secret/download/b1', 'ownerA')
    expect(full.headers.get('Accept-Ranges')).toBe('bytes')
    await full.arrayBuffer()
    expect(await count()).toBe(before + 1)
  })
  it('needs the tester to have verified the invited email', async () => {
    await user('tester', 'B', 'member', false)
    await env.DB.prepare(
      "INSERT INTO testers (app_id, email, invited_at) VALUES ('secret','tester@x.test',1)",
    ).run()
    expect((await call('GET', '/public/apps/secret', 'tester')).status).toBe(404)
    await env.DB.prepare("UPDATE users SET email_verified_at = 1 WHERE id = 'u-tester'").run()
    expect((await call('GET', '/public/apps/secret', 'tester')).status).toBe(200)
  })
})

describe('install links', () => {
  const make = async (appId: string, hours?: number) => {
    const r = await call('POST', `/apps/${appId}/links`, 'ownerA', hours === undefined ? {} : { hours })
    expect(r.status).toBe(201)
    const { path, expiresAt } = (await r.json()) as { path: string; expiresAt: number }
    expect(expiresAt).toBeGreaterThan(Date.now())
    return new URL(path, ORIGIN).searchParams.get('k')!
  }
  it('opens a testers-only app without signing in, until the link expires', async () => {
    const k = await make('secret', 2)
    expect(k.startsWith('tfl_')).toBe(true)
    expect((await call('GET', `/public/apps/secret?k=${k}`)).status).toBe(200)
    const dl = await call('GET', `/public/apps/secret/download/b1?k=${k}`)
    expect(dl.status).toBe(200)
    await dl.arrayBuffer()
    expect(
      (await call('GET', '/public/apps/secret', undefined, undefined, { 'X-Install-Key': k })).status,
    ).toBe(200)
    const audit = await env.DB.prepare("SELECT detail FROM audit_log WHERE action = 'link.create'").first<{
      detail: string
    }>()
    expect(JSON.parse(audit!.detail)).toEqual({ appId: 'secret', hours: 2 })
    expect(audit!.detail).not.toContain(k)
    await env.KV.delete(`link:${await sha256(k)}`) // what KV does at expiry
    expect((await call('GET', `/public/apps/secret?k=${k}`)).status).toBe(404)
  })
  it('refuses a missing, wrong or other-app link', async () => {
    const other = await make('app2')
    expect((await call('GET', '/public/apps/secret')).status).toBe(404)
    expect((await call('GET', '/public/apps/secret?k=tfl_nope')).status).toBe(404)
    expect((await call('GET', `/public/apps/secret?k=${other}`)).status).toBe(404)
    expect((await call('GET', `/public/apps/secret/download/b1?k=${other}`)).status).toBe(404)
    expect((await call('GET', `/public/apps/app2?k=${other}`)).status).toBe(200)
  })
  it('takes 1 to 168 hours', async () => {
    for (const hours of [0, 169, 1.5, 'x']) {
      const r = await call('POST', '/apps/secret/links', 'ownerA', { hours })
      expect(r.status).toBe(400)
      expect(await code(r)).toBe('invalid_hours')
    }
  })
  it('is for owners and admins of the app company only', async () => {
    expect((await call('POST', '/apps/secret/links', 'memberA', {})).status).toBe(403)
    expect((await call('POST', '/apps/secret/links', 'adminB', {})).status).toBe(404)
  })
})

describe('request hardening', () => {
  it('refuses cross-site writes', async () => {
    const r = await call('POST', '/auth/logout', 'ownerA', {}, { Origin: 'https://evil.test' })
    expect(r.status).toBe(403)
    expect(await code(r)).toBe('cross_origin')
    expect((await call('POST', '/auth/logout', 'ownerA', {}, { Origin: ORIGIN })).status).toBe(200)
  })
  it('refuses oversized JSON bodies', async () => {
    const r = await call('POST', '/auth/login', undefined, { email: 'a@b.co', password: 'x'.repeat(70_000) })
    expect(r.status).toBe(413)
  })
  it('sets security headers and hides internals', async () => {
    const r = await call('GET', '/nope')
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await r.json()).toEqual({ error: 'not_found', message: 'Not found.' })
  })
})

describe('cleanup', () => {
  it('removes unfinished uploads and expired sessions, keeps real builds', async () => {
    await env.BUILDS.put('builds/A/app1/orphan.apk', new Uint8Array([1]))
    await env.DB.prepare(
      "INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('old','u-ownerA',1,1)",
    ).run()
    await cleanup(env, Date.now() + 3 * 60 * 60 * 1000)
    expect(await env.BUILDS.head('builds/A/app1/orphan.apk')).toBeNull()
    expect(await env.BUILDS.head('builds/A/secret/b1.apk')).not.toBeNull()
    expect(await env.DB.prepare("SELECT 1 FROM sessions WHERE id = 'old'").first()).toBeNull()
  })
  it('leaves fresh uploads alone', async () => {
    await env.BUILDS.put('builds/A/app1/fresh.apk', new Uint8Array([1]))
    await cleanup(env)
    expect(await env.BUILDS.head('builds/A/app1/fresh.apk')).not.toBeNull()
  })
})

describe('channels', () => {
  const addBuild = (id: string, appId: string, code: number, channel: string) =>
    env.DB.prepare(
      "INSERT INTO builds (id, app_id, version_name, version_code, size, r2_key, source, status, channel, created_at) VALUES (?,?,?,?,3,?,'web','ready',?,?)",
    )
      .bind(id, appId, String(code), code, `builds/A/${appId}/${id}.apk`, channel, code)
      .run()

  it('accepts only dev, qa and release when finishing an upload', async () => {
    // The channel is checked before the file is read, so a real APK is not needed to see the verdict.
    const started = (await (
      await call('POST', '/v1/apps/app2/builds', ids.tokenAll, { size: 10 })
    ).json()) as {
      uploadId: string
    }
    const fin = (body: unknown) =>
      call('POST', `/v1/uploads/${started.uploadId}/finalize`, ids.tokenAll, body)
    expect(await code(await fin({ channel: 'beta' }))).toBe('invalid_channel')
    expect(await code(await fin({ channel: 'QA' }))).toBe('invalid_channel')
    // Valid and omitted values get past the channel check and stop at the missing file.
    expect(await code(await fin({ channel: 'qa' }))).toBe('not_uploaded')
    expect(await code(await fin({}))).toBe('not_uploaded')
  })

  it('filters the build list by channel', async () => {
    await addBuild('c1', 'app1', 11, 'dev')
    await addBuild('c2', 'app1', 12, 'qa')
    await addBuild('c3', 'app1', 13, 'qa')
    await addBuild('c4', 'app1', 14, 'release')
    const list = async (query: string) =>
      (
        (await (await call('GET', `/v1/apps/app1/builds${query}`, ids.tokenAll)).json()) as {
          builds: { id: string; channel: string }[]
        }
      ).builds
    expect((await list('')).length).toBeGreaterThanOrEqual(4)
    expect((await list('?channel=qa')).map((b) => b.id).sort()).toEqual(['c2', 'c3'])
    expect((await list('?channel=dev')).map((b) => b.id)).toEqual(['c1'])
    expect(await code(await call('GET', '/v1/apps/app1/builds?channel=beta', ids.tokenAll))).toBe(
      'invalid_channel',
    )
  })

  it('counts ready builds per channel on the public page', async () => {
    const page = (await (await call('GET', '/public/apps/app1')).json()) as {
      channels: Record<string, number>
      builds: unknown[]
    }
    expect(page.channels).toEqual({ dev: 1, qa: 2, release: 1 })
    expect(page.builds).toHaveLength(4)
  })
})
