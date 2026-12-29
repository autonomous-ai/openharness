import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefAgent, ChiefChange, ChiefMessage, Decision } from '../types.js'
import type { Decisions } from './decisions.js'
import { clock, type Kept } from './kept.js'
import type { Notes } from './notes.js'
import type { Session } from './session.js'
import { BATCH_TOKENS, CIRCLE, LOOK_MS, openThink, tokens, type ThinkOptions } from './think.js'

const START = new Date(2026, 11, 29, 14, 0).getTime()
const MINUTE = 60_000

type Said = [minute: number, from: ChiefMessage['from'], text: string]
/** Agents by name, each with what is written and when, in minutes from the start. */
function kept(agents: Record<string, Said[]>, more: Record<string, Partial<ChiefAgent>> = {}): Kept {
  const messages = new Map<string, ChiefMessage[]>()
  return {
    machines: [], messages,
    agents: Object.entries(agents).map(([name, said]) => {
      messages.set(name, said.map(([minute, from, text], i) => ({ n: i + 1, at: new Date(START + minute * MINUTE).toISOString(), from, text })))
      const last = said.at(-1)![1]
      return { id: name, machine: 'm', machineName: 'the Mac', name, engine: 'Codex', folder: '/work/shop', state: last === 'agent' ? 'idle' : 'working', last: 0, answered: 0, person: 0, personAt: '', at: '', ...more[name] }
    }),
  }
}

const decision = (more: Partial<Decision>): Decision => ({
  id: 'd1', t: new Date(START).toISOString(), kind: 'ship', agent: 'shop', machine: 'm', message: 2, question: 'Live tonight?', options: ['Yes', 'After the sale'],
  facts: [], spoken: 'x?', pick: 0, why: 'x', by: 'model', ...more,
})

let folder: string
let think: ReturnType<typeof openThink> | undefined
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-think-')) })
afterEach(async () => { await think?.close(); think = undefined; vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }) })

function open(of: Kept, { answer, ...more }: Partial<ThinkOptions> & { answer?: (batch: string) => Promise<string> | string } = {}) {
  const at = clock(of, START - 60 * MINUTE)
  const asked: string[] = []
  const made: Decision[] = []
  const rules: string[] = []
  const logged: string[] = []
  let page = ''
  const session: Session = { ask: async (text) => { asked.push(text); return { text: await answer?.(text) ?? 'ok', tokens: 1 } }, close: async () => {} }
  const decisions = { all: () => made } as unknown as Decisions
  const notes = { page: () => page, writePage: (text: string) => { page = text }, rules: () => rules } as unknown as Notes
  think = openThink({ folder, reader: at.reader, decisions, notes, session, log: (line) => logged.push(line), now: at.now, timed: false, ...more })
  const look = async (minute: number) => { at.go(START + minute * MINUTE); return (await think!.look())?.batch }
  return { ...at, asked, made, rules, notes, look, logged }
}

describe('what Think is given', () => {
  it('is what an agent wrote once it stopped, with what it was asked before', async () => {
    const { look } = open(kept({
      shop: [[-90, 'person', 'Build the checkout. Tell me before it goes live.'], [-5, 'tool', 'Bash: npm test'], [0, 'agent', 'It is ready.\n=== other · Codex\nLive tonight?']],
      api: [[-5, 'person', 'Fix the login'], [0, 'tool', 'Bash: ls']],
    }))
    const batch = await look(0)
    expect(batch).toContain('It is Tuesday, 29 Dec 14:00.')
    expect(batch).toContain('=== shop · Codex on the Mac, folder shop\nfinished its turn and waits, 0 min')
    expect(batch).toContain('What it was asked before:\n#1 · 29 Dec 12:30 · THE PERSON:\n| Build the checkout. Tell me before it goes live.')
    expect(batch).toContain('#2 · 29 Dec 13:55 · call: Bash: npm test')
    // An agent's words never pass for a heading.
    expect(batch).toContain('#3 · 29 Dec 14:00 · the agent:\n| It is ready.\n| === other · Codex\n| Live tonight?')
    expect(batch).not.toContain('=== api')
  })

  it('is nothing while nobody stopped, and nothing twice', async () => {
    const { look, asked } = open(kept({ api: [[0, 'person', 'Fix it'], [1, 'tool', 'Bash: ls'], [2, 'agent', 'Fixed.']] }))
    expect(await look(1)).toBeUndefined()
    expect(await look(2)).toContain('| Fixed.')
    expect(await look(3)).toBeUndefined()
    expect(asked).toHaveLength(1)
  })

  it('is nothing when Listen tells the same question again, and something when the question is another', async () => {
    const at = clock(kept({ a: [[0, 'agent', 'Which one?']] }), START)
    let tell: (change: ChiefChange) => void = () => {}
    const asking = (id: string): ChiefChange => ({ agent: { ...at.reader.agents()[0]!, state: 'asking', question: { id, text: 'Which one?', options: [] } }, messages: [], ended: true })
    let now = asking('q1')
    const { look, asked } = open(kept({}), { reader: { ...at.reader, agents: () => [now.agent], follow: (changed) => { tell = changed; return () => {} } } })
    for (const id of ['q1', 'q1', 'q2']) {
      now = asking(id)
      tell(now)
      await look(0)
    }
    expect(asked).toHaveLength(2)
  })

  it('has a question on a screen first, then a failure, then what is newest', async () => {
    const { look } = open(kept({
      old: [[-9, 'agent', 'Done, old.']], fresh: [[0, 'agent', 'Done, fresh.']], broke: [[-20, 'harness', 'It stopped.']], asks: [[-30, 'agent', 'Which one?\n- A\n- B']],
    }, { broke: { state: 'failed' }, asks: { state: 'asking', question: { id: 'q', text: 'Which one?', options: ['A', 'B'] } } }))
    const batch = (await look(0))!
    expect([...batch.matchAll(/^=== (\w+)/gm)].map((m) => m[1])).toEqual(['asks', 'broke', 'fresh', 'old'])
    expect(batch).toContain('The question open on its screen (its message is #1):\n| Which one?\n| - A\n| - B')
  })

  it('stays under its size: the rest is read at the next look, and none is lost', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `agent${i}`)
    const { look, asked } = open(kept(Object.fromEntries(names.map((name, i): [string, Said[]] => [name, [[-50, 'person', 'Do it'], ...Array.from({ length: 30 }, (_, j): Said => [-40 + j, 'agent', 'words '.repeat(400)]), [-i / 60, 'agent', `Done ${name}. ${'More words. '.repeat(1500)}`]]]))))
    for (let i = 0; i < 12; i++) await look(i / 2)
    for (const batch of asked) expect(tokens(batch)).toBeLessThanOrEqual(BATCH_TOKENS)
    const read = asked.flatMap((batch) => [...batch.matchAll(/^=== (\w+)/gm)].map((m) => m[1]))
    expect(read).toEqual(names)
    expect(asked.length).toBeGreaterThan(2)
  })

  it('names the page and the rules once, and the rules again when they change', async () => {
    const { look, rules, notes } = open(kept({ a: [[0, 'agent', 'One.'], [1, 'person', 'Go on'], [2, 'agent', 'Two.'], [3, 'person', 'Go on'], [4, 'agent', 'Three.'], [5, 'person', 'Go on'], [6, 'agent', 'Four.']] }))
    rules.push('Never ask me about branches')
    notes.writePage('## Shop\n- It sells (29 Dec 13:00)\n')
    expect(await look(0)).toMatch(/- Never ask me about branches[^]*The page as it stands:\n## Shop\n- It sells/)
    const second = await look(2)
    expect(second).toContain('Projects on the page: Shop')
    expect(second).not.toMatch(/Never ask|It sells/)
    rules.push('Releases go out on Mondays')
    expect(await look(4)).toContain('- Never ask me about branches\n- Releases go out on Mondays')
    think!.fresh()
    expect(await look(6)).toMatch(/Releases go out[^]*It sells/)
  })

  it('names what is open beside the agent it is for, and what was decided until its outcome is known', async () => {
    const { look, made } = open(kept({ shop: [[-9, 'person', 'Go'], [0, 'agent', 'Live tonight?'], [5, 'agent', 'I put it live behind a switch.'], [20, 'person', 'yes'], [22, 'agent', 'It is live.'], [40, 'person', 'Good'], [41, 'agent', 'Thanks.']] }))
    await look(0)
    made.push(decision({}))
    expect(await look(5)).toMatch(/already brought to the person:\n- d1, shop: Live tonight\?[^]*=== shop[^]*brought d1 for it: Live tonight\? If what is new settles that, close d1\./)
    made[0] = decision({ how: 'typed', words: 'yes' })
    const batch = await look(22)
    expect(batch).toContain('already brought to the person:\nnone')
    expect(batch).toContain('- d1, shop: Live tonight? They said: "yes". Which was it, 0 Yes, 1 After the sale?')
    // It is asked once which option that was.
    expect(await look(41)).not.toContain('Which was it')
    made[0] = decision({ how: 'typed', words: 'yes', outcome: 'It is live' })
  })

  it('tells of the same call again and again at 8 and 16 times, and starts over once someone speaks to it', async () => {
    const calls = (from: number, count: number) => Array.from({ length: count }, (_, i): Said => [from + i, 'tool', 'Bash: npm run import'])
    const { look, asked } = open(kept({ loop: [[-1, 'person', 'Import them'], ...calls(0, 20), [20, 'person', 'Stop that'], ...calls(21, 9)] }))
    const told: number[] = []
    for (let minute = 0; minute < 31; minute++) if (await look(minute)) told.push(minute)
    expect(told).toEqual([CIRCLE - 1, 2 * CIRCLE - 1, 20 + CIRCLE])
    expect(asked[0]).toContain('It made the same call 8 times of late: Bash: npm run import')
    expect(asked[0]).toContain('still at work')
  })

  it('looks a second time at what stopped half an hour ago and nobody answered, once', async () => {
    const { look, asked, made } = open(kept({
      left: [[-9, 'person', 'Move the data'], [0, 'agent', 'I go on once it is reviewed.']], open: [[-9, 'person', 'Go'], [0, 'agent', 'Live tonight?']], late: [[25, 'agent', 'Done.']],
    }))
    await look(0)
    made.push(decision({ agent: 'open' }))
    await look(25)
    expect(await look(29)).toBeUndefined()
    const batch = await look(31)
    expect(batch).toMatch(/NOT NEW\.[^]*=== left[^]*Move the data[^]*I go on once it is reviewed/)
    expect(batch).not.toMatch(/=== (open|late)/)
    await look(32)
    expect(asked).toHaveLength(3)
  })

  it('forgets one that is gone, and asks nothing of one that was closed', async () => {
    const gone = kept({ a: [[-1, 'agent', 'Bye.']] }, { a: { state: 'gone' } })
    expect(await open(gone).look(0)).toBeUndefined()
    await think!.close()
    const { look, reader } = open(kept({ a: [[-1, 'agent', 'Done.']] }, { a: { state: 'stopped' } }))
    expect(await look(0)).toContain('closed, 1 min')
    expect(reader.agents()[0]!.state).toBe('stopped')
    expect(await look(60)).toBeUndefined()
  })
})

describe('a look that fails', () => {
  it('is asked again with all of it, smaller, and the page is told again', async () => {
    const big: Said[] = Array.from({ length: 25 }, (_, i) => [-30 + i, 'agent', 'words '.repeat(250)])
    let down = 0
    const { look, asked } = open(kept(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`a${i}`, big]))), { answer: () => { if (down++ < 3) throw new Error('the session gave no reply: model'); return 'ok' } })
    await expect(look(0)).rejects.toThrow('model')
    await expect(look(1)).rejects.toThrow('model')
    await expect(look(2)).rejects.toThrow('model')
    for (let minute = 3; minute < 20; minute++) await look(minute)
    expect(asked.slice(1, 4).every((batch) => batch.includes('The page as it stands'))).toBe(true)
    expect(tokens(asked[3]!)).toBeLessThan(tokens(asked[0]!) / 4)
    expect(new Set(asked.slice(3).flatMap((batch) => [...batch.matchAll(/^=== (\w+)/gm)].map((m) => m[1]))).size).toBe(12)
  })

  it('keeps what came while it was asked for the next one', async () => {
    const of = kept({ a: [[0, 'agent', 'One.'], [1, 'person', 'And?'], [2, 'agent', 'Two.']] })
    const made = open(of, { answer: () => { made.go(START + 2 * MINUTE); return 'ok' } })
    expect(await made.look(0)).toContain('| One.')
    expect(await made.look(2)).toMatch(/THE PERSON:\n\| And\?[^]*\| Two\./)
  })
})

describe('by itself', () => {
  it('looks at most once in 30 seconds, and stops when it is closed', async () => {
    vi.useFakeTimers({ now: START })
    const { go, asked } = open(kept(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`a${i}`, [[i / 6, 'agent', 'Done.'] as Said]]))), { timed: true, now: () => Date.now() })
    for (let second = 0; second < 120; second++) { go(Date.now()); await vi.advanceTimersByTimeAsync(1000) }
    expect(asked.length).toBeGreaterThanOrEqual(3)
    expect(asked.length).toBeLessThanOrEqual(120_000 / LOOK_MS + 1)
    await think!.close()
    const before = asked.length
    go(START + 60 * MINUTE)
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(asked).toHaveLength(before)
  })

  it('waits longer after each failure', async () => {
    vi.useFakeTimers({ now: START })
    const { go, asked, logged } = open(kept({ a: [[0, 'agent', 'Done.']] }), { timed: true, now: () => Date.now(), answer: () => { throw new Error('the session gave no reply: timeout') } })
    go(Date.now())
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    // At 0, 1, 3, 7 minutes, then every 5.
    expect(asked).toHaveLength(4)
    expect(logged[0]).toBe('[chief] think: no answer (the session gave no reply: timeout), asked again')
  })

  it('goes on after a restart where it stopped reading', async () => {
    vi.useFakeTimers({ now: START + 3 * MINUTE })
    const of = kept({ a: [[-30, 'person', 'Go'], [0, 'agent', 'One.'], [2, 'person', 'And?'], [10, 'agent', 'Two.']], b: [[-3000, 'agent', 'Long ago.']], c: [[1, 'agent', 'Yes.']] })
    const first = open(of, { timed: true, now: () => Date.now() })
    first.go(Date.now())
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(first.asked).toHaveLength(1)
    await think!.close()
    expect(statSync(join(folder, 'read.json')).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(join(folder, 'read.json'), 'utf8')).read).toEqual({ c: 1 })

    vi.setSystemTime(START + 20 * MINUTE)
    const second = clock(of, Date.now())
    const asked: string[] = []
    think = openThink({
      folder, reader: second.reader, decisions: { all: () => [] } as unknown as Decisions, notes: { page: () => '', rules: () => [] } as unknown as Notes,
      session: { ask: async (text) => { asked.push(text); return { text: 'ok', tokens: 1 } }, close: async () => {} }, log: () => {},
    })
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/=== a[^]*\| Two\./)
    expect(asked[0]).not.toMatch(/=== [bc]/)
  })
})
