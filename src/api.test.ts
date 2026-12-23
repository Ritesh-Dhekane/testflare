import { describe, expect, it } from 'vitest'
import { nextPath } from './api'

describe('nextPath', () => {
  it('allows paths on this site only', () => {
    expect(nextPath(new URLSearchParams('next=/a/demo'))).toBe('/a/demo')
    for (const bad of ['//evil.test', 'https://evil.test', '/\\evil.test', ''])
      expect(nextPath(new URLSearchParams({ next: bad }))).toBe('/')
  })
})
