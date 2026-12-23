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

## Releases

Work happens on `dev`. A release is a pull request from `dev` into `prod`; the **Checks** workflow must
pass before it can be merged. `prod` is protected: no direct pushes, force-pushes or deletion.

## License

[MIT](LICENSE)
