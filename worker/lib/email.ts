import type { Env } from '../env'

// Sends mail through Brevo's HTTP API (Cloudflare Workers can't send general email). Without
// BREVO_API_KEY (local development) the message is printed to the console instead.
export async function sendEmail(env: Env, to: string, subject: string, html: string, text: string) {
  if (!env.BREVO_API_KEY) {
    console.log(`[email to ${to}] ${subject}\n${text}`)
    return
  }
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: 'TestFlare', email: env.MAIL_FROM },
      to: [{ email: to }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  })
  if (!res.ok) throw new Error(`Brevo refused the email (${res.status})`)
}
