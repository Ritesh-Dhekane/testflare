import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { api, ApiError, type Me } from '../api'

// Email verification: type the 6-digit code, or arrive here from the emailed link (?token=...).
export default function Verify({ me, onDone }: { me: Me | null; onDone: () => void | Promise<void> }) {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const token = me && params.get('token') // the link works only for the signed-in owner of the account
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!token) return
    api('/auth/verify/link', { token })
      .then(async () => {
        await onDone()
        navigate('/', { replace: true })
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not verify. Try again.'))
  }, [token, onDone, navigate])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const code = String(new FormData(event.currentTarget).get('code'))
    setBusy(true)
    setError(null)
    try {
      await api('/auth/verify/code', { code })
      await onDone() // wait for the verified state, or the dashboard bounces back here
      navigate('/', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function resend() {
    setError(null)
    setInfo(null)
    try {
      await api('/auth/verify/send', {})
      setInfo('A new code is on its way.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send the email.')
    }
  }

  return (
    <main className="auth">
      <span className="brand">TestFlare</span>
      <form className="card" onSubmit={submit}>
        <h1>Verify your email</h1>
        {token ? (
          <p className="muted">{error ? '' : 'Verifying…'}</p>
        ) : me ? (
          <>
            <p className="muted">
              We sent a 6-digit code to <strong>{me.user.email}</strong>. It expires in 15 minutes.
            </p>
            <label>
              Code
              <input
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                required
              />
            </label>
          </>
        ) : (
          <p className="muted">
            <Link to="/signin">Sign in</Link> to verify your email, then type the code we sent or open the
            link again. If you did not create this account, ignore the email.
          </p>
        )}
        {info && <p className="muted">{info}</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!token && me && (
          <>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Checking…' : 'Verify'}
            </button>
            <p className="muted switch">
              <button type="button" className="link" onClick={resend}>
                Send a new code
              </button>
            </p>
          </>
        )}
      </form>
    </main>
  )
}
