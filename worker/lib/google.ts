import { ApiError } from './errors'

export interface GoogleProfile {
  sub: string
  email: string
  name: string | null
}

/** Checks the claims of a Google ID token: our client, Google as issuer, not expired, email confirmed by Google. */
export function profileFromClaims(
  claims: Record<string, unknown>,
  clientId: string,
  nowMs: number,
): GoogleProfile {
  const bad = () => new ApiError(401, 'google_invalid', 'Google sign-in failed. Please try again.')
  const issOk = claims.iss === 'accounts.google.com' || claims.iss === 'https://accounts.google.com'
  if (!clientId || claims.aud !== clientId || !issOk) throw bad()
  if (!(Number(claims.exp) * 1000 > nowMs)) throw bad()
  if (
    String(claims.email_verified) !== 'true' ||
    typeof claims.email !== 'string' ||
    typeof claims.sub !== 'string'
  ) {
    throw bad()
  }
  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    name: typeof claims.name === 'string' ? claims.name.slice(0, 80) : null,
  }
}

// shortcut: Google's tokeninfo endpoint checks the signature for us (one extra request per sign-in);
// switch to verifying against Google's public keys (JWKS) locally if sign-in volume ever matters.
export async function verifyGoogleCredential(credential: unknown, clientId: string): Promise<GoogleProfile> {
  if (!clientId) throw new ApiError(503, 'google_not_configured', 'Google sign-in is not set up yet.')
  if (typeof credential !== 'string' || credential.length < 20 || credential.length > 4000) {
    throw new ApiError(400, 'google_invalid', 'Google sign-in failed. Please try again.')
  }
  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
  )
  if (!res.ok) throw new ApiError(401, 'google_invalid', 'Google sign-in failed. Please try again.')
  return profileFromClaims(await res.json<Record<string, unknown>>(), clientId, Date.now())
}
