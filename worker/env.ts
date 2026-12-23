// Cloudflare bindings (wrangler.jsonc) and secrets (.dev.vars locally, `wrangler secret put` in production).
export interface Env {
  DB: D1Database
  BUILDS: R2Bucket
  KV: KVNamespace
  TURNSTILE_SECRET: string
  // Brevo API key and the verified sender address. Empty locally: emails are printed to the console.
  BREVO_API_KEY?: string
  MAIL_FROM: string
  // OAuth Web client ID from Google Cloud (public value). Empty = Google sign-in is off.
  GOOGLE_CLIENT_ID: string
}

export interface SessionUser {
  id: string
  email: string
  name: string | null
  emailVerified: boolean
}

export type AppEnv = {
  Bindings: Env
  Variables: {
    user: SessionUser
    token: { id: string; companyId: string; appId: string | null }
    // Who is calling an upload route: a signed-in member (dashboard) or an access token (CI).
    actor: { companyId: string; userId: string | null; tokenId: string | null; appScope: string | null }
  }
}
