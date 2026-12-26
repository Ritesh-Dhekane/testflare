import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { api, ApiError, nextPath } from '../api'
import GoogleButton, { GOOGLE_CLIENT_ID } from '../components/GoogleButton'
import Turnstile from '../components/Turnstile'

// Sign up and sign in share one form: sign up adds name and company.
export default function AuthForm({
  mode,
  onDone,
}: {
  mode: 'signup' | 'login'
  onDone: () => void | Promise<void>
}) {
  const signup = mode === 'signup'
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const after = nextPath(params)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)

  async function google(credential: string) {
    setBusy(true)
    setError(null)
    try {
      await api('/auth/google', { credential })
      await onDone()
      navigate(after, { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError(null)
    try {
      await api(signup ? '/auth/signup' : '/auth/login', { ...form, turnstileToken: token })
      await onDone()
      navigate(after, { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.')
      setToken(null)
      setResetKey((k) => k + 1) // a Turnstile token works once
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
        <h1>{signup ? 'Create your company account' : 'Sign in'}</h1>
        <p className="muted">
          {signup ? 'Share Android test builds with your team in minutes.' : 'Welcome back.'}
        </p>
        {signup && (
          <>
            <label>
              Your name
              <input name="name" autoComplete="name" required maxLength={80} />
            </label>
            <label>
              Company name
              <input name="companyName" autoComplete="organization" required minLength={2} maxLength={60} />
            </label>
          </>
        )}
        <label>
          Work email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={signup ? 'new-password' : 'current-password'}
            required
            minLength={signup ? 10 : undefined}
          />
          {signup && <span className="hint">At least 10 characters.</span>}
        </label>
        {!signup && (
          <p className="muted switch">
            <Link to="/forgot">Forgot your password?</Link>
          </p>
        )}
        <Turnstile onToken={setToken} resetKey={resetKey} />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary" disabled={busy || !token}>
          {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
        </button>
        {GOOGLE_CLIENT_ID && (
          <>
            <p className="muted or">or</p>
            <GoogleButton onCredential={google} />
          </>
        )}
        <p className="muted switch">
          {signup ? (
            <>
              Already have an account? <Link to={`/signin${location.search}`}>Sign in</Link>
            </>
          ) : (
            <>
              New to TestFlare? <Link to={`/signup${location.search}`}>Create an account</Link>
            </>
          )}
        </p>
      </form>
    </main>
  )
}
