import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, putFile, type Me } from '../api'
import { useToast } from '../components/Toast'

export interface AppRow {
  id: string
  name: string
  slug: string
  packageName: string
  description: string | null
  visibility: 'public' | 'testers'
  keepBuilds: number
  hasIcon: number
  archivedAt: number | null
}

function AppItem({ app, canManage, reload }: { app: AppRow; canManage: boolean; reload: () => void }) {
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = (fn: () => Promise<unknown>) =>
    fn()
      .then(() => {
        setError(null)
        setEditing(false)
        toast('Saved')
        reload()
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Something went wrong.'))

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const f = new FormData(event.currentTarget)
    void run(() =>
      api(`/apps/${app.id}`, {
        name: f.get('name'),
        description: f.get('description'),
        visibility: f.get('visibility'),
        keepBuilds: Number(f.get('keepBuilds')),
      }),
    )
  }

  return (
    <li>
      {app.hasIcon ? <img src={`/api/public/apps/${app.slug}/icon`} alt="" width={32} height={32} /> : null}{' '}
      <strong>{app.name}</strong> <code>{app.packageName}</code>{' '}
      <span className="badge">{app.visibility === 'public' ? 'Public' : 'Testers only'}</span>
      {app.archivedAt && <span className="badge warn">Archived</span>}
      {app.description && <div className="muted">{app.description}</div>}
      {canManage && (
        <div>
          <button className="link" onClick={() => setEditing(!editing)}>
            {editing ? 'Cancel' : 'Edit'}
          </button>{' '}
          <button
            className="link"
            onClick={() => run(() => api(`/apps/${app.id}/${app.archivedAt ? 'unarchive' : 'archive'}`, {}))}
          >
            {app.archivedAt ? 'Restore' : 'Archive'}
          </button>{' '}
          <label className="link">
            Icon
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void run(() => putFile(`/apps/${app.id}/icon`, file))
              }}
            />
          </label>
        </div>
      )}
      {editing && (
        <form className="row" onSubmit={save}>
          <input name="name" defaultValue={app.name} required maxLength={60} aria-label="Name" />
          <input
            name="description"
            defaultValue={app.description ?? ''}
            maxLength={300}
            placeholder="Short description"
            aria-label="Description"
          />
          <select name="visibility" defaultValue={app.visibility} aria-label="Visibility">
            <option value="public">Public</option>
            <option value="testers">Testers only</option>
          </select>
          <input
            name="keepBuilds"
            type="number"
            min={1}
            max={100}
            defaultValue={app.keepBuilds}
            aria-label="Builds to keep"
          />
          <button className="primary">Save</button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </li>
  )
}

// The company's apps: create, edit, archive, icon.
export default function Apps({ me }: { me: Me }) {
  const [list, setList] = useState<AppRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const canManage = !!me.company && me.company.role !== 'member'

  const load = useCallback(() => {
    api<{ apps: AppRow[] }>('/apps')
      .then((r) => setList(r.apps))
      .catch(() => {})
  }, [])
  useEffect(load, [load])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const f = new FormData(form)
    setError(null)
    try {
      await api('/apps', {
        name: f.get('name'),
        packageName: f.get('packageName'),
        description: f.get('description'),
        visibility: f.get('visibility'),
      })
      form.reset()
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the app.')
    }
  }

  return (
    <section className="card">
      <h2>Apps</h2>
      {canManage && (
        <form className="row" onSubmit={create}>
          <input name="name" placeholder="App name" required maxLength={60} />
          <input name="packageName" placeholder="com.acme.app" required maxLength={150} />
          <input name="description" placeholder="Short description (optional)" maxLength={300} />
          <select name="visibility" aria-label="Visibility" defaultValue="public">
            <option value="public">Public</option>
            <option value="testers">Testers only</option>
          </select>
          <button className="primary">Create app</button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {list.length === 0 ? (
        <p className="muted">No apps yet.</p>
      ) : (
        <ul className="tokens">
          {list.map((a) => (
            <AppItem key={a.id} app={a} canManage={canManage} reload={load} />
          ))}
        </ul>
      )}
    </section>
  )
}
