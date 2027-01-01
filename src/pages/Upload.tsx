import { useCallback, useEffect, useState, type DragEvent, type FormEvent } from 'react'
import { api, ApiError, type Me } from '../api'
import { blobReader, MAX_APK_BYTES, readApkInfo, type ApkInfo } from '../../shared/apk'
import { CHANNELS, type Channel } from '../../shared/channels'
import { useToast } from '../components/Toast'
import type { AppRow } from './Apps'

const TAGS = ['Bug fixes', 'Security update', 'New feature', 'Performance']
const LABELS: Record<Channel, string> = { dev: 'Dev', qa: 'QA', release: 'Release' }
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

interface Build {
  id: string
  versionName: string
  versionCode: number
  size: number
  notes: string | null
  tags: string[]
  channel: string
  createdAt: number
  notEmailed: number
}

/** PUTs the file with progress (fetch can't report upload progress). */
function putWithProgress(url: string, file: File, onProgress: (done: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    xhr.withCredentials = true
    xhr.upload.onprogress = (e) => onProgress(e.loaded / e.total)
    xhr.onload = () => {
      if (xhr.status < 300) return resolve()
      const data = JSON.parse(xhr.responseText || '{}')
      reject(new ApiError(data.error ?? 'error', data.message ?? 'Upload failed.'))
    }
    xhr.onerror = () => reject(new ApiError('network', 'Network error during upload.'))
    xhr.send(file)
  })
}

// Upload a build: drop the APK, check its details, add notes, send. Lists the app's builds below.
export default function Upload({ me }: { me: Me }) {
  const [apps, setApps] = useState<AppRow[]>([])
  const [appId, setAppId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [info, setInfo] = useState<ApkInfo | null>(null)
  const [tags, setTags] = useState<string[]>([])
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [builds, setBuilds] = useState<Build[]>([])
  const [storage, setStorage] = useState<{ used: number; limit: number } | null>(null)
  const app = apps.find((a) => a.id === appId)
  const toast = useToast()

  useEffect(() => {
    api<{ apps: AppRow[] }>('/apps')
      .then((r) => {
        const live = r.apps.filter((a) => !a.archivedAt)
        setApps(live)
        setAppId((current) => current || live[0]?.id || '')
      })
      .catch(() => {})
  }, [])

  const loadStorage = useCallback(() => {
    api<{ used: number; limit: number }>('/company/storage')
      .then(setStorage)
      .catch(() => {})
  }, [])
  useEffect(loadStorage, [loadStorage])

  const loadBuilds = useCallback(() => {
    if (!appId) return
    api<{ builds: Build[] }>(`/v1/apps/${appId}/builds`)
      .then((r) => setBuilds(r.builds))
      .catch(() => setBuilds([]))
  }, [appId])
  useEffect(loadBuilds, [loadBuilds])

  async function remove(b: Build) {
    if (!window.confirm(`Delete version ${b.versionName} (${b.versionCode})? This cannot be undone.`)) return
    try {
      await api(`/v1/apps/${appId}/builds/${b.id}/delete`, {})
      toast('Build deleted')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete the build.')
    }
    loadBuilds()
    loadStorage()
  }

  async function choose(f: File | undefined) {
    setError(null)
    setInfo(null)
    setFile(null)
    if (!f) return
    if (f.size > MAX_APK_BYTES) return setError(`The file is larger than ${mb(MAX_APK_BYTES)}.`)
    try {
      setInfo(await readApkInfo(blobReader(f)))
      setFile(f)
    } catch {
      setError('This does not look like an APK.')
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    void choose(e.dataTransfer.files[0])
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || !app) return
    const form = event.currentTarget
    const f = new FormData(form)
    setError(null)
    setProgress(0)
    try {
      const start = await api<{ uploadUrl: string }>(`/v1/apps/${app.id}/builds`, { size: file.size })
      await putWithProgress(start.uploadUrl, file, setProgress)
      await api(`${new URL(start.uploadUrl).pathname.replace(/^\/api/, '')}/finalize`, {
        notes: f.get('notes') || undefined,
        tags,
        channel: f.get('channel'),
      })
      setFile(null)
      setInfo(null)
      setTags([])
      form.reset()
      loadBuilds()
      loadStorage()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed.')
    } finally {
      setProgress(null)
    }
  }

  if (apps.length === 0) return null
  const usage = storage && (
    <p className={storage.used >= storage.limit * 0.8 ? 'error' : 'muted'}>
      Storage: {mb(storage.used)} of {mb(storage.limit)} used
      {storage.used >= storage.limit * 0.8 && '. Almost full: delete old builds to keep uploading.'}
    </p>
  )
  if (me.subscription.status !== 'active') {
    return (
      <section className="card">
        <h2>Upload a build</h2>
        <p className="muted">Uploads are paused while your access period is not running.</p>
        {usage}
      </section>
    )
  }
  return (
    <section className="card">
      <h2>Upload a build</h2>
      {usage}
      <select value={appId} onChange={(e) => setAppId(e.target.value)} aria-label="App">
        {apps.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} ({a.packageName})
          </option>
        ))}
      </select>
      <div
        className="dropzone"
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDrop}
        style={{ border: '2px dashed var(--line)', borderRadius: 8, padding: 16, margin: '8px 0' }}
      >
        <label>
          Drop an APK here or <span className="link">choose a file</span>
          <input type="file" accept=".apk" hidden onChange={(e) => void choose(e.target.files?.[0])} />
        </label>
      </div>
      {info && file && (
        <form onSubmit={send}>
          <p>
            <strong>{info.packageName}</strong> · version {info.versionName} ({info.versionCode}) ·{' '}
            {mb(file.size)} · Android {info.minSdk}+
          </p>
          {app && info.packageName !== app.packageName && (
            <p className="error" role="alert">
              This APK is for {info.packageName}, not {app.packageName}. The upload will be refused.
            </p>
          )}
          <textarea name="notes" placeholder="What's new" maxLength={2000} rows={3} />
          <div className="tags">
            {TAGS.map((t) => (
              <label key={t}>
                <input
                  type="checkbox"
                  checked={tags.includes(t)}
                  onChange={(e) => setTags(e.target.checked ? [...tags, t] : tags.filter((x) => x !== t))}
                />{' '}
                {t}
              </label>
            ))}
          </div>
          <div className="row">
            <select name="channel" defaultValue="release" aria-label="Channel">
              {CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {LABELS[c]}
                </option>
              ))}
            </select>
            <button className="primary" disabled={progress !== null}>
              {progress === null ? 'Upload' : `Uploading ${Math.round(progress * 100)}%`}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {builds.length > 0 && (
        <ul className="tokens">
          {builds.map((b) => (
            <li key={b.id}>
              <strong>{b.versionName}</strong> ({b.versionCode}) · {mb(b.size)} ·{' '}
              {LABELS[b.channel as Channel] ?? b.channel} · {new Date(b.createdAt).toLocaleDateString()}
              {b.tags.map((t) => (
                <span key={t} className="badge">
                  {t}
                </span>
              ))}{' '}
              <button className="link" onClick={() => void remove(b)}>
                Delete
              </button>
              {b.notes && <div className="muted">{b.notes}</div>}
              {b.notEmailed > 0 && (
                <div className="muted">
                  Email limit reached: {b.notEmailed} {b.notEmailed === 1 ? 'tester was' : 'testers were'} not
                  emailed about this build.
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
