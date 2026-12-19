/**
 * A daemon on Windows whose person is signed in to both engines (accountsWindows.e2e.ts, accountSwitchWindows.e2e.ts): the
 * sealed one of windowsDaemon.ts, with the fake engines behind npm's own shim, and a client of it.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { WebSocket } from 'ws'
import { openLocalWs } from '../../src/lib/localTransport.js'
import { modulesByPath, runPowershellAsync } from '../../src/lib/windows/powershell.js'
import { LocalClient } from './client.js'
import { CLI_ROOT, fakeEngineShim, until } from './daemon.js'
import { sealedPath, startWindowsDaemon, type WindowsDaemon } from './windowsDaemon.js'

type Engine = 'claude' | 'codex'
const ENGINES = ['claude', 'codex'] as const
const SESSION = new URL('./windowsSession.mjs', import.meta.url).href
/** Where npm puts each engine's script, beside its shim: the daemon knows an engine's process by it. */
const SCRIPT = { claude: 'node_modules\\@anthropic-ai\\claude-code\\cli.js', codex: 'node_modules\\@openai\\codex\\bin\\codex.js' }

export interface WindowsAccounts {
  d: WindowsDaemon
  client: LocalClient
  /** A client of the daemon's next core, in place of this one's. */
  reconnect(): Promise<LocalClient>
  /** Beside the daemon's root: the engines as npm installs them, the node their shims run, and the watch's files. */
  dir: string
  /** The person's home: where System default is. */
  profile: string
  close(): Promise<void>
}

/** [signedIn]: whom System default of each engine is signed in as (fakeEngineAccounts.mjs). [agents]: agents run, so their
 *  conversations are told (windowsSession.mjs), and the daemon sets its hooks up, in the sealed profile. */
export async function startWindowsAccounts(signedIn: (engine: Engine) => unknown, { agents = false } = {}): Promise<WindowsAccounts> {
  const dir = mkdtempSync(join(tmpdir(), 'harness-accounts-win-'))
  let profile = '', d: WindowsDaemon | undefined, client: LocalClient | undefined
  const close = async (): Promise<void> => {
    client?.close()
    await d?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  try {
    // The node beside a shim is the one it runs: the account's own folders stay off the daemon's search path.
    copyFileSync(process.execPath, join(dir, 'node.exe'))
    const shim = readFileSync(join(CLI_ROOT, 'src', 'lib', 'windows', 'fixtures', 'npm-codex.cmd'), 'utf8')
    for (const engine of ENGINES) writeFileSync(join(dir, `${engine}.cmd`), shim.replace(SCRIPT.codex, SCRIPT[engine]))
    d = await startWindowsDaemon({
      env: {
        CLAUDE_PATH: join(dir, 'claude.cmd'), CODEX_PATH: join(dir, 'codex.cmd'), PATH: `${dir};${sealedPath(process.env.SystemRoot!)}`,
        ...(agents ? { DISABLE_HOOK_INSTALL: 'false' } : {}),
      },
      prepare: (folders) => {
        profile = folders.profile
        const root = dirname(profile)
        for (const engine of ENGINES) {
          mkdirSync(dirname(join(dir, SCRIPT[engine])), { recursive: true })
          writeFileSync(join(dir, SCRIPT[engine]), fakeEngineShim(engine, {
            port: 0, dataDir: root, claudeProjectsDir: join(profile, '.claude', 'projects'), codexHome: join(profile, '.codex'), root, hookLog: join(root, 'hooks.log'), accounts: {},
          }) + (agents ? `import(${JSON.stringify(SESSION)}).then((m) => m.tellSession(${JSON.stringify(engine)}, ${JSON.stringify(join(profile, `.${engine}`))}))\n` : ''))
          mkdirSync(join(profile, `.${engine}`), { recursive: true })
          writeFileSync(join(profile, `.${engine}`, 'fake-account.json'), JSON.stringify(signedIn(engine)))
        }
      },
    })
    const { root, dataDir, port } = d, machineId = readFileSync(join(root, 'computer-id'), 'utf8').trim()
    const reconnect = async (): Promise<LocalClient> => {
      client?.close()
      return client = await LocalClient.over(openLocalWs(dataDir, port, (url, headers) => new WebSocket(url, { headers })), machineId)
    }
    return { d, client: await reconnect(), reconnect, dir, profile, close }
  } catch (error) {
    await close()
    throw error
  }
}

/**
 * Names each shown window of a console's classes that was not there at its first look, until there is a file STOP. Shown is
 * the window's own WS_VISIBLE: `IsWindowVisible` says no to every window of a session no person sees (SSH's, a service's),
 * and a console started hidden may have a window, without it. It looks every 40 ms, and makes the file READY once it has.
 * Each is named with the programs that started it, the last one first. `other`: they lead up to Windows itself, and the
 * process OURS is none of them, so something else of the computer opened it. Where one has gone, nobody can say: `ours`.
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
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Entry {
    public uint Size, Usage, Pid; public IntPtr Heap; public uint Module, Threads, Parent; public int Priority; public uint Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
  }
  const int Style = -16, Visible = 0x10000000;
  static readonly string[] Classes = { "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow" };
  static Dictionary<uint, Entry> Processes() {
    Dictionary<uint, Entry> all = new Dictionary<uint, Entry>();
    IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
    Entry entry = new Entry();
    entry.Size = (uint)Marshal.SizeOf(typeof(Entry));
    for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry)) all[entry.Pid] = entry;
    CloseHandle(snapshot);
    return all;
  }
  static string Origin(uint pid, uint ours) {
    Dictionary<uint, Entry> all = Processes();
    StringBuilder names = new StringBuilder();
    bool own = false, whole = false;
    Entry entry;
    for (int depth = 0; depth < 32 && all.TryGetValue(pid, out entry); depth++, pid = entry.Parent) {
      names.Append(depth == 0 ? "" : " < ").Append(entry.Name);
      if (pid == ours) own = true;
      if (entry.Name == "wininit.exe" || entry.Name == "services.exe" || entry.Name == "winlogon.exe") { whole = true; break; }
    }
    return (whole && !own ? "other " : "ours ") + (names.Length == 0 ? "gone" : names.ToString());
  }
  static Dictionary<IntPtr, string> There(Dictionary<IntPtr, string> known, uint ours) {
    Dictionary<IntPtr, string> there = new Dictionary<IntPtr, string>();
    EnumWindows(delegate (IntPtr window, IntPtr data) {
      StringBuilder name = new StringBuilder(256);
      GetClassName(window, name, name.Capacity);
      if (Array.IndexOf(Classes, name.ToString()) < 0 || (GetWindowLong(window, Style) & Visible) == 0) return true;
      if (known != null && known.ContainsKey(window)) return true;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      there[window] = known == null ? "" : Origin(pid, ours) + " (" + name + ")";
      return true;
    }, IntPtr.Zero);
    return there;
  }
  public static void Watch(string ready, string stop, uint ours) {
    Dictionary<IntPtr, string> known = There(null, ours);
    File.WriteAllText(ready, "");
    for (bool last = false; !last;) {
      last = File.Exists(stop);
      foreach (KeyValuePair<IntPtr, string> window in There(known, ours)) {
        known[window.Key] = window.Value;
        Console.WriteLine(window.Value);
      }
      Thread.Sleep(40);
    }
  }
}
'@
[ConsoleWindows]::Watch($env:READY, $env:STOP, [uint32]$env:OURS)`

/** The console windows of ours a person would have seen during [work], each with the programs that started it, one a line.
 *  Those of the computer's own are logged. [dir]: for the watch's two files. */
export async function consoleWindowsDuring(dir: string, work: () => Promise<void>): Promise<string> {
  const ready = join(dir, 'ready'), stop = join(dir, 'stop')
  for (const file of [ready, stop]) rmSync(file, { force: true })
  const watch = runPowershellAsync(WATCH, { READY: ready, STOP: stop, OURS: String(process.pid) }, 170_000)
  try {
    await Promise.race([until('the watch for windows', () => existsSync(ready), 60_000), watch.then((ended) => { throw new Error(`The watch ended: ${ended.stderr}`) })])
    await work()
  } finally {
    writeFileSync(stop, '')
  }
  const { status, stdout, stderr } = await watch
  if (status !== 0 || stderr) throw new Error(`The watch failed (${status}): ${stderr}`)
  const windows = stdout.split(/\r?\n/).filter(Boolean), others = windows.filter((each) => each.startsWith('other '))
  if (others.length) console.log(`[windows] not ours: ${others.join(', ')}`)
  return windows.filter((each) => !others.includes(each)).join('\n')
}
