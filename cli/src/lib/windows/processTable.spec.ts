import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { patientExec } from '../patientExec.js'
import type { PtyHostClient } from '../ptyHost/client.js'
import { windowsProcessRow, windowsProcessRows, windowsProcessTable, WINDOWS_PS_TIMEOUT_MS, type WindowsPsRun } from './processTable.js'

const CLAUDE = { pid: 900, parentPid: 0, executable: 'claude.exe', startMarker: 'w:133', args: 'claude.exe --resume x', nativeArgv: ['claude.exe', '--resume', 'x'] }
const SYSTEM = { pid: 4, parentPid: 0, executable: 'System', startMarker: '', args: '', nativeArgv: [] }

const clientReplying = (reply: unknown) => ({ call: vi.fn(async () => reply) }) as unknown as PtyHostClient

// harness-pty that printed [stdout] and exited [code] while a process it started holds its output, as one started beside it
// at the same moment can on Windows (#5749): the real patientExec on a stand-in of Node's. The holder's pid goes to a file.
const held = (stdout: string, code = 0) => {
  const pidFile = join(mkdtempSync(join(tmpdir(), 'held-')), 'holder')
  const script = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: ['ignore', 'inherit', 'inherit'] }); require('node:fs').writeFileSync(process.argv[1], String(c.pid)); c.unref(); process.stdout.write(${JSON.stringify(stdout)}); process.exitCode = ${code}`
  const run: WindowsPsRun = (_file, _args, options, done) => patientExec(execFile)(process.execPath, ['-e', script, pidFile], { ...options, timeout: 2_000 }, done)
  const end = (): void => { try { process.kill(Number.parseInt(readFileSync(pidFile, 'utf8'), 10)) } catch { /* never started, or gone */ } }
  return { run, end }
}

describe('windowsProcessRows', () => {
  it('maps host rows and drops unidentifiable ones', async () => {
    const client = clientReplying({ state: 'ok', value: { rows: [SYSTEM, CLAUDE] } })
    expect(await windowsProcessRows(client)).toEqual([CLAUDE])
    expect(client.call).toHaveBeenCalledWith({ op: 'processes' })
  })

  // Windows gives a dead process's pid out again, and what that one started goes on naming it.
  it.each([
    ['that started before it', 'w:134431496000000000', 80],
    ['that started in the same moment', 'w:134431496100000000', 80],
    ['that started after it', 'w:134431496200000000', 0],
    ['whose start cannot be read', 'soon', 0],
    ['the scan could not open', '', 0],
  ])('names a parent %s, or none', async (_name, startMarker, parentPid) => {
    const parent = { ...CLAUDE, pid: 80, parentPid: 0, startMarker }, child = { ...CLAUDE, parentPid: 80, startMarker: 'w:134431496100000000' }
    const rows = await windowsProcessRows(clientReplying({ state: 'ok', value: { rows: [child, parent] } }))
    expect(rows?.find((row) => row.pid === CLAUDE.pid)?.parentPid).toBe(parentPid)
  })

  it('names no parent the table does not list, nor one of a process whose own start cannot be read', async () => {
    const parent = { ...CLAUDE, pid: 80, parentPid: 7 }
    expect((await windowsProcessRows(clientReplying({ state: 'ok', value: { rows: [parent, { ...CLAUDE, parentPid: 80, startMarker: 'soon' }] } })))
      ?.map((row) => row.parentPid)).toEqual([0, 0])
  })

  it('returns null, not [], when the read fails', async () => {
    expect(await windowsProcessRows(clientReplying({ state: 'unknown', dispatch: 'possibly_executed', reason: 't' }))).toBeNull()
    const throwing = { call: async () => { throw new Error('closed') } } as unknown as PtyHostClient
    expect(await windowsProcessRows(throwing)).toBeNull()
  })

  it('returns null for a table that names nobody it can identify', async () => {
    expect(await windowsProcessRows(clientReplying({ state: 'ok', value: { rows: [SYSTEM] } }))).toBeNull()
    expect(await windowsProcessRows(clientReplying({ state: 'ok', value: {} }))).toBeNull()
  })

  it('without a connection, runs `harness-pty ps --json` within 3 s', async () => {
    const run = vi.fn<WindowsPsRun>((_file, _args, _options, done) => done(null, JSON.stringify({ rows: [CLAUDE] }), ''))
    expect(await windowsProcessRows(null, { binary: () => 'C:\\h\\harness-pty.exe', run })).toEqual([CLAUDE])
    expect(run).toHaveBeenCalledWith('C:\\h\\harness-pty.exe', ['ps', '--json'], expect.objectContaining({ timeout: WINDOWS_PS_TIMEOUT_MS }), expect.any(Function))
  })

  it('without a connection, null when there is no binary, it fails, or it prints something else', async () => {
    const never = vi.fn<WindowsPsRun>()
    expect(await windowsProcessRows(null, { binary: () => null, run: never })).toBeNull()
    expect(await windowsProcessRows(null, { binary: () => { throw new Error('no runtime dir') }, run: never })).toBeNull()
    expect(never).not.toHaveBeenCalled()
    const failing: WindowsPsRun = (_f, _a, _o, done) => done(Object.assign(new Error('exit 1'), { code: 1 }), '', 'scan failed')
    expect(await windowsProcessRows(null, { binary: () => 'x', run: failing })).toBeNull()
    const garbled: WindowsPsRun = (_f, _a, _o, done) => done(null, 'not json', '')
    expect(await windowsProcessRows(null, { binary: () => 'x', run: garbled })).toBeNull()
    const unsupported: WindowsPsRun = (_f, _a, _o, done) => done(null, '{"unsupported":true}', '')
    expect(await windowsProcessRows(null, { binary: () => 'x', run: unsupported })).toBeNull()
    const throwing: WindowsPsRun = () => { throw new Error('spawn EACCES') }
    expect(await windowsProcessRows(null, { binary: () => 'x', run: throwing })).toBeNull()
  })

  it('runs it for real when no runner is given: a binary that is not there is null', async () => {
    expect(await windowsProcessRows(null, { binary: () => '/nonexistent/harness-pty' })).toBeNull()
  })

  // One JSON document, which one cut short never parses: what was read of one that exited 0 is all of it once it parses.
  it('without a connection, reads a table that exited 0 while another process holds its output, when it parses whole', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const whole = held(JSON.stringify({ rows: [CLAUDE] }) + '\n'), cut = held(JSON.stringify({ rows: [CLAUDE] }).slice(0, 40))
    const failed = held(JSON.stringify({ rows: [CLAUDE] }) + '\n', 1)
    try {
      expect(await Promise.all([whole, cut, failed].map(({ run }) => windowsProcessRows(null, { binary: () => 'x', run }))))
        .toEqual([[CLAUDE], null, null])
    } finally {
      for (const { end } of [whole, cut, failed]) end()
      warn.mockRestore()
    }
  })

  it('finds the binary as the host launcher does when none is given', async () => {
    const previous = process.env.HARNESS_PTY_BIN
    process.env.HARNESS_PTY_BIN = '/opt/harness-pty'
    try {
      const run = vi.fn<WindowsPsRun>((_f, _a, _o, done) => done(null, JSON.stringify({ rows: [CLAUDE] }), ''))
      expect(await windowsProcessRows(null, { run })).toEqual([CLAUDE])
      expect(run.mock.calls[0]![0]).toBe('/opt/harness-pty')
    } finally {
      if (previous === undefined) delete process.env.HARNESS_PTY_BIN
      else process.env.HARNESS_PTY_BIN = previous
    }
  })
})

describe('windowsProcessRow', () => {
  it('keeps the image path and argv when the host gives them', () => {
    expect(windowsProcessRow({ ...CLAUDE, imagePath: 'C:\\bin\\claude.exe' })).toEqual({ ...CLAUDE, imagePath: 'C:\\bin\\claude.exe' })
    const { nativeArgv: _argv, ...bare } = CLAUDE
    expect(windowsProcessRow({ ...CLAUDE, nativeArgv: [1], imagePath: '' })).toEqual(bare)
  })

  it.each([
    ['nothing', null],
    ['a string', 'row'],
    ['no pid', { ...CLAUDE, pid: undefined }],
    ['pid 0', { ...CLAUDE, pid: 0 }],
    ['a fractional pid', { ...CLAUDE, pid: 1.5 }],
    ['a negative parent', { ...CLAUDE, parentPid: -1 }],
    ['no executable', { ...CLAUDE, executable: 3 }],
    ['no args', { ...CLAUDE, args: null }],
    ['no marker', { ...CLAUDE, startMarker: undefined }],
    ['an empty marker', { ...CLAUDE, startMarker: '' }],
  ])('drops a row with %s', (_case, row) => {
    expect(windowsProcessRow(row)).toBeNull()
  })

  it('reads a table that is not one as null', () => {
    expect(windowsProcessTable(null)).toBeNull()
    expect(windowsProcessTable({ rows: 'x' })).toBeNull()
  })
})
