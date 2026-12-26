import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { api, ApiError } from '../api'

// Choose a new password from the emailed link (?token=...). Success signs the user out everywhere, so
// they sign in again with the new password.
export default function ResetPassword({ onDone }: { onDone: () => void | Promise<void> }) {
  const navigate = useNavigate()
  const token = useSearchParams()[0].get('token')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = String(new FormData(event.currentTarget).get('password'))
    setBusy(true)
    setError(null)
    try {
      await api('/auth/reset', { token, password })
      await onDone() // the old session is gone: pick up the signed-out state first
      navigate('/signin', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth">
      <Link to="/" className="brand">
        TestFlare
      </Link>
      <form className="card" onSubmit={submit}>
        <h1>Choose a new password</h1>
        {token ? (
          <>
            <label>
              New password
              <input name="password" type="password" autoComplete="new-password" required minLength={10} />
              <span className="hint">At least 10 characters.</span>
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Please wait…' : 'Set password'}
            </button>
          </>
        ) : (
          <p className="muted">
            This link is not valid. <Link to="/forgot">Request a new one</Link>.
          </p>
        )}
      </form>
    </main>
  )
}
