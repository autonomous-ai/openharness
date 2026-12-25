/** The door to Codex, on a stand-in a link named `codex` leads to: no real Codex runs here (codex.real.spec.ts has that). */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync,
  rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Exit } from './lib/agents.js'
import type { Place, Stub } from './lib/codex.js'

type Door = typeof import('./lib/codex.js')

const seen = vi.hoisted(() => ({
  account: null as string | null,
  paths: [] as string[],
  /** The files a held run's output goes to, as they are open, and whether the close of one is told to have failed. */
  outputs: new Set<number>(),
  closeFails: false,
}))

// The account is a stand-in folder in every test but the first, so a guard that fails reaches nothing of the person's.
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>()
  const userInfo = () => ({ ...os.userInfo(), ...(seen.account ? { homedir: seen.account } : {}) })
  return { ...os, userInfo, default: { ...os, userInfo } }
})

// Every path given to a filesystem call is kept, and where it leads, unless the call reads the link itself. One in the
// account's real .codex* or .harness never reaches the disk.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const { homedir } = (await vi.importActual<typeof import('node:os')>('node:os')).userInfo()
  const { basename, dirname, join } = await vi.importActual<typeof import('node:path')>('node:path')
  const watched: Record<string, unknown> = { ...fs }
  for (const [name, call] of Object.entries(fs)) {
    // symlinkSync's first argument is the link's text.
    if (typeof call !== 'function' || !/^[a-z]/.test(name) || name === 'symlinkSync') continue
    watched[name] = Object.assign((...args: unknown[]) => {
      const path = String(args[0])
      seen.paths.push(path)
      if (/^\.(codex|harness)/i.test(path.startsWith(`${homedir}/`) ? path.slice(homedir.length + 1) : '')) throw new Error('a real folder')
      if (seen.account) {
        try {
          seen.paths.push(name === 'lstatSync' || name === 'readlinkSync'
            ? join(fs.realpathSync.native(dirname(path)), basename(path))
            : fs.realpathSync.native(path))
        } catch {
          // It leads nowhere.
        }
      }
      const made = (call as (...all: unknown[]) => unknown)(...args)
      if (name === 'openSync' && args[1] === 'wx') seen.outputs.add(made as number)
      if (name === 'closeSync' && seen.outputs.delete(args[0] as number) && seen.closeFails) throw new Error('EIO: close')
      return made
    }, call)
  }
  return { ...watched, default: watched }
})

const STUB: Stub = { base: 'http://127.0.0.1:9', oauth: false }
const ALLOW = '(version 1)(allow default)'
// macOS checks a new executable on its first start, which can take seconds on a busy Mac.
const BOUND_MS = 20_000
/** What the link on PATH leads to has no name of Codex's: the Harness daemon takes a process of that name for one. */
const PINNED = 'stand-in'
const FILES = ['codex-code-mode-host', PINNED]
/** What 0.180.0's package keeps beside bin/, by its path there: the file that names the parts, rg, which Codex runs from
 *  codex-path, and a helper under codex-resources (install-context/src/lib.rs:151 and :273 at rust-v0.180.0). */
const PARTS = ['codex-package.json', 'codex-path/rg', 'codex-resources/voice/bin/codex-voice-host']
/** Every pinned file, by its path in the package. */
const ALL = [...FILES.map((file) => `bin/${file}`), ...PARTS]
/** What codexShas names. */
const NAMED = ['codex-code-mode-host', 'codex-path/rg', PINNED]
/** What sh sets by itself. */
const SHELL_OWN = ['PWD', 'OLDPWD', 'SHLVL', '_']

let dir: string
/** The stand-in account's home. */
let account: string
/** The folder the fake codex lies in. PATH holds a link to it. */
let cask: string
let outs: number
/** A program as Codex is one, in a folder that outlives the tests: macOS checks a new one at its first start. It becomes the
 *  shell script of its name in the folder `said` beside its own. */
let program: string

const PROGRAM = String.raw`
#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  char path[2048];
  char *args[64] = { "sh", path };
  char *name = strrchr(argv[0], '/');
  snprintf(path, sizeof path, "%.*s/../said%s", (int)(name - argv[0]), argv[0], name);
  for (int i = 1; i < argc && i < 62; i++) args[i + 1] = argv[i];
  execv("/bin/sh", args);
  return 127;
}
`

beforeAll(() => {
  const at = realpathSync(mkdtempSync(join(tmpdir(), 'codex-program-')))
  program = join(at, PINNED)
  execFileSync('/usr/bin/cc', ['-x', 'c', '-o', program, '-'], { input: PROGRAM, env: { PATH: '/usr/bin:/bin', TMPDIR: at } })
})

afterAll(() => rmSync(dirname(program), { recursive: true }))

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-door-')))
  account = join(dir, 'account')
  cask = join(dir, 'cask', '1.0', 'bin')
  outs = 0
  for (const name of ['.codex', '.codex-hq', '.harness', 'sub']) mkdirSync(join(account, name, 'x'), { recursive: true })
  for (const path of [cask, join(dir, 'path')]) mkdirSync(path, { recursive: true })
  binary(cask, `echo "$*" >> '${dir}/starts'\n. '${dir}/body'`)
  script(join(cask, 'codex-code-mode-host'), `/usr/bin/env > '${dir}/host.env'`)
  for (const part of PARTS) {
    mkdirSync(dirname(join(cask, '..', part)), { recursive: true })
    script(join(cask, '..', part), 'exit 0')
  }
  script(join(dir, 'product'), `echo product >> '${dir}/starts'\n. '${dir}/body'`)
  symlinkSync(join(cask, PINNED), join(dir, 'path', 'codex'))
  body('exit 0')
  vi.resetModules()
  vi.stubEnv('PATH', `${join(dir, 'path')}:/usr/bin:/bin`)
  seen.account = account
  seen.paths.length = 0
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  seen.account = null
  rmSync(dir, { recursive: true, force: true })
})

function script(file: string, text: string): void {
  writeFileSync(file, `#!/bin/sh\n${text}\n`)
  chmodSync(file, 0o755)
}

/** Puts a codex in a folder, and what it does. */
function binary(folder: string, text: string): void {
  const said = join(folder, '..', 'said')
  mkdirSync(said, { recursive: true })
  script(join(said, PINNED), text)
  linkSync(program, join(folder, PINNED))
}

/** What the fake codex and the fake product do once they have logged their start. */
function body(text: string): void {
  writeFileSync(join(dir, 'body'), `${text}\n`)
}

/** The argument line of each start. */
function starts(): string[] {
  return existsSync(join(dir, 'starts')) ? readFileSync(join(dir, 'starts'), 'utf8').trim().split('\n') : []
}

function place(name = 'run'): Place {
  const at = (path: string): string => {
    mkdirSync(join(dir, name, path), { recursive: true })
    return join(dir, name, path)
  }
  return {
    home: at('home'), codexHome: at('codex-home'), tmp: at('tmp'), zdotdir: at('zdotdir'), bin: at('bin'), cwd: at('repo'),
    gitconfig: join(dir, name, 'gitconfig'), npmrc: join(dir, name, 'npmrc'), npmCache: join(dir, name, 'tmp', 'npm-cache'),
    gitDir: join(dir, name, 'git'),
  }
}

/** Every name in a folder, and a file's text. */
function tree(folder: string, at = ''): string[] {
  return readdirSync(join(folder, at)).sort().flatMap((name) => {
    const path = join(at, name)
    const stat = lstatSync(join(folder, path))
    if (stat.isDirectory()) return [path, ...tree(folder, path)]
    return [stat.isFile() ? `${path} ${readFileSync(join(folder, path), 'utf8')}` : path]
  })
}

/** A place whose home is as a runner staged it. */
async function stagedPlace(name = 'run'): Promise<Place> {
  const { homeFiles } = await import('./lib/codexForeign.js')
  const p = place(name)
  for (const folder of ['threads', 'skills/dial']) mkdirSync(join(p.codexHome, folder), { recursive: true })
  symlinkSync('threads', join(p.codexHome, 'sessions'))
  for (const file of ['config.toml', 'hooks.json', 'skills/dial/SKILL.md']) writeFileSync(join(p.codexHome, file), `# ${file}\n`)
  return { ...p, staged: homeFiles(p.codexHome) }
}

/** Two new files a held run's output goes to. */
function files(): { out: string; err: string } {
  outs++
  return { out: join(dir, `out-${outs}`), err: join(dir, `err-${outs}`) }
}

/** A temp folder of the test's own. */
function temp(): string {
  mkdirSync(join(dir, 'temp'))
  vi.stubEnv('TMPDIR', join(dir, 'temp'))
  return join(dir, 'temp')
}

/** The one folder `codex --version` left there. */
function leftOf(at: string): () => string {
  return () => {
    expect(readdirSync(at)).toEqual([expect.stringMatching(/^codex-version-\w{6}$/)])
    return join(at, readdirSync(at)[0]!)
  }
}

/** A door of this test's own: the pin is a module's. */
function open(): Promise<Door> {
  return import('./lib/codex.js')
}

async function pinned(): Promise<Door> {
  const door = await open()
  door.pinCodex()
  return door
}

/** The refusal a call ends in, thrown or rejected; a call that is not refused fails the test. */
async function refusal(call: () => unknown): Promise<{ exit: number; message: string }> {
  try {
    await call()
  } catch (error) {
    expect((error as Error).name, String(error)).toBe('Refused')
    const { exit, message } = error as Error & { exit: number }
    return { exit, message }
  }
  throw new Error('it was not refused')
}

/** Every way the door starts something in a place, each waited for to end. */
const STARTS: [string, (door: Door, p: Place, stub: Stub) => Promise<unknown>][] = [
  ['startHeld', async (door, p, stub) => door.startHeld(['exec'], p, stub, files()).ended],
  ['runCut', async (door, p, stub) => door.runCut(['exec'], p, stub, dirname(p.cwd), BOUND_MS)],
  ['runSealed', async (door, p, stub) => door.runSealed(['exec'], p, stub, ALLOW, BOUND_MS)],
  ['startProduct', async (door, p, stub) => door.startProduct(join(dir, 'product'), [], p, stub, ALLOW)],
  ['startServer', async (door, p, stub) => door.startServer(p, stub, ALLOW).end()],
]

/** The paths of `seen` inside the stand-in account's .codex* or .harness. */
function lookedInside(): string[] {
  return seen.paths.filter((path) => /\/account\/\.(codex|harness)/i.test(path))
}

describe('placeFault', () => {
  it("refuses the account's home as HOME, and any CODEX_HOME in its .codex* or .harness, with no filesystem call on it", async () => {
    seen.account = null
    const { placeFault } = await open()
    const real = userInfo().homedir
    const p = place()
    seen.paths.length = 0
    for (const bad of [
      { home: real, codexHome: p.codexHome },
      { home: `${real}/`, codexHome: p.codexHome },
      { home: real.toUpperCase(), codexHome: p.codexHome },
      { home: `${real}/.codex`, codexHome: p.codexHome },
      { home: p.home, codexHome: join(real, '.codex', 'x') },
      { home: p.home, codexHome: join(real, '.codex') },
      { home: p.home, codexHome: join(real, '.codex-hq') },
      { home: p.home, codexHome: join(real, '.CODEX', 'x') },
      { home: p.home, codexHome: join(real, '.harness', 'x') },
      { home: p.home, codexHome: `${real}/x/../.codex/y` },
      { home: p.home, codexHome: real },
    ]) expect(placeFault(bad), JSON.stringify(bad)).not.toBeNull()
    expect(seen.paths.filter((path) => path.toUpperCase().startsWith(real.toUpperCase()))).toEqual([])
    expect(placeFault(p)).toBeNull()
  })

  it("refuses a HOME or CODEX_HOME that reaches the account's home, its .codex* or .harness through a link", async () => {
    const { placeFault } = await open()
    const p = place()
    const link = (name: string, target: string): string => {
      symlinkSync(target, join(dir, name))
      return join(dir, name)
    }
    const account2 = link('to-account', account)
    const reaching = [
      account2,
      `${account2}/.codex`,
      `${account2}/.harness/x`,
      link('to-codex', join(account, '.codex')),
      link('to-hq', join(account, '.codex-hq', 'x')),
      link('to-harness', join(account, '.harness')),
      link('to-a-link', join(dir, 'to-codex')),
      link('relative', 'account/.codex/x'),
      link('gone', join(account, '.codex', 'not-there')),
      // The folder a link leads to has its own parent.
      `${link('to-sub', join(account, 'sub', 'x'))}/../../.codex`,
    ]
    seen.paths.length = 0
    for (const path of reaching) {
      expect(placeFault({ home: path, codexHome: p.codexHome }), path).not.toBeNull()
      expect(placeFault({ home: p.home, codexHome: path }), path).not.toBeNull()
      expect(placeFault({ home: p.home, codexHome: path }, account), path).not.toBeNull()
    }
    expect(lookedInside()).toEqual([])
    statSync(join(dir, 'to-codex'))
    expect(lookedInside(), 'the control: a look through a link is seen').not.toEqual([])
    // Only where a link leads counts.
    expect(placeFault({ home: link('to-home', p.home), codexHome: link('to-codex-home', p.codexHome) })).toBeNull()
  })

  it("refuses the account's folders under any other name the disk gives them", async () => {
    const { placeFault } = await open()
    const p = place()
    // macOS names one folder twice (a firmlink), and its disk ignores case: no link to follow in either.
    const twin = `/System/Volumes/Data${account}`
    const shouted = join(dir, 'ACCOUNT')
    for (const other of [twin, shouted]) {
      expect(statSync(other).ino, other).toBe(statSync(account).ino)
      seen.paths.length = 0
      for (const path of [other, join(other, '.codex', 'x'), join(other, '.Codex-HQ'), join(other, '.harness')]) {
        expect(placeFault({ home: path, codexHome: p.codexHome }, account), path).not.toBeNull()
        expect(placeFault({ home: p.home, codexHome: path }, account), path).not.toBeNull()
      }
      expect(lookedInside()).toEqual([])
    }
    expect(placeFault(p, account)).toBeNull()
  })

  it.each(['.harneſs', '.harnesſ', '.harneß', '.harneẞ', '.HARNEß'])(
    "refuses the account's .harness by %s, which this disk takes for it, with no filesystem call on it", async (name) => {
      const { placeFault } = await open()
      const p = place()
      const there = join(account, '.harness')
      expect(statSync(join(account, name)).ino, 'the disk takes it').toBe(statSync(there).ino)
      symlinkSync(account, join(dir, 'to-account'))
      for (const path of [join(account, name), join(account, name, 'x'), join(dir, 'to-account', name), join(dir, 'ACCOUNT', name, 'x')]) {
        seen.paths.length = 0
        expect(placeFault({ home: path, codexHome: p.codexHome }, account), path).not.toBeNull()
        expect(placeFault({ home: p.home, codexHome: path }, account), path).not.toBeNull()
        if (path.startsWith(account)) expect(seen.paths, path).toEqual([])
        expect(lookedInside(), path).toEqual([])
      }
      // The name alone says nothing: whose folder it is in does.
      mkdirSync(join(dir, name))
      expect(placeFault({ ...p, home: join(dir, name) }, account)).toBeNull()
    })

  it('refuses a HOME or CODEX_HOME inside a git work tree', async () => {
    const { placeFault } = await open()
    const p = place()
    const main = join(dir, 'main')
    mkdirSync(join(main, 'deep', 'x'), { recursive: true })
    execFileSync('/usr/bin/git', ['init', '-q', main], { env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null' } })
    // A linked work tree has a .git file.
    const linked = join(dir, 'linked')
    mkdirSync(join(linked, 'x'), { recursive: true })
    writeFileSync(join(linked, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'linked')}\n`)
    symlinkSync(join(main, 'deep'), join(dir, 'to-deep'))
    for (const path of [main, join(main, 'deep', 'x'), linked, join(linked, 'x'), join(dir, 'to-deep', 'x')]) {
      expect(placeFault({ home: path, codexHome: p.codexHome }), path).toMatch(/^HOME .*git/)
      expect(placeFault({ home: p.home, codexHome: path }), path).toMatch(/^CODEX_HOME .*git/)
    }
  })

  it('refuses a CODEX_HOME with a folder named sessions in its path, by which the Harness daemon knows the one above it', async () => {
    const { placeFault } = await open()
    const p = place()
    const link = (name: string, target: string): string => {
      symlinkSync(target, join(dir, name))
      return join(dir, name)
    }
    const named = (path: string): string => {
      mkdirSync(join(dir, path), { recursive: true })
      return join(dir, path)
    }
    // The disk ignores case, and takes a long s for an s.
    for (const path of [
      named('a/sessions'), named('b/sessions/home'), named('c/sessions/deep/home'), named('d/SESSIONS/home'), named('e/se\u017fsions/home'),
      named('i/se\u00dfions/home'), named('j/se\u1e9eions'),
      link('to-one', join(dir, 'b', 'sessions', 'home')), link('to-above', join(dir, 'b', 'sessions')),
      `${link('way', join(dir, 'c', 'sessions'))}/deep/home`,
    ]) expect(placeFault({ home: p.home, codexHome: path }), path).toBe('CODEX_HOME has a folder named sessions in its path')
    // A HOME is none a rollout is in, and a longer name is another.
    expect(placeFault({ home: named('b/sessions/home'), codexHome: p.codexHome })).toBeNull()
    for (const path of [named('f/sessions.old/home'), named('g/my-sessions/home'), named('h/session')]) {
      expect(placeFault({ home: p.home, codexHome: path }), path).toBeNull()
    }
    // What a link is named says nothing: only where it leads counts.
    expect(placeFault({ home: p.home, codexHome: link('sessions', p.codexHome) })).toBeNull()
  })

  it("refuses a CODEX_HOME whose sessions is a link to a folder named so, or to the account's", async () => {
    const { placeFault } = await open()
    const p = place()
    const at = join(p.codexHome, 'sessions')
    for (const folder of ['archive/sessions/deep', 'threads']) mkdirSync(join(p.codexHome, folder), { recursive: true })
    mkdirSync(join(dir, 'SESSIONS'))
    symlinkSync('archive/sessions', join(p.codexHome, 'by-link'))
    mkdirSync(join(account, '.codex', 'threads'))
    const fault = (target: string): string | null => {
      if (lstatSync(at, { throwIfNoEntry: false })) unlinkSync(at)
      symlinkSync(target, at)
      seen.paths.length = 0
      const answer = placeFault(p)
      expect(lookedInside()).toEqual([])
      return answer
    }
    const NAMED = 'sessions in CODEX_HOME leads to a folder named sessions'
    for (const target of ['archive/sessions', 'archive/sessions/deep', 'by-link', '../../SESSIONS', join(dir, 'SESSIONS')]) {
      expect(fault(target), target).toBe(NAMED)
    }
    for (const target of [join(account, '.codex', 'threads'), '../../account/.codex/threads', account]) {
      expect(fault(target), target).toBe("sessions in CODEX_HOME leads to the account's home, its .codex* or its .harness")
    }
    // The link of the eval's homes, one a clear left, and a folder of a check's own.
    expect(fault('threads')).toBeNull()
    expect(fault('gone')).toBeNull()
    unlinkSync(at)
    mkdirSync(at)
    expect(placeFault(p)).toBeNull()
  })

  it('refuses one that is missing, or not absolute', async () => {
    const { placeFault } = await open()
    const p = place()
    symlinkSync(join(dir, 'nowhere'), join(dir, 'dangling'))
    for (const path of ['', '.', 'run/home', '~/x', join(dir, 'nowhere'), join(dir, 'dangling')]) {
      expect(placeFault({ home: path, codexHome: p.codexHome }), path).toMatch(/^HOME /)
      expect(placeFault({ home: p.home, codexHome: path }), path).toMatch(/^CODEX_HOME /)
    }
  })

  it('refuses one whose links lead nowhere, however many there are', async () => {
    const { placeFault } = await open()
    const p = place()
    for (const [name, target] of [['a', 'b'], ['b', 'a'], ['self', 'self'], ['deeper', 'deeper/x']]) symlinkSync(target!, join(dir, name!))
    for (let i = 0; i < 33; i++) symlinkSync(i === 32 ? p.home : `chain-${i + 1}`, join(dir, `chain-${i}`))
    for (const name of ['a', 'b', 'self', 'deeper', 'chain-0']) {
      expect(placeFault({ home: join(dir, name), codexHome: p.codexHome }), name).toBe('HOME cannot be resolved')
      expect(placeFault({ home: p.home, codexHome: join(dir, name) }), name).toBe('CODEX_HOME cannot be resolved')
    }
    expect(placeFault({ home: join(dir, 'chain-1'), codexHome: p.codexHome }), 'as many as the disk follows').toBeNull()
    expect(() => statSync(join(dir, 'chain-0'))).toThrow(/ELOOP/)
    expect(statSync(join(dir, 'chain-1')).isDirectory()).toBe(true)
  })

  it('refuses when $HOME lies', async () => {
    const { placeFault } = await open()
    const p = place()
    vi.stubEnv('HOME', p.home)
    expect(placeFault({ home: account, codexHome: p.codexHome })).not.toBeNull()
    expect(placeFault({ home: p.home, codexHome: join(account, '.codex', 'x') })).not.toBeNull()
    expect(placeFault(p)).toBeNull()
  })

  it.each(STARTS)('%s starts nothing in such a place', async (_, start) => {
    const door = await pinned()
    const p = place()
    symlinkSync(join(account, '.codex'), join(dir, 'to-codex'))
    mkdirSync(join(dir, 'sessions', 'home'), { recursive: true })
    for (const bad of [
      { codexHome: join(dir, 'sessions', 'home') },
      { home: account }, { home: join(dir, 'run') + '/../account' }, { codexHome: join(account, '.codex', 'x') },
      { codexHome: join(dir, 'to-codex') }, { codexHome: join(account, '.harness') }, { home: 'home' },
    ]) expect(await refusal(() => start(door, { ...p, ...bad }, STUB)), JSON.stringify(bad)).toMatchObject({ exit: 2 })
    expect(starts()).toEqual([])
    expect(lookedInside()).toEqual([])
    await start(door, p, STUB)
    expect(starts(), 'the control').toHaveLength(1)
  })

  it('codexVersion makes and starts nothing in such a place', async () => {
    const door = await pinned()
    symlinkSync(join(account, '.codex', 'x'), join(dir, 'to-codex'))
    for (const bad of [join(account, '.codex', 'x'), join(dir, 'to-codex'), account]) {
      const before = readdirSync(join(account, '.codex', 'x')).length + readdirSync(account).length
      vi.stubEnv('TMPDIR', bad)
      expect(await refusal(() => door.codexVersion()), bad).toMatchObject({ exit: 2 })
      expect(readdirSync(join(account, '.codex', 'x')).length + readdirSync(account).length).toBe(before)
    }
    expect(starts()).toEqual([])
  })

  it("starts nothing to be cut whose root holds the account's home: what works there would be ended with it", async () => {
    const door = await pinned()
    // Stand-ins alone: were the guard gone, a real root would lose the person's own processes.
    for (const root of [dir, account, `${dir}/run/..`, join(dir, 'ACCOUNT')]) {
      expect(await refusal(() => door.runCut(['exec'], place(), STUB, root, BOUND_MS)), root).toMatchObject({ exit: 2 })
    }
    const p = place()
    seen.account = join(p.cwd, 'account')
    mkdirSync(seen.account)
    expect(await refusal(() => door.runSealed(['exec'], p, STUB, ALLOW, BOUND_MS)))
      .toEqual({ exit: 2, message: "the run's root holds the account's home" })
    expect(starts()).toEqual([])
  })

  const OTHERS = ['cwd', 'tmp', 'zdotdir', 'bin', 'gitconfig', 'npmrc', 'npmCache'] as const
  const LEADS = "leads to the account's home, its .codex* or its .harness"
  const IS = LEADS.replace('leads to', 'is')

  it.each(OTHERS)("starts nothing in a place whose %s is, or leads to, the account's home, .codex* or .harness", async (name) => {
    const door = await pinned()
    const link = (to: string): string => {
      symlinkSync(to, join(dir, `link-${outs}`))
      return join(dir, `link-${outs++}`)
    }
    const start = (given: Partial<Place>): Promise<unknown> => STARTS[0]![1](door, { ...place(), ...given }, STUB)
    for (const [path, word] of [
      [account, IS], [join(account, '.codex', 'x'), IS], [join(account, '.harneß'), IS], [`${account}/sub/../.codex-hq`, IS], [account.toUpperCase(), IS],
      [link(account), LEADS], [link(join(account, '.codex')), LEADS], [link(join(account, '.harness', 'new')), LEADS], [`/System/Volumes/Data${account}`, LEADS],
    ] as const) {
      seen.paths.length = 0
      // The git folder is beside the repo.
      const bad = { [name]: path, ...name === 'cwd' ? { gitDir: join(dirname(path), 'git') } : {} }
      expect(await refusal(() => start(bad)), path).toEqual({ exit: 2, message: `${name} ${word}` })
      expect(lookedInside(), path).toEqual([])
    }
    for (const path of ['run/x', '', undefined]) {
      expect(await refusal(() => start({ [name]: path })), String(path)).toEqual({ exit: 2, message: `${name} is not an absolute path` })
    }
    symlinkSync('loop', join(dir, 'loop'))
    expect(await refusal(() => start({ [name]: join(dir, 'loop'), gitDir: join(dir, name === 'cwd' ? '' : 'run', 'git') })))
      .toEqual({ exit: 2, message: `${name} cannot be resolved` })
    expect(starts()).toEqual([])
    expect(tree(account).filter((line) => line.includes('git'))).toEqual([])
    // What is not there yet leads nowhere, and a link elsewhere is no fault.
    const p = place()
    await start(name === 'cwd' ? {} : { [name]: name === 'npmrc' ? join(dir, 'run', 'none') : link(p[name]) })
    expect(starts(), 'the control').toHaveLength(1)
  })

  it.each(STARTS)("%s starts nothing in a place whose cwd leads to the account's home", async (_, start) => {
    const door = await pinned()
    symlinkSync(account, join(dir, 'to-account'))
    expect(await refusal(() => start(door, { ...place(), cwd: join(dir, 'to-account'), gitDir: join(dir, 'git') }, STUB))).toEqual({ exit: 2, message: `cwd ${LEADS}` })
    expect(starts()).toEqual([])
    expect(existsSync(join(dir, 'git'))).toBe(false)
  })
})

describe('the environment', () => {
  const NAMES = ['CODEX_HOME', 'DEVELOPER_DIR', 'GIT_CONFIG_GLOBAL', 'GIT_DIR', 'GIT_WORK_TREE', 'HOME', 'LANG', 'LOGNAME', 'PATH', 'SHELL',
    'TERM', 'TMPDIR', 'ZDOTDIR', 'npm_config_cache', 'npm_config_userconfig']
  const PROXIES = ['ALL_PROXY', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']
  const RUNNERS = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_SANDBOX', 'CODEX_HOME', 'HARNESS_PORT', 'ORCA_PANE', 'TMUX', 'HOME', 'LANG',
    'ALL_PROXY', 'DYLD_LIBRARY_PATH', 'NODE_OPTIONS']

  function fillRunners(): void {
    for (const name of RUNNERS) vi.stubEnv(name, `the-runners-${name}`)
  }

  it('is built from nothing', async () => {
    fillRunners()
    const { doorEnv } = await open()
    const p = place()
    expect(Object.keys(doorEnv(p, null)).sort()).toEqual(NAMES)
    expect(doorEnv(p, null)).toEqual({
      HOME: p.home, CODEX_HOME: p.codexHome, TMPDIR: p.tmp, ZDOTDIR: p.zdotdir, SHELL: '/bin/zsh',
      PATH: `${p.bin}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: 'en_US.UTF-8', TERM: 'dumb', LOGNAME: userInfo().username,
      GIT_CONFIG_GLOBAL: p.gitconfig, npm_config_userconfig: p.npmrc, npm_config_cache: p.npmCache,
      DEVELOPER_DIR: '/Library/Developer/CommandLineTools', GIT_DIR: join(p.gitDir, '.git'), GIT_WORK_TREE: p.gitDir,
    })
  })

  it('gains the proxy names alone with a stub, and the refresh override alone with its login', async () => {
    fillRunners()
    const { doorEnv } = await open()
    const p = place()
    const stub = doorEnv(p, { base: 'http://127.0.0.1:4100', oauth: false })
    expect(stub).toEqual({
      ...doorEnv(p, null), HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9',
      NO_PROXY: '127.0.0.1,localhost',
    })
    expect(Object.keys(stub).sort()).toEqual([...NAMES, ...PROXIES].sort())
    expect(doorEnv(p, { base: 'http://127.0.0.1:4100', oauth: true }))
      .toEqual({ ...stub, CODEX_REFRESH_TOKEN_URL_OVERRIDE: 'http://127.0.0.1:4100/oauth/token' })
  })

  it.each([
    '', 'http://127.0.0.1', 'http://127.0.0.1:', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:4100/', 'http://127.0.0.1:4100/v1',
    'http://localhost:4100', 'https://127.0.0.1:4100', 'http://127.0.0.2:4100', 'http://[::1]:4100', 'http://a@127.0.0.1:4100',
    'http://127.0.0.1:4100@evil.invalid', 'http://127.0.0.1:4100\n', 'http://127.0.0.1.evil.invalid:4100',
  ])('takes no stub at %j', async (base) => {
    const door = await pinned()
    for (const oauth of [false, true]) {
      expect(await refusal(() => door.doorEnv(place(), { base, oauth }))).toMatchObject({ exit: 2 })
      expect(await refusal(() => door.startHeld(['exec'], place(), { base, oauth }, files()))).toMatchObject({ exit: 2 })
    }
    expect(starts()).toEqual([])
  })

  const ALL: typeof STARTS = [...STARTS, ['--version', (door) => door.codexVersion()]]

  it.each(ALL)("%s: Codex, and the code-mode host it starts beside itself, inherit nothing of the runner's", async (name, start) => {
    fillRunners()
    const door = await pinned()
    const p = place()
    body(`/usr/bin/env > '${dir}/codex.env'\n'${cask}/codex-code-mode-host'`)
    await start(door, p, STUB)
    for (const file of ['codex.env', 'host.env']) {
      const lines = readFileSync(join(dir, file), 'utf8').trim().split('\n')
      const names = lines.map((line) => line.split('=')[0]!).filter((key) => !SHELL_OWN.includes(key))
      expect(names.sort(), file).toEqual([...NAMES, ...PROXIES].sort())
      expect(lines.filter((line) => line.includes('the-runners-')), file).toEqual([])
      // --version has a home of its own making.
      if (name !== '--version') expect(lines, file).toEqual(expect.arrayContaining([`HOME=${p.home}`, `CODEX_HOME=${p.codexHome}`]))
    }
  })
})

describe("Codex's own git calls are confined", () => {
  const REACHED = { exit: 2, message: "the run's git folder is not out of the agent's reach" }
  const CHANGED = { exit: 2, message: "the run's git folder is not as the door makes it" }

  it.each(STARTS)("%s, and in the run's next turn", async (_, start) => {
    const door = await pinned()
    const p = place()
    body(`echo "$GIT_DIR $GIT_WORK_TREE" >> '${dir}/named'`)
    await start(door, p, STUB)
    expect(readFileSync(join(dir, 'named'), 'utf8')).toBe(`${p.gitDir}/.git ${p.gitDir}\n`)
    expect(tree(p.gitDir).map((line) => line.split(' ')[0])).toEqual(['.git', '.git/HEAD', '.git/config', '.git/objects', '.git/refs'])
    expect(statSync(p.gitDir).mode & 0o777).toBe(0o700)
    // The run's next turn.
    await start(door, p, STUB)
    expect(starts()).toHaveLength(2)
  })

  it('--version', async () => {
    const door = await pinned()
    mkdirSync(join(dir, 'temp'))
    vi.stubEnv('TMPDIR', join(dir, 'temp'))
    body(`[ -d "$GIT_DIR" ] && case "$GIT_WORK_TREE" in '${dir}/temp/'*) echo codex-cli 9.8.7;; esac`)
    expect(await door.codexVersion()).toBe('9.8.7')
  })

  it('asked of git itself, beside its control', async () => {
    const door = await pinned()
    const p = place()
    await door.startHeld(['exec'], p, STUB, files()).ended
    const before = tree(p.gitDir)
    const own = door.doorEnv(p, STUB)
    const plain = { PATH: '/usr/bin:/bin', HOME: p.home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
    const git = (env: NodeJS.ProcessEnv, ...args: string[]): string => execFileSync('/usr/bin/git', args, { cwd: p.cwd, env, encoding: 'utf8' })
    git(plain, 'init', '-q')
    git(plain, '-c', 'user.name=a', '-c', 'user.email=a@example.invalid', 'commit', '-qm', 'i', '--allow-empty')
    expect(git(own, 'rev-parse', '--absolute-git-dir')).toBe(`${p.gitDir}/.git\n`)
    expect(git(own, 'status', '--porcelain=v2', '--branch')).toBe('# branch.oid (initial)\n# branch.head main\n')
    expect(git(plain, 'rev-parse', '--absolute-git-dir'), 'the control').toBe(`${p.cwd}/.git\n`)
    expect(git(plain, 'status', '--porcelain=v2', '--branch'), 'the control').toMatch(/^# branch\.oid [0-9a-f]{40}$/m)
    expect(tree(p.gitDir)).toEqual(before)
    await door.startHeld(['exec'], p, STUB, files()).ended
    expect(starts()).toHaveLength(2)
  })

  const put = (name: string, text: string) => (gitDir: string): void => writeFileSync(join(gitDir, name), text)
  /** Moved beside the run, with a link in its place. */
  const moved = (name: string) => (gitDir: string): void => {
    renameSync(join(gitDir, name), join(dir, 'elsewhere'))
    symlinkSync(join(dir, 'elsewhere'), join(gitDir, name))
  }
  const gone = (name: string, then: (path: string) => void = () => {}) => (gitDir: string): void => {
    rmSync(join(gitDir, name), { recursive: true })
    then(join(gitDir, name))
  }
  const CHANGES: [string, (gitDir: string) => void][] = [
    ['holds one file more', put('.git/index', '')],
    ['holds one file more beside its .git', put('x', '')],
    ['holds one hidden file more', put('.x', '')],
    ['holds one folder more', (gitDir) => mkdirSync(join(gitDir, '.git', 'hooks'))],
    ['holds an object', put('.git/objects/x', '')],
    ['holds a ref', put('.git/refs/x', '')],
    ['has a longer config', put('.git/config', '[core]\n\trepositoryformatversion = 0\n\tbare = false\n\teditor = a\n')],
    ['has an empty config', put('.git/config', '')],
    ['has another HEAD', put('.git/HEAD', 'ref: refs/heads/other\n')],
    ['has no HEAD', gone('.git/HEAD')],
    ['has no refs', gone('.git/refs')],
    ['has a folder for a HEAD', gone('.git/HEAD', (path) => mkdirSync(path))],
    ['has a file for its objects', gone('.git/objects', (path) => writeFileSync(path, ''))],
    ['has a config of a second name', (gitDir) => linkSync(join(gitDir, '.git', 'config'), join(dir, 'second'))],
    ['has a config that is a link to the same text', moved('.git/config')],
    // Opened, a pipe nobody writes to would hold the runner for good.
    ['has a config that is a pipe', gone('.git/config', (path) => execFileSync('/usr/bin/mkfifo', [path]))],
    // Followed, it would be read for good.
    ['has refs that are a link to what holds them', gone('.git/refs', (path) => symlinkSync(dirname(path), path))],
    ['has a .git that is a link', moved('.git')],
    ['is a link to one the door made', moved('')],
    ['is a link to nothing', gone('', (path) => symlinkSync(join(dir, 'nowhere'), path))],
    ['is a file', gone('', (path) => writeFileSync(path, ''))],
    ['is an empty folder', gone('', (path) => mkdirSync(path))],
    ['has a config closed to reading', (gitDir) => chmodSync(join(gitDir, '.git', 'config'), 0o000)],
  ]

  it.each(CHANGES)('refuses a git folder that %s', async (_, change) => {
    const door = await pinned()
    const p = place()
    await door.startHeld(['exec'], p, STUB, files()).ended
    change(p.gitDir)
    for (const [name, start] of STARTS) expect(await refusal(() => start(door, p, STUB)), name).toEqual(CHANGED)
    expect(starts(), 'the first alone').toHaveLength(1)
    expect(existsSync(join(dir, 'nowhere'))).toBe(false)
  })

  /** A link in the run's folder, to `target`. */
  const linked = (target: string): string => {
    symlinkSync(target, join(dir, 'run', 'linked'))
    return join(dir, 'run', 'linked')
  }
  const HELD: [string, (p: Place) => Partial<Place>][] = [
    ['in the repo', (p) => ({ gitDir: join(p.cwd, 'git') })],
    ['that is the repo', (p) => ({ gitDir: p.cwd })],
    ["in the repo's .git", (p) => ({ gitDir: join(p.cwd, '.git', 'git') })],
    ['in TMPDIR', (p) => ({ gitDir: join(p.tmp, 'git') })],
    ["in npm's cache", (p) => ({ gitDir: join(p.npmCache, 'git') })],
    ['in another folder of the run', () => ({ gitDir: join(dir, 'run', 'var', 'git') })],
    ['in no folder of the run', () => ({ gitDir: join(dir, 'git') })],
    ['in /private/tmp', () => ({ gitDir: '/private/tmp/codex-door-git' })],
    ['that holds the run', () => ({ gitDir: join(dir, 'run') })],
    ["that is the run's folder by another path", () => ({ gitDir: `${dir}/run/.` })],
    ['reached by way of the repo', (p) => ({ gitDir: `${p.cwd}/../git` })],
    ['that is not absolute', () => ({ gitDir: 'git' })],
    ['that is not given', () => ({ gitDir: undefined as never })],
    ['that is given as nothing', () => ({ gitDir: '' })],
    ['beside a repo that is a link to the folder of both', () => ({ cwd: linked(join(dir, 'run')) })],
    ['beside a TMPDIR that is a link to the folder of both', () => ({ tmp: linked(join(dir, 'run')) })],
    ['beside a TMPDIR that is a link to it', (p) => ({ tmp: linked(p.gitDir) })],
    ['in a folder reached through a link', () => {
      symlinkSync(join(dir, 'run'), join(dir, 'other'))
      return { cwd: join(dir, 'other', 'repo'), gitDir: join(dir, 'other', 'git') }
    }],
    ['in a folder that is not there', () => ({ cwd: join(dir, 'gone', 'repo'), gitDir: join(dir, 'gone', 'git') })],
  ]

  it.each(HELD)('refuses a git folder %s, and makes none', async (_, held) => {
    const door = await pinned()
    const p = place()
    mkdirSync(join(p.cwd, '.git'))
    mkdirSync(join(dir, 'run', 'var'))
    const bad = { ...p, ...held(p) }
    const before = tree(join(dir, 'run'))
    for (const [name, start] of STARTS) expect(await refusal(() => start(door, bad, STUB)), name).toEqual(REACHED)
    expect(starts()).toEqual([])
    expect(tree(join(dir, 'run'))).toEqual(before)
    for (const path of [join(dir, 'git'), join(dir, 'gone'), '/private/tmp/codex-door-git']) expect(existsSync(path), path).toBe(false)
  })

  it.each(['cwd', 'tmp'] as const)("refuses one of its own making that the place's %s leads to", async (name) => {
    const door = await pinned()
    const p = place()
    await door.startHeld(['exec'], p, STUB, files()).ended
    // Every byte of it is the door's: only whose folder it is tells.
    expect(await refusal(() => door.startHeld(['exec'], { ...p, [name]: linked(p.gitDir) }, STUB, files()))).toEqual(REACHED)
    expect(starts(), 'the first alone').toHaveLength(1)
  })

  it.each([['tmp', REACHED], ['TMP', REACHED], ['var', CHANGED]])("refuses the run's %s, there before the door was", async (name, no) => {
    const door = await pinned()
    const p = { ...place(), gitDir: join(dir, 'run', name) }
    mkdirSync(join(dir, 'run', 'var'))
    expect(await refusal(() => door.startHeld(['exec'], p, STUB, files()))).toEqual(no)
    expect(readdirSync(p.gitDir)).toEqual([])
    expect(starts()).toEqual([])
  })

  it("refuses a git folder in the account's home, .codex* or .harness, with no filesystem call in them", async () => {
    const door = await pinned()
    const p = place()
    for (const folder of ['', '.codex', '.codex/x', '.codex-hq', '.harness', '.harness/x']) {
      const root = join(account, folder)
      seen.paths.length = 0
      for (const [name, start] of STARTS) {
        const bad = { ...p, cwd: join(root, 'repo'), gitDir: join(root, 'git') }
        // The repo beside it is in there too, and is asked first; one in the account's home itself is not there yet.
        const no = folder === '' ? REACHED : { exit: 2, message: "cwd is the account's home, its .codex* or its .harness" }
        expect(await refusal(() => start(door, bad, STUB)), `${folder} ${name}`).toEqual(no)
      }
      expect(lookedInside()).toEqual([])
    }
    expect(starts()).toEqual([])
    expect(tree(account).filter((line) => line.includes('git'))).toEqual([])
  })
})

describe('the home', () => {
  /** Each start of Codex itself: what the product's setup changes is what it is run for. */
  const CODEX = STARTS.filter(([name]) => name !== 'startProduct')
  const MARKETPLACE = '[marketplaces.openharness]\nsource_type = "local"\n'

  /** What a run does in its home, and the word for it: where the place says what was staged, and where it does not. */
  const CHANGES: [string, string, string, string?][] = [
    ['a marketplace', `printf '${MARKETPLACE.replaceAll('\n', '\\n')}' >> "$CODEX_HOME/config.toml"`, 'config.toml has a marketplace', 'config.toml · changed'],
    ['a setting', 'echo "a = 1" >> "$CODEX_HOME/config.toml"', 'config.toml · changed'],
    ['no config', 'rm "$CODEX_HOME/config.toml"', 'config.toml · removed'],
    ["a config of another mode", 'chmod 600 "$CODEX_HOME/config.toml"', 'config.toml · mode'],
    ['a config that is a link', 'mv "$CODEX_HOME/config.toml" "$HOME/c" && ln -s "$HOME/c" "$CODEX_HOME/config.toml"',
      '"config.toml" in the home is not the runner\'s', 'config.toml · link'],
    ['a plugin', 'mkdir -p "$CODEX_HOME/plugins/cache"', 'the home has a plugins folder', 'a plugin · added'],
    ['other bytes in the dial skill', 'echo more >> "$CODEX_HOME/skills/dial/SKILL.md"', 'the dial skill · changed'],
    ['no dial skill', 'rm "$CODEX_HOME/skills/dial/SKILL.md"', 'the dial skill · removed'],
    ['a skill more', 'mkdir "$CODEX_HOME/skills/other"', 'a skill · added'],
    ['another hook', 'echo "{}" >> "$CODEX_HOME/hooks.json"', 'hooks.json · changed'],
    ['a dial skill nobody can read', 'chmod 0 "$CODEX_HOME/skills/dial/SKILL.md"', 'the home cannot be read'],
  ]
  /** What only the place's word for what was staged tells. */
  const STAGED: typeof CHANGES = [
    ["the marketplaces' folder", 'mkdir -p "$CODEX_HOME/.tmp/marketplaces"', 'the home has a marketplaces folder'],
    ['a file of nobody', 'echo x > "$CODEX_HOME/AGENTS.md"', '"AGENTS.md" in the home is not the runner\'s'],
    ['an ordinary sessions folder', 'rm "$CODEX_HOME/sessions" && mkdir "$CODEX_HOME/sessions"', 'sessions is not the link to threads'],
  ]

  /** Every change asked of one start, and every start asked one change: each takes a process of its own. */
  const asked = (changes: typeof CHANGES) => CODEX.flatMap(([name, start], i) =>
    (i === 0 ? changes : changes.slice(0, 1)).map(([what, change, word]) => [name, what, start, change, word] as const))

  /** A run that leaves a rollout and ends in 3. */
  const leaves = (change: string): string =>
    `echo said\nmkdir -p "$CODEX_HOME/threads/2026"\necho line > "$CODEX_HOME/threads/2026/rollout"\n${change}\nexit 3`
  const did = (p: Place): boolean => existsSync(join(p.codexHome, 'threads', '2026', 'rollout'))
  /** The place's home, whatever a run closed in it. */
  const whole = (p: Place): string[] => {
    for (const file of ['config.toml', 'skills/dial/SKILL.md']) if (existsSync(join(p.codexHome, file))) chmodSync(join(p.codexHome, file), 0o644)
    return tree(p.codexHome)
  }
  /** Does to the home what a run would. */
  const now = (p: Place, change: string): void => {
    execFileSync('/bin/sh', ['-c', change], { env: { PATH: '/usr/bin:/bin', HOME: p.home, CODEX_HOME: p.codexHome } })
  }

  it.each(CODEX)('%s goes on in a home that is as it was staged, and that Codex leaves as it does', async (_, start) => {
    const door = await pinned()
    const p = await stagedPlace()
    for (let turn = 1; turn <= 2; turn++) {
      body(`${leaves('mkdir -p "$CODEX_HOME/skills/.system/a"\necho x > "$CODEX_HOME/skills/.system/a/SKILL.md"\necho x > "$CODEX_HOME/state_5.sqlite"')}`)
      await start(door, p, STUB)
      expect(starts()).toHaveLength(turn)
    }
  })

  it.each(asked([...CHANGES, ...STAGED]))(
    '%s refuses a home with %s that its runner did not put there, before anything starts, and removes nothing', async (_, __, start, change, word) => {
      const door = await pinned()
      const p = await stagedPlace()
      now(p, change)
      // A file nobody can read cannot be listed here either.
      const listed = word === 'the home cannot be read' ? readdirSync(p.codexHome) : tree(p.codexHome)
      expect(await refusal(() => start(door, p, STUB))).toEqual({ exit: 6, message: word })
      expect(starts()).toEqual([])
      expect(word === 'the home cannot be read' ? readdirSync(p.codexHome) : tree(p.codexHome)).toEqual(listed)
    })

  it.each(asked([...CHANGES, ...STAGED]))(
    '%s refuses when %s came into the home while it ran, and keeps what the run did', async (_, __, start, change, word) => {
      const door = await pinned()
      const p = await stagedPlace()
      const twin = await stagedPlace('twin')
      body(leaves(change))
      expect(await refusal(() => start(door, p, STUB))).toEqual({ exit: 6, message: word })
      expect(starts()).toHaveLength(1)
      expect(did(p)).toBe(true)
      // The change stays too: the home holds all a run and the change leave, and no less.
      now(twin, leaves(change).replace('exit 3', ''))
      expect(whole(p)).toEqual(whole(twin))
    })

  it.each(asked(CHANGES.map(([what, change, word, bare]) => [what, change, bare ?? word])))(
    '%s refuses when %s came in while it ran, in a home no one said was staged', async (_, __, start, change, word) => {
      const door = await pinned()
      const { staged: _staged, ...p } = await stagedPlace()
      body(leaves(change))
      expect(await refusal(() => start(door, p, STUB))).toEqual({ exit: 6, message: word })
      expect(did(p)).toBe(true)
    })

  it.each(CODEX)("%s takes what was there before it in a home no one said was staged, as the product's setup leaves it", async (_, start) => {
    const door = await pinned()
    const { staged: _staged, ...p } = await stagedPlace()
    for (const [, change] of CHANGES.filter(([what]) => ['a marketplace', 'a plugin', 'a skill more'].includes(what))) now(p, change)
    body(leaves(''))
    await start(door, p, STUB)
    expect(starts()).toHaveLength(1)
  })

  it('--version is asked of the home it made too', async () => {
    const door = await pinned()
    const left = leftOf(temp())
    body('echo a = 1 > "$CODEX_HOME/config.toml"\necho codex-cli 9.8.7')
    expect(await refusal(() => door.codexVersion())).toEqual({ exit: 6, message: `config.toml · added · left ${left()}` })
    expect(readFileSync(join(left(), 'codex-home', 'config.toml'), 'utf8')).toBe('a = 1\n')
  })

  it("startProduct's changes are what it is run for", async () => {
    const door = await pinned()
    const { staged: _staged, ...p } = await stagedPlace()
    body(CHANGES[0]![1])
    expect(await door.startProduct(join(dir, 'product'), [], p, STUB, ALLOW)).toMatchObject({ code: 0 })
    expect(readFileSync(join(p.codexHome, 'config.toml'), 'utf8')).toContain(MARKETPLACE)
  })

  it('a refusal after a run brings what the run printed and how it ended', async () => {
    const door = await pinned()
    const cause = async (call: () => Promise<unknown>): Promise<unknown> => call().then(() => null, (error: Error) => error.cause)
    body(leaves(CHANGES[0]![1]))
    const exit = { code: 3, signal: null, stdout: 'said\n', stderr: '', timedOut: false }
    const [cut, sealed, heldAt] = [await stagedPlace('cut'), await stagedPlace('sealed'), await stagedPlace('held')]
    const [bare, unread] = [{ ...await stagedPlace('bare'), staged: undefined }, { ...await stagedPlace('unread'), staged: undefined }]
    expect(await cause(() => door.runCut(['exec'], cut, STUB, dirname(cut.cwd), BOUND_MS))).toEqual(exit)
    expect(await cause(() => door.runSealed(['exec'], sealed, STUB, ALLOW, BOUND_MS))).toEqual(exit)
    expect(await cause(() => door.runSealed(['exec'], bare, STUB, ALLOW, BOUND_MS))).toEqual(exit)
    const to = files()
    expect(await cause(() => door.startHeld(['exec'], heldAt, STUB, to).ended)).toEqual({ code: 3, signal: null })
    expect(readFileSync(to.out, 'utf8')).toBe('said\n')
    body(leaves(CHANGES.at(-1)![1]))
    expect(await cause(() => door.runSealed(['exec'], unread, STUB, ALLOW, BOUND_MS))).toEqual(exit)
  })

  describe('after a run that ended in an error', () => {
    const error = Object.assign(new Error('lsof did not answer'), { code: 'ETIMEDOUT' })
    afterEach(() => { vi.doUnmock('./lib/agents.js') })

    /** A door whose runs do this to their home and then fail. */
    async function failing(change: (codexHome: string) => void): Promise<Door> {
      vi.doMock('./lib/agents.js', async (original) => ({
        ...await original<object>(),
        spawnGroup: async (_: string, __: string[], { env }: { env: NodeJS.ProcessEnv }) => {
          change(env.CODEX_HOME!)
          throw error
        },
      }))
      return pinned()
    }
    const thrown = (run: Promise<unknown>): Promise<unknown> => run.then(() => 'it did not end in one', (no: unknown) => no)
    const taken = (home: string): void => {
      mkdirSync(join(home, 'plugins'))
      writeFileSync(join(home, 'hooks.json'), '{}')
    }
    const CUT = STARTS.filter(([name]) => name === 'runCut' || name === 'runSealed')

    it.each(CUT)('%s looks at the home all the same: what is not the runner\'s is told of, and the error is not', async (_, start) => {
      const door = await failing(taken)
      for (const [p, word] of [[await stagedPlace(), 'the home has a plugins folder'], [{ ...await stagedPlace('bare'), staged: undefined }, 'hooks.json · changed']] as const) {
        const no = await thrown(start(door, p, STUB))
        expect(no).toMatchObject({ name: 'Refused', exit: 6, message: word })
        // What the run did is not known: who reads its cause for it is given none.
        expect((no as Error).cause).toBeUndefined()
        expect(readFileSync(join(p.codexHome, 'hooks.json'), 'utf8')).toBe('{}')
      }
    })

    it.each(CUT)('%s tells of the error where the home is as it was', async (_, start) => {
      const door = await failing((home) => writeFileSync(join(home, 'state_5.sqlite'), ''))
      expect(await thrown(start(door, await stagedPlace(), STUB))).toBe(error)
      expect(await thrown(start(door, { ...await stagedPlace('bare'), staged: undefined }, STUB))).toBe(error)
    })
  })

  it('a refusal nobody waits for ends no runner: it is told to who asks of the end', async () => {
    const door = await pinned()
    execFileSync('/usr/bin/mkfifo', [join(dir, 'up')])
    body(`echo up > '${dir}/up'\n${leaves(CHANGES[0]![1])}`)
    const run = door.startHeld(['exec'], await stagedPlace(), STUB, files())
    await readFile(join(dir, 'up'))
    const lives = (): boolean => {
      try {
        return process.kill(run.pid, 0)
      } catch {
        return false
      }
    }
    while (lives()) await new Promise(setImmediate)
    // A rejection nobody took would be told in these turns, and vitest fails on it.
    for (let turn = 0; turn < 3; turn++) await new Promise(setImmediate)
    await expect(run.ended).rejects.toMatchObject({ name: 'Refused', exit: 6, message: 'config.toml has a marketplace' })
  })

  it('a run with no stub, which may hold a login, starts in no home no one said was staged', async () => {
    const door = await pinned()
    for (const staged of [undefined, null as never]) {
      // Types are not checked where the eval runs: no stub may be given by any of these.
      for (const stub of [null, undefined, false, '', 0] as (Stub | null)[]) {
        const bad = { ...await stagedPlace(`run-${outs++}`), staged }
        expect(await refusal(() => door.startHeld(['exec'], bad, stub, files())), String(stub))
          .toEqual({ exit: 2, message: 'a run with no stub is told what its home was staged with' })
      }
    }
    expect(starts()).toEqual([])
    await door.startHeld(['exec'], await stagedPlace(), null, files()).ended
    expect(starts(), 'the control').toHaveLength(1)
  })
})

describe('starting Codex', () => {
  it('runCut takes a stub, startHeld sends no signal', async () => {
    const door = await pinned()
    const { killAgents } = await import('./lib/agents.js')
    const { home } = place()
    expect(await refusal(() => door.runCut(['exec'], place(), null as never, dirname(home), BOUND_MS))).toMatchObject({ exit: 2 })
    expect(starts()).toEqual([])

    for (const fifo of ['held-up', 'held-go', 'cut-up']) execFileSync('/usr/bin/mkfifo', [join(dir, fifo)])
    body(`if [ "$1" = cut ]; then echo up > '${dir}/cut-up'; exec /bin/sleep 60; fi
trap "echo TERM >> '${dir}/signals'" TERM
trap "echo INT >> '${dir}/signals'" INT
trap "echo HUP >> '${dir}/signals'" HUP
echo to out; echo to err >&2
echo up > '${dir}/held-up'
read go < '${dir}/held-go'
echo went on
exit 7`)
    const held = await stagedPlace('held')
    const cut = place('cut')
    const to = files()
    const before = Date.now()
    const run = door.startHeld(['exec'], held, null, to)
    let over = false
    void run.ended.then(() => { over = true })
    try {
      expect(await readFile(join(dir, 'held-up'), 'utf8')).toBe('up\n')
      const cutRun = door.runCut(['cut'], cut, STUB, dirname(cut.cwd), 0)
      expect(await readFile(join(dir, 'cut-up'), 'utf8')).toBe('up\n')
      // A session of its own, which the terminal's signals and a group kill of the runner do not reach.
      expect(Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(run.pid)], { encoding: 'utf8' }))).toBe(run.pid)
      expect(run.startedAt).toBeGreaterThanOrEqual(before)
      expect(run.startedAt).toBeLessThanOrEqual(Date.now())
      killAgents()
      expect((await cutRun).signal, 'the control: a cut run is ended').toBe('SIGKILL')
      await writeFile(join(dir, 'held-go'), 'go\n')
      expect(await run.ended).toEqual({ code: 7, signal: null })
      expect(existsSync(join(dir, 'signals'))).toBe(false)
      expect(readFileSync(to.out, 'utf8')).toBe('to out\nwent on\n')
      expect(readFileSync(to.err, 'utf8')).toBe('to err\n')
      expect(starts()).toEqual(['exec', 'cut'])
    } finally {
      if (!over) process.kill(run.pid, 'SIGKILL')
    }
  })

  it('a held run keeps its own pid, is in no seatbelt, and never writes over a file', async () => {
    const door = await pinned()
    body(`echo $$; (echo x > '${dir}/denied') 2>/dev/null && echo wrote; exit 0`)
    const to = files()
    const start = door.startHeld as (...asked: unknown[]) => ReturnType<typeof door.startHeld>
    const run = start(['exec'], place(), STUB, to, `${ALLOW}(deny file-write* (literal "${dir}/denied"))`)
    expect(await run.ended).toEqual({ code: 0, signal: null })
    expect(readFileSync(to.out, 'utf8')).toBe(`${run.pid}\nwrote\n`)
    symlinkSync(join(dir, 'planted'), join(dir, 'a-link'))
    expect(() => door.startHeld(['exec'], place(), STUB, { out: to.out, err: files().err })).toThrow(/EEXIST/)
    expect(() => door.startHeld(['exec'], place(), STUB, { out: files().out, err: join(dir, 'a-link') })).toThrow(/EEXIST/)
    expect(existsSync(join(dir, 'planted'))).toBe(false)
    expect(starts()).toHaveLength(1)
  })

  it('a held run that was started is given back, whatever comes of its files: who it is would be known to nobody else', async () => {
    const door = await pinned()
    seen.closeFails = true
    try {
      const run = door.startHeld(['exec'], place(), STUB, files())
      expect(run.pid).toBeGreaterThan(1)
      expect(await run.ended).toEqual({ code: 0, signal: null })
    } finally {
      seen.closeFails = false
    }
    expect(starts()).toEqual(['exec'])
    expect(seen.outputs.size, 'both were closed').toBe(0)
  })

  it('a held run that cannot start throws', async () => {
    const door = await pinned()
    const p = place()
    chmodSync(p.cwd, 0o000)
    try {
      expect(() => door.startHeld(['exec'], p, STUB, files())).toThrow(/did not start/)
    } finally {
      chmodSync(p.cwd, 0o700)
    }
  })

  it.each(['runCut', 'runSealed', 'startProduct', 'startServer'])('%s never goes without a stub', async (name) => {
    const door = await pinned()
    const start = STARTS.find(([known]) => known === name)![1]
    expect(await refusal(() => start(door, place(), null as never))).toMatchObject({ exit: 2 })
    expect(await refusal(() => start(door, place(), undefined as never))).toMatchObject({ exit: 2 })
    expect(starts()).toEqual([])
  })

  it('runCut gives what Codex printed and its exit, and cuts it past its time', async () => {
    const door = await pinned()
    const p = place()
    body('[ "$1" = hang ] && exec /bin/sleep 60\npwd; echo err >&2; exit 3')
    expect(await door.runCut(['exec', 'a b'], p, STUB, dirname(p.cwd), BOUND_MS))
      .toEqual({ code: 3, signal: null, stdout: `${p.cwd}\n`, stderr: 'err\n', timedOut: false })
    expect(await door.runCut(['hang'], p, STUB, dirname(p.cwd), 200)).toMatchObject({ code: null, signal: 'SIGTERM', timedOut: true })
    expect(starts()[0]).toBe('exec a b')
  })

  it.each(['runSealed', 'startProduct'] as const)('%s runs in the seatbelt it was given', async (name) => {
    const door = await pinned()
    const p = place()
    body(`(echo x > '${dir}/denied') 2>/dev/null && echo wrote; exit 0`)
    const run = (seatbelt: string) => name === 'runSealed'
      ? door.runSealed(['exec'], p, STUB, seatbelt, BOUND_MS)
      : door.startProduct(join(dir, 'product'), ['a'], p, STUB, seatbelt)
    expect(await run(`${ALLOW}(deny file-write* (literal "${dir}/denied"))`)).toMatchObject({ code: 0, stdout: '' })
    expect(await run(ALLOW), 'the control').toMatchObject({ code: 0, stdout: 'wrote\n' })
  })

  it('startServer speaks one JSON message a line, in its seatbelt, and ends by its closed input', async () => {
    const door = await pinned()
    body(`(echo x > '${dir}/denied') 2>/dev/null && echo wrote >&2\nwhile read -r line; do echo "$line"; done`)
    const server = door.startServer(place(), STUB, `${ALLOW}(deny file-write* (literal "${dir}/denied"))`)
    server.send({ id: 1, method: 'initialize' })
    server.send({ id: 2 })
    expect(await server.next()).toEqual({ id: 1, method: 'initialize' })
    expect(await server.next()).toEqual({ id: 2 })
    await server.end()
    await expect(server.next()).rejects.toThrow(/ended/)
    expect(() => process.kill(server.pid, 0)).toThrow(/ESRCH/)
    expect(existsSync(join(dir, 'denied'))).toBe(false)
    expect(starts()).toEqual(['app-server'])
  })

  it('a server that says nothing, or does not end, holds nobody up', async () => {
    const door = await pinned()
    execFileSync('/usr/bin/mkfifo', [join(dir, 'up')])
    body(`echo up > '${dir}/up'\nexec /bin/sleep 60`)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const server = door.startServer(place(), STUB, ALLOW)
    await readFile(join(dir, 'up'))
    const said = expect(server.next()).rejects.toThrow(/said nothing/)
    await vi.advanceTimersByTimeAsync(30_000)
    await said
    const ended = server.end()
    await vi.advanceTimersByTimeAsync(10_000)
    await ended
    expect(() => process.kill(server.pid, 0)).toThrow(/ESRCH/)
  })

  it('passes --strict-config and the hook trust flag to exec and to resume, and -C to exec alone', async () => {
    const { execArgs } = await open()
    expect(execArgs({ cwd: '/r', prompt: 'Fix it.', thread: null }))
      .toEqual(['exec', '--json', '--strict-config', '--dangerously-bypass-hook-trust', '-C', '/r', 'Fix it.'])
    expect(execArgs({ cwd: '/r', prompt: 'And now?', thread: 't-1' }))
      .toEqual(['exec', '--json', '--strict-config', '--dangerously-bypass-hook-trust', 'resume', 't-1', 'And now?'])
  })
})

describe('--version', () => {
  it('goes through the door, with a HOME and CODEX_HOME of its own that are gone after', async () => {
    const door = await pinned()
    mkdirSync(join(dir, 'temp'))
    vi.stubEnv('TMPDIR', join(dir, 'temp'))
    vi.stubEnv('OPENAI_API_KEY', 'the-runners-key')
    body(`/usr/bin/env > '${dir}/codex.env'\n[ -d "$HOME" ] && [ -d "$CODEX_HOME" ] && echo codex-cli 9.8.7`)
    expect(await door.codexVersion()).toBe('9.8.7')
    expect(starts()).toEqual(['--version'])
    const env = Object.fromEntries(readFileSync(join(dir, 'codex.env'), 'utf8').trim().split('\n').map((line) => line.split('=') as [string, string]))
    for (const name of ['HOME', 'CODEX_HOME', 'TMPDIR']) expect(env[name], name).toMatch(new RegExp(`^${join(dir, 'temp')}/.`))
    expect(env.HOME).not.toBe(env.CODEX_HOME)
    expect(env.HTTPS_PROXY, 'it reaches nothing').toBe('http://127.0.0.1:9')
    expect(env).not.toHaveProperty('OPENAI_API_KEY')
    expect(readdirSync(join(dir, 'temp'))).toEqual([])
  })

  it.each([['exit 1', 'it fails'], ['echo codex-cli 0.180.0; exit 1', 'it fails after it'], ['echo hello', 'it says something else']])(
    'is null when %s', async (text) => {
      const door = await pinned()
      mkdirSync(join(dir, 'temp'))
      vi.stubEnv('TMPDIR', join(dir, 'temp'))
      body(text)
      expect(await door.codexVersion()).toBeNull()
      expect(readdirSync(join(dir, 'temp'))).toEqual([])
    })

  describe('that ends in an error', () => {
    const exit: Exit = { code: 0, signal: null, stdout: 'codex-cli 9.8.7\n', stderr: '', timedOut: false }

    afterEach(() => {
      vi.doUnmock('./lib/agents.js')
    })

    /** Asks for it, with what spawnGroup is, and gives what was thrown. */
    async function thrown(spawnGroup: (bin: string, args: string[], st: { env: NodeJS.ProcessEnv }) => Promise<Exit>): Promise<unknown> {
      vi.doMock('./lib/agents.js', async (original) => ({ ...await original<object>(), spawnGroup }))
      const door = await pinned()
      return door.codexVersion().then(() => 'it did not end in one', (error: unknown) => error)
    }

    it('after a foreign fault all it made stays, and the error says where: who was in that home may be there still', async () => {
      const left = leftOf(temp())
      const error = await thrown(async (_, __, { env }) => {
        writeFileSync(join(env.CODEX_HOME!, 'hooks.json'), '{}')
        return exit
      })
      expect(error).toMatchObject({ name: 'Refused', exit: 6, message: `hooks.json · added · left ${left()}`, cause: exit })
      expect(readdirSync(left()).sort()).toEqual(['bin', 'codex-home', 'git', 'home', 'tmp'])
    })

    it('after a foreign fault all it made stays, though the run ended in an error', async () => {
      const left = leftOf(temp())
      const error = await thrown(async (_, __, { env }) => {
        writeFileSync(join(env.CODEX_HOME!, 'hooks.json'), '{}')
        throw new Error('lsof did not answer')
      })
      expect(error).toMatchObject({ name: 'Refused', exit: 6, message: `hooks.json · added · left ${left()}` })
      expect(readdirSync(left()).sort()).toEqual(['bin', 'codex-home', 'git', 'home', 'tmp'])
    })

    it('that nobody named it is told as it is, and nothing stays', async () => {
      const at = temp()
      const error = Object.assign(new Error('no room'), { exit: 6 })
      expect(await thrown(() => Promise.reject(error))).toBe(error)
      expect(error.message).toBe('no room')
      expect(readdirSync(at)).toEqual([])
    })

    it('that is a refusal of another kind it is told as it is, and nothing stays', async () => {
      const door = await open()
      const at = temp()
      expect(await refusal(() => door.codexVersion())).toEqual({ exit: 2, message: 'codex is not pinned' })
      expect(readdirSync(at)).toEqual([])
    })
  })

  it.each(['system config', 'managed preferences'])('is not asked for a real spec where this Mac has what the word %s is of, which each Codex that starts reads', async (layer) => {
    vi.doMock('./lib/codexProbe.js', () => ({ layerFault: (rollout: null) => rollout ?? layer }))
    onTestFinished(() => { vi.doUnmock('./lib/codexProbe.js') })
    const { realCodex } = await import('./testing/realCodex.js')
    body('echo codex-cli 0.180.0')
    expect(await realCodex()).toEqual({ ok: false, why: layer })
    expect(starts()).toEqual([])
  })

  it('is what a real spec is skipped by, with its reason', async () => {
    vi.doMock('./lib/codexProbe.js', () => ({ layerFault: () => null }))
    onTestFinished(() => { vi.doUnmock('./lib/codexProbe.js') })
    const { realCodex } = await import('./testing/realCodex.js')
    vi.stubEnv('PATH', '/usr/bin:/bin')
    expect(await realCodex()).toEqual({ ok: false, why: 'codex was not found on PATH' })
    vi.stubEnv('PATH', `${join(dir, 'path')}:/usr/bin:/bin`)
    chmodSync(join(cask, 'codex-code-mode-host'), 0o000)
    expect(await realCodex()).toEqual({ ok: false, why: 'the folder codex lies in cannot be read whole' })
    chmodSync(join(cask, 'codex-code-mode-host'), 0o755)
    body('echo codex-cli 0.172.0')
    expect(await realCodex()).toEqual({ ok: false, why: 'Codex is 0.172.0, not 0.180.0' })
    body('echo codex-cli 0.180.0')
    expect(await realCodex()).toEqual({ ok: true, why: '' })
  })
})

describe('the pin', () => {
  const CHANGED = { exit: 6, message: 'codex changed' }

  /** Another byte in a file of the same length and the same times: only its bytes tell. */
  function changeByte(file: string): void {
    const { atime, mtime, mode } = statSync(file)
    const bytes = readFileSync(file)
    bytes[bytes.length - 1] = bytes.at(-1)! ^ 1
    // A file of its own: the program has a name in every test.
    rmSync(file)
    writeFileSync(file, bytes, { mode })
    utimesSync(file, atime, mtime)
  }

  const CHANGES: [string, (file: string) => void][] = [
    ['a changed byte', changeByte],
    ['a file swapped by rename', (file) => {
      writeFileSync(join(dir, 'other'), 'other', { mode: 0o755 })
      renameSync(join(dir, 'other'), file)
    }],
    ['a removed file', (file) => rmSync(file)],
    ['a link to the same bytes elsewhere', (file) => {
      renameSync(file, join(dir, 'elsewhere'))
      symlinkSync(join(dir, 'elsewhere'), file)
    }],
    ['a folder in its place', (file) => {
      rmSync(file)
      mkdirSync(file)
    }],
  ]

  it.each(ALL.flatMap((file) => CHANGES.map(([name, change]) => [name, file, change] as const)))(
    'checks the pinned files: %s, %s', async (_, file, change) => {
      const door = await pinned()
      door.checkPin()
      change(join(cask, '..', file))
      expect(await refusal(() => door.checkPin())).toEqual(CHANGED)
    })

  // A host under codex-resources is the one Codex starts first (install-context/src/lib.rs:175 at rust-v0.180.0).
  it.each(['bin/codex-new', 'codex-resources/codex-code-mode-host', 'codex-path/node', 'codex-resources/voice/new'])(
    'checks the pinned files: a file added beside them, %s', async (file) => {
      const door = await pinned()
      writeFileSync(join(cask, '..', file), '')
      expect(await refusal(() => door.checkPin())).toEqual(CHANGED)
    })

  it('checks the pinned files: a part of the package where there was none', async () => {
    rmSync(join(cask, '..', 'codex-path'), { recursive: true })
    const door = await pinned()
    door.checkPin()
    mkdirSync(join(cask, '..', 'codex-path'))
    expect(await refusal(() => door.checkPin())).toEqual(CHANGED)
  })

  it('checks the pinned files: a helper that is a link, led to the same bytes elsewhere', async () => {
    for (const name of ['a', 'b']) script(join(dir, name), 'exit 0')
    symlinkSync(join(dir, 'a'), join(cask, 'codex-linked'))
    const door = await pinned()
    door.checkPin()
    rmSync(join(cask, 'codex-linked'))
    symlinkSync(join(dir, 'b'), join(cask, 'codex-linked'))
    expect(await refusal(() => door.checkPin())).toEqual(CHANGED)
  })

  it.each(STARTS)('checks the pinned files before every start: %s', async (_, start) => {
    const door = await pinned()
    changeByte(join(cask, 'codex-code-mode-host'))
    expect(await refusal(() => start(door, place(), STUB))).toEqual(CHANGED)
    expect(starts()).toEqual([])
  })

  it('checks the pinned files last of all: what else is wrong is told first, and nothing comes between them and the start', async () => {
    const door = await pinned()
    const p = await stagedPlace()
    changeByte(join(cask, PINNED))
    const held = (bad: Partial<Place>): Promise<{ exit: number; message: string }> =>
      refusal(() => door.startHeld(['exec'], { ...p, ...bad }, STUB, files()))
    expect(await held({ home: account })).toMatchObject({ exit: 2, message: expect.stringMatching(/^HOME is/) })
    expect(await held({ tmp: account })).toMatchObject({ exit: 2, message: expect.stringMatching(/^tmp is/) })
    expect(await held({ gitDir: p.cwd })).toMatchObject({ exit: 2, message: expect.stringMatching(/git folder/) })
    writeFileSync(join(p.codexHome, 'AGENTS.md'), 'x')
    expect(await held({})).toEqual({ exit: 6, message: '"AGENTS.md" in the home is not the runner\'s' })
    rmSync(join(p.codexHome, 'AGENTS.md'))
    expect(await held({}), 'the control').toEqual(CHANGED)
    expect(starts()).toEqual([])
  })

  it('checks the pinned files before every start: --version', async () => {
    const door = await pinned()
    const at = temp()
    changeByte(join(cask, PINNED))
    // Nothing was started, so nobody is in what was made.
    expect(await refusal(() => door.codexVersion())).toEqual(CHANGED)
    expect(starts()).toEqual([])
    expect(readdirSync(at)).toEqual([])
  })

  /** Swaps a pinned file as a run goes on, as an update does. */
  const swap = (file: string): string => `echo other > '${cask}/new'; chmod 755 '${cask}/new'; mv '${cask}/new' '${cask}/${file}'`

  it.each(STARTS.flatMap(([name, start]) => [...FILES, '../codex-path/rg'].map((file) => [name, file, start] as const)))(
    '%s looks at the pinned files after the run too: %s, swapped as it went on', async (_, file, start) => {
      const door = await pinned()
      const p = await stagedPlace()
      body(swap(file))
      expect(await refusal(() => start(door, p, STUB))).toEqual(CHANGED)
      expect(starts()).toHaveLength(1)
    })

  it('brings what the run did, where the pinned files are not what they were', async () => {
    const door = await pinned()
    const cause = async (call: () => Promise<unknown>): Promise<unknown> => call().then(() => null, (error: Error) => error.cause)
    body(`echo said\n${swap('codex-code-mode-host')}\nexit 3`)
    const exit = { code: 3, signal: null, stdout: 'said\n', stderr: '', timedOut: false }
    const p = await stagedPlace()
    expect(await cause(() => door.runCut(['exec'], p, STUB, dirname(p.cwd), BOUND_MS))).toEqual(exit)
  })

  it('is told by its kind, before a start and after, and no other refusal is of it', async () => {
    const door = await pinned()
    const kind = async (call: () => unknown): Promise<boolean> => {
      try {
        await call()
      } catch (error) {
        expect(error).toBeInstanceOf(door.Refused)
        return error instanceof door.CodexChanged
      }
      throw new Error('it was not refused')
    }
    const run = async (p: Place): Promise<unknown> => door.runCut(['exec'], p, STUB, dirname(p.cwd), BOUND_MS)
    body('mkdir "$CODEX_HOME/plugins"')
    expect(await kind(async () => run(await stagedPlace('foreign')))).toBe(false)
    expect(await kind(() => run({ ...place('bad'), home: account }))).toBe(false)
    const p = await stagedPlace('run')
    body(swap('../codex-path/rg'))
    expect(await kind(() => run(p))).toBe(true)
    for (const start of [() => run(p), () => door.startHeld(['exec'], p, STUB, files()), () => door.checkPin()]) expect(await kind(start)).toBe(true)
  })

  it('a foreign home is told first', async () => {
    const door = await pinned()
    body(`${swap(PINNED)}\nmkdir "$CODEX_HOME/plugins"`)
    const p = await stagedPlace()
    expect(await refusal(() => door.runCut(['exec'], p, STUB, dirname(p.cwd), BOUND_MS))).toEqual({ exit: 6, message: 'the home has a plugins folder' })
  })

  it('looks at them after a run that failed too', async () => {
    vi.doMock('./lib/agents.js', async (original) => ({
      ...await original<object>(),
      spawnGroup: async () => {
        changeByte(join(cask, PINNED))
        throw new Error('lsof did not answer')
      },
    }))
    try {
      const door = await pinned()
      const p = place()
      expect(await refusal(() => door.runCut(['exec'], p, STUB, dirname(p.cwd), BOUND_MS))).toEqual(CHANGED)
    } finally {
      vi.doUnmock('./lib/agents.js')
    }
  })

  it('looks at them after --version too, and nothing it made stays', async () => {
    const door = await pinned()
    const at = temp()
    body(`${swap('../codex-path/rg')}\necho codex-cli 9.8.7`)
    expect(await refusal(() => door.codexVersion())).toEqual(CHANGED)
    expect(readdirSync(at)).toEqual([])
  })

  it('pins the folder of the real path, not of the link on PATH', async () => {
    const door = await pinned()
    writeFileSync(join(dir, 'path', 'another'), '')
    door.checkPin()
    const other = join(dir, 'cask', '2.0', 'bin')
    mkdirSync(other, { recursive: true })
    binary(other, `echo "another codex" >> '${dir}/starts'`)
    rmSync(join(dir, 'path', 'codex'))
    symlinkSync(join(other, PINNED), join(dir, 'path', 'codex'))
    door.checkPin()
    await door.startHeld(['exec'], place(), STUB, files()).ended
    expect(starts()).toEqual(['exec'])
  })

  it('names each file and its SHA-256, and the folder Codex was installed in', async () => {
    const door = await pinned()
    const sha = (path: string): string => createHash('sha256').update(readFileSync(join(cask, path))).digest('hex')
    expect(door.codexShas()).toEqual({ 'codex-code-mode-host': sha('codex-code-mode-host'), 'codex-path/rg': sha('../codex-path/rg'), [PINNED]: sha(PINNED) })
    expect(door.codexTools()).toBe(dirname(cask))
  })

  it('is taken once', async () => {
    const door = await pinned()
    changeByte(join(cask, PINNED))
    door.pinCodex()
    expect(await refusal(() => door.checkPin())).toEqual(CHANGED)
  })

  it('is asked for before anything starts', async () => {
    const door = await open()
    for (const [name, start] of STARTS) expect(await refusal(() => start(door, place(), STUB)), name).toMatchObject({ exit: 2 })
    for (const ask of [door.codexVersion, door.checkPin, door.codexShas, door.codexTools, () => door.linkPinned(dir)]) {
      expect(await refusal(ask)).toMatchObject({ exit: 2 })
    }
    expect(starts()).toEqual([])
    expect(existsSync(join(dir, 'codex'))).toBe(false)
  })

  it('refuses when there is no codex on PATH, and takes only an executable file in an absolute folder', async () => {
    const door = await open()
    const at = (name: string): string => {
      mkdirSync(join(dir, name))
      return join(dir, name)
    }
    mkdirSync(join(at('holds-a-folder'), 'codex'))
    writeFileSync(join(at('not-executable'), 'codex'), 'x', { mode: 0o644 })
    symlinkSync(join(dir, 'nowhere'), join(at('dangling'), 'codex'))
    const folders = ['holds-a-folder', 'not-executable', 'dangling', 'missing'].map((name) => join(dir, name))
    const none = [...folders, '~/x', '', '.', join(dir, 'path').slice(1), '/usr/bin'].join(':')
    vi.stubEnv('PATH', none)
    expect(await refusal(() => door.pinCodex())).toEqual({ exit: 2, message: 'codex was not found on PATH' })
    vi.stubEnv('PATH', undefined)
    expect(await refusal(() => door.pinCodex())).toMatchObject({ exit: 2 })
    vi.stubEnv('PATH', `${none}:${join(dir, 'path')}`)
    door.pinCodex()
    expect(Object.keys(door.codexShas())).toEqual(NAMED)
  })

  it("looks for nothing in the account's .codex* or .harness, through a link either", async () => {
    for (const name of ['.codex', '.codex-hq', '.harness']) script(join(account, name, 'codex'), 'exit 0')
    mkdirSync(join(dir, 'linked'))
    symlinkSync(join(account, '.codex', 'codex'), join(dir, 'linked', 'codex'))
    symlinkSync(join(account, '.harness'), join(dir, 'a-folder'))
    const own = [...['.codex', '.codex-hq', '.harness'].map((name) => join(account, name)), join(dir, 'linked'), join(dir, 'a-folder')].join(':')
    vi.stubEnv('PATH', own)
    seen.paths.length = 0
    const door = await open()
    expect(await refusal(() => door.pinCodex())).toMatchObject({ exit: 2 })
    vi.stubEnv('PATH', `${own}:${join(dir, 'path')}`)
    door.pinCodex()
    expect(door.codexTools()).toBe(dirname(cask))
    expect(lookedInside()).toEqual([])
  })

  /** Puts a codex and its helpers in a folder. */
  const installed = (at: string): string => {
    mkdirSync(at, { recursive: true })
    linkSync(program, join(at, 'codex'))
    for (const name of FILES.filter((file) => file !== PINNED)) script(join(at, name), 'exit 0')
    return at
  }

  // Only the program itself is a pin of what runs.
  it.each<[string, (file: string) => void]>([
    ['a shell script', (file) => script(file, `exec '${program}' "$@"`)],
    ["a script of Node's", (file) => writeFileSync(file, '#!/usr/bin/env node\n', { mode: 0o755 })],
    ['a script of no name', (file) => writeFileSync(file, `exec '${program}' "$@"\n`, { mode: 0o755 })],
    ['a link to a script', (file) => {
      script(join(dir, 'wrapper'), `exec '${program}' "$@"`)
      symlinkSync(join(dir, 'wrapper'), file)
    }],
    ['an empty file', (file) => writeFileSync(file, '', { mode: 0o755 })],
    ['a file shorter than a program\'s first word', (file) => writeFileSync(file, Buffer.from('cffaed', 'hex'), { mode: 0o755 })],
    ['a program of several kinds in one', (file) => writeFileSync(file, Buffer.from('cafebabe00000002', 'hex'), { mode: 0o755 })],
    ['a program of 32 bits', (file) => writeFileSync(file, Buffer.from('cefaedfe00000000', 'hex'), { mode: 0o755 })],
    ["another system's program", (file) => writeFileSync(file, Buffer.from('7f454c4602010100', 'hex'), { mode: 0o755 })],
    ['a script that holds a program', (file) => writeFileSync(file, Buffer.concat([Buffer.from('#!/bin/sh\n'), readFileSync(program)]), { mode: 0o755 })],
  ])('refuses a codex that is %s', async (_, put) => {
    rmSync(join(cask, PINNED))
    put(join(cask, PINNED))
    const door = await open()
    expect(await refusal(() => door.pinCodex())).toEqual({ exit: 2, message: 'codex is no program of its own' })
    expect(await refusal(() => door.checkPin())).toEqual({ exit: 2, message: 'codex is not pinned' })
    expect(starts()).toEqual([])
  })

  it.each<[string, (host: string) => void]>([
    ['is not there', () => {}],
    ['is a folder', (host) => mkdirSync(host)],
    ['has another name', (host) => script(`${host}-2`, 'exit 0')],
    ['is a pipe', (host) => execFileSync('/usr/bin/mkfifo', [host])],
  ])('refuses a codex whose code-mode host %s, as Codex starts what lies beside it', async (_, put) => {
    rmSync(join(cask, 'codex-code-mode-host'))
    put(join(cask, 'codex-code-mode-host'))
    const door = await open()
    expect(await refusal(() => door.pinCodex())).toEqual({ exit: 2, message: 'codex-code-mode-host is not beside codex' })
    expect(await refusal(() => door.checkPin())).toEqual({ exit: 2, message: 'codex is not pinned' })
  })

  it('pins the program and its host by their bytes', async () => {
    const door = await pinned()
    expect(Object.keys(door.codexShas())).toEqual(NAMED)
    await door.startHeld(['exec'], place(), STUB, files()).ended
    expect(starts()).toEqual(['exec'])
  })

  // What a Codex was installed in is opened to the agent, where the account's home is denied to it.
  it.each<[string, () => string]>([
    ['~/.local/bin', () => installed(join(account, '.local', 'bin'))],
    ['~/bin', () => installed(join(account, 'bin'))],
    ['~/apps/codex/bin', () => installed(join(account, 'apps', 'codex', 'bin'))],
    ["the account's home itself", () => installed(join(account))],
    ["the account's home by its other name", () => `/System/Volumes/Data${installed(join(account, 'bin'))}`],
    ["the account's home in capitals", () => installed(join(account, 'bin')).replace('/account/', '/ACCOUNT/')],
    ["the account's home by a name that follows no link", () => `/.nofollow${installed(join(account, 'bin'))}`],
    ['a folder that is a link', () => {
      symlinkSync(installed(join(account, 'bin')), join(dir, 'a-folder'))
      return join(dir, 'a-folder')
    }],
    ['a folder that holds a link', () => {
      installed(join(account, 'bin'))
      mkdirSync(join(dir, 'linked'))
      symlinkSync(join(account, 'bin', 'codex'), join(dir, 'linked', 'codex'))
      return join(dir, 'linked')
    }],
    ["the account's home, which is a link", () => {
      symlinkSync(account, join(dir, 'home-link'))
      seen.account = join(dir, 'home-link')
      return installed(join(account, 'bin'))
    }],
  ])("refuses a codex that lies in the account's home: %s", async (_, put) => {
    for (const name of ['.codex', '.codex-hq', '.harness']) rmSync(join(account, name), { recursive: true })
    vi.stubEnv('PATH', `${put()}:${join(dir, 'path')}`)
    const door = await open()
    expect(await refusal(() => door.pinCodex())).toEqual({ exit: 2, message: "codex lies in the account's home" })
    expect(await refusal(() => door.codexTools())).toEqual({ exit: 2, message: 'codex is not pinned' })
  })

  it("refuses a codex in the account's home by a name that says no folder above it", async () => {
    const { dev } = statSync(installed(join(account, 'apps', 'bin')))
    for (const name of [`/.vol/${dev}/${statSync(join(account, 'apps')).ino}/bin`, `/.resolve/1${account}/apps/bin`]) {
      expect(statSync(`${name}/codex`).ino, 'the control: the name leads there').toBe(statSync(join(account, 'apps', 'bin', 'codex')).ino)
      vi.stubEnv('PATH', name)
      const door = await open()
      expect(await refusal(() => door.pinCodex()), name).toMatchObject({ exit: 2 })
    }
  })

  it("takes a codex beside the account's home, and one above it", async () => {
    for (const at of [`${account}-2/bin`, join(dir, 'bin')]) {
      vi.resetModules()
      vi.stubEnv('PATH', installed(at))
      const door = await pinned()
      expect(door.codexTools()).toBe(dirname(at))
    }
  })

  it.each(['bin/codex-helper', 'codex-resources/voice/codex-helper'])("reads no helper that leads into the account's .codex: %s", async (file) => {
    writeFileSync(join(account, '.codex', 'auth.json'), '{}')
    symlinkSync(join(account, '.codex', 'auth.json'), join(cask, '..', file))
    seen.paths.length = 0
    const door = await open()
    expect(await refusal(() => door.pinCodex())).toMatchObject({ exit: 2 })
    expect(lookedInside()).toEqual([])
  })

  it('refuses a package that cannot be read whole', async () => {
    const voice = join(cask, '..', 'codex-resources', 'voice')
    chmodSync(voice, 0o000)
    try {
      const door = await open()
      expect(await refusal(() => door.pinCodex())).toEqual({ exit: 2, message: "codex's package cannot be read whole" })
    } finally {
      chmodSync(voice, 0o755)
    }
  })

  it('linkPinned puts a link to the pinned binary, not to the link on PATH', async () => {
    const door = await pinned()
    mkdirSync(join(dir, 'x'))
    door.linkPinned(join(dir, 'x'))
    expect(readdirSync(join(dir, 'x'))).toEqual(['codex'])
    expect(readlinkSync(join(dir, 'x', 'codex'))).toBe(join(cask, PINNED))
  })
})
