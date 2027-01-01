import type { Env } from '../env'
import { sendEmail } from './email'

export const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** The invitation email: one link, to sign in with the invited address. */
export async function sendInvite(env: Env, to: string, what: string, link: string) {
  await sendEmail(
    env,
    to,
    `You're invited to ${what} on TestFlare`,
    `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto">
<h2>You're invited</h2>
<p>You have been invited to ${escape(what)}.</p>
<p><a href="${link}">Open the invitation</a> and sign in or sign up with this email address (${escape(to)}).</p></div>`,
    `You have been invited to ${what} on TestFlare.\nOpen ${link} and sign in or sign up with ${to}.`,
  )
}
