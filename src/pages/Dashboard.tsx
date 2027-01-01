import { useState } from 'react'
import { Link, Navigate, NavLink, Route, Routes } from 'react-router'
import { api, ApiError, type Me, type Subscription } from '../api'
import ThemeToggle from '../components/ThemeToggle'
import { useToast } from '../components/Toast'
import Apps from './Apps'
import Settings from './Settings'
import Team from './Team'
import Testers from './Testers'
import Tokens from './Tokens'
import Upload from './Upload'

const formatDate = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

function AccessCard({ me, onChange }: { me: Me; onChange: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sub: Subscription = me.subscription
  const canStart = me.company && me.company.role !== 'member'

  async function start() {
    setBusy(true)
    setError(null)
    try {
      await api('/company/subscription/start', {})
      toast('Access started')
      onChange()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start access.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <h2>Access</h2>
      {sub.status === 'none' && (
        <>
          <p className="muted">Start your 7-day access to upload builds and create access tokens.</p>
          {canStart ? (
            <button className="primary" onClick={start} disabled={busy}>
              {busy ? 'Starting…' : 'Start 7-day access'}
            </button>
          ) : (
            <p className="muted">Ask your company owner to start access.</p>
          )}
        </>
      )}
      {sub.status === 'active' && (
        <p>
          <span className="badge ok">Active</span> {sub.daysLeft} {sub.daysLeft === 1 ? 'day' : 'days'} left ·
          ends {formatDate(sub.endsAt)}
        </p>
      )}
      {sub.status === 'expired' && (
        <p>
          <span className="badge warn">Ended</span> Access ended on {formatDate(sub.endsAt)}. Install pages
          keep working; uploads are paused.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

const NAV = [
  { to: '/', label: 'Apps', end: true },
  { to: '/builds', label: 'Builds' },
  { to: '/tokens', label: 'Tokens' },
  { to: '/testers', label: 'Testers' },
  { to: '/settings', label: 'Settings' },
]

// The signed-in shell: top bar, navigation (a bottom bar on phones) and one screen per section.
export default function Dashboard({ me, onChange }: { me: Me; onChange: () => void }) {
  async function signOut() {
    await api('/auth/logout', {}).catch(() => {})
    onChange()
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">TestFlare</span>
        <span className="who">
          {me.company?.name} · <Link to="/docs">Docs</Link>
        </span>
      </header>
      <nav className="nav" aria-label="Main">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end}>
            {n.label}
          </NavLink>
        ))}
      </nav>
      <main className="dashboard">
        <Routes>
          <Route index element={<Apps me={me} />} />
          <Route path="builds" element={<Upload me={me} />} />
          <Route path="tokens" element={<Tokens me={me} />} />
          <Route
            path="testers"
            element={
              <>
                <Testers me={me} />
                <Team me={me} />
              </>
            }
          />
          <Route
            path="settings"
            element={
              <>
                <AccessCard me={me} onChange={onChange} />
                <section className="card">
                  <h2>Account</h2>
                  <p className="muted">
                    {me.user.name ? `${me.user.name} · ${me.user.email}` : me.user.email}
                  </p>
                  <ThemeToggle />
                  <p>
                    <button className="primary" onClick={signOut}>
                      Sign out
                    </button>
                  </p>
                </section>
                <Settings me={me} />
              </>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  )
}
