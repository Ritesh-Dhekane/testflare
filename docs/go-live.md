# Go live

Deploys TestFlare to your own Cloudflare account. Run every command from the repository root. Nothing here has
been run against a real account yet, so read the output of each step.

## Before you start

- Node 22 or newer, a Cloudflare account and a [Brevo](https://www.brevo.com) account.
- **Payment card:** R2 usually asks you to add a card (or PayPal) before you can turn it on, even for the free
  allowance. I am not certain this still applies to your account.
- **CPU limit:** the Workers Free plan allows very little CPU time per request (10 ms). Password hashing here
  (PBKDF2, 100,000 rounds) will probably need more. If sign-up or sign-in fails with "exceeded CPU", you need
  Workers Paid (about $5 a month). I could not measure this locally.
- Other free limits that matter: KV allows about 1,000 writes a day (sign-ins, uploads and downloads each write
  to it), Brevo about 300 emails a day, R2 about 10 GB of files. Check the current pricing pages. The email and
  storage caps that keep inside these are in `worker/lib/limits.ts`.

## Steps

1. Install and check the code.

   ```
   npm ci
   npm test
   ```

2. Sign in to Cloudflare. Turn on R2 once in the dashboard (R2 in the side menu).

   ```
   npx wrangler login
   ```

3. Create the database, the key store and the file bucket.

   ```
   npx wrangler d1 create testflare
   npx wrangler kv namespace create testflare
   npx wrangler r2 bucket create testflare-builds
   ```

4. In `wrangler.jsonc`, replace the all-zero `database_id` and KV `id` with the ids those commands printed. If a
   command offers to add a binding to the file for you, say no and paste the id yourself.

5. Create the tables.

   ```
   npx wrangler d1 migrations apply testflare --remote -c wrangler.jsonc
   ```

6. Your address will be `https://testflare.<your-subdomain>.workers.dev` (the subdomain is shown under Workers &
   Pages). In the Cloudflare dashboard, open Turnstile, add a widget for that hostname, and keep its **site
   key** and **secret key**.

7. In Brevo, verify a sender address and create an API key (SMTP & API, then API keys). Put the sender address
   in `MAIL_FROM` in `wrangler.jsonc`.

8. Create the file `.env.production.local` (git ignores it) with the **site** key. It is public, not a secret.

   ```
   VITE_TURNSTILE_SITE_KEY=<your site key>
   ```

   **Do not skip this.** Without it the build uses Cloudflare's test key and nobody can sign in.

9. Build and deploy.

   ```
   npm run build
   npx wrangler deploy
   ```

10. Add the two secrets. Each command asks for the value.

    ```
    npx wrangler secret put TURNSTILE_SECRET
    npx wrangler secret put BREVO_API_KEY
    ```

    | Secret             | What it is                  |
    | ------------------ | --------------------------- |
    | `TURNSTILE_SECRET` | Turnstile widget secret key |
    | `BREVO_API_KEY`    | Brevo API key, sends email  |

    Never use the test secret from `.dev.vars.example` here: it lets every bot check pass. Without
    `BREVO_API_KEY` no email is sent and the codes are written to the Worker logs instead.

11. Commit the new ids and `MAIL_FROM` in `wrangler.jsonc`. They are not secrets, but note that the repository is
    public, so the sender address becomes visible.

## Google sign-in (optional)

Create an OAuth Web client in Google Cloud with your address as an authorised JavaScript origin (see the
README). Put the client id in `GOOGLE_CLIENT_ID` in `wrangler.jsonc` and in `.env.production.local` as
`VITE_GOOGLE_CLIENT_ID`, then repeat step 9. Publishing the consent screen needs a privacy page
(`/docs#privacy`) and terms, which this app does not have yet.

## Check that it worked

1. `https://<your address>/api/health` answers `{"ok":true}`.
2. `/` shows the landing page and `/docs` opens.
3. Create an account. The email arrives (look in spam too) and the code is accepted.
4. Settings, start access. Add an app, upload a real APK, open its page on an Android phone and install it.
5. Make a second account in a private window. It must not see the first account's apps.
6. `npx wrangler tail` while you click shows errors as they happen.
7. The next day, the Worker's cron trigger (03:17 UTC) should show a successful run in the dashboard.

## Give a company more time

Access is 7 days and there is no screen to extend it. Replace `<company-slug>` (on the Settings screen):

```
npx wrangler d1 execute testflare --remote -c wrangler.jsonc --command "UPDATE subscriptions SET ends_at = (unixepoch() + 30*86400) * 1000 WHERE company_id = (SELECT id FROM companies WHERE slug = '<company-slug>')"
```

Tokens keep their old end date, so create new ones afterwards.

## Undo

- **A bad release:** `npx wrangler rollback` goes back to the previous version of the Worker and web app.
- **Bad data:** D1 Time Travel can restore the database to an earlier moment (a few days on the free plan):
  `npx wrangler d1 time-travel restore testflare --timestamp=<unix seconds> -c wrangler.jsonc`. R2 files are not
  restored.
- **Take it all down** (this deletes the data for good). Empty the bucket in the dashboard first.

  ```
  npx wrangler delete
  npx wrangler d1 delete testflare -c wrangler.jsonc
  npx wrangler r2 bucket delete testflare-builds
  npx wrangler kv namespace delete --namespace-id <KV id>
  ```
