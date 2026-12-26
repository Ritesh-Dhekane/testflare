import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Readable } from 'node:stream'

export const MAX_APK_BYTES = 104857600
// Same list as shared/channels.ts; the CLI has no dependencies, so it keeps its own copy.
const CHANNELS = ['dev', 'qa', 'release']
export const TAGS = ['Bug fixes', 'Security update', 'New feature', 'Performance']

export class UploadError extends Error {}

export function parseTags(text) {
  return text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
}

async function fileSize(file) {
  if (!file) throw new UploadError('Give the path of the APK to upload.')
  if (!file.toLowerCase().endsWith('.apk')) throw new UploadError('The file must end in .apk.')
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw new UploadError(`File not found: ${file}`)
  if (info.size < 1 || info.size > MAX_APK_BYTES) {
    throw new UploadError(`The file must be 1 byte to ${MAX_APK_BYTES / 1024 / 1024} MB.`)
  }
  return info.size
}

export async function validate(opts) {
  if (!opts.app) throw new UploadError('Missing --app <slug>.')
  if (!opts.host) throw new UploadError('Missing host. Use --host or set TESTFLARE_HOST.')
  if (!opts.token) throw new UploadError('Missing token. Set TESTFLARE_TOKEN or use --token.')
  const bad = (opts.tags ?? []).find((t) => !TAGS.includes(t))
  if (bad) throw new UploadError(`Unknown tag "${bad}". Tags can be: ${TAGS.join(', ')}.`)
  if (opts.channel !== undefined && !CHANNELS.includes(opts.channel)) {
    throw new UploadError('Channel is dev, qa or release.')
  }
  return fileSize(opts.file)
}

async function failure(res) {
  const body = await res.json().catch(() => ({}))
  return new UploadError(body.message ?? `The server answered ${res.status}.`)
}

function sender(opts, fetchImpl) {
  const base = { Authorization: `Bearer ${opts.token}`, 'X-TestFlare-Client': 'cli' }
  return async (url, init) => {
    const res = await fetchImpl(url, { ...init, headers: { ...base, ...init.headers } })
    if (!res.ok) throw await failure(res)
    return res
  }
}

const json = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

function finalizeBody(opts) {
  const body = {}
  if (opts.notes) body.notes = opts.notes
  if (opts.tags?.length) body.tags = opts.tags
  if (opts.channel) body.channel = opts.channel
  return body
}

export async function upload(opts, fetchImpl = fetch) {
  const size = await validate(opts)
  const host = opts.host.replace(/\/+$/, '')
  const send = sender(opts, fetchImpl)
  const started = await send(`${host}/api/v1/apps/${encodeURIComponent(opts.app)}/builds`, json({ size }))
  const { uploadUrl } = await started.json()
  await send(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Length': String(size), 'Content-Type': 'application/vnd.android.package-archive' },
    body: Readable.toWeb(createReadStream(opts.file)),
    duplex: 'half',
  })
  const done = await send(`${uploadUrl}/finalize`, json(finalizeBody(opts)))
  const build = await done.json()
  return { versionName: build.versionName, versionCode: build.versionCode, url: `${host}/a/${opts.app}` }
}
