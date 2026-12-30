/** Muse's hooks in its own settings.json: what Harness adds and takes out, and that every other byte stays. */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd']
let root = '', file = ''
/** On Windows a line names Harness's hook file, which holds the arguments (museHookFile.ts). */
const WINDOWS = process.platform === 'win32'
const LINE = WINDOWS ? 'harness-muse-hook.cmd' : '--engine muse'
const hookFile = () => join(root, 'harness', 'harness-muse-hook.cmd')
/** What the hooks run: their own line, or the hook file's. */
const run = () => WINDOWS ? readFileSync(hookFile(), 'utf8') : text()
const said: string[] = []

/** The devices' setup and the uninstall's remover over this test's own folders; [lean] as a release's devices run: from
 *  the lean bundle in the data folder, which has no notify.mjs beside it. */
async function load(platform?: NodeJS.Platform, lean = false) {
  vi.resetModules()
  if (lean) vi.doMock('../engines/kit/notifyHooks.js', async (real) => ({ ...await real<object>(), missingHookScript: () => '/none/notify.mjs' }))
  else vi.doUnmock('../engines/kit/notifyHooks.js')
  vi.stubEnv('ADAPTER_CLI_DIR', join(root, 'cli'))
  vi.stubEnv('XDG_CONFIG_HOME', join(root, 'config'))
  vi.stubEnv('XDG_DATA_HOME', join(root, 'data'))
  vi.stubEnv('ADAPTER_DATA_DIR', join(root, 'harness'))
  const { createMuseHookSetup, removeMuseHooks } = await import('./museHooks.js')
  let port = 18473
  const setup = createMuseHookSetup({ port: () => port, log: (line) => { said.push(line) }, platform })
  return {
    install: async (at = 18473) => { port = at; await setup.pass() },
    remove: () => removeMuseHooks(),
  }
}
const text = () => readFileSync(file, 'utf8')
const write = (value: string | Buffer) => { mkdirSync(join(root, 'config', 'muse'), { recursive: true }); writeFileSync(file, value) }
const hooksOf = (value: string) => JSON.parse(value).hooks as Record<string, { hooks: { command: string }[] }[]>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'muse-hooks-'))
  file = join(root, 'config', 'muse', 'settings.json')
  mkdirSync(join(root, 'data', 'muse'), { recursive: true })
  mkdirSync(join(root, 'harness'))
  said.length = 0
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

/** The person's files, each as they may stand: Muse's own layout, one line, tabs, Windows line ends, hooks of theirs. */
const THEIRS: Record<string, string> = {
  'as Muse writes it': '{\n  "schema_version": 1,\n  "tui": {\n    "theme": "dynamic"\n  }\n}',
  'one line': '{"schema_version":1,"model":"a, \\"b\\" }]"}',
  'tabs and blanks': '\n{\t"schema_version" : 1 ,\n\n\t"x": [ 1,2 , {"a":[]} ]\t}\n\n',
  'Windows line ends': '{\r\n  "schema_version": 1,\r\n  "tui": {}\r\n}\r\n',
  'only the version': '{ "schema_version": 1 }',
  'hooks of the person\'s': '{\n  "schema_version": 1,\n  "hooks": {\n    "Stop": [\n      {\n        "hooks": [ {"type":"command", "command":"say done"} ]\n      }\n    ],\n    "PreToolUse": [{"matcher":"bash","hooks":[{"type":"command","command":"/x/y"}]}]\n  },\n  "after": 1e2\n}\n',
}

describe("Muse's hooks, from the devices", () => {
  it.each(Object.entries(THEIRS))('adds one command an event and gives the file back byte for byte: %s', async (_name, theirs) => {
    write(theirs)
    const muse = await load()
    await muse.install()
    const hooks = hooksOf(text())
    for (const event of EVENTS) {
      expect(hooks[event].at(-1)!.hooks).toEqual([{ type: 'command', command: expect.stringContaining(LINE), timeout: 5, async: true }])
    }
    const once = text()
    await muse.install()
    expect(text()).toBe(once)
    await muse.install(19999)
    expect(run()).toContain('19999')
    expect(run()).not.toContain('18473')
    expect(text().length).toBe(once.length)
    expect(await muse.remove()).toMatchObject({ removed: EVENTS.length })
    expect(text()).toBe(theirs)
  })

  it('makes the file where there is none, with the version Muse asks for, and takes it away again', async () => {
    const muse = await load()
    await muse.install()
    expect(JSON.parse(text()).schema_version).toBe(1)
    expect(Object.keys(hooksOf(text()))).toEqual(EVENTS)
    await muse.remove()
    expect(existsSync(file)).toBe(false)
  })

  it('takes its hook alone out of a block it shares, and out of a file Muse wrote anew', async () => {
    const muse = await load()
    await muse.install()
    const ours = hooksOf(text()).Stop[0].hooks[0]
    write(JSON.stringify({ schema_version: 1, hooks: { Stop: [{ matcher: 'x', hooks: [{ type: 'command', command: '/a' }, ours, { type: 'command', command: '/b' }] }] } }, null, 2))
    await muse.remove()
    expect(text()).toBe(JSON.stringify({ schema_version: 1, hooks: { Stop: [{ matcher: 'x', hooks: [{ type: 'command', command: '/a' }, { type: 'command', command: '/b' }] }] } }, null, 2))
  })

  it('makes one of several of its own, whatever port they name', async () => {
    const muse = await load()
    await muse.install(19918)
    const old = hooksOf(text()).Stop[0]
    write(JSON.stringify({ schema_version: 1, hooks: { Stop: [old, { hooks: [{ type: 'command', command: '/mine' }] }, old] } }))
    await muse.install()
    expect(hooksOf(text()).Stop.map((block) => block.hooks[0].command)).toEqual(['/mine', expect.stringContaining(WINDOWS ? LINE : '18473')])
  })

  const HELD: Record<string, string | Buffer> = {
    'not JSON': '{ not json',
    'with a comment': '{\n  // mine\n  "schema_version": 1\n}',
    'a byte order mark, which Muse does not read': Buffer.from('\ufeff{"schema_version":1}'),
    'no version, which Muse does not read': '{"tui":{}}',
    'another version': '{"schema_version":2}',
    'hooks that are no object': '{"schema_version":1,"hooks":[]}',
    'an event that is no list': '{"schema_version":1,"hooks":{"Stop":{}}}',
    'hooks named twice': '{"schema_version":1,"hooks":{},"hooks":{}}',
    'not UTF-8': Buffer.from([0x7b, 0xff, 0x7d]),
  }
  it.each(Object.entries(HELD))('leaves a file it does not know alone, with one line: %s', async (_name, held) => {
    write(held)
    const muse = await load()
    await muse.install()
    expect(readFileSync(file)).toEqual(Buffer.from(held))
    expect(said).toHaveLength(1)
    expect(said[0]).not.toContain(root)
    // Said once, not at each scan.
    await muse.install()
    expect(said).toHaveLength(1)
    expect((await muse.remove()).removed).toBe(0)
    expect(readFileSync(file)).toEqual(Buffer.from(held))
  })

  it('takes its hooks out of a file of a later version', async () => {
    write(THEIRS['one line'])
    const muse = await load()
    await muse.install()
    write(text().replace('"schema_version":1', '"schema_version":2'))
    expect(await muse.remove()).toEqual({ file, removed: EVENTS.length })
    expect(text()).toBe(THEIRS['one line'].replace('"schema_version":1', '"schema_version":2'))
  })

  it('leaves a hooks member that is no object as it is, and ends', async () => {
    const held = '{"schema_version":1,"hooks":"[notify.mjs"}'
    write(held)
    expect((await (await load()).remove()).removed).toBe(0)
    expect(text()).toBe(held)
  })

  it('names a file of its own on Windows, which holds the arguments, and takes it away with the hooks', async () => {
    write(THEIRS['one line'])
    const muse = await load('win32')
    await muse.install()
    const once = text()
    expect(hooksOf(once).Stop[0].hooks[0].command).toMatch(/^[^" ]*harness-muse-hook\.cmd$/)
    expect(readFileSync(hookFile(), 'utf8')).toMatch(/^@".*notify\.mjs" --port 18473 .*--engine muse\r\n$/)
    // A daemon on another port: the file alone changes.
    await muse.install(19999)
    expect(text()).toBe(once)
    expect(readFileSync(hookFile(), 'utf8')).toContain('--port 19999 ')
    expect((await muse.remove()).removed).toBe(EVENTS.length)
    expect([text(), existsSync(hookFile())]).toEqual([THEIRS['one line'], false])
  })

  it('writes nothing on a computer without Muse', async () => {
    rmSync(join(root, 'data', 'muse'), { recursive: true })
    const muse = await load()
    await muse.install()
    expect(existsSync(join(root, 'config'))).toBe(false)
  })

  it("runs the installed CLI's notify.mjs where a release's devices have none beside them, and none that is not there", async () => {
    write(THEIRS['one line'])
    const muse = await load(undefined, true)
    await muse.install()
    expect([text(), said]).toEqual([THEIRS['one line'], ['[device] muse hooks · not installed · notify.mjs is missing']])
    const script = join(root, 'cli', 'notify.mjs')
    mkdirSync(join(root, 'cli'))
    writeFileSync(script, '')
    await muse.install()
    expect(run()).toContain(script)
    expect(run().match(/notify\.mjs/g)).toHaveLength(WINDOWS ? 1 : EVENTS.length)
    await muse.remove()
    expect(text()).toBe(THEIRS['one line'])
  })

  it("runs the installed CLI's notify.mjs before one a checkout has", async () => {
    write(THEIRS['one line'])
    const script = join(root, 'cli', 'notify.mjs')
    mkdirSync(join(root, 'cli'))
    writeFileSync(script, '')
    const muse = await load()
    await muse.install()
    expect(run()).toContain(script)
  })

  // The devices run under a name of their own (harnessd/processName.ts), and hooks that name it are not known as ours: each
  // scan added five more.
  it('adds its hooks once where the devices run on their own Node, whatever name it was started by', async () => {
    write(THEIRS['one line'])
    vi.stubEnv('ADAPTER_RUNTIME_DIR', join(root, 'runtime'))
    const { execPath } = process
    process.execPath = join(root, 'node', 'libexec', 'harnessd', 'harnessd-devices')
    try {
      const muse = await load()
      await muse.install()
      const once = text()
      expect(run()).toContain(join(root, 'node', 'bin', 'node'))
      await muse.install()
      expect(text()).toBe(once)
      await muse.remove()
      expect(text()).toBe(THEIRS['one line'])
    } finally {
      process.execPath = execPath
    }
  })

  // On Windows no engine's settings are followed through a link (nativePaths.ts walkWindows): left alone, and said.
  it('writes through a link, which stays a link, and on Windows leaves its file alone', async () => {
    const real = join(root, 'dotfiles.json')
    writeFileSync(real, THEIRS['one line'])
    mkdirSync(join(root, 'config', 'muse'), { recursive: true })
    symlinkSync(real, file)
    const muse = await load()
    await muse.install()
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    if (WINDOWS) expect([readFileSync(real, 'utf8'), said]).toEqual([THEIRS['one line'], [expect.stringContaining('not installed')]])
    else expect(readFileSync(real, 'utf8')).toContain(LINE)
    await muse.remove()
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe(THEIRS['one line'])
  })

  it('leaves a read-only file alone', async () => {
    write(THEIRS['one line'])
    chmodSync(file, 0o444)
    const muse = await load()
    await muse.install()
    expect(text()).toBe(THEIRS['one line'])
    expect(said).toHaveLength(1)
  })
})
