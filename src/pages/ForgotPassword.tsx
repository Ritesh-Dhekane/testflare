import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api'

// Asks for a reset link. The answer is the same whether or not the address has an account.
export default function ForgotPassword() {
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const email = String(new FormData(event.currentTarget).get('email'))
    setBusy(true)
    setError(null)
    try {
      await api('/auth/forgot', { email })
      setSent(true)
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
        <h1>Forgot your password?</h1>
        {sent ? (
          <p className="muted">
            If that address has an account, a reset link is on its way. It works once and expires in 1 hour.
          </p>
        ) : (
          <>
            <p className="muted">Enter your email and we will send you a link to choose a new password.</p>
            <label>
              Email
              <input name="email" type="email" autoComplete="email" required />
            </label>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Please wait…' : 'Send reset link'}
            </button>
          </>
        )}
        <p className="muted switch">
          <Link to="/signin">Back to sign in</Link>
        </p>
      </form>
    </main>
  )
}
