import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const checkInstall = readFileSync(join(process.cwd(), 'scripts', 'windows-ci', 'check-install.ps1'), 'utf8')
const windowsYml = readFileSync(join(process.cwd(), '..', '.github', 'workflows', 'windows.yml'), 'utf8')
const diagnosis = checkInstall.match(/^function Show-Diagnosis[\s\S]*?^}\n/m)?.[0] ?? ''
const watchPowerShell = process.platform === 'win32' ? 'powershell.exe' : process.env.HARNESS_TEST_POWERSHELL
// The supervisor needs .NET's ArgumentList, absent from Windows PowerShell 5.1. Do not substitute that shell.
const supervisorPowerShell = process.env.HARNESS_TEST_PWSH || (process.platform === 'win32'
  ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe') : undefined)

// Most cases here read the scripts as text: Linux CI has no PowerShell to run them. The `win32` cases run the real
// PowerShell, on the Windows jobs (windows.yml) and on the VM; the VM end to end (B5.14) ran the whole scripts.
describe('check-install.ps1', () => {
  // The VM end to end (task B5.14) found it: with ONE harness-pty.exe on the machine, `$hosts = Processes …` held a
  // single CimInstance, because PowerShell unrolls a function's array output. Windows PowerShell 5.1 gives a
  // CimInstance no `.Count`, so `if ($hosts.Count)` stayed false for the whole 30 s and the check printed "no
  // harness-pty.exe runs after creating a terminal" with the host running. It passed in B5.12 only because other
  // users' hosts were on that VM too. Every caller keeps the result an array with @( … ).
  it('keeps every Processes result an array, so one process still counts', () => {
    const calls = [...checkInstall.matchAll(/^.*\bProcesses\s+["'].*$/gm)].map(([line]) => line)
    expect(calls.length).toBeGreaterThan(0)
    for (const line of calls) expect(line, line).toMatch(/@\(\s*Processes\s/)
  })

  // The VM end to end (task B5.14) again: with a second Windows user's Harness running, the check printed "ok terminal …
  // on harness-pty pid 5028", the OTHER user's host, and counted that host's shell too. WMI lists every user's
  // processes by name, so the check would pass with this install's host missing. It now counts only hosts that run
  // from this install's own folder.
  it('counts only the terminal hosts that run from this install', () => {
    const hosts = checkInstall.split('\n').find((line) => /\$hosts = @\(Processes/.test(line)) ?? ''
    expect(hosts).toMatch(/ExecutablePath/)
    expect(hosts).toContain('StartsWith("$root\\"')
  })

  it.runIf(process.platform === 'win32')('counts one process as one under Windows PowerShell', () => {
    const fn = checkInstall.match(/^function Processes[\s\S]*?^}\n/m)?.[0]
    expect(fn).toBeTruthy()
    const script = `function Fail([string]$m) { Write-Output "FAIL $m"; exit 1 }\n${fn}\n$one = @(Processes "ProcessId=${process.pid}")\nWrite-Output $one.Count`
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()
    expect(out).toBe('1')
  })

  // E3.1 review: an open/probe child or an older version under this root could satisfy the dial watch gate.
  // Run the actual check with fake WMI results and time; no daemon or serial device is involved. Windows uses
  // PowerShell 5.1; HARNESS_TEST_POWERSHELL permits a limited local behavior check with PowerShell 7 elsewhere.
  it.skipIf(!watchPowerShell)('requires exactly one watch from the selected payload version, keeping one result an array', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'check-dial-watch-'))
    const root = join(scratch, "Nguyễn Văn A' & 100%", '.harness')
    const selected = `${root}\\runtime\\pty\\9.8.7\\harness-serial.exe`
    const processRow = (path: string | null, mode = 'watch') => ({ ExecutablePath: path, CommandLine: `"${path}" ${mode}` })
    const one = processRow(selected)
    const stale = processRow(`${root}\\runtime\\pty\\9.8.6\\harness-serial.exe`)
    const open = processRow(selected, 'open COM3')
    const probe = processRow(selected, 'probe COM3')
    const outside = processRow(`${scratch}\\another-install\\runtime\\pty\\9.8.7\\harness-serial.exe`)
    const misplaced = processRow(`${root}\\bin\\harness-serial.exe`)
    const cases = [
      { name: 'one selected watch', rows: [one], count: 1 },
      { name: 'case-insensitive selected path', rows: [processRow(selected.toUpperCase())], count: 1 },
      { name: 'one watch among unrelated children', rows: [stale, open, probe, outside, misplaced, processRow(null), one], count: 1 },
      { name: 'stale version only', rows: [stale], count: 0 },
      { name: 'open only', rows: [open], count: 0 },
      { name: 'probe only', rows: [probe], count: 0 },
      { name: 'watch in a later argument', rows: [processRow(selected, 'open COM3 watch')], count: 0 },
      { name: 'watch is only a prefix', rows: [processRow(selected, 'watch-other')], count: 0 },
      { name: 'another install only', rows: [outside], count: 0 },
      { name: 'wrong folder below this root', rows: [misplaced], count: 0 },
      { name: 'no watch', rows: [], count: 0 },
      { name: 'duplicate selected watches', rows: [one, one], count: 2 },
    ]
    const block = checkInstall.match(/^# The dial's watch[\s\S]*?(?=^# The PowerShell)/m)?.[0]
    expect(block).toBeTruthy()
    try {
      mkdirSync(join(root, 'runtime', 'pty'), { recursive: true })
      writeFileSync(join(root, 'runtime', 'pty', 'current-pty'), '9.8.7\r\n')
      for (const test of cases) {
        const rows = Buffer.from(JSON.stringify(test.rows)).toString('base64')
        const script = `
$ErrorActionPreference = 'Stop'
$root = '${root.replace(/'/g, "''")}'
# Windows PowerShell 5.1 emits the JSON array as one object; @() would nest the process rows.
$script:rows = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${rows}')))
function Processes([string]$filter) { $script:rows }
function Fail([string]$message) { Write-Output "FAIL $message"; exit 1 }
$script:clock = 0
function Get-Date { $script:clock++; if ($script:clock -eq 1) { [datetime]'2026-10-20T00:00:00' } else { [datetime]'2026-10-20T00:01:00' } }
function Start-Sleep { }
${block}
Write-Output ([pscustomobject]@{ Count = $watch.Count; IsArray = ($watch -is [array]) } | ConvertTo-Json -Compress)
`
        const result = spawnSync(watchPowerShell!, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 15_000 })
        expect(result.error, test.name).toBeUndefined()
        expect(result.status, `${test.name}: ${result.stdout}\n${result.stderr}`).toBe(test.count === 1 ? 0 : 1)
        if (test.count === 1) {
          expect(JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)!)).toEqual({ Count: 1, IsArray: true })
          expect(result.stdout).toContain('ok   the dial watch runs:')
        } else {
          expect(result.stdout, test.name).toContain(test.count === 0 ? 'FAIL no harness-serial.exe' : 'one watch was expected')
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 60_000)

  // Final review R1b-1: a task runs at Task Scheduler's priority 7, below normal, unless it says otherwise, and the
  // daemon and every agent inherit it. The install job proves the class of what the install started.
  it('checks that the daemon, the terminal host and its shells run at normal priority', () => {
    const at = checkInstall.indexOf('$slow = @($mine')
    expect(at).toBeGreaterThan(checkInstall.indexOf('$shells = @(Processes'))
    expect(checkInstall).toContain("Get-Process -Name 'harness-pty', 'node'")
    expect(checkInstall).toContain('@($hosts.ProcessId) + @($shells.ProcessId)')
    expect(checkInstall.slice(at)).toMatch(/PriorityClass\)" -ne 'Normal'/)
    expect(checkInstall).toMatch(/Fail "no node\.exe from \$root runs/)
    // And the task as Task Scheduler registered it, whether or not the task started the daemon on this runner.
    expect(checkInstall).toContain("-notmatch '<Priority>4</Priority>'")
    // Read as harnessd/platform.ts reads it: lines joined, NULs dropped (UTF-16 in a pipe), never Out-String (re-review P1, P2).
    expect(checkInstall).toContain('$registered = (@(schtasks.exe /Query /TN $task /XML) -join "`n") -replace "`0", \'\'')
    expect(checkInstall).toContain('$logon = (@(schtasks.exe /Query /TN $logonTask /XML) -join "`n") -replace "`0", \'\'')
    expect(checkInstall).not.toMatch(/schtasks\.exe [^\n]*\/XML \| Out-String/)
  })

  // The follower's RAM (docs/plans/2026-11-27-windows-follower-ram-design.md): the install job runs the real inbox.mjs
  // through the real harness.exe, the one place a Windows build shows it.
  it('checks the installed follower: inbox.mjs in the version folder, and {"off":true} with exit 0 through harness.exe', () => {
    const at = checkInstall.indexOf('device claude inbox not-a-session-id')
    expect(at).toBeGreaterThan(checkInstall.indexOf('ok   version'))
    expect(checkInstall).toMatch(/Test-Path -PathType Leaf -LiteralPath \(Join-Path \$root "cli\\\$Version\\inbox\.mjs"\)/)
    const check = checkInstall.slice(at, checkInstall.indexOf('\n# This user\'s own task'))
    expect(check).toContain('$LASTEXITCODE')
    expect(check).toContain("-ne '{\"off\":true}'")
    expect(check).toContain('Write-Host "ok   the follower answers {`"off`":true} from cli\\$Version\\inbox.mjs"')
    // A Fail names the exit code, never the follower's output.
    expect(check).not.toMatch(/Fail "[^"\n]*\$out/)
  })

  it('stays ASCII, which Windows PowerShell reads a .ps1 without a BOM in', () => {
    expect(checkInstall).toMatch(/^[\x00-\x7f]*$/)
  })

  // Run 39083518767 failed with "no harness-pty.exe runs" and nothing else: its log artifact was empty, so it could not
  // say whether the host never started or ran uncounted. Every FAIL now prints the evidence first.
  describe('on a FAIL', () => {
    it('prints the diagnosis before it exits', () => {
      expect(checkInstall).toMatch(/^function Fail\(\[string\]\$message\) \{ Write-Host "FAIL \$message"; Show-Diagnosis; exit 1 \}$/m)
      expect(checkInstall.indexOf('function Show-Diagnosis')).toBeLessThan(checkInstall.indexOf('function Fail'))
    })

    it('never fails from inside the diagnosis: no Fail, no Processes (whose WMI failure calls Fail), no exit', () => {
      expect(diagnosis).toBeTruthy()
      expect(diagnosis).not.toMatch(/\bFail\b|\bProcesses\b|\bexit\b/)
      expect(diagnosis).toContain("$ErrorActionPreference = 'Continue'")
    })

    it('shows the status, the local API, the processes, the host and every log tail', () => {
      expect(diagnosis).toContain('& $harness status')
      expect(diagnosis).toContain('/api/status')
      expect(diagnosis).toContain('discoveryError')
      expect(diagnosis).toContain("Get-Process -Name 'harness*'")
      expect(diagnosis).toContain('current-pty')
      for (const tree of ["'cli\\data'", "'pty\\logs'", "'logs'"]) expect(diagnosis).toContain(tree)
      expect(diagnosis).toContain('-Tail 80')
    })

    it('never prints the host\'s token from its discovery file', () => {
      const read = diagnosis.split('\n').filter((line) => line.includes('pty-host-') || line.includes('ConvertFrom-Json'))
      expect(read.join('\n')).toContain('ConvertFrom-Json | Select-Object protocol, pid, version, endpoint |')
      expect(diagnosis).not.toMatch(/\.token\b|Select-Object[^|]*\btoken\b/)
    })

    it('asks only the local API that status names', () => {
      expect(diagnosis).not.toContain('18473')
    })

    it.runIf(process.platform === 'win32')('runs to its end with nothing installed, under Windows PowerShell', () => {
      const home = mkdtempSync(join(tmpdir(), 'check-install-'))
      try {
        const script = `$root = '${home}'\n$harness = '${join(home, 'bin', 'harness.exe')}'\n${diagnosis}\nShow-Diagnosis\nWrite-Output 'diagnosis done'`
        const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' })
        expect(out).toContain('diagnosis done')
        expect(out).toContain('harness status names no local api')
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }, 30_000)
  })
})

describe('the install job', () => {
  // Keep the artifact contract even though the bounded collector now retains content-free summaries, not raw logs.
  it('uploads the logs it kept, dot folders and all', () => {
    const keep = windowsYml.match(/- name: Keep the logs[\s\S]*?\n {6}- /)?.[0] ?? ''
    expect(keep).toContain("opencode.mjs') logs")
    expect(keep).not.toMatch(/Get-ChildItem|Copy-Item|Get-Content/)
    // \r?: a Windows checkout may have the workflow in CRLF (core.autocrlf; .gitattributes pins only .ps1 and .cmd).
    const upload = windowsYml.match(/- uses: actions\/upload-artifact@v4\r?\n(?: {8}[^\n]*\n)+/g)?.find((step) => step.includes('install-logs-')) ?? ''
    expect(upload).toContain('include-hidden-files: true')
  })

  it('runs these checks on Windows, where the PowerShell ones run at all', () => {
    expect(windowsYml).toContain("'src/scripts/windowsCiChecks.spec.ts'")
    expect(windowsYml).toContain("'src/scripts/opencodeCi.spec.ts'")
  })
})

// release.yml pty-signatures: before a terminal host reaches production, Windows' own check of every file's signature.
// From 2026-11-04 to 11-09 production named an unsigned host, and Smart App Control blocked Harness's own start.
describe('check-pty-signatures.ps1', () => {
  const script = join(process.cwd(), 'scripts', 'windows-ci', 'check-pty-signatures.ps1')
  const text = readFileSync(script, 'utf8')

  it('uses install.ps1\'s own check, never a variable install.ps1\'s [string]$Manifest parameter would turn into a string', () => {
    expect(text).toContain(". (Join-Path $PSScriptRoot '..\\install.ps1')")
    expect(text).toContain('Get-HarnessPtySignatureProblems $unpacked')
    expect(text).not.toMatch(/^\s*\$manifest\s*=/im)
    // Windows PowerShell 5.1's Out-File -Encoding utf8 starts the empty GITHUB_OUTPUT with a BOM: the output would be
    // read as "BOM + signed_zips", and every promote refused.
    expect(text).toContain('[IO.File]::AppendAllText($env:GITHUB_OUTPUT, "signed_zips=$line`n")')
    expect(text).not.toMatch(/Out-File[^\n]*GITHUB_/)
    expect(text.split(/\r?\n/).filter((line) => /[^\t\r\x20-\x7e]/.test(line))).toEqual([])
  })

  /** A local manifest naming one zip of [files] (name -> bytes) for both architectures, as version 9.9.9. */
  function manifestOf(files: Record<string, Buffer>): string {
    const dir = mkdtempSync(join(tmpdir(), 'harness-pty-sig-check-'))
    mkdirSync(join(dir, 'p'))
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, 'p', name), bytes)
    execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-cf', join(dir, 'x.zip'), ...Object.keys(files)], { cwd: join(dir, 'p') })
    const zip = readFileSync(join(dir, 'x.zip'))
    const entry = { version: '9.9.9', url: join(dir, 'x.zip'), sha256: createHash('sha256').update(zip).digest('hex'), size: zip.length }
    writeFileSync(join(dir, 'm.json'), JSON.stringify({ pty: { 'win32-x64': entry, 'win32-arm64': entry } }))
    return join(dir, 'm.json')
  }
  const names = ['harness-pty.exe', 'harness-launch.exe', 'harness.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe', 'harness-tui.exe']
  const check = (manifest: string, version = '9.9.9') => spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Version', version, '-ManifestUrl', manifest], {
    encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', HARNESS_ALLOW_UNSIGNED: '1' }, timeout: 120_000,
  })

  it.runIf(process.platform === 'win32')('refuses unsigned files, and files signed by someone else, naming each; HARNESS_ALLOW_UNSIGNED changes nothing', () => {
    const unsigned = check(manifestOf(Object.fromEntries(names.map((name) => [name, Buffer.from(name)]))))
    expect(unsigned.status).toBe(1)
    for (const key of ['win32-x64', 'win32-arm64']) for (const name of names) expect(unsigned.stdout).toContain(`::error::${key}: ${name} is UnknownError`)
    expect(unsigned.stdout).not.toContain('PTY_SIGNED_ZIPS=')
    // Two of them validly signed, by the OpenJS Foundation (node.exe, 80 MB: two copies keep the zip small).
    const node = readFileSync(process.execPath)
    const other = check(manifestOf(Object.fromEntries(names.map((name) => [name, ['harness-launch.exe', 'conpty.dll'].includes(name) ? node : Buffer.from(name)]))))
    expect(other.status).toBe(1)
    expect(other.stdout).toContain("::error::win32-x64: harness-launch.exe is signed by 'OpenJS Foundation', not 'AUTONOMOUS INC.'")
    expect(other.stdout).toContain("::error::win32-x64: conpty.dll is signed by 'OpenJS Foundation', not 'Microsoft Corporation'")
  }, 240_000)

  it.runIf(process.platform === 'win32')('refuses a manifest that names another version', () => {
    const wrong = check(manifestOf({ 'harness.exe': Buffer.from('x') }), '9.9.8')
    expect(wrong.status).toBe(1)
    expect(wrong.stdout).toContain('::error::win32-x64: the staging manifest names 9.9.9, not 9.9.8')
  }, 120_000)
})

describe('opencode-supervise.ps1', () => {
  const script = join(process.cwd(), 'scripts', 'windows-ci', 'opencode-supervise.ps1')
  const source = readFileSync(script, 'utf8')

  it('uses a retained direct child, literal arguments and inherited output only', () => {
    expect(source).toContain('#Requires -Version 7.0')
    expect(source).toContain('$start.FileName = $NodePath')
    expect(source).toContain('[IO.Path]::IsPathFullyQualified($NodePath)')
    expect(source).toContain('[IO.Path]::IsPathFullyQualified($HelperPath)')
    expect(source).toContain('$start.UseShellExecute = $false')
    expect(source).toContain('$start.CreateNoWindow = $true')
    expect(source).toContain('$start.RedirectStandardInput = $true')
    expect(source).toContain('$Child.StandardInput.Close()')
    expect(source.indexOf('$null = $Child.Handle')).toBeLessThan(source.indexOf('$Child.StandardInput.Close()'))
    expect(source.indexOf('$Child.StandardInput.Close()')).toBeLessThan(source.indexOf('$Child.WaitForExit('))
    expect(source).toContain('$start.ArgumentList.Add($HelperPath)')
    expect(source).toContain("$start.ArgumentList.Add('bind')")
    expect(source).toContain('$start.ArgumentList.Add($Folder)')
    expect(source.indexOf('$null = $Child.Handle')).toBeLessThan(source.indexOf('$Child.WaitForExit('))
    expect(source).toContain('$Child.Kill()')
    expect(source).not.toMatch(/\.Kill\(\s*[^)\s]|WaitForExit\(\s*\)|RedirectStandard(?:Output|Error)|StandardInput\.Write|ReadToEnd|BeginOutputReadLine|Start-Process|Stop-Process|Get-Process|taskkill|cmd\.exe/i)
    expect(source).toContain('[int]$TimeoutMs = 480000')
    expect(source).toContain('[int]$StopWaitMs = 5000')
    expect(source).toContain('$runDeadline = $TimeoutMs - $StopWaitMs')
    expect(source).toContain("$MyInvocation.InvocationName -ne '.'")
  })

  // File-backed output also bounds the test harness: a child inheriting a pipe cannot hold spawnSync's drain open.
  function runPowerShell(scratch: string, args: string[], env: NodeJS.ProcessEnv = {}) {
    const output = join(scratch, 'supervisor-output.txt')
    const fd = openSync(output, 'w')
    const started = Date.now()
    try {
      const result = spawnSync(supervisorPowerShell!, ['-NoProfile', '-NonInteractive', ...args], {
        stdio: ['ignore', fd, fd], windowsHide: true, timeout: 20_000,
        env: { ...process.env, ...env },
      })
      return { ...result, output: readFileSync(output, 'utf8'), elapsed: Date.now() - started }
    } finally { closeSync(fd) }
  }

  /** A read-only presence probe. A reused PID causes a conservative failure, never a signal to another process. */
  async function confirmRecordedExit(pidFile: string): Promise<boolean> {
    const until = Date.now() + 15_000
    while (Date.now() < until) {
      if (existsSync(pidFile)) {
        const pid = Number(readFileSync(pidFile, 'utf8'))
        if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false
        try { process.kill(pid, 0) } catch (error) {
          return (error as NodeJS.ErrnoException).code === 'ESRCH'
        }
      }
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    return false
  }

  /** Only a ChildProcess owned directly by this test may be signalled during cleanup. */
  async function stopOwnedChild(child: ReturnType<typeof spawn>): Promise<boolean> {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return true
    child.on('error', () => {}) // A failed kill still needs exit confirmation, not an uncaught error.
    const exited = new Promise<boolean>(resolve => {
      const done = () => { clearTimeout(timer); child.removeListener('exit', done); resolve(true) }
      const timer = setTimeout(() => { child.removeListener('exit', done); resolve(false) }, 5_000)
      child.once('exit', done)
    })
    try { child.kill('SIGKILL') } catch { /* Await the exit even when the kill request fails. */ }
    return exited
  }

  it.skipIf(!supervisorPowerShell)('bounds all waits, retains identity and keeps timeout failure across exit races', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'opencode-supervisor-fake-'))
    try {
      const result = runPowerShell(scratch, ['-Command', `
$ErrorActionPreference = 'Stop'
. $env:SUPERVISOR_SCRIPT
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
public sealed class ProbeClock { public long ElapsedMilliseconds { get; set; } }
public sealed class ProbeChild {
    public ProbeClock Clock;
    public string Mode;
    public bool Retained;
    public bool HasExited { get; set; }
    public int ExitCode { get { return Mode == "nonzero" ? 17 : 0; } }
    public int Kills;
    public int StdinCloses;
    public bool StdinClosed;
    public ProbeInput StandardInput { get { return new ProbeInput(this); } }
    public List<int> Waits = new List<int>();
    public IntPtr Handle { get {
        Retained = true;
        if (Mode == "slowStart") Clock.ElapsedMilliseconds += 23;
        if (Mode == "expired") Clock.ElapsedMilliseconds += 101;
        return new IntPtr(1);
    } }
    public bool WaitForExit(int ms) {
        if (!Retained || ms < 0) throw new Exception("invalid wait");
        Waits.Add(ms);
        if (Mode.StartsWith("stdinClose")) {
            if (Mode == "stdinCloseUnconfirmed") { Clock.ElapsedMilliseconds += ms; return false; }
            HasExited = true;
            return true;
        }
        if (Waits.Count == 1) {
            if (Mode == "success" || Mode == "nonzero") { HasExited = true; return true; }
            Clock.ElapsedMilliseconds += ms;
            if (Mode == "lateExit") { Clock.ElapsedMilliseconds++; HasExited = true; return true; }
            return false;
        }
        if (Mode == "unconfirmed" || Mode == "killFailed") { Clock.ElapsedMilliseconds += ms; return false; }
        HasExited = true;
        return true;
    }
    public void Kill() {
        Kills++;
        if (Mode == "killRace") { HasExited = true; throw new InvalidOperationException("already exited"); }
        if (Mode == "killFailed" || Mode == "stdinCloseUnconfirmed") throw new InvalidOperationException("stop failed");
    }
}
public sealed class ProbeInput {
    private readonly ProbeChild Child;
    public ProbeInput(ProbeChild child) { Child = child; }
    public void Close() {
        if (!Child.Retained) throw new InvalidOperationException("handle not retained before stdin close");
        Child.StdinCloses++;
        if (Child.Mode.StartsWith("stdinClose")) {
            if (Child.Mode == "stdinCloseExited") Child.HasExited = true;
            if (Child.Mode == "stdinCloseUnconfirmed") Child.Clock.ElapsedMilliseconds += 95;
            throw new InvalidOperationException("stdin close failed");
        }
        Child.StdinClosed = true;
    }
}
'@
$rows = foreach ($mode in @('success', 'nonzero', 'hang', 'lateExit', 'unconfirmed', 'killRace', 'killFailed', 'slowStart', 'expired', 'stdinCloseConfirmed', 'stdinCloseExited', 'stdinCloseUnconfirmed')) {
    $clock = [ProbeClock]::new()
    $child = [ProbeChild]::new()
    $child.Clock = $clock
    $child.Mode = $mode
    $code = Wait-OpenCodeProcess -Child $child -Clock $clock -TimeoutMs 100 -StopWaitMs 20
    [pscustomobject]@{ Mode = $mode; Code = $code; Kills = $child.Kills; Waits = @($child.Waits.ToArray()); Retained = $child.Retained; Elapsed = $clock.ElapsedMilliseconds; StdinCloses = $child.StdinCloses; StdinClosed = $child.StdinClosed }
}
'RESULT=' + (ConvertTo-Json -InputObject @($rows) -Compress -Depth 4)
`], { SUPERVISOR_SCRIPT: script })
      expect(result.error, result.output).toBeUndefined()
      expect(result.status, result.output).toBe(0)
      const rowLine = result.output.split(/\r?\n/).find((line) => line.startsWith('RESULT='))
      expect(rowLine, result.output).toBeDefined()
      const rows = JSON.parse(rowLine!.slice(7))
      const expected = [
        ['success', 0, 0, [80], 0], ['nonzero', 17, 0, [80], 0],
        ['hang', 124, 1, [80, 20], 80], ['lateExit', 124, 0, [80, 19], 81],
        ['unconfirmed', 125, 1, [80, 20], 100], ['killRace', 124, 1, [80, 20], 80],
        ['killFailed', 125, 1, [80, 20], 100], ['slowStart', 124, 1, [57, 20], 80],
        ['expired', 124, 1, [0, 0], 101],
        ['stdinCloseConfirmed', 125, 1, [20], 0], ['stdinCloseExited', 125, 0, [20], 0],
        ['stdinCloseUnconfirmed', 125, 1, [5], 100],
      ]
      expect(rows, result.output).toEqual(expected.map(([Mode, Code, Kills, Waits, Elapsed]) => ({
        Mode, Code, Kills, Waits, Elapsed, Retained: true, StdinCloses: 1, StdinClosed: !String(Mode).startsWith('stdinClose'),
      })))
      expect(result.output).toContain('helper exit unconfirmed within the total deadline')
      expect(result.output).toContain('stop raced exit or failed')
    } finally { rmSync(scratch, { recursive: true, force: true }) }
  }, 30_000)

  it.skipIf(!supervisorPowerShell)('closes stdin to EOF, forwards literal arguments and output, and propagates nonzero exit', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'opencode-supervisor-real-'))
    const root = join(scratch, "Nguyễn Văn A' & 100%")
    // A double quote cannot occur in a Windows filename; it can still be passed literally as folder data.
    const folder = join(root, 'folder "quoted" & %PATH%')
    mkdirSync(root)
    const helper = join(root, "bind ' & %.mjs")
    let helperExited = true
    try {
      writeFileSync(helper, `import { writeFileSync } from 'node:fs';
setTimeout(() => process.exit(98), 12000).unref();
writeFileSync(process.env.PROBE_PID, String(process.pid));
let inputBytes = 0;
const inputDeadline = setTimeout(() => { console.error('stdin EOF deadline'); process.exit(97) }, 6000);
process.stdin.on('data', chunk => { inputBytes += chunk.length });
process.stdin.once('end', () => {
  clearTimeout(inputDeadline);
  console.log('stdin-eof:' + inputBytes);
  console.log(JSON.stringify(process.argv.slice(2)));
  console.error('helper-stderr');
  process.exitCode = inputBytes === 0 ? Number(process.env.PROBE_EXIT) : 96;
});
process.stdin.resume();`)
      for (const code of [0, 17]) {
        const pidFile = join(scratch, String(code) + '.pid')
        helperExited = false
        try {
          const result = runPowerShell(scratch, ['-File', script, '-NodePath', process.execPath, '-HelperPath', helper,
            '-Folder', folder, '-TimeoutMs', '8000', '-StopWaitMs', '1000'], { PROBE_EXIT: String(code), PROBE_PID: pidFile })
          expect(result.error, result.output).toBeUndefined()
          expect(result.status, result.output).toBe(code)
          const argv = result.output.split(/\r?\n/).find((line) => line.startsWith('["bind"'))
          expect(argv, result.output).toBeDefined()
          expect(JSON.parse(argv!), result.output).toEqual(['bind', folder])
          expect(result.output).toContain('stdin-eof:0')
          expect(result.output).toContain('helper-stderr')
          expect(result.output).not.toContain('timed out')
        } finally {
          helperExited = await confirmRecordedExit(pidFile)
          if (!helperExited) throw new Error(`helper exit unconfirmed; scratch preserved at ${scratch}`)
        }
      }
    } finally {
      if (!helperExited) throw new Error(`helper exit unconfirmed; scratch preserved at ${scratch}`)
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 90_000)

  it.skipIf(!supervisorPowerShell)('ends hung and exit-held helpers but leaves an unrelated Node sentinel alive', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'opencode-supervisor-hang-'))
    const helper = join(scratch, 'hang.mjs')
    const sentinel = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(98), 60000)'], { stdio: 'ignore', windowsHide: true })
    let helpersExited = true
    try {
      await once(sentinel, 'spawn')
      // Install an independent finite lifetime before writing the receipt. A broken supervisor cannot leave this
      // deliberately hung fixture alive indefinitely; its receipt is used only for signal-0 observation, never kills.
      writeFileSync(helper, `import { writeFileSync } from 'node:fs';
setTimeout(() => process.exit(98), 12000);
writeFileSync(process.env.PROBE_PID, String(process.pid));
if (process.env.PROBE_MODE === 'exit-held') { console.log('bound; work done'); process.exitCode = 0 }
setInterval(() => {}, 1000)`)
      for (const mode of ['hang', 'exit-held']) {
        const pidFile = join(scratch, mode + '.pid')
        helpersExited = false
        try {
          const result = runPowerShell(scratch, ['-File', script, '-NodePath', process.execPath, '-HelperPath', helper,
            '-Folder', scratch, '-TimeoutMs', '4000', '-StopWaitMs', '1000'], { PROBE_PID: pidFile, PROBE_MODE: mode })
          expect(result.error, result.output).toBeUndefined()
          expect(result.status, result.output).toBe(124)
          expect(result.output).toContain('bind timed out')
          expect(result.output).not.toContain('exit unconfirmed')
          if (mode === 'exit-held') expect(result.output).toContain('bound; work done')
          expect(result.elapsed).toBeLessThan(15_000)
          const pid = Number(readFileSync(pidFile, 'utf8'))
          expect(pid).toBeGreaterThan(0)
          // The supervisor must have confirmed exit already, not merely leave it to the fail-safe below.
          expect(() => process.kill(pid, 0)).toThrow()
          expect(sentinel.exitCode).toBeNull()
          expect(sentinel.kill(0)).toBe(true)
        } finally {
          // Applies even when PowerShell times out, the PID receipt is missing, or an assertion throws.
          helpersExited = await confirmRecordedExit(pidFile)
          if (!helpersExited) throw new Error(`helper exit unconfirmed; scratch preserved at ${scratch}`)
        }
      }
    } finally {
      const sentinelExited = await stopOwnedChild(sentinel)
      if (!helpersExited || !sentinelExited) throw new Error(`fixture exit unconfirmed; scratch preserved at ${scratch}`)
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 90_000)

  it.skipIf(!supervisorPowerShell)('bounds an actual launch failure without touching an unrelated sentinel', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'opencode-supervisor-no-exe-'))
    const missing = join(scratch, 'absolute-missing-node.exe')
    const sentinel = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(98), 60000)'], { stdio: 'ignore', windowsHide: true })
    try {
      await once(sentinel, 'spawn')
      const result = runPowerShell(scratch, ['-File', script, '-NodePath', missing, '-HelperPath', script,
        '-Folder', scratch, '-TimeoutMs', '4000', '-StopWaitMs', '1000'])
      expect(result.error, result.output).toBeUndefined()
      expect(result.status, result.output).toBe(125)
      expect(result.output).toContain('could not start the helper')
      expect(result.elapsed).toBeLessThan(15_000)
      expect(sentinel.exitCode).toBeNull()
      expect(sentinel.kill(0)).toBe(true)
    } finally {
      if (!await stopOwnedChild(sentinel)) throw new Error(`sentinel exit unconfirmed; scratch preserved at ${scratch}`)
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 30_000)

  it.skipIf(!supervisorPowerShell)('rejects relative executable paths and invalid budgets before launching', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'opencode-supervisor-invalid-'))
    try {
      for (const [node, timeout, stop] of [['node', '100', '20'], [process.execPath, '20', '20'], [process.execPath, '0', '1']]) {
        const result = runPowerShell(scratch, ['-File', script, '-NodePath', node, '-HelperPath', script,
          '-Folder', scratch, '-TimeoutMs', timeout, '-StopWaitMs', stop])
        expect(result.error, result.output).toBeUndefined()
        expect(result.status, result.output).not.toBe(0)
      }
    } finally { rmSync(scratch, { recursive: true, force: true }) }
  }, 70_000)
})


describe('installer failure cleanup', () => {
  const normalized = windowsYml.replace(/\r\n/g, '\n')
  const installJob = normalized.slice(normalized.indexOf('  install:'))
  const steps = installJob.split(/^      - /m).slice(1)
  const step = (id: string) => steps.find(text => text.includes(`        id: ${id}\n`)) ?? ''
  const body = (text: string) => (text.split('        run: |\n')[1] ?? '').replace(/^          /gm, '')
  const attempted = "always() && (steps.install.outcome == 'success' || steps.install.outcome == 'failure' || steps.install.outcome == 'cancelled')"

  it('runs both cleanup steps after an attempted install, independent of optional failures or one another', () => {
    expect(step('install')).toBeTruthy()
    expect(installJob).toContain('timeout-minutes: 30')
    for (const id of ['uninstall', 'verify-uninstall']) {
      expect(step(id)).toContain(`if: ${attempted}`)
      expect(step(id)).not.toContain('continue-on-error')
      expect(step(id)).toMatch(/timeout-minutes: \d+/)
    }
    expect(steps.indexOf(step('verify-uninstall'))).toBeGreaterThan(steps.indexOf(step('uninstall')))
    expect(body(step('uninstall'))).toContain('uninstall --yes')
    expect(body(step('uninstall'))).not.toMatch(/Test-Path|Get-Content|Write-Host/)
    expect(body(step('verify-uninstall'))).toContain('check-uninstall.ps1')
  })

  it('keeps the x64 probe optional and ARM refusal required; uploads even on tolerated failure', () => {
    expect(step('opencode-bind')).toContain('continue-on-error: true')
    expect(step('opencode-bind')).toContain('timeout-minutes: 10')
    expect(step('opencode-bind')).toContain("if: matrix.arch == 'x64'")
    expect(step('opencode-bind')).toContain('opencode-supervise.ps1 -NodePath')
    expect(step('opencode-refused')).toContain("if: matrix.arch == 'arm64'")
    expect(step('opencode-refused')).not.toContain('continue-on-error')
    const upload = steps.find(text => text.includes('name: install-logs-')) ?? ''
    expect(upload).toContain("steps.opencode-bind.outcome == 'failure'")
    expect(upload).toContain("steps.opencode-install.outcome == 'failure'")
    expect(upload).toContain('always() && (failure() || cancelled()')
  })

  it('keeps diagnostic upload best-effort without weakening mandatory cleanup', () => {
    const upload = step('upload-install-logs')
    expect(upload).toContain('uses: actions/upload-artifact@v4')
    expect(upload).toContain('continue-on-error: true')
    expect(upload).toContain('timeout-minutes: 3')
    const warning = steps.find(text => text.includes("if: always() && steps.upload-install-logs.outcome == 'failure'")) ?? ''
    expect(warning).toContain('::warning::')
    expect(warning).toContain('continue-on-error: true')
    expect(warning).toContain('timeout-minutes: 1')
    for (const id of ['uninstall', 'verify-uninstall']) expect(step(id)).not.toContain('continue-on-error')
  })

  // Run the exact workflow bodies with only the uninstall executable replaced by a disposable fixture.
  // GHA's always() conditions are checked above; a separate step retains a failure even if the next step succeeds.
  it.runIf(process.platform === 'win32')('attempts verification after uninstall errors and keeps the earlier failure', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'installer-cleanup-'))
    const root = join(scratch, "Nguyễn Văn A' & 100%")
    const checks = join(root, 'cli', 'scripts', 'windows-ci')
    mkdirSync(checks, { recursive: true })
    const fake = join(root, 'uninstall.ps1')
    const receipt = join(root, 'calls.txt')
    const uninstall = body(step('uninstall'))
    const command = '& "$env:USERPROFILE\\.harness\\bin\\harness.exe"'
    expect(uninstall.split(command)).toHaveLength(2)
    const replaced = uninstall.replace(command, '& $env:FAKE_UNINSTALL')
    writeFileSync(fake, "[IO.File]::AppendAllText($env:CALLS, 'uninstall;'); exit ([int]$env:UNINSTALL_CODE)")
    writeFileSync(join(checks, 'check-uninstall.ps1'), "param([string]$HookFiles)\n[IO.File]::AppendAllText($env:CALLS, 'verify;'); exit ([int]$env:VERIFY_CODE)")
    try {
      for (const [prior, remove, verify] of [[0, 0, 0], [1, 0, 0], [0, 17, 0], [0, 0, 19], [1, 17, 19]]) {
        writeFileSync(receipt, '')
        const program = `
$ErrorActionPreference = 'Stop'
$failed = [int]$env:PRIOR_FAILED
try {
${replaced}
} catch { $failed = 1 }
try {
${body(step('verify-uninstall'))}
} catch { $failed = 1 }
exit $failed
`
        const result = spawnSync(supervisorPowerShell!, ['-NoProfile', '-NonInteractive', '-Command', program], {
          env: { ...process.env, USERPROFILE: root, GITHUB_WORKSPACE: root, FAKE_UNINSTALL: fake, CALLS: receipt,
            PRIOR_FAILED: String(prior), UNINSTALL_CODE: String(remove), VERIFY_CODE: String(verify) },
          encoding: 'utf8', windowsHide: true, timeout: 20_000,
        })
        expect(result.error).toBeUndefined()
        expect(result.status, result.stdout + result.stderr).toBe(prior || remove || verify ? 1 : 0)
        expect(readFileSync(receipt, 'utf8')).toBe('uninstall;verify;')
      }
    } finally { rmSync(scratch, { recursive: true, force: true }) }
  }, 120_000)
})

// Get-Command with Application can return every PATH installation; neither a [string] parameter nor & accepts that list.
describe('workflow Node executable resolution', () => {
  const steps = windowsYml.replace(/\r\n/g, '\n').split(/^      - /m)
  const callers = ['opencode-bind', 'keep-logs'].map(id => {
    const step = steps.find(text => text.includes(`        id: ${id}\n`)) ?? ''
    const body = (step.split('        run: |\n')[1] ?? '').replace(/^          /gm, '')
    return { id, body }
  })

  it('selects and validates one precedence-selected path before either invocation', () => {
    for (const { id, body } of callers) {
      expect(body, id).toContain('$commands = @(Get-Command -Name node.exe -CommandType Application -TotalCount 1 -ErrorAction Stop)')
      expect(body, id).toContain("if ($commands.Count -ne 1) { throw 'Expected one Node executable' }")
      expect(body, id).toContain('$node = $commands[0].Path')
      for (const check of ['$node -isnot [string]', '[string]::IsNullOrWhiteSpace($node)', '[IO.Path]::IsPathFullyQualified($node)', '[IO.File]::Exists($node)']) {
        expect(body, id).toContain(check)
        expect(body.indexOf(check), id).toBeLessThan(body.indexOf('\n& '))
      }
      expect(body, id).toContain("throw 'Node executable resolution failed'")
      expect(body, id).not.toMatch(/\.Source|\$env:PATH\s*=|node\s+-p|Out-String|\$commands\s*-join/i)
    }
    expect(callers[0].body).toContain('opencode-supervise.ps1 -NodePath $node')
    expect(callers[1].body).toContain('& $node (Join-Path')
  })

  // Only PowerShell itself is started. Fake executables are looked up, never run; the invocation test uses .ps1 recorders.
  async function runFixture(scratch: string, program: string) {
    const output = join(scratch, 'output.txt')
    const fd = openSync(output, 'w')
    try {
      const child = spawn(supervisorPowerShell!, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')], {
        cwd: scratch, stdio: ['ignore', fd, fd], windowsHide: true,
        env: { ...process.env, RUNNER_TEMP: scratch, GITHUB_WORKSPACE: scratch },
      })
      const result = await new Promise<{ confirmed: boolean; code: number | null; error: string | null }>(resolve => {
        let failure: string | null = null
        let confirmation: ReturnType<typeof setTimeout> | undefined
        const finish = (confirmed: boolean, code: number | null) => {
          clearTimeout(deadline); clearTimeout(confirmation)
          resolve({ confirmed, code, error: failure })
        }
        const deadline = setTimeout(() => {
          failure = 'PowerShell fixture timed out'
          // This exact child handle is the only kill target. Do not remove scratch until its exit is confirmed.
          confirmation = setTimeout(() => finish(false, null), 5_000)
          try { child.kill('SIGKILL') } catch { /* Still require the exit event. */ }
        }, 20_000)
        child.once('error', error => { failure = error.message })
        child.once('exit', code => finish(true, code))
        child.once('close', code => { if (!child.pid) finish(true, code) })
      })
      return { ...result, output: result.confirmed ? readFileSync(output, 'utf8') : '' }
    } finally { closeSync(fd) }
  }
  const psString = (value: string) => `'${value.replace(/'/g, "''")}'`

  it.runIf(process.platform === 'win32')('uses actual PATH precedence, including reversed spaces and Unicode paths, without launching Node', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'node-resolution-path-'))
    let confirmed = false
    try {
      const paths = [join(scratch, "first Nguyễn ' &", 'node.exe'), join(scratch, 'second space', 'node.exe')]
      for (const file of paths) { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, '') }
      const blocks = callers.map(({ id, body }) => {
        const at = body.indexOf('\n& ')
        expect(at, id).toBeGreaterThan(0)
        return `[pscustomobject]@{ Id = ${psString(id)}; Code = ${psString(body.slice(0, at))} }`
      }).join(',\n')
      const result = await runFixture(scratch, `
$ErrorActionPreference = 'Stop'
$original = $env:PATH
$rows = @()
try {
  foreach ($order in @(@(${paths.map(psString).join(',')}), @(${[...paths].reverse().map(psString).join(',')}))) {
    $env:PATH = ($order | ForEach-Object { [IO.Path]::GetDirectoryName($_) }) -join ';'
    foreach ($block in @(${blocks})) {
      $rows += & {
        . ([scriptblock]::Create($block.Code))
        [pscustomobject]@{ Id = $block.Id; Path = $node; IsString = ($node -is [string]); Count = $commands.Count }
      }
    }
  }
} finally { $env:PATH = $original }
'RESULT=' + (ConvertTo-Json -InputObject @($rows) -Compress)
`)
      confirmed = result.confirmed
      expect(result.error, result.output).toBeNull()
      expect(result.code, result.output).toBe(0)
      const line = result.output.split(/\r?\n/).find(text => text.startsWith('RESULT='))
      expect(line, result.output).toBeDefined()
      expect(JSON.parse(line!.slice(7))).toEqual(paths.flatMap(Path => callers.map(({ id: Id }) => ({ Id, Path, IsString: true, Count: 1 }))))
    } finally {
      if (!confirmed) throw new Error(`PowerShell exit unconfirmed; scratch preserved at ${scratch}`)
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 30_000)

  it.skipIf(!supervisorPowerShell)('runs both actual callers with scalar paths and rejects bad discovery before helper invocation', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'node-resolution-callers-'))
    let confirmed = false
    try {
      const checks = join(scratch, 'cli', 'scripts', 'windows-ci')
      mkdirSync(checks, { recursive: true })
      const fakeNode = join(scratch, "node Nguyễn ' &.ps1")
      writeFileSync(fakeNode, `param($HelperPath, $Mode, $Destination)
$global:calls += [pscustomobject]@{ Path = $MyInvocation.MyCommand.Path; IsString = ($MyInvocation.MyCommand.Path -is [string]); Mode = $Mode }
$global:LASTEXITCODE = 0`)
      writeFileSync(join(checks, 'opencode-supervise.ps1'), `param($NodePath, $HelperPath, $Folder)
$global:calls += [pscustomobject]@{ Path = $NodePath; IsString = ($NodePath -is [string]); Mode = 'bind' }
$global:LASTEXITCODE = 0`)
      const result = await runFixture(scratch, `
$ErrorActionPreference = 'Stop'
$valid = ${psString(fakeNode)}
function Get-Command {
  [CmdletBinding()]
  param([string]$Name, [string]$CommandType, [int]$TotalCount)
  if ($Name -ne 'node.exe' -or $CommandType -ne 'Application' -or $TotalCount -ne 1 -or $PSBoundParameters['ErrorAction'] -ne 'Stop') { throw 'Unexpected discovery contract' }
  if ($script:mode -eq 'discovery-error') { Write-Error 'Fixture discovery failure' }
  $script:found
}
$cases = @(
  @{ Name = 'valid'; Found = @([pscustomobject]@{ Path = $valid }) },
  @{ Name = 'missing'; Found = @() },
  @{ Name = 'discovery-error'; Found = @() },
  @{ Name = 'no-path'; Found = @([pscustomobject]@{ Source = $valid }) },
  @{ Name = 'null'; Found = @([pscustomobject]@{ Path = $null }) },
  @{ Name = 'blank'; Found = @([pscustomobject]@{ Path = '  ' }) },
  @{ Name = 'non-string'; Found = @([pscustomobject]@{ Path = 123 }) },
  @{ Name = 'array'; Found = @([pscustomobject]@{ Path = @($valid, $valid) }) },
  @{ Name = 'relative'; Found = @([pscustomobject]@{ Path = 'node.exe' }) },
  @{ Name = 'nonexistent'; Found = @([pscustomobject]@{ Path = (Join-Path $env:RUNNER_TEMP 'missing.exe') }) },
  @{ Name = 'multiple'; Found = @([pscustomobject]@{ Path = $valid }, [pscustomobject]@{ Path = $valid }) }
)
$rows = foreach ($block in @(${callers.map(({ id, body }) => `[pscustomobject]@{ Id = ${psString(id)}; Code = ${psString(body)} }`).join(',\n')})) {
  foreach ($case in $cases) {
    $script:mode = $case.Name
    $script:found = $case.Found
    $global:calls = @()
    $failed = $false
    try { & ([scriptblock]::Create($block.Code)) } catch { $failed = $true }
    [pscustomobject]@{ Id = $block.Id; Case = $case.Name; Failed = $failed; Calls = @($global:calls) }
  }
}
'RESULT=' + (ConvertTo-Json -InputObject @($rows) -Compress -Depth 5)
`)
      confirmed = result.confirmed
      expect(result.error, result.output).toBeNull()
      expect(result.code, result.output).toBe(0)
      const line = result.output.split(/\r?\n/).find(text => text.startsWith('RESULT='))
      expect(line, result.output).toBeDefined()
      const rows = JSON.parse(line!.slice(7))
      expect(rows).toHaveLength(22)
      for (const row of rows) {
        expect(row.Failed, JSON.stringify(row)).toBe(row.Case !== 'valid')
        expect(row.Calls, JSON.stringify(row)).toEqual(row.Case === 'valid'
          ? [{ Path: fakeNode, IsString: true, Mode: row.Id === 'opencode-bind' ? 'bind' : 'logs' }] : [])
      }
    } finally {
      if (!confirmed) throw new Error(`PowerShell exit unconfirmed; scratch preserved at ${scratch}`)
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 30_000)
})
