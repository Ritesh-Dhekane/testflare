// Records demo/testflare-demo.mp4 from the real app running locally (no deploys, nothing faked).
// Story: upload an APK, install page with QR and channels, expiring link, tokens, team, activity log.
// Account, access period and two apps are set up off camera, so the video starts on the job itself.
//
// Re-run, from the repo root:
//   npm run db:migrate:local
//   node demo/record.mjs
// The script starts `npm run dev -- --port 8701 --strictPort` itself, reads the sign-up code from its
// console, drives Chrome with Playwright (1280x720, captions on screen), stops the server and converts the
// webm to H.264 mp4. Needs Chrome, Playwright (path below) and the ffmpeg from the Remotion compositor.
// It signs up a new made-up account each run, so the local D1 gets one extra company per run.

import { spawn, execSync } from 'node:child_process'
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { chromium } from 'file:///D:/Workspace/Projects/rtsh-brain/tools/agent-fleet/logs/browser/node_modules/playwright-core/index.mjs'

const FFMPEG = 'D:/Workspace/Projects/mca-projects/2am-notes-pro-video/node_modules/@remotion/compositor-win32-x64-msvc/ffmpeg.exe'
const PORT = 8701
const BASE = `http://localhost:${PORT}`
const here = new URL('.', import.meta.url).pathname.slice(1)
const root = new URL('..', import.meta.url).pathname.slice(1)
const tmp = `${here}.rec/`
rmSync(tmp, { recursive: true, force: true })
mkdirSync(tmp, { recursive: true })

// ---- a tiny valid APK (zip with a binary AndroidManifest.xml), same layout the unit tests use ----
const u16 = (n) => [n & 255, (n >> 8) & 255]
const u32 = (n) => [...u16(n & 0xffff), ...u16((n >>> 16) & 0xffff)]
function manifest(pkg, code, name) {
  const strings = ['package', 'versionCode', 'versionName', 'minSdkVersion', 'targetSdkVersion', 'manifest', 'uses-sdk', pkg, name]
  const str = strings.flatMap((s) => [...u16(s.length), ...[...s].flatMap((ch) => u16(ch.charCodeAt(0))), 0, 0])
  const offsets = []
  let o = 0
  for (const s of strings) { offsets.push(o); o += 2 + s.length * 2 + 2 }
  const pool = [...u16(1), ...u16(28), ...u32(28 + strings.length * 4 + str.length), ...u32(strings.length), ...u32(0), ...u32(0), ...u32(28 + strings.length * 4), ...u32(0), ...offsets.flatMap(u32), ...str]
  const attr = (n, type, raw, data) => [...u32(-1), ...u32(n), ...u32(raw), ...u16(8), 0, type, ...u32(data)]
  const el = (tag, attrs) => [...u16(0x102), ...u16(16), ...u32(36 + attrs.length * 20), ...u32(1), ...u32(-1), ...u32(-1), ...u32(tag), ...u16(20), ...u16(20), ...u16(attrs.length), ...u16(0), ...u16(0), ...u16(0), ...attrs.flat()]
  const body = [...pool, ...el(5, [attr(0, 3, 7, 7), attr(1, 0x10, -1, code), attr(2, 3, 8, 8)]), ...el(6, [attr(3, 0x10, -1, 24), attr(4, 0x10, -1, 34)])]
  return new Uint8Array([...u16(3), ...u16(8), ...u32(8 + body.length), ...body])
}
function apk(pkg, code, name) {
  const data = manifest(pkg, code, name)
  const n = [...'AndroidManifest.xml'].map((c) => c.charCodeAt(0))
  const entry = [...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u32(data.length), ...u32(data.length), ...u16(n.length), ...u16(0), ...n, ...data]
  const cd = [...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...u32(data.length), ...u32(data.length), ...u16(n.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...n]
  const eocd = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(1), ...u16(1), ...u32(cd.length), ...u32(entry.length), ...u16(0)]
  return Buffer.from([...entry, ...cd, ...eocd])
}
const APK_RELEASE = `${tmp}northwind-field-1.4.2.apk`
const APK_QA = `${tmp}northwind-field-1.5.0.apk`
writeFileSync(APK_RELEASE, apk('com.northwind.field', 42, '1.4.2'))
writeFileSync(APK_QA, apk('com.northwind.field', 50, '1.5.0-rc1'))

// ---- dev server; its console prints the verification code ----
let log = ''
const server = spawn(`npm run dev -- --port ${PORT} --strictPort`, { shell: true, cwd: root })
server.stdout.on('data', (d) => (log += d))
server.stderr.on('data', (d) => (log += d))
const stop = () => { try { execSync(`taskkill /PID ${server.pid} /T /F`, { stdio: 'ignore' }) } catch {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 60000) => { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout'); await sleep(250) } }

try {
  await until(() => log.includes(`localhost:${PORT}`))
  await sleep(1500)
  const browser = await chromium.launch({ channel: 'chrome' })
  const email = `maya.rao${Date.now() % 10000}@northwind.test`
  const password = 'Northwind-demo-26'
  const type = async (page, sel, v) => { await page.click(sel); await page.keyboard.type(v, { delay: 40 }) }

  // ---- off camera: account, access period, two apps; also warms the dev server up ----
  const setup = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  const sp = await setup.newPage()
  await sp.goto(`${BASE}/signup`)
  await sp.fill('input[name=name]', 'Maya Rao')
  await sp.fill('input[name=companyName]', 'Northwind Labs')
  await sp.fill('input[name=email]', email)
  await sp.fill('input[name=password]', password)
  await sp.waitForFunction(() => !document.querySelector('button[type=submit]').disabled, null, { timeout: 30000 })
  await sp.click('button[type=submit]')
  await sp.waitForURL('**/verify')
  const code = (await until(() => log.match(/(\d{6}) is your TestFlare verification code/)))[1]
  await sp.fill('input[name=code]', code)
  await sp.click('button[type=submit]')
  await sleep(2000)
  await sp.goto(`${BASE}/settings`)
  await sp.getByRole('button', { name: 'Start 7-day access' }).click()
  await sleep(1500)
  await sp.goto(BASE)
  for (const [name, pkg, vis] of [['Northwind Field', 'com.northwind.field', 'public'], ['Northwind Admin', 'com.northwind.admin', 'testers']]) {
    await sp.fill('input[name=name]', name)
    await sp.fill('input[name=packageName]', pkg)
    await sp.selectOption('select[name=visibility]', vis)
    await sp.click('button:has-text("Create app")')
    await sleep(1500)
  }
  const slug = await (await sp.request.get(`${BASE}/api/apps`)).json().then((r) => r.apps.find((a) => a.name === 'Northwind Field').slug)
  for (const path of ['/builds', '/tokens', '/testers', '/settings', `/a/${slug}`]) { await sp.goto(BASE + path); await sleep(600) }
  const state = await setup.storageState()
  await setup.close()

  // ---- on camera ----
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, storageState: state, recordVideo: { dir: tmp, size: { width: 1280, height: 720 } } })
  await ctx.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style')
      s.textContent = '::-webkit-scrollbar{display:none}#rec-cap{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647;background:rgba(15,23,42,.92);color:#fff;font:600 20px system-ui,sans-serif;padding:10px 22px;border-radius:10px;pointer-events:none;white-space:nowrap}'
      document.head.append(s)
      const d = document.createElement('div')
      d.id = 'rec-cap'
      d.textContent = sessionStorage.getItem('rec-cap') || ''
      d.hidden = !d.textContent
      document.body.append(d)
    })
  })
  const page = await ctx.newPage()
  page.on('dialog', (d) => d.accept())
  const cap = async (t) => page.evaluate((t) => {
    sessionStorage.setItem('rec-cap', t)
    const d = document.getElementById('rec-cap')
    if (d) { d.textContent = t; d.hidden = false }
  }, t)
  const tp = (sel, v) => type(page, sel, v)
  const upload = async (file, notes, tags, channel) => {
    await page.setInputFiles('input[type=file]', file)
    await page.waitForSelector('textarea[name=notes]')
    await sleep(900)
    await tp('textarea[name=notes]', notes)
    for (const t of tags) await page.getByLabel(t).check()
    await page.selectOption('select[name=channel]', channel)
    await sleep(700)
    await page.locator('button:has-text("Upload")').scrollIntoViewIfNeeded()
    await sleep(500)
    await page.click('button:has-text("Upload")')
  }

  await page.goto(`${BASE}/builds`)
  await page.waitForSelector('select[aria-label=App]')
  await page.selectOption('select[aria-label=App]', { label: 'Northwind Field (com.northwind.field)' })
  await cap('Upload an APK: TestFlare reads the app and version from it')
  await sleep(2200)
  await upload(APK_RELEASE, 'Offline job sheets and faster photo upload.', ['New feature', 'Performance'], 'release')
  await page.waitForSelector('li:has-text("1.4.2")', { timeout: 30000 })
  await cap('Put each build on Dev, QA or Release')
  await sleep(2200)
  await upload(APK_QA, 'Release candidate: new sync engine.', ['Bug fixes'], 'qa')
  await page.waitForSelector('li:has-text("1.5.0-rc1")', { timeout: 30000 })
  await sleep(2500)

  await page.goto(`${BASE}/a/${slug}`)
  await cap('Testers get a store-style page with a QR code for their phone')
  await page.waitForSelector('.qr-box')
  await sleep(4500)
  await cap('Channel tabs keep Release and QA builds apart')
  await page.getByRole('tab', { name: /QA/ }).click()
  await sleep(4000)

  await page.goto(`${BASE}/`)
  const admin = page.locator('li', { hasText: 'Northwind Admin' }).first()
  await admin.getByRole('button', { name: 'Share link' }).waitFor()
  await cap('Testers-only app? Share an install link that expires')
  await sleep(2200)
  await admin.locator('select[aria-label="Link lasts"]').selectOption('24')
  await sleep(600)
  await admin.getByRole('button', { name: 'Share link' }).click()
  await admin.locator('input[aria-label="Install link"]').waitFor()
  await sleep(3200)

  await page.click('nav >> text=Tokens')
  await cap('Access tokens let CI and the CLI upload builds')
  await sleep(1200)
  await tp('input[name=name]', 'GitHub Actions')
  await sleep(400)
  await page.click('button:has-text("Create token")')
  await sleep(3000)

  await page.click('nav >> text=Testers')
  await cap('Invite testers and teammates')
  await sleep(1200)
  await tp('input[name=email]', 'dev.tester@northwind.test')
  await sleep(400)
  await page.click('button:has-text("Invite")')
  await sleep(3000)

  await page.click('nav >> text=Settings')
  await cap('Every change is recorded in the activity log')
  await page.waitForSelector('table.activity')
  await sleep(1500)
  await page.mouse.wheel(0, 380)
  await sleep(3500)

  await ctx.close()
  await browser.close()
  const webm = readdirSync(tmp).find((f) => f.endsWith('.webm'))
  renameSync(`${tmp}${webm}`, `${tmp}raw.webm`)
  execSync(`"${FFMPEG}" -y -i "${tmp}raw.webm" -an -c:v libx264 -pix_fmt yuv420p -crf 28 -r 25 -movflags +faststart "${here}testflare-demo.mp4"`, { stdio: 'ignore' })
  rmSync(tmp, { recursive: true, force: true })
  console.log('done', email)
} finally {
  stop()
}
