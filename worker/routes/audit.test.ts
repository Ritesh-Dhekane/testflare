// Audit log and company settings against the real Worker app with local (simulated) D1 and KV.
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

function call(method: string, path: string, as?: string, body?: unknown) {
  const headers: Record<string, string> = {}
  if (as) headers.Cookie = cookies[as]
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return app.fetch(
    new Request(`http://localhost/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  )
}

interface Page {
  entries: { id: number; action: string; detail: unknown; userEmail: string | null }[]
  next: number | null
}

async function log(company: string, action: string, detail?: string, userId?: string) {
  await env.DB.prepare('INSERT INTO audit_log (company_id, user_id, action, detail, at) VALUES (?,?,?,?,1)')
    .bind(company, userId ?? null, action, detail ?? null)
    .run()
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
  await user('member', 'A', 'member')
  await user('otherowner', 'B', 'owner')
  await log('A', 'user.login', undefined, 'u-owner')
  await log('A', 'token.create', JSON.stringify({ id: 't1', token: 'tf_live_secret' }))
  await log('A', 'app.create', '{not json')
  await log('B', 'app.create', JSON.stringify({ id: 'other-company' }))
  for (let i = 0; i < 55; i++) await log('A', 'build.upload')
})
afterAll(() => dispose())

describe('GET /company/audit', () => {
  it('shows an admin only their own company, newest first, with the author email', async () => {
    const r = await call('GET', '/company/audit?action=app.', 'admin')
    expect(r.status).toBe(200)
    const page = (await r.json()) as Page
    expect(page.entries).toHaveLength(1)
    expect(page.entries[0].detail).toBeNull()

    const login = (await (await call('GET', '/company/audit?action=user.', 'admin')).json()) as Page
    expect(login.entries[0].userEmail).toBe('owner@x.test')
    const other = (await (await call('GET', '/company/audit', 'otherowner')).json()) as Page
    expect(other.entries.map((e) => e.detail)).toEqual([{ id: 'other-company' }])
  })

  it('never returns secrets stored in the detail', async () => {
    const page = (await (await call('GET', '/company/audit?action=token.', 'owner')).json()) as Page
    expect(page.entries[0].detail).toEqual({ id: 't1' })
  })

  it('refuses members and signed-out callers', async () => {
    expect((await call('GET', '/company/audit', 'member')).status).toBe(403)
    expect((await call('GET', '/company/audit')).status).toBe(401)
  })

  it('pages with before and next', async () => {
    const first = (await (await call('GET', '/company/audit', 'owner')).json()) as Page
    expect(first.entries).toHaveLength(50)
    expect(first.next).toBe(first.entries[49].id)
    const second = (await (await call('GET', `/company/audit?before=${first.next}`, 'owner')).json()) as Page
    expect(second.entries).toHaveLength(8)
    expect(second.next).toBeNull()
    expect(Math.max(...second.entries.map((e) => e.id))).toBeLessThan(first.next!)
  })

  it('filters by action prefix and rejects odd filters', async () => {
    const page = (await (await call('GET', '/company/audit?action=build.', 'owner')).json()) as Page
    expect(page.entries.every((e) => e.action === 'build.upload')).toBe(true)
    expect(page.entries).toHaveLength(50)
    // "_" is escaped, so it does not match any single character
    const none = (await (await call('GET', '/company/audit?action=user_', 'owner')).json()) as Page
    expect(none.entries).toHaveLength(0)
    const bad = await call('GET', '/company/audit?action=a%25', 'owner')
    expect(bad.status).toBe(400)
    expect(((await bad.json()) as { error: string }).error).toBe('invalid_filter')
  })
})

describe('company settings', () => {
  it('shows name, role and access to owners and admins', async () => {
    const r = await call('GET', '/company/settings', 'admin')
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({
      name: 'Company A',
      slug: 'a',
      role: 'admin',
      subscription: { status: 'none' },
    })
    expect((await call('GET', '/company/settings', 'member')).status).toBe(403)
  })

  it('lets the owner rename and records it', async () => {
    const r = await call('POST', '/company/settings', 'owner', { name: '  Renamed Co  ' })
    expect(r.status).toBe(200)
    const row = await env.DB.prepare("SELECT name, slug FROM companies WHERE id = 'A'").first()
    expect(row).toEqual({ name: 'Renamed Co', slug: 'a' })
    const entry = await env.DB.prepare(
      "SELECT detail, user_id FROM audit_log WHERE action = 'company.rename'",
    ).first<{
      detail: string
      user_id: string
    }>()
    expect(JSON.parse(entry!.detail)).toEqual({ from: 'Company A', to: 'Renamed Co' })
    expect(entry!.user_id).toBe('u-owner')
  })

  it('refuses admins, bad names and signed-out callers', async () => {
    expect((await call('POST', '/company/settings', 'admin', { name: 'Nope Inc' })).status).toBe(403)
    expect((await call('POST', '/company/settings', 'owner', { name: 'x' })).status).toBe(400)
    expect((await call('POST', '/company/settings', 'owner', { name: 'y'.repeat(61) })).status).toBe(400)
    expect((await call('POST', '/company/settings', undefined, { name: 'Nope Inc' })).status).toBe(401)
  })
})
