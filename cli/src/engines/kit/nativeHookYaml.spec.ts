import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Alias, Lexer, parseDocument } from 'yaml'
import { HERMES_HOOK_SETTINGS } from '../hermes/contract.js'
import { hashOf } from '../../lib/log.js'
import { editPassthrough, hooksKeyLines, installNativeYamlHooks, removeNativeYamlHooks } from './nativeHookYaml.js'

// A home's preparation can be held before it starts, so the homes finish in the order a test chooses.
const gate = vi.hoisted(() => ({
  before: undefined as undefined | ((files: readonly string[]) => Promise<void>),
  after: undefined as undefined | ((files: readonly string[]) => void),
}))
vi.mock('./nativeHookFiles.js', async original => {
  const actual = await original<typeof import('./nativeHookFiles.js')>()
  return { ...actual, runHookPreparation: async (...args: Parameters<typeof actual.runHookPreparation>) => {
    await gate.before?.(args[0])
    try { return await actual.runHookPreparation(...args) } finally { gate.after?.(args[0]) }
  } }
})

let root: string, home: string, profile: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'native-hook-yaml-')))
  home = join(root, 'hermes'); profile = join(home, 'profiles', 'work')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(home, 'config.yaml'), 'model: x\n'); writeFileSync(join(profile, 'config.yaml'), 'model: y\n')
})
afterEach(() => { gate.before = undefined; gate.after = undefined; vi.useRealTimers(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

/** The code's clock is the test's: performance.now() reads the returned clock, and the preparation's deadline timer
 *  waits for the test. On the real clock a loaded machine failed an install that had done nothing wrong (#4889). */
function testClock(): { now: number } {
  const clock = { now: 1_000 }
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  return clock
}

/** The default home starts only once the profile is done, as it happened on a busy CI shard. */
function profileFirst(): void {
  let done!: () => void
  const profileDone = new Promise<void>(resolve => { done = resolve })
  gate.before = async files => { if (files[0] === join(home, 'config.yaml')) await profileDone }
  gate.after = files => { if (files[0] === join(profile, 'config.yaml')) done() }
}

describe('a large settings file', () => {
  const rule = () => ({ ...HERMES_HOOK_SETTINGS, home })
  const command = (at: string) => `node /fixture/notify.mjs --port 4242 --data-dir /fixture/data --hermes-home ${at} --engine hermes`
  const lines = (count: number) => Array.from({ length: count }, (_, at) => `key_${at}: value # a note`).join('\n') + '\n'
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(join(profile, 'config.yaml'), 'model: y\n')
  })

  it('takes the hooks when it is as long as Hermes\'s own, which held every Hermes agent', async () => {
    testClock()
    writeFileSync(join(home, 'config.yaml'), lines(6_000))
    expect(await installNativeYamlHooks(rule(), command)).toBe(true)
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toContain(`--hermes-home ${home}`)
  })

  // Its parses run without a pause, so a clock checked between them never cut one short: it only failed the install
  // after the parse it meant to bound. A file of 12,000 keys took over 3 s on a near-idle Mac, and was held as
  // unreadable (#4889).
  it('takes the hooks when reading it takes 4 s of the clock', async () => {
    const clock = testClock()
    const text = lines(6_000)
    const lex = Lexer.prototype.lex
    let read = false
    vi.spyOn(Lexer.prototype, 'lex').mockImplementation(function* (this: Lexer, ...args: Parameters<Lexer['lex']>) {
      const first = !read && args[0] === text
      yield* lex.apply(this, args)
      if (first) { read = true; clock.now += 4_000 }
    })
    writeFileSync(join(home, 'config.yaml'), text)
    const installed = await installNativeYamlHooks(rule(), command)
    expect(vi.mocked(console.error).mock.calls).toEqual([])
    expect(installed).toBe(true)
    expect(read).toBe(true)
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toContain(`--hermes-home ${home}`)
  })

  // Hermes writes config.yaml with CRLF on Windows (measured 2026-11-09, DESKTOP-0TFH0OJ). Every line then ends with
  // `\r`, so an exact match on our own marker missed: the block read as somebody else's `hooks:` and was reported foreign
  // at every launch, the session was never registered, and the harness sat on "confirm native hooks" for ever.
  it('recognises its own block in a file Windows wrote with CRLF, and does not report it foreign', async () => {
    writeFileSync(join(profile, 'config.yaml'), 'model: y\r\n')
    expect(await installNativeYamlHooks(rule(), command)).toBe(true)
    const installed = readFileSync(join(home, 'config.yaml'), 'utf8')
    // Rewrite the whole file the way Hermes would: the same text, every line CRLF.
    writeFileSync(join(home, 'config.yaml'), installed.replaceAll('\n', '\r\n'))
    const errors: string[] = []
    vi.mocked(console.error).mockImplementation((line: unknown) => { errors.push(String(line)) })
    expect(await installNativeYamlHooks(rule(), command)).toBe(true)
    expect(errors.filter((line) => line.includes('has its own `hooks:` block'))).toEqual([])
    // One block, not two: a second pass recognised and replaced the first.
    const after = readFileSync(join(home, 'config.yaml'), 'utf8')
    expect(after.split('machine-adapter: session discovery').length - 1).toBe(1)
    expect(after).toContain(`--hermes-home ${home}`)
  })

  it('still refuses one past the limit, and leaves it as it is', async () => {
    const huge = lines(40_000)
    writeFileSync(join(home, 'config.yaml'), huge)
    expect(await installNativeYamlHooks(rule(), command)).toBe(false)
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(huge)
  })

  // Removal had only the 1 MiB file limit: a file of 1.4M tokens held the daemon's thread 7 s, and with a clock that
  // let it finish, it was edited (#4896).
  it('refuses removal from one past the limit, and leaves it and the approvals as they are', async () => {
    testClock()
    expect(await installNativeYamlHooks(rule(), command, home)).toBe(true)
    const installed = readFileSync(join(home, 'config.yaml'), 'utf8')
    const room = 1024 * 1024 - Buffer.byteLength(installed) - 32
    const text = `big: [${Array(Math.floor(room / 3)).fill('1').join(', ')}]\n${installed}`
    writeFileSync(join(home, 'config.yaml'), text)
    const approvals = readFileSync(join(home, HERMES_HOOK_SETTINGS.allowlist), 'utf8')
    expect(await removeNativeYamlHooks(rule(), [home])).toEqual([{ file: join(home, 'config.yaml'), removed: 0,
      failed: 'the YAML configuration exceeds its structure limit', failedKind: 'the YAML configuration exceeds its structure limit' }])
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(text)
    expect(readFileSync(join(home, HERMES_HOOK_SETTINGS.allowlist), 'utf8')).toBe(approvals)
  })

  // The lines of its `hooks` keys were counted again for each key: from the top of the file (a capped file of
  // `hooks:` keys held the daemon's thread 20 s), then from the start of the key's own line (a flow mapping of them on
  // one line read that line once per key) (#4889).
  it('finds the line of each hooks key reading the file once', () => {
    const text = Array.from({ length: 10 }, (_, line) => `${line ? ' ' : '{'}${Array(100).fill('hooks: 1').join(', ')}`).join(',\n') + '}\n'
    const document = parseDocument(text, { uniqueKeys: false })
    const indexOf = vi.spyOn(String.prototype, 'indexOf')
    let found: Set<number>, read = 0
    try {
      found = hooksKeyLines(text, document)
      indexOf.mock.calls.forEach(([search, from], call) => {
        if (search !== '\n' || String(indexOf.mock.contexts[call]) !== text) return
        const at = indexOf.mock.results[call]!.value as number
        read += (at < 0 ? text.length : at + 1) - (from ?? 0)
      })
    } finally { indexOf.mockRestore() }
    expect([...found]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(read).toBeLessThanOrEqual(text.length)
  })
})

// yaml refuses to expand a document that uses one anchor 100 times, and the edit of the pane names expanded the whole
// file to prove it changed nothing else: a config sharing its provider settings among 120 models got no hooks, and
// kept them on uninstall (#4896).
describe('one anchor used many times', () => {
  const rule = () => ({ ...HERMES_HOOK_SETTINGS, home })
  const command = (at: string) => `node /fixture/notify.mjs --port 4242 --data-dir /fixture/data --hermes-home ${at} --engine hermes`
  const shared = 'x-defaults: &defaults\n  timeout: 30\n  retries: 2\nmodels:\n'
    + Array.from({ length: 120 }, (_, at) => `  m${at}:\n    <<: *defaults\n    name: m${at}\n`).join('')
    + 'terminal:\n  backend: local\n  client_env_passthrough: []\n'
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}) })

  it('takes the hooks and the pane names, and uninstall gives the file back as it was', async () => {
    writeFileSync(join(home, 'config.yaml'), shared)
    expect(await installNativeYamlHooks(rule(), command, home)).toBe(true)
    const installed = readFileSync(join(home, 'config.yaml'), 'utf8')
    expect(installed).toContain(`--hermes-home ${home}`)
    expect(installed).toContain('client_env_passthrough: ["HARNESS_PANE", "TMUX_PANE"]')
    expect((await removeNativeYamlHooks(rule(), [home])).filter((outcome) => outcome.failed)).toEqual([])
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(shared)
  })

  // 10^depth leaves, expanded. Read without following an alias, the edit is linear in the file.
  it.each([9, 30])('edits a billion-laughs config of depth %i without following one alias', (depth) => {
    const levels = ['a0: &a0 [lol, lol, lol, lol, lol, lol, lol, lol, lol, lol]']
    for (let level = 1; level < depth; level++) levels.push(`a${level}: &a${level} [${Array(10).fill(`*a${level - 1}`).join(', ')}]`)
    const resolve = vi.spyOn(Alias.prototype, 'resolve')
    expect(editPassthrough(`${levels.join('\n')}\nterminal:\n  client_env_passthrough: []\n`, HERMES_HOOK_SETTINGS.passthrough))
      .toContain('client_env_passthrough: ["HARNESS_PANE", "TMUX_PANE"]')
    expect(resolve).not.toHaveBeenCalled()
  })

  // An edit there would change the key that refers to it too.
  it('leaves a list, or a section, that another key refers to unedited', () => {
    expect(editPassthrough('terminal:\n  client_env_passthrough: &names []\nother: *names\n', HERMES_HOOK_SETTINGS.passthrough)).toBeNull()
    expect(editPassthrough('terminal: &terminal\n  client_env_passthrough: []\nother:\n  <<: *terminal\n', HERMES_HOOK_SETTINGS.passthrough)).toBeNull()
  })

  // The comparison reads an alias by its name: a name of the list taken out, or a flow list written again without its
  // anchor, left the key that referred to it naming an earlier anchor of the same name, and the edit was taken.
  it('leaves a list one of whose names another key refers to unedited', () => {
    const spec = HERMES_HOOK_SETTINGS.passthrough
    expect(editPassthrough('x: &h OTHER\nterminal:\n  client_env_passthrough:\n    - &h HARNESS_PANE\n    - GEM_HOME\ny: *h\n', spec, true)).toBeNull()
    expect(editPassthrough('x: &h OTHER\nterminal:\n  client_env_passthrough: [&h GEM_HOME]\ny: *h\n', spec)).toBeNull()
  })
})

describe('a duplicate key', () => {
  const rule = () => ({ ...HERMES_HOOK_SETTINGS, home })
  const command = (at: string) => `node /fixture/notify.mjs --port 4242 --data-dir /fixture/data --hermes-home ${at} --engine hermes`
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}) })

  it.each([
    ['at the top', 'model: a\nmodel: b\n'],
    ['in a section', 'terminal:\n  backend: local\n  backend: docker\n'],
    ['in a flow mapping', 'terminal: {backend: local, backend: docker}\n'],
    ['in a mapping in a list', 'servers:\n  - name: a\n    name: b\n'],
    ['as a mapping key', '? {a: 1, a: 2}\n: x\n'],
  ])('%s holds the install, and leaves the file as it is', async (_, text) => {
    writeFileSync(join(home, 'config.yaml'), text)
    expect(await installNativeYamlHooks(rule(), command, home)).toBe(false)
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(text)
  })

  it('in the section of the pane names leaves the list unedited', () => {
    expect(editPassthrough('terminal:\n  client_env_passthrough: []\n  backend: local\n  backend: docker\n', HERMES_HOOK_SETTINGS.passthrough)).toBeNull()
  })

  it('that taking the hooks out would make holds the removal, and leaves the file as it is', async () => {
    writeFileSync(join(home, 'config.yaml'), 'terminal:\n  backend: local\n')
    expect(await installNativeYamlHooks(rule(), command, home)).toBe(true)
    // A line after Harness's block, indented, is a key of the hooks mapping; without the block it is the terminal's second.
    const text = `${readFileSync(join(home, 'config.yaml'), 'utf8')}  backend: docker\n`
    writeFileSync(join(home, 'config.yaml'), text)
    const outcomes = await removeNativeYamlHooks(rule(), [home])
    expect(outcomes).toContainEqual(expect.objectContaining({ file: join(home, 'config.yaml'), removed: 0,
      failedKind: 'the YAML configuration would not stay a complete mapping' }))
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe(text)
  })
})

it('says what each home did in the homes\' order, whichever home finishes first', async () => {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
  const rule = { ...HERMES_HOOK_SETTINGS, home }
  const command = (at: string) => `node /fixture/notify.mjs --port 4242 --data-dir /fixture/data --hermes-home ${at} --engine hermes`
  // Hermes' own configs have a `terminal:` section, which takes the pane names without a word.
  writeFileSync(join(home, 'config.yaml'), 'model: x\nterminal:\n  backend: local\n')
  writeFileSync(join(profile, 'config.yaml'), 'model: y\nterminal:\n  backend: local\n')

  profileFirst()
  expect(await installNativeYamlHooks(rule, command)).toBe(true)
  expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toContain(`--hermes-home ${home}`)
  expect(readFileSync(join(profile, 'config.yaml'), 'utf8')).toContain(`--hermes-home ${profile}`)
  expect(lines).toEqual([
    `[hooks] installed Hermes session hooks → ${hashOf(join(home, 'config.yaml'))} (outside the home)`,
    '[hooks] (takes effect on the next hermes session start)',
    `[hooks] installed Hermes session hooks → ${hashOf(join(profile, 'config.yaml'))} (outside the home)`,
    '[hooks] (takes effect on the next hermes session start)',
  ])

  lines.length = 0
  profileFirst()
  expect(await installNativeYamlHooks(rule, command)).toBe(true)
  expect(lines).toEqual(['[hooks] Hermes session hooks already installed', `[hooks] Hermes session hooks already installed (${hashOf(profile)} (outside the home))`])
})

// A path names the person's home, and Export logs sends the log off the machine: each line names a config, and a
// profile, by a hash.
it('a hook install names its file by a hash, never its path', async () => {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
  // A default home with no config yet, a profile whose config has no list for the pane names, and one with hooks of the
  // person's own, which is told what to add by hand: the entries name the home, so the line names the command that prints them.
  const at = join(mkdtempSync(join(root, 'sentinel-')), 'hermes'), work = join(at, 'profiles', 'work'), theirs = join(at, 'profiles', 'theirs')
  mkdirSync(work, { recursive: true }); writeFileSync(join(work, 'config.yaml'), 'model: y\n')
  mkdirSync(theirs, { recursive: true }); writeFileSync(join(theirs, 'config.yaml'), 'hooks:\n  on_session_start: []\n')
  const rule = { ...HERMES_HOOK_SETTINGS, home: at }
  const command = (home: string) => `node /fixture/notify.mjs --port 4242 --data-dir /fixture/data --hermes-home ${home} --engine hermes`
  await installNativeYamlHooks(rule, command)
  await installNativeYamlHooks(rule, command)
  expect(lines.join('\n')).not.toContain('sentinel')
  expect(lines).toContain(`[hooks] no Hermes config at ${hashOf(join(at, 'config.yaml'))} (outside the home) — skipping (run hermes once first)`)
  expect(lines).toContain(`[hooks] installed Hermes session hooks → ${hashOf(join(work, 'config.yaml'))} (outside the home)`)
  expect(lines).toContain(`[hooks] ${hashOf(join(work, 'config.yaml'))} (outside the home) has no terminal.client_env_passthrough list to add Harness's pane names to:`
    + ' sessions from a shared Hermes gateway (Hermes 0.22+) will not bind to their harness')
  expect(lines).toContain(`[hooks] Hermes session hooks already installed (${hashOf(work)} (outside the home))`)
  expect(lines).toContain(`[hooks] ${hashOf(join(theirs, 'config.yaml'))} (outside the home) has its own \`hooks:\` block — leaving it untouched.`)
  expect(lines).toContain('[hooks] run `harness hooks hermes` for the entries to add under it to mirror Hermes sessions')
  expect(lines.filter((line) => line.startsWith('[hooks]   '))).toEqual([])
})

// Hermes 0.22+ runs every session's hooks in one shared gateway, so a hook names the gateway's pane. Each client's
// listed environment is frozen with its session (terminal.client_env_passthrough), which is how a hook's session is
// traced back to its pane. These are the lists Harness edits for that, in the person's own file.
describe('the pane names in Hermes\' terminal.client_env_passthrough', () => {
  const spec = HERMES_HOOK_SETTINGS.passthrough
  const ours = '["HARNESS_PANE", "TMUX_PANE"]'

  it('fills the empty list Hermes writes, keeping its comment (DESKTOP-0TFH0OJ\'s line)', () => {
    const text = 'terminal:\n  backend: local\n  client_env_passthrough: []  # e.g. ["GEM_HOME", "POETRY_HOME"]\n  timeout: 180\n'
    expect(editPassthrough(text, spec)).toBe(
      `terminal:\n  backend: local\n  client_env_passthrough: ${ours}  # e.g. ["GEM_HOME", "POETRY_HOME"]\n  timeout: 180\n`)
  })

  it('keeps the person\'s own names first, and adds only what is missing', () => {
    expect(editPassthrough('terminal:\n  client_env_passthrough: ["GEM_HOME", "TMUX_PANE"]\n', spec))
      .toBe('terminal:\n  client_env_passthrough: ["GEM_HOME", "TMUX_PANE", "HARNESS_PANE"]\n')
  })

  it('leaves a list that has them byte for byte', () => {
    const text = `terminal:\n  client_env_passthrough: ${ours}\n`
    expect(editPassthrough(text, spec)).toBe(text)
  })

  it('adds item lines to a block list, at its own indentation', () => {
    expect(editPassthrough('terminal:\n  client_env_passthrough:\n    - GEM_HOME\n  timeout: 180\n', spec))
      .toBe('terminal:\n  client_env_passthrough:\n    - GEM_HOME\n    - "HARNESS_PANE"\n    - "TMUX_PANE"\n  timeout: 180\n')
  })

  it('makes the key the section\'s first line when there is none (an older Hermes\' config)', () => {
    expect(editPassthrough('model: x\nterminal:\n  backend: local\n', spec))
      .toBe(`model: x\nterminal:\n  client_env_passthrough: ${ours}\n  backend: local\n`)
  })

  // Hermes reads the keys a section merges as its own, and a key of its own over them: one written in front of a merge
  // hid the person's merged list from Hermes.
  it('adds no list to a section that merges another, whose list it would hide', () => {
    const merged = 'base: &base\n  client_env_passthrough: [GEM_HOME]\nterminal:\n  <<: *base\n  backend: local\n'
    expect(editPassthrough(merged, spec)).toBeNull()
    // A YAML 1.1 document reads `<<` as a merge already.
    expect(editPassthrough(`%YAML 1.1\n---\n${merged}`, spec)).toBeNull()
  })

  it('gives `key:` with nothing after it a list', () => {
    expect(editPassthrough('terminal:\n  client_env_passthrough:\n  backend: local\n', spec))
      .toBe(`terminal:\n  client_env_passthrough: ${ours}\n  backend: local\n`)
  })

  it('keeps a CRLF file CRLF', () => {
    expect(editPassthrough('terminal:\r\n  backend: local\r\n', spec))
      .toBe(`terminal:\r\n  client_env_passthrough: ${ours}\r\n  backend: local\r\n`)
  })

  it('edits nothing it cannot read as a list of names', () => {
    expect(editPassthrough('model: x\n', spec)).toBeNull()
    expect(editPassthrough('terminal: {backend: local}\n', spec)).toBeNull()
    expect(editPassthrough('terminal:\n  client_env_passthrough: GEM_HOME\n', spec)).toBeNull()
    expect(editPassthrough('terminal:\n  client_env_passthrough: [1, 2]\n', spec)).toBeNull()
  })

  it('takes out only its own names on removal', () => {
    expect(editPassthrough('terminal:\n  client_env_passthrough: ["GEM_HOME", "HARNESS_PANE", "TMUX_PANE"]  # mine\n', spec, true))
      .toBe('terminal:\n  client_env_passthrough: ["GEM_HOME"]  # mine\n')
    expect(editPassthrough('terminal:\n  client_env_passthrough:\n    - HARNESS_PANE\n    - GEM_HOME\n    - TMUX_PANE\n  timeout: 1\n', spec, true))
      .toBe('terminal:\n  client_env_passthrough:\n    - GEM_HOME\n  timeout: 1\n')
    expect(editPassthrough('terminal:\n  client_env_passthrough:\n    - HARNESS_PANE\n    - TMUX_PANE\n  timeout: 1\n', spec, true))
      .toBe('terminal:\n  client_env_passthrough: []\n  timeout: 1\n')
    const without = 'terminal:\n  backend: local\n'
    expect(editPassthrough(without, spec, true)).toBe(without)
  })

  it('installs the names with the hooks, says so when there is no list, and uninstall takes them out', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
    const rule = { ...HERMES_HOOK_SETTINGS, home }
    const command = (at: string) => `node /fixture/notify.mjs --port 4242 --data-dir /fixture/data --hermes-home ${at} --engine hermes`
    writeFileSync(join(home, 'config.yaml'), 'model: x\nterminal:\n  client_env_passthrough: ["GEM_HOME"]\n')
    expect(await installNativeYamlHooks(rule, command, home)).toBe(true)
    const installed = readFileSync(join(home, 'config.yaml'), 'utf8')
    expect(installed).toContain('client_env_passthrough: ["GEM_HOME", "HARNESS_PANE", "TMUX_PANE"]')
    expect(installed).toContain('--engine hermes')

    await removeNativeYamlHooks(rule, [home])
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toBe('model: x\nterminal:\n  client_env_passthrough: ["GEM_HOME"]\n')

    lines.length = 0
    expect(await installNativeYamlHooks(rule, command, profile)).toBe(true)
    expect(lines[0]).toBe(`[hooks] ${hashOf(join(profile, 'config.yaml'))} (outside the home) has no terminal.client_env_passthrough list to add Harness's pane names to:`
      + ' sessions from a shared Hermes gateway (Hermes 0.22+) will not bind to their harness')
  })
})

// The preparation's deadline bounds the disk, not the read: a config near the token limit takes 1.2 s to read on an
// M-series Mac, and a machine four times slower or busier lost a healthy install to it (#4896).
describe('a slow read of the settings', () => {
  const rule = () => ({ ...HERMES_HOOK_SETTINGS, home })
  const command = (at: string) => `node /fixture/notify.mjs --port 4242 --data-dir /fixture/data --hermes-home ${at} --engine hermes`
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}) })

  it('takes the hooks when reading the config takes 6 s of the clock and the disk answers at once', async () => {
    const clock = testClock()
    const text = Array.from({ length: 6_000 }, (_, at) => `key_${at}: value # a note`).join('\n') + '\n'
    const lex = Lexer.prototype.lex
    let read = false
    vi.spyOn(Lexer.prototype, 'lex').mockImplementation(function* (this: Lexer, ...args: Parameters<Lexer['lex']>) {
      const first = !read && args[0] === text
      yield* lex.apply(this, args)
      if (first) { read = true; clock.now += 6_000 }
    })
    writeFileSync(join(home, 'config.yaml'), text)
    const installed = await installNativeYamlHooks(rule(), command, home)
    expect(vi.mocked(console.error).mock.calls).toEqual([])
    expect(installed).toBe(true)
    expect(read).toBe(true)
    expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toContain(`--hermes-home ${home}`)
  })
})
