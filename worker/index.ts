// TestFlare API (everything under /api). Other paths are the web app, served from static assets.
import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import type { AppEnv, Env } from './env'
import { ApiError } from './lib/errors'
import { auth } from './routes/auth'
import { tokenCheck, tokens } from './routes/tokens'
import { company } from './routes/company'
import { apps, publicApps } from './routes/apps'
import { builds } from './routes/builds'
import { unsubscribe } from './routes/unsubscribe'
import { cleanup } from './lib/cleanup'

const MAX_JSON_BYTES = 64 * 1024

const app = new Hono<AppEnv>().basePath('/api')

app.use(secureHeaders())
// CSRF on the cookie routes, on top of SameSite=Lax and the JSON-only bodies: a browser always sends Origin
// on a cross-site write, so one that isn't ours is refused. Requests without Origin (CI, curl) pass.
app.use(async (c, next) => {
  const origin = c.req.header('Origin')
  const url = new URL(c.req.url)
  // Unsubscribe needs no cookie (its token is the permission), and its page's form may send "Origin: null".
  const foreign = origin && origin !== url.origin && url.pathname !== '/api/unsubscribe'
  if (foreign && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    throw new ApiError(403, 'cross_origin', 'Cross-site requests are not allowed.')
  }
  await next()
})
// Read every request body once up front (Hono caches it for the handlers), so a request refused early
// (rate limit, validation) never leaves an unread body behind on the connection. PUT carries raw files
// (icons, builds), which the handlers read themselves.
app.use(async (c, next) => {
  if (c.req.method === 'POST') {
    const text = await c.req.text().catch(() => '')
    // JSON bodies are small; the files travel as PUT. Length is checked after reading, because a chunked
    // request carries no Content-Length.
    if (text.length > MAX_JSON_BYTES) throw new ApiError(413, 'too_large', 'The request is too large.')
  }
  await next()
})
app.get('/health', (c) => c.json({ ok: true }))
app.route('/auth', auth)
app.route('/company', company)
app.route('/tokens', tokens)
app.route('/token-check', tokenCheck)
app.route('/apps', apps)
app.route('/public/apps', publicApps)
app.route('/v1', builds)
app.route('/unsubscribe', unsubscribe)

app.notFound((c) => c.json({ error: 'not_found', message: 'Not found.' }, 404))
app.onError((err, c) => {
  if (err instanceof ApiError) return c.json({ error: err.code, message: err.message }, err.status)
  console.error(err)
  return c.json({ error: 'server_error', message: 'Something went wrong. Please try again.' }, 500)
})

export default {
  fetch: app.fetch,
  // Daily cron (wrangler.jsonc triggers): removes expired sessions and uploads that were never finalized.
  scheduled: (_event: ScheduledController, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(cleanup(env))
  },
}
export { app }
