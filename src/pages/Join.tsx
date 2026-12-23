import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api'

// Opened from a team invitation email: joins the company that invited the signed-in (verified) address.
export default function Join({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const [joined, setJoined] = useState(false)

  const started = useRef(false) // an invitation is used once; StrictMode runs effects twice in development
  useEffect(() => {
    if (started.current) return
    started.current = true
    api('/company/invites/accept', {})
      .then(() => {
        setJoined(true)
        onDone()
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not join the company.'))
  }, [onDone])

  return (
    <main className="auth">
      <section className="card">
        <h1>Team invitation</h1>
        {error && <p className="error">{error}</p>}
        {joined && <p>You have joined the company.</p>}
        {!error && !joined && <p className="muted">Joining…</p>}
        <Link to="/">Go to the dashboard</Link>
      </section>
    </main>
  )
}
