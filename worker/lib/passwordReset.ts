import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { auditStatement } from './audit'
import { hashPassword, randomToken, sha256 } from './crypto'
import { sendEmail } from './email'
import { ApiError } from './errors'

export const RESET_TTL_MS = 60 * 60 * 1000
export const RESET_COOLDOWN_MS = 60 * 1000

/**
 * Emails a reset link when the address has an account. Does nothing visible otherwise, so the endpoint
 * can't be used to find out who has an account. A new request replaces earlier links.
 */
export async function sendPasswordReset(c: Context<AppEnv>, email: string, ip: string) {
  const db = c.env.DB
  const user = await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>()
  if (!user) return
  const now = Date.now()
  const last = await db
    .prepare('SELECT MAX(created_at) AS at FROM password_resets WHERE user_id = ?')
    .bind(user.id)
    .first<{ at: number | null }>()
  if (last?.at && now - last.at < RESET_COOLDOWN_MS) return // too soon: keep the earlier link
  const token = randomToken()
  await db.batch([
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(user.id),
    db
      .prepare(
        'INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(crypto.randomUUID(), user.id, await sha256(token), now + RESET_TTL_MS, now),
    auditStatement(db, { action: 'user.password_reset_requested', userId: user.id, ip }),
  ])
  const link = `${new URL(c.req.url).origin}/reset?token=${token}`
  await sendEmail(
    c.env,
    email,
    'Reset your TestFlare password',
    `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto">
<h2>Reset your password</h2>
<p><a href="${link}">Choose a new password</a>. The link works once and expires in 1 hour.</p>
<p style="color:#666;font-size:13px">If you didn't ask for this, ignore this email. Your password stays as it is.</p></div>`,
    `Choose a new TestFlare password: ${link}\nThe link works once and expires in 1 hour.\nIf you didn't ask for this, ignore this email.`,
  )
}

/** Sets a new password from an emailed token, then signs the user out everywhere. */
export async function resetPassword(db: D1Database, token: unknown, newPassword: string, ip: string) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) {
    throw new ApiError(400, 'invalid_link', 'This reset link is not valid.')
  }
  const row = await db
    .prepare('SELECT id, user_id, expires_at FROM password_resets WHERE token_hash = ?')
    .bind(await sha256(token))
    .first<{ id: string; user_id: string; expires_at: number }>()
  if (!row) throw new ApiError(400, 'invalid_link', 'This reset link is not valid or was already used.')
  if (row.expires_at <= Date.now()) {
    await db.prepare('DELETE FROM password_resets WHERE id = ?').bind(row.id).run()
    throw new ApiError(400, 'link_expired', 'This reset link has expired. Request a new one.')
  }
  // The delete is the single-use gate: with two requests at once only one removes the row.
  const used = await db.prepare('DELETE FROM password_resets WHERE id = ?').bind(row.id).run()
  if (!used.meta.changes) {
    throw new ApiError(400, 'invalid_link', 'This reset link is not valid or was already used.')
  }
  await db.batch([
    // Following the link proves control of the mailbox, so it also confirms the email.
    db
      .prepare(
        'UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?',
      )
      .bind(await hashPassword(newPassword), Date.now(), row.user_id),
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(row.user_id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id),
    auditStatement(db, { action: 'user.password_reset', userId: row.user_id, ip }),
  ])
  return row.user_id
}
