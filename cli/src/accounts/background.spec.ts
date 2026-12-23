import { describe, expect, it } from 'vitest'
import type { ProcessRow } from '../lib/processTable.js'
import { backgroundOf } from './background.js'

/** A process of the table: [pid], started at [start], below [parentPid]. */
const proc = (pid: number, parentPid: number, args: string, start = `start ${pid}`): ProcessRow =>
  ({ pid, parentPid, args, executable: args.split(' ')[0]!, startMarker: start })
const SHELL = "/bin/zsh -c source '/made-up/.claude/shell-snapshots/snapshot-zsh-1794472199641-2xja85.sh' 2>/dev/null || true && eval 'npm test' < /dev/null && pwd -P >| /tmp/claude-9e33-cwd"
const ENGINE = proc(10, 1, 'claude')
const ROW = { engine: 'claude' as const, processIdentity: { pid: 10, executable: 'claude', startMarker: 'start 10' } }
/** The engine with two commands, one of them with a child, and its MCP server, which is none. */
const TABLE = [ENGINE, proc(11, 10, SHELL), proc(12, 11, 'node test.js'), proc(13, 10, SHELL), proc(14, 10, 'node mcp-server.js')]

describe("an agent's background commands, as the accounts service reads them", () => {
  it('counts the shells its engine runs them in, and later which of them run still, with anything below them', async () => {
    let table = TABLE
    const read = await backgroundOf(ROW, { platform: 'darwin', rows: async () => table })
    expect(read?.count).toBe(2)
    expect(await read!.left()).toEqual([true, true])
    // The shell went, the command below it is left: that command didn't stop.
    table = [proc(12, 1, 'node test.js'), proc(13, 1, SHELL, 'start 99')]
    expect(await read!.left()).toEqual([true, false])
    table = []
    expect(await read!.left()).toEqual([false, false])
  })

  // What the switch tells that agent it stopped (#5926): each command as it wrote it, on one short line.
  it.each([
    ['npm test', 'npm test'],
    // Its own quotes, as the Bash tool escapes them for eval.
    [`echo '\\''hi'\\'' > out`, "echo 'hi' > out"],
    [`echo '"'"'hi'"'"'`, "echo 'hi'"],
    ['while true; do\n  make; sleep 5\ndone', 'while true; do …'],
    ['npx   vitest    --watch', 'npx vitest --watch'],
    ['a'.repeat(80), `${'a'.repeat(60)}…`],
  ])('names a command run as %j', async (command, line) => {
    const shell = SHELL.replace("eval 'npm test'", `eval '${command.replaceAll('\\n', '\n')}'`)
    const read = await backgroundOf(ROW, { platform: 'darwin', rows: async () => [ENGINE, proc(11, 10, shell)] })
    expect(read?.lines).toEqual([line])
  })

  it('counts one whose command it cannot find, and names it as none', async () => {
    const bare = "/bin/zsh -c source '/made-up/.claude/shell-snapshots/snapshot-zsh-1.sh' && npm test"
    const read = await backgroundOf(ROW, { platform: 'darwin', rows: async () => [ENGINE, proc(11, 10, bare), proc(13, 10, SHELL)] })
    expect([read?.count, read?.lines]).toEqual([2, [null, 'npm test']])
  })

  it('is none it can tell of on Windows, for another engine, for an engine that is gone, or with no table', async () => {
    const rows = async () => TABLE
    expect(await backgroundOf(ROW, { platform: 'win32', rows })).toBeNull()
    expect(await backgroundOf({ ...ROW, engine: 'codex' as const }, { platform: 'darwin', rows })).toBeNull()
    expect(await backgroundOf({ ...ROW, processIdentity: null }, { platform: 'darwin', rows })).toBeNull()
    expect(await backgroundOf({ ...ROW, processIdentity: { ...ROW.processIdentity, startMarker: 'later' } }, { platform: 'darwin', rows })).toBeNull()
    expect(await backgroundOf(ROW, { platform: 'darwin', rows: async () => { throw new Error('ps') } })).toBeNull()
  })

  it('rejects when the table after the restart can\'t be read: it is not taken for none', async () => {
    let table: ProcessRow[] | null = TABLE
    const read = await backgroundOf(ROW, { platform: 'darwin', rows: async () => table })
    table = null
    await expect(read!.left()).rejects.toThrow()
  })
})
