/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Turnstile site key (public). Unset locally: Cloudflare's always-pass test key is used. */
  readonly VITE_TURNSTILE_SITE_KEY?: string
  /** Google OAuth Web client ID (public). Unset: the Google button is hidden. */
  readonly VITE_GOOGLE_CLIENT_ID?: string
}
