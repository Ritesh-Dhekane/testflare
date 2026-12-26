// Removing a team member against the real Worker app with local (simulated) D1 and KV.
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

function remove(as: string, email: string) {
  return app.fetch(
    new Request('http://localhost/api/company/members/remove', {
      method: 'POST',
      headers: { Cookie: cookies[as], 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    }),
    env,
  )
}

async function isMember(name: string) {
  return !!(await env.DB.prepare('SELECT 1 FROM memberships WHERE user_id = ?').bind(`u-${name}`).first())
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
  for (const c of ['A', 'B']) {
    await env.DB.prepare('INSERT INTO companies (id, name, slug, created_at) VALUES (?,?,?,1)')
      .bind(c, `Company ${c}`, c.toLowerCase())
      .run()
  }
  await user('owner', 'A', 'owner')
  await user('admin', 'A', 'admin')
  await user('admin2', 'A', 'admin')
  await user('member', 'A', 'member')
  await user('member2', 'A', 'member')
  await user('otherowner', 'B', 'owner')
})
afterAll(() => dispose())

describe('POST /company/members/remove', () => {
  it('lets the owner remove a member and records it', async () => {
    const r = await remove('owner', 'member2@x.test')
    expect(r.status).toBe(200)
    expect(await isMember('member2')).toBe(false)
    const entry = await env.DB.prepare(
      "SELECT detail, user_id FROM audit_log WHERE action = 'team.remove'",
    ).first<{ detail: string; user_id: string }>()
    expect(JSON.parse(entry!.detail)).toEqual({ email: 'member2@x.test' })
    expect(entry!.user_id).toBe('u-owner')
  })

  it('lets an admin remove a member but not another admin', async () => {
    expect((await remove('admin', 'admin2@x.test')).status).toBe(403)
    expect(await isMember('admin2')).toBe(true)
  })

  it('never removes the owner', async () => {
    expect((await remove('admin', 'owner@x.test')).status).toBe(403)
    expect(await isMember('owner')).toBe(true)
  })

  it('refuses removing yourself', async () => {
    const r = await remove('admin', 'admin@x.test')
    expect(r.status).toBe(400)
    expect(((await r.json()) as { error: string }).error).toBe('cannot_remove_self')
  })

  it('does not reach users of another company', async () => {
    const r = await remove('owner', 'otherowner@x.test')
    expect(r.status).toBe(404)
    expect(await isMember('otherowner')).toBe(true)
  })

  it('refuses members', async () => {
    expect((await remove('member', 'admin@x.test')).status).toBe(403)
  })

  it('revokes the access tokens the removed member created', async () => {
    const ins =
      'INSERT INTO api_tokens (id, company_id, name, prefix, token_hash, expires_at, created_by, created_at) VALUES (?,?,?,?,?,?,?,1)'
    await user('member3', 'A', 'member')
    await env.DB.batch([
      env.DB.prepare(ins).bind('t-mine', 'A', 'mine', 'tf_live_aaaa', 'h1', Date.now() + DAY, 'u-member3'),
      env.DB.prepare(ins).bind('t-other', 'A', 'other', 'tf_live_bbbb', 'h2', Date.now() + DAY, 'u-owner'),
    ])
    expect((await remove('owner', 'member3@x.test')).status).toBe(200)
    const revoked = async (id: string) =>
      (await env.DB.prepare('SELECT revoked_at FROM api_tokens WHERE id = ?')
        .bind(id)
        .first<{ revoked_at: number | null }>())!.revoked_at
    expect(await revoked('t-mine')).not.toBeNull()
    expect(await revoked('t-other')).toBeNull()
  })
})
