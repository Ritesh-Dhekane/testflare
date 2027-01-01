// "A new build is ready" emails to an app's invited testers.
import type { Env } from '../env'
import { randomToken } from './crypto'
import { sendEmail } from './email'
import { escape } from './invites'
import { BUILD_EMAILS_PER_DAY, EMAILS_PER_BUILD, EMAILS_PER_COMPANY_PER_DAY } from './limits'

interface NewBuild {
  id: string
  appId: string
  companyId: string
  versionName: string
  versionCode: number
  notes: string | null
  origin: string
}

/**
 * Takes the build's share of the daily email allowance (once per build), and returns the function that does
 * the sending, or null when nothing should go out.
 */
export async function prepareBuildEmails(env: Env, build: NewBuild) {
  const db = env.DB
  const app = await db
    .prepare('SELECT name, slug, email_builds FROM apps WHERE id = ?')
    .bind(build.appId)
    .first<{ name: string; slug: string; email_builds: number }>()
  if (!app?.email_builds) return null
  const { results: testers } = await db
    .prepare('SELECT email FROM testers WHERE app_id = ? AND unsubscribed_at IS NULL ORDER BY invited_at')
    .bind(build.appId)
    .all<{ email: string }>()
  if (!testers.length) return null
  // One statement, so builds finishing at the same time can't both take the same allowance.
  const claim = await db
    .prepare(
      `INSERT INTO build_emails (build_id, company_id, day, wanted, reserved)
       SELECT ?1, ?2, ?3, ?4, MAX(0, MIN(?4, ?5,
         ?6 - (SELECT COALESCE(SUM(reserved), 0) FROM build_emails WHERE day = ?3 AND company_id = ?2),
         ?7 - (SELECT COALESCE(SUM(reserved), 0) FROM build_emails WHERE day = ?3)))
       WHERE true ON CONFLICT (build_id) DO NOTHING RETURNING reserved`,
    )
    .bind(
      build.id,
      build.companyId,
      new Date().toISOString().slice(0, 10),
      testers.length,
      EMAILS_PER_BUILD,
      EMAILS_PER_COMPANY_PER_DAY,
      BUILD_EMAILS_PER_DAY,
    )
    .first<{ reserved: number }>()
  if (!claim?.reserved) return null

  return async () => {
    const tokens = await db.batch<{ email: string; unsub_token: string }>(
      testers
        .slice(0, claim.reserved)
        .map((t) =>
          db
            .prepare(
              'UPDATE testers SET unsub_token = COALESCE(unsub_token, ?) WHERE app_id = ? AND email = ? RETURNING email, unsub_token',
            )
            .bind(randomToken(), build.appId, t.email),
        ),
    )
    const version = `${build.versionName} (${build.versionCode})`
    const link = `${build.origin}/a/${app.slug}`
    const sent = await Promise.allSettled(
      tokens
        .flatMap((r) => r.results)
        .map((t) => {
          const stop = `${build.origin}/api/unsubscribe?token=${t.unsub_token}`
          return sendEmail(
            env,
            t.email,
            `${app.name} ${version} is ready to test`.replace(/[\r\n]+/g, ' '),
            `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto">
<h2>${escape(app.name)} ${escape(version)}</h2>
${build.notes ? `<p style="white-space:pre-wrap">${escape(build.notes)}</p>` : ''}
<p><a href="${link}">Install the new build</a> (sign in with ${escape(t.email)}).</p>
<p style="font-size:12px"><a href="${stop}">Stop emails about new builds of this app</a></p></div>`,
            `${app.name} ${version} is ready to test.\n${build.notes ? `\n${build.notes}\n` : ''}\nInstall: ${link}\nStop these emails: ${stop}`,
          )
        }),
    )
    const failed = sent.filter((s) => s.status === 'rejected')
    if (failed.length) console.error(`${failed.length} build emails failed`, failed[0])
  }
}
