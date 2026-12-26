import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, type Me } from '../api'
import { useToast } from '../components/Toast'

interface Team {
  members: { email: string; name: string | null; role: string }[]
  invites: { email: string; role: string }[]
}

// Teammates: invite by email as admin or member; pending invitations can be withdrawn.
export default function Team({ me }: { me: Me }) {
  const toast = useToast()
  const [team, setTeam] = useState<Team | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canManage = !!me.company && me.company.role !== 'member'

  const load = useCallback(() => {
    if (!canManage) return
    api<Team>('/company/team')
      .then(setTeam)
      .catch(() => {})
  }, [canManage])
  useEffect(load, [load])

  async function act(path: string, body: object, form?: HTMLFormElement) {
    setError(null)
    try {
      await api(`/company/${path}`, body)
      form?.reset()
      toast(
        path === 'invites'
          ? 'Invitation sent'
          : path === 'members/remove'
            ? 'Member removed'
            : 'Invitation withdrawn',
      )
      load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.')
    }
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const f = new FormData(event.currentTarget)
    void act('invites', { email: f.get('email'), role: f.get('role') }, event.currentTarget)
  }

  if (!canManage) return null
  return (
    <section className="card">
      <h2>Team</h2>
      <form className="row" onSubmit={invite}>
        <input name="email" type="email" placeholder="teammate@example.com" required />
        <select name="role" aria-label="Role" defaultValue="member">
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </select>
        <button className="primary">Invite</button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {team && (
        <ul className="tokens">
          {team.members.map((m) => (
            <li key={m.email}>
              {m.name || m.email} <span className="badge">{m.role}</span>
              {m.role !== 'owner' &&
                m.email !== me.user.email &&
                (m.role !== 'admin' || me.company?.role === 'owner') && (
                  <button
                    className="link"
                    onClick={() => {
                      if (window.confirm(`Remove ${m.name || m.email} from the team?`))
                        void act('members/remove', { email: m.email })
                    }}
                  >
                    Remove
                  </button>
                )}
            </li>
          ))}
          {team.invites.map((i) => (
            <li key={i.email}>
              {i.email} <span className="badge warn">Invited as {i.role}</span>
              <button className="link" onClick={() => act('invites/revoke', { email: i.email })}>
                Withdraw
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
