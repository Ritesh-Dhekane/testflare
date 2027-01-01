// The link in build emails. No sign-in: the random token is the permission, and all it can do is stop these
// emails for one tester of one app. GET only asks, because mail scanners open links.
import { Hono } from 'hono'
import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { escape } from '../lib/invites'

export const unsubscribe = new Hono<AppEnv>()

const find = (c: Context<AppEnv>) =>
  c.env.DB.prepare('SELECT a.name FROM testers t JOIN apps a ON a.id = t.app_id WHERE t.unsub_token = ?')
    .bind(c.req.query('token') ?? '')
    .first<{ name: string }>()

const page = (c: Context<AppEnv>, body: string, status: 200 | 404 = 200) =>
  c.html(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>TestFlare emails</title><body style="font-family:system-ui,sans-serif;max-width:420px;margin:48px auto;padding:0 16px">${body}</body></html>`,
    status,
    { 'Cache-Control': 'no-store' },
  )
const unknown = (c: Context<AppEnv>) => page(c, '<p>This link is not valid any more.</p>', 404)

unsubscribe.get('/', async (c) => {
  const app = await find(c)
  if (!app) return unknown(c)
  // No action attribute: the form posts back to this same address, token included.
  return page(
    c,
    `<p>Stop emails about new builds of <strong>${escape(app.name)}</strong>?</p>
<form method="post"><button>Stop emails</button></form>`,
  )
})

unsubscribe.post('/', async (c) => {
  const app = await find(c)
  if (!app) return unknown(c)
  await c.env.DB.prepare('UPDATE testers SET unsubscribed_at = ? WHERE unsub_token = ?')
    .bind(Date.now(), c.req.query('token'))
    .run()
  return page(c, `<p>Done. You will get no more emails about new builds of ${escape(app.name)}.</p>`)
})
