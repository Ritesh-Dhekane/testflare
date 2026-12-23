// TestFlare API (everything under /api). Other paths are the web app, served from static assets.
import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import type { AppEnv } from './env'
import { ApiError } from './lib/errors'
import { auth } from './routes/auth'
import { tokenCheck, tokens } from './routes/tokens'
import { company } from './routes/company'
import { apps, publicApps } from './routes/apps'
import { builds } from './routes/builds'

const app = new Hono<AppEnv>().basePath('/api')

app.use(secureHeaders())
// Read every request body once up front (Hono caches it for the handlers), so a request refused early
// (rate limit, validation) never leaves an unread body behind on the connection. PUT carries raw files
// (icons, builds), which the handlers read themselves.
app.use(async (c, next) => {
  if (c.req.method === 'POST') await c.req.text().catch(() => '')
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

app.notFound((c) => c.json({ error: 'not_found', message: 'Not found.' }, 404))
app.onError((err, c) => {
  if (err instanceof ApiError) return c.json({ error: err.code, message: err.message }, err.status)
  console.error(err)
  return c.json({ error: 'server_error', message: 'Something went wrong. Please try again.' }, 500)
})

export default app
