import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GuestRunner } from '../guestRunner.js'
import { CHANGED, NOT_CONFIRMED, elevatedCommand, uacPromptScript, windowsAdminRunner } from './elevated.js'
import { WHOAMI_USER_ARGS, windowsUserSid } from './whoami.js'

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
  function windows(answer: { code: number | null; stdout?: string; stderr?: string }, icacls = 0) {
    const parent = mkdtempSync(join(tmpdir(), 'harness-admin-'))
    cleanup.push(parent)
    const stage = join(parent, 'stage')
    const seen: { script?: Buffer; files?: string[] } = {}
    // Never powershell or icacls: the fake reads what was staged, and answers as the prompt's step would.
    const runner = vi.fn<GuestRunner>(async (command) => {
      if (isIcacls(command)) return { code: icacls, stdout: '', stderr: icacls ? 'Access is denied.' : '' }
      seen.script = readFileSync(join(stage, 'run.ps1'))
      seen.files = readdirSync(stage)
      return { code: answer.code, stdout: answer.stdout ?? '', stderr: answer.stderr ?? '' }
    })
    const admin = windowsAdminRunner({ runner, makeStage: () => { mkdirSync(stage); return stage } })
    const run = (script: string) => admin(script, OWNER_SID)
    return { run, runner, stage, seen }
  }
  const decoded = (args: readonly string[]) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1]!, 'base64').toString('utf16le')
  const callOf = (f: { runner: { mock: { calls: Parameters<GuestRunner>[] } } }, is: (command: string) => boolean) => f.runner.mock.calls.find(([command]) => is(command))!
  /** What the prompt's step hands to the elevated powershell.exe: its ArgumentList, as PowerShell reads the literal. */
  const elevatedArgs = (outer: string) => /-Verb RunAs [^\n]*-ArgumentList '((?:[^']|'')*)'/.exec(outer)![1]!.replaceAll("''", "'")

  it('makes the staging folder the owner\'s alone, by SID, before anything is written in it', async () => {
    const f = windows({ code: 0 })
    await f.run('exit 0')
    expect(f.runner.mock.calls.map(([command]) => command)).toEqual([ICACLS, POWERSHELL])
    // The owner, SYSTEM and Administrators, each by SID: a name could resolve to a same-named domain or local account,
    // and SYSTEM's and Administrators' change with the language of Windows. Nothing inherited.
    expect(callOf(f, isIcacls)[1]).toEqual([f.stage, '/inheritance:r', '/grant:r', `*${OWNER_SID}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'])
  })

  it('hands the elevated process fixed words, the script pinned by its SHA-256 and a pipe\'s name, and no path (#5759)', async () => {
    const f = windows({ code: 0 })
    await f.run('say "café"; exit 0')
    // Staged as the bytes the hash is of: UTF-8, as the elevated step reads them, and nothing else.
    expect(f.seen.files).toEqual(['run.ps1'])
    expect(f.seen.script!.toString('utf8')).toBe('say "café"; exit 0')
    const sha = createHash('sha256').update(f.seen.script!).digest('hex')
    const args = elevatedArgs(decoded(callOf(f, isPowershell)[1]))
    // A plain -Command, which the prompt's details show, of nothing but fixed words and the two hex values.
    expect(args).toMatch(/^-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "[^"]*"$/)
    expect(args).not.toContain('-EncodedCommand')
    const pipe = /harness-admin-[0-9a-f]{32}/.exec(args)![0]
    expect(args).toBe(`-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "${elevatedCommand(pipe, sha)}"`)
    expect(args).not.toContain(f.stage)
    expect(args).not.toContain('\\')
  })

  it('refuses a pipe name or a hash that is not one, so nothing else reaches the command line', () => {
    const sha = 'a'.repeat(64)
    expect(() => elevatedCommand('harness-admin-x', sha)).toThrow()
    expect(() => elevatedCommand(`harness-admin-${'0'.repeat(32)}`, `${sha}'`)).toThrow()
    expect(() => uacPromptScript('C:\\stage\\run.ps1', `harness-admin-${'0'.repeat(32)}`, sha, "S-1-5-21-1'")).toThrow()
  })

  it('runs the script it was given in its own process, after the check, and refuses one that changed in words a person reads', () => {
    const pipe = `harness-admin-${'0'.repeat(32)}`
    const command = elevatedCommand(pipe, 'a'.repeat(64))
    // The bytes are read from the pipe once, hashed and run from memory: no file is opened, no child started.
    expect(command).not.toMatch(/Start-Process|\[IO\.File\]|Get-Content|-File /)
    expect(command.indexOf('ComputeHash($bytes)')).toBeLessThan(command.indexOf('[scriptblock]::Create($utf8.GetString($bytes))'))
    expect(command).toContain(`$err.Write('harness: ${CHANGED}' + [char]10); exit 1`)
    expect(CHANGED).toBe('The administrator step changed after it was prepared, so nothing ran. Try again.')
    // The elevated side asks for nothing it would have to find: the pipe's owner may identify it, never act as it.
    expect(command).toContain('[Security.Principal.TokenImpersonationLevel]::Identification')
    // .NET alone, no command: none can be one a module on the person's PSModulePath stands in for.
    expect(command).not.toMatch(/(?<![\w$.-])[A-Z][A-Za-z]+-[A-Z][A-Za-z]+/)
  })

  it('opens the pipes to this account, Administrators and SYSTEM alone, and waits on each only while the elevated step runs', () => {
    const outer = uacPromptScript('C:\\stage\\run.ps1', `harness-admin-${'0'.repeat(32)}`, 'a'.repeat(64), OWNER_SID)
    expect(outer).toContain(`foreach ($sid in '${OWNER_SID}', 'S-1-5-32-544', 'S-1-5-18') {`)
    expect(outer).toContain('if ($p.HasExited) { return $t.Wait(200) }')
    expect(outer).toMatch(/finally \{ \$in\.Dispose\(\); \$out\.Dispose\(\); \$err\.Dispose\(\) \}/)
  })

  it('hands back what the script said, through the prompt step\'s own output', async () => {
    const f = windows({ code: 0, stdout: 'harness: team computer abc\r\n' })
    expect(await f.run('say done')).toEqual({ ok: true, stdout: 'harness: team computer abc\r\n' })
    const [command, args] = callOf(f, isPowershell)
    expect(command).toBe(POWERSHELL)
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    expect(decoded(args)).toContain(`Start-Process -FilePath '${POWERSHELL}' -Verb RunAs -PassThru -WindowStyle Hidden -ArgumentList`)
    expect(existsSync(f.stage)).toBe(false)
  })

  it('reads 1223 as a cancelled prompt, and keeps the script\'s own reason and status', async () => {
    expect(await windows({ code: 1223 }).run(''))
      .toEqual({ ok: false, code: 'CANCELLED', message: 'The administrator prompt was cancelled.' })
    expect(await windows({ code: 4, stderr: 'harness: an account named harnessteam already exists\r\n' }).run(''))
      .toEqual({ ok: false, code: 'FAILED', status: 4, message: 'an account named harnessteam already exists' })
    expect(await windows({ code: 1, stderr: `harness: ${CHANGED}\n` }).run(''))
      .toEqual({ ok: false, code: 'FAILED', status: 1, message: CHANGED })
    expect(await windows({ code: 2 }).run(''))
      .toEqual({ ok: false, code: 'FAILED', status: 2, message: 'The script stopped (exit 2).' })
  })

  it('reads an exit the prompt\'s step could not confirm as not confirmed, never as done (#5754)', async () => {
    const f = windows({ code: NOT_CONFIRMED })
    expect(await f.run('exit 0')).toEqual({ ok: false, code: 'UNCONFIRMED',
      message: 'Windows did not say how the administrator step ended.' })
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

/**
 * The prompt's step and the elevated one, run here unelevated: the same two processes and pipes, but no User Account
 * Control, which a test cannot answer. Windows alone: it is Windows PowerShell's.
 */
describe.runIf(process.platform === 'win32')('the administrator step, in Windows PowerShell 5.1', { timeout: 120_000 }, () => {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const sid = () => windowsUserSid(spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), WHOAMI_USER_ARGS, { encoding: 'utf8' }).stdout)!
  /** The prompt's step over [staged] (what run.ps1 holds when the elevated step reads it), pinned to [script]. */
  function step(script: string, staged = script, elevated?: string) {
    const stage = mkdtempSync(join(tmpdir(), 'harness-admin-'))
    cleanup.push(stage)
    writeFileSync(join(stage, 'run.ps1'), staged)
    const pipe = `harness-admin-${createHash('md5').update(stage).digest('hex')}`
    let outer = uacPromptScript(join(stage, 'run.ps1'), pipe, createHash('sha256').update(script).digest('hex'), sid()).replace(' -Verb RunAs', '')
    if (elevated !== undefined) outer = outer.replace(/-Command "[^"]*"/, `-Command "${elevated}"`)
    const run = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(outer, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 100_000 })
    return { ...run, stage }
  }
  const SAY = "function say([string]$m) { [Console]::Out.Write(\"harness: $m`n\") }; function die([string]$m, [int]$code = 1) { [Console]::Error.Write(\"harness: $m`n\"); exit $code }; "

  it('runs the script and hands back what it said and its own exit', () => {
    const done = step(`${SAY}say 'one'; say 'café'; exit 0`)
    expect(done.status, done.stderr).toBe(0)
    expect(done.stdout).toBe('harness: one\nharness: café\n')
    const failed = step(`${SAY}die 'it stopped' 4`)
    expect(failed.status).toBe(4)
    expect(failed.stderr).toBe('harness: it stopped\n')
  })

  it('runs nothing that changed after it was pinned, and says so', () => {
    const changed = step(`${SAY}say 'pinned'; exit 0`, `${SAY}New-Item -ItemType File -Path ('${'$'}env:TEMP\\harness-admin-ran'); exit 0`)
    expect(changed.status).toBe(1)
    expect(changed.stderr).toBe(`harness: ${CHANGED}\n`)
    expect(existsSync(join(tmpdir(), 'harness-admin-ran'))).toBe(false)
  })

  it('hands back a long output whole, neither side waiting on a full pipe', () => {
    const long = step(`${SAY}foreach ($i in 1..20000) { say "out $i"; [Console]::Error.Write("err $i" + [char]10) }; exit 0`)
    expect(long.status, long.stderr.slice(0, 200)).toBe(0)
    expect(long.stdout.split('\n').filter(Boolean)).toHaveLength(20000)
    expect(long.stderr.split('\n').filter(Boolean)).toHaveLength(20000)
  })

  it('ends, bounded, when the elevated step never comes to the pipes', () => {
    const started = Date.now()
    const none = step(`${SAY}exit 0`, undefined, 'exit 7')
    expect(none.status).toBe(7)
    expect(Date.now() - started).toBeLessThan(30_000)
  })

  it('ends, bounded, when the elevated step finds no pipe: its step already gone', () => {
    const started = Date.now()
    const alone = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', elevatedCommand(`harness-admin-${'f'.repeat(32)}`, 'a'.repeat(64))], { encoding: 'utf8', timeout: 60_000 })
    expect(alone.status).not.toBe(0)
    expect(Date.now() - started).toBeLessThan(40_000)
  })
})
