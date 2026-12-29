import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAUNCHER_UNSET_LINE, NODE_START_VARIABLES, isOwnHarnessLauncher, isOwnHnLauncher, ownedBinEntries } from './launchers.js'
import { directorySyncSupported } from './secureState.js'

// Pass-through, recording each path written to by name, each flush (by the path its descriptor was opened on), each
// rename's target and each link.
const disk = vi.hoisted(() => ({ events: [] as string[], opened: new Map<number, string>() }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...args)
      disk.opened.set(fd, String(args[0]))
      return fd
    },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (typeof args[0] !== 'number') disk.events.push(`write ${String(args[0])}`)
      return actual.writeFileSync(...args)
    },
    fsyncSync: (fd: number) => { disk.events.push(`fsync ${disk.opened.get(fd)}`); return actual.fsyncSync(fd) },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { disk.events.push(`rename ${String(args[1])}`); return actual.renameSync(...args) },
    linkSync: (...args: Parameters<typeof actual.linkSync>) => { disk.events.push(`link ${String(args[0])} ${String(args[1])}`); return actual.linkSync(...args) },
  }
})

const cli = '/Users/u/.harness/cli/cli.js'

describe('isOwnHarnessLauncher', () => {
  it('knows the three shapes that shipped', () => {
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec '/n/node' '${cli}' "$@"\n`, cli)).toBe(true)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec "/n/node" "${cli}" "$@"\n`, cli)).toBe(true)
    expect(isOwnHarnessLauncher(`#!/bin/sh\n# pinned\nADAPTER_UPDATE_DISABLE=true; export ADAPTER_UPDATE_DISABLE\nexec "/n/node" "${cli}" "$@"\n`, cli)).toBe(true)
  })

  it('knows each of them with the line that starts Node on its own settings', () => {
    expect(isOwnHarnessLauncher(`#!/bin/sh\n${LAUNCHER_UNSET_LINE}\nexec '/n/node' '${cli}' "$@"\n`, cli)).toBe(true)
    expect(isOwnHarnessLauncher(`#!/bin/sh\n${LAUNCHER_UNSET_LINE}\nexec "/n/node" "${cli}" "$@"\n`, cli)).toBe(true)
    expect(isOwnHarnessLauncher(`#!/bin/sh\n# pinned\nADAPTER_UPDATE_DISABLE=true\nexport ADAPTER_UPDATE_DISABLE\n${LAUNCHER_UNSET_LINE}\nexec "/n/node" "${cli}" "$@"\n`, cli)).toBe(true)
  })

  it('is not somebody else\'s harness', () => {
    expect(isOwnHarnessLauncher('#!/bin/sh\nexec /opt/other/harness "$@"\n', cli)).toBe(false)
    expect(isOwnHarnessLauncher('#!/bin/sh\necho hi\n', cli)).toBe(false)
  })

  it('refuses look-alikes: another cli.js, a longer path, lines after the exec, extra work before it', () => {
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec '/n/node' '/elsewhere/cli.js' "$@"\n`, cli)).toBe(false)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec '/n/node' '/x${cli}' "$@"\n`, cli)).toBe(false)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec '/n/node' '${cli}.old' "$@"\n`, cli)).toBe(false)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec '/n/node' '${cli}' "$@"\necho done\n`, cli)).toBe(false)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nrm -rf "$HOME/x"\nexec '/n/node' '${cli}' "$@"\n`, cli)).toBe(false)
    expect(isOwnHarnessLauncher(`#!/bin/sh\n# note ${cli}\nexec /opt/other "$@"\n`, cli)).toBe(false)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec '/n/node' '${cli}' --flag "$@"\n`, cli)).toBe(false)
  })
})

describe('isOwnHnLauncher', () => {
  it('is only the exact delegation the installer writes', () => {
    expect(isOwnHnLauncher(`#!/bin/sh\nexec '/u/.local/bin/harness' tui "$@"\n`, '/u/.local/bin/harness')).toBe(true)
    expect(isOwnHnLauncher(`#!/bin/sh\nexec '/u/.local/bin/harness' tui "$@"\necho\n`, '/u/.local/bin/harness')).toBe(false)
  })
})

describe('ownedBinEntries', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

  it('lists harness, hn and the managed tmux link, and nothing else in the folder', () => {
    const home = mkdtempSync(join(tmpdir(), 'owned-bin-'))
    dirs.push(home)
    const bin = join(home, '.local', 'bin')
    const root = join(home, '.harness')
    const cliJs = join(root, 'cli', 'cli.js')
    mkdirSync(bin, { recursive: true })
    mkdirSync(join(root, 'runtime', 'tmux-3.7c', 'bin'), { recursive: true })
    writeFileSync(join(bin, 'harness'), `#!/bin/sh\nexec '/n/node' '${cliJs}' "$@"\n`)
    writeFileSync(join(bin, 'hn'), `#!/bin/sh\nexec '${join(bin, 'harness')}' tui "$@"\n`)
    symlinkSync(join(root, 'runtime', 'tmux-3.7c', 'bin', 'tmux'), join(bin, 'tmux'))
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\n')
    expect(ownedBinEntries(bin, cliJs, root)).toEqual([join(bin, 'harness'), join(bin, 'hn'), join(bin, 'tmux')])
  })

  it('leaves a tmux link to another tmux, and a harness that runs another bundle', () => {
    const home = mkdtempSync(join(tmpdir(), 'owned-bin-'))
    dirs.push(home)
    const bin = join(home, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    symlinkSync('/opt/homebrew/bin/tmux', join(bin, 'tmux'))
    writeFileSync(join(bin, 'harness'), `#!/bin/sh\nexec '/n/node' '/elsewhere/cli.js' "$@"\n`)
    expect(ownedBinEntries(bin, join(home, '.harness', 'cli', 'cli.js'), join(home, '.harness'))).toEqual([])
  })

  it('leaves a user wrapper that runs node on another cli.js, or has lines after the exec', () => {
    const home = mkdtempSync(join(tmpdir(), 'owned-bin-'))
    dirs.push(home)
    const bin = join(home, '.local', 'bin')
    const cliJs = join(home, '.harness', 'cli', 'cli.js')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'harness'), `#!/bin/sh\nexec node '/work/mine/cli.js' "$@"\n`)
    writeFileSync(join(bin, 'hn'), `#!/bin/sh\nexec '${join(bin, 'harness')}' tui "$@"\necho bye\n`)
    expect(ownedBinEntries(bin, cliJs, join(home, '.harness'))).toEqual([])
    writeFileSync(join(bin, 'harness'), `#!/bin/sh\nexec '/n/node' '${cliJs}' "$@"\necho after\n`)
    expect(ownedBinEntries(bin, cliJs, join(home, '.harness'))).toEqual([])
  })

  it('leaves a tmux link outside the runtime, a relative one escaping with .., and a dangling one outside it', () => {
    const home = mkdtempSync(join(tmpdir(), 'owned-bin-'))
    dirs.push(home)
    const bin = join(home, '.local', 'bin')
    const root = join(home, '.harness')
    mkdirSync(bin, { recursive: true })
    mkdirSync(join(root, 'runtime'), { recursive: true })
    const tmux = join(bin, 'tmux')
    symlinkSync(join(home, 'mine', 'tmux'), tmux)
    expect(ownedBinEntries(bin, join(root, 'cli', 'cli.js'), root)).toEqual([])
    unlinkSync(tmux)
    symlinkSync('../../.harness/runtime/../../mine/tmux', tmux)
    expect(ownedBinEntries(bin, join(root, 'cli', 'cli.js'), root)).toEqual([])
    unlinkSync(tmux)
    symlinkSync('../../.harness/runtime/tmux-3.7c/../../../elsewhere', tmux)
    expect(ownedBinEntries(bin, join(root, 'cli', 'cli.js'), root)).toEqual([])
    unlinkSync(tmux)
    symlinkSync(join(home, 'gone', 'tmux'), tmux)
    expect(ownedBinEntries(bin, join(root, 'cli', 'cli.js'), root)).toEqual([])
    unlinkSync(tmux)
    // the runtime folder itself is not a tmux the installer linked
    symlinkSync(join(root, 'runtime'), tmux)
    expect(ownedBinEntries(bin, join(root, 'cli', 'cli.js'), root)).toEqual([])
    unlinkSync(tmux)
    symlinkSync(join(root, 'runtime', 'tmux-3.7c', 'bin', 'tmux'), tmux)
    expect(ownedBinEntries(bin, join(root, 'cli', 'cli.js'), root)).toEqual([tmux])
  })

  it('knows the hn that shipped from #365 to #500, and refuses it with other bytes', () => {
    const home = mkdtempSync(join(tmpdir(), 'owned-bin-'))
    dirs.push(home)
    const bin = join(home, '.local', 'bin')
    const cliJs = join(home, '.harness', 'cli', 'cli.js')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'hn'), `#!/bin/sh\nexec '/n/node' '${cliJs}' tui "$@"\n`)
    expect(ownedBinEntries(bin, cliJs, join(home, '.harness'))).toEqual([join(bin, 'hn')])
    writeFileSync(join(bin, 'hn'), `#!/bin/sh\nexec '/n/node' '/mine/cli.js' tui "$@"\n`)
    expect(ownedBinEntries(bin, cliJs, join(home, '.harness'))).toEqual([])
    writeFileSync(join(bin, 'hn'), `#!/bin/sh\nexec '/n/node' '${cliJs}' tui "$@"\necho x\n`)
    expect(ownedBinEntries(bin, cliJs, join(home, '.harness'))).toEqual([])
  })

  it('leaves a symlinked harness or hn alone', () => {
    const home = mkdtempSync(join(tmpdir(), 'owned-bin-'))
    dirs.push(home)
    const bin = join(home, '.local', 'bin')
    const cliJs = join(home, '.harness', 'cli', 'cli.js')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(home, 'real'), `#!/bin/sh\nexec '/n/node' '${cliJs}' "$@"\n`)
    symlinkSync(join(home, 'real'), join(bin, 'harness'))
    symlinkSync(join(home, 'real'), join(bin, 'hn'))
    expect(ownedBinEntries(bin, cliJs, join(home, '.harness'))).toEqual([])
  })
})

describe('isOwnHarnessLauncher shapes', () => {
  it('takes bare node, and paths with spaces or quotes in either style', () => {
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec node "${cli}" "$@"\n`, cli)).toBe(true)
    const odd = "/Users/o'b rien/.harness/cli/cli.js"
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec '/a b/node' '/Users/o'\\''b rien/.harness/cli/cli.js' "$@"\n`, odd)).toBe(true)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec "/a b/n'ode" "${odd}" "$@"\n`, odd)).toBe(true)
    const spaced = '/Users/a b/.harness/cli/cli.js'
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec "/a b/node" "${spaced}" "$@"\n`, spaced)).toBe(true)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec '/a b/node' '${spaced}' "$@"\n`, spaced)).toBe(true)
  })

  it('refuses an expanding node word and CRLF files', () => {
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec "$(cmd)" "${cli}" "$@"\n`, cli)).toBe(false)
    expect(isOwnHarnessLauncher('#!/bin/sh\nexec "`cmd`" "' + cli + '" "$@"\n', cli)).toBe(false)
    expect(isOwnHarnessLauncher(`#!/bin/sh\nexec "\\x" "${cli}" "$@"\n`, cli)).toBe(false)
    expect(isOwnHarnessLauncher(`#!/bin/sh\r\nexec '/n/node' '${cli}' "$@"\r\n`, cli)).toBe(false)
  })
})

describe('the variables a launcher clears', () => {
  // harness.exe clears them on Windows (pty/src/command.rs): one list for every launcher.
  it('are the ones pty/src/command.rs clears', () => {
    const rust = readFileSync(join(process.cwd(), '..', 'pty', 'src', 'command.rs'), 'utf8')
    const list = /const NODE_START_VARIABLES: \[&str; \d+\] = \[([^\]]*)\]/.exec(rust)?.[1]
    expect([...(list ?? '').matchAll(/"([A-Za-z0-9_]+)"/g)].map(match => match[1])).toEqual(NODE_START_VARIABLES)
  })

  it('keep the three that add trust and load no code', () => {
    for (const kept of ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) expect(NODE_START_VARIABLES).not.toContain(kept)
    expect(LAUNCHER_UNSET_LINE).toBe(`unset ${NODE_START_VARIABLES.join(' ')}`)
  })
})

describe('the launchers, written whole', () => {
  let home: string, bin: string, cli: string, launcher: string
  let api: typeof import('./launchers.js')
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'sentinel-launchers-'))
    bin = join(home, 'bin')
    cli = join(home, 'cli', 'cli.js')
    launcher = join(bin, 'harness')
    mkdirSync(bin)
    mkdirSync(join(home, 'cli'))
    writeFileSync(cli, '// installed bundle')
    writeFileSync(launcher, `#!/bin/sh\nexec '/old/node' ${quote(cli)} "$@"\n`, { mode: 0o755 })
    vi.stubEnv('HARNESS_BIN_DIR', bin)
    vi.stubEnv('ADAPTER_CLI_DIR', join(home, 'cli'))
    vi.resetModules()
    api = await import('./launchers.js')
    disk.events = []
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  it('the harness launcher goes through a temporary file renamed onto it', () => {
    expect(api.ensureLauncher('/new/node')).toBe(true)
    expect(readFileSync(launcher, 'utf8')).toBe(`#!/bin/sh\n${LAUNCHER_UNSET_LINE}\nexec '/new/node' ${quote(cli)} "$@"\n`)
    expect(statSync(launcher).mode & 0o777).toBe(0o755)
    expect(disk.events).toContain(`rename ${launcher}`)
    expect(disk.events).not.toContain(`write ${launcher}`)
  })

  // An emptied launcher stops `harness` from starting until a reinstall; it is rewritten once a Node update.
  it('the harness launcher is flushed before it is renamed onto, and its folder after', () => {
    expect(api.ensureLauncher('/new/node')).toBe(true)
    const at = disk.events.indexOf(`rename ${launcher}`)
    expect(disk.events[at - 1]).toMatch(/^fsync .*\.tmp$/)
    expect(disk.events[at - 1]!.startsWith(`fsync ${launcher}.`)).toBe(true)
    if (directorySyncSupported()) expect(disk.events[at + 1]).toBe(`fsync ${bin}`)
  })

  it('says it repointed the launcher, naming neither its folder nor the Node: both are under the person\'s home', () => {
    const lines: string[] = []
    expect(api.ensureLauncher('/sentinel/node', (line) => lines.push(line))).toBe(true)
    expect(lines).toEqual(['  ✓ repointed bin/harness at the new Node'])
  })

  // A launcher an earlier release wrote gets the line at the master's next core start (nodeReferences.ts), its Node
  // unchanged.
  it.each([
    ['the public installer\'s', (node: string, cli: string) => `#!/bin/sh\n${node}exec '/n/node' ${quote(cli)} "$@"\n`],
    ['install-cli.sh\'s', (node: string, cli: string) => `#!/bin/sh\n${node}exec "/n/node" "${cli}" "$@"\n`],
    ['the pinned', (node: string, cli: string) => `#!/bin/sh\n# pinned\nADAPTER_UPDATE_DISABLE=true\nexport ADAPTER_UPDATE_DISABLE\n${node}exec "/n/node" "${cli}" "$@"\n`],
  ])('%s launcher, on its Node already, gains the line before its exec, once', (_shape, shape) => {
    writeFileSync(launcher, shape('', cli))
    const lines: string[] = []
    expect(api.ensureLauncher('/n/node', (line) => lines.push(line))).toBe(true)
    expect(readFileSync(launcher, 'utf8')).toBe(shape(`${LAUNCHER_UNSET_LINE}\n`, cli).replace(/^exec .*$/m, `exec '/n/node' ${quote(cli)} "$@"`))
    expect(lines).toEqual(['  ✓ updated bin/harness'])
    expect(api.ensureLauncher('/n/node')).toBe(false)
  })

  it('says it updated a launcher whose exec it kept, naming neither its folder nor the Node', () => {
    writeFileSync(launcher, `#!/bin/sh\nexec '/n/node' ${quote(cli)} "$@"\n`)
    const lines: string[] = []
    expect(api.ensureLauncher('/n/node', (line) => lines.push(line))).toBe(true)
    expect(lines).toEqual(['  ✓ updated bin/harness'])
  })

  it('a line an earlier list wrote is replaced, not kept beside the new one', () => {
    writeFileSync(launcher, `#!/bin/sh\nunset NODE_OPTIONS NODE_PATH\nexec '/n/node' ${quote(cli)} "$@"\n`)
    expect(api.ensureLauncher('/new/node')).toBe(true)
    expect(readFileSync(launcher, 'utf8')).toBe(`#!/bin/sh\n${LAUNCHER_UNSET_LINE}\nexec '/new/node' ${quote(cli)} "$@"\n`)
  })

  // Every installed CLI start (cli.ts): a launcher on a Node of its own, which ensureLauncher never repoints, gets it too.
  it.each([
    ['the public installer\'s', (line: string, cli: string) => `#!/bin/sh\n${line}exec '/usr/local/bin/node' ${quote(cli)} "$@"\n`],
    ['the first dev installer\'s', (line: string, cli: string) => `#!/bin/sh\n${line}exec node "${cli}" "$@"\n`],
    ['the pinned', (line: string, cli: string) => `#!/bin/sh\n# pinned\nADAPTER_UPDATE_DISABLE=true\nexport ADAPTER_UPDATE_DISABLE\n${line}exec "/n/node" "${cli}" "$@"\n`],
  ])('ensureLauncherLine gives %s launcher the line, its exec as it was, once', (_shape, shape) => {
    writeFileSync(launcher, shape('', cli))
    expect(api.ensureLauncherLine(cli)).toBe(true)
    expect(readFileSync(launcher, 'utf8')).toBe(shape(`${LAUNCHER_UNSET_LINE}\n`, cli))
    expect(statSync(launcher).mode & 0o777).toBe(0o755)
    expect(disk.events).toContain(`rename ${launcher}`)
    expect(api.ensureLauncherLine(cli)).toBe(false)
  })

  it('ensureLauncherLine leaves the launcher alone for a checkout, another bundle, or a link', () => {
    const two = `#!/bin/sh\nexec '/n/node' ${quote(cli)} "$@"\n`
    writeFileSync(launcher, two)
    const checkout = join(home, 'checkout.js')
    writeFileSync(checkout, '// a checkout\'s bundle')
    expect(api.ensureLauncherLine(checkout)).toBe(false)
    expect(readFileSync(launcher, 'utf8')).toBe(two)

    const other = `#!/bin/sh\nexec '/n/node' '/elsewhere/cli.js' "$@"\n`
    writeFileSync(launcher, other)
    expect(api.ensureLauncherLine(cli)).toBe(false)
    expect(readFileSync(launcher, 'utf8')).toBe(other)

    const target = join(home, 'own-harness')
    writeFileSync(target, two)
    unlinkSync(launcher)
    symlinkSync(target, launcher)
    expect(api.ensureLauncherLine(cli)).toBe(false)
    expect(readFileSync(target, 'utf8')).toBe(two)
  })

  it('a file at the harness launcher\'s old temporary name is left alone', () => {
    const old = `${launcher}.tmp-${process.pid}`
    writeFileSync(old, 'not this writer\'s')
    expect(api.ensureLauncher('/new/node')).toBe(true)
    expect(readFileSync(old, 'utf8')).toBe('not this writer\'s')
  })

  it('hn is flushed before it is published, and only where nothing is', () => {
    const hn = join(bin, 'hn')
    expect(api.ensureHnLauncher(cli)).toBe(true)
    expect(readFileSync(hn, 'utf8')).toBe(`#!/bin/sh\nexec ${quote(launcher)} tui "$@"\n`)
    expect(statSync(hn).mode & 0o777).toBe(0o755)
    const published = disk.events.findIndex(event => event.startsWith('link ') && event.endsWith(` ${hn}`))
    expect(published).toBeGreaterThan(0)
    const staged = disk.events[published]!.split(' ')[1]
    expect(disk.events.slice(0, published)).toContain(`fsync ${staged}`)
    writeFileSync(hn, 'the person\'s own hn')
    expect(api.ensureHnLauncher(cli)).toBe(false)
    expect(readFileSync(hn, 'utf8')).toBe('the person\'s own hn')
  })
})
