// Records demo/testflare-demo.mp4 from the real app running locally (no deploys, nothing faked).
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
import { chromium } from 'file:///D:/Workspace/Projects/mca-projects/2am-notes-pro/node_modules/playwright/index.mjs'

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
const APK = `${tmp}northwind-field-1.4.2.apk`
writeFileSync(APK, apk('com.northwind.field', 42, '1.4.2'))

// ---- dev server; its console prints the verification code ----
let log = ''
const server = spawn('npm run dev -- --port 8701 --strictPort', { shell: true, cwd: root })
server.stdout.on('data', (d) => (log += d))
server.stderr.on('data', (d) => (log += d))
const stop = () => { try { execSync(`taskkill /PID ${server.pid} /T /F`, { stdio: 'ignore' }) } catch {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 60000) => { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout'); await sleep(250) } }

try {
  await until(() => log.includes(`localhost:${PORT}`))
  await sleep(1500)

  const email = `maya.rao${Date.now() % 10000}@northwind.test`
  const password = 'Northwind-demo-26'
  const browser = await chromium.launch({ channel: 'chrome' })
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: tmp, size: { width: 1280, height: 720 } } })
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
  const cap = async (t) => page.evaluate((t) => {
    sessionStorage.setItem('rec-cap', t)
    const d = document.getElementById('rec-cap')
    if (d) { d.textContent = t; d.hidden = false }
  }, t)
  const type = async (sel, v) => { await page.click(sel); await page.keyboard.type(v, { delay: 45 }) }

  await page.goto(`${BASE}/signup`)
  await cap('TestFlare: share Android test builds with your team')
  await sleep(2500)
  await cap('1. Create a company account')
  await type('input[name=name]', 'Maya Rao')
  await type('input[name=companyName]', 'Northwind Labs')
  await type('input[name=email]', email)
  await type('input[name=password]', password)
  await page.waitForFunction(() => !document.querySelector('button[type=submit]').disabled, null, { timeout: 30000 })
  await sleep(600)
  await page.click('button[type=submit]')

  await page.waitForURL('**/verify')
  await cap('2. Verify the email with a 6-digit code')
  const code = (await until(() => log.match(/(\d{6}) is your TestFlare verification code/)))[1]
  await sleep(1200)
  await type('input[name=code]', code)
  await sleep(500)
  await page.click('button[type=submit]')

  await sleep(2500)
  if (page.url().includes('/verify')) await page.goto(BASE) // the app stays on /verify after a correct code until reloaded
  await page.click('nav >> text=Settings')
  await page.getByRole('button', { name: 'Start 7-day access' }).waitFor()
  await cap('3. Start the 7-day access period')
  await sleep(1800)
  await page.click('text=Start 7-day access')
  await sleep(1800)
  await page.click('nav >> text=Apps')
  await sleep(800)

  await cap('4. Create an app, public or testers only')
  await type('input[name=name]', 'Northwind Field')
  await type('input[name=packageName]', 'com.northwind.field')
  await type('input[name=description]', 'Field-service app for on-site engineers')
  await sleep(500)
  await page.click('button:has-text("Create app")')
  await sleep(1500)
  await type('input[name=name]', 'Northwind Admin')
  await type('input[name=packageName]', 'com.northwind.admin')
  await page.selectOption('select[name=visibility]', 'testers')
  await sleep(500)
  await page.click('button:has-text("Create app")')
  await sleep(2000)

  await page.click('nav >> text=Builds')
  await cap('5. Upload an APK: package and version are read from it')
  await sleep(1200)
  await page.selectOption('select[aria-label=App]', { label: 'Northwind Field (com.northwind.field)' })
  await page.setInputFiles('input[type=file]', APK)
  await page.waitForSelector('textarea[name=notes]')
  await sleep(1500)
  await type('textarea[name=notes]', 'Offline job sheets and faster photo upload.')
  await page.getByLabel('New feature').check()
  await page.getByLabel('Performance').check()
  await sleep(800)
  await page.click('button:has-text("Upload")')
  await page.waitForSelector('text=1.4.2', { timeout: 30000 }).catch(() => {})
  await sleep(2500)

  await page.click('nav >> text=Tokens')
  await cap('6. Access tokens for CI uploads')
  await sleep(1200)
  await type('input[name=name]', 'GitHub Actions')
  await sleep(400)
  await page.click('button:has-text("Create token")')
  await sleep(3000)

  await page.click('nav >> text=Testers')
  await cap('7. Invite testers to a testers-only app')
  await sleep(1200)
  await type('input[name=email]', 'dev.tester@northwind.test')
  await sleep(400)
  await page.click('button:has-text("Invite")')
  await sleep(3000)

  const slug = await (await page.request.get(`${BASE}/api/apps`)).json().then((r) => r.apps.find((a) => a.name === 'Northwind Field').slug)
  await page.goto(`${BASE}/a/${slug}`)
  await cap('8. The public install page: store-style, with a QR for phones')
  await page.waitForSelector('.qr-box')
  await sleep(5000)
  await page.mouse.wheel(0, 400)
  await sleep(3500)

  await ctx.close()
  await browser.close()
  const webm = readdirSync(tmp).find((f) => f.endsWith('.webm'))
  renameSync(`${tmp}${webm}`, `${tmp}raw.webm`)
  execSync(`"${FFMPEG}" -y -i "${tmp}raw.webm" -c:v libx264 -pix_fmt yuv420p -crf 23 -r 25 -movflags +faststart "${here}testflare-demo.mp4"`, { stdio: 'ignore' })
  rmSync(tmp, { recursive: true, force: true })
  console.log('done', email)
} finally {
  stop()
}
