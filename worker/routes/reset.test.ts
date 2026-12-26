// Forgot / reset password against the real Worker app with local (simulated) D1 and KV.
/// <reference types="vite/client" />
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { app } from '../index'
import { cleanup } from '../lib/cleanup'
import { hashPassword, randomToken, sha256, verifyPassword } from '../lib/crypto'
import { RESET_TTL_MS } from '../lib/passwordReset'
import type { Env } from '../env'

let env: Env
let dispose: () => Promise<void>

function post(path: string, body: unknown, ip = '1.1.1.1') {
  return app.fetch(
    new Request(`http://localhost/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
      body: JSON.stringify(body),
    }),
    env,
  )
}

async function addUser(id: string, email: string, verified = true) {
  await env.DB.prepare(
    'INSERT INTO users (id, email, password_hash, email_verified_at, created_at) VALUES (?,?,?,?,1)',
  )
    .bind(id, email, await hashPassword('old-password-1', 1000), verified ? 1 : null)
    .run()
}

/** Plants a reset row and returns the token that would have been emailed. */
async function addReset(userId: string, expiresAt = Date.now() + RESET_TTL_MS) {
  const token = randomToken()
  await env.DB.prepare(
    'INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?,?,?,?,1)',
  )
    .bind(crypto.randomUUID(), userId, await sha256(token), expiresAt)
    .run()
  return token
}

const count = async (sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...args)
    .first<{ n: number }>())!.n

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
})
afterAll(() => dispose())

describe('forgot password', () => {
  it('answers the same for known and unknown addresses, and only stores a hash for the known one', async () => {
    await addUser('f1', 'known@x.test')
    const known = await post('/auth/forgot', { email: 'known@x.test' })
    const unknown = await post('/auth/forgot', { email: 'nobody@x.test' })
    expect(known.status).toBe(200)
    expect(unknown.status).toBe(200)
    expect(await known.json()).toEqual(await unknown.json())
    expect(await count("SELECT COUNT(*) AS n FROM password_resets WHERE user_id = 'f1'")).toBe(1)
    expect(
      await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.password_reset_requested'"),
    ).toBe(1)
  })

  it('keeps the earlier link when asked again within the cooldown', async () => {
    await addUser('f2', 'twice@x.test')
    await post('/auth/forgot', { email: 'twice@x.test' })
    const first = await env.DB.prepare("SELECT token_hash FROM password_resets WHERE user_id = 'f2'").first()
    await post('/auth/forgot', { email: 'twice@x.test' })
    const second = await env.DB.prepare("SELECT token_hash FROM password_resets WHERE user_id = 'f2'").first()
    expect(second).toEqual(first)
  })

  it('rate limits requests per address', async () => {
    const codes: number[] = []
    for (let i = 0; i < 4; i++)
      codes.push((await post('/auth/forgot', { email: 'spam@x.test' }, '2.2.2.2')).status)
    expect(codes).toEqual([200, 200, 200, 429])
  })

  it('rejects a malformed address', async () => {
    expect((await post('/auth/forgot', { email: 'nope' }, '3.3.3.3')).status).toBe(400)
  })
})

describe('reset password', () => {
  it('sets the new password, confirms the email, signs out everywhere and works once', async () => {
    await addUser('r1', 'r1@x.test', false)
    await env.DB.prepare(
      "INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('s-r1','r1',?,1)",
    )
      .bind(Date.now() + 1000)
      .run()
    const token = await addReset('r1')
    const ok = await post('/auth/reset', { token, password: 'brand-new-pass' })
    expect(ok.status).toBe(200)
    const user = await env.DB.prepare(
      "SELECT password_hash, email_verified_at FROM users WHERE id = 'r1'",
    ).first<{
      password_hash: string
      email_verified_at: number | null
    }>()
    expect(await verifyPassword('brand-new-pass', user!.password_hash)).toBe(true)
    expect(user!.email_verified_at).not.toBeNull()
    expect(await count("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'r1'")).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.password_reset'")).toBe(1)

    const again = await post('/auth/reset', { token, password: 'another-new-pass' })
    expect(again.status).toBe(400)
    expect(((await again.json()) as { error: string }).error).toBe('invalid_link')
  })

  it('refuses an expired link and removes it', async () => {
    await addUser('r2', 'r2@x.test')
    const token = await addReset('r2', Date.now() - 1000)
    const r = await post('/auth/reset', { token, password: 'brand-new-pass' })
    expect(r.status).toBe(400)
    expect(((await r.json()) as { error: string }).error).toBe('link_expired')
    expect(await count("SELECT COUNT(*) AS n FROM password_resets WHERE user_id = 'r2'")).toBe(0)
    const user = await env.DB.prepare("SELECT password_hash FROM users WHERE id = 'r2'").first<{
      password_hash: string
    }>()
    expect(await verifyPassword('old-password-1', user!.password_hash)).toBe(true)
  })

  it('refuses unknown tokens and weak passwords', async () => {
    await addUser('r3', 'r3@x.test')
    const token = await addReset('r3')
    expect((await post('/auth/reset', { token: randomToken(), password: 'brand-new-pass' })).status).toBe(400)
    expect((await post('/auth/reset', { token, password: 'short' })).status).toBe(400)
    // the weak-password attempt must not use up the link
    expect((await post('/auth/reset', { token, password: 'brand-new-pass' })).status).toBe(200)
  })

  it('cleanup drops expired reset rows', async () => {
    await addUser('r4', 'r4@x.test')
    await addReset('r4', 5)
    await cleanup(env)
    expect(await count("SELECT COUNT(*) AS n FROM password_resets WHERE user_id = 'r4'")).toBe(0)
  })
})
