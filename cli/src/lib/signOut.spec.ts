import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { readZip } from '../testing/readZip.js'
import { AUTH_SESSION_FILE } from './authSession.js'
import { logsExportCommand } from './logsExportCommand.js'
import {
  ancestors, isDesktopApp, REMOVALS_FILE, removalLine, removeSignIn, SIGN_OUT_BUTTON_FLAG, signOutAsked, windowsProcessQuery, type Asker,
} from './signOut.js'
import { encodedCommandArgs, withPrelude } from './windows/powershell.js'

// Pass-through, so a case can see what Windows is asked with.
vi.mock('child_process', async original => {
  const actual = await original<typeof import('child_process')>()
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) }
})

// Pass-through, recording each path written to by name and each rename's target. `keep` names a file whose delete fails
// as a folder the person may not change makes it fail (EACCES).
const disk = vi.hoisted(() => ({ events: [] as string[], keep: null as string | null }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (typeof args[0] !== 'number') disk.events.push(`write ${String(args[0])}`)
      return actual.writeFileSync(...args)
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { disk.events.push(`rename ${String(args[1])}`); return actual.renameSync(...args) },
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      if (String(args[0]) === disk.keep) throw Object.assign(new Error(`EACCES: fixture, ${String(args[0])}`), { code: 'EACCES' })
      return actual.rmSync(...args)
    },
  }
})
afterEach(() => { disk.events = []; disk.keep = null })

// 10-27: a desktop test ran the real `harness logout` and signed the whole Mac out. Only a person asks.
describe('who asked for the sign-in to go', () => {
  const shell: Asker = { pid: 10, command: '-zsh' }
  const tester: Asker = { pid: 11, command: '/Users/me/flutter/bin/cache/artifacts/engine/darwin-x64/flutter_tester --run-forever' }
  const app: Asker = { pid: 12, command: '/Applications/Harness.app/Contents/MacOS/Harness' }
  const never = (): boolean => false

  // Review of #1866: on Windows the processes above come from PowerShell, which takes a while; a terminal or
  // the button's flag decides without them.
  it('reads the processes above only when a terminal or the flag does not decide', () => {
    const above = vi.fn((): Asker[] => [tester])
    expect(signOutAsked({ interactive: false, flags: [SIGN_OUT_BUTTON_FLAG], ancestors: above, isApp: never })).toBe('sign-out button')
    expect(signOutAsked({ interactive: true, flags: [], ancestors: above, isApp: never })).toBe('terminal')
    expect(above).not.toHaveBeenCalled()

    expect(signOutAsked({ interactive: false, flags: [], ancestors: above, isApp: never })).toBeNull()
    expect(above).toHaveBeenCalledTimes(1)
  })

  it('a terminal is a person', () => {
    expect(signOutAsked({ interactive: true, flags: [], ancestors: () => [shell], isApp: never })).toBe('terminal')
  })

  it("the desktop app's Sign out button says so", () => {
    expect(signOutAsked({ interactive: false, flags: [SIGN_OUT_BUTTON_FLAG], ancestors: () => [], isApp: never })).toBe('sign-out button')
  })

  it('an app from before the flag is known by its process, above the CLI or its launcher', () => {
    const isApp = (asker: Asker): boolean => isDesktopApp(asker, 'darwin')
    expect(signOutAsked({ interactive: false, flags: [], ancestors: () => [app], isApp })).toBe('desktop app')
    expect(signOutAsked({ interactive: false, flags: [], ancestors: () => [{ pid: 13, command: '/bin/sh /Users/me/.local/bin/harness logout' }, app], isApp })).toBe('desktop app')
  })

  it.runIf(process.platform === 'darwin')('by default, the app is known on this platform', () => {
    expect(signOutAsked({ interactive: false, flags: [], ancestors: () => [shell, app] })).toBe('desktop app')
    expect(signOutAsked({ interactive: false, flags: [], ancestors: () => [tester, shell] })).toBeNull()
  })

  it('a test, an agent or a script with no terminal and no flag is not', () => {
    const isApp = (asker: Asker): boolean => isDesktopApp(asker, 'darwin')
    expect(signOutAsked({ interactive: false, flags: ['--json'], ancestors: () => [tester, shell], isApp })).toBeNull()
  })

  it.each([
    ['darwin', '/Applications/Harness.app/Contents/MacOS/Harness', true],
    ['darwin', '/Users/me/build/Harness Dev.app/Contents/MacOS/Harness Dev', true],
    // After the move the bundle is Tim.app; its executable stays Contents/MacOS/Harness.
    ['darwin', '/Applications/Tim.app/Contents/MacOS/Harness', true],
    ['darwin', '/Users/me/Applications/Tim 2.app/Contents/MacOS/Harness', true],
    ['darwin', '/Applications/Timer.app/Contents/MacOS/Timer', false],
    ['darwin', '/Users/me/.local/bin/harness logout', false],
    ['win32', '"C:\\Program Files\\Harness\\harness-desktop.exe"', true],
    ['win32', 'C:\\Users\\me\\.harness\\bin\\harness.exe logout', false],
  ] as const)('on %s, %s is the desktop app: %s', (platform, command, expected) => {
    expect(isDesktopApp({ pid: 99_999_999, command }, platform)).toBe(expected)
  })
})

describe('the processes above, on Windows', () => {
  // Windows looks for a bare name in the folder `harness logout` runs in before PATH.
  it('are read by Windows PowerShell from System32, with the prelude every script here starts with', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    vi.stubEnv('SystemRoot', 'C:\\Windows')
    vi.mocked(execFileSync).mockReturnValueOnce('{"ParentProcessId":0,"CommandLine":"harness logout"}' as never)
    try {
      expect(ancestors(1)).toEqual([{ pid: process.ppid, command: 'harness logout' }])
      expect(execFileSync).toHaveBeenCalledWith('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        encodedCommandArgs(withPrelude(windowsProcessQuery(process.ppid))), expect.objectContaining({ timeout: 5_000, windowsHide: true }))
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.unstubAllEnvs()
    }
  })
})

describe("harness.log's line for a removal", () => {
  it('says why, how a person asked, and every process from the command up', () => {
    const line = removalLine({
      reason: 'logout',
      asked: 'terminal',
      self: { pid: 3, command: 'node cli.js logout' },
      ancestors: [{ pid: 2, command: '-zsh' }, { pid: 1, command: 'tmux' }],
      now: new Date(2026, 9, 27, 6, 45, 20, 22),
    })

    expect(line).toBe('2026-10-27 06:45:20.022 [auth] sign-in removed · reason=logout · asked=terminal · '
      + 'pid=3 (node cli.js) · parent=2 (-zsh) · above=1 (tmux)')
  })

  /** What the line says of a process on [platform] whose command line is [command]. */
  const said = (platform: NodeJS.Platform, command: string): string => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...real, value: platform })
    try {
      const line = removalLine({ reason: 'logout', asked: 'terminal', self: { pid: 3, command: 'node' }, ancestors: [{ pid: 2, command }] })
      return line.slice(line.indexOf('parent=2 (') + 'parent=2 ('.length, -1)
    } finally { Object.defineProperty(process, 'platform', real) }
  }

  /** 40 hexadecimal characters: made up. */
  const LONG = 'beef'.repeat(10)

  // `ps` gives a command line without its quotes: a path with spaces in it is cut after its second word.
  it.each([
    ['darwin', 'flutter test', 'flutter test'],
    ['darwin', 'node build.mjs --quiet all', 'node build.mjs'],
    ['darwin', 'node /Users/me/.harness/cli/cli.js logout', 'node /Users/me/.harness/cli/cli.js'],
    ['darwin', '/bin/sh -c harness logout', '/bin/sh'],
    ['darwin', '-zsh', '-zsh'],
    ['darwin', '/Applications/Tim.app/Contents/MacOS/Harness', '/Applications/Tim.app/Contents/MacOS/Harness'],
    ['darwin', '/Applications/Some App.app/Contents/MacOS/some --fig plum', '/Applications/Some App.app/Contents/MacOS/some'],
    ['darwin', '/Applications/One Two Three.app/Contents/MacOS/one --fig plum', '/Applications/One Two'],
    ['linux', '/usr/bin/python3 /srv/tests/run.py all', '/usr/bin/python3 /srv/tests/run.py'],
    ['linux', 'sudo FIG=plum make', 'sudo'],
    ['linux', 'node /home/me/.pnpm/vitest@3.2.4_@types+node@22.15.3/vitest.mjs run', 'node /home/me/.pnpm/vitest@3.2.4_@types+node@22.15.3/vitest.mjs'],
    ['win32', '"C:\\Program Files\\Harness\\harness-desktop.exe" --fig plum', '"C:\\Program Files\\Harness\\harness-desktop.exe"'],
    ['win32', '"C:\\Program Files\\nodejs\\node.exe"  "C:\\work\\build.mjs" all', '"C:\\Program Files\\nodejs\\node.exe" "C:\\work\\build.mjs"'],
    ['win32', '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Some One\\build.mjs"', '"C:\\Program Files\\nodejs\\node.exe"'],
    ['win32', 'powershell.exe "C:\\work\\run.ps1 -Fig plum"', 'powershell.exe'],
    ['win32', 'C:\\tools\\node.exe C:\\work\\build.mjs all', 'C:\\tools\\node.exe C:\\work\\build.mjs'],
    ['win32', '\\\\?\\C:\\tools\\node.exe C:\\work\\build.mjs all', '\\\\?\\C:\\tools\\node.exe C:\\work\\build.mjs'],
    ['win32', '"\\\\?\\C:\\Program Files\\nodejs\\node.exe" build.mjs', '"\\\\?\\C:\\Program Files\\nodejs\\node.exe" build.mjs'],
    ['win32', 'cmd.exe /c harness logout', 'cmd.exe'],
    ['win32', 'tool.exe "/fig:plum pear"', 'tool.exe'],
    ['linux', 'tmux: server', 'tmux: server'],
    ['linux', 'fig-token: plumpearplum', 'fig-token:'],
    ['win32', '', 'unknown'],
    ['linux', 'a: run', 'a: run'],
    ['win32', 'C:\\x\\node.exe run', 'C:\\x\\node.exe run'],
    ['win32', 'C:/x/node.exe run', 'C:/x/node.exe run'],
    ['win32', '"C:\\Program Files\\x\\node.exe" run', '"C:\\Program Files\\x\\node.exe" run'],
    ['win32', '\\\\?\\C:\\x\\node.exe run', '\\\\?\\C:\\x\\node.exe run'],
    ['win32', '\\\\srv\\share\\a.exe run', '\\\\srv\\share\\a.exe run'],
    ['linux', `/x/${LONG}/node run`, `/x/${LONG}/node run`],
    ['win32', `"C:\\${LONG}\\node.exe" run`, `"C:\\${LONG}\\node.exe" run`],
    ['darwin', `${LONG.slice(9)} run`, `${LONG.slice(9)} run`],
    ['win32', `"${LONG.slice(9)}" run`, `"${LONG.slice(9)}" run`],
  ] as const)('on %s, names a process by its program and its first word (%#)', (platform, command, expected) => {
    expect(said(platform, command)).toBe(expected)
  })

  it.each([
    'FIG=plum', '--fig', '"--fig plum"', '"plum pear"', '"plum', '"plum"pear', "'plum", '{"fig":"plum"}', 'fig:plum', 'https://h.invalid/plum', 'h.invalid?plum',
    'me@h.invalid', '20261225', 'plum'.repeat(8), 'plum/'.repeat(7), `/srv/${'plum'.repeat(8)}/run.py`, `/srv/${'plum+'.repeat(7)}`,
    'sk-plumpearplum', '/srv/sk-plumpearplum/run.py',
  ])('leaves out a first word that is no plain name (%#)', (word) => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) expect(said(platform, `tool ${word} pear`)).toBe('tool')
  })

  it.each([
    'FIG=plum', 'FIG=plum tool', '/srv/fig=plum/tool pear', 'https://h.invalid/plum pear', 'h.invalid?plum pear', '"FIG=plum pear" tool', '"fig:plum pear" tool', '"h.invalid?plum pear" tool',
    '"plum pear', '"C:\\pear\nplum.exe" pear', '"C:\\pear\u2028plum.exe" pear', 'pear\u001bplum pear',
    'a:plum', 'a:plum run', '"a:plum" run', '\\\\?\\a:plum run', '"\\\\?\\a:plum" run',
    LONG, `${LONG} run`, `"${LONG}" run`, `"pear ${LONG}" run`, `${LONG}: run`, `${LONG}.sh run`, `${LONG.slice(8)} run`,
  ])('leaves out a program that is no plain name (%#)', (command) => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) expect(said(platform, command)).toBe('unknown')
  })

  // Cut at a space in the home's name, a path would say the start of that name and no program.
  it.each([
    ['win32', 'C:\\Users\\Some One', 'C:\\Users\\Some One\\x\\node.exe C:\\Users\\Some One\\x\\cli.js logout', '~\\x\\node.exe ~\\x\\cli.js'],
    ['win32', 'C:\\Users\\Some One', '"C:\\Users\\Some One\\x\\node.exe" "C:\\Users\\Some One\\x\\cli.js" logout', '"~\\x\\node.exe" "~\\x\\cli.js"'],
    ['darwin', '/Users/Some One', 'node /Users/Some One/x/cli.js logout', 'node ~/x/cli.js'],
    ['linux', '/home/some', '/home/some/x/tool run', '~/x/tool run'],
    ['linux', '/home/some', 'tool /home/some', 'tool ~'],
    ['win32', 'C:\\Users\\Some One', 'tool.exe "C:\\Users\\Some One"', 'tool.exe "~"'],
    ['linux', '/home/some', '/home/someone/x/tool run', '/home/someone/x/tool run'],
  ] as const)('on %s, says a path in the home folder from the home (%#)', (platform, home, command, expected) => {
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    try {
      expect(said(platform, command)).toBe(expected)
    } finally { vi.unstubAllEnvs() }
  })

  it('takes nothing in a command line for its end', () => {
    const line = removalLine({
      reason: 'logout', asked: 'terminal', self: { pid: 3, command: 'node' },
      ancestors: [{ pid: 2, command: 'tool --fig a) · above=9 (plum' }, { pid: 1, command: 'tmux' }],
    })
    expect(line).toMatch(/ · pid=3 \(node\) · parent=2 \(tool\) · above=1 \(tmux\)$/)
  })

  // 10-27: the run that signed the Mac out, as the line has to name it.
  it('says which program signed the computer out when a test run did', () => {
    const line = removalLine({
      reason: 'logout', asked: 'desktop app', self: { pid: 4, command: 'node /Users/me/.harness/cli/cli.js logout' },
      ancestors: [
        { pid: 3, command: '/Users/me/flutter/bin/cache/artifacts/engine/darwin-x64/flutter_tester --run-forever' },
        { pid: 2, command: '/Users/me/flutter/bin/cache/dart-sdk/bin/dart --packages=a.json flutter_tools.snapshot test' },
        { pid: 1, command: 'flutter test' },
      ],
    })
    expect(line).toMatch(new RegExp([
      'pid=4 \\(node /Users/me/\\.harness/cli/cli\\.js\\)', 'parent=3 \\(/Users/me/flutter/bin/cache/artifacts/engine/darwin-x64/flutter_tester\\)',
      'above=2 \\(/Users/me/flutter/bin/cache/dart-sdk/bin/dart\\)', 'above=1 \\(flutter test\\)$',
    ].join(' · ')))
  })
})


// anh Dee's Mac, 2026-11-12: the session went at 04:58, and a flood of "Not signed in" lines filled harness.log to its cap, whose
// trim took this line with it: nobody could tell what had signed the person out. Each removal is kept apart too, never trimmed.
describe('the removals kept apart from harness.log', () => {
  const EARLIER = '2026-11-20 04:58:09.000 [auth] sign-in removed · reason=logout · asked=terminal'

  it('keeps each removal\'s line in a file of its own, the last 20 of them', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    rmSync(kept, { force: true })
    const chain = () => [{ pid: 2, command: '-zsh' }]
    removeSignIn('logout', 'terminal', chain)
    const first = readFileSync(kept, 'utf8').trimEnd().split('\n')
    expect(first).toHaveLength(1)
    expect(first[0]).toMatch(/\[auth\] sign-in removed · reason=logout · asked=terminal · pid=\d+ \(.*\) · parent=2 \(-zsh\)$/)
    expect(readFileSync(join(env.ADAPTER_DATA_DIR, 'harness.log'), 'utf8')).toContain(first[0])
    for (let n = 0; n < 25; n++) removeSignIn(`reset-${n}`, 'desktop app', chain)
    const lines = readFileSync(kept, 'utf8').trimEnd().split('\n')
    expect(lines).toHaveLength(20)
    expect(lines[0]).toContain('reason=reset-5 ')
    expect(lines[19]).toContain('reason=reset-24 ')
  })

  // The review of #4221: a line of any length, a file left world-readable before, and a write cut short each cost the history.
  it('cuts a line to 2 KB, keeps the file to its person alone, and writes it whole or not at all', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    rmSync(kept, { force: true })
    writeFileSync(kept, `${EARLIER}\n`)
    chmodSync(kept, 0o644)
    removeSignIn('logout', 'terminal', () => [{ pid: 2, command: `/${'x'.repeat(10_000)}` }])
    const lines = readFileSync(kept, 'utf8').trimEnd().split('\n')
    expect(lines[0]).toBe(EARLIER)
    expect(Buffer.byteLength(lines[1]!)).toBeLessThanOrEqual(2_048)
    // Cut on a character, never inside one: a command of four-byte characters keeps whole ones, and stays within 2 KB.
    removeSignIn('logout', 'terminal', () => [{ pid: 2, command: '\u{1F98A}'.repeat(2_000) }])
    const cut = readFileSync(kept, 'utf8').trimEnd().split('\n').at(-1)!
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(2_048)
    expect(cut).not.toContain('\uFFFD')
    expect(cut.endsWith('…')).toBe(true)
    expect(statSync(kept).mode & 0o777).toBe(0o600)
    // Written beside it and renamed over it: no half-written file, and nothing left beside it.
    expect(readdirSync(env.ADAPTER_DATA_DIR).filter(name => name.startsWith(`${REMOVALS_FILE}.`))).toEqual([])
  })

  // The third review of #4221: the file has no age limit, so what a command line carried would stay.
  it('keeps no secret a command line carried, in the new line or the ones kept before', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    rmSync(kept, { force: true })
    writeFileSync(kept, `${EARLIER} · pid=4 (node cli.js --api-key=sk-live1234567890abcdef) · ${'y'.repeat(5_000)}\n`)
    removeSignIn('logout', 'terminal', () => [{ pid: 2, command: 'curl -H "Authorization: Bearer abcdefghijklmnop" --token 0123456789abcdef0123456789abcdef' }])
    const text = readFileSync(kept, 'utf8')
    for (const secret of ['sk-live1234567890abcdef', 'abcdefghijklmnop', '0123456789abcdef0123456789abcdef']) expect(text).not.toContain(secret)
    expect(text.startsWith(`${EARLIER} · pid=4 (node cli.js`)).toBe(true)
    expect(text).toMatch(/ · parent=2 \(curl\)\n$/)
    for (const line of text.trimEnd().split('\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(2_048)
  })

  /** Each names a private value, `plum` and `pear`: made up, as every value here. */
  const PRIVATE = [
    'tool --token plum', 'tool --token  plum pear --model m1', 'tool --token\tplum', 'tool --token=plum', 'tool --token= plum', 'tool --token:plum',
    'tool --token "plum pear" now', "tool --token='plum pear' now", 'tool "--token" "plum -pear"', 'tool "--token=plum pear" now', 'tool -tokenplum',
    'tool -pplum pear', 'tool --token -plum', 'tool --token plum --token pear', 'tool --token', 'tool --TOKEN plum', 'tool --unheard-of plum',
    'tool TOKEN=plum pear', 'tool https://h.invalid/?token=plum', 'tool {"token":"plum pear"}', 'tool -H Authorization: Basic plum', 'tool plum:pear',
    'tool sub-is-not-a-command-but-a-long-plum pear', 'tool --fig · parent=plum', 'tool --fig · above=9 plum', 'tool --fig · parent=unknown plum',
  ]

  it('says the same in harness.log, the kept file and Export logs, with no private value however it is written', async () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE), log = join(env.ADAPTER_DATA_DIR, 'harness.log')
    const to = join(env.ADAPTER_DATA_DIR, 'exported')
    const now = new Date()
    for (const command of PRIVATE) {
      rmSync(kept, { force: true })
      removeSignIn('logout', 'terminal', () => [{ pid: 3, command }, { pid: 2, command: '-zsh' }])
      const line = readFileSync(kept, 'utf8')
      expect(line, command).toMatch(/ · parent=3 \(tool\) · above=2 \(-zsh\)\n$/)
      expect(readFileSync(log, 'utf8').endsWith(line), command).toBe(true)
      await logsExportCommand({
        args: ['export', '--to', to, '--json'], logsDir: join(env.ADAPTER_DATA_DIR, 'no-logs'), dataDir: env.ADAPTER_DATA_DIR, version: '0', now,
        home: '/Users/nobody', cwd: to, machineId: undefined, facts: async () => ({ status: '', versions: [], deviceAppLogsDir: undefined }), out: () => {},
      })
      const exported = readZip(readFileSync(join(to, readdirSync(to)[0]!)))
      expect(exported.get(REMOVALS_FILE)?.toString(), command).toBe(line)
      expect(exported.get('harness.log')?.toString().endsWith(line), command).toBe(true)
    }
  })

  // A line an earlier version wrote holds whole command lines.
  it('says no more of the removals from before', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    for (const command of PRIVATE) {
      writeFileSync(kept, [
        `${EARLIER} · pid=4 (node cli.js logout) · parent=3 (${command}) · above=2 (-zsh)`,
        `${EARLIER} · pid=4 (node cli.js logout) · parent=3 (${command} · above=2 (${command}…`, '',
      ].join('\n'))
      for (let run = 0; run < 2; run++) {
        removeSignIn('logout', 'terminal', () => [])
        const [first, second] = readFileSync(kept, 'utf8').split('\n')
        expect(first, command).toBe(`${EARLIER} · pid=4 (node cli.js) · parent=3 (tool) · above=2 (-zsh)`)
        expect(second?.replace(/\)$/, ''), command).toBe(`${EARLIER} · pid=4 (node cli.js) · parent=3 (tool · above=2 (tool`)
      }
    }
  })

  it('says no program of one from before that is no plain name', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    writeFileSync(kept, ['a:plum', 'beef'.repeat(10)].map((command) => `${EARLIER} · pid=4 (${command} run) · parent=3 (${command}) · above=2 (-zsh)\n`).join(''))
    removeSignIn('logout', 'terminal', () => [])
    const line = `${EARLIER} · pid=4 (unknown) · parent=3 (unknown) · above=2 (-zsh)`
    expect(readFileSync(kept, 'utf8').split('\n').slice(0, 2)).toEqual([line, line])
  })

  it('says no more of one from before whose command line had several lines', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    writeFileSync(kept, `pear) · above=2 (-zsh)\n${EARLIER} · pid=4 (node cli.js logout) · parent=3 (tool --fig\nplum\n\npear) · above=2 (-zsh)\n${EARLIER} · pid=4 (node cli.js logout) · parent=unknown\n`)
    removeSignIn('logout', 'terminal', () => [])
    const lines = readFileSync(kept, 'utf8').trimEnd().split('\n')
    expect(lines).toEqual([
      `${EARLIER} · pid=4 (node cli.js) · parent=3 (tool`, `${EARLIER} · pid=4 (node cli.js) · parent=unknown`, expect.stringMatching(/ · parent=unknown$/),
    ])
  })

  it('the save goes through a temporary file renamed onto the target', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    rmSync(kept, { force: true })
    disk.events = []
    removeSignIn('logout', 'terminal', () => [])
    expect(disk.events).toContain(`rename ${kept}`)
    expect(disk.events).not.toContain(`write ${kept}`)
  })

  it('a file at the old temporary name is left alone', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    const old = `${kept}.${process.pid}.tmp`
    mkdirSync(env.ADAPTER_DATA_DIR, { recursive: true })
    writeFileSync(old, 'not this writer\'s')
    try {
      removeSignIn('logout', 'terminal', () => [])
      expect(readFileSync(old, 'utf8')).toBe('not this writer\'s')
      expect(readFileSync(kept, 'utf8')).toContain('reason=logout')
    } finally { rmSync(old, { force: true }) }
  })

  // 11-27: a sign-in that could not be deleted was written down as removed, in harness.log and in this file.
  it('a sign-in it cannot delete is written down as still here, and said', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    rmSync(kept, { force: true })
    mkdirSync(join(AUTH_SESSION_FILE, '..'), { recursive: true })
    writeFileSync(AUTH_SESSION_FILE, '{}')
    disk.keep = AUTH_SESSION_FILE
    try {
      expect(() => removeSignIn('logout', 'terminal', () => [{ pid: 2, command: '-zsh' }])).toThrow('SIGN_IN_NOT_DELETED (EACCES)')

      const lines = readFileSync(kept, 'utf8').trimEnd().split('\n')
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatch(/\[auth\] sign-in not removed \(SIGN_IN_NOT_DELETED \(EACCES\)\) · reason=logout · asked=terminal · pid=\d+ \(.*\) · parent=2 \(-zsh\)$/)
      expect(readFileSync(join(env.ADAPTER_DATA_DIR, 'harness.log'), 'utf8')).toContain(`${lines[0]}\n`)
      expect(existsSync(AUTH_SESSION_FILE)).toBe(true)
    } finally {
      disk.keep = null
      rmSync(AUTH_SESSION_FILE, { force: true })
    }
  })

  it('still removes the sign-in when the kept file cannot be written', () => {
    const kept = join(env.ADAPTER_DATA_DIR, REMOVALS_FILE)
    rmSync(kept, { recursive: true, force: true })
    // A folder where the file goes: it can be neither read nor written, and the sign-in goes all the same.
    mkdirSync(kept, { recursive: true })
    mkdirSync(join(AUTH_SESSION_FILE, '..'), { recursive: true })
    writeFileSync(AUTH_SESSION_FILE, '{}')
    expect(() => removeSignIn('logout', 'terminal', () => [])).not.toThrow()
    expect(existsSync(AUTH_SESSION_FILE)).toBe(false)
    rmSync(kept, { recursive: true, force: true })
  })
})
