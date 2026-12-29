import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'fs'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  ts, sid, preview, installTimestampedConsole, logFrame, errorKind, codeOrLength, hashOf, fileTag, outsideHome, exitOnFatal,
  adoptLegacyLog, prepareLogFile, trimLogFile, LOG_MAX_BYTES,
} from './log.js'

describe('log helpers', () => {
  afterEach(() => vi.restoreAllMocks())

  it('formats ts() as YYYY-MM-DD HH:MM:SS.mmm', () => {
    expect(ts(new Date(2026, 6, 24, 9, 5, 3, 7))).toBe('2026-07-24 09:05:03.007')
    expect(ts()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/)
  })

  it('shortens session ids', () => {
    expect(sid('69aaaa14-89e9-7e21-871a-ee6ea943fc95')).toBe('69aaaa14')
  })

  it('logs an OpenClaw key as a short hash, never its text (a channel key can carry a peer id)', () => {
    const key = 'agent:main:telegram:direct:5551234567'
    expect(sid(key)).toMatch(/^oc-[0-9a-f]{8}$/)
    expect(sid(key)).not.toContain('5551234567')
    expect(sid(key)).toBe(sid(key))
    expect(sid('agent:main:plain')).not.toBe(sid('agent:main:main'))
  })

  describe('logFrame', () => {
    const lastLine = (spy: ReturnType<typeof vi.spyOn>) => String(spy.mock.calls.at(-1)?.[0] ?? '')

    it('prints direction, audience, type and the opaque ids that make a frame identifiable', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
      logFrame('→', 'web', {
        type: 'agent_synced',
        payload: {
          agentId: '26f49435-71e8-4461-ac59-65c0e854b374',
          agent: { engine: 'claude', selectedModel: 'runtime-v1:x:claude:anthropic%2Fclaude-sonnet-5@xhigh' },
        },
      })
      const line = lastLine(spy)
      expect(line).toContain('[frame] → web agent_synced')
      expect(line).toContain('agentId=26f49435')
      expect(line).toContain('engine=claude')
      expect(line).toContain('agent.selectedModel=runtime-v1:x:claude:anthropic%2Fclaude-sonnet-5@xhigh')
    })

    it('never prints a payload body — this log is the one place frames are in the clear', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
      logFrame('←', 'conn:74dab280', {
        type: 'message',
        payload: {
          sessionId: '9e9f7954-1111-2222-3333-444455556666',
          text: 'my private prompt about the acquisition',
          token: 'sk-or-v1-secret',
          images: ['data:image/png;base64,AAAA'],
        },
      })
      const line = lastLine(spy)
      expect(line).toContain('sessionId=9e9f7954')
      expect(line).not.toContain('private prompt')
      expect(line).not.toContain('sk-or-v1-secret')
      expect(line).not.toContain('base64')
    })

    it('prints neither the words nor the id of what became of a message', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
      logFrame('→', 'web', { type: 'message_outcome', payload: { messageId: 'b7e23ec2-9af1-4c3e-8d0a-0d8f1c2b3a45', state: 'refused', message: 'Claude Code is asking for permission.' } })
      expect(lastLine(spy)).toBe('[frame] → web message_outcome')
    })

    it('summarizes a catalog by size, not by contents', () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
      logFrame('→', 'conn:1', { type: 'models_list_result', payload: { models: [{ id: 'a' }, { id: 'b' }] } })
      expect(lastLine(spy)).toContain('models=2')
      logFrame('→', 'conn:1', { type: 'models_list_result', payload: { models: [] } })
      expect(lastLine(spy)).toContain('models=0')
    })
  })

  it('flattens whitespace and caps preview with an ellipsis', () => {
    expect(preview('  hello\n\n  world  ')).toBe('hello world')
    expect(preview('abcdef', 3)).toBe('abc…')
    expect(preview('')).toBe('')
  })

  it('prepends a timestamp yet preserves the original args (waitForReady marker intact)', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    // Capture the wrapper by re-reading console.log AFTER install.
    installTimestampedConsole()
    console.log('[backend] connected → wss://x')
    const line = spy.mock.calls.at(-1)!.join(' ')
    expect(line).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[backend\] connected/)
    expect(line).toContain('[backend] connected') // substring the self-update readiness check scans
  })
})

describe('log file cap', () => {
  let dir: string
  let file: string
  let legacy: string
  const line = (i: number): string => `line-${String(i).padStart(6, '0')} ${'x'.repeat(80)}\n`

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'adapter-log-'))
    file = join(dir, 'harness.log')
    legacy = join(dir, 'machine.log')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const fill = (bytes: number): number => {
    let out = ''
    let i = 0
    while (out.length < bytes) out += line(i++)
    writeFileSync(file, out)
    return i
  }

  it('leaves a file under the cap alone', () => {
    fill(2_000)
    const before = readFileSync(file, 'utf-8')
    expect(trimLogFile(file, 10_000)).toBe(false)
    expect(readFileSync(file, 'utf-8')).toBe(before)
  })

  it('is a no-op when there is no log yet', () => {
    expect(trimLogFile(join(dir, 'nope.log'))).toBe(false)
  })

  it('drops the OLDEST half and keeps the newest lines, at a line boundary', () => {
    const cap = 40_000
    const written = fill(cap * 2)
    expect(trimLogFile(file, cap)).toBe(true)

    const after = readFileSync(file, 'utf-8')
    expect(statSync(file).size).toBeLessThanOrEqual(cap)
    // Newest line survived, oldest is gone.
    expect(after).toContain(`line-${String(written - 1).padStart(6, '0')}`)
    expect(after).not.toContain('line-000000')
    // First line is the trim marker; the second is a WHOLE line, not a fragment.
    const lines = after.split('\n')
    expect(lines[0]).toMatch(/\[log\] trimmed — dropped the oldest \d+ MB \(cap 0 MB\)$/)
    expect(lines[1]).toMatch(/^line-\d{6} x+$/)
  })

  it('keeps an O_APPEND writer landing at the end — no sparse hole', () => {
    // The daemon holds the log as its stdout fd across a trim; this is the property that makes an
    // in-place rewrite safe (a non-append fd would resume at its old offset and leave NUL bytes).
    const cap = 40_000
    fill(cap * 2)
    const fd = openSync(file, 'a')
    try {
      expect(trimLogFile(file, cap)).toBe(true)
      writeSync(fd, 'after-the-trim\n')
    } finally {
      closeSync(fd)
    }
    const after = readFileSync(file)
    expect(after.toString('utf-8').trimEnd().endsWith('after-the-trim')).toBe(true)
    expect(after.includes(0)).toBe(false)
    expect(after.length).toBeLessThanOrEqual(cap)
  })

  it('caps at 10 MB by default', () => {
    expect(LOG_MAX_BYTES).toBe(10 * 1024 * 1024)
  })

  it('adopts a legacy log by RENAME, so an open fd keeps writing to the same file', () => {
    writeFileSync(legacy, 'old-history\n')
    const inode = statSync(legacy).ino
    const fd = openSync(legacy, 'a')   // stands in for a daemon started before the rename
    try {
      adoptLegacyLog(file, legacy)
      writeSync(fd, 'written-after-rename\n')
    } finally {
      closeSync(fd)
    }
    expect(existsSync(legacy)).toBe(false)
    expect(statSync(file).ino).toBe(inode)
    expect(readFileSync(file, 'utf-8')).toBe('old-history\nwritten-after-rename\n')
  })

  it('never clobbers an existing log, and shrugs off a missing legacy one', () => {
    writeFileSync(file, 'current\n')
    writeFileSync(legacy, 'stale\n')
    adoptLegacyLog(file, legacy)
    expect(readFileSync(file, 'utf-8')).toBe('current\n')
    expect(readFileSync(legacy, 'utf-8')).toBe('stale\n')   // left for the user to delete

    rmSync(legacy)
    expect(() => adoptLegacyLog(file, legacy)).not.toThrow()
  })

  it('prepareLogFile adopts then trims in one pass', () => {
    let out = ''
    while (out.length < 30_000) out += line(out.length)
    writeFileSync(legacy, out)
    prepareLogFile(file, legacy, 10_000)
    expect(existsSync(legacy)).toBe(false)
    expect(statSync(file).size).toBeLessThanOrEqual(10_000)
  })
})

describe('errorKind', () => {
  class Held extends Error { readonly code = 'IDENTITY_UNAVAILABLE' }
  class Changed extends Held {}
  class Unconfirmed extends Error { constructor(cause: unknown) { super('unconfirmed', { cause }) } }
  const disk = (code: string) => Object.assign(new Error(`${code}: refused, open '/Users/dee/.harness/cli/data/registry.json'`), { code })

  it.each([
    ['a Node fs error is its code', disk('EACCES'), 'EACCES'],
    ['a typed error with a fixed code is both', new Changed('the owner changed in /Users/dee/work'), 'Changed IDENTITY_UNAVAILABLE'],
    ['a built-in type is its name', new TypeError("Cannot read properties of undefined (reading 'secret')"), 'TypeError'],
    ['a type with a code is both', Object.assign(new TypeError('The "path" argument must be of type string'), { code: 'ERR_INVALID_ARG_TYPE' }), 'TypeError ERR_INVALID_ARG_TYPE'],
    ['a plain Error is Error', new Error('could not read /Users/dee/notes.txt'), 'Error'],
    ['an abort is its name, not its number', new DOMException('aborted', 'AbortError'), 'AbortError'],
    ['a wrapper shows the disk code on its cause', new Unconfirmed(disk('ENOSPC')), 'Unconfirmed ENOSPC'],
    ['two causes deep', new Unconfirmed(new Error('storage', { cause: { code: 'EDQUOT' } })), 'Unconfirmed EDQUOT'],
    ['a thrown string is its type', 'reader failed on /Users/dee/x', 'string'],
    ['undefined', undefined, 'undefined'],
    ['null', null, 'object'],
    ['a thrown object is its type, whatever it holds', { code: 'ENOENT', message: '/Users/dee/x' }, 'object'],
  ])('%s', (_, thrown, kind) => expect(errorKind(thrown)).toBe(kind))

  it.each([['a number', 1], ['lower case', 'enoent'], ['words', 'no such file /Users/dee/x'], ['41 characters', `E${'X'.repeat(40)}`], ['one letter', 'E']])(
    'a code that is %s is not printed', (_, code) => expect(errorKind(Object.assign(new Error('x'), { code }))).toBe('Error'))

  it('a name that is not a type name is not printed', () => {
    expect(errorKind(Object.assign(new Error('x'), { name: 'Could not read /Users/dee/x' }))).toBe('Error')
    expect(errorKind(Object.assign(new TypeError('x'), { name: 'a b' }))).toBe('TypeError')
    // One word that is not a class name's shape can be a file's or a person's name.
    expect(errorKind(Object.assign(new Error('x'), { name: 'someone' }))).toBe('Error')
  })

  it('a cause that loops ends', () => {
    const looped = new Error('x'); Object.defineProperty(looped, 'cause', { value: looped })
    expect(errorKind(looped)).toBe('Error')
  })

  it('never throws: a getter that throws reads Error', () => {
    for (const field of ['name', 'code', 'cause']) {
      const hostile = new TypeError('x'); Object.defineProperty(hostile, field, { get() { throw new Error('no') } })
      expect(errorKind(hostile)).toBe('Error')
    }
  })

  it('the release bundle keeps class names, which a typed error\'s kind is', () =>
    expect(readFileSync(join(__dirname, '..', '..', 'build-bundle.mjs'), 'utf8')).toMatch(/keepNames: true/))
})

describe('codeOrLength', () => {
  it.each([
    ['a code', 'SERVICE_UNAVAILABLE', 'SERVICE_UNAVAILABLE'],
    ['a lower-case word', 'peer_failed', 'text(11)'],
    ['a sentence with a path', 'could not read /Users/sentinel/notes', 'text(36)'],
    ['41 characters', `E${'X'.repeat(40)}`, 'text(41)'],
    ['one letter', 'E', 'text(1)'],
    ['empty', '', 'text(0)'],
    ['a number', 5, 'number'],
    ['undefined', undefined, 'undefined'],
    ['null', null, 'object'],
    ['an object', { code: 'ENOENT' }, 'object'],
  ])('a value that is %s reads %s', (_, value, shown) => expect(codeOrLength(value)).toBe(shown))
})

describe('exitOnFatal', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'exit-on-fatal-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('exitOnFatal writes one line with the tag and the kind and exits 1', () => {
    const file = join(dir, 'harness.log')
    const fd = openSync(file, 'a')
    const listeners = new Map<string, (error: unknown) => void>()
    const exits: number[] = []
    exitOnFatal('[service gateway]', fd, (event, listener) => { listeners.set(event, listener) }, (code) => { exits.push(code) })
    expect([...listeners.keys()]).toEqual(['uncaughtException', 'unhandledRejection'])
    listeners.get('uncaughtException')!(new TypeError('/sentinel'))
    listeners.get('unhandledRejection')!('/sentinel')
    closeSync(fd)
    const stamp = String.raw`\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}`
    // Its kind, never its words or its stack: Export logs sends the log off the machine.
    expect(readFileSync(file, 'utf8')).toMatch(new RegExp(`^${stamp} \\[service gateway\\] stopped on an uncaught error: TypeError\n`
      + `${stamp} \\[service gateway\\] stopped on an unhandled rejection: string\n$`))
    expect(exits).toEqual([1, 1])
    // A log it can no longer write costs the line, never the exit.
    listeners.get('uncaughtException')!(new Error('again'))
    expect(exits).toEqual([1, 1, 1])
    // As a process runs it: on this process, through process.exit.
    const on = vi.spyOn(process, 'on').mockImplementation((() => process) as never)
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    try {
      exitOnFatal('[service gateway]', fd)
      expect(on.mock.calls.map(([event]) => event)).toEqual(['uncaughtException', 'unhandledRejection'])
      ;(on.mock.calls[1]![1] as (error: unknown) => void)('real')
      expect(exit).toHaveBeenCalledWith(1)
    } finally { on.mockRestore(); exit.mockRestore() }
  })
})

describe('hashOf', () => {
  const path = '/Users/sentinel/.claude/settings.json'

  it('a tag is 8 hex, the same each time in this process, and holds none of the text', () => {
    expect(hashOf(path)).toMatch(/^[0-9a-f]{8}$/)
    expect(hashOf(path)).toBe(hashOf(path))
    expect(hashOf('/Users/sentinel/a')).not.toBe(hashOf('/Users/sentinel/b'))
  })

  // A plain hash of a guessed path (`/Users/<name>/…`) or a short name would confirm the guess from an exported log.
  it('a tag is not the text\'s plain SHA-256, and another process tags the same text differently', () => {
    expect(hashOf(path)).not.toBe(createHash('sha256').update(path).digest('hex').slice(0, 8))
    const script = `const { hashOf } = await import(${JSON.stringify(new URL('./log.ts', import.meta.url).href)})\n`
      + `process.stdout.write(hashOf(${JSON.stringify(path)}))`
    const other = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { timeout: 10_000, encoding: 'utf8' })
    expect(other).toMatch(/^[0-9a-f]{8}$/)
    expect(other).not.toBe(hashOf(path))
  })

  // A spec that resets its modules loads this one again beside the code it tests, in the same process.
  it('a second load in the same process tags alike', async () => {
    vi.resetModules()
    expect((await import('./log.js')).hashOf(path)).toBe(hashOf(path))
  })
})

// The home as os.homedir() reads it: HOME, and USERPROFILE on Windows.
describe('fileTag and outsideHome', () => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  const home = join(process.platform === 'win32' ? 'C:\\' : '/', 'people', 'sentinel')
  beforeEach(() => { process.env.HOME = home; process.env.USERPROFILE = home })
  afterEach(() => { process.env.HOME = saved.HOME; process.env.USERPROFILE = saved.USERPROFILE })

  it('names a file in the home by its tag alone', () => {
    const file = join(home, '.claude', 'settings.json')
    expect(fileTag(file)).toBe(hashOf(file))
    expect(outsideHome(file)).toBe('')
  })

  it('says a file is outside the home after its tag, never where', () => {
    for (const file of [join(home, '..', 'other', 'hooks.json'), join(`${home}-twin`, 'hooks.json'), join(home, '..', '..', 'etc', 'hooks.json')]) {
      expect(fileTag(file), file).toBe(`${hashOf(file)} (outside the home)`)
      expect(outsideHome(file), file).toBe(' (outside the home)')
    }
  })
})
