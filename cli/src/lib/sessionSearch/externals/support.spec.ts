import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { inChild } from '../../../testing/inChild.js'
import { notAFile } from '../../../testing/notAFile.js'
import { forEachLine } from '../../transcriptLines.js'
import { externalEvidence } from '../evidence.js'
import type { WindowsFilesRead } from '../../windows/openFiles.js'
import { type RunningProcess, UNSETTLED } from './types.js'
import {
  absoluteFolder, entries, epochMs, fileStamp, firstLine, folderKey, gitCommonDir, harnessTtys, listProcesses, parseLine, parseLsof, parseTtys,
  processAlive, processCwds, processTtys, processView, readHead, readJson, readTail, readText, record, run, sameProject, scanMemo, text, UUID,
  within,
} from './support.js'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'externals-support-'))
  dirs.push(dir)
  return dir
}

describe('reading files', () => {
  it('reads a head, a tail and a first line, and reads nothing from what is not there', async () => {
    const dir = home()
    const path = join(dir, 'a.jsonl')
    writeFileSync(path, 'first line\nsecond line\nthird')
    expect(await readHead(path, 5)).toBe('first')
    expect(await readTail(path, 5)).toBe('third')
    expect(await readTail(path, 1_000)).toBe('first line\nsecond line\nthird')
    expect(await firstLine(path, 1_000)).toBe('first line')
    // A first line longer than what is read is not a line.
    expect(await firstLine(path, 4)).toBeNull()
    expect(await readHead(join(dir, 'none'), 5)).toBe('')
    expect(await readTail(join(dir, 'none'), 5)).toBe('')
    expect(await firstLine(join(dir, 'none'), 5)).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('a transcript that is not a regular file reads as nothing, is said as a failed read, and is refused to a line reader', () => {
    const other = join(home(), 'other.jsonl')
    notAFile(other)
    const run = inChild(`const s = await src('lib/sessionSearch/externals/support.ts'), { forEachLine } = await src('lib/transcriptLines.ts'), { externalEvidence } = await src('lib/sessionSearch/evidence.ts')
      const known = (read) => within(() => externalEvidence(read))
      say({ head: await within(() => s.readHead(args[0], 5)), tail: await within(() => s.readTail(args[0], 5)), text: await within(() => s.readText(args[0])),
        known: [await known(() => s.readHead(args[0], 5)), await known(() => s.readTail(args[0], 5)), await known(() => s.readText(args[0]))],
        lines: await within(() => forEachLine(args[0], 0, () => {})) })`, [other], 20_000)
    expect(run).toMatchObject({ ended: true, said: { head: { value: '' }, tail: { value: '' }, text: { value: '' },
      known: Array(3).fill({ value: { ok: false } }), lines: { code: 'ENGINE_TRANSCRIPT_REFUSED' } } })
  }, 30_000)

  it.skipIf(process.platform === 'win32')('a record that is not a regular file is none, and is said as a failed read', () => {
    const other = join(home(), 'other.json')
    notAFile(other)
    const run = inChild(`const s = await src('lib/sessionSearch/externals/support.ts'), { externalEvidence } = await src('lib/sessionSearch/evidence.ts')
      const read = () => s.readJson(args[0])
      say({ value: await within(read), known: await within(() => externalEvidence(read)) })`, [other])
    expect(run).toMatchObject({ ended: true, said: { value: { value: null }, known: { value: { ok: false } } } })
  })

  it.skipIf(process.platform === 'win32')('a link to a regular file is read, as today', async () => {
    const dir = home(), seen: string[] = []
    writeFileSync(join(dir, 'a'), 'one\ntwo\n')
    symlinkSync(join(dir, 'a'), join(dir, 'b'))
    expect([await readHead(join(dir, 'b'), 3), await readTail(join(dir, 'b'), 4), await readText(join(dir, 'b'))]).toEqual(['one', 'two\n', 'one\ntwo\n'])
    await forEachLine(join(dir, 'b'), 0, ({ text: line }) => { seen.push(line) })
    expect(seen).toEqual(['one', 'two'])
  })

  it('lists a folder, and nothing for one that is missing', async () => {
    const dir = home()
    writeFileSync(join(dir, 'x'), '')
    expect((await entries(dir)).map((entry) => entry.name)).toEqual(['x'])
    expect(await entries(join(dir, 'none'))).toEqual([])
  })

  it('reads JSON files and lines, and says null for anything half-written', async () => {
    const dir = home()
    writeFileSync(join(dir, 'ok.json'), '{"a":1}')
    writeFileSync(join(dir, 'bad.json'), '{"a":')
    expect(await readJson(join(dir, 'ok.json'))).toEqual({ a: 1 })
    expect(await readJson(join(dir, 'bad.json'))).toBeNull()
    expect(await readJson(join(dir, 'none.json'))).toBeNull()
    expect(await readText(join(dir, 'ok.json'))).toBe('{"a":1}')
    expect(await readText(join(dir, 'none.json'))).toBe('')
    expect(parseLine('[1]')).toEqual([1])
    expect(parseLine('nope')).toBeNull()
  })

  it("stamps a file by size and time, and nothing that is not a file", async () => {
    const dir = home()
    const path = join(dir, 'f')
    writeFileSync(path, 'abc')
    const stamp = await fileStamp(path)
    expect(stamp?.stamp).toMatch(/^3:\d/)
    expect(stamp?.mtime).toBeGreaterThan(0)
    expect(await fileStamp(dir)).toBeNull()
    expect(await fileStamp(join(dir, 'none'))).toBeNull()
  })
})

describe('reading values', () => {
  it('takes strings, records, uuids and absolute folders only when they are what they say', () => {
    expect(text('a')).toBe('a')
    expect(text(1)).toBe('')
    expect(record({ a: 1 })).toEqual({ a: 1 })
    expect(record([1])).toBeNull()
    expect(record(null)).toBeNull()
    expect(record('x')).toBeNull()
    expect(UUID.test('11111111-2222-4333-8444-555555555555')).toBe(true)
    expect(UUID.test('not-a-uuid')).toBe(false)
    expect(absoluteFolder('/work')).toBe('/work')
    expect(absoluteFolder('work')).toBeNull()
    expect(absoluteFolder(3)).toBeNull()
  })

  // Ken's VM, 2026-11-26: Claude Code on Windows writes its cwd as `C:\...`, so every Windows session was dropped.
  it('takes a Windows drive folder on Windows only, never a share, a device path or a drive-relative one', () => {
    for (const folder of ['C:\\work\\dial', 'c:/work', 'D:\\']) expect(absoluteFolder(folder, 'win32')).toBe(folder)
    for (const folder of ['\\\\server\\share\\x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', '//server/share', 'C:work', 'work', '/work']) {
      expect(absoluteFolder(folder, 'win32')).toBeNull()
    }
    for (const platform of ['linux', 'darwin'] as const) {
      expect(absoluteFolder('C:\\work', platform)).toBeNull()
      expect(absoluteFolder('/work', platform)).toBe('/work')
    }
  })

  it('reads a time in every unit the engines write', () => {
    const ms = Date.parse('2026-09-27T10:00:00Z')
    expect(epochMs(ms / 1000)).toBe(ms)
    expect(epochMs(ms / 1000 + 0.25)).toBe(ms + 250)
    expect(epochMs(ms)).toBe(ms)
    expect(epochMs(ms * 1000)).toBe(ms)
    expect(epochMs(ms * 1_000_000)).toBe(ms)
    expect(epochMs('2026-09-27T10:00:00Z')).toBe(ms)
    expect(epochMs(String(ms / 1000))).toBe(ms)
    expect(epochMs('no time')).toBeNull()
    expect(epochMs(0)).toBeNull()
    expect(epochMs(-5)).toBeNull()
    expect(epochMs(Number.NaN)).toBeNull()
    expect(epochMs(null)).toBeNull()
  })

  it('says whether a path is a folder or inside it', () => {
    expect(within('/a/b', '/a/b')).toBe(true)
    expect(within('/a/b', '/a/b/c/d')).toBe(true)
    expect(within('/a/b', '/a/bc')).toBe(false)
    expect(within('/a/b', '/a')).toBe(false)
  })
})

describe('scanMemo', () => {
  it('reads again only what changed, and forgets what a scan did not ask for', async () => {
    const memo = scanMemo({ excluded: ['/data/harness'] })
    let reads = 0
    const read = async () => ++reads
    const ctx = memo.context()
    expect(await ctx.memo('a', '1', read)).toBe(1)
    expect(await ctx.memo('a', '1', read)).toBe(1)
    expect(await ctx.memo('a', '2', read)).toBe(2)
    expect(await ctx.memo('b', '1', read)).toBe(3)
    memo.prune()
    // The next scan asks only for a: b is forgotten, and read again when asked.
    const next = memo.context()
    expect(await next.memo('a', '2', read)).toBe(2)
    memo.prune()
    expect(await memo.context().memo('b', '1', read)).toBe(4)
    expect(ctx.excluded('/data/harness/summary-scratch')).toBe(true)
    expect(ctx.excluded('/work')).toBe(false)
  })

  it("keeps a file's head for good once it can be judged, and reads it again until then", async () => {
    const memo = scanMemo()
    let reads = 0
    let answer: string | null | typeof UNSETTLED = UNSETTLED
    const read = async () => { reads++; return answer }
    const ctx = memo.context()
    expect(await ctx.head('f', '1', read)).toBeNull()
    expect(await ctx.head('f', '1', read)).toBeNull()
    expect(reads).toBe(1)
    answer = 'head'
    expect(await ctx.head('f', '2', read)).toBe('head')
    expect(await ctx.head('f', '3', read)).toBe('head')
    expect(reads).toBe(2)
    answer = null
    expect(await ctx.head('g', '1', read)).toBeNull()
    expect(await ctx.head('g', '2', read)).toBeNull()
    expect(reads).toBe(3)
    memo.prune()
    memo.prune()
    expect(await memo.context().head('g', '9', read)).toBeNull()
    expect(reads).toBe(4)
  })

  it('lets the daemon breathe every so often, and has sensible defaults', async () => {
    const ctx = scanMemo({ excluded: [], paceEvery: 2 }).context()
    await ctx.pace()
    await ctx.pace()
    const plain = scanMemo().context()
    expect(plain.excluded('/anything')).toBe(false)
    for (let i = 0; i < 64; i++) await plain.pace()
  })
})

describe('processes', () => {
  it('knows this process is alive, and one that cannot exist is not', () => {
    expect(processAlive(process.pid)).toBe(true)
    expect(processAlive(2 ** 22 + 7)).toBe(false)
  })

  it("runs a command and keeps what it printed, even when it fails", async () => {
    expect(await run('/bin/sh', ['-c', 'printf ok'], 5_000)).toBe('ok')
    expect(await run('/bin/sh', ['-c', 'printf partial; exit 1'], 5_000)).toBe('partial')
    expect(await run('/bin/sh', ['-c', 'exit 1'], 5_000)).toBeNull()
  })

  it('reads lsof and ps output', () => {
    expect(parseLsof('p10\nf3\nn/a\nn/b\np11\nn/c\nx\n')).toEqual(new Map([[10, ['/a', '/b']], [11, ['/c']]]))
    expect(parseLsof('n/orphan\np0\nn/zero\n')).toEqual(new Map())
    expect(parseTtys('  10 ttys003\n  11 ??\n  12 ?\n\n')).toEqual(new Map([
      [10, '/dev/ttys003'], [11, null], [12, null],
    ]))
  })

  it("asks the machine through one view, and reads each process's terminal", async () => {
    const calls: string[] = []
    const exec = async (command: string, args: readonly string[]) => {
      calls.push(`${command} ${args.join(' ')}`)
      return command === 'lsof' ? 'p7\nn/f\n' : '  7 ttys001\n'
    }
    let listed = 0
    const view = processView(exec, () => true, async () => { listed++; return [{ pid: 7, ppid: 1, executable: 'x', args: '' }] })
    expect(await view.list()).toHaveLength(1)
    await view.list()
    expect(listed).toBe(1)
    expect(await view.openFiles([7, 8])).toEqual(new Map([[7, ['/f']]]))
    expect(await view.openFiles([])).toEqual(new Map())
    expect(await view.openFilesOf(['codex', 'Codex'])).toEqual(new Map([[7, ['/f']]]))
    expect(await view.openFilesOf([])).toEqual(new Map())
    expect(view.alive(1)).toBe(true)
    expect(calls).toEqual([
      'lsof -n -P -Fpn -a -p 7,8',
      'lsof -n -P -Fpn -c codex -c Codex',
    ])
    expect(await processTtys([7], exec)).toEqual(new Map([[7, '/dev/ttys001']]))
    expect(await processTtys([], exec)).toEqual(new Map())
    const quiet = processView(async () => null)
    expect(await quiet.openFiles([1])).toEqual(new Map())
    expect(await quiet.openFilesOf(['x'])).toEqual(new Map())
    expect(await processTtys([1], async () => null)).toEqual(new Map())
  })

  it("reads each process's working folder in one bounded look, and leaves out what it cannot read", async () => {
    const calls: string[] = []
    const exec = async (command: string, args: readonly string[]) => {
      calls.push(`${command} ${args.join(' ')}`)
      // lsof says nothing of a gone pid, or of one it may not look at; a pid with no name line is unknown too.
      return 'p7\nfcwd\nn/work/dial\np8\nfcwd\n'
    }
    expect(await processCwds([7, 8, 9], exec, 'darwin')).toEqual(new Map([[7, '/work/dial']]))
    expect(calls).toEqual(['lsof -n -P -a -d cwd -Fpn -p 7,8,9'])
    expect(await processCwds([7], async () => null, 'darwin')).toEqual(new Map())
    expect(await processCwds([], exec, 'darwin')).toEqual(new Map())
    expect(calls).toHaveLength(1)
    // Linux says it in /proc, one link a pid; one it may not read is unknown.
    const links: string[] = []
    const link = async (path: string) => {
      links.push(path)
      if (path === '/proc/8/cwd') throw Object.assign(new Error('denied'), { code: 'EACCES' })
      return path === '/proc/7/cwd' ? '/work/dial' : ''
    }
    expect(await processCwds([7, 8, 9], exec, 'linux', link)).toEqual(new Map([[7, '/work/dial']]))
    expect(links.sort()).toEqual(['/proc/7/cwd', '/proc/8/cwd', '/proc/9/cwd'])
    expect(calls).toHaveLength(1)
  })

  // Windows has no lsof and no /proc: harness-pty files says which disk files a process holds and its folder
  // (docs/plans/2026-11-27-windows-codex-rescan-design.md).
  const ROLLOUT = 'C:\\Users\\me\\.codex\\sessions\\2026\\11\\27\\rollout-x.jsonl'
  const windowsTable = (): Array<RunningProcess & { startMarker?: string }> => [
    { pid: 400, ppid: 1, executable: 'Code.exe', args: '', startMarker: 'w:1' },
    { pid: 409, ppid: 400, executable: 'pwsh.exe', args: '', startMarker: 'w:2' },
    { pid: 420, ppid: 409, executable: 'node.exe', args: '', startMarker: 'w:3' },
    { pid: 421, ppid: 420, executable: 'C:\\Users\\me\\codex.exe', args: '', startMarker: 'w:4' },
    { pid: 430, ppid: 1, executable: 'codex.exe', args: '', startMarker: 'w:5' },
  ]
  const windowsExec = () => {
    const calls: string[] = []
    const exec = async (command: string, args: readonly string[]) => { calls.push(`${command} ${args.join(' ')}`); return '' }
    return { calls, exec }
  }

  it('on Windows asks harness-pty files for the Codex processes alone, once a view, and keeps what the table vouches for', async () => {
    const { calls, exec } = windowsExec()
    const files = vi.fn<WindowsFilesRead>(async (pids) => new Map(pids.map((pid) => [pid, pid === 430
      ? { startMarker: 'w:5', files: [ROLLOUT] }
      : pid === 421 ? { startMarker: 'w:4', cwd: 'C:\\work\\dial', files: [] }
        : { startMarker: 'w:3', cwd: 'C:\\work', files: [] }])))
    const view = processView(exec, () => true, async () => windowsTable(), undefined, 'win32', files)
    expect(await view.openFilesOf(['codex', 'Codex'])).toEqual(new Map([[421, []], [430, [ROLLOUT]]]))
    expect(files.mock.calls).toEqual([[[421, 430]]])
    expect(await view.cwds([421])).toEqual(new Map([[421, 'C:\\work\\dial']]))
    expect(files).toHaveBeenCalledTimes(1)
    expect(await view.cwds([420])).toEqual(new Map([[420, 'C:\\work']]))
    expect(files.mock.calls.slice(1)).toEqual([[[420]]])
    expect(await view.openFiles([421])).toEqual(new Map())
    expect(files).toHaveBeenCalledTimes(2)
    expect(calls).toEqual([])
  })

  it("on Windows drops a row whose start marker is not the table's: its pid was reused between the reads", async () => {
    const files = vi.fn<WindowsFilesRead>(async () => new Map([
      [421, { startMarker: 'w:4', files: [] }],
      [430, { startMarker: 'w:9', files: [ROLLOUT] }],
    ]))
    const view = processView(windowsExec().exec, () => true, async () => windowsTable(), undefined, 'win32', files)
    expect(await view.openFilesOf(['codex'])).toEqual(new Map([[421, []]]))
  })

  it('on Windows a Codex process harness-pty left out while it runs is unknown, never nothing open; one that exited holds nothing', async () => {
    const unknown = { ok: false, detail: "The conversation's process files could not be verified." }
    // 430 is not read: elevated, another user's, or past a bound. It may hold the rollout an adoption asks about.
    const files = vi.fn<WindowsFilesRead>(async () => new Map([[421, { startMarker: 'w:4', files: [] }]]))
    const unread = processView(windowsExec().exec, () => true, async () => windowsTable(), undefined, 'win32', files)
    expect(await externalEvidence(() => unread.openFilesOf(['codex']))).toEqual(unknown)
    // What was read is still answered for the list.
    expect(await unread.openFilesOf(['codex'])).toEqual(new Map([[421, []]]))
    const exited = processView(windowsExec().exec, (pid) => pid !== 430, async () => windowsTable(), undefined, 'win32', files)
    expect(await externalEvidence(() => exited.openFilesOf(['codex']))).toEqual({ ok: true, value: new Map([[421, []]]) })
    // A pid reused between the reads: the table's process is gone, so it holds nothing.
    const reused = vi.fn<WindowsFilesRead>(async () => new Map([
      [421, { startMarker: 'w:4', files: [] }],
      [430, { startMarker: 'w:9', files: [ROLLOUT] }],
    ]))
    const view = processView(windowsExec().exec, () => true, async () => windowsTable(), undefined, 'win32', reused)
    expect(await externalEvidence(() => view.openFilesOf(['codex']))).toEqual({ ok: true, value: new Map([[421, []]]) })
  })

  it('on Windows spawns nothing with no Codex running, and past 32 Codex processes or a failed read says unknown, never nothing open', async () => {
    const unknown = { ok: false, detail: "The conversation's process files could not be verified." }
    const none = vi.fn<WindowsFilesRead>(async () => new Map())
    const idle = processView(windowsExec().exec, () => true, async () => windowsTable().filter((row) => row.pid < 421), undefined, 'win32', none)
    expect(await externalEvidence(() => idle.openFilesOf(['codex']))).toEqual({ ok: true, value: new Map() })
    expect(none).not.toHaveBeenCalled()
    const many = Array.from({ length: 33 }, (_, index) => ({ pid: 500 + index, ppid: 1, executable: 'codex.exe', args: '', startMarker: `w:${index + 10}` }))
    const crowded = processView(windowsExec().exec, () => true, async () => many, undefined, 'win32', none)
    expect(await externalEvidence(() => crowded.openFilesOf(['codex']))).toEqual(unknown)
    expect(none).not.toHaveBeenCalled()
    const failed = vi.fn<WindowsFilesRead>(async () => null)
    const broken = processView(windowsExec().exec, () => true, async () => windowsTable(), undefined, 'win32', failed)
    expect(await externalEvidence(() => broken.openFilesOf(['codex']))).toEqual(unknown)
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('on Windows open files by pid are unknown, never nothing open, and nothing is run for them', async () => {
    const unknown = { ok: false, detail: "The conversation's process files could not be verified." }
    const { calls, exec } = windowsExec()
    const files = vi.fn<WindowsFilesRead>()
    const view = processView(exec, () => true, async () => windowsTable(), undefined, 'win32', files)
    // Antigravity's owners read them so: an empty map alone would let an adoption of a session its process holds through.
    expect(await externalEvidence(() => view.openFiles([421]))).toEqual(unknown)
    expect(await externalEvidence(() => view.openFiles([]))).toEqual({ ok: true, value: new Map() })
    expect(files).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it('on Windows matches a command as a prefix of the image name, in any case, as lsof -c does', async () => {
    const files = vi.fn<WindowsFilesRead>(async (pids) => new Map(pids.map((pid) => [pid, { startMarker: `w:${pid}`, files: [] }])))
    const table = ['Codex.EXE', 'codex-acp.exe', 'node.exe', 'xcodex.exe']
      .map((executable, index) => ({ pid: index + 1, ppid: 0, executable, args: '', startMarker: `w:${index + 1}` }))
    const view = processView(windowsExec().exec, () => true, async () => table, undefined, 'win32', files)
    expect([...(await view.openFilesOf(['codex'])).keys()]).toEqual([1, 2])
    expect(files.mock.calls).toEqual([[[1, 2]]])
  })

  it('on Windows reads each folder from harness-pty files, never ps or lsof, and reads no tty', async () => {
    const unknown = { ok: false, detail: "The conversation's process files could not be verified." }
    const { calls, exec } = windowsExec()
    const files = vi.fn<WindowsFilesRead>(async () => new Map([
      [7, { startMarker: 'w:7', cwd: 'C:\\work\\dial', files: [] }],
      [8, { startMarker: 'w:8', files: [] }],
    ]))
    expect(await processCwds([7, 8], exec, 'win32', undefined, files)).toEqual(new Map([[7, 'C:\\work\\dial']]))
    expect(files.mock.calls).toEqual([[[7, 8]]])
    expect(await processCwds([], exec, 'win32', undefined, files)).toEqual(new Map())
    const many = Array.from({ length: 33 }, (_, index) => index + 1)
    expect(await externalEvidence(() => processCwds(many, exec, 'win32', undefined, files))).toEqual(unknown)
    expect(files).toHaveBeenCalledTimes(1)
    expect(await externalEvidence(() => processCwds([7], exec, 'win32', undefined, async () => null))).toEqual(unknown)
    expect(await processTtys([7], exec, 'win32')).toEqual(new Map())
    expect(calls).toEqual([])
  })

  it('keys a folder the same however it is spelled', async () => {
    const dir = home()
    mkdirSync(join(dir, 'project'))
    symlinkSync(join(dir, 'project'), join(dir, 'link'))
    const key = await folderKey(join(dir, 'project'))
    for (const spelling of [`${join(dir, 'project')}/`, join(dir, 'link'), join(dir, 'link', '..', 'project')]) {
      expect(await folderKey(spelling), spelling).toBe(key)
    }
    // A folder that is gone keeps its spelling, less a trailing slash.
    expect(await folderKey(`${join(dir, 'gone')}/`)).toBe(join(dir, 'gone'))
  })

  it("finds a repository's shared store from any of its folders and worktrees, without running git", async () => {
    const dir = home()
    const main = join(dir, 'main'), tree = join(dir, 'tree'), sub = join(dir, 'sub'), odd = join(dir, 'odd')
    mkdirSync(join(main, '.git', 'worktrees', 'tree'), { recursive: true }); mkdirSync(join(main, 'src', 'deep'), { recursive: true })
    mkdirSync(join(tree, 'src'), { recursive: true }); mkdirSync(sub); mkdirSync(odd)
    // A worktree names its own folder in the store, relative or absolute; a submodule its own store.
    writeFileSync(join(tree, '.git'), 'gitdir: ../main/.git/worktrees/tree\n')
    mkdirSync(join(main, '.git', 'modules', 'sub'), { recursive: true })
    writeFileSync(join(sub, '.git'), `gitdir: ${join(main, '.git', 'modules', 'sub')}\n`)
    writeFileSync(join(odd, '.git'), 'not a pointer\n')
    const store = await folderKey(join(main, '.git'))
    expect(await gitCommonDir(join(main, 'src', 'deep'), '/')).toBe(store)
    expect(await gitCommonDir(join(tree, 'src'), '/')).toBe(store)
    expect(await gitCommonDir(sub, '/')).toBe(await folderKey(join(main, '.git', 'modules', 'sub')))
    expect(await gitCommonDir(odd, '/')).toBeNull()
    // Not past the ceiling: a `.git` above it does not make every folder one project.
    mkdirSync(join(dir, 'nested', 'a'), { recursive: true }); mkdirSync(join(dir, 'nested', '.git'))
    expect(await gitCommonDir(join(dir, 'nested', 'a'), join(dir, 'nested'))).toBeNull()
    expect(await gitCommonDir(join(dir, 'nested', 'a'), dir)).toBe(await folderKey(join(dir, 'nested', '.git')))
    // The default ceiling is the folder holding the homes.
    expect(await gitCommonDir(dirname(homedir()))).toBeNull()

    expect(await sameProject(`${main}/`, main, '/')).toBe(true)
    // Within one repository by its store; a folder merely above or below, outside one, is another project.
    expect(await sameProject(main, join(main, 'src', 'deep'), '/')).toBe(true)
    expect(await sameProject(join(main, 'src', 'deep'), main, '/')).toBe(true)
    expect(await sameProject(dir, join(dir, 'nested', 'a'), dir)).toBe(false)
    expect(await sameProject(join(dir, 'nested', 'a'), dir, dir)).toBe(false)
    expect(await sameProject(join(tree, 'src'), join(main, 'src'), '/')).toBe(true)
    expect(await sameProject(sub, main, '/')).toBe(false)
    expect(await sameProject(odd, join(dir, 'nested', 'a'), '/')).toBe(false)
    // A name that only starts like the other is another folder.
    expect(await sameProject(join(dir, 'mainly'), join(dir, 'main'), dir)).toBe(false)
  })

  it('lists the real machine: this very process is among them, with its own open files', async () => {
    const view = processView()
    const me = (await view.list()).find((row) => row.pid === process.pid)
    expect(me?.args).toContain('node')
    const dir = home()
    const held = join(dir, 'held.txt')
    writeFileSync(held, 'x')
    const { open } = await import('node:fs/promises')
    const handle = await open(held, 'r')
    try {
      const files = await view.openFiles([process.pid])
      expect((files.get(process.pid) ?? []).some((path) => path.endsWith('held.txt'))).toBe(true)
    } finally {
      await handle.close()
    }
    expect((await processTtys([process.pid])).has(process.pid)).toBe(true)
    expect(await folderKey((await view.cwds([process.pid])).get(process.pid) ?? '')).toBe(await folderKey(process.cwd()))
  })

  it('lists no processes when ps cannot be read, and each start time when it can be read', async () => {
    expect(await listProcesses(async () => null)).toEqual([])
    const row = { pid: 5, parentPid: 1, executable: 'grok', args: 'grok', startMarker: 'Sun Sep 27 09:05:03 2026' }
    expect(await listProcesses(async () => [row, { ...row, pid: 6, startMarker: 'soon' }])).toEqual([
      { pid: 5, ppid: 1, executable: 'grok', args: 'grok', started: Date.parse(row.startMarker), generation: `ps:${Date.parse(row.startMarker)}` },
      { pid: 6, ppid: 1, executable: 'grok', args: 'grok' },
    ])
    expect((await listProcesses(async () => [{ ...row, startTicks: 42 }]))[0].generation).toBe('linux:42')
  })

  it('keeps a Windows start marker, and adds none to any other row', async () => {
    const row = { pid: 5, parentPid: 1, executable: 'claude.exe', args: 'claude', startMarker: 'w:133456789012345678' }
    expect(await listProcesses(async () => [row])).toEqual([
      { pid: 5, ppid: 1, executable: 'claude.exe', args: 'claude', started: 1_701_205_301_234, startMarker: 'w:133456789012345678',
        generation: 'ps:1701205301234' },
    ])
    const result = await listProcesses(async () => [
      { ...row, startMarker: 'Sun Sep 27 09:05:03 2026' }, { ...row, pid: 6, startMarker: 'soon' },
    ])
    expect(result[0]).not.toHaveProperty('startMarker')
    expect(result[1]).not.toHaveProperty('startMarker')
  })

  it('keeps the argv a Windows row comes with, and adds none to a row without', async () => {
    const nativeArgv = ['C:\\x\\bash.exe', '-c', 'echo "a b"']
    const row = { pid: 5, parentPid: 1, executable: 'bash.exe', args: 'C:\\x\\bash.exe -c "echo \\"a b\\""',
      startMarker: 'w:133456789012345678' }
    const [kept, bare] = await listProcesses(async () => [{ ...row, nativeArgv }, { ...row, pid: 6 }])
    expect(kept.nativeArgv).toEqual(nativeArgv)
    expect(bare).not.toHaveProperty('nativeArgv')
  })

  it('gives a process with a Windows start marker its start', async () => {
    const row = { pid: 5, parentPid: 1, executable: 'claude.exe', args: 'claude', startMarker: 'w:133700000000000000' }
    expect((await listProcesses(async () => [row]))[0].started).toBe(1_725_526_400_000)
  })

  it('carries the whole command path where ps cut it, and adds none of its own', async () => {
    const app = '/Users/someone/Library/Application Support/Claude/claude-code/2.1.325/485fdac4332e/claude.app/Contents/MacOS/claude'
    const row = { pid: 5, parentPid: 1, executable: app.slice(0, 16), args: app, startMarker: 'Sun Nov 15 15:41:22 2026' }
    const [cut, whole] = await listProcesses(async () => [row, { ...row, pid: 6, commandPath: app }])
    expect(cut).not.toHaveProperty('commandPath')
    expect(whole).toMatchObject({ pid: 6, executable: '/Users/someone/L', commandPath: app })
  })

  it("knows Harness's own panes by their tmux session names, and by a daemon's tag wherever they moved", async () => {
    const out = '/dev/ttys001\tharness-claude-1\t\n/dev/ttys002\tmy-own\t\n\n/dev/ttys003\n'
      // A daemon's pane the person moved into a session of their own, and one another daemon tagged:
      // either way an agent, never a process a take-over stops.
      + '/dev/ttys004\tmy-claude-work\t0123456789abcdef\n/dev/ttys005\ttheirs\tfedcba9876543210\n'
    expect(await harnessTtys(async () => ({ stdout: out, failed: false, stderr: '' }))).toEqual(new Set(['/dev/ttys001', '/dev/ttys004', '/dev/ttys005']))
    // No server running: no panes of Harness's. Could not ask: nobody can say.
    expect(await harnessTtys(async () => ({ stdout: '', failed: true, stderr: 'no server running on /tmp/tmux-501/default' }))).toEqual(new Set())
    expect(await harnessTtys(async () => ({ stdout: '', failed: true, stderr: 'error connecting to /tmp/x (No such file or directory)' }))).toEqual(new Set())
    expect(await harnessTtys(async () => ({ stdout: '', failed: true, stderr: '' }))).toBeNull()
    // Before tmux 3.0 the tag rides the pane's start command (`paneOwnerFormat`), asked for as such.
    let asked: readonly string[] = []
    const old = '/dev/ttys006\tmy-claude-work\t/usr/bin/env HARNESS_DAEMON=0123456789abcdef\n/dev/ttys007\tmy-own\t\n'
    expect(await harnessTtys(async (_command, args) => { asked = args; return { stdout: old, failed: false, stderr: '' } }, false))
      .toEqual(new Set(['/dev/ttys006']))
    expect(asked.at(-1)).toContain('#{m:/usr/bin/env HARNESS_DAEMON=*,#{pane_start_command}}')
    // A real tmux answers one way or the other: a private one with no server, never the developer's own.
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('TMUX_PANE', undefined)
    vi.stubEnv('TMUX_TMPDIR', home())
    try {
      expect(await harnessTtys()).toEqual(new Set())
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reads entries through a symlinked folder too', async () => {
    const dir = home()
    mkdirSync(join(dir, 'real'))
    writeFileSync(join(dir, 'real', 'f'), '')
    symlinkSync(join(dir, 'real'), join(dir, 'link'))
    expect((await entries(join(dir, 'link'))).map((entry) => entry.name)).toEqual(['f'])
  })
})
