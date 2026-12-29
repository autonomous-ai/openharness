import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { windowsRunnerSpecs } from '../testing/windowsRunnerSpecs.js'

const checkInstall = readFileSync(join(process.cwd(), 'scripts', 'windows-ci', 'check-install.ps1'), 'utf8')
const boundedPs1 = join(process.cwd(), 'scripts', 'windows-ci', 'bounded.ps1')
const windowsYml = readFileSync(join(process.cwd(), '..', '.github', 'workflows', 'windows.yml'), 'utf8')
const diagnosis = checkInstall.match(/^function Show-Diagnosis[\s\S]*?^}\n/m)?.[0] ?? ''
const watchPowerShell = process.platform === 'win32' ? 'powershell.exe' : process.env.HARNESS_TEST_POWERSHELL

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

  // #5072: an engine allow rule names only files the install wrote. The daemon writes Codex's rules file and Claude
  // Code's permissions.allow at its start whether or not either engine is there (core/engines/hooks.ts
  // installEngineHooks), so on the runner both are always read.
  describe('the engine allow rules', () => {
    const block = checkInstall.match(/^# The engine allow rules[\s\S]*?(?=^# The Store packages)/m)?.[0] ?? ''

    it('reads both files once the daemon runs, each path as a file that must be there', () => {
      expect(block).toBeTruthy()
      expect(checkInstall.indexOf(block)).toBeGreaterThan(checkInstall.indexOf('if ($status -notmatch $running)'))
      expect(block).toContain("'rules\\harness.rules'")
      expect(block).toContain("'.claude\\settings.json'")
      expect(block).toContain('Test-Path -LiteralPath $_.Path -PathType Leaf')
      // Bounded: a wait with a deadline, and no file read past 1 MiB.
      expect(block).toMatch(/\$deadline = \(Get-Date\)\.AddSeconds\(30\)/)
      expect(block).toContain('-gt 1MB')
    })

    /** Runs the block under Windows PowerShell (its paths are Windows paths) against a profile at [home] holding [files]; its output and exit code. */
    const runBlock = (home: string, files: Record<string, string>, codexHome = '') => {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(home, name, '..'), { recursive: true })
        writeFileSync(join(home, name), text)
      }
      const quoted = (text: string) => `'${text.replace(/'/g, "''")}'`
      const script = `
$ErrorActionPreference = 'Stop'
$env:USERPROFILE = ${quoted(home)}
$env:CODEX_HOME = ${quoted(codexHome)}
function Fail([string]$message) { Write-Output "FAIL $message"; exit 1 }
$script:clock = 0
function Get-Date { $script:clock++; if ($script:clock -eq 1) { [datetime]'2026-12-10T00:00:00' } else { [datetime]'2026-12-10T00:01:00' } }
function Start-Sleep { }
${block}
exit 0
`
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 30_000 })
      expect(result.error).toBeUndefined()
      return { status: result.status, out: `${result.stdout}${result.stderr}` }
    }

    // As harnessRules writes them on Windows (engines/kit/hookSettings.ts): Codex's paths as Starlark strings, `\\` for
    // `\`; Claude Code's as they are, inside Bash(…). A folder with a space and an apostrophe in its name (ASCII: the
    // output comes back in the console's code page).
    const rules = (harness: string, node: string, cli: string) => [
      '# Written by Harness, which rewrites it: do not edit.',
      `host_executable(name="harness", paths=[${JSON.stringify(harness)}])`,
      'prefix_rule(pattern=["harness", ["ps", "send"]], decision="allow")',
      `prefix_rule(pattern=[${JSON.stringify(node)}, ${JSON.stringify(cli)}, ["ps", "send"]], decision="allow")`,
      'prefix_rule(pattern=["harness", "device", "notify"], decision="allow")', ''].join('\n')
    const settings = (launcher: string) => JSON.stringify({ hooks: {}, permissions: { allow: ['Bash(harness --help)',
      `Bash(${launcher} --help)`, 'Bash(harness ps:*)', `Bash(${launcher} ps:*)`, `Bash(${launcher} device notify:*)`, 'mcp__harness__ps'] } }, null, 2)

    it.runIf(process.platform === 'win32')('passes when every path is a file, and names the kind and path of one that is not', () => {
      const scratch = mkdtempSync(join(tmpdir(), 'check-allow-rules-'))
      try {
        const home = join(scratch, "Van A' x")
        const harness = `${home}\\.harness\\bin\\harness.exe`
        const node = `${home}\\.harness\\runtime\\node-v24.22.2-win-x64\\node.exe`
        const cli = `${home}\\.harness\\cli\\0.0.1\\cli.js`
        const present = { '.harness/bin/harness.exe': '', '.harness/runtime/node-v24.22.2-win-x64/node.exe': '', '.harness/cli/0.0.1/cli.js': '' }

        const ok = runBlock(home, { ...present, '.codex/rules/harness.rules': rules(harness, node, cli), '.claude/settings.json': settings(harness) })
        expect(ok.out).toContain("ok   the engine allow rules name only files that exist: 3 path(s) in Codex's harness.rules, 3 in Claude Code's settings.json")
        expect(ok.status).toBe(0)

        // The bundle where install.ps1 never writes it.
        const stale = `${home}\\.harness\\cli\\cli.js`
        const noCli = runBlock(home, { '.codex/rules/harness.rules': rules(harness, node, stale) })
        expect(noCli.out).toContain(`FAIL an engine allow rule names a path that is not a file: {cli} ${stale} in Codex's harness.rules`)
        expect(noCli.status).toBe(1)

        const gone = `${home}\\.harness\\bin\\old\\harness.exe`
        const noLauncher = runBlock(home, { '.codex/rules/harness.rules': rules(harness, node, cli), '.claude/settings.json': settings(gone) })
        expect(noLauncher.out).toContain(`FAIL an engine allow rule names a path that is not a file: {launcher} ${gone} in Claude Code's settings.json`)
        expect(noLauncher.status).toBe(1)
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }, 90_000)

    it.runIf(process.platform === 'win32')('reads Codex\'s rules from CODEX_HOME, and fails when a file was never written', () => {
      const scratch = mkdtempSync(join(tmpdir(), 'check-allow-rules-'))
      try {
        const home = join(scratch, 'home')
        const codexHome = join(scratch, 'codex home')
        const harness = `${home}\\.harness\\bin\\harness.exe`
        mkdirSync(join(home, '.harness', 'bin'), { recursive: true })
        writeFileSync(join(home, '.harness', 'bin', 'harness.exe'), '')

        const noCodex = runBlock(home, { '.claude/settings.json': settings(harness) }, codexHome)
        expect(noCodex.out).toContain(`FAIL Harness wrote no ${codexHome}\\rules\\harness.rules within 30 s of the daemon's start`)
        expect(noCodex.status).toBe(1)

        mkdirSync(join(codexHome, 'rules'), { recursive: true })
        writeFileSync(join(codexHome, 'rules', 'harness.rules'), rules(harness, harness, harness))
        const noAllow = runBlock(home, { '.claude/settings.json': JSON.stringify({ hooks: {} }) }, codexHome)
        expect(noAllow.out).toContain(`FAIL Harness wrote no permissions.allow in ${home}\\.claude\\settings.json within 30 s of the daemon's start`)
        expect(noAllow.status).toBe(1)
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }, 90_000)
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

    it('shows the status, the processes, the host, every log tail and the harnesses', () => {
      expect(diagnosis).toContain('& $harness status')
      expect(diagnosis).toContain("Get-Process -Name 'harness*'")
      expect(diagnosis).toContain('current-pty')
      for (const tree of ["'cli\\data'", "'pty\\logs'", "'logs'"]) expect(diagnosis).toContain(tree)
      expect(diagnosis).toContain('-Tail 80')
      expect(diagnosis).toContain("-ArgumentList 'ps', '--all', '--json'")
      expect(diagnosis).not.toContain('/api/status')
      expect(diagnosis).not.toContain('discoveryError')
    })

    it('never prints the host\'s token from its discovery file', () => {
      const read = diagnosis.split('\n').filter((line) => line.includes('pty-host-') || line.includes('ConvertFrom-Json'))
      expect(read.join('\n')).toContain('ConvertFrom-Json | Select-Object protocol, pid, version, endpoint |')
      expect(diagnosis).not.toMatch(/\.token\b|Select-Object[^|]*\btoken\b/)
    })

    // The daemon's TCP port wants the local credential (audit H1) and answers a cut-down status without it; the CLI
    // reaches the daemon over its pipe.
    it('reaches the daemon only through the CLI', () => {
      expect(diagnosis).not.toContain('/api/')
      expect(diagnosis).not.toMatch(/Invoke-RestMethod|Invoke-WebRequest/)
      expect(diagnosis).not.toContain('18473')
    })

    // harness ps waits for the daemon with no bound of its own: a daemon that takes the pipe and never answers would
    // hold the job to its 30-minute timeout, so it runs after everything else, through bounded.ps1, which ends its
    // whole tree past 20 s. One way to bound a command: no copy of bounded.ps1's own pattern here.
    it('asks for the harnesses last, only through bounded.ps1, bounded to 20 s', () => {
      expect(checkInstall).toMatch(/^\$bounded = Join-Path \$PSScriptRoot 'bounded\.ps1'\r?$/m)
      const call = diagnosis.split('\n').find((line) => line.includes("'ps', '--all', '--json'")) ?? ''
      expect(call).toMatch(/& \$bounded -Seconds 20 -Name 'harness ps --all --json' -FilePath \$harness -ArgumentList 'ps', '--all', '--json'/)
      expect(diagnosis.indexOf(call)).toBeGreaterThan(diagnosis.lastIndexOf('-Tail 80'))
      expect(diagnosis).not.toMatch(/Start-Process|taskkill|WaitForExit/)
    })

    /**
     * Runs Show-Diagnosis under Windows PowerShell with nothing installed under [home] but what [harness] names. 80 s:
     * the 20 s bound and the first command's module autoload (up to 29 s on windows-11-arm, windowsPowerShell.ts).
     */
    const runDiagnosis = (home: string, harness: string) => {
      const script = `$root = '${home}'\n$harness = '${harness}'\n$bounded = '${boundedPs1}'\n${diagnosis}\nShow-Diagnosis\nWrite-Output 'diagnosis done'`
      return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 80_000 })
    }

    it.runIf(process.platform === 'win32')('runs to its end with nothing installed, under Windows PowerShell', () => {
      const home = mkdtempSync(join(tmpdir(), 'check-install-'))
      try {
        const out = runDiagnosis(home, join(home, 'bin', 'harness.exe'))
        expect(out).toContain('diagnosis done')
        const ps = out.indexOf('--- diagnosis: harness ps --all --json')
        expect(ps).toBeGreaterThan(out.lastIndexOf('no *.log under'))
        // harness.exe is not there: the catch names why and the diagnosis goes on.
        expect(out).toMatch(/^harness ps --all --json: /m)
        expect(out).not.toContain('harness status names no local api')
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }, 90_000)

    it.runIf(process.platform === 'win32')('ends a harness ps that never answers after 20 s, its children too', () => {
      const home = mkdtempSync(join(tmpdir(), 'check-install-'))
      try {
        mkdirSync(join(home, 'bin'))
        const harness = join(home, 'bin', 'harness.cmd')
        // Only `ps` hangs, as a wedged daemon makes it: `status` runs unbounded before it. The ping is a child that
        // outlives a kill of cmd.exe alone.
        writeFileSync(harness, '@if "%~1"=="ps" ping -n 119 127.0.0.1 >nul\r\n')
        const out = runDiagnosis(home, harness)
        expect(out).toContain('harness ps --all --json: killed after 20 s')
        expect(out).toContain('diagnosis done')
        const left = execFileSync('powershell.exe', ['-NoProfile', '-Command',
          "@(Get-CimInstance Win32_Process -Filter \"Name = 'PING.EXE'\" | Where-Object { $_.CommandLine -like '*-n 119 127.0.0.1*' }).Count"], { encoding: 'utf8' })
        expect(left.trim()).toBe('0')
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    }, 90_000)
  })
})

// Run 48392824396: the install job's OpenCode step hung from 20:28 to the job's 30-minute limit, past its own 10. The
// runner ends a step once the shell's stdout and stderr pipes close, and its kill reaches only the shell's tree, so a
// process holding an inherited copy of those pipes outside that tree would hold the step past every timeout.
// bounded.ps1 starts a command with none of its handles, its output in files, and ends on its bound. Runs 48485187304,
// 48490726042 and 48467047107 then showed the runner running out of memory, which runs no timeout: it also ends at a
// memory floor.
describe('bounded.ps1', () => {
  const text = () => readFileSync(boundedPs1, 'utf8')

  it('stays ASCII, which Windows PowerShell reads a .ps1 without a BOM in', () => {
    expect(text()).toMatch(/^[\x00-\x7f]*$/)
  })

  // Run 48413282406: with -NoNewWindow or -RedirectStandard*, Start-Process calls CreateProcess with every inheritable
  // handle of the shell, and under Windows PowerShell 5.1 one of them was the runner's pipe even with the standard
  // handles made non-inheritable: an orphan of the command held the step past the bound. Without both, Start-Process
  // goes through ShellExecuteEx, which hands the new process no handle at all, in both PowerShells.
  it('starts the command through ShellExecute, which hands it none of this shell\'s handles', () => {
    const script = text()
    const start = script.split('\n').find((line) => line.includes('$p = Start-Process ')) ?? ''
    expect(start).toContain('-FilePath $env:ComSpec')
    expect(start).toContain('-WindowStyle Hidden')
    expect(start).toContain('-PassThru')
    const code = script.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n')
    expect(code).not.toMatch(/NoNewWindow|RedirectStandard|UseShellExecute|Add-Type|SetHandleInformation/)
  })

  // cmd.exe, so started, writes the command's stdout and stderr to the files itself.
  it('sends what the command writes to the files through cmd\'s own redirection', () => {
    const start = text().split('\n').find((line) => line.includes('$p = Start-Process ')) ?? ''
    expect(start).toMatch(/-ArgumentList "\/d \/v:off \/s \/c `"\$line > \$\(Quote \$out\) 2> \$\(Quote \$err\)`""/)
  })

  // Inside quotes cmd.exe still expands %VAR% and ends a command at a line break, and a double quote would leave the
  // rest of a line outside quotes, where & | < > ( ) ^ act: such a part is refused, never escaped, and nothing runs.
  it('refuses a part of the command line cmd would read as its own, before anything starts', () => {
    const script = text()
    const refused = script.split('\n').find((line) => line.includes("-match '[\"%\\r\\n]'")) ?? ''
    expect(refused).toContain('@($FilePath) + $ArgumentList + @($out, $err)')
    expect(script.indexOf(refused)).toBeLessThan(script.indexOf('$p = Start-Process '))
    const verdict = script.split('\n').find((line) => line.includes('not started:')) ?? ''
    expect(verdict).toContain('$code = 127')
  })

  // The reason a command failed is in what it wrote: printed on both paths, after the kill, at the top level.
  it('prints what the command wrote whether it exited or the bound fired', () => {
    const script = text()
    const print = script.search(/^foreach \(\$file in @\(\$out, \$err\)\) \{/m)
    expect(print).toBeGreaterThan(script.indexOf('taskkill.exe'))
    expect(script.slice(print)).toContain("[IO.File]::Open($file, 'Open', 'Read', 'ReadWrite, Delete')")
  })

  // Windows PowerShell 5.1 leaves ExitCode empty unless the handle was read while the process ran; the time bound
  // exits 124, as GNU timeout does, and the memory floor 125.
  it('exits with the command\'s exit code, 124 on the time bound or 125 at the memory floor', () => {
    const script = text()
    const handle = script.indexOf('$null = $p.Handle')
    const loop = script.indexOf('while ($true) {')
    expect(handle).toBeGreaterThan(-1)
    expect(handle).toBeLessThan(loop)
    expect(script.indexOf('$p.WaitForExit(', loop)).toBeGreaterThan(loop)
    expect(script).toContain('$code = $p.ExitCode')
    expect(script).toMatch(/\$code = 124; \$bound = "after \$Seconds s"/)
    expect(script).toContain('$code = 125')
    expect(script.trimEnd().split('\n').at(-1)).toBe('exit $code')
  })

  // A runner out of memory runs no timeout (run 48467047107), so the floor is read between waits of at most 2 s, and a
  // read that fails ends nothing.
  it('reads the free commit between waits of at most 2 s', () => {
    const script = text()
    expect(script).toMatch(/^ *\[int\]\$MinFreeMB = 2048,?\r?$/m)
    expect(script).toMatch(/\$p\.WaitForExit\(\[int\]\[Math\]::Max\(0, \[Math\]::Min\(2000, /)
    expect(script).toMatch(/try \{ \$free = .*\(Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 5 -ErrorAction Stop\)\.FreeVirtualMemory \/ 1024\) \} catch \{ \}/)
  })

  // The memory lines go to the live log: they name processes by name and pid only, as a command line or a path can carry
  // a token.
  it('names the processes holding the most memory with no command line or path', () => {
    const lines = text().split('\n')
    const from = lines.findIndex((line) => line.includes('$byId = @{}'))
    const to = lines.findIndex((line) => line.includes('the most memory: '))
    expect(from).toBeGreaterThan(-1)
    expect(to).toBeGreaterThan(from)
    const code = lines.slice(from, to + 1).filter((line) => !/^\s*#/.test(line)).join('\n')
    expect(code).not.toMatch(/CommandLine|ExecutablePath|(?<!IO)\.Path\b|MainModule/)
  })

  // Over SSH a standard user is refused taskkill (docs/windows-rules.md: "Access denied", nothing ended): the command
  // runs on, so "killed" is said only once it has ended, and otherwise the line says so with taskkill's own words.
  // taskkill /T can end the command and be refused a child (it then exits non-zero): the "killed" line says that too.
  // A short runner's WMI can stall: no read waits on it past 5 s, or neither bound would fire. On the memory bound what
  // grows is outside the tree, so the -AlsoEnd folders are ended first, while the margin lasts.
  it('waits on WMI 5 s at most, and ends the -AlsoEnd folders before the command\'s tree', () => {
    const script = text()
    const reads = script.match(/Get-CimInstance [^\n]*/g) ?? []
    expect(reads.length).toBeGreaterThan(0)
    for (const read of reads) expect(read).toContain('-OperationTimeoutSec 5')
    expect(script.indexOf('foreach ($folder in $AlsoEnd)')).toBeGreaterThan(script.indexOf('if ($bound) {'))
    expect(script.indexOf('foreach ($folder in $AlsoEnd)')).toBeLessThan(script.indexOf('taskkill.exe'))
  })

  it('says the command was killed only when it ended, and otherwise what taskkill said', () => {
    const lines = text().split('\n')
    const at = lines.findIndex((line) => line.includes('taskkill.exe'))
    expect(lines[at]).toContain('/PID $p.Id /T /F')
    expect(lines[at]).not.toContain('Out-Null')
    const said = lines[at].match(/^\s*(\$\w+) = /)?.[1] ?? '$said'
    const refused = lines[at + 1].match(/^\s*(\$\w+) = \$LASTEXITCODE\b/)?.[1]
    expect(refused, lines[at + 1]).toBeTruthy()
    // $bound is "after $Seconds s" on the time bound (the exit-code case above pins it), the memory floor otherwise.
    const killed = lines.find((line) => line.includes(': killed $bound')) ?? ''
    expect(killed).toMatch(/^\s*if \(\$p\.WaitForExit\(5000\)\) \{ \$verdict \+= /)
    expect(killed).toContain(refused ?? '$refused')
    expect(killed).toContain(said)
    const notEnded = lines.find((line) => line.includes('could not be ended')) ?? ''
    expect(notEnded).toMatch(/^\s*else \{ \$verdict \+= "/)
    expect(notEnded).toContain(said)
  })

  // A process of the command's tree that taskkill /T left running is named, not silent: the tree is listed before the
  // kill, which leaves nothing to list.
  it('names each process of the command\'s tree still running after taskkill', () => {
    const script = text()
    const listed = script.indexOf('Get-CimInstance Win32_Process')
    expect(listed).toBeGreaterThan(-1)
    expect(listed).toBeLessThan(script.indexOf('taskkill.exe'))
    expect(script).toContain('$_.ParentProcessId -eq $parent.ProcessId')
    const named = script.split('\n').find((line) => line.includes('still running after taskkill')) ?? ''
    expect(named).toContain('$($_.Name) (pid $($_.ProcessId))')
  })

  // Start-Process joins -ArgumentList with spaces, unquoted: "C:\a b" would be two arguments. Every part is quoted, so
  // cmd.exe takes none of its characters for its own.
  it('quotes the program and each argument as the command line is read back', () => {
    expect(text()).toMatch(/^ *\$line = @\(@\(\$FilePath\) \+ \$ArgumentList \| ForEach-Object \{ Quote \$_ \}\) -join ' '\r?$/m)
  })

  /** Runs bounded.ps1 as a step calls it, with `&` and its exit code passed on, under [shell]. */
  const quote = (value: string) => `'${value.replace(/'/g, "''")}'`
  const runBounded = (shell: string, seconds: number, args: string[], limitMs: number, more = '') => new Promise<{ code: number | null; stdout: string; ms: number }>((resolve) => {
    const script = `& ${quote(boundedPs1)} -Seconds ${seconds} -Name 'bounded test' -FilePath ${quote(process.execPath)} -ArgumentList @(${args.map(quote).join(', ')})${more}\nexit $LASTEXITCODE`
    const started = Date.now()
    const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', code: number | null = null, exited = false, ms = Infinity
    const timer = setTimeout(() => { child.kill(); resolve({ code, stdout, ms }) }, limitMs)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    const done = () => { if (exited && ms !== Infinity) { clearTimeout(timer); resolve({ code, stdout, ms }) } }
    child.on('exit', (status) => { code = status; exited = true; done() })
    // The stdout's end, not the exit: what holds a step is a process holding a copy of the pipe, after the exit.
    child.stdout.on('end', () => { ms = Date.now() - started; done() })
  })

  /** The machine's free commit in MB, what a process that allocates takes from: Win32_OperatingSystem's FreeVirtualMemory. */
  const freeCommitMb = () => Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory'], { encoding: 'utf8' }).trim()) / 1024

  /**
   * A command that never exits and starts [body] in a node.exe under its own folder, outside the command's tree (its
   * parent exits at once), as the daemon starts OpenCode outside the step's. [body] writes its pid to the pid file.
   */
  const outsideTree = (scratch: string, body: string) => {
    const folder = join(scratch, 'outside')
    mkdirSync(folder)
    const node = join(folder, 'node.exe')
    copyFileSync(process.execPath, node)
    const pidFile = join(scratch, 'outside.pid')
    const started = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${body}`
    const intermediate = `require('node:child_process').spawn(${JSON.stringify(node)}, ['-e', ${JSON.stringify(started)}], { detached: true, stdio: 'ignore' }).unref()`
    const command = join(scratch, 'command.cjs')
    writeFileSync(command, `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(intermediate)}], { stdio: 'inherit' })\nprocess.stdout.write('written before the bound\\n')\nsetInterval(() => {}, 1000)\n`)
    const pid = () => Number(readFileSync(pidFile, 'utf8'))
    const alive = () => { try { process.kill(pid(), 0); return true } catch { return false } }
    const end = () => { if (existsSync(pidFile)) try { process.kill(pid()) } catch { /* already gone */ } }
    return { folder, command, pid, alive, end }
  }

  // Both: check-install.ps1 runs it under Windows PowerShell 5.1, the OpenCode steps under pwsh 7 (`shell: pwsh`), and
  // each PowerShell has its own Start-Process.
  for (const shell of ['powershell.exe', 'pwsh.exe']) {
    it.runIf(process.platform === 'win32')(`ends on its bound while an orphan of the command holds its output, and prints it, under ${shell}`, async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'bounded-'))
      const pidFile = join(scratch, 'sleeper.pid')
      // The sleeper is detached and its parent exits at once, so no tree from the command reaches it, and it holds the
      // command's stdout and stderr as esbuild's service holds node's. The command itself never exits.
      const sleeper = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 600000)`
      const intermediate = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(sleeper)}], { detached: true, stdio: 'inherit' }).unref()`
      const command = join(scratch, 'command.cjs')
      writeFileSync(command, `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(intermediate)}], { stdio: 'inherit' })\nprocess.stdout.write('written before the bound\\n')\nsetInterval(() => {}, 1000)\n`)
      try {
        // Slack for Windows PowerShell's first command, which costs up to 29 s on windows-11-arm (windowsPowerShell.ts).
        const run = await runBounded(shell, 10, [command], 90_000)
        expect(run.ms, run.stdout).toBeLessThan(90_000)
        expect(run.code, run.stdout).toBe(124)
        expect(run.stdout).toContain('written before the bound')
        expect(run.stdout).toContain('bounded test: killed after 10 s')
        // The case is the one it says: the orphan still runs, holding the command's output.
        expect(() => process.kill(Number(readFileSync(pidFile, 'utf8')), 0)).not.toThrow()
      } finally {
        if (existsSync(pidFile)) try { process.kill(Number(readFileSync(pidFile, 'utf8'))) } catch { /* already gone */ }
        rmSync(scratch, { recursive: true, force: true })
      }
    }, 120_000)

    // Runs 48485187304 and 48490726042: the bind step hung to the job's limit and left no log, as a runner out of memory
    // runs no timeout and uploads nothing; run 48467047107 shows it, its pwsh dying "Out of memory." 5 min into the
    // bind. What grew is outside the step's tree (OpenCode, started by the daemon), so the memory floor ends what runs
    // from the -AlsoEnd folders too, and names the processes holding the most memory first.
    it.runIf(process.platform === 'win32')(`ends at the memory floor what grows outside the command's tree, naming the processes using the most, under ${shell}`, async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'bounded-'))
      // 100 MB every 100 ms, each page written so it is committed, up to 3 GB.
      const grower = outsideTree(scratch, 'const kept = []; setInterval(() => { if (kept.length < 30) kept.push(Buffer.alloc(100 * 2 ** 20, 1)) }, 100)')
      // A floor 1 GB under what is free now: the shells and nodes this starts take about 300 MB of it, and the grower
      // reaches it without starving the runner.
      const floor = Math.floor(freeCommitMb() - 1024)
      try {
        const run = await runBounded(shell, 300, [grower.command], 90_000, ` -MinFreeMB ${floor} -AlsoEnd ${quote(grower.folder)}`)
        expect(run.ms, run.stdout).toBeLessThan(90_000)
        expect(run.code, run.stdout).toBe(125)
        expect(run.stdout).toContain('written before the bound')
        expect(run.stdout).toMatch(new RegExp(`^bounded test: ended with \\d+ MB of memory free, under ${floor} MB\\r?$`, 'm'))
        expect(run.stdout).toMatch(new RegExp(`^bounded test: the most memory: .*\\bnode \\(pid ${grower.pid()}, parent [^)]*\\) \\d+ MB`, 'm'))
        expect(run.stdout).toContain(`bounded test: ended under ${grower.folder}: node (pid ${grower.pid()})`)
        expect(grower.alive(), run.stdout).toBe(false)
      } finally {
        grower.end()
        // The copied node.exe may still be closing.
        rmSync(scratch, { recursive: true, force: true, maxRetries: 10 })
      }
    }, 120_000)

    it.runIf(process.platform === 'win32')(`ends on its time bound what runs from the -AlsoEnd folders too, under ${shell}`, async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'bounded-'))
      const sleeper = outsideTree(scratch, 'setTimeout(() => {}, 600000)')
      try {
        const run = await runBounded(shell, 10, [sleeper.command], 90_000, ` -AlsoEnd ${quote(sleeper.folder)}`)
        expect(run.code, run.stdout).toBe(124)
        expect(run.stdout).toContain('bounded test: killed after 10 s')
        expect(run.stdout).toContain(`bounded test: ended under ${sleeper.folder}: node (pid ${sleeper.pid()})`)
        expect(sleeper.alive(), run.stdout).toBe(false)
      } finally {
        sleeper.end()
        // The copied node.exe may still be closing.
        rmSync(scratch, { recursive: true, force: true, maxRetries: 10 })
      }
    }, 120_000)

    it.runIf(process.platform === 'win32')(`passes on the exit code of a command that exits, its arguments whole and its output printed, under ${shell}`, async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'bounded-'))
      mkdirSync(join(scratch, 'a folder'))
      const command = join(scratch, 'a folder', 'command.cjs')
      writeFileSync(command, 'process.stdout.write(JSON.stringify(process.argv.slice(2)) + "\\n"); process.stderr.write("err-line\\n"); process.exitCode = 3\n')
      // A space, backslashes before a space and at the end, an empty one, and what cmd.exe acts on outside quotes.
      const args = ['a b', 'c\\ d\\', 'e\\', '', 'f&(g)^h|i<j>k!l!']
      try {
        const run = await runBounded(shell, 60, [command, ...args], 110_000)
        expect(run.code, run.stdout).toBe(3)
        expect(run.stdout).toContain(JSON.stringify(args))
        expect(run.stdout).toContain('err-line')
        expect(run.stdout).not.toContain('killed after')
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }, 120_000)

    it.runIf(process.platform === 'win32')(`refuses an argument cmd would expand, and runs nothing, under ${shell}`, async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'bounded-'))
      const command = join(scratch, 'command.cjs')
      writeFileSync(command, 'process.stdout.write("the command ran\\n")\n')
      try {
        const run = await runBounded(shell, 60, [command, '%PATH%'], 110_000)
        expect(run.code, run.stdout).toBe(127)
        expect(run.stdout).toMatch(/^bounded test: not started: .*%PATH%/m)
        expect(run.stdout).not.toContain('the command ran')
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }, 120_000)
  }
})

describe('the install job', () => {
  // Run 48392824396 (bounded.ps1 above): each OpenCode step runs opencode.mts through bounded.ps1, ended before the
  // step's own timeout, which stays as the backstop.
  it('runs opencode.mts only through bounded.ps1, bounded below each step\'s timeout', () => {
    // Each step to the next line indented less than its keys; `\r?` for a CRLF checkout.
    const steps = windowsYml.match(/^ {6}- name: OpenCode[^\n]*\n(?: {8}[^\n]*\n)+/gm) ?? []
    expect(steps).toHaveLength(2)
    for (const step of steps) {
      const minutes = Number(/^ {8}timeout-minutes: (\d+)\r?$/m.exec(step)?.[1])
      const seconds = Number(/^ {10}& \.\\scripts\\windows-ci\\bounded\.ps1 -Seconds (\d+) [^\n]*opencode\.mts/m.exec(step)?.[1])
      expect(seconds, step).toBeGreaterThan(0)
      expect(seconds, step).toBeLessThan(minutes * 60)
      expect(step).not.toMatch(/^ {10}node /m)
    }
  })

  // Run 48467047107: OpenCode, started by the daemon outside the step's tree, is what runs from the prefix the install
  // step puts it in; the bind step ends it there on either bound.
  it('ends what runs from the OpenCode prefix when the bind step\'s bound fires', () => {
    const bind = windowsYml.match(/^ {6}- name: OpenCode binds[^\n]*\n(?: {8}[^\n]*\n)+/m)?.[0] ?? ''
    expect(bind).toMatch(/^ {10}& \.\\scripts\\windows-ci\\bounded\.ps1 [^\n]* -AlsoEnd "\$env:RUNNER_TEMP\\opencode"\r?$/m)
  })

  // Every tree it keeps is under a dot folder (.harness, .local), which upload-artifact v4 takes for hidden and leaves
  // out by default: run 39083518767 copied the logs and uploaded "No files were found".
  it('uploads the logs it kept, dot folders and all', () => {
    const keep = windowsYml.match(/- name: Keep the logs[\s\S]*?\n {6}- /)?.[0] ?? ''
    expect(keep).toContain("'.harness\\cli\\data'")
    // \r?: a Windows checkout may have the workflow in CRLF (core.autocrlf; .gitattributes pins only .ps1 and .cmd).
    const upload = windowsYml.match(/- uses: actions\/upload-artifact@v4\r?\n(?: {8}[^\n]*\n)+/g)?.find((step) => step.includes('install-logs-')) ?? ''
    expect(upload).toContain('include-hidden-files: true')
  })

  it('runs these checks on Windows, where the PowerShell ones run at all', () => {
    expect(windowsRunnerSpecs()).toContain('src/scripts/windowsCiChecks.spec.ts')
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
    // The one form promote-pty-payload.sh reads, printed for a promote by hand and handed on by the job: a dot after each
    // character of a sum (#6365).
    expect(text).toContain("$signed += \"$key=$([string]$entry.sha256 -replace '.', '$0.')\"")
    expect(text).toContain('Write-Host "PTY_SIGNED_ZIPS=$line"')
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
  const names = ['harness-pty.exe', 'harness-launch.exe', 'harness.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe']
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

  // install.ps1's rule, the updater's: exactly the payload's files, before any signature is read.
  it.runIf(process.platform === 'win32')('refuses a zip that holds any other file, before it reads a signature', () => {
    const more = check(manifestOf(Object.fromEntries([...names, 'version.dll'].map((name) => [name, Buffer.from(name)]))))
    expect(more.status).toBe(1)
    for (const key of ['win32-x64', 'win32-arm64']) expect(more.stdout).toContain(`::error::${key}: the zip does not hold exactly ${names.join(', ')}`)
    expect(more.stdout).not.toContain('is UnknownError')
    expect(more.stdout).not.toContain('PTY_SIGNED_ZIPS=')
  }, 240_000)

  it.runIf(process.platform === 'win32')('refuses a manifest that names another version', () => {
    const wrong = check(manifestOf({ 'harness.exe': Buffer.from('x') }), '9.9.8')
    expect(wrong.status).toBe(1)
    expect(wrong.stdout).toContain('::error::win32-x64: the staging manifest names 9.9.9, not 9.9.8')
  }, 120_000)
})
