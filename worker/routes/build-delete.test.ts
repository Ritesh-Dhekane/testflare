// Deleting a build against the real Worker app with local (simulated) D1, KV and R2.
/// <reference types="vite/client" />
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { app } from '../index'
import { sha256 } from '../lib/crypto'
import type { Env } from '../env'

let env: Env
let dispose: () => Promise<void>
const DAY = 86_400_000
const cookies: Record<string, string> = {}

async function user(name: string, company: string, role: string) {
  const id = `u-${name}`
  const token = `session-${name}`
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO users (id, email, name, email_verified_at, created_at) VALUES (?,?,?,1,1)',
    ).bind(id, `${name}@x.test`, name),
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

const call = (path: string, as: string) =>
  app.fetch(
    new Request(`http://localhost/api${path}`, {
      method: 'POST',
      headers: { Cookie: cookies[as], 'Content-Type': 'application/json' },
      body: '{}',
    }),
    env,
  )

async function build(id: string, appId: string, company: string) {
  const key = `builds/${company}/${appId}/${id}.apk`
  await env.DB.prepare(
    "INSERT INTO builds (id, app_id, version_name, version_code, size, r2_key, source, status, created_at) VALUES (?,?,'1.0',7,3,?,'web','ready',1)",
  )
    .bind(id, appId, key)
    .run()
  await env.BUILDS.put(key, new Uint8Array([1, 2, 3]))
  return key
}

beforeAll(async () => {
  const proxy = await getPlatformProxy<Env>({ configPath: 'wrangler.jsonc', persist: false })
  env = proxy.env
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
  for (const c of ['A', 'B']) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO companies (id, name, slug, created_at) VALUES (?,?,?,1)').bind(
        c,
        `Company ${c}`,
        c.toLowerCase(),
      ),
      env.DB.prepare(
        "INSERT INTO subscriptions (id, company_id, plan, starts_at, ends_at, created_at) VALUES (?,?,'trial',?,?,1)",
      ).bind(`s${c}`, c, now - DAY, now + DAY),
      env.DB.prepare(
        'INSERT INTO apps (id, company_id, name, slug, package_name, visibility, created_at) VALUES (?,?,?,?,?,?,1)',
      ).bind(`app${c}`, c, c, `app${c}`, `com.${c.toLowerCase()}.app`, 'public'),
    ])
  }
  await user('ownerA', 'A', 'owner')
  await user('memberA', 'A', 'member')
})
afterAll(() => dispose())

describe('POST /v1/apps/:app/builds/:id/delete', () => {
  it('lets the owner delete a build, its file and records it', async () => {
    const key = await build('b1', 'appA', 'A')
    const r = await call('/v1/apps/appA/builds/b1/delete', 'ownerA')
    expect(r.status).toBe(200)
    expect(await env.DB.prepare("SELECT 1 FROM builds WHERE id = 'b1'").first()).toBeNull()
    expect(await env.BUILDS.head(key)).toBeNull()
    const entry = await env.DB.prepare(
      "SELECT detail, user_id FROM audit_log WHERE action = 'build.delete'",
    ).first<{ detail: string; user_id: string }>()
    expect(JSON.parse(entry!.detail)).toEqual({ app: 'appA', versionName: '1.0', versionCode: 7 })
    expect(entry!.user_id).toBe('u-ownerA')
  })

  it('refuses members and leaves the build alone', async () => {
    const key = await build('b2', 'appA', 'A')
    expect((await call('/v1/apps/appA/builds/b2/delete', 'memberA')).status).toBe(403)
    expect(await env.DB.prepare("SELECT 1 FROM builds WHERE id = 'b2'").first()).not.toBeNull()
    expect(await env.BUILDS.head(key)).not.toBeNull()
  })

  it("answers 404 for another company's build", async () => {
    const key = await build('b3', 'appB', 'B')
    expect((await call('/v1/apps/appB/builds/b3/delete', 'ownerA')).status).toBe(404)
    expect((await call('/v1/apps/appA/builds/b3/delete', 'ownerA')).status).toBe(404)
    expect(await env.DB.prepare("SELECT 1 FROM builds WHERE id = 'b3'").first()).not.toBeNull()
    expect(await env.BUILDS.head(key)).not.toBeNull()
  })
})
