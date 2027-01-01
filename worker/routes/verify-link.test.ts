// The emailed verification link against the real Worker app with local (simulated) D1 and KV.
/// <reference types="vite/client" />
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { app } from '../index'
import { randomToken, sha256 } from '../lib/crypto'
import type { Env } from '../env'

let env: Env
let dispose: () => Promise<void>

/** Adds an unverified user with a live session and a live emailed link. */
async function addUser(id: string) {
  const session = randomToken()
  const link = randomToken()
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id, email, created_at) VALUES (?,?,1)').bind(id, `${id}@x.test`),
    env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,1)').bind(
      await sha256(session),
      id,
      Date.now() + 60_000,
    ),
    env.DB.prepare(
      'INSERT INTO email_verifications (id, user_id, code_hash, link_token_hash, expires_at, created_at) VALUES (?,?,?,?,?,1)',
    ).bind(crypto.randomUUID(), id, 'x', await sha256(link), Date.now() + 60_000),
  ])
  return { session, link }
}

const open = (link: string, session?: string) =>
  app.fetch(
    new Request('http://localhost/api/auth/verify/link', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '1.1.1.1',
        ...(session && { Cookie: `__Host-tf_session=${session}` }),
      },
      body: JSON.stringify({ token: link }),
    }),
    env,
  )

const verified = async (id: string) =>
  (await env.DB.prepare('SELECT email_verified_at AS at FROM users WHERE id = ?')
    .bind(id)
    .first<{ at: number | null }>())!.at !== null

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

describe('emailed verification link', () => {
  it('does not verify an account someone else made with my address when I click it', async () => {
    const attacker = await addUser('attacker')
    const other = await addUser('other')
    expect((await open(attacker.link)).status).toBe(401)
    expect((await open(attacker.link, other.session)).status).toBe(400)
    expect(await verified('attacker')).toBe(false)
  })

  it('verifies the signed-in owner once', async () => {
    const me = await addUser('me')
    expect((await open(me.link, me.session)).status).toBe(200)
    expect(await verified('me')).toBe(true)
    expect((await open(me.link, me.session)).status).toBe(400)
  })
})
