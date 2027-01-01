import { useEffect, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import SiteHeader from '../components/SiteHeader'

const REPO = 'https://github.com/Ritesh-Dhekane/testflare'

// Every statement here describes what the code does. Change it when the behaviour changes.
const SECTIONS: [id: string, title: string, body: ReactNode][] = [
  [
    'start',
    'Getting started',
    <ol>
      <li>Create an account with your name, company name, email and a password of 10 characters or more.</li>
      <li>Type the 6-digit code from the email, or use the link in it. Both work for 15 minutes.</li>
      <li>
        Open Settings and choose <strong>Start 7-day access</strong>. It can be started once per company.
      </li>
      <li>
        On the Apps screen, add your app: name, package name (for example com.acme.app) and who can see it.
        The package name and the page address cannot be changed later.
      </li>
    </ol>,
  ],
  [
    'upload',
    'Uploading a build',
    <>
      <p>
        Open Builds, pick the app, drop the APK, add notes, tags and a channel (Dev, QA or Release), then
        upload.
      </p>
      <ul>
        <li>The package name inside the APK must match the app.</li>
        <li>Each version code can be used once per app. Raise it for every new build.</li>
        <li>
          An app keeps its newest 20 builds. You can choose 1 to 100. Older ones are deleted on the next
          upload.
        </li>
      </ul>
      <p>
        Owners and admins can upload. To upload from CI, create a token on the Tokens screen. It is shown
        once. Then follow the <a href={`${REPO}/blob/prod/docs/ci.md`}>CI guide</a>. The command line tool is
        not on npm yet; run it from the source code.
      </p>
    </>,
  ],
  [
    'testers',
    'Inviting testers',
    <>
      <p>
        A <strong>public</strong> app can be installed by anyone who has its page address, including Dev and
        QA builds. A <strong>testers only</strong> app is limited to your team and the people you invite.
      </p>
      <ol>
        <li>Set the app to Testers only.</li>
        <li>
          Open Testers, pick the app and enter an email address. TestFlare sends an email with the link.
        </li>
        <li>
          The tester signs up (or signs in) with that same address, confirms it and opens the link. Signing up
          also gives them an empty company of their own.
        </li>
      </ol>
      <p>Remove a tester at any time to end their access.</p>
      <p>
        <strong>Share link</strong> on the Apps screen makes a link that works for 1 hour, 24 hours or 7 days
        without signing in. Anyone who gets it can install. It cannot be cancelled early; archiving the app
        blocks it while the app stays archived.
      </p>
      <p>
        On the same screen you can invite teammates as admin or member. Members can see apps but cannot change
        or upload them. Removing a teammate also revokes the tokens they created. If you accept an invitation,
        your dashboard shows that company instead of your own.
      </p>
    </>,
  ],
  [
    'install',
    'Installing on Android',
    <>
      <ol>
        <li>Open the app page on the phone, or scan the QR code shown on a computer.</li>
        <li>Tap Install and wait for the download.</li>
        <li>Open the downloaded file. Android may ask you to allow installs from your browser.</li>
        <li>Android or Play Protect may warn you, because the app does not come from the Play Store.</li>
      </ol>
      <p>
        To update, install the newer build over the old one. Android refuses if the two were signed with
        different keys; uninstall the old one first.
      </p>
      <p>
        <strong>iPhone and iPad cannot install these files.</strong> TestFlare does not distribute iOS apps.
      </p>
    </>,
  ],
  [
    'limits',
    'Limits',
    <ul>
      <li>APK files up to 100 MB. No AAB or split APKs.</li>
      <li>One 7-day access period per company. No paid plans yet.</li>
      <li>
        After it ends you cannot upload, delete builds or use tokens. Install pages and downloads keep
        working.
      </li>
      <li>Apps can be archived, not deleted.</li>
      <li>One company per person at a time. There is no company switcher.</li>
      <li>Too many sign-ins, uploads, invites or downloads in a short time are refused for a while.</li>
    </ul>,
  ],
  [
    'privacy',
    'Privacy',
    <>
      <p>What is stored:</p>
      <ul>
        <li>Your name, email and company name. Passwords are stored only as a salted hash.</li>
        <li>Your Google account id, if you use Google sign-in.</li>
        <li>Your apps, build files, and the email addresses you invite.</li>
        <li>For each download: the time and country. The install page shows the download count.</li>
        <li>An activity log of sign-ins and changes, with IP addresses. It is not deleted automatically.</li>
      </ul>
      <p>
        One cookie keeps you signed in for up to 30 days. Your theme choice stays in your browser. There are
        no ads and no analytics scripts in the app.
      </p>
      <p>
        Other services used: Cloudflare (hosting and the bot check), Brevo (email) and Google (only for Google
        sign-in). There is no delete-account button; ask the person who runs this site.
      </p>
    </>,
  ],
  [
    'self-hosting',
    'Run it yourself',
    <p>
      TestFlare is <a href={REPO}>open source</a> (MIT). It runs on Cloudflare Workers with D1, R2 and KV, and
      sends email through Brevo. The <a href={`${REPO}/blob/prod/docs/go-live.md`}>go-live guide</a> lists
      every step.
    </p>,
  ],
]

export default function Docs({ signedIn }: { signedIn: boolean }) {
  const { hash } = useLocation()
  useEffect(() => {
    const before = document.title
    document.title = 'Docs · TestFlare'
    return () => {
      document.title = before
    }
  }, [])
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView()
    else window.scrollTo(0, 0)
  }, [hash])

  return (
    <>
      <SiteHeader signedIn={signedIn} />
      <main className="page docs">
        <div>
          <h1>Docs</h1>
          <nav aria-label="On this page">
            <ul>
              {SECTIONS.map(([id, title]) => (
                <li key={id}>
                  <a href={`#${id}`}>{title}</a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        {SECTIONS.map(([id, title, body]) => (
          <section key={id} id={id}>
            <h2>{title}</h2>
            {body}
          </section>
        ))}
      </main>
    </>
  )
}
