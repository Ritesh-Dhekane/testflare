// Android API level -> the version people know it by (for "Requires Android 8.0+").
const VERSIONS: Record<number, string> = {
  21: '5.0',
  22: '5.1',
  23: '6.0',
  24: '7.0',
  25: '7.1',
  26: '8.0',
  27: '8.1',
  28: '9',
  29: '10',
  30: '11',
  31: '12',
  32: '12L',
  33: '13',
  34: '14',
  35: '15',
  36: '16',
}

export function androidVersion(minSdk: number | null): string | null {
  if (minSdk === null) return null
  return VERSIONS[minSdk] ?? `API ${minSdk}`
}
