import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseArgs, UsageError } from './args.mjs'
import { buildOptions, main } from './main.mjs'
import { formatNotes, notesFromGit, tagsFromSubjects } from './notes.mjs'
import { upload } from './upload.mjs'

const dir = mkdtempSync(join(tmpdir(), 'tf-cli-'))
const apk = join(dir, 'app.apk')
writeFileSync(apk, 'hello apk')

const base = { file: apk, app: 'demo', host: 'https://tf.example.com/', token: 'secret' }

function mockFetch(finalize = () => Response.json({ versionName: '1.2', versionCode: 7 }, { status: 201 })) {
  const calls = []
  const impl = async (url, init) => {
    const call = { url, init, body: init.body }
    if (init.method === 'PUT') {
      const chunks = []
      for await (const chunk of init.body) chunks.push(chunk)
      call.body = Buffer.concat(chunks).toString()
    }
    calls.push(call)
    if (calls.length === 1) return Response.json({ uploadUrl: 'https://tf.example.com/api/v1/uploads/u1' })
    return calls.length === 2 ? Response.json({ ok: true }) : finalize()
  }
  return { calls, impl }
}

describe('parseArgs', () => {
  it('reads positionals, values and inline values', () => {
    const a = parseArgs(['upload', 'a.apk', '--app', 'x', '--notes=hi there', '--channel', 'beta'])
    expect(a).toMatchObject({ positional: ['upload', 'a.apk'], app: 'x', notes: 'hi there', channel: 'beta' })
  })

  it('treats --notes-from-git range as optional', () => {
    expect(parseArgs(['upload', '--notes-from-git', 'v1..HEAD', 'a.apk']).notesFromGit).toBe('v1..HEAD')
    expect(parseArgs(['upload', '--notes-from-git', 'a.apk']).notesFromGit).toBe('')
    expect(parseArgs(['upload', 'a.apk', '--notes-from-git']).notesFromGit).toBe('')
    expect(parseArgs(['upload']).notesFromGit).toBeUndefined()
  })

  it('rejects unknown options and missing values', () => {
    expect(() => parseArgs(['--nope'])).toThrow(UsageError)
    expect(() => parseArgs(['upload', '--app'])).toThrow('--app needs a value')
  })
})

describe('buildOptions', () => {
  const details = () => ({ notes: '- fix: a', suggested: ['Bug fixes'] })

  it('prefers flags over env and splits tags', () => {
    const args = parseArgs(['upload', 'a.apk', '--tags', 'Bug fixes, Performance', '--host', 'h'])
    const o = buildOptions(args, { TESTFLARE_HOST: 'env', TESTFLARE_TOKEN: 't' })
    expect(o).toMatchObject({ host: 'h', token: 't', tags: ['Bug fixes', 'Performance'] })
  })

  it('uses git notes and suggested tags, but explicit values win', () => {
    const git = parseArgs(['upload', 'a.apk', '--notes-from-git'])
    expect(buildOptions(git, {}, details)).toMatchObject({ notes: '- fix: a', tags: ['Bug fixes'] })
    const explicit = parseArgs([
      'upload',
      'a.apk',
      '--notes-from-git',
      '--notes',
      'mine',
      '--tags',
      'Performance',
    ])
    expect(buildOptions(explicit, {}, details)).toMatchObject({ notes: 'mine', tags: ['Performance'] })
  })
})

describe('notes', () => {
  const log = (text) => (args) => {
    if (args[0] === 'describe') throw new Error('no tags')
    return text
  }

  it('drops noise, dedupes and prefixes lines', () => {
    const out = 'feat: a\nMerge branch x\nWIP stuff\nfixup! a\nsquash! b\nfeat: a\nfix: b\n'
    expect(notesFromGit('', log(out))).toBe('- feat: a\n- fix: b')
  })

  it('uses the last tag as the default range, else the last 20 commits', () => {
    const seen = []
    const withTag = (args) => {
      seen.push(args)
      return args[0] === 'describe' ? 'v1.0\n' : 'x'
    }
    notesFromGit('', withTag)
    expect(seen.at(-1).at(-1)).toBe('v1.0..HEAD')
    notesFromGit('', (args) => (seen.push(args), log('x')(args)))
    expect(seen.at(-1).at(-1)).toBe('-n20')
    notesFromGit('a..b', withTag)
    expect(seen.at(-1)).toEqual(['log', '--no-merges', '--pretty=format:%s', 'a..b'])
  })

  it('truncates at a line boundary within 2000 characters', () => {
    const subjects = Array.from({ length: 300 }, (_, i) => `commit number ${i} with some text`)
    const text = formatNotes(subjects)
    expect(text.length).toBeLessThanOrEqual(2000)
    expect(text).toMatch(/\n- …and \d+ more$/)
    const kept = text.split('\n').length - 1
    expect(text.endsWith(`…and ${300 - kept} more`)).toBe(true)
  })

  it('suggests tags from conventional prefixes', () => {
    const tags = tagsFromSubjects(['fix(ui): a', 'feat: b', 'perf: c', 'Harden Security checks', 'chore: d'])
    expect(tags.sort()).toEqual(['Bug fixes', 'New feature', 'Performance', 'Security update'])
    expect(tagsFromSubjects(['docs: x'])).toEqual([])
  })
})

describe('upload', () => {
  it('runs start, PUT and finalize in order with headers and body', async () => {
    const { calls, impl } = mockFetch()
    const result = await upload({ ...base, notes: 'n', tags: ['Performance'], channel: 'beta' }, impl)
    expect(calls.map((c) => c.init.method)).toEqual(['POST', 'PUT', 'POST'])
    expect(calls[0].url).toBe('https://tf.example.com/api/v1/apps/demo/builds')
    expect(JSON.parse(calls[0].init.body)).toEqual({ size: 9 })
    expect(calls[1].url).toBe('https://tf.example.com/api/v1/uploads/u1')
    expect(calls[1].init.headers['Content-Length']).toBe('9')
    expect(calls[1].body).toBe('hello apk')
    expect(calls[2].url).toBe('https://tf.example.com/api/v1/uploads/u1/finalize')
    expect(JSON.parse(calls[2].init.body)).toEqual({ notes: 'n', tags: ['Performance'], channel: 'beta' })
    for (const c of calls) {
      expect(c.init.headers.Authorization).toBe('Bearer secret')
      expect(c.init.headers['X-TestFlare-Client']).toBe('cli')
    }
    expect(result).toEqual({ versionName: '1.2', versionCode: 7, url: 'https://tf.example.com/a/demo' })
  })

  it('omits empty finalize fields', async () => {
    const { calls, impl } = mockFetch()
    await upload({ ...base, notes: '', tags: [] }, impl)
    expect(JSON.parse(calls[2].init.body)).toEqual({})
  })

  it('surfaces the server message from a 422', async () => {
    const { impl } = mockFetch(() =>
      Response.json({ error: 'invalid_apk', message: 'Not a valid APK.' }, { status: 422 }),
    )
    await expect(upload(base, impl)).rejects.toThrow('Not a valid APK.')
  })

  it.each([
    [{ file: join(dir, 'missing.apk') }, 'File not found'],
    [{ file: join(dir, 'a.zip') }, 'must end in .apk'],
    [{ tags: ['Nope'] }, 'Unknown tag "Nope"'],
    [{ channel: 'Beta!' }, 'Channel is lower-case'],
    [{ app: '' }, 'Missing --app'],
    [{ token: '' }, 'Missing token'],
    [{ host: '' }, 'Missing host'],
  ])('validates locally %j', async (change, message) => {
    const { calls, impl } = mockFetch()
    await expect(upload({ ...base, ...change }, impl)).rejects.toThrow(message)
    expect(calls).toHaveLength(0)
  })

  it('rejects an empty file', async () => {
    const empty = join(dir, 'empty.apk')
    writeFileSync(empty, '')
    await expect(upload({ ...base, file: empty }, mockFetch().impl)).rejects.toThrow('1 byte to 100 MB')
  })
})

describe('main', () => {
  const capture = () => {
    const out = []
    const err = []
    return { out, err, io: { out: (t) => out.push(t), err: (t) => err.push(t) } }
  }

  it('prints the result and exits 0', async () => {
    const { out, io } = capture()
    const env = { TESTFLARE_HOST: 'https://tf.example.com', TESTFLARE_TOKEN: 'secret' }
    const code = await main(['upload', apk, '--app', 'demo'], env, io, mockFetch().impl)
    expect(code).toBe(0)
    expect(out.join('\n')).toContain('1.2')
    expect(out.join('\n')).toContain('https://tf.example.com/a/demo')
  })

  it('exits 1 with the message and never prints the token', async () => {
    const { err, io } = capture()
    const bad = mockFetch(() =>
      Response.json({ message: 'Version code 7 was already uploaded.' }, { status: 409 }),
    )
    const code = await main(
      ['upload', apk, '--app', 'demo', '--host', 'https://h', '--token', 'secret'],
      {},
      io,
      bad.impl,
    )
    expect(code).toBe(1)
    expect(err.join('\n')).toContain('Version code 7 was already uploaded.')
    expect(err.join('\n')).not.toContain('secret')
  })

  it('shows help and rejects unknown commands', async () => {
    const { out, err, io } = capture()
    expect(await main(['--help'], {}, io)).toBe(0)
    expect(out[0]).toContain('Usage: testflare upload')
    expect(await main(['deploy'], {}, io)).toBe(1)
    expect(err[0]).toContain('Unknown command')
  })
})
