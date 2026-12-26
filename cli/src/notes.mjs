import { execFileSync } from 'node:child_process'

export const NOTES_LIMIT = 2000
const NOISE = /^(merge|wip|fixup!|squash!)/i

function defaultRun(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

function lastTag(run) {
  try {
    return run(['describe', '--tags', '--abbrev=0']).trim()
  } catch {
    return ''
  }
}

function defaultRange(run) {
  const tag = lastTag(run)
  return tag ? `${tag}..HEAD` : '-n20'
}

export function cleanSubjects(output) {
  const seen = new Set()
  for (const raw of output.split('\n')) {
    const subject = raw.trim()
    if (subject && !NOISE.test(subject)) seen.add(subject)
  }
  return [...seen]
}

export function formatNotes(subjects, limit = NOTES_LIMIT) {
  const lines = subjects.map((s) => `- ${s}`)
  if (lines.join('\n').length <= limit) return lines.join('\n')
  const kept = []
  let length = 0
  for (let i = 0; i < lines.length; i++) {
    const more = `- …and ${lines.length - i} more`
    const next = length + (kept.length ? 1 : 0) + lines[i].length
    if (next + 1 + more.length > limit) return [...kept, more].join('\n')
    kept.push(lines[i])
    length = next
  }
  return kept.join('\n')
}

export function subjectsFromGit(range, run = defaultRun) {
  const target = range || defaultRange(run)
  return cleanSubjects(run(['log', '--no-merges', '--pretty=format:%s', target]))
}

export function notesFromGit(range, run = defaultRun) {
  return formatNotes(subjectsFromGit(range, run))
}

export function tagsFromSubjects(subjects) {
  const tags = new Set()
  for (const s of subjects) {
    if (/^fix(\(.*?\))?!?:/i.test(s)) tags.add('Bug fixes')
    if (/^feat(\(.*?\))?!?:/i.test(s)) tags.add('New feature')
    if (/^perf(\(.*?\))?!?:/i.test(s)) tags.add('Performance')
    if (/security/i.test(s)) tags.add('Security update')
  }
  return [...tags]
}
