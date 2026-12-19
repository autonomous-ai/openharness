/**
 * The person's accounts on Windows, end to end (docs/plans/2026-12-18-account-switch-plan.md, task 2.21): a real daemon
 * from the run's bundle, sealed in a throwaway profile whose name has spaces, Vietnamese letters, `'`, `&` and `%`
 * (harness/windowsDaemon.ts). The accounts service runs in the core's process there (masterProcess.ts `masterEnv`), and an
 * engine is npm's `.cmd`, run as its script. The engines are the fakes, behind npm's own shim: nobody signs in to anything.
 * - Claude Code's account by a redirect and Codex's by its one-time code: added, signed in, on the list with its usage,
 *   removed. System default stays as it was, and no console window opens;
 * - a setup of many files comes while other requests are answered at once: nothing holds the core's thread.
 * Windows only: the Linux and macOS e2e runs find this file and skip it.
 */
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { WebSocket } from 'ws'
import { openLocalWs } from '../src/lib/localTransport.js'
import { claudeReportPath } from '../src/lib/quotaReports.js'
import { modulesByPath, runPowershellAsync } from '../src/lib/windows/powershell.js'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, fakeEngineShim, until } from './harness/daemon.js'
import { PROFILE_NAME, sealedPath, startWindowsDaemon, type WindowsDaemon } from './harness/windowsDaemon.js'

type Json = Record<string, any>
type Engine = 'claude' | 'codex'
const ENGINES = ['claude', 'codex'] as const
const RESETS = Math.floor(Date.now() / 1000) + 3 * 3600
const SHIM_SCRIPT = 'node_modules\\@openai\\codex\\bin\\codex.js'

/** The setup: as many files as a person with a few plugins has, in folders of ten. */
const FILES = 1_500
/** What a request waits at most while that comes: a person sees no wait. */
const AT_ONCE_MS = 1_000

/**
 * Names each shown window of a console's classes that was not there at its first look, until there is a file STOP. Shown is
 * the window's own WS_VISIBLE: `IsWindowVisible` says no to every window of a session no person sees (SSH's, a service's),
 * and a console started hidden may have a window, without it. It looks every 40 ms, and makes the file READY once it has.
 */
const WATCH = `${modulesByPath()}
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class ConsoleWindows {
  delegate bool EnumProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  const int Style = -16, Visible = 0x10000000;
  static readonly string[] Classes = { "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow" };
  static string Program(uint pid) {
    try { return Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { return "gone"; }
  }
  static Dictionary<IntPtr, string> There() {
    Dictionary<IntPtr, string> there = new Dictionary<IntPtr, string>();
    EnumWindows(delegate (IntPtr window, IntPtr data) {
      StringBuilder name = new StringBuilder(256);
      GetClassName(window, name, name.Capacity);
      if (Array.IndexOf(Classes, name.ToString()) < 0 || (GetWindowLong(window, Style) & Visible) == 0) return true;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      there[window] = name + " of " + Program(pid);
      return true;
    }, IntPtr.Zero);
    return there;
  }
  public static void Watch(string ready, string stop) {
    Dictionary<IntPtr, string> known = There();
    File.WriteAllText(ready, "");
    for (bool last = false; !last;) {
      last = File.Exists(stop);
      foreach (KeyValuePair<IntPtr, string> window in There()) {
        if (known.ContainsKey(window.Key)) continue;
        known[window.Key] = window.Value;
        Console.WriteLine(window.Value);
      }
      Thread.Sleep(40);
    }
  }
}
'@
[ConsoleWindows]::Watch($env:READY, $env:STOP)`

describe.runIf(process.platform === 'win32')('the accounts on Windows', () => {
  let d: WindowsDaemon
  let client: LocalClient
  /** Beside the daemon's root: the engines as npm installs them, the node their shims run, and the watch's files. */
  let dir = ''
  /** The person's home: where System default is. */
  let profile = ''

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'harness-accounts-win-'))
    // The node beside a shim is the one it runs: the account's own folders stay off the daemon's search path.
    copyFileSync(process.execPath, join(dir, 'node.exe'))
    const shim = readFileSync(join(CLI_ROOT, 'src', 'lib', 'windows', 'fixtures', 'npm-codex.cmd'), 'utf8')
    for (const engine of ENGINES) writeFileSync(join(dir, `${engine}.cmd`), shim.replace(SHIM_SCRIPT, `${engine}.js`))
    d = await startWindowsDaemon({
      env: { CLAUDE_PATH: join(dir, 'claude.cmd'), CODEX_PATH: join(dir, 'codex.cmd'), PATH: `${dir};${sealedPath(process.env.SystemRoot!)}` },
      prepare: (folders) => {
        profile = folders.profile
        const root = dirname(profile)
        for (const engine of ENGINES) {
          writeFileSync(join(dir, `${engine}.js`), fakeEngineShim(engine, {
            port: 0, dataDir: root, claudeProjectsDir: join(profile, '.claude', 'projects'), codexHome: join(profile, '.codex'), root,
            hookLog: join(root, 'hooks.log'), accounts: {},
          }))
          mkdirSync(join(profile, `.${engine}`), { recursive: true })
          writeFileSync(join(profile, `.${engine}`, 'fake-account.json'), JSON.stringify(SIGNED_IN[engine]('ada', 12)))
        }
      },
    })
    const machineId = readFileSync(join(d.root, 'computer-id'), 'utf8').trim()
    client = await LocalClient.over(openLocalWs(d.dataDir, d.port, (url, headers) => new WebSocket(url, { headers })), machineId)
  })
  afterAll(async () => {
    client?.close()
    await d?.close()
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })
  const showLog = (): void => onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })

  /** Whom a fake engine's folder is signed in as, and what is used of a Codex account's 5 hours: Claude Code says its own
   *  in its status line's report. */
  const SIGNED_IN: Record<Engine, (name: string, usedPercent: number) => Json> = {
    claude: (name) => ({ email: `${name}@example.invalid`, orgId: `org-${name}`, orgName: `Organization of ${name}`, subscriptionType: 'max' }),
    codex: (name, usedPercent) => ({ accountId: `account-${name}`, rateLimits: { primary: { usedPercent, windowDurationMins: 300, resetsAt: RESETS } } }),
  }
  const rowsOf = async (engine: Engine, refresh?: string): Promise<Json[]> => {
    const answer = await client.request('accounts_list', refresh ? { refresh } : {}, 60_000)
    expect(answer.error, JSON.stringify(answer)).toBeUndefined()
    return answer.engines.find((each: Json) => each.engine === engine).accounts
  }
  async function add(engine: Engine): Promise<{ id: string; home: string }> {
    const answer = await client.request('accounts_add', { engine, creationId: randomUUID() }, 120_000)
    expect(answer.account, JSON.stringify(answer)).toMatchObject({ engine, made: true })
    return answer.account
  }

  /** The account of [engine], from its add to its remove. [signsIn]: the person's part, at the page. */
  async function comesAndGoes(engine: Engine, start: Json, signsIn: (page: Json, home: string, ask: (sent?: Json) => Promise<Json>) => Promise<void>): Promise<void> {
    const account = await add(engine), usedPercent = 34
    expect(account.home).toContain(PROFILE_NAME)
    expect((await rowsOf(engine)).map(({ state }) => state)).toEqual(['in', 'out'])

    writeFileSync(join(account.home, 'fake-next-account.json'), JSON.stringify(SIGNED_IN[engine]('grace', usedPercent)))
    const operationId = randomUUID()
    const ask = (sent: Json = {}): Promise<Json> => client.request('engine_sign_in', { operationId, account: account.id, ...sent }, 40_000)
    const reaches = (state: string): Promise<Json> => until(`the sign-in's ${state}`, async () => {
      const answer = await ask()
      // Its own end, and no wait for the time to be up.
      if (answer.error) return { failed: answer }
      return answer.state === state && answer
    }, 60_000).then((answer) => { expect(answer).not.toHaveProperty('failed'); return answer })
    expect(await ask({ start: true, ...start })).toMatchObject({ ok: true })
    await signsIn(await reaches('page'), account.home, ask)
    await reaches('done')

    if (engine === 'claude') {
      const report = claudeReportPath(d.dataDir, account.home)
      mkdirSync(dirname(report), { recursive: true })
      writeFileSync(report, JSON.stringify({ v: 1, at: Date.now(), five_hour: { used_percentage: usedPercent, resets_at: RESETS } }))
    }
    const rows = await rowsOf(engine, account.id)
    expect(rows.map(({ id, state }) => [id, state])).toEqual([[expect.any(String), 'in'], [account.id, 'in']])
    expect(rows[1]).toMatchObject({
      email: engine === 'claude' ? 'grace@example.invalid' : null,
      usage: [{ window: 'five_hour', usedPercent, resetsAt: RESETS * 1000 }],
    })

    expect(await client.request('accounts_remove', { id: account.id }, 60_000)).toMatchObject({ ok: true })
    expect((await rowsOf(engine)).map(({ state }) => state)).toEqual(['in'])
    // Signed out, its folder there; and System default as it was.
    expect([existsSync(account.home), existsSync(join(account.home, 'fake-account.json'))]).toEqual([true, false])
    expect(JSON.parse(readFileSync(join(profile, `.${engine}`, 'fake-account.json'), 'utf8'))).toEqual(SIGNED_IN[engine]('ada', 12))
  }

  it('Claude Code by a redirect and Codex by its one-time code: added, signed in, on the list with its usage and removed, with no console window', async () => {
    showLog()
    expect(d.dataDir).toContain(PROFILE_NAME)
    const ready = join(dir, 'ready'), stop = join(dir, 'stop')
    const watch = runPowershellAsync(WATCH, { READY: ready, STOP: stop }, 170_000)
    const said: string[] = []
    try {
      await Promise.race([until('the watch for windows', () => existsSync(ready), 60_000), watch.then((ended) => { throw new Error(`The watch ended: ${ended.stderr}`) })])
      await comesAndGoes('claude', {}, async ({ url }, _home, ask) => {
        const page = new URL(url), redirect = new URL(page.searchParams.get('redirect_uri')!), state = page.searchParams.get('state')!
        said.push(state)
        redirect.search = `?code=fake-code&state=${state}`
        expect(await ask({ callback: redirect.href })).toMatchObject({ ok: true })
      })
      await comesAndGoes('codex', { device: true }, async ({ url, userCode }, home) => {
        expect([url, userCode]).toEqual(['https://auth.openai.com/codex/device', expect.stringMatching(/^[A-Z0-9]{4}-[A-Z0-9]{5}$/)])
        said.push(userCode)
        writeFileSync(join(home, 'fake-approved'), '')
      })
    } finally {
      writeFileSync(stop, '')
    }
    expect(await watch).toEqual({ status: 0, stdout: '', stderr: '' })
    for (const secret of [...said, 'fake-code', 'example.invalid', 'Organization of']) expect(d.log()).not.toContain(secret)
  })

  it('a setup of many files comes while other requests are answered at once', async () => {
    showLog()
    const skills = join(profile, '.claude', 'skills')
    for (let i = 0; i < FILES; i++) {
      const folder = join(skills, `skill-${Math.floor(i / 10)}`)
      if (i % 10 === 0) mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, `part-${i % 10}.md`), `Part ${i}.\n`.repeat(200))
    }
    const waits: number[] = []
    let comes = true
    const adding = add('claude').finally(() => { comes = false })
    adding.catch(() => {}) // Its failure is the test's below, once the requests have ended.
    while (comes) {
      const asked = performance.now()
      expect(await client.request('fs_list_dir', { path: skills }, 120_000)).toMatchObject({ path: skills })
      waits.push(performance.now() - asked)
    }
    const { home } = await adding
    const there = readdirSync(join(home, 'skills'), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    expect(there).toHaveLength(FILES)
    console.log(`[accounts] ${FILES} files · ${waits.length} requests meanwhile · the longest ${Math.round(Math.max(...waits))} ms`)
    expect(waits.length).toBeGreaterThan(10)
    expect(Math.max(...waits)).toBeLessThan(AT_ONCE_MS)
  })
})
