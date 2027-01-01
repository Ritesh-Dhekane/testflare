import { describe, expect, it } from 'vitest'
import { ApkError, readApkInfo, type RangeReader } from './apk'
import { manifest, zip } from './apk.fixture'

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
