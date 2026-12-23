import { describe, expect, it } from 'vitest'
import {
  fromBase64Url,
  hashPassword,
  randomToken,
  sha256,
  timingSafeEqual,
  toBase64Url,
  verifyPassword,
} from './crypto'
import { ApiError } from './errors'
import { subscriptionState, trialPeriod, TRIAL_DAYS } from './subscription'
import { MAX_ATTEMPTS, newCode, rowProblem } from './verification'
import { profileFromClaims } from './google'
import { bearer, newToken, TOKEN_PREFIX, tokenAllowsApp, tokenExpiry } from './tokens'
import { sniffImage } from '../routes/apps'
import * as v from './validate'

describe('passwords', () => {
  it('verifies the right password and rejects others', async () => {
    const stored = await hashPassword('correct horse battery', 1000)
    expect(stored).toMatch(/^pbkdf2\$1000\$[\w-]+\$[\w-]+$/)
    expect(await verifyPassword('correct horse battery', stored)).toBe(true)
    expect(await verifyPassword('wrong password!!', stored)).toBe(false)
  })

  it('salts every hash differently', async () => {
    expect(await hashPassword('same password', 1000)).not.toBe(await hashPassword('same password', 1000))
  })

  it('rejects malformed stored hashes', async () => {
    expect(await verifyPassword('anything', 'plain-text')).toBe(false)
  })
})

describe('tokens and hashes', () => {
  it('round-trips base64url', () => {
    const bytes = new Uint8Array([0, 255, 62, 63, 128])
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes)
  })

  it('makes long random tokens and stable hashes', async () => {
    const token = randomToken()
    expect(token).toHaveLength(43)
    expect(token).not.toBe(randomToken())
    expect(await sha256('abc')).toBe(await sha256('abc'))
    expect(timingSafeEqual('abc', 'abc')).toBe(true)
    expect(timingSafeEqual('abc', 'abd')).toBe(false)
  })
})

describe('subscription', () => {
  const day = 24 * 60 * 60 * 1000
  it('lasts 7 days from the start', () => {
    const { startsAt, endsAt } = trialPeriod(1_000)
    expect(endsAt - startsAt).toBe(TRIAL_DAYS * day)
  })

  it('is none, active with days left, then expired', () => {
    const row = { starts_at: 0, ends_at: 7 * day }
    expect(subscriptionState(null)).toEqual({ status: 'none' })
    expect(subscriptionState(row, 2.5 * day)).toMatchObject({ status: 'active', daysLeft: 5 })
    expect(subscriptionState(row, 7 * day)).toMatchObject({ status: 'expired', daysLeft: 0 })
  })
})

describe('validation', () => {
  it('normalises emails and refuses bad ones', () => {
    expect(v.email('  Ravi@Example.COM ')).toBe('ravi@example.com')
    expect(() => v.email('not-an-email')).toThrow(ApiError)
  })

  it('needs a 10+ character password', () => {
    expect(() => v.password('short')).toThrow(ApiError)
    expect(v.password('long enough pw')).toBe('long enough pw')
  })

  it('makes URL slugs', () => {
    expect(v.slugify('Acme Labs Pvt. Ltd.')).toBe('acme-labs-pvt-ltd')
    expect(v.slugify('!!!')).toBe('company')
  })
})

describe('email verification', () => {
  it('makes 6-digit numeric codes', () => {
    for (let i = 0; i < 50; i++) expect(newCode()).toMatch(/^\d{6}$/)
  })

  it('refuses expired codes and codes with too many attempts', () => {
    const now = 1_000_000
    expect(rowProblem({ expires_at: now + 1, attempts: 0 }, now)).toBeNull()
    expect(rowProblem({ expires_at: now, attempts: 0 }, now)).toMatch(/expired/)
    expect(rowProblem({ expires_at: now + 1, attempts: MAX_ATTEMPTS }, now)).toMatch(/Too many/)
  })
})

describe('google id token claims', () => {
  const now = 1_000_000_000
  const ok = {
    iss: 'https://accounts.google.com',
    aud: 'client-1',
    exp: String(now / 1000 + 60),
    email: 'Dev@Example.com',
    email_verified: 'true',
    sub: '123',
    name: 'Dev',
  }

  it('accepts good claims and lower-cases the email', () => {
    expect(profileFromClaims(ok, 'client-1', now)).toEqual({
      sub: '123',
      email: 'dev@example.com',
      name: 'Dev',
    })
  })

  it('refuses another client, expired tokens and unconfirmed emails', () => {
    expect(() => profileFromClaims({ ...ok, aud: 'other' }, 'client-1', now)).toThrow(ApiError)
    expect(() => profileFromClaims({ ...ok, exp: String(now / 1000 - 1) }, 'client-1', now)).toThrow(ApiError)
    expect(() => profileFromClaims({ ...ok, email_verified: 'false' }, 'client-1', now)).toThrow(ApiError)
    expect(() => profileFromClaims(ok, '', now)).toThrow(ApiError)
  })
})

describe('access tokens', () => {
  it('has the recognisable prefix and stores only a hash', async () => {
    const t = await newToken()
    expect(t.token.startsWith(TOKEN_PREFIX)).toBe(true)
    expect(t.token.startsWith(t.prefix)).toBe(true)
    expect(t.hash).toBe(await sha256(t.token))
    expect(t.hash).not.toContain(t.token)
  })

  it('never outlives the access period', () => {
    const day = 86_400_000
    expect(tokenExpiry(0, undefined, 7 * day)).toBe(7 * day)
    expect(tokenExpiry(0, 3, 7 * day)).toBe(3 * day)
    expect(tokenExpiry(0, 30, 7 * day)).toBe(7 * day)
    expect(() => tokenExpiry(0, 0, 7 * day)).toThrow(ApiError)
    expect(() => tokenExpiry(0, 'x', 7 * day)).toThrow(ApiError)
  })

  it('reads bearer tokens and checks app scope', () => {
    expect(bearer('Bearer tf_live_abc')).toBe('tf_live_abc')
    expect(bearer('Bearer something_else')).toBeNull()
    expect(bearer(undefined)).toBeNull()
    expect(tokenAllowsApp(null, 'a1')).toBe(true)
    expect(tokenAllowsApp('a1', 'a1')).toBe(true)
    expect(tokenAllowsApp('a2', 'a1')).toBe(false)
  })
})

describe('app icons', () => {
  it('recognises images by their first bytes only', () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10]))).toBe('image/png')
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffImage(new TextEncoder().encode('RIFF1234WEBPVP8 '))).toBe('image/webp')
    expect(sniffImage(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull()
  })
})
