// Build files live in R2, all behind this module. Locally (and in production, for now) the upload goes
// through the Worker, which streams it straight into the bucket. Direct-to-R2 presigned PUT URLs need an
// R2 API key (S3 credentials); only `startUrl` and `put` would change when those are added.
import { ApkError, type RangeReader } from '../../shared/apk'

export const buildKey = (companyId: string, appId: string, buildId: string) =>
  `builds/${companyId}/${appId}/${buildId}.apk`

/** Range reads over an R2 object, for reading the APK's details without downloading it. */
export function r2Reader(bucket: R2Bucket, key: string, size: number): RangeReader {
  return {
    size,
    read: async (start, end) => {
      const obj = await bucket.get(key, { range: { offset: start, length: end - start } })
      if (!obj) throw new ApkError('Upload not found.')
      return new Uint8Array(await obj.arrayBuffer())
    },
  }
}
