import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, type Me, type Subscription } from '../api'
import { useToast } from '../components/Toast'

interface CompanySettings {
  name: string
  slug: string
  role: 'owner' | 'admin'
  subscription: Subscription
}

interface Entry {
  id: number
  action: string
  detail: Record<string, unknown> | null
  ip: string | null
  at: number
  userEmail: string | null
}

interface Page {
  entries: Entry[]
  next: number | null
}

const FILTERS = [
  { value: '', label: 'All activity' },
  { value: 'user.', label: 'Sign-in' },
  { value: 'token.', label: 'Tokens' },
  { value: 'app.', label: 'Apps' },
  { value: 'team.', label: 'Team' },
]

// Plain words for the actions we record; anything else is shown as stored.
const WORDS: Record<string, string> = {
  'user.signup': 'Signed up',
  'user.login': 'Signed in',
  'user.google_login': 'Signed in with Google',
  'user.login_failed': 'Failed sign-in',
  'user.password_reset_requested': 'Asked for a password reset',
  'user.password_reset': 'Reset password',
  'subscription.start': 'Started access',
  'company.rename': 'Renamed the company',
  'team.invite': 'Invited a teammate',
  'team.join': 'Joined the team',
  'team.remove': 'Removed a teammate',
  'token.create': 'Created a token',
  'token.revoke': 'Revoked a token',
  'app.create': 'Created an app',
  'app.update': 'Changed app settings',
  'app.archive': 'Archived an app',
  'app.unarchive': 'Restored an app',
  'tester.invite': 'Invited a tester',
  'tester.remove': 'Removed a tester',
  'link.create': 'Created an install link',
  'build.upload': 'Uploaded a build',
  'build.delete': 'Deleted a build',
}

// A short hint from the stored detail: the most readable field we know of.
function summary(detail: Entry['detail']) {
  if (!detail) return ''
  if (typeof detail.from === 'string' && typeof detail.to === 'string') return `${detail.from} → ${detail.to}`
  const pick = detail.email ?? detail.name ?? detail.slug ?? detail.versionCode ?? detail.visibility
  return pick === undefined ? '' : String(pick)
}

const formatDate = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })

function Company() {
  const toast = useToast()
  const [info, setInfo] = useState<CompanySettings | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api<CompanySettings>('/company/settings')
      .then((s) => {
        setInfo(s)
        setName(s.name)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load settings.'))
  }, [])

  async function rename(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const r = await api<{ name: string }>('/company/settings', { name })
      setInfo((i) => (i ? { ...i, name: r.name } : i))
      setName(r.name)
      toast('Company renamed')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not rename the company.')
    } finally {
      setBusy(false)
    }
  }

  const sub = info?.subscription
  return (
    <section className="card">
      <h2>Company</h2>
      {!info && !error && <p className="muted">Loading…</p>}
      {info && (
        <>
          {info.role === 'owner' ? (
            <form className="row" onSubmit={rename}>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-label="Company name"
                minLength={2}
                maxLength={60}
                required
              />
              <button className="primary" disabled={busy || name.trim() === info.name}>
                {busy ? 'Saving…' : 'Rename'}
              </button>
            </form>
          ) : (
            <p>{info.name}</p>
          )}
          {sub?.status === 'none' && <p className="muted">Access has not been started yet.</p>}
          {sub?.status === 'active' && (
            <p className="muted">
              <span className="badge ok">Active</span> {sub.daysLeft} {sub.daysLeft === 1 ? 'day' : 'days'}{' '}
              left
            </p>
          )}
          {sub?.status === 'expired' && (
            <p className="muted">
              <span className="badge warn">Ended</span> Access has ended.
            </p>
          )}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

function Activity() {
  const [filter, setFilter] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback((action: string, before: number | null) => {
    const params = new URLSearchParams()
    if (action) params.set('action', action)
    if (before) params.set('before', String(before))
    setLoading(true)
    setError(null)
    api<Page>(`/company/audit?${params}`)
      .then((p) => {
        setEntries((old) => (before ? [...old, ...p.entries] : p.entries))
        setNext(p.next)
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load activity.'))
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => load(filter, null), [load, filter])

  return (
    <section className="card">
      <h2>Activity</h2>
      <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter activity">
        {FILTERS.map((f) => (
          <option key={f.value} value={f.value}>
            {f.label}
          </option>
        ))}
      </select>
      {entries.length > 0 && (
        <div className="table-wrap">
          <table className="activity">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td>{formatDate(e.at)}</td>
                  <td>{e.userEmail ?? '—'}</td>
                  <td>
                    {WORDS[e.action] ?? e.action}
                    {summary(e.detail) && <span className="muted"> · {summary(e.detail)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {loading && <p className="muted">Loading…</p>}
      {!loading && !error && entries.length === 0 && <p className="muted">No activity yet.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!loading && next !== null && <button onClick={() => load(filter, next)}>Load more</button>}
    </section>
  )
}

// Company name and the activity log: owners and admins only.
export default function Settings({ me }: { me: Me }) {
  if (!me.company || me.company.role === 'member') return null
  return (
    <>
      <Company />
      <Activity />
    </>
  )
}
