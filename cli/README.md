# testflare-cli

Upload an APK to TestFlare from your terminal or CI. Needs Node 20 or newer. No dependencies.

## Install

It is not on npm yet, so do not run `npm install testflare-cli`: any package with that name is not from this
project. Run it from a checkout of this repository, and read `testflare` in the examples below as
`node cli/bin/testflare.mjs`:

```
node cli/bin/testflare.mjs upload app-release.apk --app my-app
```

## Setup

Create an API token in the TestFlare dashboard, then set:

```
export TESTFLARE_HOST=https://your-testflare.example.com
export TESTFLARE_TOKEN=tf_...
```

`--host` and `--token` also work, but the environment is safer: the token is never printed, yet command-line
arguments can show up in process lists and CI logs.

## Examples

```
testflare upload app-release.apk --app my-app
testflare upload app-release.apk --app my-app --notes "Faster start-up" --tags "Performance"
testflare upload app-release.apk --app my-app --channel qa
testflare upload app-release.apk --app my-app --notes-from-git
testflare upload app-release.apk --app my-app --notes-from-git v1.2.0..HEAD
```

`--notes-from-git` writes one `- subject` line per commit (merges, WIP, fixup and squash commits are
skipped, duplicates removed, 2000 characters at most). Without a range it uses the commits since the last
tag, or the last 20 commits when there are no tags. Tags are suggested from the commit prefixes (`fix`,
`feat`, `perf`, and the word "security") unless you pass `--tags`. `--notes` always wins over git notes.

Allowed tags: Bug fixes, Security update, New feature, Performance. A channel is `dev`, `qa` or
`release` (default `release`).

## Exit codes

- `0` the build was uploaded (or help/version was shown)
- `1` anything failed; the server's message is printed on stderr
