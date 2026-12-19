import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GuestRunner } from '../guestRunner.js'
import { ELEVATED_PS1, NOT_CONFIRMED, windowsAdminRunner } from './elevated.js'

const cleanup: string[] = []
afterEach(() => { for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { vi.stubEnv('SystemRoot', 'C:\\Windows') })
afterEach(() => { vi.unstubAllEnvs() })

/** Windows' own, by their full paths: a bare name is looked for in the folder the command runs in first. */
const ICACLS = 'C:\\Windows\\System32\\icacls.exe'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const isIcacls = (command: string) => /(^|\\)icacls(\.exe)?$/i.test(command)
const isPowershell = (command: string) => /(^|\\)powershell(\.exe)?$/i.test(command)

describe('windowsAdminRunner', () => {
  const OWNER_SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001'
  function windows(answer: { code: number | null; stdout?: string; stderr?: string }, icacls = 0, encoding: BufferEncoding = 'utf8') {
    const parent = mkdtempSync(join(tmpdir(), 'harness-admin-'))
    cleanup.push(parent)
    const stage = join(parent, 'stage')
    const seen: { script?: string; wrapper?: string } = {}
    // Never powershell or icacls: the fake reads what was staged, as the elevated script would, and writes what it said.
    const runner = vi.fn<GuestRunner>(async (command) => {
      if (isIcacls(command)) return { code: icacls, stdout: '', stderr: icacls ? 'Access is denied.' : '' }
      seen.script = readFileSync(join(stage, 'run.ps1'), 'utf8')
      seen.wrapper = readFileSync(join(stage, 'elevated.ps1'), 'utf8')
      if (answer.stdout !== undefined) writeFileSync(join(stage, 'stdout.txt'), answer.stdout)
      if (answer.stderr !== undefined) writeFileSync(join(stage, 'stderr.txt'), answer.stderr, encoding)
      return { code: answer.code, stdout: '', stderr: '' }
    })
    const admin = windowsAdminRunner({ runner, makeStage: () => { mkdirSync(stage); return stage } })
    const run = (script: string) => admin(script, OWNER_SID)
    return { run, runner, stage, seen }
  }
  const decoded = (args: readonly string[]) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1]!, 'base64').toString('utf16le')
  const callOf = (f: { runner: { mock: { calls: Parameters<GuestRunner>[] } } }, is: (command: string) => boolean) => f.runner.mock.calls.find(([command]) => is(command))!

  it('makes the staging folder the owner\'s alone, by SID, before anything is written in it', async () => {
    const f = windows({ code: 0, stdout: '' })
    await f.run('exit 0')
    expect(f.runner.mock.calls.map(([command]) => command)).toEqual([ICACLS, POWERSHELL])
    // The owner, SYSTEM and Administrators, each by SID: a name could resolve to a same-named domain or local account,
    // and SYSTEM's and Administrators' change with the language of Windows. Nothing inherited.
    expect(callOf(f, isIcacls)[1]).toEqual([f.stage, '/inheritance:r', '/grant:r', `*${OWNER_SID}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'])
  })

  it('keeps what the script wrote to its own stdout and stderr: run.ps1 runs as a child whose output goes to the files', async () => {
    const f = windows({ code: 0, stdout: '' })
    await f.run('exit 0')
    // `& run.ps1 1> out 2> err` in the same process keeps PowerShell's streams only, and the scripts write through
    // [Console]: every failure read "The script stopped (exit N)".
    expect(f.seen.wrapper).not.toContain('1> $out')
    expect(f.seen.wrapper).toContain("$ps = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'")
    expect(f.seen.wrapper).toContain("-ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', \"`\"$run`\"\")")
    expect(f.seen.wrapper).toContain('-NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err')
    expect(f.seen.wrapper).toContain('exit $p.ExitCode')
  })

  it('runs run.ps1 elevated through User Account Control, and hands back what it said', async () => {
    const f = windows({ code: 0, stdout: 'harness: team computer abc\r\n' })
    expect(await f.run('Write-Output done'))
      .toEqual({ ok: true, stdout: 'harness: team computer abc\r\n' })
    const [command, args] = callOf(f, isPowershell)
    expect(command).toBe(POWERSHELL)
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    const outer = decoded(args)
    expect(outer).toContain(`Start-Process -FilePath '${POWERSHELL}' -Verb RunAs -Wait -PassThru`)
    expect(outer).toContain(`'-NoProfile -ExecutionPolicy Bypass -File "${join(f.stage, 'elevated.ps1')}"'`)
    // With a byte order mark, which Windows PowerShell 5.1 needs to read anything but ASCII as UTF-8.
    expect(f.seen.script).toBe('﻿Write-Output done')
    expect(f.seen.wrapper).toContain("Join-Path $PSScriptRoot 'run.ps1'")
    expect(existsSync(f.stage)).toBe(false)
  })

  it('reads 1223 as a cancelled prompt, and keeps the script\'s own reason and status', async () => {
    expect(await windows({ code: 1223 }).run(''))
      .toEqual({ ok: false, code: 'CANCELLED', message: 'The administrator prompt was cancelled.' })
    expect(await windows({ code: 4, stderr: 'harness: an account named harnessteam already exists\r\n' }).run(''))
      .toEqual({ ok: false, code: 'FAILED', status: 4, message: 'an account named harnessteam already exists' })
    expect(await windows({ code: 2 }).run(''))
      .toEqual({ ok: false, code: 'FAILED', status: 2, message: 'The script stopped (exit 2).' })
    // As Windows PowerShell 5.1 writes a redirection it was not told the encoding of: UTF-16 with its byte order mark.
    const utf16 = `﻿${'harness: could not make the account\r\n'}`
    expect(await windows({ code: 5, stderr: Buffer.from(utf16, 'utf16le').toString('latin1') }, 0, 'latin1').run(''))
      .toEqual({ ok: false, code: 'FAILED', status: 5, message: 'could not make the account' })
  })

  it('reads an exit the runner could not confirm as not confirmed, never as done (#5754)', async () => {
    const f = windows({ code: NOT_CONFIRMED })
    expect(await f.run('exit 0')).toEqual({ ok: false, code: 'UNCONFIRMED',
      message: 'Windows did not say how the administrator step ended.' })
    // The runner says so itself: a lost exit code is never `exit $null`, which PowerShell ends with 0.
    expect(f.seen.wrapper).toContain(`if ($null -eq $p.ExitCode) { exit ${NOT_CONFIRMED} }`)
    // And the prompt's own step, which waits on the elevated runner the same way (Builder07's review).
    expect(decoded(callOf(f, isPowershell)[1])).toContain(`if ($null -eq $p.ExitCode) { exit ${NOT_CONFIRMED} }\n  exit $p.ExitCode`)
  })

  it('runs nothing when the staging folder cannot be made private', async () => {
    const f = windows({ code: 0 }, 5)
    expect(await f.run('')).toEqual({ ok: false, code: 'FAILED',
      message: 'Could not make the staging folder private: Access is denied.' })
    expect(f.runner.mock.calls.map(([command]) => command)).toEqual([ICACLS])
    expect(existsSync(f.stage)).toBe(false)
  })

  it('removes the stage when the prompt cannot be run', async () => {
    const f = windows({ code: 0 })
    f.runner.mockImplementation(async (command) => {
      if (isIcacls(command)) return { code: 0, stdout: '', stderr: '' }
      throw new Error('powershell.exe is not there')
    })
    await expect(f.run('exit 0')).rejects.toThrow('powershell.exe is not there')
    expect(existsSync(f.stage)).toBe(false)
  })

})

/** The runner itself, run here as it runs elevated, on a stage of its own. Windows alone: it is Windows PowerShell's. */
describe.runIf(process.platform === 'win32')('the elevated runner, in Windows PowerShell 5.1', { timeout: 60_000 }, () => {
  function runner(script: string, before = '') {
    const stage = mkdtempSync(join(tmpdir(), 'harness-admin-'))
    cleanup.push(stage)
    writeFileSync(join(stage, 'run.ps1'), `\ufeff${script}`)
    writeFileSync(join(stage, 'elevated.ps1'), `\ufeff${before}${ELEVATED_PS1}`)
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    return spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(stage, 'elevated.ps1')], { encoding: 'utf8', timeout: 50_000 })
  }

  it('exits with run.ps1\'s own code', () => {
    expect(runner('exit 0').status).toBe(0)
    expect(runner('exit 3').status).toBe(3)
  })

  it('exits not confirmed, never 0, when the child ended before its code could be read (#5754)', () => {
    // Windows PowerShell 5.1's Start-Process hands back a process found again by its id, with the handle it started it
    // with closed: one that has ended by then keeps no exit code. This stand-in returns only once it has.
    const late = `function Start-Process {
  $p = Microsoft.PowerShell.Management\\Start-Process @args
  while (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 20 }
  $p
}
`
    expect(runner('exit 0', late).status).toBe(NOT_CONFIRMED)
  })
})
