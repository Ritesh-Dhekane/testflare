import { describe, expect, it } from 'vitest'
import { ApkError, readApkInfo, streamOf, type RangeReader } from './apk'

const u16 = (n: number) => [n & 255, (n >> 8) & 255]
const u32 = (n: number) => [...u16(n & 0xffff), ...u16((n >>> 16) & 0xffff)]

/** Minimal binary XML: <manifest package versionCode versionName><uses-sdk minSdkVersion targetSdkVersion/></manifest> */
function manifest(pkg: string, code: number, name: string): Uint8Array {
  const strings = [
    'package',
    'versionCode',
    'versionName',
    'minSdkVersion',
    'targetSdkVersion',
    'manifest',
    'uses-sdk',
    pkg,
    name,
  ]
  const str = strings.flatMap((s) => [
    ...u16(s.length),
    ...[...s].flatMap((ch) => u16(ch.charCodeAt(0))),
    0,
    0,
  ])
  const offsets: number[] = []
  let o = 0
  for (const s of strings) {
    offsets.push(o)
    o += 2 + s.length * 2 + 2
  }
  const poolSize = 28 + strings.length * 4 + str.length
  const pool = [
    ...u16(1),
    ...u16(28),
    ...u32(poolSize),
    ...u32(strings.length),
    ...u32(0),
    ...u32(0),
    ...u32(28 + strings.length * 4),
    ...u32(0),
    ...offsets.flatMap(u32),
    ...str,
  ]
  const attr = (n: number, type: number, raw: number, data: number) => [
    ...u32(-1),
    ...u32(n),
    ...u32(raw),
    ...u16(8),
    0,
    type,
    ...u32(data),
  ]
  const el = (tag: number, attrs: number[][]) => [
    ...u16(0x102),
    ...u16(16),
    ...u32(36 + attrs.length * 20),
    ...u32(1),
    ...u32(-1),
    ...u32(-1),
    ...u32(tag),
    ...u16(20),
    ...u16(20),
    ...u16(attrs.length),
    ...u16(0),
    ...u16(0),
    ...u16(0),
    ...attrs.flat(),
  ]
  const body = [
    ...pool,
    ...el(5, [attr(0, 3, 7, 7), attr(1, 0x10, -1, code), attr(2, 3, 8, 8)]),
    ...el(6, [attr(3, 0x10, -1, 21), attr(4, 0x10, -1, 34)]),
  ]
  return new Uint8Array([...u16(3), ...u16(8), ...u32(8 + body.length), ...body])
}

/** A zip with one AndroidManifest.xml entry, stored or deflated, plus a junk entry before it. */
async function zip(data: Uint8Array, deflate: boolean): Promise<Uint8Array> {
  const stored = deflate
    ? new Uint8Array(
        await new Response(streamOf(data).pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer(),
      )
    : data
  const name = [...'AndroidManifest.xml'].map((c) => c.charCodeAt(0))
  const junk = [...'junk.bin'].map((c) => c.charCodeAt(0))
  const local = (n: number[], body: Uint8Array, method: number) => [
    ...u32(0x04034b50),
    ...u16(20),
    ...u16(0),
    ...u16(method),
    ...u32(0),
    ...u32(0),
    ...u32(body.length),
    ...u32(body.length),
    ...u16(n.length),
    ...u16(0),
    ...n,
    ...body,
  ]
  const junkEntry = local(junk, new Uint8Array([1, 2, 3]), 0)
  const entry = local(name, stored, deflate ? 8 : 0)
  const central = (n: number[], body: number, raw: number, method: number, off: number) => [
    ...u32(0x02014b50),
    ...u16(20),
    ...u16(20),
    ...u16(0),
    ...u16(method),
    ...u32(0),
    ...u32(0),
    ...u32(body),
    ...u32(raw),
    ...u16(n.length),
    ...u16(0),
    ...u16(0),
    ...u16(0),
    ...u16(0),
    ...u32(0),
    ...u32(off),
    ...n,
  ]
  const cd = [
    ...central(junk, 3, 3, 0, 0),
    ...central(name, stored.length, data.length, deflate ? 8 : 0, junkEntry.length),
  ]
  const eocd = [
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(2),
    ...u16(2),
    ...u32(cd.length),
    ...u32(junkEntry.length + entry.length),
    ...u16(0),
  ]
  return new Uint8Array([...junkEntry, ...entry, ...cd, ...eocd])
}

const reader = (b: Uint8Array): RangeReader => ({ size: b.length, read: async (s, e) => b.slice(s, e) })

describe('readApkInfo', () => {
  for (const deflate of [false, true]) {
    it(`reads package, version and SDK levels (${deflate ? 'deflated' : 'stored'} manifest)`, async () => {
      const apk = await zip(manifest('com.acme.app', 42, '1.4.2'), deflate)
      expect(await readApkInfo(reader(apk))).toEqual({
        packageName: 'com.acme.app',
        versionName: '1.4.2',
        versionCode: 42,
        minSdk: 21,
        targetSdk: 34,
      })
    })
  }

  it('refuses files that are not APKs', async () => {
    await expect(
      readApkInfo(reader(new TextEncoder().encode('just some text, definitely not a zip'))),
    ).rejects.toBeInstanceOf(ApkError)
    await expect(readApkInfo(reader(new Uint8Array(10)))).rejects.toBeInstanceOf(ApkError)
  })
})
