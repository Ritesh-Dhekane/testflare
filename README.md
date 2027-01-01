# TestFlare

![Status](https://img.shields.io/badge/status-work%20in%20progress-orange)
[![Checks](https://github.com/Ritesh-Dhekane/testflare/actions/workflows/ci.yml/badge.svg)](https://github.com/Ritesh-Dhekane/testflare/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/Ritesh-Dhekane/testflare)](LICENSE)
[![Last commit](https://img.shields.io/github/last-commit/Ritesh-Dhekane/testflare)](https://github.com/Ritesh-Dhekane/testflare/commits)
![React](https://img.shields.io/badge/React-20232a?logo=react&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-e36002?logo=hono&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-f38020?logo=cloudflareworkers&logoColor=white)

Share Android test builds with your team. Upload a build from the browser, your CI pipeline or the
command line; testers install it from a Play Store-style page or by scanning a QR code.

> Status: early development (MVP in progress).

## How it works

- **Companies** sign up, verify their email and start a 7-day access period.
- **Apps** are either public (anyone with the link) or limited to invited testers.
- **Builds** (APKs) are uploaded straight to storage; TestFlare reads the version and package from the
  APK and shows "What's new" notes the way the Play Store does.
- **Access tokens**, like cloud IAM keys, let pipelines and scripts upload. They expire with the
  company's access period.

## Stack

All on Cloudflare: **Workers** (API, with [Hono](https://hono.dev)), **D1** (database), **R2** (build
files), **KV** (rate limits), **Turnstile** (bot check). The web app is React + Vite, served by the same
Worker.

## Local development

Requirements: Node 22 or newer.

```bash
npm install
cp .dev.vars.example .dev.vars        # local secrets (Turnstile test key)
npm run db:migrate:local              # create the local database
npm run dev                           # http://localhost:5173 (site and API together)
```

Locally everything runs offline (D1, R2 and KV are simulated) and Turnstile uses Cloudflare's test
keys, which always pass.

| Command                                                | What it does                      |
| ------------------------------------------------------ | --------------------------------- |
| `npm run dev`                                          | Site and API with hot reload      |
| `npm run typecheck` / `lint` / `test` / `format:check` | Checks (all run on pull requests) |
| `npm run build`                                        | Production build                  |
| `npm run db:migrate:local`                             | Apply database migrations locally |

## Email (Brevo)

Verification emails go through [Brevo](https://www.brevo.com). Locally nothing is sent: the code and link are
printed in the `npm run dev` console. For production:

1. Create a Brevo account and verify a single sender address (no domain needed).
2. Create an API key (SMTP & API > API keys).
3. Set `MAIL_FROM` in `wrangler.jsonc` vars to the verified sender, and run `npx wrangler secret put BREVO_API_KEY`.

## Build emails

A new build is emailed to the app's invited testers (never to visitors of a public app), once per build.
Owners and admins can turn it off per app (Edit on the Apps screen); every email has a link that stops it for
that tester and app, without signing in. To stay inside Brevo's free 300 a day the caps are 40 per build, 100
per company per day and 200 per day for all companies, set in `worker/lib/limits.ts`. The build list says how
many testers were skipped. A failed email is logged, not retried.

## Storage

Each company can keep 1 GB of builds, and all companies together 8 GB (inside R2's free 10 GB; both in
`worker/lib/limits.ts`). The Builds screen shows the usage. An upload that would go over is refused at step 1,
before any file is sent; uploads in progress count too, and are freed when they fail or expire. Icons are not
counted.

## Google sign-in

Optional; the button is hidden until a client ID is set.

1. In [Google Cloud Console](https://console.cloud.google.com) create a project (for example "TestFlare"), then
   APIs & Services > OAuth consent screen (External; app name, support email, add yourself as a test user).
2. Credentials > Create credentials > OAuth client ID > Web application. Authorised JavaScript origins:
   `http://localhost:5173` and the deployed URL (for example `https://testflare.streakline.workers.dev`).
   No redirect URIs are needed.
3. Put the client ID in `.dev.vars` as `GOOGLE_CLIENT_ID`, and in `.env.local` as `VITE_GOOGLE_CLIENT_ID` (same
   value). In production set both: `GOOGLE_CLIENT_ID` in `wrangler.jsonc` vars and `VITE_GOOGLE_CLIENT_ID`
   as a build variable.
4. Publishing the consent screen (leaving "Testing") needs public privacy and terms pages.

An existing account with the same email is signed in; the email still has to be confirmed with the code or link.

## Security notes

- Sessions: random token in a `__Host-` cookie (HttpOnly, Secure, SameSite=Lax); only its SHA-256 is stored.
- CSRF: writes with a foreign `Origin` are refused, and JSON bodies (64 KB max) are required on cookie routes.
- Headers: the API uses Hono `secureHeaders`; the web app gets a CSP and friends from `public/_headers`.
- Rate limits (KV) on sign-up, sign-in (per IP and per address), Google, verification, uploads, downloads, invites,
  and app, token and icon creation. They are soft limits (KV is eventually consistent).
- Audit log: sign-up, sign-in (and failures), token create/revoke, app create/update/archive, uploads, invites.
- A daily cron (`triggers.crons`) deletes expired sessions and R2 uploads that were started but never finalized.
- Unsubscribe links carry a random 256-bit token that can only stop one tester's build emails for one app.

## Access tokens

Owners and admins create tokens in the dashboard (shown once, stored as a SHA-256 hash, prefix `tf_live_`).
Tokens expire no later than the company access period and can be revoked. Send one as
`Authorization: Bearer <token>`; `GET /api/token-check` confirms it works.

## Apps

Owners and admins create apps (name, package name, optional description and icon). An app is **public**
(anyone with the link) or **testers only** (company members and invited testers who are signed in; everyone
else gets a 404). The slug (the public URL) and package name are fixed at creation. Apps can be archived and
restored. Icons (PNG, JPEG or WebP, up to 512 KB) are checked by their first bytes and stored in R2.

The install page reads `GET /api/public/apps/<slug>` and `/icon`.

## Uploading builds

From the dashboard (drop the APK, check its details, add notes) or from CI with an access token. Three steps:

```bash
TOKEN=tf_live_...                       # created under Access tokens
HOST=https://your-testflare-host        # http://localhost:5173 in development
APK=app-release.apk
SIZE=$(stat -c %s "$APK")               # macOS: stat -f %z

# 1. start: returns uploadId and uploadUrl
curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"size\": $SIZE}" "$HOST/api/v1/apps/<app-slug>/builds"

# 2. send the file as the raw body of a PUT to uploadUrl
curl -s -H "Authorization: Bearer $TOKEN" -X PUT --data-binary @"$APK" "<uploadUrl>"

# 3. finalize: TestFlare reads the version from the APK. All fields are optional.
curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"notes": "Fixed login", "tags": ["Bug fixes"], "channel": "qa"}' "<uploadUrl>/finalize"
```

`GET /api/v1/apps/<app-slug>/builds` lists an app's builds. Errors are JSON, `{ "error": "<code>", "message": "..." }`.

- Limits: files up to 100 MB (the Workers request limit); tags are Bug fixes, Security update, New feature,
  Performance; channel is dev, qa or release (default release).
- The package inside the APK must match the app's package name, and a version code can only be uploaded once
  per app (`package_mismatch`, `version_exists`). Only the newest builds are kept (set per app, default 20).
- A token limited to one app can only upload to that app (`token_scope`). Uploads stop when the company's
  access period ends (`access_ended`); install pages keep working.
- The file goes through the Worker into R2, so no R2 credentials are needed locally. Direct-to-R2 presigned
  URLs (for files over 100 MB) need an R2 API key and would only change `worker/lib/storage.ts`.

## Command line and CI

The `cli/` folder has a command line tool that wraps these three steps (Node 20 or newer, no dependencies):
`node cli/bin/testflare.mjs upload app-release.apk --app my-app --notes-from-git`. Set `TESTFLARE_HOST` and
`TESTFLARE_TOKEN` in the environment. [cli/README.md](cli/README.md) lists the options. The repository's
`action.yml` is a GitHub Action that runs the same command, and [docs/ci.md](docs/ci.md) has workflow examples
for GitHub Actions, GitLab CI, a generic shell and curl.

## Going live

[docs/go-live.md](docs/go-live.md) lists every step to deploy your own copy on Cloudflare. The app also has a docs
page at `/docs`.

## Releases

Work happens on `dev`. A release is a pull request from `dev` into `prod`; the **Checks** workflow must
pass before it can be merged. `prod` is protected: no direct pushes, force-pushes or deletion.

## License

[MIT](LICENSE)

## Demo video

`demo/testflare-demo.mp4` (about 50 seconds, 1280x720, no audio) is recorded from the real app running locally with made-up data. It opens on the main job, uploading an APK, then shows the Dev/QA/Release channels, the store-style install page with its QR code, an expiring install link for a testers-only app, access tokens for CI and the CLI, inviting testers and teammates, and the activity log. Re-record it with `node demo/record.mjs` (see the header of that file).
