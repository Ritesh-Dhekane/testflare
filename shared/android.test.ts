import { describe, expect, it } from 'vitest'
import { androidVersion } from './android'

describe('androidVersion', () => {
  it('maps known API levels and falls back for new ones', () => {
    expect(androidVersion(26)).toBe('8.0')
    expect(androidVersion(99)).toBe('API 99')
    expect(androidVersion(null)).toBeNull()
  })
})
