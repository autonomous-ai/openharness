// The agents outside Harness as Listen has them (outside.ts), with Harness's own: the real file of them and the real reading of their
// conversations (own.ts), over a Harness that is made up. By what is written down and told.
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { givenDigest, type OutsideRow } from '../../shared/outsideFile.js'
import { LEAVE, type AgentRow } from '../../shared/words.js'
import { parseLine, type KeptLine } from '../kept.js'
import { outsideId, outsideRow, putOutside } from '../testing/outsideRows.js'
import { openOutside, type Outside } from './outside.js'
import { openOwn, type Conversation, type Own, type OwnNews } from './own.js'
import type { States, StatesNews } from './states.js'
import type { StoreConversation, StoreNews } from './types.js'

const NOW = Date.parse('2026-12-30T09:00:00.000Z'), MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
/** The person was at that terminal from the first to the second. */
const FROM = NOW - 30 * MINUTE, UNTIL = NOW - 10 * MINUTE
const COMMAND = 'rm -rf ./made-up'
const X = outsideId(1)
let work: string, folder: string, now: number, forgotten: string | undefined, logged: string[], uuid: number
/** Harness's own: who has which conversation, and how each stands. */
let had: Had[], stand: AgentRow[], hadChanged: Set<() => void>, standChanged: Set<(news: StatesNews) => void>
/** What waits for its time: run by hand. */
let waits: Array<{ ms: number; act: () => void; isOver: boolean }>
let outside: Outside | undefined, own: Own, states: States, words: OwnNews[], news: StatesNews[]
let followed: StoreConversation[], tellStore: (told: Omit<StoreNews, 'key'>) => void

/** One of Harness's, and since when it has its conversation, where that is known. */
type Had = Conversation & { bound?: string }

const iso = (at: number): string => new Date(at).toISOString()
function start(): void {
  outside = openOutside({
    folder, log: (line) => { logged.push(line) },
    harness: { list: async () => had.filter((one) => one.path), held: () => had, follow: (changed) => { hadChanged.add(changed); return () => { hadChanged.delete(changed) } } },
  })
  own = openOwn({
    folder, data: join(work, 'data'), machine: 'computer-1', source: outside.source, log: (line) => { logged.push(line) }, now: () => now, forgotten: () => forgotten,
    stores: ({ told }) => { tellStore = (one) => told({ key: followed.at(-1)!.key, ...one }); return { follow: (one) => { followed.push(one) }, async caughtUp() {}, leave() {}, async close() {} } },
  }, { after: (ms, act) => { const one = { ms, act, isOver: false }; waits.push(one); return () => { one.isOver = true } } })
  states = outside.states({ rows: () => stand, accounts: () => [], met: async () => {}, follow: (told) => { standChanged.add(told); return () => { standChanged.delete(told) } }, runs: async () => 7, close() {} }, own)
  own.follow((one) => words.push(one))
  states.follow((one) => news.push(one))
}
async function stop(): Promise<void> {
  states.close()
  await own.close()
  outside!.close()
  outside = undefined
}
async function restart(meanwhile = (): void => {}): Promise<void> { await stop(); meanwhile(); start() }
/** Has the time come for all that waits for [ms]. */
const come = (ms: number): void => { for (const one of waits.filter((other) => other.ms === ms && !other.isOver)) { one.isOver = true; one.act() } }

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'listen-outside-'))
  folder = join(work, 'chief')
  mkdirSync(folder)
  mkdirSync(join(work, 'data'))
  now = NOW; forgotten = undefined; logged = []; uuid = 0; had = []; stand = []; hadChanged = new Set(); standChanged = new Set(); waits = []; words = []; news = []; followed = []
})
afterEach(async () => {
  if (outside) await stop()
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  // No path, id, name, app or word in any line, whatever went wrong.
  expect(logged.filter((line) => /shed|garden|iTerm|talk-|aaaaaaaa|made-up|listen-outside|[\\/]/.test(line))).toEqual([])
})

const line = (type: string, content: unknown, at?: number): string => `${JSON.stringify({ type, uuid: `u${++uuid}`, ...(at === undefined ? {} : { timestamp: iso(at) }), message: { role: type, content } })}\n`
const typed = (text: string, at?: number): string => line('user', text, at)
const says = (text: string, at = NOW): string => line('assistant', [{ type: 'text', text }], at)
const asks = (at = NOW): string => line('assistant', [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] } }], at)
const answers = (at = NOW): string => line('user', [{ type: 'tool_result', tool_use_id: 'q1', content: 'User has answered your questions: "Which colour?"="Red". Go on.' }], at)
const path = (n = 1): string => join(work, `talk-${n}.jsonl`)
const write = (...lines: string[]): void => appendFileSync(path(), lines.join(''))
/** One in a terminal of the person's, whose words are read. */
const inTerminal = (more: Partial<OutsideRow> = {}, n = 1): OutsideRow => outsideRow(n, { path: path(n), from: iso(FROM), ...more })
const put = (...rows: OutsideRow[]): void => putOutside(folder, ...rows)

const kept = (agent = X): KeptLine[] => { try { return readFileSync(join(folder, 'events', 'computer-1', `${agent}.jsonl`), 'utf8').split('\n').filter(Boolean).map((one) => parseLine(one)!) } catch { return [] } }
/** Who said what, but for the lines that only tell of others. */
const said = (agent?: string): string[] => kept(agent).filter(({ b, p }) => p || !b).map(({ from, program, text }) => `${program ? 'program' : from}: ${text}`)
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 10 })
const row = (id = X): AgentRow | undefined => states.rows().find((one) => one.id === id)
const told = (id = X): string[] => news.flatMap((one) => ('row' in one && one.row.id === id ? [one.row.state] : []))
/** Harness has these conversations now. */
function inHarness(...all: Had[]): void { had = all; for (const changed of [...hadChanged]) changed() }
const HARNESS: Conversation = { agent: 'agent-h', engine: 'claude', session: 'talk-1', path: '' }
const standing = (state: AgentRow['state']): AgentRow => ({ id: 'agent-h', name: 'shed', engine: 'Claude Code', folder: 'garden', state, at: iso(NOW), conversation: 'talk-1' })
const hasIt = (since = NOW - MINUTE): Had => ({ ...HARNESS, path: path(), bound: iso(since) })
function stands(...rows: AgentRow[]): void { stand = rows; for (const one of rows) for (const tell of [...standChanged]) tell({ row: one }) }

describe('how one stands', () => {
  it('asks, is answered in its app, is done, fails, stops and is gone, each told once its words are there', async () => {
    writeFileSync(path(), typed('Paint the shed', NOW - MINUTE))
    put(inTerminal())
    start()
    await states.met()
    expect(row()).toEqual({ id: X, name: 'shed', engine: 'Claude Code', folder: 'garden', app: 'iTerm', state: 'working', at: '2026-12-30T08:00:00.000Z', conversation: 'talk-1' })
    const at: Record<string, string[]> = {}
    states.follow((one) => { if ('row' in one) at[one.row.state] ??= said() })
    write(asks())
    put(inTerminal({ state: 'asking', since: iso(NOW), question: { id: 'ab'.repeat(16), kind: 'question' } }))
    await until(() => expect(row()).toMatchObject({ state: 'asking', at: iso(NOW), question: { id: 'ab'.repeat(16), text: 'Which colour?', options: ['Red', 'Blue'], isLeave: true } }))
    // Of one of just now the keys may still be written down (own.ts).
    write(answers(NOW - MINUTE))
    put(inTerminal())
    await until(() => expect(row()!.state).toBe('working'))
    expect(row()!.question).toBeUndefined()
    write(says('It is red.'))
    put(inTerminal({ state: 'idle' }))
    await until(() => expect(row()!.state).toBe('idle'))
    for (const state of ['failed', 'stopped'] as const) { put(inTerminal({ state })); await until(() => expect(row()!.state).toBe(state)) }
    put()
    await until(() => expect(told()).toEqual(['working', 'asking', 'working', 'idle', 'failed', 'stopped', 'gone']))
    expect(row()).toBeUndefined()
    const all = ['person: Paint the shed', 'agent: Which colour?\n- Red\n- Blue', 'person: Red', 'agent: It is red.']
    expect([at.asking, at.idle, said()]).toEqual([all.slice(0, 2), all, all])
  })

  it('that asks leave to run a command has our own words for it, among its words too, once also after a restart', async () => {
    writeFileSync(path(), typed('Clear up', NOW - MINUTE) + line('assistant', [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: COMMAND } }], NOW))
    put(inTerminal({ state: 'asking', question: { id: 'cd'.repeat(16), kind: 'leave' } }))
    for (const isAgain of [false, true]) {
      if (isAgain) await restart()
      else start()
      await states.met()
      expect(row()!.question).toEqual({ id: 'cd'.repeat(16), text: LEAVE, options: [], isLeave: true })
      expect(said()).toEqual(['person: Clear up', `agent: ${LEAVE}`])
    }
    expect(JSON.stringify([words, news, states.rows(), logged])).not.toContain(COMMAND)
    for (const name of readdirSync(folder, { recursive: true, withFileTypes: true }).filter((file) => file.isFile())) expect(readFileSync(join(name.parentPath, name.name), 'utf8')).not.toContain(COMMAND)
  })

  it('that stood asking as the devices\' process ended and still does, by another id, asks nothing new', async () => {
    writeFileSync(path(), typed('Clear up', NOW - MINUTE))
    const asking = (id: string, since = NOW): OutsideRow => inTerminal({ state: 'asking', since: iso(since), question: { id: id.repeat(16), kind: 'leave' } }), all = ['person: Clear up', `agent: ${LEAVE}`]
    put(asking('cd'))
    start()
    await until(() => expect(said()).toEqual(all))
    put(inTerminal({ state: 'stopped', since: iso(NOW) }))
    await until(() => expect(row()?.state).toBe('stopped'))
    put(asking('ef'))
    await until(() => expect(row()?.question?.id).toBe('ef'.repeat(16)))
    expect(said()).toEqual(all)
    put(asking('ab', NOW + 1))
    await until(() => expect(said()).toEqual([...all, all[1]]))
  })

  it('that asks leave has those words also where its conversation asks something', async () => {
    writeFileSync(path(), asks())
    put(inTerminal({ state: 'asking', question: { id: 'cd'.repeat(16), kind: 'leave' } }))
    start()
    await states.met()
    expect(row()!.question).toMatchObject({ text: LEAVE, options: [] })
  })

  it('whose words may not be read has its state alone, asking too', async () => {
    put(outsideRow(1, { from: iso(FROM) }), outsideRow(2, { state: 'asking', question: { id: 'ef'.repeat(16), kind: 'question' } }), outsideRow(3, { state: 'asking', question: { id: '01'.repeat(16), kind: 'leave' } }), outsideRow(4, { state: 'asking' }))
    start()
    await states.met()
    expect(states.rows().map(({ state, question }) => [state, question?.text, question?.isLeave])).toEqual([['working', undefined, undefined], ['asking', 'It waits on you.', true], ['asking', LEAVE, true], ['asking', 'It waits on you.', true]])
    expect([words, own.kept()]).toEqual([[], []])
  })

  it('is told with its app and with no path', async () => {
    writeFileSync(path(), says('One wall.'))
    put(inTerminal({ folder: '/made-up/garden', app: 'VS Code' }))
    start()
    await states.met()
    expect(row()).toMatchObject({ app: 'VS Code', folder: 'garden' })
    expect(JSON.stringify([news, words])).not.toMatch(/[\\/](?:made-up|talk)|jsonl/)
  })

  it('and how many commands it still runs nobody can tell; of Harness\'s own its daemon does', async () => {
    put(outsideRow(1))
    start()
    await states.met()
    expect([await states.runs(X), await states.runs('agent-h')]).toEqual([null, 7])
  })
})

describe('whose a prompt is', () => {
  const EACH: Array<[text: string, at: number | undefined, isTheirs: boolean]> = [
    ['before', FROM - 1, false], ['as they came', FROM, true], ['between', FROM + MINUTE, true], ['at no time', undefined, false], ['as they left', UNTIL, true], ['after', UNTIL + 1, false],
  ]
  it('in a terminal, by when they were at it; the others are told as a program\'s', async () => {
    writeFileSync(path(), EACH.map(([text, at]) => typed(text, at) + says(`To ${text}.`, at ?? FROM + 2 * MINUTE)).join(''))
    put(inTerminal({ until: iso(UNTIL) }))
    start()
    await states.met()
    expect(said()).toEqual(EACH.flatMap(([text, , isTheirs]) => [`${isTheirs ? 'person' : 'program'}: ${text}`, `agent: To ${text}.`]))
  })

  it('in an app, by its engine\'s marks alone', async () => {
    writeFileSync(path(), typed('Paint the shed', NOW - 20 * HOUR) + `${JSON.stringify({ type: 'user', uuid: 'm1', timestamp: iso(NOW), promptSource: 'system', message: { role: 'user', content: 'Look again' } })}\n`)
    put(outsideRow(1, { path: path(), hasTerminal: false }))
    start()
    await states.met()
    expect(said()).toEqual(['person: Paint the shed', 'program: Look again'])
  })

  it('in a terminal, is never theirs that a mark says is not', async () => {
    writeFileSync(path(), typed('[mabcdefg from Barn · Codex · desk · tab-1] Take the door', NOW - MINUTE) + `${JSON.stringify({ type: 'user', uuid: 'm1', timestamp: iso(NOW), promptSource: 'system', message: { role: 'user', content: 'Look again' } })}\n`)
    put(inTerminal())
    start()
    await states.met()
    expect(kept().map(({ from }) => from)).toEqual(['other', 'other'])
  })

  it('of a store is told by the same times', async () => {
    put(inTerminal({ engine: 'opencode', path: undefined, store: join(work, 'opencode.db'), until: iso(UNTIL) }))
    start()
    await until(() => expect(followed).toMatchObject([{ engine: 'opencode', session: 'talk-1', store: join(work, 'opencode.db') }]))
    tellStore({ rows: [['between', FROM + 1], ['after', UNTIL + 1]].map(([text, at], i) => ({ said: [{ from: 'person', text: String(text), prompt: String(text) }], at: iso(Number(at)), place: { c: `${i}` } })) })
    await until(() => expect(said()).toEqual(['person: between', 'program: after']))
  })

  it('an answer that was given after they left is not theirs either', async () => {
    writeFileSync(path(), asks(UNTIL - 1) + answers(UNTIL + 1))
    put(inTerminal({ until: iso(UNTIL) }))
    start()
    await states.met()
    expect(said().at(-1)).toBe('program: Red')
  })

  describe.each([['while it is heard', false], ['after a restart', true]])('%s', (_, isAgain) => {
    /** The next list comes to one that goes on, or to one that starts anew. */
    const then = async (...rows: OutsideRow[]): Promise<void> => { if (isAgain) await restart(() => put(...rows)); else put(...rows) }

    it('that they had left is told late: what was typed since is taken back, once, and nothing else', async () => {
      writeFileSync(path(), typed('mine', UNTIL - 1) + typed('the script\'s', UNTIL + 1) + asks(UNTIL + 2) + answers(UNTIL + 3))
      put(inTerminal())
      start()
      await states.met()
      expect(said().filter((one) => one.startsWith('person'))).toHaveLength(3)
      const { n } = kept()[1]!
      await then(inTerminal({ until: iso(UNTIL) }))
      await until(() => expect(said()).toEqual(['person: mine', 'program: the script\'s', 'agent: Which colour?\n- Red\n- Blue', 'program: Red']))
      expect(words.flatMap(({ tookBack }) => tookBack ?? [])).toEqual([n, n + 2])
      const lines = kept().length
      await restart(() => put(inTerminal({ until: iso(UNTIL), state: 'idle' })))
      await until(() => expect(row()?.state).toBe('idle'))
      expect(kept()).toHaveLength(lines)
    })

    it('that they had left is told late of more prompts than one line can take back', async () => {
      writeFileSync(path(), Array.from({ length: 25 }, (_, i) => typed(`script ${i}`, UNTIL + 1 + i)).join(''))
      put(inTerminal())
      start()
      await states.met()
      expect(said().filter((one) => one.startsWith('person'))).toHaveLength(25)
      await then(inTerminal({ until: iso(UNTIL) }))
      await until(() => expect(said()).toEqual(Array.from({ length: 25 }, (_, i) => `program: script ${i}`)))
    })

    it('that they went and came back: what was told as theirs stays so, and what was typed meanwhile is not', async () => {
      writeFileSync(path(), typed('mine', FROM + 1))
      put(inTerminal())
      start()
      await states.met()
      if (isAgain) await stop()
      put(inTerminal({ from: iso(UNTIL), state: 'idle' }))
      if (isAgain) start()
      await until(() => expect(row()?.state).toBe('idle'))
      write(typed('the script\'s', UNTIL - 1), typed('mine again', UNTIL + 1))
      await until(() => expect(said()).toEqual(['person: mine', 'program: the script\'s', 'person: mine again']))
      expect(words.flatMap(({ tookBack }) => tookBack ?? [])).toEqual([])
    })

    it('that they were away is told once they are back: what was told as theirs of meanwhile is taken back, and nothing older', async () => {
      writeFileSync(path(), typed('mine', UNTIL) + typed('the script\'s', UNTIL + 1))
      put(inTerminal())
      start()
      await states.met()
      expect(said()).toEqual(['person: mine', 'person: the script\'s'])
      await then(inTerminal({ from: iso(NOW - MINUTE), awaySince: iso(UNTIL) }))
      await until(() => expect(said()).toEqual(['person: mine', 'program: the script\'s']))
      write(typed('mine again', NOW))
      await until(() => expect(said()).toEqual(['person: mine', 'program: the script\'s', 'person: mine again']))
    })

    it('so is what another process typed, as nobody is known to have that one', async () => {
      writeFileSync(path(), typed('mine', UNTIL) + typed('the script\'s', UNTIL + 1))
      put(inTerminal())
      start()
      await states.met()
      await then(outsideRow(1, { from: iso(NOW), awaySince: iso(UNTIL) }))
      await until(() => expect(said()).toEqual(['person: mine', 'program: the script\'s']))
    })

    it('what was typed since they left is taken back past a line that is out of its order', async () => {
      writeFileSync(path(), typed('the script\'s', UNTIL + 1) + says('One wall.', FROM - 1))
      put(inTerminal())
      start()
      await states.met()
      await then(inTerminal({ until: iso(UNTIL) }))
      await until(() => expect(said()).toEqual(['program: the script\'s', 'agent: One wall.']))
    })

    it.each<[string, Partial<OutsideRow>]>([['they had left', { until: iso(UNTIL) }], ['they were away', { from: iso(UNTIL + MINUTE), awaySince: iso(UNTIL) }]])('that %s is told as Harness has it by then: what was typed there is taken back, and nothing of Harness\'s', async (_, more) => {
      writeFileSync(path(), typed('mine', UNTIL) + typed('the script\'s', UNTIL + 1))
      put(inTerminal())
      start()
      await states.met()
      const change = (): void => { inHarness(hasIt()); put(inTerminal(more)) }
      if (isAgain) await restart(change); else change()
      await until(() => expect(said()).toEqual(['person: mine', 'program: the script\'s']))
      write(typed('mine again', NOW))
      await until(() => expect(said('agent-h')).toEqual(['person: mine again']))
    })

    it('its words may not be read for a while: none is told twice, and none is the person\'s that a script typed meanwhile', async () => {
      writeFileSync(path(), typed('mine', FROM + 1) + says('One wall.', FROM + 2))
      put(inTerminal())
      start()
      await states.met()
      await then(outsideRow(1, { from: iso(UNTIL), state: 'idle' }))
      await until(() => expect(row()?.state).toBe('idle'))
      await own.settled()
      write(typed('the script\'s', UNTIL + 1), says('Two walls.', UNTIL + 2))
      put(outsideRow(1, { from: iso(UNTIL), state: 'working' }))
      await until(() => expect(row()?.state).toBe('working'))
      expect(said()).toEqual(['person: mine', 'agent: One wall.'])
      await then(inTerminal({ from: iso(NOW - MINUTE) }))
      await until(() => expect(said()).toEqual(['person: mine', 'agent: One wall.', 'program: the script\'s', 'agent: Two walls.']))
      write(typed('mine again', NOW))
      await until(() => expect(said().at(-1)).toBe('person: mine again'))
    })
  })

  it('what was not read yet as its words may not be any more is not told then, but as they may be again, by what is known then', async () => {
    writeFileSync(path(), says('One wall.', FROM + 1))
    put(inTerminal())
    start()
    await states.met()
    // It is at work: after this one the next is read two seconds later.
    write(says('Two walls.', FROM + 2))
    await until(() => expect(said()).toHaveLength(2))
    write(says('Three walls.', FROM + 3), typed('And the door', FROM + 4))
    put(outsideRow(1, { from: iso(NOW), state: 'idle' }))
    await until(() => expect(row()?.state).toBe('idle'))
    await own.settled()
    expect(said()).toHaveLength(2)
    put(inTerminal())
    await until(() => expect(said()).toEqual(['agent: One wall.', 'agent: Two walls.', 'agent: Three walls.', 'person: And the door']))
  })

  describe('typed after it was last known to run', () => {
    const stopped = (more: Partial<OutsideRow> = {}): OutsideRow => inTerminal({ state: 'stopped', since: iso(UNTIL), ...more })
    beforeEach(async () => {
      writeFileSync(path(), typed('mine', UNTIL - 1) + says('One wall.', UNTIL) + typed('whose', UNTIL + 1) + says('Two walls.', UNTIL + 2))
      put(stopped())
      start()
      await until(() => expect(said()).toEqual(['person: mine', 'agent: One wall.']))
      await until(() => expect(waits.some(({ ms, isOver }) => ms === 30_000 && !isOver)).toBe(true))
    })

    it('is theirs once the same process is known to run on, as after a start of the devices\' process', async () => {
      put(inTerminal())
      await until(() => expect(said()).toEqual(['person: mine', 'agent: One wall.', 'person: whose', 'agent: Two walls.']))
    })

    it('is theirs also where its words could not be read for a while in between', async () => {
      put(outsideRow(1, { from: iso(NOW), state: 'idle' }))
      await until(() => expect(row()?.state).toBe('idle'))
      await own.settled()
      expect(said()).toEqual(['person: mine', 'agent: One wall.'])
      put(inTerminal())
      await until(() => expect(said()).toEqual(['person: mine', 'agent: One wall.', 'person: whose', 'agent: Two walls.']))
    })

    it('is not where nobody says so in time', async () => {
      come(1_000)
      expect(said()).toHaveLength(2)
      come(30_000)
      expect(said()).toEqual(['person: mine', 'agent: One wall.', 'program: whose', 'agent: Two walls.'])
    })

    it('is no person\'s for the next one that has it either, and nothing is lost', async () => {
      inHarness(hasIt())
      await until(() => expect(said('agent-h')).toEqual(['program: whose', 'agent: Two walls.']))
      expect(said()).toHaveLength(2)
    })
  })
})

describe('a prompt that is no person\'s by its time alone, and the same words of the person\'s after it', () => {
  const LONG = 'Please look through the whole shed and tell me what is left to paint'
  const next = async (): Promise<void> => {
    write(typed(LONG, NOW))
    await until(() => expect(said()).toEqual([`program: ${LONG}`, `person: ${LONG}`]))
  }
  it('typed before they came, also after a restart', async () => {
    writeFileSync(path(), typed(LONG, FROM - 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    await restart()
    await next()
  })

  it('where nobody knew whether it ran on', async () => {
    writeFileSync(path(), typed(LONG, UNTIL + 1))
    put(inTerminal({ state: 'stopped', since: iso(UNTIL) }))
    start()
    await until(() => expect(waits.some(({ ms, isOver }) => ms === 30_000 && !isOver)).toBe(true))
    come(30_000)
    await until(() => expect(said()).toHaveLength(1))
    put(inTerminal())
    await until(() => expect(row()?.state).toBe('working'))
    await next()
  })

  it('taken back', async () => {
    writeFileSync(path(), typed(LONG, UNTIL + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    put(inTerminal({ from: iso(NOW - MINUTE), awaySince: iso(UNTIL) }))
    await until(() => expect(said()).toEqual([`program: ${LONG}`]))
    await next()
  })

  it('but not after one that is a program\'s by its mark', async () => {
    writeFileSync(path(), `${JSON.stringify({ type: 'user', uuid: 'm1', timestamp: iso(FROM + 1), promptSource: 'system', message: { role: 'user', content: LONG } })}\n` + typed(LONG, NOW))
    put(inTerminal())
    start()
    await until(() => expect(said()).toEqual([`program: ${LONG}`, `program: ${LONG}`]))
  })
})

describe('what was typed outside is no person\'s for Harness having it by now', () => {
  const theirs = ['program: the script\'s', 'agent: Two walls.']
  const write2 = (): void => write(typed('the script\'s', UNTIL + 1), says('Two walls.', UNTIL + 2))
  describe.each([['while it is heard', false], ['after a restart', true]])('%s', (_, isAgain) => {
    const taken = async (meanwhile = (): void => {}): Promise<void> => {
      const change = (): void => { meanwhile(); put(); inHarness(hasIt()) }
      if (isAgain) await restart(change); else change()
      await until(() => expect(said('agent-h')).toEqual(theirs))
      write(typed('mine again', NOW))
      await until(() => expect(said('agent-h')).toEqual([...theirs, 'person: mine again']))
    }

    it('its words could not be read as it was typed', async () => {
      writeFileSync(path(), typed('mine', FROM + 1))
      put(inTerminal())
      start()
      await until(() => expect(said()).toHaveLength(1))
      put(outsideRow(1, { from: iso(UNTIL), state: 'idle' }))
      await until(() => expect(row()?.state).toBe('idle'))
      await own.settled()
      write2()
      await taken()
      expect(said()).toEqual(['person: mine'])
    })

    it('its words could never be read', async () => {
      writeFileSync(path(), '')
      write2()
      put(outsideRow(1, { from: iso(UNTIL) }))
      start()
      await states.met()
      await own.settled()
      await taken()
    })
  })

  const left = async (): Promise<void> => {
    writeFileSync(path(), typed('mine', FROM + 1))
    put(inTerminal({ until: iso(UNTIL) }))
    start()
    await until(() => expect(said()).toEqual(['person: mine']))
  }

  it('since when Harness has it isn\'t known yet: what was typed before it was seen there is not the person\'s', async () => {
    await left()
    await restart(() => { write2(); put(); inHarness({ ...HARNESS, path: path() }) })
    await until(() => expect(said('agent-h')).toEqual(theirs))
    inHarness(hasIt())
    write(typed('mine again', NOW))
    await until(() => expect(said('agent-h')).toEqual([...theirs, 'person: mine again']))
  })

  it('Harness has no file of it for a moment', async () => {
    await left()
    await restart(() => { write2(); put(); inHarness(HARNESS) })
    await own.settled()
    inHarness(hasIt())
    await until(() => expect(said('agent-h')).toEqual(theirs))
  })

  it('a second restart while that prompt waits', async () => {
    const messages = join(work, 'data', 'agent-messages')
    await left()
    await restart(() => {
      write(says('One wall.', UNTIL))
      write2()
      put()
      inHarness(hasIt())
      mkdirSync(messages)
      writeFileSync(join(messages, 'state.json'), '"replied" half')
    })
    await until(() => expect(said('agent-h')).toEqual(['agent: One wall.']))
    await restart(() => writeFileSync(join(messages, 'state.json'), '{"history":[]}'))
    await until(() => expect(said('agent-h')).toEqual(['agent: One wall.', ...theirs]))
  })

  it('of one in an app its marks alone tell on in Harness, also while since when Harness has it isn\'t known', async () => {
    writeFileSync(path(), typed('mine', FROM + 1))
    put(outsideRow(1, { path: path(), hasTerminal: false }))
    start()
    await until(() => expect(said()).toHaveLength(1))
    inHarness({ ...HARNESS, path: path() })
    write(typed('mine too', NOW))
    // Whoever has it as that is read.
    await until(() => expect([...said(), ...said('agent-h')]).toEqual(['person: mine', 'person: mine too']))
  })

  it('of one that Harness has as Listen first starts, its times outside count too', async () => {
    writeFileSync(path(), typed('nobody\'s', FROM - 1) + typed('mine', FROM + 1) + typed('mine too', NOW))
    had = [hasIt()]
    put(inTerminal({ until: iso(UNTIL) }))
    start()
    await until(() => expect(said('agent-h')).toEqual(['program: nobody\'s', 'person: mine', 'person: mine too']))
  })

  it('that they had left is known before those words are read, and Harness has it by now: each is whose it is', async () => {
    writeFileSync(path(), typed('mine', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    await restart(() => { write(typed('mine too', UNTIL), typed('the script\'s', UNTIL + 1), typed('mine again', NOW)); put(inTerminal({ until: iso(UNTIL) })); inHarness(hasIt()) })
    await until(() => expect(said('agent-h')).toEqual(['person: mine too', 'program: the script\'s', 'person: mine again']))
  })

  it.each<[string, Partial<OutsideRow>]>([['are back there', {}], ['were back there and left', { until: iso(NOW) }]])('they were away more than once while Listen was off, and %s: only the last time is told, and none of before it is theirs', async (_, more) => {
    writeFileSync(path(), typed('mine', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    await restart(() => { write(typed('the script\'s', UNTIL), typed('mine again', NOW)); put(inTerminal({ from: iso(NOW - MINUTE), awaySince: iso(NOW - 2 * MINUTE), ...more })) })
    await until(() => expect(said()).toEqual(['person: mine', 'program: the script\'s', 'person: mine again']))
  })

  it('and what they typed there themselves is theirs', async () => {
    writeFileSync(path(), typed('mine', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    await restart(() => { write(typed('mine too', NOW - 2 * MINUTE), typed('mine again', NOW)); put(); inHarness(hasIt()) })
    await until(() => expect(said('agent-h')).toEqual(['person: mine too', 'person: mine again']))
  })
})

describe('typed in Harness it is the person\'s, also where the conversation was outside once', () => {
  const unbound = (): Had => ({ ...HARNESS, path: path() })
  /** Harness has it, as [first] tells, and time goes on. */
  const moved = async (first: Had): Promise<void> => {
    now = NOW - 20 * MINUTE
    writeFileSync(path(), typed('mine', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    put()
    inHarness(first)
    await own.settled()
    now += MINUTE
  }
  const reads = (...all: string[]): Promise<void> => until(() => expect(said('agent-h')).toEqual(all))

  it('before its engine first tells of itself, which may be with that prompt, and after', async () => {
    await moved(unbound())
    write(typed('one', now))
    await reads('person: one')
    now += MINUTE
    write(typed('two', now - 200))
    inHarness(hasIt(now))
    write(typed('three', now + 1))
    await reads('person: one', 'person: two', 'person: three')
  })

  it('read only once its engine told of itself', async () => {
    await moved(HARNESS)
    write(typed('one', now - 200))
    inHarness(hasIt(now))
    await reads('person: one')
  })

  it('where its engine never does, after a restart too', async () => {
    await moved(unbound())
    write(typed('one', now))
    await reads('person: one')
    await restart(() => write(typed('two', now + 1)))
    await reads('person: one', 'person: two')
  })

  it('stopped there and started again', async () => {
    await moved(hasIt(NOW - 20 * MINUTE))
    write(typed('one', now))
    await reads('person: one')
    inHarness()
    await own.settled()
    now += MINUTE
    inHarness(unbound())
    await own.settled()
    now += MINUTE
    write(typed('two', now))
    await reads('person: one', 'person: two')
    now += MINUTE
    inHarness(hasIt(now))
    write(typed('three', now - 200))
    await reads('person: one', 'person: two', 'person: three')
  })

  it('but not while a process outside still has it', async () => {
    now = NOW - 20 * MINUTE
    writeFileSync(path(), typed('mine', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    inHarness(unbound())
    await own.settled()
    now += MINUTE
    write(typed('the script\'s', now))
    await reads('program: the script\'s')
    put()
    inHarness(unbound())
    now += MINUTE
    write(typed('one', now))
    await reads('program: the script\'s', 'person: one')
  })

  it('but not what was typed between, where Harness let go and took it again while Listen was off', async () => {
    await moved(hasIt(NOW - 20 * MINUTE))
    write(typed('one', now))
    await reads('person: one')
    await restart(() => { write(typed('the script\'s', now + 1), typed('two', NOW)); inHarness(hasIt(NOW - MINUTE)) })
    await reads('person: one', 'program: the script\'s', 'person: two')
  })
})

it('whose the words of a conversation are is kept as long as who had it, however many others there are', async () => {
  writeFileSync(path(), typed('mine', FROM + 1))
  put(inTerminal({ until: iso(UNTIL) }))
  start()
  await until(() => expect(said()).toHaveLength(1))
  await stop()
  const file = join(folder, 'own.json'), saved = JSON.parse(readFileSync(file, 'utf8')) as { stretches: object }
  writeFileSync(file, JSON.stringify({ ...saved, stretches: { ...saved.stretches, ...Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`t${i}`, []])) } }))
  write(typed('the script\'s', UNTIL + 1))
  put(outsideRow(2))
  start()
  await states.met()
  inHarness(hasIt())
  await until(() => expect(said('agent-h')).toEqual(['program: the script\'s']))
  expect(Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { stretches: object }).stretches)).toHaveLength(2)
})

describe('one conversation, outside and in Harness', () => {
  it('so it is where it was outside once before', async () => {
    now = NOW - 20 * MINUTE
    writeFileSync(path(), typed('mine', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toEqual(['person: mine']))
    put(inTerminal({ state: 'stopped', until: iso(now) }))
    inHarness(hasIt(now))
    await own.settled()
    now = NOW
    write(typed('one', NOW - MINUTE), typed('the script\'s', NOW - 1_000))
    await until(() => expect(said('agent-h')).toEqual(['person: one', 'person: the script\'s']))
    inHarness()
    await own.settled()
    // Looked at once more while the row is of the time before.
    inHarness()
    await own.settled()
    put(inTerminal({ from: iso(NOW) }))
    await until(() => expect(said('agent-h')).toEqual(['person: one', 'program: the script\'s']))
  })

  it('but not what they typed once Harness had it again', async () => {
    writeFileSync(path(), typed('mine', FROM + 1))
    inHarness(hasIt(FROM))
    start()
    await until(() => expect(said('agent-h')).toEqual(['person: mine']))
    inHarness()
    await own.settled()
    inHarness(hasIt(FROM))
    now += MINUTE
    write(typed('one', now))
    await until(() => expect(said('agent-h')).toEqual(['person: mine', 'person: one']))
    now += MINUTE
    put(inTerminal({ from: iso(now) }))
    inHarness(hasIt(FROM))
    await own.settled()
    expect(said('agent-h')).toEqual(['person: mine', 'person: one'])
  })

  it('what a script typed as Harness had just let go, which nobody had seen yet, is taken back once it is known to be outside', async () => {
    writeFileSync(path(), typed('mine', FROM + 1))
    inHarness(hasIt(FROM))
    start()
    await until(() => expect(said('agent-h')).toEqual(['person: mine']))
    write(typed('the script\'s', NOW - 1_000))
    inHarness()
    await until(() => expect(said('agent-h')).toEqual(['person: mine', 'person: the script\'s']))
    await own.settled()
    put(inTerminal({ from: iso(NOW) }))
    await until(() => expect(said('agent-h')).toEqual(['person: mine', 'program: the script\'s']))
    expect(said()).toEqual([])
  })

  it('what they gave it through Harness is theirs, wherever they were by then, and at once', async () => {
    const through = (text: string, at: number): string => `${JSON.stringify({ type: 'user', uuid: `p${at}`, timestamp: iso(at), promptSource: 'system', origin: { kind: 'plugin', name: 'harness-device', asUser: true }, message: { role: 'user', content: text } })}\n`
    writeFileSync(path(), through('How many pages?', FROM + 1) + says('Forty.', FROM + 2))
    put(inTerminal({ until: iso(UNTIL), awaySince: iso(UNTIL) }))
    start()
    await until(() => expect(said()).toEqual(['person: How many pages?', 'agent: Forty.']))
    write(typed('the script\'s', NOW - 1_000), through('And the letters?', NOW))
    await until(() => expect(said().slice(2)).toEqual(['program: the script\'s', 'person: And the letters?']))
  })

  // Codex marks what is put into its queue, and not by whom: a script can do that too (2026-12-31).
  describe('in Codex\'s queue', () => {
    const event = (at: number, payload: object): string => `${JSON.stringify({ timestamp: iso(at), type: 'event_msg', payload })}\n`
    const turn = (text: string, at: number, turn_trigger = 'queue'): string => event(at, { type: 'task_started', turn_id: `t${at}`, turn_attribution: { turn_id: `t${at}`, turn_trigger } })
      + event(at, { type: 'item_completed', turn_id: `t${at}`, item: { type: 'UserMessage', id: `u${at}`, content: [{ type: 'text', text }] } }) + event(at, { type: 'task_complete', turn_id: `t${at}` })
    const gave = (text: string, at: number): NonNullable<OutsideRow['given']>[number] => ({ at: iso(at), words: givenDigest(text) })
    const codex = (more: Partial<OutsideRow> = {}): OutsideRow => inTerminal({ engine: 'codex', ...more })

    it('what Harness put there is theirs, wherever they were by then; what anybody else did is not', async () => {
      writeFileSync(path(), turn('How many pages?', NOW - 5_000) + turn('And the letters?', NOW - 4_000) + turn('Paint the shed', NOW - 3_000, 'exec'))
      put(codex({ until: iso(UNTIL), given: [gave('How many  pages?\n', NOW - 6_000), gave('Paint the shed', NOW - 6_000)] }))
      start()
      await own.settled()
      come(1_000)
      await until(() => expect(said()).toEqual(['person: How many pages?', 'program: And the letters?', 'program: Paint the shed']))
    })

    it('it is known a moment later, and waited for; each of its words counts once, and not before it was sent, nor days after', async () => {
      put(codex())
      writeFileSync(path(), '')
      start()
      await own.settled()
      write(turn('Go on', NOW))
      await until(() => expect(waits.some(({ ms, isOver }) => ms === 1_000 && !isOver)).toBe(true))
      expect(said()).toEqual([])
      put(codex({ given: [gave('Go on', NOW - 1_000), gave('Stop', NOW + MINUTE), gave('Look', NOW - 2 * DAY)] }))
      await until(() => expect(said()).toEqual(['person: Go on']))
      now += 5_000
      write(turn('Go on', NOW + 1_000), turn('Stop', NOW + 2_000), turn('Look', NOW + 3_000))
      await until(() => expect(said()).toEqual(['person: Go on', 'program: Go on', 'program: Stop', 'program: Look']))
    })
  })

  it.each([['', false], [', with Listen off meanwhile', true]])('Harness gives it back: what was typed before the person was at that terminal is not theirs%s', async (_, isAgain) => {
    writeFileSync(path(), typed('mine', FROM + 1))
    inHarness(hasIt(FROM))
    start()
    await until(() => expect(said('agent-h')).toEqual(['person: mine']))
    await own.settled()
    const change = (): void => { write(typed('the script\'s', NOW - 1_000)); put(inTerminal({ from: iso(NOW) })); inHarness() }
    if (isAgain) await restart(change); else change()
    await until(() => expect([...said(), ...said('agent-h')].sort()).toEqual(['person: mine', 'program: the script\'s']))
    write(typed('mine again', NOW))
    await until(() => expect(said().at(-1)).toBe('person: mine again'))
  })

  it.each([['', false], [', with a restart at each change', true]])('is one agent: outside, then Harness\'s, then outside again, and no word is told twice or lost%s', async (_, isAgain) => {
    const then = async (change: () => void): Promise<void> => { if (isAgain) await restart(change); else change() }
    writeFileSync(path(), typed('Paint the shed', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toEqual(['person: Paint the shed']))
    await then(() => {
      write(says('One wall.', FROM + 2))
      put(inTerminal({ state: 'idle' }))
    })
    await until(() => expect(said()).toHaveLength(2))
    // The devices' list still has it.
    await then(() => { inHarness(hasIt(FROM + MINUTE)); stands(standing('working')) })
    await until(() => expect(states.rows().map(({ id }) => id)).toEqual(['agent-h']))
    await own.settled()
    write(typed('And the door', NOW - 5 * MINUTE), says('Two walls.', NOW - 4 * MINUTE))
    await until(() => expect(said('agent-h')).toEqual(['person: And the door', 'agent: Two walls.']))
    await then(() => { put(inTerminal({ from: iso(NOW - 3 * MINUTE) })); inHarness(); stands(standing('stopped')) })
    await until(() => expect(states.rows().map(({ id }) => id)).toEqual([X]))
    write(typed('And the gate', NOW - 2 * MINUTE), says('All is red.', NOW - MINUTE))
    await until(() => expect(said()).toEqual(['person: Paint the shed', 'agent: One wall.', 'person: And the gate', 'agent: All is red.']))
    expect(said('agent-h')).toHaveLength(2)
    const all = words.flatMap(({ messages }) => messages.map(({ text }) => text))
    expect(all).toEqual(['Paint the shed', 'One wall.', 'And the door', 'Two walls.', 'And the gate', 'All is red.'])
  })

  it('that a guest has in Harness, or that isn\'t written there yet, is no agent outside', async () => {
    writeFileSync(path(), says('One wall.'))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    await restart(() => { had = [HARNESS]; write(says('Two walls.')) })
    await states.met()
    await own.settled()
    expect([states.rows(), said()]).toEqual([[], ['agent: One wall.']])
  })

  it('what was typed outside while nobody read here is not the person\'s for Harness having it since', async () => {
    writeFileSync(path(), typed('Paint the shed', FROM + 1))
    put(inTerminal({ until: iso(UNTIL) }))
    start()
    await until(() => expect(said()).toHaveLength(1))
    await restart(() => {
      write(typed('the script\'s', UNTIL + 1), typed('mine', NOW))
      put()
      inHarness(hasIt(UNTIL + MINUTE))
    })
    await until(() => expect(said('agent-h')).toEqual(['program: the script\'s', 'person: mine']))
  })

  it('a program\'s reply typed there as Harness takes it is not the person\'s for the one outside', async () => {
    writeFileSync(path(), typed('Paint the shed', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    await own.settled()
    mkdirSync(join(work, 'data', 'agent-messages'))
    writeFileSync(join(work, 'data', 'agent-messages', 'state.json'), JSON.stringify({ history: [{ message: { id: 'm1', tabId: 'replied', text: 'Go on', at: NOW, to: [{ agentId: 'agent-h' }] } }] }))
    write(typed('Go on', NOW))
    inHarness(hasIt(NOW))
    await until(() => expect([...said(), ...said('agent-h')]).toHaveLength(2))
    expect([...said(), ...said('agent-h')]).toEqual(['person: Paint the shed', 'program: Go on'])
  })

  it('/clear begins another: another agent, and the one before it stopped with its words', async () => {
    writeFileSync(path(), typed('Paint the shed', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    writeFileSync(path(2), typed('Paint the door', FROM + 3))
    write(says('One wall.', FROM + 2))
    put(inTerminal({ state: 'stopped', since: iso(FROM + 2) }), inTerminal({}, 2))
    await until(() => expect(states.rows().map(({ id, state }) => [id, state])).toEqual([[X, 'stopped'], [outsideId(2), 'working']]))
    expect([said(), said(outsideId(2))]).toEqual([['person: Paint the shed', 'agent: One wall.'], ['person: Paint the door']])
  })
})

describe('what is forgotten', () => {
  it('of one agent does not come back, and what it says next is there', async () => {
    writeFileSync(path(), typed('Paint the shed', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    own.forget(X)
    await restart()
    now += MINUTE
    write(says('One wall.', now))
    await until(() => expect(said()).toEqual(['agent: One wall.']))
  })

  it('altogether does not come back either', async () => {
    writeFileSync(path(), typed('Paint the shed', FROM + 1))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    await stop()
    for (const name of ['events', 'own.json']) rmSync(join(folder, name), { recursive: true })
    forgotten = iso(NOW)
    start()
    now += MINUTE
    write(typed('And the door', now))
    await until(() => expect(said()).toEqual(['person: And the door']))
  })

  it('by its age, after 30 days', async () => {
    writeFileSync(path(), says('One wall.', NOW))
    put(inTerminal())
    start()
    await until(() => expect(said()).toHaveLength(1))
    now += 31 * DAY
    write(says('Two walls.', now))
    await until(() => expect(said()).toHaveLength(2))
    come(6 * HOUR)
    await until(() => expect(said()).toEqual(['agent: Two walls.']))
  })
})

it('with no file of them Harness\'s own are as they are alone', async () => {
  writeFileSync(path(), typed('Paint the shed', NOW))
  had = [{ ...HARNESS, path: path() }]
  stand = [standing('stopped')]
  start()
  await states.met()
  await until(() => expect(said('agent-h')).toEqual(['person: Paint the shed']))
  stands(standing('working'))
  expect([states.rows(), news]).toEqual([[standing('working')], [{ row: standing('working') }]])
  for (const tell of [...standChanged]) tell({ purged: 'agent-h' })
  expect(news.at(-1)).toEqual({ purged: 'agent-h' })
})

it('with no file of them an agent that its states let go of quietly is told of no more, as before', async () => {
  stand = [{ ...standing('stopped'), id: 'agent-old', conversation: 'talk-9' }, standing('idle')]
  start()
  await states.met()
  stands(standing('working'))
  expect(news).toEqual([{ row: standing('working') }])
})

it('with no file of them the last words of one that is left are judged as before: by who had it until then', async () => {
  writeFileSync(join(work, 'data', 'program-harnesses.json'), JSON.stringify({ v: 1, harnesses: { 'agent-b': {} } }))
  writeFileSync(path(), typed('one', NOW - MINUTE))
  had = [{ ...HARNESS, path: path() }]
  start()
  await until(() => expect(said('agent-h')).toEqual(['person: one']))
  await own.stands('agent-h', 'work')
  write(typed('two', NOW))
  inHarness({ ...HARNESS, agent: 'agent-b', path: path() })
  await own.settled()
  await until(() => expect(said('agent-h')).toEqual(['person: one', 'person: two']))
  expect(said('agent-b')).toEqual([])
})
