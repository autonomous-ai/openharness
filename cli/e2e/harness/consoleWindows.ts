/**
 * The console windows a person would have seen on Windows during a check, and whose they are: a window this run opened is a
 * fault, one the computer opened by itself is not (#5772: `wsl`'s on CI's Windows ARM machine). The watch says which programs
 * led to each window; [readWindow] judges, on every platform alike.
 * What Harness starts through a service of Windows (its scheduled task, the uninstaller's last step through WMI) has no
 * program of this run above it and reads as the computer's: a check of those cannot use this.
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs'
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
 * A line of the watch: the window's class, then pid, start (a FILETIME, 0 when Windows does not tell) and name of each program
 * that led to it, the last one first. [ours]: the process [self] is one of them; or they end before Windows itself, so nobody
 * can say whose it is; or it is a console's host that a service started, which does not say for whom. Windows gives a program's pid to another once it has gone, so a parent that started after its child is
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
  return { ours, says: `${kind} of ${[...names, ...(ends ? [ends] : [])].join(' < ')}` }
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
  static Dictionary<uint, Entry> Processes() {
    Dictionary<uint, Entry> all = new Dictionary<uint, Entry>();
    IntPtr snapshot = CreateToolhelp32Snapshot(ProcessList, 0);
    Entry entry = new Entry();
    entry.Size = (uint)Marshal.SizeOf(typeof(Entry));
    for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry)) all[entry.Pid] = entry;
    CloseHandle(snapshot);
    return all;
  }
  static long Started(uint pid) {
    IntPtr process = OpenProcess(QueryLimited, false, pid);
    if (process == IntPtr.Zero) return 0;
    long started, ended, kernel, user;
    bool told = GetProcessTimes(process, out started, out ended, out kernel, out user);
    CloseHandle(process);
    return told ? started : 0;
  }
  static string Programs(uint pid) {
    Dictionary<uint, Entry> all = Processes();
    StringBuilder programs = new StringBuilder();
    Entry entry;
    for (int depth = 0; depth < 32 && all.TryGetValue(pid, out entry); depth++, pid = entry.Parent)
      programs.Append('|').Append(entry.Pid).Append('|').Append(Started(entry.Pid)).Append('|').Append(entry.Name);
    return programs.ToString();
  }
  static List<string> Look(HashSet<IntPtr> known, bool first) {
    List<string> fresh = new List<string>();
    EnumWindows(delegate (IntPtr window, IntPtr data) {
      StringBuilder name = new StringBuilder(256);
      GetClassName(window, name, name.Capacity);
      if (Array.IndexOf(Classes, name.ToString()) < 0 || (GetWindowLong(window, Style) & Visible) == 0 || !known.Add(window) || first) return true;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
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

/** The console windows of ours a person would have seen during [work], each with the programs that led to it, one a line.
 *  The computer's own are logged. [dir]: for the watch's two files. */
export async function consoleWindowsDuring(dir: string, work: () => Promise<void>): Promise<string> {
  const ready = join(dir, 'ready'), stop = join(dir, 'stop')
  for (const file of [ready, stop]) rmSync(file, { force: true })
  const watch = runPowershellAsync(WATCH, { READY: ready, STOP: stop }, 170_000)
  try {
    await Promise.race([until('the watch for windows', () => existsSync(ready), 60_000), watch.then((ended) => { throw new Error(`The watch ended: ${ended.stderr}`) })])
    await work()
  } finally {
    writeFileSync(stop, '')
  }
  const { status, stdout, stderr } = await watch
  if (status !== 0 || stderr) throw new Error(`The watch failed (${status}): ${stderr}`)
  const windows = stdout.split(/\r?\n/).filter(Boolean).map((line) => readWindow(line, process.pid))
  for (const { says } of windows.filter(({ ours }) => !ours)) console.log(`[windows] not ours: ${says}`)
  return windows.filter(({ ours }) => ours).map(({ says }) => says).join('\n')
}
