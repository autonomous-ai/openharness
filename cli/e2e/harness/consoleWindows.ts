/**
 * The console windows a person would have seen on Windows during a check, and whose they are: a window this run opened is a
 * fault, one the computer opened by itself is not (#5772: `wsl`'s on CI's Windows ARM machine). The watch says which programs
 * led to each window, also those that have ended since a look saw them (#5779); [readWindow] judges, on every platform alike.
 * What Harness starts through a service of Windows (its scheduled task, the uninstaller's last step through WMI) has no
 * program of this run above it and reads as the computer's: a check of those cannot use this.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { modulesByPath, runPowershellAsync } from '../../src/lib/windows/powershell.js'
import { until } from './daemon.js'

/** Windows' own first programs: what leads up to one of them has been read whole. */
const ROOTS = ['wininit.exe', 'services.exe', 'winlogon.exe']
/**
 * What shows a console for another program. A service of Windows starts it where Windows Terminal is the default, so there the
 * computer's own console is a fault too. The console's PseudoConsoleWindow does not settle it: it may still be OpenConsole's
 * when the watch sees it, the program not named yet (#5774, CI's windows-latest).
 */
const HOSTS = ['windowsterminal.exe', 'openconsole.exe', 'conhost.exe']
/**
 * Programs the computer itself opens a console window for, whose starter may have gone before the watch looks: their window
 * is the computer's, whatever led to it. Each with the runs that showed it. Nothing of Harness starts one (#5779).
 */
const COMPUTER: Record<string, string> = {
  // CI's Windows ARM machine: `wsl.exe < wsl.exe < provjobd.exe… < hosted-compute-agent < svchost.exe < services.exe` in run
  // 50543630183, and its starter gone in 50527753785 and 50615329478.
  'wsl.exe': 'CI Windows ARM',
}

/**
 * A line of the watch: the window's class, then pid, start (a FILETIME, 0 when Windows does not tell) and name of each program
 * that led to it, the last one first. [ours]: the process [self] is one of them; or they end before Windows itself, so nobody
 * can say whose it is, unless it is a program the computer opens by itself (COMPUTER); or it is a console's host that a
 * service started, which does not say for whom. Windows gives a program's pid to another once it has gone, so a parent that started after its child is
 * not its parent: that one has gone.
 */
export function readWindow(line: string, self: number): { ours: boolean; says: string } {
  const [kind, ...fields] = line.split('|')
  const names: string[] = []
  let ours = true, ends = 'gone', child = 0n
  for (let at = 0; at < fields.length; at += 3) {
    const pid = Number(fields[at]), started = BigInt(fields[at + 1]!), name = fields[at + 2]!
    if (child && started > child) break
    child = started
    names.push(name)
    if (names.length === 2 && HOSTS.includes(names[0]!.toLowerCase()) && name.toLowerCase() === 'svchost.exe') {
      return { ours: true, says: `${kind} of ${names.join(' < ')}, for a program it does not name` }
    }
    if (pid === self) { ends = ''; break }
    if (ROOTS.includes(name.toLowerCase())) { ours = false; ends = ''; break }
  }
  const says = `${kind} of ${[...names, ...(ends ? [ends] : [])].join(' < ')}`
  return ours && ends && Object.hasOwn(COMPUTER, names[0]?.toLowerCase() ?? '') ? { ours: false, says: `${says}, a program of the computer's` } : { ours, says }
}

/**
 * Names each shown window of a console's classes that was not there at its first look, until there is a file STOP. Shown is
 * the window's own WS_VISIBLE: `IsWindowVisible` says no to every window of a session no person sees (SSH's, a service's),
 * and a console started hidden may have a window, without it. It looks every 40 ms, and makes the file READY once it has.
 */
const WATCH = `${modulesByPath()}
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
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
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long started, out long ended, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Entry {
    public uint Size, Usage, Pid; public IntPtr Heap; public uint Module, Threads, Parent; public int Priority; public uint Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
  }
  const int Style = -16, Visible = 0x10000000;
  const uint ProcessList = 2, QueryLimited = 0x1000;
  static readonly string[] Classes = { "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow" };
  /// A program as a look saw it, kept once it has ended. Gone: when a look first missed it, a FILETIME as Started is.
  class Seen { public Entry Is; public long Started, Gone = long.MaxValue; }
  /// Every program seen under a pid, the last one last: Windows gives a pid to another once its program has gone.
  static readonly Dictionary<uint, List<Seen>> Kept = new Dictionary<uint, List<Seen>>();
  static HashSet<uint> running = new HashSet<uint>();
  static void Remember() {
    HashSet<uint> now = new HashSet<uint>();
    IntPtr snapshot = CreateToolhelp32Snapshot(ProcessList, 0);
    Entry entry = new Entry();
    entry.Size = (uint)Marshal.SizeOf(typeof(Entry));
    for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry)) {
      now.Add(entry.Pid);
      if (running.Contains(entry.Pid)) {
        Seen last = Last(entry.Pid);
        if (last.Is.Parent == entry.Parent && last.Is.Name == entry.Name) continue;
        last.Gone = DateTime.UtcNow.ToFileTimeUtc();
      }
      if (!Kept.ContainsKey(entry.Pid)) Kept[entry.Pid] = new List<Seen>();
      Kept[entry.Pid].Add(new Seen { Is = entry, Started = Started(entry.Pid) });
    }
    CloseHandle(snapshot);
    foreach (uint pid in running) if (!now.Contains(pid)) Last(pid).Gone = DateTime.UtcNow.ToFileTimeUtc();
    running = now;
  }
  static Seen Last(uint pid) { List<Seen> under = Kept[pid]; return under[under.Count - 1]; }
  static long Started(uint pid) {
    IntPtr process = OpenProcess(QueryLimited, false, pid);
    if (process == IntPtr.Zero) return 0;
    long started, ended, kernel, user;
    bool told = GetProcessTimes(process, out started, out ended, out kernel, out user);
    CloseHandle(process);
    return told ? started : 0;
  }
  /// The program that had [pid] at [by], when a child of it started; 0 is a start Windows does not tell.
  static Seen Under(uint pid, long by) {
    List<Seen> under;
    if (!Kept.TryGetValue(pid, out under)) return null;
    for (int at = under.Count - 1; at >= 0; at--) if (by == 0 || under[at].Started <= by) return by <= under[at].Gone ? under[at] : null;
    return null;
  }
  static string Programs(uint pid) {
    StringBuilder programs = new StringBuilder();
    Seen one = Under(pid, 0);
    for (int depth = 0; depth < 32 && one != null; depth++, one = Under(one.Is.Parent, one.Started))
      programs.Append('|').Append(one.Is.Pid).Append('|').Append(one.Started).Append('|').Append(one.Is.Name);
    return programs.ToString();
  }
  static List<string> Look(HashSet<IntPtr> known, bool first) {
    List<string> fresh = new List<string>();
    Remember();
    EnumWindows(delegate (IntPtr window, IntPtr data) {
      StringBuilder name = new StringBuilder(256);
      GetClassName(window, name, name.Capacity);
      if (Array.IndexOf(Classes, name.ToString()) < 0 || (GetWindowLong(window, Style) & Visible) == 0 || !known.Add(window) || first) return true;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (!running.Contains(pid)) Remember();
      fresh.Add(name + Programs(pid));
      return true;
    }, IntPtr.Zero);
    return fresh;
  }
  public static void Watch(string ready, string stop) {
    HashSet<IntPtr> known = new HashSet<IntPtr>();
    Look(known, true);
    File.WriteAllText(ready, "");
    for (bool last = false; !last;) {
      last = File.Exists(stop);
      foreach (string window in Look(known, false)) Console.WriteLine(window);
      Thread.Sleep(40);
    }
  }
}
'@
[ConsoleWindows]::Watch($env:READY, $env:STOP)`

/** This account's choice of what shows a new console: Windows Terminal, which names no program of it, or the classic host. */
const STARTUP = 'HKCU\\Console\\%%Startup'
const DELEGATION = ['DelegationConsole', 'DelegationTerminal']
const CLASSIC = '{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}'

/** This account's choice: each value of DELEGATION, null for none. */
export interface ConsoleChoice { read(): Array<string | null>; write(values: Array<string | null>): void }

const REGISTRY: ConsoleChoice = {
  read: () => DELEGATION.map((name) => {
    try {
      return /REG_SZ\s+(\S+)/.exec(execFileSync('reg.exe', ['query', STARTUP, '/v', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }))?.[1] ?? null
    } catch { return null } // there is none
  }),
  write: (values) => DELEGATION.forEach((name, at) => {
    const value = values[at] ?? null
    const args = value === null ? ['delete', STARTUP, '/v', name, '/f'] : ['add', STARTUP, '/v', name, '/t', 'REG_SZ', '/d', value, '/f']
    try { execFileSync('reg.exe', args, { stdio: 'ignore', windowsHide: true }) } catch (error) { if (value !== null) throw error }
  }),
}

/** Where what a watch found is kept while it runs: this account's temporary folder. */
const SAVED = join(tmpdir(), 'harness-e2e-console-choice.json')

/** Makes new consoles the classic host's until the answer is called, which puts back what [choice] was. That is kept in
 *  [saved] first: a run killed midway never puts it back, and the next one does, before it reads. */
export function classicHost(saved = SAVED, choice: ConsoleChoice = REGISTRY): () => void {
  if (existsSync(saved)) {
    const left: unknown = JSON.parse(readFileSync(saved, 'utf8'))
    if (Array.isArray(left) && left.every((value) => value === null || typeof value === 'string')) choice.write(left)
  }
  const chosen = choice.read()
  writeFileSync(saved, JSON.stringify(chosen))
  choice.write(DELEGATION.map(() => CLASSIC))
  return () => {
    choice.write(chosen)
    rmSync(saved, { force: true })
  }
}

/** The console windows of ours a person would have seen during [work], each with the programs that led to it, one a line;
 *  one nobody can say whose it is counts. The computer's own are logged. Each console made meanwhile is the classic host's,
 *  which names its programs, as Windows Terminal does not (#5779); this account's choice is put back after. [dir]: for the
 *  watch's two files. */
export async function consoleWindowsDuring(dir: string, work: () => Promise<void>): Promise<string> {
  const ready = join(dir, 'ready'), stop = join(dir, 'stop')
  for (const file of [ready, stop]) rmSync(file, { force: true })
  const putBack = classicHost()
  const watch = runPowershellAsync(WATCH, { READY: ready, STOP: stop }, 170_000)
  try {
    await Promise.race([until('the watch for windows', () => existsSync(ready), 60_000), watch.then((ended) => { throw new Error(`The watch ended: ${ended.stderr}`) })])
    await work()
  } finally {
    writeFileSync(stop, '')
    putBack()
  }
  const { status, stdout, stderr } = await watch
  if (status !== 0 || stderr) throw new Error(`The watch failed (${status}): ${stderr}`)
  const windows = stdout.split(/\r?\n/).filter(Boolean).map((line) => readWindow(line, process.pid))
  for (const { says } of windows.filter(({ ours }) => !ours)) console.log(`[windows] not ours: ${says}`)
  return windows.filter(({ ours }) => ours).map(({ says }) => says).join('\n')
}
