// Build emails and storage limits against the real Worker app with local (simulated) D1, KV and R2.
/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { manifest, zip } from '../../shared/apk.fixture'
import { app } from '../index'
import { cleanup } from '../lib/cleanup'
import { sha256 } from '../lib/crypto'
import { EMAILS_PER_BUILD, EMAILS_PER_COMPANY_PER_DAY, STORAGE_PER_COMPANY } from '../lib/limits'
import { reserveStorage } from '../lib/quota'
import type { Env } from '../env'

let env: Env
let dispose: () => Promise<void>
let mails: { to: string; subject: string; html: string; text: string }[] = []
const DAY = 86_400_000

beforeAll(async () => {
  const proxy = await getPlatformProxy<Env>({ configPath: 'wrangler.jsonc', persist: false })
  // Set here so the tests never depend on a local .dev.vars; fetch is stubbed, so nothing is sent.
  env = { ...proxy.env, BREVO_API_KEY: 'test-key', MAIL_FROM: 'from@x.test' }
  dispose = proxy.dispose
  const files = import.meta.glob<string>('../../migrations/*.sql', {
    query: '?raw',
    import: 'default',
    eager: true,
  })
  for (const file of Object.keys(files).sort()) {
    for (const stmt of files[file]
      .replace(/--.*$/gm, '')
      .split(';')
      .map((x) => x.trim())
      .filter(Boolean))
      await env.DB.prepare(stmt).run()
  }
  const now = Date.now()
  for (const [c, role] of [
    ['A', 'owner'],
    ['B', 'owner'],
    ['M', 'member'],
  ]) {
    const company = c === 'M' ? 'A' : c
    if (c !== 'M') {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO companies (id, name, slug, created_at) VALUES (?,?,?,1)').bind(c, c, c),
        env.DB.prepare(
          'INSERT INTO subscriptions (id, company_id, starts_at, ends_at, created_at) VALUES (?,?,1,?,1)',
        ).bind(`s${c}`, c, now + DAY),
        env.DB.prepare(
          'INSERT INTO apps (id, company_id, name, slug, package_name, created_at) VALUES (?,?,?,?,?,1)',
        ).bind(`app${c}`, c, `<b>${c}</b>`, `app${c}`, 'com.acme.app'),
      ])
    }
    await env.DB.batch([
      env.DB.prepare('INSERT INTO users (id, email, email_verified_at, created_at) VALUES (?,?,1,1)').bind(
        c,
        `${c}@x.test`,
      ),
      env.DB.prepare('INSERT INTO memberships (company_id, user_id, role, created_at) VALUES (?,?,?,1)').bind(
        company,
        c,
        role,
      ),
      env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,1)').bind(
        await sha256(c),
        c,
        now + DAY,
      ),
    ])
  }
})
afterAll(() => dispose())

beforeEach(() => {
  mails = []
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const m = JSON.parse(init.body)
    mails.push({ to: m.to[0].email, subject: m.subject, html: m.htmlContent, text: m.textContent })
    return new Response('{}', { status: 201 })
  })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await env.DB.batch(
    ['testers', 'build_emails', 'upload_reservations', 'builds'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  )
  await env.DB.prepare('UPDATE apps SET email_builds = 1').run()
})

const call = (path: string, init: RequestInit & { as?: string } = {}) => {
  const { as = 'A', headers, ...rest } = init
  return app.fetch(
    new Request(`http://localhost/api${path}`, {
      ...rest,
      headers: { Cookie: `__Host-tf_session=${as}`, 'Content-Type': 'application/json', ...headers },
    }),
    env,
  )
}
const post = (path: string, body: unknown, as = 'A') =>
  call(path, { method: 'POST', body: JSON.stringify(body), as })

const invite = (count: number, appId = 'appA') =>
  env.DB.batch(
    Array.from({ length: count }, (_, i) =>
      env.DB.prepare('INSERT INTO testers (app_id, email, invited_at) VALUES (?,?,?)').bind(
        appId,
        `t${i}@x.test`,
        i,
      ),
    ),
  )

let versionCode = 0
async function upload() {
  const apk = await zip(manifest('com.acme.app', ++versionCode, '1.0'), false)
  const start = await post('/v1/apps/appA/builds', { size: apk.length })
  const { uploadId } = (await start.json()) as { uploadId: string }
  // Straight into R2: the local simulator can't take the Worker's streamed PUT outside workerd.
  await env.BUILDS.put(`builds/A/appA/${uploadId}.apk`, apk)
  const done = await post(`/v1/uploads/${uploadId}/finalize`, { notes: '<script>x</script>' })
  return { uploadId, done }
}

const storage = async (as = 'A') =>
  ((await (await call('/company/storage', { as })).json()) as { used: number }).used
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n

describe('build emails', () => {
  it('mails invited testers once, with user text escaped', async () => {
    await invite(2)
    const { uploadId, done } = await upload()
    expect(done.status).toBe(201)
    expect(mails.map((m) => m.to).sort()).toEqual(['t0@x.test', 't1@x.test'])
    expect(mails[0].html).toContain('&#60;b&#62;A')
    expect(mails[0].html).not.toContain('<script>')
    expect((await post(`/v1/uploads/${uploadId}/finalize`, {})).status).not.toBe(201)
    expect(mails).toHaveLength(2)
  })

  it('lets a tester opt out without signing in, and changes nothing else', async () => {
    await invite(2)
    await upload()
    const token = mails.find((m) => m.to === 't0@x.test')!.text.match(/token=([\w-]+)/)![1]
    expect(token.length).toBeGreaterThan(40)
    const anonymous = (method: string, t = token) =>
      app.fetch(
        new Request(`http://localhost/api/unsubscribe?token=${t}`, { method, headers: { Origin: 'null' } }),
        env,
      )
    expect((await anonymous('GET')).status).toBe(200)
    expect(await env.DB.prepare('SELECT 1 FROM testers WHERE unsubscribed_at IS NOT NULL').first()).toBeNull()
    expect((await anonymous('POST', 'wrong')).status).toBe(404)
    expect((await anonymous('POST')).status).toBe(200)
    mails = []
    await upload()
    expect(mails.map((m) => m.to)).toEqual(['t1@x.test'])
    expect(await count('testers')).toBe(2)
  })

  it('follows the app switch, which only its owners and admins can change', async () => {
    await invite(1)
    const edit = { name: 'A', visibility: 'testers', keepBuilds: 20, emailBuilds: false }
    expect((await post('/apps/appA', edit, 'M')).status).toBe(403)
    expect((await post('/apps/appA', edit, 'B')).status).toBe(404)
    expect((await post('/apps/appA', edit)).status).toBe(200)
    await upload()
    expect(mails).toHaveLength(0)
  })

  it('keeps the upload when mail fails', async () => {
    await invite(1)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', async () => {
      throw new Error('down')
    })
    expect((await upload()).done.status).toBe(201)
    vi.mocked(console.error).mockRestore()
  })

  it('caps per build and per company per day, and reports who was skipped', async () => {
    await invite(EMAILS_PER_BUILD + 5)
    const builds = Math.ceil(EMAILS_PER_COMPANY_PER_DAY / EMAILS_PER_BUILD) + 1
    for (let i = 0; i < builds; i++) await upload()
    expect(mails).toHaveLength(EMAILS_PER_COMPANY_PER_DAY)
    const list = (await (await call('/v1/apps/appA/builds')).json()) as {
      builds: { notEmailed: number }[]
    }
    expect(list.builds.map((b) => b.notEmailed).sort((a, b) => a - b)).toEqual([5, 5, 25, 45])
  })
})

describe('storage limit', () => {
  const start = (size: number) => post('/v1/apps/appA/builds', { size })
  const fill = (free: number) =>
    env.DB.prepare(
      "INSERT INTO builds (id, app_id, version_name, version_code, size, r2_key, source, status, created_at) VALUES ('big','appA','0',999999,?,'builds/A/appA/big.apk','web','ready',1)",
    )
      .bind(STORAGE_PER_COMPANY - free)
      .run()

  it('refuses an upload that would go over, and frees the space when a build is deleted', async () => {
    await fill(10)
    const r = await start(11)
    expect(r.status).toBe(409)
    expect(await r.json()).toMatchObject({ error: 'storage_full' })
    expect(await count('upload_reservations')).toBe(0)
    expect((await post('/v1/apps/appA/builds/big/delete', {})).status).toBe(200)
    expect(await storage()).toBe(0)
    expect((await start(11)).status).toBe(201)
  })

  it('counts uploads in progress, so two at once cannot both take the last space', async () => {
    await fill(100)
    const both = await Promise.all([start(60), start(60)])
    expect(both.map((r) => r.status).sort()).toEqual([201, 409])
  })

  it('frees a rejected upload and an expired one, file first', async () => {
    const r = await post('/v1/apps/appA/builds', { size: 3 })
    const { uploadId } = (await r.json()) as { uploadId: string }
    await env.BUILDS.put(`builds/A/appA/${uploadId}.apk`, 'abc')
    expect((await post(`/v1/uploads/${uploadId}/finalize`, {})).status).toBe(422)
    expect(await storage()).toBe(0)
    // A stale KV entry must not allow writing once the held space is gone.
    await env.KV.put(
      `upload:${uploadId}`,
      JSON.stringify({ appId: 'appA', companyId: 'A', size: 3, key: `builds/A/appA/${uploadId}.apk` }),
    )
    const late = await call(`/v1/uploads/${uploadId}`, {
      method: 'PUT',
      headers: { 'Content-Length': '3' },
      body: 'abc',
    })
    expect(late.status).toBe(404)

    await reserveStorage(env, 'old', 'A', 3, 'builds/A/appA/old.apk')
    await env.BUILDS.put('builds/A/appA/old.apk', 'abc')
    await cleanup(env, Date.now() + DAY / 2)
    expect(await count('upload_reservations')).toBe(0)
    expect(await env.BUILDS.head('builds/A/appA/old.apk')).toBeNull()
  })

  it('shows each company only its own usage, and needs sign-in', async () => {
    await fill(0)
    expect(await storage('M')).toBe(STORAGE_PER_COMPANY)
    expect(await storage('B')).toBe(0)
    expect((await call('/company/storage', { as: 'nobody' })).status).toBe(401)
  })
})
