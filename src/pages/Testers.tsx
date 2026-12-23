import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, type Me } from '../api'
import { useToast } from '../components/Toast'
import type { AppRow } from './Apps'

interface Tester {
  email: string
  invitedAt: number
  acceptedAt: number | null
}

// Testers of one app: invite by email, see who has opened the invitation, remove access.
export default function Testers({ me }: { me: Me }) {
  const toast = useToast()
  const [apps, setApps] = useState<AppRow[]>([])
  const [appId, setAppId] = useState('')
  const [list, setList] = useState<Tester[]>([])
  const [error, setError] = useState<string | null>(null)
  const canManage = !!me.company && me.company.role !== 'member'

  useEffect(() => {
    if (!canManage) return
    api<{ apps: AppRow[] }>('/apps')
      .then((r) => {
        const testersApps = r.apps.filter((a) => a.visibility === 'testers')
        setApps(testersApps)
        setAppId((id) => id || testersApps[0]?.id || '')
      })
      .catch(() => {})
  }, [canManage])

  const load = useCallback(() => {
    if (!appId) return
    api<{ testers: Tester[] }>(`/apps/${appId}/testers`)
      .then((r) => setList(r.testers))
      .catch(() => {})
  }, [appId])
  useEffect(load, [load])

  async function act(path: string, email: string, form?: HTMLFormElement) {
    setError(null)
    try {
      await api(`/apps/${appId}/testers${path}`, { email })
      form?.reset()
      toast(path ? 'Access removed' : 'Invitation sent')
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.')
    }
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void act('', String(new FormData(event.currentTarget).get('email')), event.currentTarget)
  }

  if (!canManage) return null
  return (
    <section className="card">
      <h2>Testers</h2>
      {apps.length === 0 ? (
        <p className="muted">Set an app to &quot;Testers only&quot; to invite testers to it.</p>
      ) : (
        <>
          <p className="muted">Invited people sign in with that email address to install the app.</p>
          <form className="row" onSubmit={invite}>
            <select value={appId} onChange={(e) => setAppId(e.target.value)} aria-label="App">
              {apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <input name="email" type="email" placeholder="tester@example.com" required />
            <button className="primary">Invite</button>
          </form>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {list.length === 0 ? (
            <p className="muted">No testers yet.</p>
          ) : (
            <ul className="tokens">
              {list.map((t) => (
                <li key={t.email}>
                  {t.email} <span className="badge">{t.acceptedAt ? 'Joined' : 'Invited'}</span>
                  <button className="link" onClick={() => act('/remove', t.email)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
