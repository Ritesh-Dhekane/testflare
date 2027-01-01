import { Link } from 'react-router'

/** Top bar of the public pages (landing and docs). */
export default function SiteHeader({ signedIn }: { signedIn: boolean }) {
  return (
    <header className="topbar site-head">
      <Link to="/" className="brand">
        TestFlare
      </Link>
      <nav aria-label="Site">
        <Link to="/docs">Docs</Link>
        {signedIn ? <Link to="/">Dashboard</Link> : <Link to="/signin">Sign in</Link>}
      </nav>
    </header>
  )
}
