/**
 * Runs a script once elevated on Windows, behind User Account Control's own prompt: guest sharing's installer
 * (lib/windows/guestHelperInstallWin.ts) and the Team account's removal (team/remove.ts). The script is staged in a folder
 * only the owner, SYSTEM and Administrators can open, and removed after; what runs elevated is that script as it was
 * prepared, pinned by its SHA-256 on the prompt's own command line (elevatedCommand). Everything that touches the system
 * goes through the runner; the specs never run powershell, icacls or whoami but the Windows ones.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGuestCommand, type GuestRunner } from '../guestRunner.js'
import { modulesByPath, powershellPath, systemProgram } from './powershell.js'
import { ps } from './powershellQuote.js'

export type AdminResult =
  | { ok: true; stdout: string }
  /** [status]: the script's own exit status, when it stopped with one. UNCONFIRMED: Windows kept no exit status of the
   *  script (NOT_CONFIRMED), so the caller checks what the step was to do. */
  | { ok: false; code: 'CANCELLED' | 'FAILED' | 'UNCONFIRMED'; message: string; status?: number }

/** Runs [script] elevated, in a staging folder only [ownerSid] (this process's own account, as `whoami /user` read it:
 *  lib/windows/whoami.ts), SYSTEM and Administrators can open. */
export type RunAdmin = (script: string, ownerSid: string) => Promise<AdminResult>

export interface AdminDeps {
  runner?: GuestRunner
  makeStage?: () => string
  removeStage?: (dir: string) => void
}

/** The script's own reason, its last `harness:` line, or its exit status when it said none. */
function stopped(stderr: string, code: number | null): AdminResult {
  const last = stderr.trim().split(/[\r\n]+/).pop() ?? ''
  return { ok: false, code: 'FAILED', message: last.replace(/^.*harness: /, '') || `The script stopped (exit ${code}).`,
    ...(code !== null ? { status: code } : {}) }
}

/** The prompt's step's exit when Windows kept no exit status of the elevated step. Its own: no Harness script exits
 *  with it, and sysexits' EX_TEMPFAIL, "try again", is what it asks of the caller. */
export const NOT_CONFIRMED = 75

/** Said when what reaches the elevated step is not what was prepared: the next try prepares and pins it again. */
export const CHANGED = 'The administrator step changed after it was prepared, so nothing ran. Try again.'

/** How long the elevated step waits for each pipe: its prompt's step may be gone (the prompt left open past its time). */
const CONNECT_MS = 15_000

const PIPE = /^harness-admin-[0-9a-f]{32}$/
const SHA256 = /^[0-9a-f]{64}$/

/**
 * What runs elevated, as its own -Command: fixed words, the pipes' name and the SHA-256 of the script, so the prompt is
 * asked to run exactly what was prepared, whatever happens to a file meanwhile. It reads the script from the `-in` pipe,
 * runs it only when its hash is the one pinned here, in this process, and points [Console], which the scripts write
 * through, at the `-out` and `-err` pipes. So nothing elevated opens a file of the person's, starts a child, or runs a
 * command a module would have to be found for: it calls .NET alone, until the script imports its own by path. It connects at Identification level: the pipes' owner may tell who it is, never act as it.
 */
export function elevatedCommand(pipe: string, sha256: string): string {
  if (!PIPE.test(pipe) || !SHA256.test(sha256)) throw new Error('not a pipe name and a SHA-256')
  return [
    "$ErrorActionPreference = 'Stop'",
    '$utf8 = [Text.UTF8Encoding]::new($false)',
    `$open = { param($end, $way) $s = [IO.Pipes.NamedPipeClientStream]::new('.', ('${pipe}' + $end), $way, [IO.Pipes.PipeOptions]::None, [Security.Principal.TokenImpersonationLevel]::Identification); $s.Connect(${CONNECT_MS}); $s }`,
    "$in = & $open '-in' ([IO.Pipes.PipeDirection]::In)",
    '$held = [IO.MemoryStream]::new()',
    '$in.CopyTo($held)',
    '$in.Dispose()',
    '$bytes = $held.ToArray()',
    "$out = [IO.StreamWriter]::new((& $open '-out' ([IO.Pipes.PipeDirection]::Out)), $utf8)",
    "$err = [IO.StreamWriter]::new((& $open '-err' ([IO.Pipes.PipeDirection]::Out)), $utf8)",
    '$out.AutoFlush = $true',
    '$err.AutoFlush = $true',
    '[Console]::SetOut($out)',
    '[Console]::SetError($err)',
    "$sha = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()",
    `if ($sha -ne '${sha256}') { $err.Write('harness: ${CHANGED}' + [char]10); exit 1 }`,
    "try { & ([scriptblock]::Create($utf8.GetString($bytes))) } catch { $err.Write('harness: ' + $_.Exception.Message + [char]10); exit 1 }",
    'exit 0',
  ].join('; ')
}

/** Win32's ERROR_CANCELLED: the person chose No in User Account Control's prompt. */
const UAC_CANCELLED = 1223

/**
 * The prompt's step, unelevated: it opens the three pipes to this account, Administrators (whoever answers the prompt)
 * and SYSTEM alone, asks User Account Control to run elevatedCommand, sends [run]'s bytes, and hands what the elevated
 * step said on as its own output, and its status as its own. Each pipe is waited for only while the elevated step runs,
 * and both outputs are read together, so neither side waits on a full pipe.
 */
export function uacPromptScript(run: string, pipe: string, sha256: string, ownerSid: string): string {
  if (!/^S-1-[0-9-]+$/.test(ownerSid)) throw new Error('not a SID')
  const elevated = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "${elevatedCommand(pipe, sha256)}"`
  return [
    modulesByPath('Microsoft.PowerShell.Management'),
    "$ErrorActionPreference = 'Stop'",
    '$utf8 = [Text.UTF8Encoding]::new($false)',
    '[Console]::OutputEncoding = $utf8',
    '$rights = [IO.Pipes.PipeSecurity]::new()',
    `foreach ($sid in ${ps(ownerSid)}, 'S-1-5-32-544', 'S-1-5-18') {`,
    "  $rights.AddAccessRule([IO.Pipes.PipeAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid), 'FullControl', 'Allow'))",
    '}',
    `function Serve([string]$end, $way) { [IO.Pipes.NamedPipeServerStream]::new((${ps(pipe)} + $end), $way, 1, 'Byte', 'Asynchronous', 0, 0, $rights) }`,
    "$in = Serve '-in' 'Out'",
    "$out = Serve '-out' 'In'",
    "$err = Serve '-err' 'In'",
    'try {',
    `  $bytes = [IO.File]::ReadAllBytes(${ps(run)})`,
    `  $p = Start-Process -FilePath ${ps(powershellPath())} -Verb RunAs -PassThru -WindowStyle Hidden -ArgumentList ${ps(elevated)}`,
    '  function Joined($pipe) { $t = $pipe.WaitForConnectionAsync(); while (-not $t.Wait(200)) { if ($p.HasExited) { return $t.Wait(200) } }; $true }',
    '  if (Joined $in) { try { $in.Write($bytes, 0, $bytes.Length); $in.WaitForPipeDrain() } catch { } }',
    '  $in.Dispose()',
    '  $said = @(foreach ($pipe in $out, $err) { if (Joined $pipe) { [IO.StreamReader]::new($pipe, $utf8).ReadToEndAsync() } else { $null } })',
    '  $p.WaitForExit()',
    '  if ($said[0]) { [Console]::Out.Write($said[0].Result) }',
    '  if ($said[1]) { [Console]::Error.Write($said[1].Result) }',
    // A code Windows did not keep is never `exit $null`, which ends with 0 (#5754).
    `  if ($null -eq $p.ExitCode) { exit ${NOT_CONFIRMED} }`,
    '  exit $p.ExitCode',
    '} catch {',
    `  if ($_.Exception.NativeErrorCode -eq ${UAC_CANCELLED} -or $_.Exception.InnerException.NativeErrorCode -eq ${UAC_CANCELLED}) { exit ${UAC_CANCELLED} }`,
    '  [Console]::Error.WriteLine("harness: $($_.Exception.Message)")',
    '  exit 1',
    '} finally { $in.Dispose(); $out.Dispose(); $err.Dispose() }',
  ].join('\n')
}

/**
 * Windows: User Account Control's prompt (Windows PowerShell's own, signed), for `run.ps1` in a staging folder only the
 * owner, SYSTEM and Administrators can open. Inheritance is removed first, before anything is written in it.
 */
async function runElevatedOnWindows(runner: GuestRunner, stageDir: string, script: string, ownerSid: string): Promise<AdminResult> {
  // Every principal by SID. The owner's from this process's own token: a bare name could resolve to a same-named
  // domain or local account. SYSTEM's and Administrators' names change with the language of Windows.
  const acl = await runner(systemProgram('icacls.exe'), [stageDir, '/inheritance:r', '/grant:r', `*${ownerSid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'],
    { timeoutMs: 30_000 })
  if (acl.code !== 0) {
    return { ok: false, code: 'FAILED', message: `Could not make the staging folder private: ${(acl.stderr || acl.stdout).trim() || `icacls exited ${acl.code}`}` }
  }
  // As UTF-8 bytes, which the elevated step hashes and decodes itself.
  const run = join(stageDir, 'run.ps1')
  writeFileSync(run, script)
  const sha256 = createHash('sha256').update(script, 'utf8').digest('hex')
  const pipe = `harness-admin-${randomBytes(16).toString('hex')}`
  // Encoded, so no quoting of the command line between Node and PowerShell can change it.
  const result = await runner(powershellPath(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(uacPromptScript(run, pipe, sha256, ownerSid), 'utf16le').toString('base64')],
    { timeoutMs: 15 * 60_000 })
  if (result.code === UAC_CANCELLED) return { ok: false, code: 'CANCELLED', message: 'The administrator prompt was cancelled.' }
  if (result.code === NOT_CONFIRMED) return { ok: false, code: 'UNCONFIRMED', message: 'Windows did not say how the administrator step ended.' }
  if (result.code === 0) return { ok: true, stdout: result.stdout }
  return stopped(result.stderr, result.code)
}

export function windowsAdminRunner(deps: AdminDeps = {}): RunAdmin {
  const runner = deps.runner ?? runGuestCommand
  const makeStage = deps.makeStage ?? (() => mkdtempSync(join(tmpdir(), 'harness-admin-')))
  const removeStage = deps.removeStage ?? ((dir: string) => rmSync(dir, { recursive: true, force: true }))
  return async (script, ownerSid) => {
    const stageDir = makeStage()
    try { return await runElevatedOnWindows(runner, stageDir, script, ownerSid) } finally { removeStage(stageDir) }
  }
}
