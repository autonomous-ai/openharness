import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks as claude } from '../claude/hookContract.js'
import { isSubagentId, newestWrite, RunningSubagents, runningList, SUBAGENT_TIMEOUT_MS, SUBAGENTS_MAX, WRITES_WAIT_MS } from './runningSubagents.js'

const running = () => new RunningSubagents(() => 1_000_000)

describe('which subagents run, by id', () => {
  it('a start and its stop, by id: a second start of one that runs is no second one', () => {
    const agents = running()
    expect([agents.start('a', 1), agents.start('a', 2), agents.start('b', 3)]).toEqual([true, true, true])
    expect(agents.size).toBe(2)
    agents.stop('a', 4)
    expect(agents.size).toBe(1)
    agents.stop('b', 5)
    expect(agents.size).toBe(0)
    // Resumed with the same id.
    agents.start('a', 6)
    expect(agents.size).toBe(1)
  })

  // Each hook is a process of its own: the one its engine ran later wins, not the one that arrived later.
  it('a stop taken before its start, and one taken after the start that followed it', () => {
    const agents = running()
    agents.stop('a', 20)
    expect(agents.start('a', 10)).toBe(true)
    expect(agents.size).toBe(0)
    agents.start('a', 30)
    expect(agents.size).toBe(1)
    agents.stop('a', 25)
    expect(agents.size).toBe(1)
  })

  it('a list sets the whole: listed ones run, others do not, but one whose own start or stop ran after it', () => {
    const agents = running()
    agents.start('gone', 10)
    agents.start('late', 40)
    agents.stop('ended', 40)
    agents.list({ ids: ['known', 'ended'] }, 30)
    expect(agents.size).toBe(2)
    agents.stop('late', 50)
    agents.stop('known', 50)
    expect(agents.size).toBe(0)
  })

  it('a start run before a list that does not name it, taken after it, is over; an older list changes nothing', () => {
    const agents = running()
    agents.list({ ids: [] }, 30)
    expect(agents.start('a', 20)).toBe(true)
    expect(agents.size).toBe(0)
    agents.list({ ids: ['a'] }, 25)
    expect(agents.size).toBe(0)
    agents.start('a', 31)
    expect(agents.size).toBe(1)
  })

  it('a start run before a list that names it, taken after it, changes nothing: a stop between the two is over', () => {
    const agents = running()
    agents.list({ ids: ['a'] }, 30)
    agents.start('a', 10)
    agents.stop('a', 20)
    expect(agents.size).toBe(1)
  })

  it('a list with an entry that names no agent keeps those known by their start alone', () => {
    const agents = running()
    agents.start('of-a-workflow', 10)
    agents.start('listed', 11)
    agents.start(undefined, 12)
    agents.list({ ids: ['flow', 'listed'], unnamed: true }, 20)
    expect(agents.size).toBe(4)
    // One the list named before, and names no more, is one it can name.
    agents.list({ ids: ['flow'], unnamed: true }, 30)
    expect(agents.size).toBe(3)
    // Its start and its stop still run in either order.
    agents.stop('second', 32)
    agents.list({ ids: ['flow'], unnamed: true }, 33)
    agents.start('second', 31)
    expect(agents.size).toBe(3)
    agents.start('third', 32)
    expect(agents.size).toBe(4)
    agents.list({ ids: [] }, 40)
    expect(agents.size).toBe(0)
  })

  // Under load a prompt's hook lands after the start of a subagent its own turn began.
  it('a prompt clears no subagent started after it ran, and every one started before it', () => {
    const agents = running()
    agents.start('before', 5)
    agents.start('after', 20)
    agents.start(undefined, undefined)
    agents.prompt(10)
    expect(agents.size).toBe(1)
    agents.stop('after', 30)
    expect(agents.size).toBe(0)
  })

  it('a prompt clears what runs until the session sends a list, and nothing after', () => {
    const agents = running()
    agents.start('a', 10)
    agents.start(undefined, 11)
    agents.prompt()
    expect(agents.size).toBe(0)
    agents.list({ ids: ['a'] }, 20)
    agents.prompt()
    expect(agents.size).toBe(1)
  })

  // An older hook script says neither: today's count.
  it('hooks with no id or no time are counted, and a list with no time says nothing', () => {
    const agents = running()
    agents.stop(undefined, 20)
    expect(agents.start(undefined, 10)).toBe(true)
    expect(agents.size).toBe(0)
    agents.start(undefined, 11)
    agents.start('a', undefined)
    expect(agents.size).toBe(2)
    agents.list({ ids: [] }, undefined)
    expect(agents.size).toBe(2)
    agents.stop('a', undefined)
    agents.stop(undefined, undefined)
    expect(agents.size).toBe(0)
    agents.start(undefined, 12)
    agents.list({ ids: [] }, 13)
    expect(agents.size).toBe(0)
  })

  it('64 at most run, whichever way they came, and as many stops are remembered', () => {
    const agents = running()
    for (let i = 1; i < SUBAGENTS_MAX; i++) expect(agents.start(`a${i}`, 10)).toBe(true)
    expect(agents.start(undefined, 10)).toBe(true)
    expect([agents.start('more', 10), agents.start(undefined, 10), agents.start('a1', 11)]).toEqual([false, false, true])
    expect(agents.size).toBe(SUBAGENTS_MAX)
    agents.list({ ids: ['x', 'y'], unnamed: true }, 20)
    expect(agents.size).toBe(SUBAGENTS_MAX)
    const stops = running()
    for (let i = 0; i <= SUBAGENTS_MAX; i++) stops.stop(`s${i}`, 20)
    stops.start('s1', 10)
    expect(stops.size).toBe(0)
    stops.start('s0', 10)
    expect(stops.size).toBe(1)
  })

  // The wall clock set back (an NTP correction): a time later than now orders nothing.
  it('the wall clock set back: a hook is not held older than one run before the step', () => {
    let now = 1_000
    const agents = new RunningSubagents(() => now)
    agents.start('a', 900)
    agents.list({ ids: ['a', 'b'] }, 950)
    now = 500
    agents.stop('a', 400)
    expect(agents.size).toBe(1)
    agents.list({ ids: [] }, 450)
    expect(agents.size).toBe(0)
  })
})

describe('the 10-minute limit', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('none with an id, or nothing to read: over at once', () => {
    const agents = new RunningSubagents(), read = vi.fn(), settle = vi.fn()
    agents.start(undefined, 1)
    agents.atLimit(read, settle)
    expect(settle).toHaveBeenCalledExactlyOnceWith()
    agents.start('a', 1)
    agents.atLimit(undefined, settle)
    expect(settle).toHaveBeenCalledTimes(2)
    expect(read).not.toHaveBeenCalled()
  })

  it('the newest write of those running, one read at a time; one older than the limit is none', async () => {
    const agents = new RunningSubagents(), settle = vi.fn()
    let answer!: (at: number) => void
    const read = vi.fn((_ids: string[]) => new Promise<number>((resolve) => { answer = resolve }))
    agents.start('a', 1)
    agents.atLimit(read, settle)
    agents.atLimit(read, settle)
    expect(read).toHaveBeenCalledExactlyOnceWith(['a'])
    const wrote = Date.now() - SUBAGENT_TIMEOUT_MS + 1
    answer(wrote)
    await vi.advanceTimersByTimeAsync(0)
    expect(settle).toHaveBeenCalledExactlyOnceWith(wrote)
    agents.atLimit(read, settle)
    answer(Date.now() - SUBAGENT_TIMEOUT_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(settle).toHaveBeenLastCalledWith(undefined)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a read that fails or hangs tells nothing: over, after its time at most', async () => {
    const agents = new RunningSubagents(), settle = vi.fn()
    agents.start('a', 1)
    agents.atLimit(async () => { throw new Error('gone') }, settle)
    await vi.advanceTimersByTimeAsync(0)
    expect(settle).toHaveBeenCalledExactlyOnceWith(undefined)
    agents.atLimit(() => new Promise(() => {}), settle)
    await vi.advanceTimersByTimeAsync(WRITES_WAIT_MS - 1)
    expect(settle).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(settle).toHaveBeenCalledTimes(2)
  })

  // A hung stat holds a file thread of the process: four of them stall every file call it makes.
  it('a read still hung after its time: no other starts, and each later limit is over at once', async () => {
    const agents = new RunningSubagents(), settle = vi.fn(), read = vi.fn(() => new Promise<undefined>(() => {}))
    agents.start('a', 1)
    agents.atLimit(read, settle)
    await vi.advanceTimersByTimeAsync(WRITES_WAIT_MS)
    for (let limits = 1; limits <= 4; limits++) {
      expect(settle).toHaveBeenCalledTimes(limits)
      agents.atLimit(read, settle)
    }
    expect(settle.mock.calls.every(([wroteAt]) => wroteAt === undefined)).toBe(true)
    expect(read).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['an answer', 'an error'])('a hung read that ends late, by %s, settles nothing, and the next limit reads again', async (end) => {
    const agents = new RunningSubagents(), settle = vi.fn()
    let answer!: (at: number) => void, fail!: (error: Error) => void
    const hung = new Promise<number>((resolve, reject) => { answer = resolve; fail = reject })
    const read = vi.fn(async (): Promise<number> => Date.now()).mockReturnValueOnce(hung)
    agents.start('a', 1)
    agents.atLimit(read, settle)
    await vi.advanceTimersByTimeAsync(WRITES_WAIT_MS)
    agents.atLimit(read, settle)
    expect(read).toHaveBeenCalledOnce()
    if (end === 'an answer') answer(Date.now())
    else fail(new Error('gone'))
    await vi.advanceTimersByTimeAsync(0)
    expect(settle.mock.calls.map(([wroteAt]) => wroteAt)).toEqual([undefined, undefined])
    agents.atLimit(read, settle)
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(2)
    expect(settle).toHaveBeenLastCalledWith(Date.now())
  })

  it('an end that throws is logged by its kind, and the next limit reads again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const agents = new RunningSubagents(), read = vi.fn(async () => undefined)
    agents.start('a', 1)
    agents.atLimit(read, () => { throw new Error('secret words') })
    await vi.advanceTimersByTimeAsync(0)
    expect(error.mock.calls).toEqual([['[turn] subagent limit failed:', 'Error']])
    agents.atLimit(read, () => {})
    expect(read).toHaveBeenCalledTimes(2)
  })

  // Measured on Claude Code 2.1.358: the one its lead waited on dies with the lead's turn, and sends no stop.
  it('an Esc: those in the background run on, launched so or named by a Stop, and no other', () => {
    const agents = new RunningSubagents(() => 100)
    agents.start('launched', 1); agents.launched('launched')
    agents.launched('late'); agents.start('late', 2)
    agents.list({ ids: ['named', 'launched', 'late'] }, 3)
    agents.start('launched', 4); agents.start('waited-on', 4); agents.start(undefined, undefined)
    expect(agents.size).toBe(5)
    agents.interrupted()
    expect(agents.size).toBe(3)
    for (const id of ['named', 'launched', 'late']) agents.stop(id, 5)
    expect(agents.size).toBe(0)
  })

  it('an Esc at its own time: a start run before it and taken after is of one it ended, and one run after it stays', () => {
    const agents = new RunningSubagents(() => 100)
    agents.start('next', 6); agents.launched('launched')
    agents.interrupted(5)
    expect(agents.size).toBe(1)
    agents.start('waited-on', 4); expect(agents.size).toBe(1)
    agents.start('launched', 4); agents.start('later', 7); expect(agents.size).toBe(3)
  })

  it('keeps the last SUBAGENTS_MAX launches', () => {
    const agents = new RunningSubagents()
    for (let i = 0; i <= SUBAGENTS_MAX; i++) agents.launched(`a${i}`)
    for (const id of ['a0', 'a1', `a${SUBAGENTS_MAX}`]) agents.start(id, 1)
    agents.interrupted()
    expect(agents.size).toBe(2)
    agents.stop('a0', 2); expect(agents.size).toBe(2)
  })

  it('over, none runs', () => {
    const agents = new RunningSubagents()
    agents.start('a', 1); agents.start(undefined, 1)
    agents.clear()
    expect(agents.size).toBe(0)
  })
})

describe('when they last wrote', () => {
  let dir: string, transcript: string, folder: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'subagent-writes-'))
    transcript = join(dir, 'session.jsonl')
    folder = join(dir, 'session', 'subagents')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const write = (path: string, seconds: number) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '{}\n')
    utimesSync(path, seconds, seconds)
  }
  const wrote = (...ids: string[]) => newestWrite(claude.subagentFiles!, transcript, ids)

  it('the newest of the ones asked for, a workflow\'s agents too, and of no other', async () => {
    expect(await wrote('a')).toBeUndefined()
    write(join(folder, 'agent-a.jsonl'), 100)
    write(join(folder, 'agent-other.jsonl'), 900)
    expect(await wrote('a')).toBe(100_000)
    write(join(folder, 'workflows', 'one', 'agent-b.jsonl'), 200)
    write(join(folder, 'workflows', 'two', 'agent-c.jsonl'), 300)
    write(join(folder, 'workflows', 'two', 'agent-other.jsonl'), 900)
    writeFileSync(join(folder, 'workflows', 'a-file'), '')
    expect(await wrote('a', 'b')).toBe(200_000)
    expect(await wrote('a', 'b', 'c', 'missing')).toBe(300_000)
  })

  it('what is not a regular file says nothing', async () => {
    mkdirSync(join(folder, 'agent-a.jsonl'), { recursive: true })
    expect(await wrote('a')).toBeUndefined()
  })

  // A hook can name any path, and on Windows a look at one opens what it names.
  it('on Windows no pipe or device is looked up; a share is', async () => {
    write(join(folder, 'agent-a.jsonl'), 100)
    expect(await newestWrite(claude.subagentFiles!, '\\\\.\\pipe\\x.jsonl', ['a'], 'win32')).toBeUndefined()
    expect(await newestWrite(claude.subagentFiles!, '//server/share/none.jsonl', ['a'], 'win32')).toBeUndefined()
    expect(await newestWrite(claude.subagentFiles!, transcript, ['a'], 'win32')).toBe(100_000)
  })
})

describe('what a hook says of them', () => {
  it('an id is a short name that is no path', () => {
    expect(['a0f1e2d3c4b5a6978', 'wf_1-2.x', 'name@team', 'x'.repeat(64)].every(isSubagentId)).toBe(true)
    for (const bad of ['', 'x'.repeat(65), '../x', 'a/b', 'a\\b', 'a:b', 'a b', 'a\n', 7, null, undefined, ['a']]) expect(isSubagentId(bad)).toBe(false)
  })

  it('a list is taken whole or not at all, and nothing else of it is kept', () => {
    const most = Array.from({ length: SUBAGENTS_MAX }, (_, i) => `a${i}`)
    expect(runningList({ ids: [] })).toEqual({ ids: [] })
    expect(runningList({ ids: most, unnamed: true, description: 'x' })).toEqual({ ids: most, unnamed: true })
    for (const bad of [undefined, null, 'a', [], ['a'], {}, { ids: 'a' }, { ids: [1] }, { ids: ['a/b'] }, { ids: [...most, 'more'] },
      { ids: [], unnamed: 'yes' }, { ids: [], unnamed: false }]) expect(runningList(bad)).toBeUndefined()
  })
})
