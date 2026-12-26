import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { api, ApiError, type Me } from '../api'
import Qr from '../components/Qr'
import type { Channel } from '../../shared/channels'

interface Build {
  id: string
  versionName: string
  versionCode: number
  androidVersion: string | null
  size: number
  notes: string | null
  tags: string[]
  channel: string
  createdAt: number
  downloads: number
}
interface PublicApp {
  name: string
  slug: string
  packageName: string
  description: string | null
  visibility: 'public' | 'testers'
  hasIcon: boolean
  channels: Record<Channel, number>
  builds: Build[]
}

const LABELS: Record<Channel, string> = { dev: 'Dev', qa: 'QA', release: 'Release' }
// Tab order: the channel testers want most comes first.
const TABS: Channel[] = ['release', 'qa', 'dev']

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`
const day = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function Notes({ build }: { build: Build }) {
  return (
    <>
      {build.tags.length > 0 && (
        <p className="chips">
          {build.tags.map((t) => (
            <span key={t} className="chip">
              {t}
            </span>
          ))}
        </p>
      )}
      {build.notes && <p className="notes">{build.notes}</p>}
    </>
  )
}

// The page testers open to install. A testers-only app answers 404 to anyone not allowed, so a 404 here
// asks for sign-in (or says the person has no access) instead of saying whether the app exists.
export default function AppPage({ me }: { me: Me | null }) {
  const { slug = '' } = useParams()
  const k = useSearchParams()[0].get('k')
  const [app, setApp] = useState<PublicApp | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [picked, setPicked] = useState<Channel | null>(null)

  useEffect(() => {
    api<PublicApp>(`/public/apps/${encodeURIComponent(slug)}${k ? `?k=${encodeURIComponent(k)}` : ''}`)
      .then(setApp)
      .catch((err) =>
        setError(err instanceof ApiError ? err : new ApiError('error', 'Could not load the app.')),
      )
  }, [slug, k])

  if (error) {
    return (
      <main className="auth">
        <Link to="/" className="brand">
          TestFlare
        </Link>
        <section className="card">
          <h1>App not available</h1>
          {error.code === 'not_found' && k ? (
            <p className="muted">This link has expired or is not valid. Ask for a new one.</p>
          ) : error.code === 'not_found' ? (
            <p className="muted">
              This app does not exist, or it is only for invited testers.
              {me ? ` You are signed in as ${me.user.email}; ask for an invite to that address.` : ''}
            </p>
          ) : (
            <p className="error">{error.message}</p>
          )}
          {!me && (
            <Link className="button primary" to={`/signin?next=${encodeURIComponent(`/a/${slug}`)}`}>
              Sign in
            </Link>
          )}
        </section>
      </main>
    )
  }
  if (!app) return <div className="loading" aria-busy="true" />

  const have = TABS.filter((ch) => app.channels[ch] > 0)
  // Release if it has builds, else the first channel that does.
  const channel = picked ?? (app.channels.release > 0 ? 'release' : (have[0] ?? 'release'))
  const [latest, ...older] = app.builds.filter((b) => b.channel === channel)
  const key = k ? `?k=${encodeURIComponent(k)}` : ''
  const url = `/api/public/apps/${app.slug}/download/`
  const pageUrl = window.location.href
  return (
    <main className="store">
      <header className="store-head">
        {app.hasIcon ? (
          <img
            className="store-icon"
            src={`/api/public/apps/${app.slug}/icon${key}`}
            alt=""
            width={96}
            height={96}
          />
        ) : (
          <div className="store-icon blank" aria-hidden="true">
            {app.name.slice(0, 1).toUpperCase()}
          </div>
        )}
        <div>
          <h1>{app.name}</h1>
          <p className="muted">{app.packageName}</p>
          {app.visibility === 'testers' && <span className="badge">Testers only</span>}
        </div>
      </header>

      {have.length > 1 && (
        <div className="tabs" role="tablist" aria-label="Channel">
          {TABS.map((ch) => (
            <button
              key={ch}
              type="button"
              role="tab"
              aria-selected={ch === channel}
              className={ch === channel ? 'tab active' : 'tab'}
              onClick={() => setPicked(ch)}
            >
              {LABELS[ch]} <span className="muted">{app.channels[ch]}</span>
            </button>
          ))}
        </div>
      )}

      {!latest ? (
        <p className="card muted">
          {app.builds.length ? 'No builds in this channel yet.' : 'No builds yet. Check back soon.'}
        </p>
      ) : (
        <>
          <ul className="facts">
            <li>
              <strong>{latest.versionName}</strong>
              <span>Version</span>
            </li>
            <li>
              <strong>{mb(latest.size)}</strong>
              <span>Size</span>
            </li>
            <li>
              <strong>{latest.androidVersion ? `${latest.androidVersion}+` : 'Any'}</strong>
              <span>Android</span>
            </li>
            <li>
              <strong>{latest.downloads}</strong>
              <span>Downloads</span>
            </li>
          </ul>
          <div className="install">
            <a className="button primary big" href={url + latest.id + key}>
              Install
            </a>
            <figure className="qr-box">
              <Qr value={pageUrl} label={`QR code that opens ${app.name} on your phone`} />
              <figcaption className="muted">Scan with your phone to install</figcaption>
            </figure>
          </div>
          {app.description && <p>{app.description}</p>}
          <section className="card">
            <h2>What&apos;s new</h2>
            <p className="muted">
              {latest.versionName} · {day(latest.createdAt)}
            </p>
            <Notes build={latest} />
            {!latest.tags.length && !latest.notes && <p className="muted">No release notes.</p>}
          </section>
          {older.length > 0 && (
            <section className="card">
              <h2>Older versions</h2>
              <ul className="older">
                {older.map((b) => (
                  <li key={b.id}>
                    <div>
                      <strong>{b.versionName}</strong>{' '}
                      <span className="muted">
                        · {day(b.createdAt)} · {mb(b.size)}
                      </span>
                      <Notes build={b} />
                    </div>
                    <a href={url + b.id + key}>Download</a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  )
}
