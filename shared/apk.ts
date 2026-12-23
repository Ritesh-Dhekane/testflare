// Reads package, version and SDK levels from an APK without opening the whole file: the zip's central
// directory and AndroidManifest.xml (binary XML) are fetched with a few range reads. Runs in the Worker
// (over R2 range requests) and in the browser (over a File), so the upload form can show the details first.

export const MAX_APK_BYTES = 100 * 1024 * 1024 // the Workers request body limit on the free and paid plans

export interface ApkInfo {
  packageName: string
  versionName: string
  versionCode: number
  minSdk: number
  targetSdk: number | null
}

/** Random access to the file: `read(start, end)` returns bytes [start, end). */
export interface RangeReader {
  size: number
  read(start: number, end: number): Promise<Uint8Array>
}

export class ApkError extends Error {}

export const blobReader = (blob: Blob): RangeReader => ({
  size: blob.size,
  read: async (start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer()),
})

/** A one-chunk stream, to feed bytes through a (de)compression stream. */
export const streamOf = (bytes: Uint8Array) =>
  new ReadableStream<BufferSource>({
    start(c) {
      c.enqueue(bytes as Uint8Array<ArrayBuffer>)
      c.close()
    },
  })

const MAX_CENTRAL_DIRECTORY = 16 * 1024 * 1024 // a real APK is far smaller; stops absurd headers
const MAX_MANIFEST = 8 * 1024 * 1024
const fail = (why: string): never => {
  throw new ApkError(`Not a valid APK: ${why}.`)
}

async function manifestBytes(src: RangeReader): Promise<Uint8Array> {
  if (src.size < 22) fail('file too small')
  const tailStart = Math.max(0, src.size - 65557)
  const tail = await src.read(tailStart, src.size)
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) fail('zip end record not found')
  const cdSize = tv.getUint32(eocd + 12, true)
  const cdOffset = tv.getUint32(eocd + 16, true)
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff) fail('zip64 is not supported')
  if (cdSize > MAX_CENTRAL_DIRECTORY || cdOffset + cdSize > src.size) fail('bad central directory')

  const cd = await src.read(cdOffset, cdOffset + cdSize)
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength)
  let pos = 0
  while (pos + 46 <= cd.length && cv.getUint32(pos, true) === 0x02014b50) {
    const method = cv.getUint16(pos + 10, true)
    const compSize = cv.getUint32(pos + 20, true)
    const rawSize = cv.getUint32(pos + 24, true)
    const nameLen = cv.getUint16(pos + 28, true)
    const extraLen = cv.getUint16(pos + 30, true)
    const commentLen = cv.getUint16(pos + 32, true)
    const localOffset = cv.getUint32(pos + 42, true)
    const name = new TextDecoder().decode(cd.subarray(pos + 46, pos + 46 + nameLen))
    pos += 46 + nameLen + extraLen + commentLen
    if (name !== 'AndroidManifest.xml') continue

    if (rawSize > MAX_MANIFEST || compSize > MAX_MANIFEST) fail('manifest too large')
    const lh = await src.read(localOffset, localOffset + 30)
    const lv = new DataView(lh.buffer, lh.byteOffset, lh.byteLength)
    if (lh.length < 30 || lv.getUint32(0, true) !== 0x04034b50) fail('bad local header')
    const dataStart = localOffset + 30 + lv.getUint16(26, true) + lv.getUint16(28, true)
    if (dataStart + compSize > src.size) fail('manifest runs past the end of the file')
    const data = await src.read(dataStart, dataStart + compSize)
    if (method === 0) return data
    if (method !== 8) fail('unsupported compression')
    const out = await new Response(
      streamOf(data).pipeThrough(new DecompressionStream('deflate-raw')),
    ).arrayBuffer()
    if (out.byteLength > MAX_MANIFEST) fail('manifest too large')
    return new Uint8Array(out)
  }
  return fail('AndroidManifest.xml not found')
}

interface Attr {
  name: string
  value: string | number
}

/** Walks Android binary XML and calls `onElement` for every start tag with its attributes. */
function walkBinaryXml(b: Uint8Array, onElement: (tag: string, attrs: Attr[]) => void) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (b.length < 8 || v.getUint16(0, true) !== 0x0003) fail('manifest is not binary XML')
  let strings: string[] = []
  const str = (i: number) => (i >= 0 && i < strings.length ? strings[i] : '')
  let pos = v.getUint16(2, true)
  while (pos + 8 <= b.length) {
    const type = v.getUint16(pos, true)
    const size = v.getUint32(pos + 4, true)
    if (size < 8 || pos + size > b.length) fail('corrupt manifest')
    if (type === 0x0001) {
      const count = v.getUint32(pos + 8, true)
      const utf8 = (v.getUint32(pos + 16, true) & 0x100) !== 0
      const start = pos + v.getUint32(pos + 20, true)
      if (count > 100000) fail('corrupt manifest')
      strings = []
      for (let i = 0; i < count; i++) {
        let p = start + v.getUint32(pos + 28 + i * 4, true)
        if (utf8) {
          if (v.getUint8(p++) & 0x80) p++ // character count (1 or 2 bytes), unused
          let len = v.getUint8(p++)
          if (len & 0x80) len = ((len & 0x7f) << 8) | v.getUint8(p++)
          strings.push(new TextDecoder().decode(b.subarray(p, p + len)))
        } else {
          let len = v.getUint16(p, true)
          p += 2
          if (len & 0x8000) {
            len = ((len & 0x7fff) << 16) | v.getUint16(p, true)
            p += 2
          }
          strings.push(new TextDecoder('utf-16le').decode(b.subarray(p, p + len * 2)))
        }
      }
    } else if (type === 0x0102) {
      const tag = str(v.getInt32(pos + 20, true))
      const attrStart = pos + 16 + v.getUint16(pos + 24, true)
      const attrSize = v.getUint16(pos + 26, true)
      const attrCount = v.getUint16(pos + 28, true)
      const attrs: Attr[] = []
      for (let i = 0; i < attrCount; i++) {
        const a = attrStart + i * attrSize
        const dataType = v.getUint8(a + 15)
        const raw = v.getInt32(a + 8, true)
        // 0x03 is a string; 0x10 and 0x11 are integers; anything else (references, booleans) is left as a number
        attrs.push({
          name: str(v.getInt32(a + 4, true)),
          value: dataType === 0x03 ? str(raw) : v.getUint32(a + 16, true),
        })
      }
      onElement(tag, attrs)
    }
    pos += size
  }
}

export async function readApkInfo(src: RangeReader): Promise<ApkInfo> {
  let packageName = ''
  let versionName = ''
  let versionCode: number | null = null
  let minSdk = 1
  let targetSdk: number | null = null
  walkBinaryXml(await manifestBytes(src), (tag, attrs) => {
    for (const { name, value } of attrs) {
      if (tag === 'manifest') {
        if (name === 'package' && typeof value === 'string') packageName = value
        else if (name === 'versionName' && typeof value === 'string') versionName = value
        else if (name === 'versionCode' && typeof value === 'number') versionCode = value
      } else if (tag === 'uses-sdk' && typeof value === 'number') {
        if (name === 'minSdkVersion') minSdk = value
        else if (name === 'targetSdkVersion') targetSdk = value
      }
    }
  })
  if (!packageName || versionCode === null) fail('manifest has no package or versionCode')
  return {
    packageName,
    versionName: versionName || String(versionCode),
    versionCode: versionCode!,
    minSdk,
    targetSdk,
  }
}
