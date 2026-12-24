/** Which commands agy's own transcript says are waiting for the person (#6072). */
import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agyTranscriptPath } from './contract.js'
import { waitingCommands } from './waitingCommands.js'

const ID = '0b9d2f64-1111-4222-8333-9089182c8add'
let home: string, path: string
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  home = realpathSync(mkdtempSync(join(tmpdir(), 'agy-waiting-')))
  path = agyTranscriptPath(home, ID)!
  mkdirSync(dirname(path), { recursive: true })
})
afterEach(() => { vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }) })

const asks = { type: 'USER_INPUT', content: 'go' }
const runs = (...commands: string[]) => ({ type: 'PLANNER_RESPONSE', tool_calls: commands.map((CommandLine) => ({ name: 'run_command', args: { CommandLine } })) })
const result = { type: 'RUN_COMMAND', content: 'done' }
const text = (...steps: object[]) => steps.map((step, step_index) => `${JSON.stringify({ step_index, ...step })}\n`).join('')
const waiting = (...steps: object[]) => { writeFileSync(path, text(...steps)); return read() }
const read = (platform: NodeJS.Platform = 'linux', rows: number | null = 30) => waitingCommands(path, ID, rows, { home, platform })

describe('the commands that wait', () => {
  it('are those of the last step, while nothing follows it', async () => {
    expect(await waiting(asks, runs('git status'))).toEqual(['git status'])
    expect(await waiting(asks, runs('echo one', 'echo two'))).toEqual(['echo one', 'echo two'])
    expect(await waiting(asks, runs('echo one'), result, runs('echo two'))).toEqual(['echo two'])
  })

  it('are none once a step follows, or when another tool waits', async () => {
    expect(await waiting(asks, runs('git status'), result)).toEqual([])
    expect(await waiting(asks, runs('git status'), { type: 'SYSTEM_MESSAGE', content: 'x' })).toEqual([])
    expect(await waiting(asks, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'ask_question', args: { CommandLine: 'git status' } }] })).toEqual([])
  })

  it('are none when another tool waits beside them', async () => {
    const both = runs('git status')
    both.tool_calls.push({ name: 'write_file', args: {} } as never)
    expect(await waiting(asks, both)).toEqual([])
  })

  it('are not said for a pane too low to show the top of what is asked, or of a height not known', async () => {
    writeFileSync(path, text(asks, runs('git status')))
    expect(await read('linux', 15)).toEqual(['git status'])
    for (const rows of [14, 1, 0, null, Number.NaN]) expect(await read('linux', rows)).toBeNull()
  })

  it('one left without a result before the person wrote again is over', async () => {
    expect(await waiting(asks, runs('sleep 9'), asks, runs('git status'))).toEqual(['git status'])
  })

  it('a step added after a command that still waits is in doubt', async () => {
    expect(await waiting(asks, runs('git push'), runs('git status'))).toBeNull()
    expect(await waiting(asks, runs('echo one', 'echo two'), result, runs('git status'))).toBeNull()
    expect(await waiting(asks, runs('git push'), { type: 'SYSTEM_MESSAGE', content: 'x' }, runs('git status'))).toBeNull()
  })

  it('a line that is not a step, or not written to its end, is in doubt', async () => {
    writeFileSync(path, `${text(asks)}not a step\n${text(runs('git status'))}`)
    expect(await read()).toBeNull()
    writeFileSync(path, text(asks, runs('git status')).trimEnd())
    expect(await read()).toBeNull()
  })

  it('are read from the end of a long transcript, and not when one step is longer than what is read', async () => {
    const long = { type: 'RUN_COMMAND', content: 'x'.repeat(200_000) }
    expect(await waiting(asks, runs('a'), long, runs('b'), long, runs('git status'))).toEqual(['git status'])
    expect(await waiting(asks, runs('x'.repeat(300_000)))).toBeNull()
  })
})

describe('the file they are read from', () => {
  it('is none without a transcript', async () => { expect(await read()).toBeNull() })

  it('is agy\'s own for this conversation, and no other', async () => {
    writeFileSync(path, text(asks, runs('git status')))
    const other = join(home, 'transcript_full.jsonl')
    writeFileSync(other, text(asks, runs('git status')))
    expect(await waitingCommands(other, ID, 30, { home, platform: 'linux' })).toBeNull()
    expect(await waitingCommands(path, ID.replace('0b', '1b'), 30, { home, platform: 'linux' })).toBeNull()
  })

  it('is never reached through a link, of the file or of a folder', async () => {
    const other = join(home, 'elsewhere')
    mkdirSync(other)
    writeFileSync(join(other, 'transcript_full.jsonl'), text(asks, runs('git status')))
    symlinkSync(join(other, 'transcript_full.jsonl'), path)
    expect(await read()).toBeNull()
    rmSync(dirname(path), { recursive: true })
    symlinkSync(other, dirname(path))
    expect(await read()).toBeNull()
  })

  it('has one name', async () => {
    writeFileSync(join(home, 'elsewhere'), text(asks, runs('git status')))
    linkSync(join(home, 'elsewhere'), path)
    expect(await read()).toBeNull()
  })

  it('is this user\'s, and nobody else can write it', async () => {
    writeFileSync(path, text(asks, runs('git status')))
    for (const mode of [0o666, 0o664]) { chmodSync(path, mode); expect(await read()).toBeNull() }
    chmodSync(path, 0o600)
    expect(await read()).toEqual(['git status'])
    vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
    expect(await read()).toBeNull()
  })

  it('that can\'t be read is said once a conversation, by the error\'s kind alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const id = ID.replace('0b', '2b'), missing = agyTranscriptPath(home, id)!
    for (let k = 0; k < 2; k++) expect(await waitingCommands(missing, id, 30, { home, platform: 'linux' })).toBeNull()
    expect(warn.mock.calls).toEqual([['[engine agy] a command\'s record can\'t be read · ENOENT']])
  })

  it('is not read on Windows, where it was never measured', async () => {
    writeFileSync(path, text(asks, runs('git status')))
    expect(await read('win32')).toBeNull()
  })
})
