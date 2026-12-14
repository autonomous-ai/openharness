import { describe, expect, it, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { discoverCodexProfiles, resetDiscoveryForTests } from './codexProfileDiscovery.js'

const host = vi.hoisted(() => ({ win32: false }))
vi.mock('../engines/kit/windowsFiles.js', async original => {
  const actual = await original<typeof import('../engines/kit/windowsFiles.js')>()
  return { ...actual, hostPlatform: () => host.win32 ? 'win32' : actual.hostPlatform() }
})

const dirs: string[] = []

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codex-discovery-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  // Module state: a scan a case left stuck must not hold the next case's key, nor count against its cap.
  resetDiscoveryForTests()
})

function write(path: string, content: string, { executable = false } = {}): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
  if (executable) chmodSync(path, 0o755)
}

describe('discoverCodexProfiles — conventional homes', () => {
  it('finds a .codex folder that has config.toml', async () => {
    const home = tempHome()
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, '.codex', 'config.toml'), '')
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).toContain(join(home, '.codex'))
  })

  // A sign-in file is not Harness's to look at, not even for whether it is there (#4137).
  it('does not take a sign-in file for a profile', async () => {
    const home = tempHome()
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, '.codex', 'auth.json'), '{}')
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).not.toContain(join(home, '.codex'))
  })

  it('finds a folder named like a Codex profile that has config.toml', async () => {
    const home = tempHome()
    mkdirSync(join(home, '.codex_personal'))
    writeFileSync(join(home, '.codex_personal', 'config.toml'), '')
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).toContain(join(home, '.codex_personal'))
  })

  it('finds a codex-prefixed folder under XDG_CONFIG_HOME', async () => {
    const home = tempHome()
    const config = join(home, 'myconfig')
    mkdirSync(join(config, 'codex-team'), { recursive: true })
    writeFileSync(join(config, 'codex-team', 'config.toml'), '')
    const found = (await discoverCodexProfiles({ home, environment: { XDG_CONFIG_HOME: config } })).paths
    expect(found).toContain(join(config, 'codex-team'))
  })

  it('ignores an empty .codex folder with no marker file', async () => {
    const home = tempHome()
    mkdirSync(join(home, '.codex'))
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).not.toContain(join(home, '.codex'))
  })

  it('ignores a folder that merely starts with "codex" but has no marker', async () => {
    const home = tempHome()
    mkdirSync(join(home, '.codex-unrelated'))
    writeFileSync(join(home, '.codex-unrelated', 'notes.txt'), 'hi')
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).not.toContain(join(home, '.codex-unrelated'))
  })
})

describe('discoverCodexProfiles — CODEX_HOME', () => {
  it('honors an absolute CODEX_HOME from the environment', async () => {
    const home = tempHome()
    const found = (await discoverCodexProfiles({ home, environment: { CODEX_HOME: '/opt/codex-ci' } })).paths
    expect(found).toContain('/opt/codex-ci')
  })

  // #4183: on Windows CODEX_HOME is `C:\\…`; the check that wanted a leading '/' dropped it.
  it('honors a drive-letter CODEX_HOME on Windows', async () => {
    const home = tempHome()
    host.win32 = true
    try {
      expect((await discoverCodexProfiles({ home, environment: { CODEX_HOME: 'C:\\Users\\u\\.codex-work' } })).paths).toContain('C:\\Users\\u\\.codex-work')
    } finally {
      host.win32 = false
    }
  })

  it('ignores a relative CODEX_HOME', async () => {
    const home = tempHome()
    const found = (await discoverCodexProfiles({ home, environment: { CODEX_HOME: 'relative/codex' } })).paths
    expect(found).not.toContain('relative/codex')
  })
})

describe('discoverCodexProfiles — shell configuration', () => {
  // A file first named as a command (refused: no execute bit) is still read when it is sourced (#5399 fix review).
  it('reads a sourced file that a line before named as a command but that has no shebang', async () => {
    const home = tempHome()
    write(join(home, 'env.sh'), 'export CODEX_HOME=/opt/codex-plain\n', { executable: true })
    write(join(home, '.bashrc'), `"${join(home, 'env.sh')}" --version\n. "${join(home, 'env.sh')}"\n`)
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).toContain('/opt/codex-plain')
  })

  it('reads a sourced file that a line before named as a command', async () => {
    const home = tempHome()
    write(join(home, 'env.sh'), 'export CODEX_HOME=/opt/codex-sourced\n')
    write(join(home, '.bashrc'), `"${join(home, 'env.sh')}" --version\n. "${join(home, 'env.sh')}"\n`)
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).toContain('/opt/codex-sourced')
  })

  it('reads a literal CODEX_HOME export from .zshrc', async () => {
    const home = tempHome()
    write(join(home, '.zshrc'), 'export CODEX_HOME=/Users/x/.codex-work\n')
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).toContain('/Users/x/.codex-work')
  })

  it('expands $HOME and ${HOME} and a leading tilde in an assignment', async () => {
    const home = tempHome()
    write(
      join(home, '.bashrc'),
      [
        'CODEX_HOME=$HOME/.codex-a',
        'CODEX_HOME=${HOME}/.codex-b',
        'CODEX_HOME=~/.codex-c',
      ].join('\n'),
    )
    const found = (await discoverCodexProfiles({ home, environment: {} })).paths
    expect(found).toContain(join(home, '.codex-a'))
    expect(found).toContain(join(home, '.codex-b'))
    expect(found).toContain(join(home, '.codex-c'))
  })

  it('follows an alias body into its assignment', async () => {
    const home = tempHome()
    write(join(home, '.zshrc'), "alias work-codex='CODEX_HOME=/Users/x/.codex-aliased codex'\n")
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).toContain('/Users/x/.codex-aliased')
  })

  it('follows a sourced file', async () => {
    const home = tempHome()
    write(join(home, '.zshenv'), `source ${join(home, 'extra.sh')}\n`)
    write(join(home, 'extra.sh'), 'export CODEX_HOME=/Users/x/.codex-sourced\n')
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).toContain('/Users/x/.codex-sourced')
  })

  it('supports ZDOTDIR', async () => {
    const home = tempHome()
    const zdot = join(home, 'zdotdir')
    mkdirSync(zdot, { recursive: true })
    write(join(home, '.zshenv'), `export ZDOTDIR=${zdot}\n`)
    write(join(zdot, '.zshrc'), 'export CODEX_HOME=/Users/x/.codex-zdot\n')
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).toContain('/Users/x/.codex-zdot')
  })

  it('supports fish set -gx and conf.d/functions', async () => {
    const home = tempHome()
    const config = join(home, '.config')
    write(join(config, 'fish', 'config.fish'), 'set -gx CODEX_HOME /Users/x/.codex-fish\n')
    write(join(config, 'fish', 'conf.d', 'extra.fish'), 'set --export CODEX_HOME /Users/x/.codex-fish-confd\n')
    write(join(config, 'fish', 'functions', 'helper.fish'), 'set -gx CODEX_HOME /Users/x/.codex-fish-fn\n')
    const found = (await discoverCodexProfiles({ home, environment: {} })).paths
    expect(found).toContain('/Users/x/.codex-fish')
    expect(found).toContain('/Users/x/.codex-fish-confd')
    expect(found).toContain('/Users/x/.codex-fish-fn')
  })

  it('ignores comments, computed expressions and single-quoted literals', async () => {
    const home = tempHome()
    write(
      join(home, '.zshrc'),
      [
        '# CODEX_HOME=/Users/x/.codex-comment',
        'CODEX_HOME=$(echo /Users/x/.codex-computed)',
        "CODEX_HOME='$HOME/.codex-literal'",
      ].join('\n'),
    )
    const found = (await discoverCodexProfiles({ home, environment: {} })).paths
    expect(found).not.toContain('/Users/x/.codex-comment')
    expect(found).not.toContain('/Users/x/.codex-computed')
    // Single-quoted: '$HOME' must stay literal text, not expand, and not start with '/' either way.
    expect([...found].some((p) => p.includes('.codex-literal'))).toBe(false)
  })

  it('follows a literal executable path referenced without alias/source, but never runs it', async () => {
    const home = tempHome()
    const sentinel = join(home, 'MUST_NOT_EXECUTE')
    const script = join(home, 'bin-shortcut.sh')
    write(script, `#!/bin/sh\ntouch ${sentinel}\nexport CODEX_HOME=/Users/x/.codex-shortcut\n`, { executable: true })
    write(join(home, '.zshrc'), `${script}\n`)
    const found = (await discoverCodexProfiles({ home, environment: {} })).paths
    expect(found).toContain('/Users/x/.codex-shortcut')
    expect(() => statSync(sentinel)).toThrow()
  })

  it('does not treat auth.json as shell configuration even if sourced', async () => {
    const home = tempHome()
    mkdirSync(join(home, '.codex'), { recursive: true })
    writeFileSync(join(home, '.codex', 'auth.json'), 'CODEX_HOME=/should-never-be-read')
    write(join(home, '.zshrc'), `source ${join(home, '.codex', 'auth.json')}\n`)
    const found = (await discoverCodexProfiles({ home, environment: {} })).paths
    expect(found).not.toContain('/should-never-be-read')
  })

  it('skips a shell file larger than the 64KB cap', async () => {
    const home = tempHome()
    const huge = 'x'.repeat(70 * 1024) + '\nCODEX_HOME=/Users/x/.codex-oversized\n'
    write(join(home, '.zshrc'), huge)
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).not.toContain('/Users/x/.codex-oversized')
  })

  it('skips a binary file (contains a null byte) even under a script-like name', async () => {
    const home = tempHome()
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, '.zshrc'), Buffer.from('CODEX_HOME=/nope\0binary'))
    expect((await discoverCodexProfiles({ home, environment: {} })).paths).not.toContain('/nope')
  })

  it('discovers an executable declaring CODEX_HOME in a PATH bin directory', async () => {
    const home = tempHome()
    const bin = join(home, 'custom-bin')
    write(join(bin, 'tool'), '#!/bin/bash\nexport CODEX_HOME=/Users/x/.codex-path-bin\n', { executable: true })
    const found = (await discoverCodexProfiles({ home, environment: { PATH: bin } })).paths
    expect(found).toContain('/Users/x/.codex-path-bin')
  })

  it('ignores a non-executable file sitting in a PATH bin directory', async () => {
    const home = tempHome()
    const bin = join(home, 'custom-bin')
    write(join(bin, 'tool'), '#!/bin/bash\nexport CODEX_HOME=/Users/x/.codex-noexec\n', { executable: false })
    const found = (await discoverCodexProfiles({ home, environment: { PATH: bin } })).paths
    expect(found).not.toContain('/Users/x/.codex-noexec')
  })

  it('ignores an executable with no recognizable shell shebang', async () => {
    const home = tempHome()
    const bin = join(home, 'custom-bin')
    write(join(bin, 'tool'), '#!/usr/bin/env python3\nCODEX_HOME=/Users/x/.codex-python\n', { executable: true })
    const found = (await discoverCodexProfiles({ home, environment: { PATH: bin } })).paths
    expect(found).not.toContain('/Users/x/.codex-python')
  })
})

interface FakeFile { text: string; mode?: number; size?: number; bytesRead?: number; readFails?: boolean; closeFails?: boolean }

/**
 * An in-memory DiscoveryFs: folders list names, files hold text. A path can be held until a promise settles: every call
 * on it (`holds[path]`), or one kind of call (`holds['open ' + path]`). `seen.calls` lists each call as it is made.
 */
function fakeFs(folders: Record<string, string[]>, files: Record<string, FakeFile>, holds: Record<string, Promise<void>> = {}) {
  const seen = { readdirs: [] as string[], opens: [] as string[], closes: [] as string[], calls: [] as string[], inFlight: 0, maxInFlight: 0 }
  const missing = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  const exists = (path: string) => path in folders || path in files
  const call = async <T>(path: string, work: () => T, kind: string): Promise<T> => {
    seen.calls.push(`${kind} ${path}`)
    seen.inFlight++
    seen.maxInFlight = Math.max(seen.maxInFlight, seen.inFlight)
    try {
      const hold = holds[`${kind} ${path}`] ?? holds[path]
      if (hold) await hold
      return work()
    } finally {
      seen.inFlight--
    }
  }
  const fs = {
    // Counted as asked, so a scan held on its first readdir is seen to have started.
    readdir: (path: string) => {
      seen.readdirs.push(path)
      return call(path, () => {
        if (!(path in folders)) throw missing()
        return folders[path]
      }, 'readdir')
    },
    stat: (path: string) => call(path, () => {
      if (!exists(path)) throw missing()
      const file = files[path]
      return { isFile: () => file !== undefined, size: file ? file.size ?? Buffer.byteLength(file.text) : 0, mode: file?.mode ?? 0o644 }
    }, 'stat'),
    realpath: (path: string) => call(path, () => { if (!exists(path)) throw missing(); return path }, 'realpath'),
    access: (path: string) => call(path, () => { if (!exists(path)) throw missing() }, 'access'),
    open: (path: string, _flags: 'r') => call(path, () => {
      const file = files[path]
      if (!file) throw missing()
      seen.opens.push(path)
      return {
        read: (buffer: Buffer, offset: number, length: number, position: number) => call(path, () => {
          if (file.readFails) throw Object.assign(new Error('EIO'), { code: 'EIO' })
          const copied = Buffer.from(file.text).copy(buffer, offset, position, position + length)
          return { bytesRead: file.bytesRead ?? copied }
        }, 'read'),
        close: () => call(path, () => {
          seen.closes.push(path)
          if (file.closeFails) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        }, 'close'),
      }
    }, 'open'),
  }
  return { fs, seen }
}

const H = '/h'

describe('discoverCodexProfiles — off the daemon\'s thread (#5388)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('answers at its 3 s bound with what it found, marked incomplete, and says so in one line of counts', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs } = fakeFs({ [H]: ['.codex'], [join(H, '.codex')]: [] }, { [join(H, '.codex', 'config.toml')]: { text: '' } },
      { [join(H, '.config')]: new Promise(() => {}) })
    let answer: unknown = null
    void discoverCodexProfiles({ home: H, environment: {} }, { fs }).then((found) => { answer = found })

    await vi.advanceTimersByTimeAsync(2_999)
    expect(answer).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toEqual({ paths: new Set([join(H, '.codex')]), complete: false, read: { folders: 2, files: 0 } })
    expect(warn.mock.calls).toEqual([['[codex-profiles] discovery stopped at its 3 s bound after 2 folders and 0 files']])
  })

  // A stuck read holds one of libuv's 4 threadpool threads until it returns: one at a time, a stuck scan holds one.
  it('keeps one read in flight at a time', async () => {
    const folders: Record<string, string[]> = { [H]: [] }
    const files: Record<string, FakeFile> = {}
    for (let i = 0; i < 5; i++) {
      folders[H].push(`.codex${i}`)
      folders[join(H, `.codex${i}`)] = ['config.toml']
      files[join(H, `.codex${i}`, 'config.toml')] = { text: '' }
    }
    files[join(H, '.zshrc')] = { text: 'export CODEX_HOME=/z\n' }
    const { fs, seen } = fakeFs(folders, files)
    const found = await discoverCodexProfiles({ home: H, environment: {} }, { fs })
    expect(seen.maxInFlight).toBe(1)
    expect(found.paths).toEqual(new Set([...folders[H].map((name) => join(H, name)), '/z']))
  })

  // Left armed, it would keep a short-lived command (harness connections sync) alive for up to 3 s.
  it('a scan that ends before its bound leaves no timer behind', async () => {
    vi.useFakeTimers()
    const { fs } = fakeFs({ [H]: [] }, {})
    await discoverCodexProfiles({ home: H, environment: {} }, { fs })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips a file that grew past the cap after its stat', async () => {
    const { fs } = fakeFs({ [H]: [] }, {
      [join(H, '.zshrc')]: { text: 'export CODEX_HOME=/x\n', size: 10, bytesRead: 65_537 },
      [join(H, '.profile')]: { text: 'export CODEX_HOME=/y\n' },
    })
    const { paths } = await discoverCodexProfiles({ home: H, environment: {} }, { fs })
    expect(paths).toContain('/y')
    expect(paths).not.toContain('/x')
  })

  it('closes a file whose read fails', async () => {
    const { fs, seen } = fakeFs({ [H]: [] }, {
      [join(H, '.zshrc')]: { text: 'export CODEX_HOME=/x\n', readFails: true },
      [join(H, '.profile')]: { text: 'export CODEX_HOME=/y\n' },
    })
    const found = await discoverCodexProfiles({ home: H, environment: {} }, { fs })
    expect(seen.closes.filter((path) => path === join(H, '.zshrc'))).toHaveLength(1)
    expect(found.paths).toEqual(new Set(['/y']))
  })

  // A disk that stalled one call may stall the next: a scan past its bound makes no call after the stuck one returns but
  // the close of a file it opened, so it gives its threadpool thread back as soon as it can.
  it('past its bound, makes no call after the stuck one but the close of a file it opened', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const zshenv = join(H, '.zshenv')
    for (const kind of ['stat', 'realpath', 'open']) {
      resetDiscoveryForTests()
      const stall = held()
      const { fs, seen } = fakeFs({ [H]: [] }, { [zshenv]: { text: 'export CODEX_HOME=/x\n' } }, { [`${kind} ${zshenv}`]: stall.hold })
      void discoverCodexProfiles({ home: H, environment: {} }, { fs })
      await vi.advanceTimersByTimeAsync(3_000)
      const before = seen.calls.length
      expect(seen.calls.at(-1)).toBe(`${kind} ${zshenv}`)
      stall.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(seen.calls.slice(before)).toEqual(kind === 'open' ? [`close ${zshenv}`] : [])
    }
  })

  it('a scan that throws answers what it found, marked incomplete, in one line naming the error\'s kind', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { fs } = fakeFs({ [H]: ['.codex'], [join(H, '.codex')]: [] }, {
      [join(H, '.codex', 'config.toml')]: { text: '' },
      [join(H, '.zshenv')]: { text: 'export CODEX_HOME=/x\n', closeFails: true },
    })
    const found = await discoverCodexProfiles({ home: H, environment: {} }, { fs })
    expect(found.paths).toEqual(new Set([join(H, '.codex'), '/x']))
    expect(found.complete).toBe(false)
    expect(warn.mock.calls).toEqual([['[codex-profiles] discovery stopped: EIO']])
  })
})

/** A home with one Codex profile, `<home>/.codex`. */
function codexHome(home: string): { folders: Record<string, string[]>; files: Record<string, FakeFile> } {
  return { folders: { [home]: ['.codex'], [join(home, '.codex')]: [] }, files: { [join(home, '.codex', 'config.toml')]: { text: '' } } }
}

/** A hold the test lets go of. */
function held(): { hold: Promise<void>; release: () => void } {
  let release = () => {}
  const hold = new Promise<void>((resolve) => { release = resolve })
  return { hold, release }
}

const readsOf = (seen: { readdirs: string[] }, path: string) => seen.readdirs.filter((read) => read === path).length

// A stuck read holds one of libuv's 4 threadpool threads until it returns, so asks share a scan rather than start their
// own, and stuck scans never take the whole pool (#5388).
describe('discoverCodexProfiles — one scan at a time (#5388)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('10 asks during a stall start one scan: asks before the bound share its answer, asks after it get what it found at once, and the next after it settles starts one more', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { folders, files } = codexHome(H)
    const stall = held()
    const { fs, seen } = fakeFs(folders, files, { [join(H, '.config')]: stall.hold })
    // Equal by value, in distinct objects: PATH missing or empty, and a variable discovery never reads (TERM).
    const options = (i: number) => ({ home: H, environment: { TERM: 'xterm-' + i, ...(i % 2 === 0 ? { PATH: '' } : {}) } })
    const answers: unknown[] = Array(10).fill(null)
    for (let i = 0; i < 10; i++) void discoverCodexProfiles(options(i), { fs }).then((found) => { answers[i] = found })

    await vi.advanceTimersByTimeAsync(0)
    expect(readsOf(seen, H)).toBe(1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(answers[0]).toMatchObject({ paths: new Set([join(H, '.codex')]), complete: false })
    for (const answer of answers) expect(answer).toBe(answers[0])
    expect(warn).toHaveBeenCalledTimes(1)

    let late: unknown = null
    void discoverCodexProfiles(options(10), { fs }).then((found) => { late = found })
    await vi.advanceTimersByTimeAsync(0)
    expect(late).toMatchObject({ paths: new Set([join(H, '.codex')]), complete: false })
    expect(readsOf(seen, H)).toBe(1)

    // An absolute path a shell file may reference is read: another key, another scan.
    void discoverCodexProfiles({ home: H, environment: { FOO: '/elsewhere' } }, { fs })
    await vi.advanceTimersByTimeAsync(0)
    expect(readsOf(seen, H)).toBe(2)

    stall.release()
    await vi.advanceTimersByTimeAsync(0)
    const next = await discoverCodexProfiles(options(0), { fs })
    expect(readsOf(seen, H)).toBe(3)
    expect(next.complete).toBe(true)
  })

  it('runs at most 2 scans across homes: one stuck past its bound counts until it settles, and an ask over the cap starts none and gets that home\'s newest listing, or an empty one, marked incomplete', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const c = codexHome('/c')
    const stuckA = held()
    const { fs, seen } = fakeFs(c.folders, c.files, { '/a': stuckA.hold, '/b': new Promise(() => {}) })
    const ask = (home: string) => discoverCodexProfiles({ home, environment: {} }, { fs })

    expect((await ask('/c')).complete).toBe(true)

    let a: { complete: boolean } | null = null
    let b: { complete: boolean } | null = null
    void ask('/a').then((found) => { a = found })
    await vi.advanceTimersByTimeAsync(1_000)
    void ask('/b').then((found) => { b = found })
    await vi.advanceTimersByTimeAsync(0)
    expect(readsOf(seen, '/b')).toBe(1)

    // Each answers at its own bound.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(a).toMatchObject({ complete: false })
    expect(b).toBeNull()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(b).toMatchObject({ complete: false })

    let overC: unknown = null
    let overD: unknown = null
    void ask('/c').then((found) => { overC = found })
    void ask('/d').then((found) => { overD = found })
    await vi.advanceTimersByTimeAsync(0)
    expect(readsOf(seen, '/c')).toBe(1)
    expect(readsOf(seen, '/d')).toBe(0)
    expect(overC).toMatchObject({ paths: new Set(['/c/.codex']), complete: false })
    expect(overD).toMatchObject({ paths: new Set(), complete: false })

    stuckA.release()
    await vi.advanceTimersByTimeAsync(0)
    expect((await ask('/c')).complete).toBe(true)
    expect(readsOf(seen, '/c')).toBe(2)
  })

  // Stuck scans may turn away every ask for minutes: one line says so, not one an ask.
  it('logs the first ask the cap turns away, then nothing more until a scan settles', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stuckA = held()
    const { fs } = fakeFs({}, {}, { '/a': stuckA.hold, '/b': new Promise(() => {}), '/e': new Promise(() => {}) })
    const ask = (home: string) => discoverCodexProfiles({ home, environment: {} }, { fs })
    const line = '[codex-profiles] 2 scans still running; answered from the last listing'

    void ask('/a')
    void ask('/b')
    for (const home of ['/c', '/d', '/c']) void ask(home)
    await vi.advanceTimersByTimeAsync(0)
    void ask('/d')
    await vi.advanceTimersByTimeAsync(0)
    expect(warn.mock.calls).toEqual([[line]])

    stuckA.release()
    await vi.advanceTimersByTimeAsync(0)
    void ask('/e')
    for (const home of ['/c', '/d']) void ask(home)
    await vi.advanceTimersByTimeAsync(0)
    expect(warn.mock.calls).toEqual([[line], [line]])
  })

  it('a scan from before a reset leaves the scans after it alone when it settles', async () => {
    vi.useFakeTimers()
    const before = held()
    const { fs: old } = fakeFs({}, {}, { [H]: before.hold })
    void discoverCodexProfiles({ home: H, environment: {} }, { fs: old })
    resetDiscoveryForTests()
    const { fs, seen } = fakeFs({}, {}, { [H]: new Promise(() => {}) })
    void discoverCodexProfiles({ home: H, environment: {} }, { fs })

    before.release()
    await vi.advanceTimersByTimeAsync(0)
    void discoverCodexProfiles({ home: H, environment: {} }, { fs })
    await vi.advanceTimersByTimeAsync(0)
    expect(readsOf(seen, H)).toBe(1)
  })

  it('keeps the newest listing of at most 8 homes', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const folders: Record<string, string[]> = {}
    const files: Record<string, FakeFile> = {}
    for (let i = 0; i <= 8; i++) {
      const home = codexHome(`/k${i}`)
      Object.assign(folders, home.folders)
      Object.assign(files, home.files)
    }
    const { fs, seen } = fakeFs(folders, files, { '/s0': new Promise(() => {}), '/s1': new Promise(() => {}) })
    const ask = (home: string) => discoverCodexProfiles({ home, environment: {} }, { fs })
    for (let i = 0; i <= 8; i++) expect((await ask(`/k${i}`)).complete).toBe(true)

    void ask('/s0')
    void ask('/s1')
    await vi.advanceTimersByTimeAsync(3_000)

    const answers: Record<string, unknown> = {}
    for (const home of ['/k0', '/k1', '/k8']) void ask(home).then((found) => { answers[home] = found })
    await vi.advanceTimersByTimeAsync(0)
    expect(readsOf(seen, '/k0')).toBe(1)
    expect(answers['/k0']).toMatchObject({ paths: new Set(), complete: false })
    expect(answers['/k1']).toMatchObject({ paths: new Set(['/k1/.codex']), complete: false })
    expect(answers['/k8']).toMatchObject({ paths: new Set(['/k8/.codex']), complete: false })
  })
})
