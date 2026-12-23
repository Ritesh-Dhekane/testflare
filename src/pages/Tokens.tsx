import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, type Me } from '../api'
import { useToast } from '../components/Toast'

interface Token {
  id: string
  name: string
  prefix: string
  appName: string | null
  expiresAt: number
  lastUsedAt: number | null
  revokedAt: number | null
}

const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

// Access tokens for CI and scripts. A new token is shown once, right after it is created.
export default function Tokens({ me }: { me: Me }) {
  const toast = useToast()
  const [list, setList] = useState<Token[]>([])
  const [created, setCreated] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canManage = me.company && me.company.role !== 'member'
  const active = me.subscription.status === 'active'

  const load = useCallback(() => {
    if (!canManage) return
    api<{ tokens: Token[] }>('/tokens')
      .then((r) => setList(r.tokens))
      .catch(() => {})
  }, [canManage])
  useEffect(load, [load])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    setError(null)
    try {
      const r = await api<{ token: string }>('/tokens', { name: new FormData(form).get('name') })
      setCreated(r.token)
      form.reset()
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the token.')
    }
  }

  async function revoke(id: string) {
    await api(`/tokens/${id}/revoke`, {})
      .then(() => toast('Token revoked'))
      .catch(() => {})
    load()
  }

  if (!canManage) return null
  return (
    <section className="card">
      <h2>Access tokens</h2>
      <p className="muted">
        Used by CI, the CLI and scripts to upload builds. They end with your access period.
      </p>
      {created && (
        <p className="notice">
          Copy your token now, it will not be shown again: <code>{created}</code>
        </p>
      )}
      {active && (
        <form className="row" onSubmit={create}>
          <input name="name" placeholder="Token name, e.g. GitHub Actions" required maxLength={60} />
          <button className="primary">Create token</button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {list.length > 0 && (
        <ul className="tokens">
          {list.map((t) => (
            <li key={t.id}>
              <code>{t.prefix}…</code> {t.name} · {t.appName ?? 'all apps'} · expires {date(t.expiresAt)} ·{' '}
              {t.lastUsedAt ? `used ${date(t.lastUsedAt)}` : 'never used'}{' '}
              {t.revokedAt ? (
                <span className="badge warn">Revoked</span>
              ) : (
                <button className="link" onClick={() => revoke(t.id)}>
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
