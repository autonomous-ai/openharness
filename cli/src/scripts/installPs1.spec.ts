import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { daemonRecordPath } from '../lib/daemonRecord.js'
import { SERVICE_REGISTERED_NOT_RUNNING, SERVICE_STARTED_NOT_UP } from '../lib/serviceCommand.js'
import { DAEMON_TOKEN_FILE } from '../lib/windows/pipeAuth.js'
import { removeRoot } from '../testing/removeRoot.js'
import { type PowerShellRun, windowsPowerShell } from '../testing/windowsPowerShell.js'

// vitest runs from cli/, so this is cli/scripts/install.ps1, the file published to the CDN.
const installer = join(process.cwd(), 'scripts', 'install.ps1')
const source = readFileSync(installer, 'utf8')

describe('install.ps1, as written', () => {
  it('is pure ASCII: Windows PowerShell 5.1 reads a script without a BOM in the ANSI code page', () => {
    const offending = source.split(/\r?\n/).flatMap((line, i) => (/[^\t\r\x20-\x7e]/.test(line) ? [`${i + 1}: ${line}`] : []))
    expect(offending).toEqual([])
  })

  it('has exactly one manifest-base line, the production one, for the staging upload to rewrite', () => {
    const lines = source.split(/\r?\n/).filter((line) => line.startsWith("$HarnessManifestBase = '"))
    expect(lines).toEqual(["$HarnessManifestBase = 'https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/'"])
  })

  it('never writes machine-wide state: no machine PATH, no HKLM write, no elevation', () => {
    expect(source).not.toMatch(/'Machine'|\[EnvironmentVariableTarget\]::Machine|LocalMachine/)
    expect(source).not.toMatch(/-Verb\s+RunAs/i)
    for (const line of source.split(/\r?\n/).filter((l) => l.includes('HKLM:'))) expect(line).toContain('Get-ItemProperty')
  })

  it('runs its install only outside library mode, and never exits a session it was iex-ed into', () => {
    expect(source).toContain("if ($env:HARNESS_INSTALL_LIBRARY -ne '1') {")
    expect(source).toContain('if ($HarnessScriptPath) { exit $harnessExit }')
  })

  it('installs harness.exe, a program, as the harness command: no batch file re-parses the arguments', () => {
    expect(source).not.toMatch(/@echo off|%\*/i)
    expect(source).toContain("$HarnessPtyFiles = @('harness-pty.exe', 'harness-launch.exe', 'harness.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe')")
    expect(source).toContain("$command = Join-Path $bin 'harness.exe'")
    // An earlier install's harness.cmd is removed, not left beside it.
    expect(source).toContain("$old = Join-Path $bin 'harness.cmd'")
  })

  it('uses no command that module autoload must find: Get-FileHash is not recognized under a PowerShell 7 PSModulePath', () => {
    const code = source.split(/\r?\n/).filter((line) => !line.trimStart().startsWith('#'))
    expect(code.filter((line) => /Get-FileHash|Expand-Archive|New-TemporaryFile|Format-Hex|Import-PowerShellDataFile/i.test(line))).toEqual([])
  })

  // Measured on 5.1: with `2>&1` on the call, the first line a program wrote to stderr ended the script under Stop.
  // Register-HarnessService then answered nothing for a daemon that did not start, and the install exited 0.
  it('runs every program where a line on its stderr cannot end the installer, and reads its exit code after', () => {
    const code = source.split(/\r?\n/).filter((line) => !line.trimStart().startsWith('#'))
    const native = source.match(/^function Invoke-HarnessNative[\s\S]*?^}\r?$/m)?.[0] ?? ''
    // Merged and split here: a redirection outside (`iex 2>&1`) put those lines among the answers, which the run's end
    // drops, and with them why Harness did not start (windows-latest).
    expect(native).toContain("  $ErrorActionPreference = 'Continue'\n  & $Run 2>&1 | ForEach-Object { if ($_ -is [Management.Automation.ErrorRecord]) { Write-Host $_.Exception.Message } else { $_ } }\n")
    expect(code.filter((line) => line.includes("$ErrorActionPreference = 'Continue'"))).toHaveLength(1)
    // $Action is a block of this file's own.
    const calls = code.filter((line) => /& \$(?!Run\b|Action\b)/.test(line))
    for (const program of ['$Tar -xf', '$node --version', '$Command service install', '$Command status', '$Command stop', '$Command auth status', '$command version']) {
      expect(calls.filter((line) => line.includes(`& ${program}`)), program).not.toEqual([])
    }
    expect(calls.filter((line) => !/Invoke-HarnessNative \{ & \$[^}]*\}/.test(line))).toEqual([])
    // It reads pipes to their end, and the daemon `harness start` leaves running can hold them.
    expect(calls.filter((line) => /& \$command start\b/i.test(line))).toEqual([])
    const register = source.match(/^function Register-HarnessService[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(register).toContain('} catch { $why = $_.Exception.Message }\n  $exit = if ($why) { 1 } else { $LASTEXITCODE }\n')
  })

  it('tells the task registered but not running now (exit 5, serviceCommand.ts) from a failure', () => {
    expect(SERVICE_REGISTERED_NOT_RUNNING).toBe(5)
    expect(source).toContain('if ($exit -eq 5 -and -not $why) { return }')
  })

  it('tells a daemon that did not come up (exit 6, serviceCommand.ts) from a task that will start one', () => {
    expect(SERVICE_STARTED_NOT_UP).toBe(6)
    const register = source.match(/^function Register-HarnessService[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(register).toContain("if ($exit -eq 6) { return 'did-not-start' }")
  })

  // An install whose daemon did not start ended with "installed" and exit 0. How it ends is decided once every step
  // has run, outside the try: it is no step that failed.
  it('ends by what the restart and the service answered, and fails only without -Desktop', () => {
    const code = (name: string) => (source.match(new RegExp(`^function ${name} [\\s\\S]*?^}\\r?$`, 'm'))?.[0] ?? '')
      .split(/\r?\n/).filter((line) => !line.trimStart().startsWith('#')).join('\n')
    const install = code('Install-Harness')
    const inInstall = (text: string) => { expect(install).toContain(text); return install.indexOf(text) }
    expect(inInstall('return Complete-HarnessInstall -Version $version -Root $root -Restart $restart -Service $service -Desktop:$Desktop -NoService:$NoService -Command $command'))
      .toBeGreaterThan(inInstall('    return 1\n  }'))
    // Set before its step, which -Desktop and -NoService skip: under `irm | iex` the person's own $service is in scope.
    expect(inInstall("$service = ''")).toBeLessThan(inInstall('$service = Register-HarnessService -Command $command'))

    const complete = code('Complete-HarnessInstall')
    const at = (text: string) => { expect(complete).toContain(text); return complete.indexOf(text) }
    at("if ('did-not-start' -eq $Restart -and 'up' -eq $Service) {\n    Write-Host \"  Harness is running now: 'harness service install' started it.\"")
    const failed = at("    if (-not $Desktop) {\n      Write-Host \"  Fix what it says above, then run 'harness start --restart'.\"\n      return 1\n    }")
    expect(at('Write-Host "Harness $Version is installed, but it did not start."')).toBeLessThan(at('Write-Host "  Its log: $Root\\cli\\data\\harness.log"'))
    expect(at('Its log')).toBeLessThan(failed)
    expect(failed).toBeLessThan(at('    Write-HarnessDone -Version $Version -Desktop\n    Write-HarnessGitNote\n    return 0\n'))
    // `$true -eq 'did-not-start'` is true in PowerShell, and a restart that worked answers $true.
    expect(complete).not.toMatch(/\$(Restart|Service) -eq/)
  })

  // G8 / final review R3-6: a reinstall over a signed-in, running install still said `harness login # 1. sign in`.
  it('skips the setup steps in its closing guide when this computer is signed in and Harness runs', () => {
    expect(source).toContain('Write-HarnessDone -Version $Version -Desktop:$Desktop -NoService:$NoService -Command $Command')
    const ready = source.match(/^function Test-HarnessReady[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(ready).toContain('auth status --json')
    expect(ready).toContain('$auth.loggedIn -ne $true')
    // The row as the CLI prints it (`status     ● running · …`), its glyph optional (Windows PowerShell may read it in
    // the console code page), and `● started` too. The CLI's stderr never reaches the closing text (re-review P3).
    expect(ready).toContain("'^\\s*status\\s+(\\S+\\s+)?(running|started)\\b'")
    expect(ready).toContain('auth status --json 2>$null')
    expect(ready).toContain('& $Command status 2>$null')
    const done = source.match(/^function Write-HarnessDone[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(done.indexOf('Test-HarnessReady -Command $Command')).toBeLessThan(done.indexOf('harness login'))
    expect(done).toContain('This computer is signed in and Harness is running: nothing more to set up.')
  })

  // The terminal app is no longer on Windows (#5058): no hn.exe is laid, one an earlier install laid goes, and the
  // payload it checks holds no harness-tui.exe.
  it('lays no hn.exe and takes away an earlier one, checks no harness-tui.exe, and never a tmux', () => {
    expect(source).not.toContain("-Destination (Join-Path $bin 'hn.exe')")
    const command = source.match(/^function Install-HarnessCommand[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(command).toContain("$hn = Join-Path $bin 'hn.exe'")
    // An archive published before it still holds harness-tui.exe: it goes before the folder moves into place.
    const pty = source.match(/Test-HarnessPtyFolder \$unpacked[\s\S]*?Move-Item/)?.[0] ?? ''
    expect(pty).toContain('foreach ($name in $HarnessRetiredPtyFiles)')
    expect(source.match(/^\$HarnessPtyFiles = .*$/m)?.[0]).not.toContain('harness-tui.exe')
    expect(source).not.toMatch(/tmux/i)
  })

  it('moves a running daemon to the new build when it is run again over an install', () => {
    expect(source).toContain('$before = Read-HarnessCurrentCli -Root $root')
    expect(source).toContain('$ptyBefore = Read-HarnessCurrentPty -Root $root')
    expect(source).toContain('$restart = Restart-HarnessDaemon -Command $command -Before $before -After $version -PtyBefore $ptyBefore -PtyAfter $ptyAfter')
  })

  // Off a terminal `harness start` answers 0 over a daemon that cannot work (startReport.ts), and an install with its
  // output captured then said the daemon had moved.
  it('asks the daemon it restarted whether it is in safe mode: the exit code of `harness start` does not say', () => {
    const restart = source.match(/^function Restart-HarnessDaemon[\s\S]*?^}\r?$/m)?.[0] ?? ''
    const at = (text: string) => { expect(restart).toContain(text); return restart.indexOf(text) }
    const exited = at('$started = $start.ExitCode -eq 0\n  if ($started) {\n')
    const asked = at("$started = -not (@(Invoke-HarnessNative { & $Command status }) -match '^\\s*status\\s.*safe mode')\n  }\n  if (-not $started) {")
    expect(at('$start.WaitForExit()')).toBeLessThan(exited)
    expect(exited).toBeLessThan(asked)
    expect(asked).toBeLessThan(at("return 'did-not-start'"))
  })

  it('clears a terminal host probation when it moves current-pty, and names the host when a host-only move does not start', () => {
    const pty = source.match(/^function Install-HarnessPty[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(pty).toContain("if ($before -ne $version) { Remove-Item -LiteralPath (Join-Path $ptyRoot 'pty-pending.json') -Force -ErrorAction SilentlyContinue }")
    expect(pty.indexOf('Write-HarnessPointer -Path $pointer -Value $version')).toBeLessThan(pty.indexOf("'pty-pending.json'"))
    expect(source).toContain(`Write-Host "  Harness did not start again on terminal host \${PtyAfter}. Run 'harness start --restart'."`)
  })

  // Ken's review of #4681: a reinstall over a version folder removed it, then moved the staged one in. A lock partway
  // (an antivirus scan) left a half-removed folder that a running daemon uses. It is moved aside whole first, as
  // writeVersionFolder does (lib/windows/cliVersions.ts), and put back when the staged one does not go in.
  it('moves a version folder it replaces aside before the staged one goes in, and never removes it in place', () => {
    const cli = (source.match(/^function Install-HarnessCli[\s\S]*?^}\r?$/m)?.[0] ?? '')
      .split(/\r?\n/).filter((line) => !line.trimStart().startsWith('#')).join('\n')
    const at = (text: string) => { expect(cli).toContain(text); return cli.indexOf(text) }
    expect(cli).not.toContain('Remove-Item -LiteralPath $target')
    // Move-Item falls back to moving file by file when the rename fails (CI run 46051972659): every move is a rename.
    expect(cli).not.toContain('Move-Item')
    expect(at('[System.IO.Directory]::Move($target, $aside)')).toBeLessThan(at('[System.IO.Directory]::Move($staging, $target)'))
    const putBack = at('[System.IO.Directory]::Move($aside, $target)')
    expect(putBack).toBeGreaterThan(cli.indexOf('[System.IO.Directory]::Move($staging, $target)'))
    expect(putBack).toBeLessThan(at('Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue'))
  })

  // #4018: a terminal host is put in use only once its signatures are checked. Every case below that installs one
  // allows its unsigned build (HARNESS_ALLOW_UNSIGNED=1), and PR CI runs none of them, so only this holds
  // Install-HarnessPty to the check: on the unpacked download, and on a version folder already there.
  it('checks the terminal host\'s signatures before it moves the host into place or points current-pty at it', () => {
    // Its code lines only: a call commented out is no check.
    const pty = (source.match(/^function Install-HarnessPty[\s\S]*?^}\r?$/m)?.[0] ?? '')
      .split(/\r?\n/).filter((line) => !line.trimStart().startsWith('#')).join('\n')
    const at = (text: string) => { expect(pty).toContain(text); return pty.indexOf(text) }
    expect(at('Assert-HarnessPtySigned $unpacked')).toBeLessThan(at('Move-Item -LiteralPath $unpacked -Destination $target'))
    expect(at('Assert-HarnessPtySigned $target')).toBeLessThan(at('Write-HarnessPointer -Path $pointer -Value $version'))
  })

  // Without opening each of these, or replacing it, the daemon cannot start, and a file an uninstall left delete-pending stays so until the
  // computer restarts: an install over it would end with a Harness that does not start.
  it('opens what the daemon cannot start without, before it downloads anything, in every mode', () => {
    const code = (name: string) => (source.match(new RegExp(`^function ${name} [\\s\\S]*?^}\\r?$`, 'm'))?.[0] ?? '')
      .split(/\r?\n/).filter((line) => !line.trimStart().startsWith('#')).join('\n')
    // By name where the daemon has one: what it opens, and what it replaces at the default port (core/main.ts).
    const started = ['computer-id', ...['hook-token', 'hook-credential', DAEMON_TOKEN_FILE, basename(daemonRecordPath('data', 18473))].map((name) => `cli\\data\\${name}`)]
    expect(started.at(-1)).toBe('cli\\data\\daemon-18473.json')
    expect(source.split(/\r?\n/)).toContain(`$HarnessStartFiles = @(${started.map((name) => `'${name}'`).join(', ')})`)
    const opens = code('Get-HarnessUnreadableFile')
    expect(opens).toContain("[IO.FileShare]'ReadWrite, Delete'")
    expect(opens).toContain('[IO.Directory]::GetFileSystemEntries(')
    expect(opens).not.toMatch(/Test-Path|::Exists/)

    const install = code('Install-Harness')
    const at = (text: string) => { expect(install).toContain(text); return install.indexOf(text) }
    const step = at("$step = 'Reading Harness files'")
    const call = at('Get-HarnessUnreadableFile -Root $root')
    const manifests = at('Get-HarnessManifests')
    expect(at('$platform = Get-HarnessPlatform')).toBeLessThan(step)
    expect(step).toBeLessThan(call)
    expect(call).toBeLessThan(manifests)
    // Past the param line no mode is read before the call: nothing can switch the check off.
    expect(install.slice(at("$ErrorActionPreference = 'Stop'"), call)).not.toMatch(/\$(Desktop|NoService)/)
    // Never "delete it": the backend binds this computer by computer-id.
    const said = install.slice(call, manifests)
    expect(said).toContain('throw "$($unreadable.path) cannot be opened ($($unreadable.reason)). Restart this computer, then run the installer again. If it still cannot be opened, check its permissions."')
    expect(said).not.toMatch(/delete/i)
  })

  it('keeps exactly one app-default line off in the CLI source', () => {
    expect(source.split(/\r?\n/).filter((line) => line.startsWith('$HarnessInstallApp ='))).toEqual(['$HarnessInstallApp = $false'])
    expect(source).toContain('if ($App -or $HarnessInstallApp) {')
  })

  // The desktop app is Tim; the CLI the rest of the script installs stays Harness. harness-install.exe says the
  // same lines (installer/src/flow.rs).
  it('names the desktop app Tim in -App, and only there', () => {
    const app = source.match(/^function Install-HarnessApp[\s\S]*?^}\r?$/m)?.[0] ?? ''
    for (const line of [
      'Write-Host "Installing Tim $version for $platform"',
      "$step = 'Downloading Tim'",
      "$step = 'Unpacking Tim'",
      "$step = 'Installing Tim'",
      'Write-Host "Tim could not be installed. The step that failed: $step."',
      "Write-Host '  Tim was installed and can be used.'",
      'Write-Host "Tim $version is installed, and it is opening now."',
    ]) {
      expect(app).toContain(line)
    }
    expect(app).not.toMatch(/Harness desktop app/)
    expect(source).toContain('Write-Host "Harness could not be installed. The step that failed: $step."')
  })

  // Tim's zips are on tim-*, their launcher Tim.exe. A manifest with none of them for this PC is one from before the
  // bridge release (desktop/RELEASE.md): its old desktop-windows-* keys hold Harness's package, whose Harness.exe
  // installs an app that moves itself to Tim. So a CLI released before the bridge still installs the app.
  // harness-install.exe chooses the same (installer/src/model.rs, the shared entry vectors).
  it('-App reads the tim-* keys, and the old keys with their Harness.exe only when there is none of Tim\'s', () => {
    const select = source.match(/^function Select-HarnessAppEntry[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(select).toContain("@(@('tim-windows-arm64', 'tim-windows-x64'), 'Tim.exe'), @(@('desktop-windows-arm64', 'desktop-windows-x64'), 'Harness.exe')")
    expect(select).toContain("@(@('tim-windows-x64'), 'Tim.exe'), @(@('desktop-windows-x64'), 'Harness.exe')")
    expect(select).toContain('launcher = $launcher')
    const app = source.match(/^function Install-HarnessApp[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(app).toContain('$launcher = Join-Path $folder $entry.launcher')
    expect(app).toContain('throw "The download has no $($entry.launcher), so it is not the Tim app."')
    // In the folder its launcher installs: Programs\Tim, or Programs\Harness for the old keys' Harness.exe.
    expect(app).toContain("$installs = [IO.Path]::GetFileNameWithoutExtension([string]$entry.launcher)")
    expect(app).toContain('Its log is launch.log, in Programs\\$installs under $env:LOCALAPPDATA.')
  })

  it('waits for the extracted launcher only, not the installed app it starts', () => {
    const start = source.match(/^function Start-HarnessAppInstall[\s\S]*?^}\r?$/m)?.[0] ?? ''
    expect(start).toContain('$process.WaitForExit()')
    expect(start).not.toMatch(/Start-Process/)
  })

  // Harness Device turns these lines into its install step's copy by how they start (its fixed table in
  // the app's Rust): a change to one of them is a change there too.
  it('keeps the step lines Harness Device names', () => {
    for (const line of [
      'Write-Host "  Downloading Node ',
      'Write-Host "  Downloading Harness ',
      'Write-Host "  Downloading the terminal host ',
      'Write-Host "  OK ',
      'Write-Host "Harness could not be installed. The step that failed: ',
    ]) {
      expect(source).toContain(line)
    }
  })
})

const windows = process.platform === 'win32'
const scratch: string[] = []
const subkeys: string[] = []
const session = windowsPowerShell()
// The session first, then the registry keys, the folders last: a folder a still-running program holds cannot be
// removed, and must not leave keys behind. A session that did not end still fails the file, after the clean-up.
afterAll(async () => {
  try {
    await session.close()
  } finally {
    for (const key of subkeys) spawnSync('reg.exe', ['delete', `HKCU\\${key}`, '/f'], { encoding: 'utf8' })
    for (const dir of scratch) {
      try { await removeRoot(dir) } catch { /* left in the temp folder */ }
    }
  }
}, 60_000)

/**
 * The PSModulePath Windows PowerShell 5.1 starts with:
 * - `default`: none given, so 5.1 builds its own (a person's PowerShell window, a cmd window);
 * - `inherited`: whatever this process has. Under a PowerShell 7 step (CI) that puts 7's modules first;
 * - `powershell7`: that CI shape on any computer, with a stand-in for 7's Microsoft.PowerShell.Utility first. Like
 *   7's own, it lists Get-FileHash among its cmdlets and nests the Utility DLL, which 5.1 finds in its own GAC. 5.1's
 *   autoload loads it for the first Utility cmdlet used, and Get-FileHash, a script function only 5.1's own module
 *   defines, is then "not recognized" (CI run 38826134075; the same with pwsh 7.6.7's real module on the VM).
 */
type ModulePath = 'default' | 'inherited' | 'powershell7'
let powershell7Modules: string | undefined
function powershellEnv(modulePath: ModulePath, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'psmodulepath')
  if (modulePath !== 'inherited' && key) delete env[key]
  if (modulePath === 'powershell7') {
    if (!powershell7Modules) {
      powershell7Modules = mkdtempSync(join(tmpdir(), 'harness-ps7-modules-'))
      scratch.push(powershell7Modules)
      const module = join(powershell7Modules, 'Microsoft.PowerShell.Utility')
      mkdirSync(module)
      writeFileSync(join(module, 'Microsoft.PowerShell.Utility.psd1'), "@{ ModuleVersion = '7.0.0.0'; CompatiblePSEditions = @('Core'); PowerShellVersion = '3.0'; NestedModules = @('Microsoft.PowerShell.Commands.Utility.dll'); CmdletsToExport = @('Add-Type', 'ConvertFrom-Json', 'Get-FileHash', 'Invoke-WebRequest', 'New-Object', 'Select-Object', 'Start-Sleep', 'Write-Host') }\r\n")
      // And for Microsoft.PowerShell.Security: one that names Get-AuthenticodeSignature and cannot give it to 5.1, so
      // autoload taking it is "not recognized" (install.ps1 Get-HarnessPtySignatureProblems imports 5.1's own).
      const security = join(powershell7Modules, 'Microsoft.PowerShell.Security')
      mkdirSync(security)
      writeFileSync(join(security, 'Microsoft.PowerShell.Security.psd1'), "@{ ModuleVersion = '7.0.0.0'; CompatiblePSEditions = @('Core'); PowerShellVersion = '3.0'; CmdletsToExport = @('Get-AuthenticodeSignature') }\r\n")
    }
    const system = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules')
    env.PSModulePath = `${powershell7Modules};${join(process.env.ProgramFiles!, 'WindowsPowerShell', 'Modules')};${system}`
  }
  return { ...env, ...extra }
}

/**
 * Run [script] in Windows PowerShell 5.1 with the installer dot-sourced in library mode, in a runspace of this file's
 * one session: a powershell.exe of its own would pay module autoload's first command again, 22 to 29 s on
 * windows-11-arm.
 */
async function ps(script: string, env: NodeJS.ProcessEnv = {}, modulePath: ModulePath = 'default'): Promise<PowerShellRun> {
  return session.run(`$ErrorActionPreference = 'Stop'; . '${installer}'; ${script}`, { env: powershellEnv(modulePath, { HARNESS_INSTALL_LIBRARY: '1', ...env }) })
}

/** The message a call throws, or `no error`. */
const thrown = async (call: string): Promise<string> => (await ps(`try { ${call} | Out-Null; 'no error' } catch { $_.Exception.Message }`)).stdout

/** What the daemon cannot start without, under `.harness` (install.ps1 $HarnessStartFiles). */
const STARTS_WITH = ['computer-id', ...['hook-token', 'hook-credential', DAEMON_TOKEN_FILE, 'daemon-18473.json'].map((name) => join('cli', 'data', name))]

// Each case makes several calls, and the session's first pays module autoload's first command, 22 to 29 s on
// windows-11-arm. When each call started a powershell.exe, the default 5 seconds timed out six of the seven cases on
// the ARM64 VM.
describe.runIf(windows)('install.ps1 building blocks, in Windows PowerShell 5.1', { timeout: 120_000 }, () => {
  it('names this computer\'s platform from the native architecture, and refuses one Harness is not built for', async () => {
    expect((await ps("Get-HarnessPlatform -Architecture 'AMD64'")).stdout).toBe('win32-x64')
    expect((await ps("Get-HarnessPlatform -Architecture 'ARM64'")).stdout).toBe('win32-arm64')
    expect(await thrown("Get-HarnessPlatform -Architecture 'x86'")).toContain('not supported')
    expect((await ps('Get-HarnessPlatform')).stdout).toMatch(/^win32-(x64|arm64)$/)
  })

  it('refuses a Windows older than ConPTY, and a Windows without its own tar.exe', async () => {
    expect(await thrown('Test-HarnessHost -Build 17134')).toContain('Windows 10 version 1809 or later')
    const empty = mkdtempSync(join(tmpdir(), 'harness-ps1-root-'))
    scratch.push(empty)
    expect(await thrown(`Test-HarnessHost -Build 22631 -SystemRoot '${empty}'`)).toContain('tar.exe')
    expect((await ps('Test-HarnessHost')).stdout.toLowerCase()).toBe(join(process.env.SystemRoot!, 'System32', 'tar.exe').toLowerCase())
  })

  // 2026-10-28: 0 of 25 Windows Store installs succeeded; where git was missing, the clone failed at once.
  it('finds git on PATH or where Git for Windows installs it, and says how to get Git for Windows when there is none', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-ps1-git-'))
    scratch.push(root)
    const cmd = join(root, 'Git', 'cmd')
    mkdirSync(cmd, { recursive: true })
    writeFileSync(join(cmd, 'git.exe'), '')
    expect((await ps(`Find-HarnessGit -Path 'C:\\nowhere;${cmd}' -Roots @()`)).stdout).toBe(join(cmd, 'git.exe'))
    expect((await ps(`Find-HarnessGit -Path '' -Roots @('${root}')`)).stdout).toBe(join(cmd, 'git.exe'))
    expect((await ps(`Find-HarnessGit -Path '' -Roots @()`)).stdout).toBe('')
    // A PATH entry on a drive that is not there (an unplugged USB disk, an unmapped share), or one written in quotes:
    // Join-Path stops on the first under errors-stop, and a finished install then exited as failed (review of #2025).
    const absent = 'ZYXWVUTSRQ'.split('').find((letter) => !existsSync(`${letter}:\\`))!
    const odd = await ps(`Find-HarnessGit -Path '${absent}:\\gone;"C:\\quoted dir";${cmd}' -Roots @('${absent}:\\gone')`)
    expect(odd.stdout, odd.stderr).toBe(join(cmd, 'git.exe'))
    expect(odd.status).toBe(0)
    const missing = (await ps(`Write-HarnessGitNote -Git ''`)).stdout
    expect(missing).toContain('Git for Windows is not installed')
    expect(missing).toContain('winget install --id Git.Git -e')
    expect(missing).toContain('https://git-scm.com/download/win')
    expect((await ps(`Write-HarnessGitNote -Git '${join(cmd, 'git.exe')}'`)).stdout).toBe('')
  })

  it('trusts https:// and local files only, and resolves a local manifest\'s relative names against its folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ps1-ref-'))
    scratch.push(dir)
    const manifest = join(dir, 'install-manifest.json')
    writeFileSync(manifest, '{}')
    expect((await ps(`Resolve-HarnessRef 'cli.js' '${manifest}'`)).stdout).toBe(join(dir, 'cli.js'))
    expect((await ps(`Resolve-HarnessRef 'https://cdn.example/a.zip' '${manifest}'`)).stdout).toBe('https://cdn.example/a.zip')
    expect(await thrown(`Resolve-HarnessRef 'http://cdn.example/a.zip' '${manifest}'`)).toContain('https://')
    expect(await thrown("Resolve-HarnessRef 'cli.js' 'https://cdn.example/metadata.json'")).toContain('not an https:// address')
    expect(await thrown("Get-HarnessJson 'http://cdn.example/metadata.json'")).toContain('https://')
  })

  it('keeps a download only when its size and SHA-256 are the manifest\'s', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ps1-dl-'))
    scratch.push(dir)
    const file = join(dir, 'payload.bin')
    writeFileSync(file, 'harness')
    const sha = 'a'.repeat(64) // a valid shape, not this file's digest
    const real = createHash('sha256').update('harness').digest('hex')
    const out = join(dir, 'out.bin')
    expect((await ps(`Save-HarnessVerified -Source '${file}' -Destination '${out}' -Sha256 '${real}' -Size 7; 'ok'`)).stdout).toBe('ok')
    // Also with PowerShell 7's modules first on PSModulePath, as a PowerShell 7 window or CI hands it on.
    expect((await ps(`Save-HarnessVerified -Source '${file}' -Destination '${out}' -Sha256 '${real}' -Size 7; 'ok'`, {}, 'powershell7')).stdout).toBe('ok')
    expect((await ps(`Get-HarnessSha256 '${file}'`, {}, 'powershell7')).stdout).toBe(real)
    expect(await thrown(`Save-HarnessVerified -Source '${file}' -Destination '${out}' -Sha256 '${real}' -Size 8`)).toContain('7 bytes, but the manifest says 8')
    expect(await thrown(`Save-HarnessVerified -Source '${file}' -Destination '${out}' -Sha256 '${sha}' -Size 7`)).toContain('failed its checksum')
    expect(await thrown(`Save-HarnessVerified -Source '${file}' -Destination '${out}' -Sha256 'nope' -Size 7`)).toContain('no valid SHA-256')
  })

  it('writes a pointer as its value and CRLF, with no BOM, and replaces one that is there', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ps1-ptr-'))
    scratch.push(dir)
    const pointer = join(dir, 'current')
    expect((await ps(`Write-HarnessPointer -Path '${pointer}' -Value '1.2.3'; 'ok'`)).stdout).toBe('ok')
    expect((await ps(`Write-HarnessPointer -Path '${pointer}' -Value '1.2.4'; 'ok'`)).stdout).toBe('ok')
    expect(readFileSync(pointer)).toEqual(Buffer.from('1.2.4\r\n'))
    expect(readdirSync(dir)).toEqual(['current']) // no temporary file left beside it
  })

  it('adds the bin folder to the user\'s PATH once, keeping the value\'s kind and what was there', async () => {
    const subkey = `Software\\HarnessInstallTest\\${randomUUID()}`
    subkeys.push(subkey)
    spawnSync('reg.exe', ['add', `HKCU\\${subkey}`, '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', '%SystemRoot%\\fake', '/f'], { encoding: 'utf8' })
    const bin = 'C:\\Users\\someone\\.harness\\bin'
    expect((await ps(`Add-HarnessUserPath -Directory '${bin}' -SubKey '${subkey}'`)).stdout).toBe('True')
    expect((await ps(`Add-HarnessUserPath -Directory '${bin}\\' -SubKey '${subkey}'`)).stdout).toBe('False')
    const query = spawnSync('reg.exe', ['query', `HKCU\\${subkey}`, '/v', 'Path'], { encoding: 'utf8' }).stdout
    expect(query).toContain('REG_EXPAND_SZ')
    expect(query).toContain(`%SystemRoot%\\fake;${bin}`)
  })

  it('writes PATH under HARNESS_INSTALL_ENV_KEY when no -SubKey is given, so a test never reaches the real one', async () => {
    const subkey = `Software\\HarnessInstallTest\\${randomUUID()}`
    subkeys.push(subkey)
    const bin = `C:\\Users\\someone\\.harness-${randomUUID()}\\bin`
    expect((await ps(`Add-HarnessUserPath -Directory '${bin}'`, { HARNESS_INSTALL_ENV_KEY: subkey })).stdout).toBe('True')
    expect(spawnSync('reg.exe', ['query', `HKCU\\${subkey}`, '/v', 'Path'], { encoding: 'utf8' }).stdout).toContain(bin)
    expect(spawnSync('reg.exe', ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8' }).stdout).not.toContain(bin)
  })

  it('prints a program\'s stderr as it is, and answers its output and exit code alone, also with the error stream redirected', async () => {
    const run = await ps(`$said = @(Invoke-HarnessNative { & cmd.exe /c 'echo out& echo err 1>&2& exit 3' } 2>&1); "<$said> $LASTEXITCODE"`)
    expect(run.stdout.split(/\r?\n/).map((line) => line.trim()), run.stderr).toEqual(['err', '<out> 3'])
    const dropped = await ps(`$said = @(Invoke-HarnessNative { & cmd.exe /c 'echo out& echo err 1>&2& exit 3' 2>$null } 2>&1); "<$said> $LASTEXITCODE"`)
    expect(dropped.stdout, dropped.stderr).toBe('<out> 3')
    expect(await thrown("Invoke-HarnessNative { & 'C:\\nowhere\\harness.exe' }")).toContain('C:\\nowhere\\harness.exe')
  })

  it('reads one -Manifest document for all three entries, and says which entry is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ps1-man-'))
    scratch.push(dir)
    const manifest = join(dir, 'install-manifest.json')
    writeFileSync(manifest, JSON.stringify({ cli: { version: '1.2.3' }, node: { 'win32-x64': { version: 'v22.0.0' } }, pty: { 'win32-x64': { version: '1.2.3' } } }))
    expect((await ps(`(Get-HarnessManifests -Manifest '${manifest}' -Platform 'win32-x64').node.entry.version`)).stdout).toBe('v22.0.0')
    expect((await ps(`(Get-HarnessManifests -Manifest '${manifest}' -Platform 'win32-x64').pty.source`)).stdout).toBe(manifest)
    const partial = join(dir, 'partial.json')
    writeFileSync(partial, JSON.stringify({ cli: { version: '1.2.3' }, node: { 'win32-x64': { version: 'v22.0.0' } }, pty: {} }))
    expect(await thrown(`Get-HarnessManifests -Manifest '${partial}' -Platform 'win32-x64'`)).toContain("no 'win32-x64' entry")
    expect(await thrown(`Get-HarnessManifests -Manifest '${join(dir, 'missing.json')}' -Platform 'win32-x64'`)).toContain('missing.json')
  })

  // 2026-11-09: production named an unsigned terminal host, Smart App Control blocked harness-launch.exe, and Harness
  // could neither start nor update itself on that computer.
  it('names each terminal host file that is unsigned or signed by someone else, also under PowerShell 7\'s modules', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ps1-sig-'))
    scratch.push(dir)
    const names = ['harness-pty.exe', 'harness-launch.exe', 'harness.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe']
    for (const name of names) writeFileSync(join(dir, name), name)
    // Not programs at all: Windows reads no signature format there (UnknownError; an unsigned program is NotSigned).
    const unsigned = await ps(`Get-HarnessPtySignatureProblems '${dir}'`, {}, 'powershell7')
    expect(unsigned.stdout.split(/\r?\n/), unsigned.stderr).toEqual(names.map((name) => `${name} is UnknownError`))
    // Validly signed, by the wrong signer: node.exe carries the OpenJS Foundation's signature.
    for (const name of names) writeFileSync(join(dir, name), readFileSync(process.execPath))
    const signer = (await ps(`Get-HarnessPtySignatureProblems '${dir}'`, {}, 'powershell7')).stdout.split(/\r?\n/)
    expect(signer).toEqual(names.map((name) => `${name} is signed by 'OpenJS Foundation', not '${['conpty.dll', 'OpenConsole.exe'].includes(name) ? 'Microsoft Corporation' : 'AUTONOMOUS INC.'}'`))
    // The install step refuses either, unless a developer's build is allowed on purpose.
    expect(await thrown(`Assert-HarnessPtySigned '${dir}'`)).toContain("not installed: harness-pty.exe is signed by 'OpenJS Foundation'")
    const allowed = await ps(`Assert-HarnessPtySigned '${dir}'; 'ok'`, { HARNESS_ALLOW_UNSIGNED: '1' })
    expect(allowed.stdout).toContain('HARNESS_ALLOW_UNSIGNED=1')
    expect(allowed.stdout.endsWith('ok')).toBe(true)
  })

  /** A `.harness` with the three files the daemon cannot start without. */
  function startFiles(): string {
    const root = mkdtempSync(join(tmpdir(), 'harness-ps1-start-'))
    scratch.push(root)
    mkdirSync(join(root, 'cli', 'data'), { recursive: true })
    for (const name of STARTS_WITH) writeFileSync(join(root, name), 'x')
    return root
  }

  it.each(STARTS_WITH)('names %s when it cannot be opened: held, or a folder at its name', async (name) => {
    const root = startFiles()
    const file = join(root, name)
    const unreadable = `$f = Get-HarnessUnreadableFile -Root '${root}' -Tries 2 -WaitMs 1; $f.path; [bool]$f.reason`
    const held = await ps(`$h = [IO.File]::Open('${file}', 'Open', 'Read', 'None'); try { ${unreadable} } finally { $h.Dispose() }`)
    expect(held.stdout.split(/\r?\n/), held.stderr).toEqual([file, 'True'])
    rmSync(file)
    mkdirSync(file)
    const folder = await ps(unreadable)
    expect(folder.stdout.split(/\r?\n/), folder.stderr).toEqual([file, 'True'])
  })

  it('names no file when all of them open, when a running daemon has one open, and when none is listed', async () => {
    const root = startFiles()
    const none = (at: string) => `$null -eq (Get-HarnessUnreadableFile -Root '${at}' -Tries 1)`
    expect((await ps(none(root))).stdout).toBe('True')
    const open = await ps(`$h = [IO.File]::Open('${join(root, 'computer-id')}', 'Open', 'ReadWrite', 'ReadWrite'); try { ${none(root)} } finally { $h.Dispose() }`)
    expect(open.stdout, open.stderr).toBe('True')
    // The folders with none of the files, then no cli\data, then no .harness at all: a first install.
    for (const name of STARTS_WITH) rmSync(join(root, name))
    expect((await ps(none(root))).stdout).toBe('True')
    rmSync(join(root, 'cli'), { recursive: true })
    expect((await ps(none(root))).stdout).toBe('True')
    expect((await ps(none(join(root, '.harness')))).stdout).toBe('True')
  })

  // Start-Sleep is the case's own in these two: what happens while the installer waits, with no time spent.
  it('tries a file that cannot be opened again, and names none once it is freed', async () => {
    const root = startFiles()
    const run = await ps(`$global:waits = @(); $h = [IO.File]::Open('${join(root, 'computer-id')}', 'Open', 'Read', 'None'); function Start-Sleep { param([int]$Milliseconds) $global:waits += $Milliseconds; $h.Dispose() }; $f = Get-HarnessUnreadableFile -Root '${root}'; $null -eq $f; $global:waits -join ','`)
    expect(run.stdout.split(/\r?\n/), run.stderr).toEqual(['True', '500'])
  })

  it('waits once between two tries, however many files cannot be opened', async () => {
    const root = startFiles()
    const run = await ps(`$global:waits = @(); function Start-Sleep { param([int]$Milliseconds) $global:waits += $Milliseconds }; $h = @($HarnessStartFiles | ForEach-Object { [IO.File]::Open((Join-Path '${root}' $_), 'Open', 'Read', 'None') }); try { (Get-HarnessUnreadableFile -Root '${root}' -Tries 3 -WaitMs 20).path; $global:waits -join ',' } finally { foreach ($s in $h) { $s.Dispose() } }`)
    expect(run.stdout.split(/\r?\n/), run.stderr).toEqual([join(root, 'computer-id'), '20,20'])
  })
})

// A whole install starts powershell.exe, Node and cmd many times, and unpacks an 80 MB node.exe: about a minute a
// case on the ARM64 VM.
describe.runIf(windows)('install.ps1, installing for real from a local manifest', { timeout: 300_000 }, () => {
  /**
   * The real harness.exe (pty/src/command.rs), which these cases run: $HARNESS_EXE_BIN, or this tree's cargo build.
   * Build it with `cd pty && cargo build --bin harness`.
   */
  function harnessExe(): Buffer {
    const candidates = [process.env.HARNESS_EXE_BIN, ...['release', 'debug'].map((profile) => join(process.cwd(), '..', 'pty', 'target', profile, 'harness.exe'))]
    const found = candidates.find((file): file is string => !!file && existsSync(file))
    if (!found) throw new Error('No harness.exe: build it with `cd pty && cargo build --bin harness`, or set HARNESS_EXE_BIN.')
    return readFileSync(found)
  }

  /** The follower's fake inbox.mjs: it says its own name, then its arguments, as cli.js says only its arguments. */
  const inboxMjs = "console.log('inbox.mjs ' + JSON.stringify(process.argv.slice(2)))\n"

  /**
   * A build of everything install.ps1 downloads:
   * - a Node zip of nodejs.org's shape, holding the Node running this test;
   * - a pty zip with the real harness.exe, and four files that only need to exist (nothing here runs them);
   * - a CLI that answers `version`, waits on `wait <file>` until that file exists, and echoes any other arguments
   *   as JSON.
   * Each manifest entry names its file relative to the manifest. [exeSuffix] makes a harness.exe with other bytes
   * that still runs (bytes after a program's end are ignored). [inbox] is the follower's inbox.mjs, named in the
   * manifest (with [inboxSha] in place of its digest); [rawInbox] is written as the manifest's `inbox` as it is, with
   * the fake inbox.mjs beside it, so a rule that took it would find a file to install. [warns]: its CLI writes a line to
   * stderr at every command. [reason]: its `service install` writes that to stderr and exits 6. [ptyExtra]: more entries
   * in the terminal host's zip, each a file or a folder holding one.
   */
  function build(platform: string, overrides: { cliSha?: string; exeSuffix?: string; ptyVersion?: string; inbox?: string; inboxSha?: string; rawInbox?: unknown; warns?: boolean; reason?: string; ptyExtra?: Record<string, 'file' | 'folder'> } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ps1-build-'))
    scratch.push(dir)
    const tar = join(process.env.SystemRoot!, 'System32', 'tar.exe')
    const archiveRoot = `node-v22.0.0-win-${platform.slice('win32-'.length)}`
    mkdirSync(join(dir, 'src', archiveRoot), { recursive: true })
    writeFileSync(join(dir, 'src', archiveRoot, 'node.exe'), readFileSync(process.execPath))
    spawnSync(tar, ['-a', '-cf', join(dir, 'node.zip'), '-C', join(dir, 'src'), archiveRoot])
    mkdirSync(join(dir, 'payload'))
    for (const name of ['harness-pty.exe', 'harness-launch.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe']) writeFileSync(join(dir, 'payload', name), name)
    writeFileSync(join(dir, 'payload', 'harness.exe'), Buffer.concat([harnessExe(), Buffer.from(overrides.exeSuffix ?? '')]))
    const extra = Object.entries(overrides.ptyExtra ?? {})
    for (const [name, kind] of extra) {
      if (kind === 'file') writeFileSync(join(dir, 'payload', name), name)
      else { mkdirSync(join(dir, 'payload', name)); writeFileSync(join(dir, 'payload', name, 'inside.dll'), name) }
    }
    spawnSync(tar, ['-a', '-cf', join(dir, 'pty.zip'), '-C', join(dir, 'payload'), 'harness-pty.exe', 'harness-launch.exe', 'harness.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe', ...extra.map(([name]) => name)])
    writeFileSync(join(dir, 'cli.js'), [
      "import { existsSync } from 'node:fs'",
      'const a = process.argv.slice(2)',
      overrides.warns ? "console.error('a line on stderr')" : '',
      "if (a[0] === 'version') console.log('9.8.7')",
      "else if (a[0] === 'wait') { setInterval(() => { if (existsSync(a[1])) process.exit(0) }, 100); setTimeout(() => process.exit(9), 120000) }",
      overrides.reason ? `else if (a[0] === 'service') { console.error(${JSON.stringify(overrides.reason)}); process.exitCode = 6 }` : '',
      "else { console.log(JSON.stringify(a)); process.exitCode = a.includes('fail') ? 7 : 0 }",
      '',
    ].join('\n'))
    writeFileSync(join(dir, 'notify.mjs'), 'export {}\n')
    const ref = (name: string) => {
      const bytes = readFileSync(join(dir, name))
      return { url: name, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
    }
    const cli = ref('cli.js')
    writeFileSync(join(dir, 'inbox.mjs'), overrides.inbox ?? inboxMjs)
    const inbox = 'rawInbox' in overrides ? { inbox: overrides.rawInbox }
      : overrides.inbox === undefined ? {}
      : { inbox: { ...ref('inbox.mjs'), sha256: overrides.inboxSha ?? ref('inbox.mjs').sha256 } }
    const manifest = {
      cli: { version: '9.8.7', cli: { ...cli, sha256: overrides.cliSha ?? cli.sha256 }, notify: ref('notify.mjs'), ...inbox },
      node: { [platform]: { version: 'v22.0.0', ...ref('node.zip'), archiveRoot } },
      pty: { [platform]: { version: overrides.ptyVersion ?? '9.8.7', ...ref('pty.zip') } },
    }
    writeFileSync(join(dir, 'install-manifest.json'), JSON.stringify(manifest, null, 2))
    return join(dir, 'install-manifest.json')
  }

  /**
   * A fresh profile whose name has a space, a non-ASCII letter, a CJK character and an `&`: quoting and code pages
   * are what such a name breaks.
   */
  function profile(): string {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ps1-home-'))
    scratch.push(dir)
    const home = join(dir, 'Jö 日 & co')
    mkdirSync(home)
    return home
  }

  /**
   * The environment of a whole install run in this block: the throwaway profile and PATH key, then [env]. These
   * builds' payload files are not signed (`build`), so every run allows that, as only a test may. In one place
   * because the two `irm | iex` cases built their own, and when install.ps1 began to refuse an unsigned terminal
   * host (#4018, 2026-11-11) the Restricted one was refused.
   */
  function installEnv(home: string, subkey: string, env: NodeJS.ProcessEnv = {}, modulePath: ModulePath = 'default'): NodeJS.ProcessEnv {
    return powershellEnv(modulePath, { USERPROFILE: home, HARNESS_INSTALL_ENV_KEY: subkey, HARNESS_ALLOW_UNSIGNED: '1', ...env })
  }

  function install(home: string, manifest: string, subkey: string, extra: string[] = ['-NoService'], modulePath: ModulePath = 'default') {
    return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', installer, '-Manifest', manifest, ...extra], {
      encoding: 'utf8', env: installEnv(home, subkey, {}, modulePath), timeout: 300_000,
    })
  }

  // Asked once for the file, and kept only once answered with a platform: a kept failure (a call that timed out, or
  // one that ended on an error and printed nothing) would fail every later case with it.
  let native: string | undefined
  const platform = async () => {
    if (native) return native
    const run = await ps('Get-HarnessPlatform')
    if (run.status !== 0 || !run.stdout) throw new Error(`Get-HarnessPlatform gave no platform: status ${run.status}, ${run.stderr}`)
    return (native = run.stdout)
  }
  const freshKey = () => {
    const subkey = `Software\\HarnessInstallTest\\${randomUUID()}`
    subkeys.push(subkey)
    return subkey
  }

  /** This process's environment with [bin] first on PATH, under the name Windows gave PATH here. */
  function withBin(bin: string): NodeJS.ProcessEnv {
    const env = { ...process.env }
    const name = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'Path'
    env[name] = `${bin};${env[name] ?? ''}`
    return env
  }

  /**
   * The Path value under HKCU\<subkey>, as stored (not expanded). Not through `reg.exe query`: it prints to a pipe in
   * the OEM code page, which turns `ö` and `日` into other bytes, so the profile path would never match.
   * PowerShell prints the value as base64 of its UTF-16 bytes, which no code page can change.
   */
  async function userPathValue(subkey: string): Promise<string> {
    const script = `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('${subkey}'); $v = if ($k) { [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames') } else { '' }; [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($v))`
    const run = await session.run(script)
    return Buffer.from(run.stdout, 'base64').toString('utf16le')
  }

  const ticks = async (file: string) => (await session.run(`(Get-Item -LiteralPath '${file}').LastWriteTimeUtc.Ticks`)).stdout

  it('lays the version folders, the pointers and both programs down, and harness works by its full path', async () => {
    const home = profile()
    const subkey = freshKey()
    const key = await platform()
    // What an earlier install wrote: a harness.cmd, which re-parsed its arguments. It must go.
    mkdirSync(join(home, '.harness', 'bin'), { recursive: true })
    writeFileSync(join(home, '.harness', 'bin', 'harness.cmd'), '@echo off\r\n')
    const run = install(home, build(key), subkey)
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)

    const root = join(home, '.harness')
    const node = join(root, 'runtime', `node-v22.0.0-${key}`, 'node.exe')
    expect(readFileSync(join(root, 'cli', 'current'), 'utf8')).toBe('9.8.7\r\n')
    expect(readFileSync(join(root, 'runtime', 'current-node'), 'utf8')).toBe(`${node}\r\n`)
    expect(readFileSync(join(root, 'runtime', 'pty', 'current-pty'), 'utf8')).toBe('9.8.7\r\n')
    expect(JSON.parse(readFileSync(join(root, 'cli', '9.8.7', 'package.json'), 'utf8'))).toEqual({ type: 'module' })
    expect(readFileSync(join(root, 'cli', 'notify.mjs'), 'utf8')).toBe('export {}\n')
    expect(readFileSync(join(root, 'bin', 'harness-launch.exe'), 'utf8')).toBe('harness-launch.exe')
    expect(readFileSync(join(root, 'bin', 'harness.exe')).equals(harnessExe())).toBe(true)
    expect(existsSync(join(root, 'bin', 'harness.cmd'))).toBe(false)
    for (const name of ['harness-pty.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe']) expect(readFileSync(join(root, 'runtime', 'pty', '9.8.7', name), 'utf8')).toBe(name)

    // By its full path, whose folder has a space, an `&` and letters outside the ANSI code page: from PowerShell,
    // and from cmd, with the exit code passed back both ways.
    const command = join(root, 'bin', 'harness.exe')
    const viaPowerShell = spawnSync('powershell.exe', ['-NoProfile', '-Command', `& '${command}' echo 'two words' '50%'; exit $LASTEXITCODE`], { encoding: 'utf8' })
    expect(viaPowerShell.stdout.trim()).toBe('["echo","two words","50%"]')
    expect(spawnSync('powershell.exe', ['-NoProfile', '-Command', `& '${command}' fail; exit $LASTEXITCODE`], { encoding: 'utf8' }).status).toBe(7)
    const viaCmd = spawnSync('cmd.exe', ['/d', '/s', '/c', `""${command}" version"`], { encoding: 'utf8', windowsVerbatimArguments: true })
    expect(viaCmd.stdout.trim()).toBe('9.8.7')
    expect(spawnSync('cmd.exe', ['/d', '/s', '/c', `""${command}" fail"`], { encoding: 'utf8', windowsVerbatimArguments: true }).status).toBe(7)

    const path = await userPathValue(subkey)
    expect(path.split(';')).toContain(join(root, 'bin'))
    expect(run.stdout).toContain('harness 9.8.7 installed')
  })

  it('runs again over itself: nothing downloaded twice, PATH not doubled, the programs and notify.mjs left as they are', async () => {
    const home = profile()
    const subkey = freshKey()
    const manifest = build(await platform())
    // This process's own PSModulePath, as it is: a PowerShell 7 one in CI.
    expect(install(home, manifest, subkey, ['-NoService'], 'inherited').status).toBe(0)
    const kept = ['bin\\harness.exe', 'bin\\harness-launch.exe', 'cli\\notify.mjs'].map((name) => join(home, '.harness', name))
    const before = await Promise.all(kept.map(ticks))
    const again = install(home, manifest, subkey, ['-NoService'], 'inherited')
    expect(again.status, again.stdout).toBe(0)
    expect(again.stdout).not.toContain('Downloading')
    expect(await Promise.all(kept.map(ticks))).toEqual(before)
    const path = await userPathValue(subkey)
    expect(path.split(';').filter((entry) => entry === join(home, '.harness', 'bin'))).toHaveLength(1)
  })

  it('replaces a harness.exe that is running, and removes the old one once it has exited', async () => {
    const home = profile()
    const subkey = freshKey()
    const platformKey = await platform()
    expect(install(home, build(platformKey), subkey).status).toBe(0)
    const bin = join(home, '.harness', 'bin')
    const release = join(home, 'release')
    const running = spawn(join(bin, 'harness.exe'), ['wait', release], { stdio: 'ignore' })
    const exited = new Promise((resolve) => running.on('exit', resolve))
    // What Copy-HarnessFile leaves of a program that was running: Replace's own name for it, or its fallback's.
    const aside = (name: string) => /~RF.*\.TMP$/i.test(name) || name.includes('.old-')
    // A newer terminal host, whose harness.exe has other bytes. The same version would keep its complete folder.
    const newer = build(platformKey, { exeSuffix: 'newer', ptyVersion: '9.8.8' })
    try {
      const run = install(home, newer, subkey)
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
      expect(readFileSync(join(bin, 'harness.exe')).subarray(-'newer'.length).toString()).toBe('newer')
      expect(spawnSync(join(bin, 'harness.exe'), ['version'], { encoding: 'utf8' }).stdout.trim()).toBe('9.8.7')
      // The running one was renamed, as a running program can be; it cannot be deleted yet.
      expect(readdirSync(bin).filter(aside)).toHaveLength(1)
    } finally {
      writeFileSync(release, '')
      await exited
    }
    expect(install(home, newer, subkey).status).toBe(0)
    expect(readdirSync(bin).filter(aside)).toEqual([])
  })

  it('installs when PowerShell 7\'s modules come first on PSModulePath, as a PowerShell 7 window hands it on', async () => {
    const home = profile()
    const subkey = freshKey()
    const run = install(home, build(await platform()), subkey, ['-NoService'], 'powershell7')
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
    expect(spawnSync(join(home, '.harness', 'bin', 'harness.exe'), ['version'], { encoding: 'utf8' }).stdout.trim()).toBe('9.8.7')
  })

  it('says, in a sentence, which step failed, and points nothing at a CLI it did not verify', async () => {
    const home = profile()
    const subkey = freshKey()
    const run = install(home, build(await platform(), { cliSha: '0'.repeat(64) }), subkey)
    expect(run.status).toBe(1)
    expect(run.stdout).toContain('Harness could not be installed. The step that failed: Installing the Harness CLI.')
    expect(run.stdout).toContain('failed its checksum')
    expect(() => readFileSync(join(home, '.harness', 'cli', 'current'))).toThrow()
  })

  // The updater's rule (lib/windows/ptyPayload.ts PTY_PAYLOAD_FILES): exactly the payload's files, each a plain file,
  // and an earlier release's harness-tui.exe only as a plain file, which goes before the folder moves into place.
  it.each([
    ['a file', { 'version.dll': 'file' }],
    ['a folder', { 'more': 'folder' }],
    ['a folder by the retired name', { 'harness-tui.exe': 'folder' }],
  ] as const)('refuses a terminal host archive that holds %s more, and moves nothing into place', async (_kind, ptyExtra) => {
    const home = profile()
    const run = install(home, build(await platform(), { ptyExtra }), freshKey())
    expect(run.status).toBe(1)
    expect(run.stdout).toContain('The terminal host archive does not hold exactly harness-pty.exe, harness-launch.exe, harness.exe, conpty.dll, OpenConsole.exe, harness-serial.exe.')
    expect(existsSync(join(home, '.harness', 'runtime', 'pty', '9.8.7'))).toBe(false)
  })

  it('takes an earlier archive that still holds harness-tui.exe, without it', async () => {
    const home = profile()
    const run = install(home, build(await platform(), { ptyExtra: { 'harness-tui.exe': 'file' } }), freshKey())
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
    expect(readdirSync(join(home, '.harness', 'runtime', 'pty', '9.8.7')).sort()).toEqual(
      ['OpenConsole.exe', 'conpty.dll', 'harness-launch.exe', 'harness-pty.exe', 'harness-serial.exe', 'harness.exe'])
  })

  it('downloads a version folder again that holds anything more, and keeps one that holds only the retired file', async () => {
    const key = await platform()
    const home = profile()
    const manifest = build(key)
    expect(install(home, manifest, freshKey()).status).toBe(0)
    const folder = join(home, '.harness', 'runtime', 'pty', '9.8.7')
    writeFileSync(join(folder, 'version.dll'), 'more')
    let run = install(home, manifest, freshKey())
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
    expect(run.stdout).toContain('Downloading the terminal host 9.8.7')
    expect(existsSync(join(folder, 'version.dll'))).toBe(false)
    // A folder an install before #5058 laid holds harness-tui.exe: complete, and not downloaded again.
    writeFileSync(join(folder, 'harness-tui.exe'), 'hn')
    run = install(home, manifest, freshKey())
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
    expect(run.stdout).not.toContain('Downloading the terminal host')
  })

  it.each(['-NoService', '-Desktop'])('refuses with %s, before it downloads anything, when computer-id cannot be opened', async (mode) => {
    const home = profile()
    mkdirSync(join(home, '.harness'))
    const file = join(home, '.harness', 'computer-id')
    writeFileSync(file, 'x')
    const manifest = build(await platform())
    // The session holds the file while a powershell.exe of its own runs the installer.
    const run = await session.run(`$h = [IO.File]::Open('${file}', 'Open', 'Read', 'None'); try { & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '${installer}' -Manifest '${manifest}' ${mode}; "code $LASTEXITCODE" } finally { $h.Dispose() }`, { env: installEnv(home, freshKey()) })
    const said = `${run.stdout}\n${run.stderr}`
    const at = (text: string) => { expect(run.stdout, said).toContain(text); return run.stdout.indexOf(text) }
    // Not the whole path: the profile's letters do not survive a pipe's code page.
    const failed = at('Harness could not be installed. The step that failed: Reading Harness files.')
    const named = at('\\.harness\\computer-id cannot be opened (')
    expect(named).toBeGreaterThan(failed)
    expect(at('Restart this computer, then run the installer again.')).toBeGreaterThan(named)
    expect(run.stdout.split(/\r?\n/).at(-1), said).toBe('code 1')
    expect(existsSync(join(home, '.harness', 'runtime'))).toBe(false)
  })

  it('reports the failure and leaves the PowerShell it was iex-ed into running', () => {
    const missing = join(tmpdir(), `harness-missing-${randomUUID()}.json`)
    // The throwaway PATH key as well: the install must fail before PATH, but if it ever did not, it lands there.
    const subkey = freshKey()
    const text = `$env:HARNESS_INSTALL_MANIFEST = '${missing}'; Get-Content -Raw -LiteralPath '${installer}' | Invoke-Expression; Write-Output "after $LASTEXITCODE"`
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(text, 'utf16le').toString('base64')], { encoding: 'utf8', env: installEnv(profile(), subkey), timeout: 120_000 })
    expect(run.stdout).toContain('The step that failed: Reading the release manifests.')
    expect(run.stdout.trim().endsWith('after 1')).toBe(true)
  })

  it('passes arguments to the CLI exactly as cmd and Windows PowerShell 5.1 users quote them, and runs nothing else', async () => {
    const home = profile()
    const subkey = freshKey()
    expect(install(home, build(await platform()), subkey).status).toBe(0)
    const env = withBin(join(home, '.harness', 'bin'))
    const work = mkdtempSync(join(tmpdir(), 'harness-ps1-args-'))
    scratch.push(work)

    // cmd: `harness <what a cmd user types>`. Quotes or `^` keep cmd's own `&`, `|`, `<`, `>` and `^` away; inside
    // quotes `""` is a quote; `%^OS%` keeps cmd from expanding a variable. What arrives is what was meant.
    const typed: Array<[string, string[]]> = [
      ['"a b"', ['a b']],
      ['"a&b"', ['a&b']],
      ['a^&b', ['a&b']],
      ['50%', ['50%']],
      ['"x^y"', ['x^y']],
      ['x^^y', ['x^y']],
      ['wow!', ['wow!']],
      ['%^OS%', ['%OS%']],
      ['"say ""hi"" & echo pwned > x"', ['say "hi" & echo pwned > x']],
      ['send agent-1 "a & b | c > d"', ['send', 'agent-1', 'a & b | c > d']],
    ]
    for (const [line, expected] of typed) {
      const run = spawnSync('cmd.exe', ['/d', '/s', '/c', `"harness ${line}"`], { encoding: 'utf8', windowsVerbatimArguments: true, env, cwd: work })
      expect(run.status, `${line}: ${run.stderr}`).toBe(0)
      expect(JSON.parse(run.stdout.trim()), line).toEqual(expected)
    }

    // Windows PowerShell 5.1: `harness '<text>'`. No cmd is involved at all.
    const said: Array<[string, string[]]> = [
      ["& harness 'a&b'", ['a&b']],
      ["harness 'a & b | c > d' '%OS%' '50%' 'x^y' 'wow!'", ['a & b | c > d', '%OS%', '50%', 'x^y', 'wow!']],
      // 5.1 passes an inner `"` to a program unescaped, so the program reads it as quoting: the quotes are lost,
      // and nothing else happens. `\"` is how 5.1 users write a quote for a program; PowerShell 7.3+ needs neither.
      ["harness 'say \"hi\" & echo pwned > x'", ['say hi & echo pwned > x']],
      ["harness 'say \\\"hi\\\" & echo pwned > x'", ['say "hi" & echo pwned > x']],
    ]
    for (const [line, expected] of said) {
      const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`${line}; exit $LASTEXITCODE`, 'utf16le').toString('base64')], { encoding: 'utf8', env, cwd: work })
      expect(run.status, `${line}: ${run.stderr}`).toBe(0)
      expect(JSON.parse(run.stdout.trim()), line).toEqual(expected)
    }
    // Nothing ran but the CLI: no `> x` or `> d` made a file.
    expect(readdirSync(work)).toEqual([])
  })

  it('installs by irm | iex under the Restricted execution policy, and harness then runs from a Restricted PowerShell', async () => {
    const home = profile()
    const subkey = freshKey()
    const manifest = build(await platform())
    const text = `Get-Content -Raw -LiteralPath '${installer}' | Invoke-Expression; Write-Output "after $LASTEXITCODE"`
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Restricted', '-EncodedCommand', Buffer.from(text, 'utf16le').toString('base64')], {
      encoding: 'utf8', env: installEnv(home, subkey, { HARNESS_INSTALL_MANIFEST: manifest }), timeout: 300_000,
    })
    expect(run.stdout.trim().endsWith('after 0'), `${run.stdout}\n${run.stderr}`).toBe(true)
    // The command is a program, never a .ps1, so a Restricted PowerShell runs it.
    const command = join(home, '.harness', 'bin', 'harness.exe')
    const version = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Restricted', '-Command', `& '${command}' version; exit $LASTEXITCODE`], { encoding: 'utf8' })
    expect(version.status, version.stderr).toBe(0)
    expect(version.stdout.trim()).toBe('9.8.7')
  })

  it('installs by irm | iex with its error stream redirected, when the CLI it runs writes to stderr', async () => {
    const home = profile()
    const manifest = build(await platform(), { warns: true })
    const text = `Get-Content -Raw -LiteralPath '${installer}' | Invoke-Expression 2>&1; Write-Output "after $LASTEXITCODE"`
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(text, 'utf16le').toString('base64')], {
      encoding: 'utf8', env: installEnv(home, freshKey(), { HARNESS_INSTALL_MANIFEST: manifest }), timeout: 300_000,
    })
    expect(run.stdout.trim().endsWith('after 0'), `${run.stdout}\n${run.stderr}`).toBe(true)
    expect(run.stdout).toContain('a line on stderr')
    expect(run.stdout).not.toContain('NativeCommandError')
  })

  // Both runs in one powershell.exe: another pays module autoload's first command again (windowsPowerShell.ts).
  it('says why Harness did not start (exit 6) by irm | iex, plain and with its error stream redirected', async () => {
    const reason = 'Harness started, but it cannot work: the token file cannot be read.'
    const iex = `Get-Content -Raw -LiteralPath '${installer}' | Invoke-Expression`
    const text = `${iex}; Write-Output "after $LASTEXITCODE"; ${iex} 2>&1; Write-Output "after $LASTEXITCODE"`
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(text, 'utf16le').toString('base64')], {
      encoding: 'utf8', env: installEnv(profile(), freshKey(), { HARNESS_INSTALL_MANIFEST: build(await platform(), { reason }) }), timeout: 300_000,
    })
    const lines = run.stdout.split(/\r?\n/).filter((line) => line === reason || line.startsWith('after ') || line.endsWith('but it did not start.'))
    const each = [reason, 'Harness 9.8.7 is installed, but it did not start.', 'after 1']
    expect(lines, `${run.stdout}\n${run.stderr}`).toEqual([...each, ...each])
  })

  // The dial's inbox follower runs on the version folder's own inbox.mjs (spec 2026-11-27-windows-follower-ram, section 4).
  const sessionId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
  const follower = ['device', 'claude', 'inbox', sessionId]
  /** What the installed harness.exe prints for [args]. */
  const says = (home: string, args: string[]) => spawnSync(join(home, '.harness', 'bin', 'harness.exe'), args, { encoding: 'utf8' }).stdout.trim()

  /**
   * install.ps1's CLI step alone, as its install runs it, into [root]: the step that holds the inbox rule, in this
   * file's one PowerShell. A whole install is a powershell.exe of its own, which pays module autoload's first command
   * again (22 to 29 s on windows-11-arm, whose job has 60 minutes), so only the cases that run harness.exe make one.
   */
  async function installCli(root: string, manifest: string) {
    return ps(`$s = Get-HarnessManifests -Manifest '${manifest}' -Platform '${await platform()}'; Install-HarnessCli -Root '${root}' -Entry $s.cli.entry -Source $s.cli.source`)
  }
  const scratchRoot = () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-ps1-inbox-'))
    scratch.push(root)
    return root
  }

  it('installs the follower\'s inbox.mjs, and harness runs it for the follower and cli.js for the rest', async () => {
    const home = profile()
    const run = install(home, build(await platform(), { inbox: inboxMjs }), freshKey())
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
    expect(readFileSync(join(home, '.harness', 'cli', '9.8.7', 'inbox.mjs'), 'utf8')).toBe(inboxMjs)
    // No stable copy, unlike notify.mjs: harness.exe runs it from the version folder.
    expect(existsSync(join(home, '.harness', 'cli', 'inbox.mjs'))).toBe(false)
    expect(says(home, follower)).toBe(`inbox.mjs ${JSON.stringify(follower)}`)
    expect(says(home, ['echo', 'x'])).toBe('["echo","x"]')
  })

  it('installs no inbox.mjs from a manifest without one, and the follower runs on cli.js', async () => {
    const home = profile()
    const run = install(home, build(await platform()), freshKey())
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
    expect(existsSync(join(home, '.harness', 'cli', '9.8.7', 'inbox.mjs'))).toBe(false)
    expect(says(home, follower)).toBe(JSON.stringify(follower))
  })

  it('refuses an inbox.mjs that is not the manifest\'s, and points nothing at that version', async () => {
    const home = profile()
    const run = install(home, build(await platform(), { inbox: inboxMjs, inboxSha: '0'.repeat(64) }), freshKey())
    expect(run.status).toBe(1)
    expect(run.stdout).toContain('The step that failed: Installing the Harness CLI.')
    expect(run.stdout).toContain('failed its checksum')
    expect(existsSync(join(home, '.harness', 'cli', '9.8.7'))).toBe(false)
  })

  it('fills in a version folder that lacks inbox.mjs, or holds another', async () => {
    const root = scratchRoot()
    const key = await platform()
    const file = join(root, 'cli', '9.8.7', 'inbox.mjs')
    const without = await installCli(root, build(key))
    expect(without.status, without.stderr).toBe(0)
    expect(existsSync(file)).toBe(false)
    const filled = await installCli(root, build(key, { inbox: inboxMjs }))
    expect(filled.status, filled.stderr).toBe(0)
    expect(filled.stdout).toContain('Downloading Harness 9.8.7')
    expect(readFileSync(file, 'utf8')).toBe(inboxMjs)
    const another = `${inboxMjs}// another build\n`
    const replaced = await installCli(root, build(key, { inbox: another }))
    expect(replaced.status, replaced.stderr).toBe(0)
    expect(replaced.stdout).toContain('Downloading Harness 9.8.7')
    expect(readFileSync(file, 'utf8')).toBe(another)
  })

  it('keeps a version folder whole when a file in it is held, and installs over it once it is not', async () => {
    const root = scratchRoot()
    const key = await platform()
    const folder = join(root, 'cli', '9.8.7')
    expect((await installCli(root, build(key))).status).toBe(0)
    const before = readdirSync(folder).sort()
    const cli = readFileSync(join(folder, 'cli.js'))
    const manifest = build(key, { inbox: inboxMjs })
    // A file opened with no sharing, as an antivirus scan holds one: it cannot be removed, nor its folder renamed.
    const held = await ps(`$s = Get-HarnessManifests -Manifest '${manifest}' -Platform '${key}'; $h = [IO.File]::Open('${join(folder, 'package.json')}', 'Open', 'Read', 'None'); try { Install-HarnessCli -Root '${root}' -Entry $s.cli.entry -Source $s.cli.source | Out-Null; 'installed' } catch { 'refused' } finally { $h.Dispose() }`)
    // Install-HarnessCli writes its progress to the host, which `| Out-Null` does not take: the answer is the last line.
    expect(held.stdout.split(/\r?\n/).at(-1), `${held.stdout}\n${held.stderr}`).toBe('refused')
    expect(readdirSync(folder).sort()).toEqual(before)
    expect(readFileSync(join(folder, 'cli.js')).equals(cli)).toBe(true)
    expect(readdirSync(join(root, 'cli')).filter((name) => name.startsWith('.'))).toEqual([])
    const again = await installCli(root, manifest)
    expect(again.status, again.stderr).toBe(0)
    expect(readFileSync(join(folder, 'inbox.mjs'), 'utf8')).toBe(inboxMjs)
    expect(readdirSync(join(root, 'cli')).filter((name) => name.startsWith('.'))).toEqual([])
  })

  it('downloads nothing again over an install that holds the same inbox.mjs', async () => {
    const root = scratchRoot()
    const manifest = build(await platform(), { inbox: inboxMjs })
    expect((await installCli(root, manifest)).status).toBe(0)
    const again = await installCli(root, manifest)
    expect(again.status, again.stderr).toBe(0)
    expect(again.stdout).not.toContain('Downloading')
    expect(readFileSync(join(root, 'cli', '9.8.7', 'inbox.mjs'), 'utf8')).toBe(inboxMjs)
  })

  // The updaters' rule (PM, 2026-11-27): only a string url and a string sha256 make an inbox; any other shape is none.
  const inboxSha = createHash('sha256').update(inboxMjs).digest('hex')
  it.each<[string, unknown]>([
    ['a string', 'inbox.mjs'],
    ['null', null],
    ['an array', []],
    ['a url that is a number', { url: 1, sha256: inboxSha }],
    ['no sha256', { url: 'inbox.mjs' }],
    ['no url', { sha256: inboxSha }],
  ])('installs as if absent an inbox of the wrong shape (%s), and does not fail the install', async (_, rawInbox) => {
    const root = scratchRoot()
    const run = await installCli(root, build(await platform(), { rawInbox }))
    expect(run.status, run.stderr).toBe(0)
    expect(readdirSync(join(root, 'cli', '9.8.7')).sort()).toEqual(['cli.js', 'notify.mjs', 'package.json'])
  })
})

describe.runIf(windows)('install.ps1, run again over a live install', { timeout: 120_000 }, () => {
  /** A `harness` that logs each call, one per line, reports the daemon as [state] to `status`, then runs [lines]. */
  function fakeHarness(state: string, lines: string[] = []): { command: string; calls: () => string[] } {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ps1-restart-'))
    scratch.push(dir)
    const log = join(dir, 'calls.log')
    const command = join(dir, 'harness.cmd')
    writeFileSync(command, ['@echo off', `echo %*>>"${log}"`, `if "%1"=="status" echo    status     ${state}`, ...lines, 'exit /b 0', ''].join('\r\n'))
    return { command, calls: () => { try { return readFileSync(log, 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean) } catch { return [] } } }
  }
  const last = (text: string) => text.split(/\r?\n/).at(-1)
  /**
   * Around one call: Start-Process hands back the process it starts, and the call is timed (#5527, #5559). START_LINE,
   * in the call's finally, then says how `start` ended and whether the call threw: the call sets $returned as its last
   * statement. (Each call has a runspace of its own, so the stand-in goes with it.)
   */
  const STARTS = `function Start-Process { $p = Microsoft.PowerShell.Management\\Start-Process @args; $global:HarnessStart = $p; $p }
      $clock = [Diagnostics.Stopwatch]::StartNew(); $returned = $false`
  const START_LINE = `"start: exit $(if ($global:HarnessStart) { $global:HarnessStart.ExitCode } else { 'none' }); the restart took $($clock.ElapsedMilliseconds) ms$(if (-not $returned) { '; it threw' })"`
  /**
   * Why a restart over [harness] answered as it did, for a failure's message to name: the fake never ran `start` (no
   * such line in its log), no start line (the host ended before its finally), `start` ran but not through the stand-in,
   * `start` exited N and the call then threw, `start` exited non-zero (its own code), or `start` exited 0 and the status
   * after it said safe mode.
   */
  function named(harness: { calls: () => string[] }, stdout: string, stderr: string) {
    const calls = harness.calls()
    const start = stdout.split(/\r?\n/).find((line) => line.startsWith('start: '))
    const code = start && /exit (\S+);/.exec(start)?.[1]
    const why = !calls.includes('start') ? 'the fake never ran start'
      : !code ? 'no start line'
        : code === 'none' ? 'start ran, but not through the stand-in for Start-Process'
          : start.endsWith('; it threw') ? `start exited ${code}, then the call threw`
            : code !== '0' ? `start exited ${code}` : 'start exited 0, then safe mode'
    return { why, message: `${why}${start ? `; ${start}` : ''}; calls ${calls.join(' ')}; stdout ${stdout}; stderr ${stderr}` }
  }
  /** Restart-HarnessDaemon over [harness] with [args]: its answer, and why it answered so. */
  async function restart(harness: { command: string; calls: () => string[] }, args = `-Before '1.0.0' -After '1.0.1'`) {
    const run = await ps(`${STARTS}
      try { $answer = Restart-HarnessDaemon -Command '${harness.command}' ${args}; $returned = $true } finally { ${START_LINE} }
      $answer`)
    return { run, answer: last(run.stdout), ...named(harness, run.stdout, run.stderr) }
  }
  /** Register-HarnessService over [command]: what it printed, then how many answers it gave, and which. */
  const registers = (command: string) => ps(`$answers = @(Register-HarnessService -Command '${command}'); "answers: $($answers.Count) ($answers)"`)

  it('restarts a running daemon once when the version changed: stop, then start', async () => {
    const harness = fakeHarness('running - backend connected')
    const { run, answer, message } = await restart(harness)
    expect(answer, message).toBe('True')
    expect(run.stdout).toContain('Moving the running Harness from 1.0.0 to 1.0.1')
    expect(harness.calls()).toEqual(['status', 'stop', 'start', 'status'])
  })

  it('reads the exit code of a `harness start` that ended before the installer looked at it (#5754)', async () => {
    // Windows PowerShell 5.1's Start-Process hands back a process it found again by its id, having closed the handle it
    // started it with: once the process has ended, nothing holds what it exited with. On a loaded runner the fake's
    // `start` ended that soon (run 50499106490), and a start that worked read as one that did not. This stand-in returns
    // only after the process has gone, which a slow return can always do.
    const harness = fakeHarness('running - backend connected')
    const late = `function Start-Process {
        $p = Microsoft.PowerShell.Management\\Start-Process @args
        while (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 20 }
        $p }`
    const run = await ps(`${late}; Restart-HarnessDaemon -Command '${harness.command}' -Before '1.0.0' -After '1.0.1'`)
    expect(last(run.stdout), `calls ${harness.calls().join(' ')}; stdout ${run.stdout}; stderr ${run.stderr}`).toBe('True')
    expect(harness.calls()).toEqual(['status', 'stop', 'start', 'status'])
  })

  it('goes on once `harness start` has started the daemon, which holds the handles it was given for as long as it runs', async () => {
    // The daemon `harness start` leaves running inherits that command's output handles (seen on the VM: the installer
    // waited on `harness start | ForEach-Object` for as long as the new daemon ran). Here a process left behind holds
    // them for 120 seconds, and the restart must take under 60. The margins are wide on purpose: a slow runner (the
    // arm64 one took 22 s for a restart that waits on nothing) can blur a gap of a few seconds, but it cannot make
    // a restart that does not wait take longer than a holder that would be waited on for two minutes.
    const harness = fakeHarness('running - backend connected', ['if "%1"=="start" start "" /b cmd /c "ping -n 121 127.0.0.1 >nul & rem holder-of-handles"'])
    try {
      // The holder keeps whatever handles it was given, so these go to files: a pipe would not reach end of file
      // until the holder ended, and this test would wait on it as well.
      const text = `$ErrorActionPreference = 'Stop'; . '${installer}'; ${STARTS}
      try { $moved = Restart-HarnessDaemon -Command '${harness.command}' -Before '1.0.0' -After '1.0.1'; $returned = $true } finally { ${START_LINE} }
      $moved`
      const outPath = join(dirname(harness.command), 'out.txt')
      const errPath = join(dirname(harness.command), 'err.txt')
      const out = openSync(outPath, 'w')
      const err = openSync(errPath, 'w')
      try {
        spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(text, 'utf16le').toString('base64')], {
          env: powershellEnv('default', { HARNESS_INSTALL_LIBRARY: '1' }), timeout: 110_000, stdio: ['ignore', out, err],
        })
      } finally { closeSync(out); closeSync(err) }
      const run = { stdout: readFileSync(outPath, 'utf8').trim(), stderr: readFileSync(errPath, 'utf8') }
      expect(last(run.stdout), named(harness, run.stdout, run.stderr).message).toBe('True')
      expect(Number(/the restart took (\d+) ms/.exec(run.stdout)?.[1])).toBeLessThan(60_000)
      expect(harness.calls()).toEqual(['status', 'stop', 'start', 'status'])
    } finally {
      // End the holder (the cmd that started the ping, and the ping under it), so nothing outlives the test.
      const kill = "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*holder-of-handles*' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId | Out-Null }"
      await session.run(kill)
    }
  })

  it('starts nothing, and says the daemon stays on the old build, when it does not stop', async () => {
    const harness = fakeHarness('running - backend connected', ['if "%1"=="stop" exit /b 1'])
    const run = await ps(`Restart-HarnessDaemon -Command '${harness.command}' -Before '1.0.0' -After '1.0.1'`)
    expect(last(run.stdout), run.stderr).toBe('False')
    expect(run.stdout).toContain('Harness is still running version 1.0.0; it moves to 1.0.1 when it next restarts (harness stop, then harness start).')
    expect(harness.calls()).toEqual(['status', 'stop'])
  })

  it('says so when Harness does not start again on the new build', async () => {
    const harness = fakeHarness('running - backend connected', ['if "%1"=="start" exit /b 3'])
    const { run, answer, why, message } = await restart(harness)
    expect(answer, message).toBe('did-not-start')
    expect(why).toBe('start exited 3')
    expect(run.stdout).toContain("Harness did not start again on version 1.0.1. Run 'harness start --restart'.")
  })

  // The row's glyph reads as other characters in the console's code page.
  it.each(['safe mode - the core kept crashing', '\u25cd safe mode \u00b7 the core could not start (EPERM)'])('says so when Harness starts again and cannot work, whatever `harness start` answers: %s', async (state) => {
    const harness = fakeHarness(state)
    const { run, answer, why, message } = await restart(harness)
    expect(answer, message).toBe('did-not-start')
    expect(why).toBe('start exited 0, then safe mode')
    expect(run.stdout).toContain("Harness did not start again on version 1.0.1. Run 'harness start --restart'.")
    expect(harness.calls()).toEqual(['status', 'stop', 'start', 'status'])
  })

  it('leaves the daemon alone on the same version, on a first install, and when no daemon runs', async () => {
    const same = fakeHarness('running - backend connected')
    expect((await ps(`Restart-HarnessDaemon -Command '${same.command}' -Before '1.0.1' -After '1.0.1'`)).stdout).toBe('False')
    expect((await ps(`Restart-HarnessDaemon -Command '${same.command}' -Before '' -After '1.0.1'`)).stdout).toBe('False')
    expect(same.calls()).toEqual([])
    const stopped = fakeHarness('stopped')
    expect((await ps(`Restart-HarnessDaemon -Command '${stopped.command}' -Before '1.0.0' -After '1.0.1'`)).stdout).toBe('False')
    expect(stopped.calls()).toEqual(['status'])
  })

  it('names the terminal host when Harness does not start again after a host-only move', async () => {
    const harness = fakeHarness('running - backend connected', ['if "%1"=="start" exit /b 3'])
    const { run, answer, why, message } = await restart(harness, `-Before '1.0.1' -After '1.0.1' -PtyBefore '2.0.0' -PtyAfter '2.0.1'`)
    expect(answer, message).toBe('did-not-start')
    expect(why).toBe('start exited 3')
    expect(run.stdout).toContain("Harness did not start again on terminal host 2.0.1. Run 'harness start --restart'.")
  })

  it('removes a terminal host probation marker when it moves current-pty, and keeps it when the pointer stays', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-ps1-pending-'))
    scratch.push(root)
    const ptyRoot = join(root, 'runtime', 'pty')
    for (const version of ['1.0.0', '2.0.0']) {
      mkdirSync(join(ptyRoot, version), { recursive: true })
      for (const name of ['harness-pty.exe', 'harness-launch.exe', 'harness.exe', 'conpty.dll', 'OpenConsole.exe', 'harness-serial.exe']) writeFileSync(join(ptyRoot, version, name), name)
    }
    const marker = join(ptyRoot, 'pty-pending.json')
    writeFileSync(join(ptyRoot, 'current-pty'), '1.0.0\r\n')
    writeFileSync(marker, JSON.stringify({ version: '1.0.0', previous: '0.9.0' }))
    // The version folders hold placeholder text, not signed programs: allowed as a developer's build is, the door the
    // signature case uses. Without it Install-HarnessPty refuses a version folder already there (#4018).
    const moved = await ps(`$null = Install-HarnessPty -Root '${root}' -Entry @{ version = '2.0.0' } -Source '' -Tar ''`, { HARNESS_ALLOW_UNSIGNED: '1' })
    expect(moved.status, moved.stderr).toBe(0)
    expect(readFileSync(join(ptyRoot, 'current-pty'), 'utf8')).toBe('2.0.0\r\n')
    expect(existsSync(marker)).toBe(false)
    writeFileSync(marker, JSON.stringify({ version: '2.0.0', previous: '1.0.0' }))
    const same = await ps(`$null = Install-HarnessPty -Root '${root}' -Entry @{ version = '2.0.0' } -Source '' -Tar ''`, { HARNESS_ALLOW_UNSIGNED: '1' })
    expect(same.status, same.stderr).toBe(0)
    expect(existsSync(marker)).toBe(true)
  })

  it('restarts the daemon when only the terminal host moved', async () => {
    const harness = fakeHarness('running - backend connected')
    const { run, answer, message } = await restart(harness, `-Before '1.0.1' -After '1.0.1' -PtyBefore '2.0.0' -PtyAfter '2.0.1'`)
    expect(answer, message).toBe('True')
    expect(run.stdout).toContain('Moving the running Harness to terminal host 2.0.1 (your agents keep running)...')
    expect(harness.calls()).toEqual(['status', 'stop', 'start', 'status'])
  })

  it('does not restart the daemon when neither the CLI nor the terminal host changed', async () => {
    const harness = fakeHarness('running - backend connected')
    expect((await ps(`Restart-HarnessDaemon -Command '${harness.command}' -Before '1.0.1' -After '1.0.1' -PtyBefore '2.0.1' -PtyAfter '2.0.1'`)).stdout).toBe('False')
    // A first terminal host install has nothing running to move.
    expect((await ps(`Restart-HarnessDaemon -Command '${harness.command}' -Before '1.0.1' -After '1.0.1' -PtyBefore '' -PtyAfter '2.0.1'`)).stdout).toBe('False')
    expect(harness.calls()).toEqual([])
  })

  it('closes without the setup steps when this computer is signed in and Harness runs', async () => {
    // With a line on stderr, as a sign-in refresh warning would be: it must not reach the closing text.
    const ready = fakeHarness('running - backend connected', ['if "%1"=="auth" echo refreshing the sign-in 1>&2', 'if "%1"=="auth" echo {"loggedIn":true}'])
    const done = await ps(`Write-HarnessDone -Version '1.0.1' -Command '${ready.command}'`)
    expect(done.stdout, done.stderr).toContain('This computer is signed in and Harness is running: nothing more to set up.')
    expect(done.stdout).not.toContain('harness login')
    expect(done.stdout).not.toContain('refreshing the sign-in')
    const glyph = fakeHarness('\u25cf started \u00b7 backend connected', ['if "%1"=="auth" echo {"loggedIn":true}'])
    expect((await ps(`Write-HarnessDone -Version '1.0.1' -Command '${glyph.command}'`)).stdout).toContain('nothing more to set up')
  })

  // Apart from the case above, with room: when each call started a PowerShell, each took about 20 s on the Arm runner
  // and seven ran past 120 s. Its calls now share the session, whose first call in a file can still take that long.
  it('closes with the setup steps when this computer is not signed in, or Harness does not run', async () => {
    for (const [state, auth] of [['stopped', '{"loggedIn":true}'], ['running - backend connected', '{"loggedIn":false}'], ['running - backend connected', 'not json']]) {
      const other = fakeHarness(state, [`if "%1"=="auth" echo ${auth}`])
      expect((await ps(`Write-HarnessDone -Version '1.0.1' -Command '${other.command}'`)).stdout, `${state} ${auth}`).toContain('harness login')
    }
    expect((await ps(`Write-HarnessDone -Version '1.0.1'`)).stdout).toContain('harness login')
  }, 240_000)

  // Re-review N1: harness service install says it itself (serviceCommand.ts); the installer passes its lines on and adds none.
  it('passes on what `harness service install` said when it registered the task but did not start it now (exit 5), and adds nothing', async () => {
    const registered = fakeHarness('stopped', ['if "%1"=="service" echo Task Scheduler will start the Harness daemon when you sign in to Windows.', 'if "%1"=="service" exit /b 5'])
    const run = await registers(registered.command)
    expect(run.stdout.split(/\r?\n/), run.stderr).toEqual(['Task Scheduler will start the Harness daemon when you sign in to Windows.', 'answers: 0 ()'])
    expect(registered.calls()).toEqual(['service install'])
  })

  it('answers that the daemon is up after exit 0, and nothing for a task Windows refused (exit 1)', async () => {
    const up = fakeHarness('running', ['if "%1"=="service" echo Registered.'])
    const run = await registers(up.command)
    expect(run.stdout.split(/\r?\n/).map((line) => line.trim()), run.stderr).toEqual(['Registered.', 'status     running', 'answers: 1 (up)'])
    expect(up.calls()).toEqual(['service install', 'status'])
    const refused = fakeHarness('stopped', ['if "%1"=="service" exit /b 1'])
    const said = (await registers(refused.command)).stdout
    expect(said).toContain('Harness could not set itself to start when you sign in (harness service install exited 1).')
    expect(last(said)).toBe('answers: 0 ()')
  })

  it('answers that the daemon did not start, and adds nothing to what `harness service install` said of it (exit 6)', async () => {
    const failed = fakeHarness('stopped', ['if "%1"=="service" echo Harness is in safe mode.', 'if "%1"=="service" exit /b 6'])
    const run = await registers(failed.command)
    expect(run.stdout.split(/\r?\n/), run.stderr).toEqual(['Harness is in safe mode.', 'answers: 1 (did-not-start)'])
    expect(failed.calls()).toEqual(['service install'])
  })

  const WARNS = 'echo a line on stderr 1>&2'
  /**
   * [call] with its error stream redirected: its answers, in <> (an error record as its text), and the lines it printed.
   * [timed]: the restart's [harness], around Start-Process, so a failure names why.
   */
  const redirected = async (call: string, timed?: { calls: () => string[] }) => {
    const run = await ps(timed ? `${STARTS}
      try { @(${call} 2>&1) | ForEach-Object { "<$("$_".Trim())>" }; $returned = $true } finally { ${START_LINE} }`
      : `@(${call} 2>&1) | ForEach-Object { "<$("$_".Trim())>" }`)
    expect(run.status, timed ? named(timed, run.stdout, run.stderr).message : run.stderr).toBe(0)
    const lines = run.stdout.split(/\r?\n/).map((line) => line.trim())
    return { answers: lines.filter((line) => line.startsWith('<')), printed: lines.filter((line) => !line.startsWith('<')) }
  }
  const warnings = (printed: string[]) => printed.filter((line) => line === 'a line on stderr').length

  it('answers that the daemon did not start, its stderr printed, with the error stream redirected (exit 6)', async () => {
    const failed = fakeHarness('stopped', [`if "%1"=="service" ${WARNS}`, 'if "%1"=="service" exit /b 6'])
    expect(await redirected(`Register-HarnessService -Command '${failed.command}'`)).toEqual({ answers: ['<did-not-start>'], printed: ['a line on stderr'] })
  })

  it('answers that the daemon is up when both commands write to stderr, with the error stream redirected', async () => {
    const up = fakeHarness('running - backend connected', [WARNS])
    const { answers, printed } = await redirected(`Register-HarnessService -Command '${up.command}'`)
    expect(answers).toEqual(['<up>'])
    expect(warnings(printed)).toBe(2)
    expect(up.calls()).toEqual(['service install', 'status'])
  })

  it('restarts a running daemon when every command writes to stderr, with the error stream redirected', async () => {
    const harness = fakeHarness('running - backend connected', [WARNS])
    const { answers, printed } = await redirected(`Restart-HarnessDaemon -Command '${harness.command}' -Before '1.0.0' -After '1.0.1'`, harness)
    expect(answers, named(harness, printed.join('\n'), '').message).toEqual(['<True>'])
    // `harness start` writes to this process's own handles; status, stop and status again are printed.
    expect(warnings(printed)).toBe(3)
    expect(harness.calls()).toEqual(['status', 'stop', 'start', 'status'])
  })

  /** A fake on a signed-in computer with a running daemon: the closing text is the short one. */
  const signedIn = (lines: string[] = []) => fakeHarness('running - backend connected', ['if "%1"=="auth" echo {"loggedIn":true}', ...lines])
  // One line, always: whether this computer has git is not what these cases ask.
  const gitNote = "function Write-HarnessGitNote { Write-Host 'the git note' }"
  const completes = (args: string, command: string) => ps(`${gitNote}; Complete-HarnessInstall -Version '1.0.1' -Root 'C:\\h' -Command '${command}' ${args}`)
  const DID_NOT_START = ['Harness 1.0.1 is installed, but it did not start.', '  Its log: C:\\h\\cli\\data\\harness.log']

  it.each([
    ['the restart did not start it, and no service step ran', "-Restart 'did-not-start' -Service ''"],
    ['the restart did not start it, and the service step answered nothing', "-Restart 'did-not-start' -Service $null"],
    ['the restart moved it, and the service did not start it', "-Restart $true -Service 'did-not-start'"],
    ['neither started it', "-Restart 'did-not-start' -Service 'did-not-start'"],
    ['the restart did not start it, with -NoService', "-Restart 'did-not-start' -Service '' -NoService"],
  ])('says the install is there and Harness did not start, and ends with 1: %s', async (_, args) => {
    const harness = signedIn()
    const run = await completes(args, harness.command)
    expect(run.stdout.split(/\r?\n/), run.stderr).toEqual([...DID_NOT_START, "  Fix what it says above, then run 'harness start --restart'.", '1'])
    expect(harness.calls()).toEqual([])
  })

  it('says with -Desktop that Harness did not start, and ends with 0: the app starts it', async () => {
    const run = await completes("-Restart 'did-not-start' -Service '' -Desktop", signedIn().command)
    expect(run.stdout.split(/\r?\n/), run.stderr).toEqual([...DID_NOT_START, '', '  harness 1.0.1 installed.', 'the git note', '0'])
  })

  it.each([
    ['nothing was restarted, and the service is up', "-Restart $false -Service 'up'"],
    ['nothing was restarted, and the service step answered nothing', '-Restart $false -Service $null'],
    ['the restart moved it, and the service is up', "-Restart $true -Service 'up'"],
    ['the restart moved it, and no service step ran', "-Restart $true -Service '' -NoService"],
  ])('closes with today\'s text and the git note, and ends with 0: %s', async (_, args) => {
    const run = await completes(args, signedIn().command)
    const lines = run.stdout.split(/\r?\n/)
    expect(lines[0], run.stderr).toBe('OK harness 1.0.1 installed.')
    expect(lines).toContain('  This computer is signed in and Harness is running: nothing more to set up.')
    expect(lines.slice(-2)).toEqual(['the git note', '0'])
    expect(run.stdout).not.toContain('is running now')
    expect(run.stdout).not.toContain('did not start')
  })

  it('a restart that failed and that service install repaired is exit 0, and says both', async () => {
    const harness = signedIn(['if "%1"=="start" exit /b 1'])
    const run = await ps([
      gitNote,
      `$restart = Restart-HarnessDaemon -Command '${harness.command}' -Before '1.0.0' -After '1.0.1'`,
      `$service = Register-HarnessService -Command '${harness.command}'`,
      `Complete-HarnessInstall -Version '1.0.1' -Root 'C:\\h' -Restart $restart -Service $service -Command '${harness.command}'`,
    ].join('; '))
    const at = (text: string) => { expect(run.stdout, run.stderr).toContain(text); return run.stdout.indexOf(text) }
    const failed = at("Harness did not start again on version 1.0.1. Run 'harness start --restart'.")
    const repaired = at("Harness is running now: 'harness service install' started it.")
    expect(failed).toBeLessThan(repaired)
    expect(repaired).toBeLessThan(at('OK harness 1.0.1 installed.'))
    expect(run.stdout).not.toContain('but it did not start')
    expect(run.stdout.split(/\r?\n/).slice(-2)).toEqual(['the git note', '0'])
  })

  it('reads the version cli\\current names, and none before a first install', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-ps1-current-'))
    scratch.push(root)
    expect((await ps(`Read-HarnessCurrentCli -Root '${root}'`)).stdout).toBe('')
    mkdirSync(join(root, 'cli'))
    writeFileSync(join(root, 'cli', 'current'), '1.0.0\r\n')
    expect((await ps(`Read-HarnessCurrentCli -Root '${root}'`)).stdout).toBe('1.0.0')
  })
})
