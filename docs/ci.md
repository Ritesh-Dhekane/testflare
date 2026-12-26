# Uploading from CI

Upload a build from a pipeline with the command line tool in `cli/` (Node 20 or newer, no dependencies).
Options are in [cli/README.md](../cli/README.md). The CLI will be published as `testflare-cli` later; until
then, run it from a checkout of this repository:

```
node cli/bin/testflare.mjs upload app-release.apk --app my-app --notes-from-git
```

## Secrets

Create an access token in the TestFlare dashboard and store it as a secret in your CI system. Never put the
token in a workflow file or a script. The CLI reads `TESTFLARE_HOST` and `TESTFLARE_TOKEN` from the environment.

## GitHub Action

The repository root has an `action.yml` (composite action, Node 20). Reference it with a ref of this repo:

```yaml
name: Android build
on:
  push:
    branches: [dev]

jobs:
  upload:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # needed for notes-from-git

      - run: ./gradlew assembleRelease # build your APK here

      - uses: Ritesh-Dhekane/testflare@<ref>
        with:
          apk: app/build/outputs/apk/release/app-release.apk
          app: my-app
          host: https://your-testflare-host
          token: ${{ secrets.TESTFLARE_TOKEN }}
          notes-from-git: 'true'
          # notes-range: v1.2.0..HEAD
          # tags: "Bug fixes,Performance"
          # channel: beta
```

Inputs: `apk`, `app`, `host`, `token` (required); `notes`, `notes-from-git` (default `false`), `notes-range`,
`tags`, `channel` (optional). `notes` wins over `notes-from-git`.

## GitLab CI

```yaml
upload:
  stage: deploy
  image: node:22
  variables:
    GIT_DEPTH: 0 # full history for notes-from-git
  script:
    - git clone --depth 1 https://github.com/Ritesh-Dhekane/testflare.git ../testflare
    - node ../testflare/cli/bin/testflare.mjs upload app/build/outputs/apk/release/app-release.apk --app my-app --notes-from-git
```

Set `TESTFLARE_HOST` and `TESTFLARE_TOKEN` as masked CI/CD variables in the project settings, not in the file.

## Generic shell (Bitrise and others)

Any runner with Node 20 or newer works. In a script step:

```sh
set -euo pipefail
git clone --depth 1 https://github.com/Ritesh-Dhekane/testflare.git "$HOME/testflare"
export TESTFLARE_HOST="https://your-testflare-host"
node "$HOME/testflare/cli/bin/testflare.mjs" upload app/build/outputs/apk/release/app-release.apk \
  --app my-app --notes-from-git
```

Make sure the clone has the full history when you use `--notes-from-git` (for example `git fetch --unshallow`).

## Plain curl

Without Node, make the three calls in the README under "Uploading builds" (start, PUT the file, finalize),
sending the token in an `Authorization: Bearer` header.

## Notes from git

With `--notes-from-git` (or `notes-from-git: 'true'`), the notes are the commit subjects, one `- subject` line
per commit. Merges, WIP, fixup and squash commits are skipped. Without a range it uses the commits since the
last tag, or the last 20 commits when there are no tags. A range such as `v1.2.0..HEAD` limits the commits.
