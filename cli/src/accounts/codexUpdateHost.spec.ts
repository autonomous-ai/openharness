import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexUpdate, installerOf } from './codexUpdate.js'
import { engineDownloading } from '../engines/kit/downloadMarker.js'
import { codexUpdateHost, UPDATES_FILE } from './codexUpdateHost.js'

// A throwaway npm prefix with a stand-in Codex and npm: never the person's own.
let root: string, prefix: string, lines: string[]

const script = (path: string, body: string): void => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

beforeEach(() => {
  // Its real path, as the program's is read (macOS's temp folder is a link).
  root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-update-')))
  prefix = join(root, 'prefix')
  const pkg = join(prefix, 'lib', 'node_modules', '@openai', 'codex', 'bin')
  mkdirSync(pkg, { recursive: true })
  mkdirSync(join(prefix, 'bin'))
  writeFileSync(join(root, 'version'), '0.175.0')
  script(join(pkg, 'codex.js'), `echo "codex-cli $(cat '${join(root, 'version')}')"`)
  symlinkSync(join(pkg, 'codex.js'), join(prefix, 'bin', 'codex'))
  lines = []
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

/** The hold's processes this one started: its children whose command line names a download. */
const holders = (): string[] => {
  try { return execFileSync('pgrep', ['-P', String(process.pid), '-f', 'harness-download'], { encoding: 'utf8' }).split('\n').filter(Boolean) } catch { return [] }
}

// Another node first on the PATH, as Homebrew's or another nvm version can be: it is never the one that installs.
const host = (platform: NodeJS.Platform = 'darwin') => codexUpdateHost({
  dataDir: root, env: async () => ({ PATH: `${join(root, 'other')}:${join(prefix, 'bin')}:/usr/bin:/bin` }), log: (line) => { lines.push(line) }, platform,
  home: join(root, 'home'),
})

describe.skipIf(process.platform === 'win32')('the update behind Skip, on this computer (#6109)', () => {
  it('finds the Codex agents launch, runs the npm beside it, and reads the new version from the program', async () => {
    const cli = join(prefix, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
    mkdirSync(join(cli, '..'), { recursive: true })
    writeFileSync(cli, '')
    mkdirSync(join(root, 'other'))
    script(join(root, 'other', 'node'), `echo wrong > '${join(root, 'version')}'`)
    // As npm does with that prefix: the package in its lib/node_modules, here a program that answers 0.180.0.
    const staging = join(prefix, 'lib', 'node_modules', '.harness-codex-update')
    script(join(prefix, 'bin', 'node'), [
      `[ "$*" = "${cli} install -g --prefix=${staging} @openai/codex@latest" ] && [ ! -t 0 ] || exit 1`,
      `mkdir -p '${staging}/lib/node_modules/@openai/codex/bin' '${staging}/bin'`,
      `printf '#!/bin/sh\\necho "codex-cli 0.180.0"\\n' > '${staging}/lib/node_modules/@openai/codex/bin/codex.js'`,
      `chmod 755 '${staging}/lib/node_modules/@openai/codex/bin/codex.js'`,
    ].join('\n'))
    const deps = host()
    const program = (await deps.program())!
    expect(installerOf(program.real, 'darwin')).toMatchObject({ kind: 'npm', command: join(prefix, 'bin', 'node') })
    await createCodexUpdate(deps).skipped()
    expect(lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.180.0 · worked'])
    expect(JSON.parse(readFileSync(join(root, UPDATES_FILE), 'utf8'))).toEqual([])
    // The bin link is as it was, and names the new package; nothing of ours is left.
    expect(readlinkSync(join(prefix, 'bin', 'codex'))).toBe(join(prefix, 'lib', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'))
    expect(await deps.version(join(prefix, 'bin', 'codex'))).toBe('codex-cli 0.180.0')
    expect(readdirSync(join(prefix, 'lib', 'node_modules')).sort()).toEqual(['@openai', 'npm'])
    expect(readdirSync(join(prefix, 'lib', 'node_modules', '@openai'))).toEqual(['codex'])
  })

  it('knows the program again after an install wrote it anew, so that each version is tried once', async () => {
    const deps = host(), before = (await deps.program())!
    const file = join(prefix, 'lib', 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    // As npm writes it: a new file in its place.
    rmSync(file)
    script(file, 'echo "codex-cli 0.175.0"')
    expect((await deps.program())!.key).toBe(before.key)
  })

  it('ends an installer past its time with the process group it started', async () => {
    const child = join(root, 'child.pid')
    script(join(prefix, 'bin', 'npm'), `sleep 30 & echo $! > '${child}.part' && mv '${child}.part' '${child}'; wait`)
    const deps = host()
    let pid = 0
    const ran = deps.run(join(prefix, 'bin', 'npm'), [], {}, 3_000, async (started) => { pid = started })
    await vi.waitFor(() => { expect(existsSync(child)).toBe(true) }, { timeout: 3_000 })
    expect(await ran).toBe('timeout')
    expect(pid).toBeGreaterThan(0)
    const sleeper = Number(readFileSync(child, 'utf8'))
    // Gone once reaped: a killed process is a zombie until then, which kill -0 still finds.
    await vi.waitFor(() => { expect(() => process.kill(sleeper, 0)).toThrow() }, { timeout: 1_000 })
  })

  it('leaves nothing of the group once it says timeout: a child that outlives the ask to end is ended too', async () => {
    const child = join(root, 'child.pid')
    // The child ignores SIGTERM; npm itself ends by it. A put-back after must not run beside the child.
    script(join(prefix, 'bin', 'npm'), `sh -c 'trap "" TERM; sleep 30' & echo $! > '${child}.part' && mv '${child}.part' '${child}'; wait`)
    const ran = host().run(join(prefix, 'bin', 'npm'), [], {}, 3_000, async () => {})
    await vi.waitFor(() => { expect(existsSync(child)).toBe(true) }, { timeout: 3_000 })
    expect(await ran).toBe('timeout')
    const left = Number(readFileSync(child, 'utf8'))
    await vi.waitFor(() => { expect(() => process.kill(left, 0)).toThrow() }, { timeout: 1_000 })
  })

  it('ends the installer, and says so, when its record can\'t be written', async () => {
    script(join(prefix, 'bin', 'npm'), 'sleep 30 & wait')
    let leader = 0
    const ran = host().run(join(prefix, 'bin', 'npm'), [], {}, 60_000, async (pid) => {
      leader = pid
      throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    })
    await expect(ran).rejects.toMatchObject({ code: 'ENOSPC' })
    // Gone once reaped: a killed process is a zombie until then, which kill -0 still finds.
    await vi.waitFor(() => { expect(() => process.kill(-leader, 0)).toThrow() }, { timeout: 1_000 })
  })

  it('takes an installer that is over before its start is read for done, or for failed by its own code', async () => {
    // A ps that answers late, as a busy computer's can: the installer is over and gone by then.
    const slow = join(root, 'slow')
    mkdirSync(slow)
    script(join(slow, 'ps'), 'sleep 0.3; exec /bin/ps "$@"')
    const saved = process.env.PATH
    try {
      process.env.PATH = `${slow}:${saved}`
      for (const [code, how] of [[0, 'done'], [3, 'failed']] as const) {
        script(join(prefix, 'bin', 'npm'), `exit ${code}`)
        let recorded = 0
        expect(await host().run(join(prefix, 'bin', 'npm'), [], {}, 60_000, async () => { recorded++ })).toBe(how)
        // Nothing to record of one that is over: a restart has nothing to wait for.
        expect(recorded).toBe(0)
      }
    } finally { process.env.PATH = saved }
  })

  it('runs no installer whose start can\'t be read: a restart could not tell it from another process', async () => {
    script(join(prefix, 'bin', 'npm'), 'sleep 30 & wait')
    const saved = process.env.PATH
    let leader = 0, recorded = false
    try {
      // No ps to be found: the start can't be read.
      process.env.PATH = join(root, 'none')
      const ran = host().run(join(prefix, 'bin', 'npm'), [], {}, 60_000, async (pid) => { leader = pid; recorded = true })
      expect(await ran).toBe('failed')
    } finally { process.env.PATH = saved }
    expect(recorded).toBe(false)
    expect(leader).toBe(0)
  })

  it('ends a group by its leader\'s pid, as a restart that finds one past its time does', async () => {
    const child = join(root, 'child.pid')
    script(join(prefix, 'bin', 'npm'), `sleep 30 & echo $! > '${child}.part' && mv '${child}.part' '${child}'; wait`)
    const deps = host()
    let pid = 0
    const ran = deps.run(join(prefix, 'bin', 'npm'), [], {}, 60_000, async (started) => { pid = started })
    await vi.waitFor(() => { expect(existsSync(child)).toBe(true) }, { timeout: 3_000 })
    await deps.end(pid)
    expect(await ran).toBe('failed')
    await vi.waitFor(() => { expect(() => process.kill(Number(readFileSync(child, 'utf8')), 0)).toThrow() }, { timeout: 1_000 })
    await deps.end(pid)
  })

  it('holds Codex launches as a download does while it holds, and never over a hold that stands', async () => {
    const deps = host(), home = join(root, 'home')
    const release = (await deps.hold())!
    expect(await engineDownloading('codex', home)).toBe(true)
    expect(await deps.hold()).toBeNull()
    await release()
    expect(await engineDownloading('codex', home)).toBe(false)
  })

  it('removes only its own two folders and the package npm staged there, never the person\'s own Codex', async () => {
    const deps = host(), modules = join(prefix, 'lib', 'node_modules')
    const staged = join(modules, '.harness-codex-update', 'lib', 'node_modules', '@openai', 'codex')
    for (const mine of [staged, join(modules, '.harness-codex-update'), join(modules, '@openai', '.harness-codex-before-update')]) {
      mkdirSync(mine, { recursive: true })
      await deps.remove(mine)
      expect(existsSync(mine)).toBe(false)
    }
    for (const other of [join(modules, '@openai', 'codex'), join(modules, 'npm'), join(modules, '@openai'), root, join(modules, '.codex-AbCd1234')]) {
      await expect(deps.remove(other)).rejects.toMatchObject({ code: 'NOT_OURS' })
    }
    expect(existsSync(join(modules, '@openai', 'codex', 'bin', 'codex.js'))).toBe(true)
  })

  it('reads a process\'s start time the same in any language or time zone it is started from', async () => {
    const saved = { LC_ALL: process.env.LC_ALL, LC_TIME: process.env.LC_TIME, TZ: process.env.TZ }
    try {
      Object.assign(process.env, { LC_ALL: 'C', LC_TIME: 'C', TZ: 'UTC' })
      const plain = await host().started(process.pid)
      Object.assign(process.env, { LC_ALL: 'de_DE.UTF-8', LC_TIME: 'de_DE.UTF-8', TZ: 'Pacific/Auckland' })
      expect(await host().started(process.pid)).toBe(plain)
      expect(plain).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) /)
    } finally {
      for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value
    }
  })

  it('leaves no holder when the hold can\'t be written', async () => {
    mkdirSync(join(root, 'home'), { recursive: true })
    // Its run folder can't be made where .harness is a file.
    writeFileSync(join(root, 'home', '.harness'), '')
    await expect(host().hold()).rejects.toMatchObject({ code: 'ENOTDIR' })
    await vi.waitFor(() => { expect(holders()).toEqual([]) }, { timeout: 2_000 })
  })

  it('asks a Codex that is a Node script its version as agents launch it, with Harness\'s Node last on the PATH', async () => {
    const program = join(root, 'codex.js')
    writeFileSync(program, '#!/usr/bin/env node\nconsole.log("codex-cli 0.180.0")\n')
    chmodSync(program, 0o755)
    // Only folders with no node: as on a computer where Harness put the only Node.
    expect(await host().version(program)).toBe('codex-cli 0.180.0')
  })

  it('names Harness\'s own Node and the npm beside it, by its real path', async () => {
    const own = (await host().runtime())!
    expect(own.node).toBe(realpathSync(process.execPath))
    expect(own.cli).toBe(join(dirname(own.node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'))
    expect(existsSync(own.cli)).toBe(true)
  })

  it('reads a process\'s start time while it runs, and none once it is gone', async () => {
    const deps = host()
    expect(await deps.started(process.pid)).toMatch(/\d\d:\d\d:\d\d/)
    expect(await deps.started(2 ** 22 + 7)).toBeNull()
  })

  it('keeps its record whole, and reads a damaged one as none', async () => {
    const deps = host()
    const entry = { key: '1:2', version: '0.175.0', path: '/p', real: '/p', state: 'failed' as const, at: 5 }
    await deps.write([entry])
    expect(await deps.read()).toEqual([entry])
    writeFileSync(join(root, UPDATES_FILE), '{ not json')
    expect(await deps.read()).toEqual([])
    expect(existsSync(join(root, UPDATES_FILE))).toBe(false)
  })

  it('answers a program that gives no version as none', async () => {
    writeFileSync(join(root, 'version'), '')
    script(join(prefix, 'lib', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'), 'exit 3')
    expect(await host().version(join(prefix, 'bin', 'codex'))).toBeNull()
  })
})
