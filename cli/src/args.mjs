const VALUE_FLAGS = new Set(['app', 'notes', 'tags', 'channel', 'host', 'token'])

export class UsageError extends Error {}

function splitFlag(arg) {
  const eq = arg.indexOf('=')
  return eq === -1 ? [arg.slice(2), undefined] : [arg.slice(2, eq), arg.slice(eq + 1)]
}

function isRange(next) {
  return next !== undefined && !next.startsWith('-') && !next.toLowerCase().endsWith('.apk')
}

export function parseArgs(argv) {
  const out = { positional: [], help: false, version: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h') out.help = true
    else if (arg === '-v') out.version = true
    else if (!arg.startsWith('--')) out.positional.push(arg)
    else {
      const [name, inline] = splitFlag(arg)
      if (name === 'help') out.help = true
      else if (name === 'version') out.version = true
      else if (name === 'notes-from-git') out.notesFromGit = inline ?? (isRange(argv[i + 1]) ? argv[++i] : '')
      else if (VALUE_FLAGS.has(name)) {
        const value = inline ?? argv[++i]
        if (value === undefined) throw new UsageError(`--${name} needs a value.`)
        out[name] = value
      } else throw new UsageError(`Unknown option --${name}.`)
    }
  }
  return out
}
