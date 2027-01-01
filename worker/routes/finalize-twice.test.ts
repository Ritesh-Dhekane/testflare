// A repeated PUT or finalize must never touch a published build (KV may still hold the pending upload).
/// <reference types="vite/client" />
import { afterAll, beforeAll, expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { app } from '../index'
import { sha256 } from '../lib/crypto'
import type { Env } from '../env'

let env: Env
let dispose: () => Promise<void>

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
    for (const stmt of files[file]
      .replace(/--.*$/gm, '')
      .split(';')
      .map((x) => x.trim())
      .filter(Boolean))
      await env.DB.prepare(stmt).run()
  }
  const now = Date.now()
  await env.DB.batch(
    [
      "INSERT INTO companies (id, name, slug, created_at) VALUES ('A','A','a',1)",
      "INSERT INTO users (id, email, email_verified_at, created_at) VALUES ('u','o@x.test',1,1)",
      "INSERT INTO memberships (company_id, user_id, role, created_at) VALUES ('A','u','owner',1)",
      `INSERT INTO subscriptions (id, company_id, starts_at, ends_at, created_at) VALUES ('s','A',1,${now + 86_400_000},1)`,
      "INSERT INTO apps (id, company_id, name, slug, package_name, created_at) VALUES ('appA','A','A','a','com.a.app',1)",
      "INSERT INTO builds (id, app_id, version_name, version_code, size, r2_key, source, status, created_at) VALUES ('b1','appA','1.0',7,3,'builds/A/appA/b1.apk','web','ready',1)",
    ].map((sql) => env.DB.prepare(sql)),
  )
  await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,'u',?,1)")
    .bind(await sha256('t'), now + 86_400_000)
    .run()
  await env.BUILDS.put('builds/A/appA/b1.apk', new Uint8Array([1, 2, 3]))
  await env.KV.put(
    'upload:b1',
    JSON.stringify({ appId: 'appA', companyId: 'A', size: 3, key: 'builds/A/appA/b1.apk' }),
  )
})
afterAll(() => dispose())

const send = (method: string, path: string, body: string) =>
  app.fetch(
    new Request(`http://localhost/api/v1/uploads/${path}`, {
      method,
      headers: {
        Cookie: '__Host-tf_session=t',
        'Content-Type': 'application/json',
        'Content-Length': String(body.length),
      },
      body,
    }),
    env,
  )

it('refuses a second finalize and a late PUT, and keeps the file', async () => {
  expect((await send('POST', 'b1/finalize', '{}')).status).toBe(409)
  expect((await send('PUT', 'b1', 'xyz')).status).toBe(409)
  const file = await env.BUILDS.get('builds/A/appA/b1.apk')
  expect(new Uint8Array(await file!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
})
