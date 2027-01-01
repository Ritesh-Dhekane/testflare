import { Link } from 'react-router'
import SiteHeader from '../components/SiteHeader'

const STEPS = [
  ['Create your account', 'Sign up, confirm your email and start your 7-day access.'],
  ['Add your app', 'Give it a name and package name. Make it public or for invited testers only.'],
  ['Upload the APK', 'Drop it in the browser or send it from CI. The version is read from the file.'],
  ['Send the link', 'Testers open the page on an Android phone and tap Install.'],
]

// What signed-out visitors see at "/". The screenshots are the app itself with made-up sample data.
export default function Landing() {
  return (
    <>
      <SiteHeader signedIn={false} />
      <main className="page">
        <section>
          <h1>Share Android test builds with your team</h1>
          <p>Upload an APK. Send one link. Your testers install it from a simple page or a QR code.</p>
          <p className="cta">
            <Link to="/signup" className="button primary">
              Create an account
            </Link>
            <Link to="/signin">Sign in</Link>
            <Link to="/docs">Read the docs</Link>
          </p>
        </section>

        <section>
          <h2>Who it is for</h2>
          <p>
            Small Android teams, agencies and solo developers who need testers or clients to try a build
            before it goes to the Play Store.
          </p>
        </section>

        <section>
          <h2>How it works</h2>
          <ol className="steps">
            {STEPS.map(([title, text], i) => (
              <li key={title} className="card">
                <strong>
                  {i + 1}. {title}
                </strong>
                <p className="muted">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section>
          <h2>What it looks like</h2>
          <div className="shots">
            <figure>
              <img
                src="/shots/upload.png"
                width={760}
                height={520}
                alt="Upload screen with a list of builds and their versions"
              />
              <figcaption className="muted">Upload a build. Sample data.</figcaption>
            </figure>
            <figure>
              <img
                src="/shots/install.png"
                width={390}
                height={780}
                alt="Install page on a phone with the app name, version, size and an Install button"
              />
              <figcaption className="muted">What a tester sees. Sample data.</figcaption>
            </figure>
          </div>
        </section>

        <section>
          <h2>Honest limits</h2>
          <ul>
            <li>Android APK files only. No iPhone apps and no AAB bundles.</li>
            <li>Each file can be up to 100 MB.</li>
            <li>Access lasts 7 days per company. There are no paid plans yet.</li>
            <li>This is an early product. Keep your own copy of every build.</li>
          </ul>
          <p>
            <Link to="/docs#limits">All limits</Link> · <Link to="/docs#privacy">Privacy</Link> ·{' '}
            <Link to="/docs#self-hosting">Run it yourself</Link>
          </p>
        </section>
      </main>
    </>
  )
}
