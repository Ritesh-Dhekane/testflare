import { readFileSync } from 'node:fs'
import { parseArgs, UsageError } from './args.mjs'
import { formatNotes, subjectsFromGit, tagsFromSubjects } from './notes.mjs'
import { parseTags, upload, UploadError } from './upload.mjs'

const HELP = `Usage: testflare upload <apk> --app <slug> [options]

Options:
  --app <slug>               App to upload to (required)
  --notes "text"             What's new text
  --notes-from-git [range]   Build the notes from commit subjects (default: since the last tag)
  --tags "Bug fixes,..."     Bug fixes, Security update, New feature, Performance
  --channel <name>           dev, qa or release (default: release)
  --host <url>               TestFlare address (or env TESTFLARE_HOST)
  --token <token>            API token (prefer env TESTFLARE_TOKEN)
  --help, --version
`

const version = () => JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

function gitDetails(range) {
  const subjects = subjectsFromGit(range)
  return { notes: formatNotes(subjects), suggested: tagsFromSubjects(subjects) }
}

export function buildOptions(args, env, details = gitDetails) {
  const opts = {
    file: args.positional[1],
    app: args.app,
    host: args.host ?? env.TESTFLARE_HOST,
    token: args.token ?? env.TESTFLARE_TOKEN,
    notes: args.notes,
    tags: args.tags === undefined ? undefined : parseTags(args.tags),
    channel: args.channel,
  }
  if (args.notesFromGit !== undefined) {
    const git = details(args.notesFromGit)
    opts.notes ??= git.notes
    opts.tags ??= git.suggested
  }
  return opts
}

function show(io, text) {
  io.out(text)
  return 0
}

async function run(argv, env, io, fetchImpl) {
  const args = parseArgs(argv)
  if (args.version) return show(io, version())
  if (args.help || args.positional.length === 0) return show(io, HELP)
  if (args.positional[0] !== 'upload') throw new UsageError(`Unknown command "${args.positional[0]}".`)
  const result = await upload(buildOptions(args, env), fetchImpl)
  io.out(`Uploaded version ${result.versionName} (code ${result.versionCode})`)
  return show(io, `Install page: ${result.url}`)
}

export async function main(argv, env, io = { out: console.log, err: console.error }, fetchImpl = fetch) {
  try {
    return await run(argv, env, io, fetchImpl)
  } catch (err) {
    io.err(`Error: ${err instanceof UploadError || err instanceof UsageError ? err.message : err}`)
    return 1
  }
}
