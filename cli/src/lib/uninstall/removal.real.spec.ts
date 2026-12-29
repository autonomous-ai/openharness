import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { encodedCommandArgs, modulesByPath, powershellPath, withPrelude } from '../windows/powershell.js'
import { finalRemovalDeps, finalRemovalScript, inlineFs, listEntries, removalPlan, removeInline, removeNow, scheduleFinalRemoval, type FinalRemoval } from './removal.js'
import { UNINSTALL_MARKER } from './marker.js'

// The real last step, on Windows only: a cmd.exe that waits for a process (a node.exe standing in for the CLI, holding
// a file open in the tree) to exit, then removes the tree and itself. Every root here is a throwaway one under the
// temp folder, its path made hard to quote (a space, a %, an &, a ^, a !, brackets, a non-ASCII letter): never the
// person's own %USERPROFILE%\.harness, which each case checks before it starts.
const realRoot = join(homedir(), '.harness')
const bases: string[] = []
afterAll(() => { for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true }) })

function throwaway(): { base: string; root: string } {
  const base = mkdtempSync(join(tmpdir(), `harness-removal-${process.pid} Jö 100% &^!()-`))
  bases.push(base)
  const root = join(base, '.harness')
  const rel = relative(tmpdir(), root)
  if (rel.startsWith('..') || root.toLowerCase() === realRoot.toLowerCase()) throw new Error(`not a throwaway root: ${root}`)
  return { base, root }
}

/** A folder outside the root, with a file in it, that a link inside the root points to. */
function outsideFolder(base: string): { dir: string; file: string } {
  const dir = join(base, 'outside')
  mkdirSync(dir)
  writeFileSync(join(dir, 'keep.txt'), 'k')
  return { dir, file: join(dir, 'keep.txt') }
}

const plan = (root: string, keepData = false) => removalPlan({
  platform: 'win32', root, cliDir: join(root, 'cli'), dataDir: join(root, 'cli', 'data'), entries: listEntries(root), cliEntries: listEntries(join(root, 'cli')), keepData,
})

/** A node.exe that stands in for the CLI for [ms]. */
const holder = (ms: number, open?: string) => spawn(process.execPath, ['-e', `${open ? `require('fs').openSync(${JSON.stringify(open)}, 'r'); ` : ''}setTimeout(() => {}, ${ms})`], { stdio: 'ignore' })

async function until(done: () => boolean, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250))
}

/** Whether this account can make a file symlink: a standard user without Developer Mode cannot. */
function canLinkFiles(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'removal-probe-'))
  try { writeFileSync(join(dir, 'f'), ''); symlinkSync(join(dir, 'f'), join(dir, 'l'), 'file'); return true } catch { return false } finally { rmSync(dir, { recursive: true, force: true }) }
}
const fileLinks = process.platform === 'win32' && canLinkFiles()

/** Started; else the failure says why: toMatchObject's diff leaves the detail out, and six cases failed on both Windows
 *  runners saying only `ok: false` (windows.yml run 44827687986). */
const expectStarted = (removal: FinalRemoval): void => { expect(removal, JSON.stringify(removal)).toMatchObject({ ok: true }) }

const leftovers = (pid: number) => readdirSync(tmpdir()).filter((name) => name.startsWith(`harness-uninstall-${pid}-`))

// A ceiling, not a timing check: each case starts Windows PowerShell (and Add-Type compiles), ~5 s on windows-latest.
describe.runIf(process.platform === 'win32')('the last step of harness uninstall', { timeout: 60_000 }, () => {
  it('removes the tree once the process has exited, and leaves no script or log', async () => {
    const { root } = throwaway()
    mkdirSync(join(root, 'cli', '0.5.1'), { recursive: true })
    writeFileSync(join(root, 'cli', '0.5.1', 'cli.js'), '')
    writeFileSync(join(root, 'cli', 'current'), '0.5.1\n')
    // Ended by the case, not by a timer: scheduling starts Windows PowerShell, which outlasted a 4 s stand-in on
    // windows-latest (CI 39097994576).
    const cli = holder(30_000, join(root, 'cli', 'current'))
    const scheduled = scheduleFinalRemoval(plan(root), { ...finalRemovalDeps(), pid: cli.pid! })
    expectStarted(scheduled)
    // It waits for that process: while it runs, the tree is all there.
    await new Promise((r) => setTimeout(r, 1500))
    expect(cli.exitCode).toBe(null)
    expect(existsSync(join(root, 'cli', 'current'))).toBe(true)
    cli.kill()
    await until(() => !existsSync(root))
    expect(existsSync(root)).toBe(false)
    await new Promise((r) => setTimeout(r, 1000))
    expect(leftovers(cli.pid!)).toEqual([])
  }, 40_000)

  // The desktop app starts no daemon while the marker is there: cmd.exe removes it after the rest, then the root.
  it('removes the uninstall marker after the rest, and the root after it', async () => {
    const { root } = throwaway()
    mkdirSync(join(root, 'cli'), { recursive: true })
    writeFileSync(join(root, 'cli', 'cli.js'), '')
    writeFileSync(join(root, UNINSTALL_MARKER), `${Math.floor(Date.now() / 1000)}\n`)
    const p = plan(root)
    expect(p.remove.map((t) => t.path)).not.toContain(join(root, UNINSTALL_MARKER))
    const cli = holder(500)
    expectStarted(scheduleFinalRemoval(p, { ...finalRemovalDeps(), pid: cli.pid! }))
    await until(() => !existsSync(root))
    expect(existsSync(root)).toBe(false)
    await new Promise((r) => setTimeout(r, 1000))
    expect(leftovers(cli.pid!)).toEqual([])
  }, 40_000)

  it('removes a junction, never what it points to', async () => {
    const { base, root } = throwaway()
    const outside = outsideFolder(base)
    mkdirSync(join(root, 'bin'), { recursive: true })
    mkdirSync(join(root, 'cli'), { recursive: true })
    symlinkSync(outside.dir, join(root, 'linked'), 'junction')
    symlinkSync(outside.dir, join(root, 'bin', 'linked'), 'junction')
    symlinkSync(outside.dir, join(root, 'cli', 'linked'), 'junction')
    const p = plan(root)
    expect(p.remove).toContainEqual({ path: join(root, 'linked'), dir: false, link: true })
    const cli = holder(500)
    expectStarted(scheduleFinalRemoval(p, { ...finalRemovalDeps(), pid: cli.pid! }))
    await until(() => !existsSync(root))
    expect(existsSync(root)).toBe(false)
    expect(readdirSync(outside.dir)).toEqual(['keep.txt'])
    expect(readFileSync(outside.file, 'utf8')).toBe('k')
    await new Promise((r) => setTimeout(r, 1000))
    expect(leftovers(cli.pid!)).toEqual([])
  }, 40_000)

  // Skipped where this account cannot make a file symlink (a standard user without Developer Mode).
  it.skipIf(!fileLinks)('removes a file link, never the file it points to', async () => {
    const { base, root } = throwaway()
    const outside = outsideFolder(base)
    mkdirSync(join(root, 'cli'), { recursive: true })
    symlinkSync(outside.file, join(root, 'cli', 'current'), 'file')
    symlinkSync(outside.file, join(root, 'current-link'), 'file')
    const cli = holder(500)
    expectStarted(scheduleFinalRemoval(plan(root), { ...finalRemovalDeps(), pid: cli.pid! }))
    await until(() => !existsSync(root))
    expect(existsSync(root)).toBe(false)
    expect(readFileSync(outside.file, 'utf8')).toBe('k')
    await new Promise((r) => setTimeout(r, 1000))
    expect(leftovers(cli.pid!)).toEqual([])
  }, 40_000)

  it('removes the tree after a CLI that scheduled it has exited at once, and leaves the temp folder empty', async () => {
    const { base, root } = throwaway()
    const temp = join(base, 'temp')
    mkdirSync(temp)
    mkdirSync(join(root, 'cli', '0.5.1'), { recursive: true })
    mkdirSync(join(root, 'runtime', 'node-v24-win32-arm64'), { recursive: true })
    writeFileSync(join(root, 'cli', '0.5.1', 'cli.js'), '')
    writeFileSync(join(root, 'cli', 'current'), '0.5.1\n')
    // The CLI's stand-in: a node.exe of its own that schedules the last step for itself, through WMI, and exits.
    const child = join(base, 'cli-stand-in.mts')
    writeFileSync(child, [
      `import { finalRemovalDeps, listEntries, removalPlan, scheduleFinalRemoval } from ${JSON.stringify(new URL('./removal.ts', import.meta.url).href)}`,
      'const root = process.env.HARNESS_TEST_ROOT',
      "const plan = removalPlan({ platform: 'win32', root, cliDir: root + '\\\\cli', dataDir: root + '\\\\cli\\\\data', entries: listEntries(root), cliEntries: listEntries(root + '\\\\cli'), keepData: false })",
      'process.stdout.write(JSON.stringify(scheduleFinalRemoval(plan, { ...finalRemovalDeps(), tempDir: process.env.HARNESS_TEST_TEMP })))',
      'process.exit(0)',
    ].join('\n'))
    try {
      const ran = spawnSync(process.execPath, ['--import', 'tsx', child], {
        cwd: fileURLToPath(new URL('../../..', import.meta.url)), encoding: 'utf8', timeout: 60_000,
        env: { ...process.env, HARNESS_TEST_ROOT: root, HARNESS_TEST_TEMP: temp },
      })
      expect(ran.status, ran.stderr).toBe(0)
      expectStarted(JSON.parse(ran.stdout))
      await until(() => !existsSync(root) && readdirSync(temp).length === 0)
      expect(existsSync(root)).toBe(false)
      expect(readdirSync(temp)).toEqual([])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  }, 90_000)

  it('with --keep-data leaves cli\\data and the person\'s data', async () => {
    const { root } = throwaway()
    mkdirSync(join(root, 'cli', 'data', 'sessions'), { recursive: true })
    mkdirSync(join(root, 'cli', '0.5.1'), { recursive: true })
    mkdirSync(join(root, 'bin'), { recursive: true })
    mkdirSync(join(root, 'auth'), { recursive: true })
    writeFileSync(join(root, 'cli', 'data', 'sessions', 's.json'), 's')
    writeFileSync(join(root, 'auth', 'session.json'), 'a')
    writeFileSync(join(root, 'cli', 'current'), '0.5.1\n')
    writeFileSync(join(root, 'bin', 'harness.cmd'), '')
    const cli = holder(500)
    expectStarted(scheduleFinalRemoval(plan(root, true), { ...finalRemovalDeps(), pid: cli.pid! }))
    await until(() => !existsSync(join(root, 'bin')) && !existsSync(join(root, 'cli', '0.5.1')) && !existsSync(join(root, 'cli', 'current')))
    expect(listEntries(root).map((e) => e.name).sort()).toEqual(['auth', 'cli'])
    expect(listEntries(join(root, 'cli')).map((e) => e.name)).toEqual(['data'])
    expect(readFileSync(join(root, 'cli', 'data', 'sessions', 's.json'), 'utf8')).toBe('s')
    expect(readFileSync(join(root, 'auth', 'session.json'), 'utf8')).toBe('a')
  }, 40_000)

  it('removeNow removes a junction, never what it points to', () => {
    const { base, root } = throwaway()
    const outside = outsideFolder(base)
    mkdirSync(join(root, 'cli'), { recursive: true })
    symlinkSync(outside.dir, join(root, 'linked'), 'junction')
    symlinkSync(outside.dir, join(root, 'cli', 'linked'), 'junction')
    expect(removeNow(plan(root))).toEqual([])
    expect(existsSync(root)).toBe(false)
    expect(readdirSync(outside.dir)).toEqual(['keep.txt'])
  })

  it('refuses a root that is a junction, in the CLI and in the script itself', () => {
    const { base, root } = throwaway()
    const real = join(base, 'real', '.harness')
    mkdirSync(join(real, 'bin'), { recursive: true })
    writeFileSync(join(real, 'bin', 'harness.cmd'), 'h')
    symlinkSync(real, root, 'junction')
    const p = plan(root)
    expect(() => removeNow(p)).toThrow(/link/)
    expect(() => scheduleFinalRemoval(p, { ...finalRemovalDeps(), pid: 1 })).toThrow(/link/)
    // The script on its own, as if the root had become a junction after the CLI made the plan.
    const exited = spawnSync(process.execPath, ['-e', '']).pid
    const script = join(base, 'last-step.cmd')
    const log = join(base, 'last-step.log')
    writeFileSync(script, finalRemovalScript({ pid: exited, plan: p, log, systemRoot: process.env.SystemRoot ?? 'C:\\Windows' }), 'utf8')
    spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/s', '/c', `""${script}""`], { windowsVerbatimArguments: true, timeout: 30_000 })
    expect(readFileSync(join(real, 'bin', 'harness.cmd'), 'utf8')).toBe('h')
    expect(readFileSync(log, 'utf8')).toContain('has become a link to another folder')
    expect(existsSync(script)).toBe(false)
  }, 40_000)
})

// Each holds a file until its standard input ends, and says so once it does.
/** Opens the file sharing everything, deletes it through that handle (no POSIX semantics) and keeps the handle: the name stays listed. */
const DELETED_AND_KEPT = String.raw`${modulesByPath()}
Add-Type -Namespace HarnessTest -Name Disk -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
[DllImport("kernel32.dll", SetLastError = true)]
public static extern bool SetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle file, int kind, byte[] information, uint size);
'@
$handle = [HarnessTest.Disk]::CreateFileW($env:HARNESS_TEST_FILE, 0x00010000, 7, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero)
if ($handle.IsInvalid) { throw 'the file could not be opened' }
if (-not [HarnessTest.Disk]::SetFileInformationByHandle($handle, 4, [byte[]](1), 1)) { throw 'the file could not be marked deleted' }
[Console]::Out.WriteLine('held')
[void][Console]::In.ReadToEnd()
$handle.Dispose()`
/** Opens the file with no sharing, and keeps the handle. */
const OPEN_UNSHARED = String.raw`$file = [System.IO.File]::Open($env:HARNESS_TEST_FILE, 'Open', 'Read', 'None')
[Console]::Out.WriteLine('held')
[void][Console]::In.ReadToEnd()
$file.Dispose()`

// A ceiling, not a timing check: each case starts Windows PowerShell, and Add-Type compiles.
describe.runIf(process.platform === 'win32')('the inline removal pass of harness uninstall', { timeout: 120_000 }, () => {
  const holders: ChildProcess[] = []
  afterEach(async () => {
    for (const child of holders.splice(0)) if (child.exitCode === null && child.signalCode === null && child.kill()) await once(child, 'exit')
  })

  /** A Windows PowerShell that holds [file] as [script] says, once it does. The answer ends it, and waits for that. */
  async function holding(script: string, file: string): Promise<() => Promise<void>> {
    const child = spawn(powershellPath(), encodedCommandArgs(withPrelude(script)), { env: { ...process.env, HARNESS_TEST_FILE: file }, windowsHide: true })
    holders.push(child)
    let said = ''
    let failed = ''
    child.stderr.setEncoding('utf8').on('data', (text: string) => { failed += text })
    const exited = once(child, 'exit')
    await Promise.race([
      new Promise<void>((resolve) => { child.stdout.setEncoding('utf8').on('data', (text: string) => { said += text; if (said.includes('held')) resolve() }) }),
      exited.then(() => { throw new Error(`the holder ended before it held the file: ${failed}`) }),
    ])
    return async () => { child.stdin.end(); await exited }
  }

  /** A throwaway root with the hard name, its uninstall under way. */
  function installed(): { root: string; token: string } {
    const { root } = throwaway()
    for (const dir of ['bin', 'cli\\data\\sessions', 'runtime\\node-v24']) mkdirSync(join(root, dir), { recursive: true })
    for (const file of ['bin\\harness.exe', 'cli\\current', 'cli\\data\\hook-token', 'cli\\data\\sessions\\s.json', 'computer-id', 'runtime\\node-v24\\node.exe', UNINSTALL_MARKER]) {
      writeFileSync(join(root, file), 'x')
    }
    return { root, token: join(root, 'cli', 'data', 'hook-token') }
  }
  /** Without the waits between the tries: the holder lets go when the case says so. */
  const heldPass = (root: string) => removeInline(plan(root), { fs: { ...inlineFs, wait: () => {} } })
  /** Once the holder has let go: what is left is the last step's. */
  const freePass = (root: string) => {
    expect(removeInline(plan(root))).toEqual([])
    expect(readdirSync(root).sort()).toEqual(['bin', 'runtime', UNINSTALL_MARKER])
    expect(existsSync(join(root, 'bin', 'harness.exe')) && existsSync(join(root, 'runtime', 'node-v24', 'node.exe'))).toBe(true)
  }

  it('reports a file Windows still lists after its delete until the process that holds it ends', async () => {
    const { root, token } = installed()
    const release = await holding(DELETED_AND_KEPT, token)
    expect(heldPass(root).map((left) => left.path)).toEqual([token])
    expect(readdirSync(join(root, 'cli', 'data'))).toEqual(['hook-token'])
    expect(heldPass(root).map((left) => left.path)).toEqual([token])
    await release()
    freePass(root)
  })

  it('reports a file held with no sharing, with its code, until the process that holds it ends', async () => {
    const { root, token } = installed()
    const release = await holding(OPEN_UNSHARED, token)
    const left = heldPass(root)
    expect(left.map((each) => each.path)).toEqual([token])
    expect(left[0].code).toMatch(/^(EBUSY|EPERM)$/)
    await release()
    freePass(root)
  })

  it('removes a junction, never what it points to', () => {
    const { base, root } = throwaway()
    const outside = outsideFolder(base)
    mkdirSync(join(root, 'cli', 'data'), { recursive: true })
    symlinkSync(outside.dir, join(root, 'linked'), 'junction')
    symlinkSync(outside.dir, join(root, 'cli', 'data', 'linked'), 'junction')
    expect(removeInline(plan(root))).toEqual([])
    expect(readdirSync(root)).toEqual([])
    expect(readdirSync(outside.dir)).toEqual(['keep.txt'])
    expect(readFileSync(outside.file, 'utf8')).toBe('k')
  })
})
