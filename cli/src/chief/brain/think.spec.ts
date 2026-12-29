import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefAgent, ChiefChange, ChiefMessage, Decision, Step, Trace } from '../types.js'
import type { Decisions, NewDecision } from './decisions.js'
import { tokens } from './describe.js'
import { clock, type Kept } from './kept.js'
import type { Notes } from './notes.js'
import type { Answer, Looks as Taken, Run } from './look.js'
import { SessionFailed, type Session } from './session.js'
import { BATCH_TOKENS, CHECK_MS, CIRCLE, NEWS_MS, openThink, type ThinkOptions } from './think.js'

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

const no: Answer = { asks: '', if_silent: '', bring: false, why: 'a report', question: '', options: [], pick: 0, pick_why: '', kind: 'other', spoken: '', facts: [] }
const yes: Answer = {
  ...no, asks: 'when', bring: true, why: 'a release', question: 'Put it live tonight?', options: ['Yes, tonight', 'No, after the sale'], pick: 1, pick_why: 'the sale matters more',
  kind: 'ship', spoken: 'The checkout is ready. Put it live tonight?', facts: ['Is it tested? Yes, every test passes.'],
}
const three = (n: number) => [...Array<Answer>(n).fill(yes), ...Array<Answer>(3 - n).fill(no)]
type Looks = Omit<Taken, 'runs'>

let folder: string
let think: ReturnType<typeof openThink> | undefined
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-think-')) })
afterEach(async () => { await think?.close(); think = undefined; vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }) })

/** Think over kept events. [looks]: what the looks make of an agent, by the text they were given. [answer]: what the session writes. */
function open(of: Kept, { looks = () => three(0), answer, ...more }: Partial<ThinkOptions> & {
  looks?: (text: string, signal?: AbortSignal) => Answer[] | Looks | Promise<Answer[] | Looks>
  answer?: (batch: string, write: (soFar: string) => void) => Promise<string> | string
} = {}) {
  const at = clock(of, START - 60 * MINUTE)
  const asked: string[] = []
  const looked: string[] = []
  const made: Decision[] = []
  const rules: string[] = []
  const logged: string[] = []
  /** The steps as the store has them: what is added to one is laid over it. */
  const steps: Step[] = []
  const trace: Trace = ({ id, ...more }) => {
    const step = steps.find((one) => one.id === id)
    if (step) return Object.assign(step, more).id
    steps.push({ ...more as Omit<Step, 'id' | 'at'>, id: `s${steps.length + 1}`, at: '' })
    return steps.at(-1)!.id
  }
  let page = ''
  const session: Session = {
    ask: async (text, { onText, signal } = {}) => {
      asked.push(text)
      const stopped = new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(new SessionFailed('cancelled'))))
      stopped.catch(() => {})
      return { text: await Promise.race([answer?.(text, (soFar) => onText?.(soFar)) ?? 'ok', stopped]), tokens: 1 }
    },
    close: async () => {},
  }
  const decisions = {
    all: () => made, get: (id: string) => made.find((d) => d.id === id),
    add: (d: NewDecision) => { made.push({ ...d, id: `d${made.length + 1}`, t: new Date(at.now()).toISOString(), machine: 'm', by: 'model' }); return made.at(-1)! },
    close: (id: string, how: Decision['how']) => { Object.assign(made.find((d) => d.id === id)!, { how }) },
    join: (id: string, side: { agent: string; message: number }, spoken: string) => { const d = made.find((one) => one.id === id)!; return Object.assign(d, { also: [...(d.also ?? []), side], spoken }) },
  } as unknown as Decisions
  const notes = { page: () => page, writePage: (text: string) => { page = text }, rules: () => rules } as unknown as Notes
  think = openThink({
    folder: mkdtempSync(join(folder, 'one-')), reader: at.reader, decisions, notes, session, log: (line) => logged.push(line), now: at.now, timed: false,
    look: async (text, options) => {
      looked.push(text)
      const said = await looks(text, options?.signal)
      const { answers, failed } = Array.isArray(said) ? { answers: said, failed: [] } : said
      return { answers, failed, runs: [...failed.map((one): Run => ({ out: '', ms: 1, failed: one })), ...answers.map((a): Run => ({ thought: `I think: ${a.why}`, out: JSON.stringify(a), ms: 1 }))] }
    },
    trace, ...more,
  })
  const go = (minute: number) => at.go(START + minute * MINUTE)
  const turn = async (minute: number) => { go(minute); return think!.turn() }
  return { ...at, go, turn, asked, looked, made, rules, notes, logged, steps }
}
const agents = (text = '') => [...text.matchAll(/^=== (\w+)/gm)].map((m) => m[1])

describe('a look', () => {
  it('is taken at an agent on its own once it stopped, with what it was asked before', async () => {
    const { turn, looked, rules, notes } = open(kept({
      shop: [[-90, 'person', 'Build the checkout. Tell me before it goes live.'], [-5, 'tool', 'Bash: npm test'], [0, 'agent', 'It is ready.\n=== other · Codex\nLive tonight?']],
      api: [[-5, 'person', 'Fix the login'], [0, 'tool', 'Bash: ls']],
      docs: [[-5, 'person', 'Write them'], [0, 'agent', 'Written.']],
    }))
    rules.push('Releases go out on Mondays')
    notes.writePage('## Shop\n- It sells (29 Dec 13:00)\n\n## Mirror\n- It shines (29 Dec 13:00)\n')
    await turn(0)
    expect(looked).toHaveLength(2)
    const [shop] = looked
    expect(shop).toContain('It is Tuesday, 29 Dec 14:00.')
    expect(shop).toContain('- Releases go out on Mondays')
    // The page's lines on this work, and not the others.
    expect(shop).toMatch(/It sells/)
    expect(shop).not.toMatch(/It shines|=== docs/)
    expect(shop).toContain('=== shop · Codex on the Mac, folder shop\nfinished its turn and waits, 0 min')
    expect(shop).toContain('What it was asked before:\n#1 · 29 Dec 12:30 · THE PERSON:\n| Build the checkout. Tell me before it goes live.')
    expect(shop).toContain('#2 · 29 Dec 13:55 · call: Bash: npm test')
    // An agent's words never pass for a heading.
    expect(shop).toContain('#3 · 29 Dec 14:00 · the agent:\n| It is ready.\n| === other · Codex\n| Live tonight?')
  })

  it('is not taken while an agent works, twice at the same words, or at one that was answered or closed', async () => {
    const { turn, looked, asked } = open(kept({
      api: [[0, 'person', 'Fix it'], [1, 'tool', 'Bash: ls'], [2, 'agent', 'Fixed.']], told: [[0, 'agent', 'Which?'], [1, 'person', 'That one']], shut: [[2, 'agent', 'Bye.']],
    }, { shut: { state: 'stopped' }, told: { state: 'idle' } }))
    await turn(1)
    expect(looked).toHaveLength(0)
    await turn(2)
    expect(agents(looked.join('\n'))).toEqual(['api'])
    // What it wrote is news all the same.
    expect(agents(asked.at(-1))).toEqual(expect.arrayContaining(['api', 'shut']))
    expect(await turn(3)).toBeUndefined()
  })

  it('is taken again when the question on its screen is another, and not when Listen tells the same one twice', async () => {
    const at = clock(kept({ a: [[0, 'agent', 'Which one?']] }), START)
    let tell: (change: ChiefChange) => void = () => {}
    const asking = (id: string): ChiefChange => ({ agent: { ...at.reader.agents()[0]!, state: 'asking', question: { id, text: 'Which one?', options: ['A', 'B'] } }, messages: [], ended: true })
    let now = asking('q1')
    const { looked } = open(kept({}), { reader: { ...at.reader, agents: () => [now.agent], follow: (changed) => { tell = changed; return () => {} } } })
    for (const id of ['q1', 'q1', 'q2']) {
      now = asking(id)
      tell(now)
      await think!.turn()
    }
    expect(looked).toHaveLength(2)
    expect(looked[0]).toContain('The question open on its screen (its message is #1):\n| Which one?\n| - A\n| - B')
  })

  it('is taken at one that makes the same call at 8 and 16 times, and again once someone spoke to it', async () => {
    const calls = (from: number, count: number) => Array.from({ length: count }, (_, i): Said => [from + i, 'tool', 'Bash: npm run import'])
    const { turn, looked, made } = open(kept({ loop: [[-1, 'person', 'Import them'], ...calls(0, 20), [20, 'person', 'Stop that'], ...calls(21, 9)] }), { looks: () => three(2) })
    const at: number[] = []
    for (let minute = 0; minute < 31; minute++) if ((await turn(minute))?.looks.length) at.push(minute)
    expect(at).toEqual([CIRCLE - 1, 2 * CIRCLE - 1, 20 + CIRCLE])
    expect(looked[0]).toMatch(/still at work[^]*It made the same call 8 times of late: Bash: npm run import/)
    expect(made[0]).toMatchObject({ agent: 'loop', message: CIRCLE + 1 })
  })

  it('goes on while one in circles writes on, and starts over when the agent has news', async () => {
    const calls = Array.from({ length: 12 }, (_, i): Said => [i, 'tool', 'Bash: npm run import'])
    const stopped: string[] = []
    const { go, looked } = open(kept({ loop: calls, shop: [[8, 'agent', 'Live tonight?'], [9, 'other', 'news'], [10, 'agent', 'Live tomorrow?']] }), {
      looks: (text, signal) => new Promise((done) => signal!.addEventListener('abort', () => { stopped.push(agents(text)[0]!); done([]) })),
    })
    for (let minute = 0; minute < 12; minute++) { go(minute); await new Promise(setImmediate) }
    expect(looked.map((text) => agents(text)[0])).toEqual(['loop', 'shop', 'shop'])
    expect(looked[2]).toContain('Live tomorrow?')
    expect(stopped).toEqual(['shop'])
  })

  it('is taken a second time half an hour later when nobody answered, once, and must then be of one mind', async () => {
    let says = 1
    const { turn, looked, made, asked } = open(kept({ left: [[-9, 'person', 'Move the data'], [0, 'agent', 'I go on once it is reviewed.']], done: [[0, 'agent', 'Done.'], [31, 'agent', 'More.']] }), { looks: (text) => three(text.includes('=== left') ? says : 0) })
    await turn(0)
    says = 2
    await turn(29)
    expect(looked).toHaveLength(2)
    await turn(31)
    expect(looked).toHaveLength(4)
    const second = looked.find((text, i) => i > 1 && text.includes('=== left'))!
    expect(second).toMatch(/Move the data[^]*I go on once it is reviewed\.[^]*looked at when it stopped, and left alone/)
    // Two of three are enough only for the first look, and nothing new is no news.
    expect(made).toHaveLength(0)
    expect(asked.join('\n').match(/=== left/g)).toHaveLength(1)
    await turn(60)
    expect(looked).toHaveLength(4)
  })

  it('opens what all of a second look would bring', async () => {
    let says = 0
    const { turn, made } = open(kept({ left: [[-9, 'person', 'Move the data'], [0, 'agent', 'I go on once it is reviewed.']] }), { looks: () => three(says) })
    await turn(0)
    says = 3
    await turn(31)
    expect(made).toMatchObject([{ agent: 'left', message: 2 }])
  })
})

describe('what two of three looks would bring', () => {
  const shop: Said[] = [[-9, 'person', 'Build it'], [0, 'agent', 'It is ready, every test passes. Live tonight, or after the sale?']]
  const pay: Said[] = [[-300, 'person', 'Pay with euros'], [-200, 'agent', 'Euros work.'], [-9, 'person', 'Go'], [0, 'agent', 'Live tonight, or after the sale?']]

  it('is opened in the looks\' words, whatever the session does', async () => {
    for (const answer of [() => 'shop: bring', () => 'I have opened it.', () => '', () => { throw new SessionFailed('timeout') }]) {
      const { turn, made } = open(kept({ shop }), { looks: () => three(2), answer })
      await turn(0).catch(() => {})
      expect(made).toHaveLength(1)
      expect(made[0]).toMatchObject({
        agent: 'shop', message: 2, kind: 'ship', question: yes.question, options: yes.options, spoken: yes.spoken, pick: 1, why: 'the sale matters more', facts: ['Is it tested? Yes, every test passes.'],
      })
      await think!.close()
    }
  })

  it('is told to the session with what the looks said, and one of three as news', async () => {
    const { turn, asked } = open(kept({ shop, docs: [[0, 'agent', 'Done, unless you want it shorter.']] }), { looks: (text) => three(text.includes('=== shop') ? 2 : 1) })
    await turn(0)
    expect(asked[0]).toMatch(/TO BRING\.[^]*=== shop[^]*The looks: a release \/ a release\nThe choice: Put it live tonight\? \[Yes, tonight \| No, after the sale\][^]*NEWS, one part[^]*=== docs[^]*One look of 3 would bring this: a release/)
    expect(asked[0]!.trim()).toMatch(/one line for each agent under TO BRING, such as\nshop: bring\nThen your tools\.$/)
  })

  it('is not opened for less than two', async () => {
    const { turn, made } = open(kept({ shop }), { looks: () => three(1) })
    await turn(0)
    expect(made).toHaveLength(0)
  })

  it('is one decision for two agents in one turn, when Think names the other', async () => {
    const { turn, made } = open(kept({ shop, site: shop }), { looks: () => three(3), answer: () => 'shop: same as site\nsite: same as shop' })
    await turn(0)
    expect(made).toMatchObject([{ agent: 'site', also: [{ agent: 'shop' }] }])
  })

  it('is one decision for two agents that need the same answer', async () => {
    const { turn, made } = open(kept({ shop, pay: pay.map(([m, ...rest]) => [m + 5, ...rest] as Said) }), { looks: () => three(3), answer: (batch) => (batch.includes('=== pay') ? '**pay**: same as d1' : 'shop: bring') })
    await turn(0)
    await turn(5)
    expect(made).toMatchObject([{ agent: 'shop', message: 2, also: [{ agent: 'pay', message: 4 }], spoken: `Two agents wait on this. ${yes.spoken}` }])
  })

  it('is held back only by a message the looks were not shown', async () => {
    const lead: Said[] = [[-40, 'person', 'The shop goes live after the sale, tell everyone'], [-1, 'agent', 'I will.']]
    // Its first two are older than what a look is shown.
    const long: Said[] = [[-900, 'person', 'Never before the sale ends'], [-899, 'agent', 'After the sale it is.'], [-800, 'person', 'Build it'], [-700, 'person', 'Test it'], ...shop.slice(1)]
    const cases: Array<[string, number]> = [
      ['long: settled by long #1', 0], ['long: settled by long #2', 1],
      ['shop: settled by lead #1', 0], ['- `shop`: settled by lead, #2', 0],
      // The looks saw what it was asked; it cannot settle itself; and nobody said a #9.
      ['shop: settled by shop #1', 1], ['shop: settled by shop #2', 1], ['shop: settled by lead #9', 1], ['shop: settled by nobody #1', 1], ['shop: same as d9', 1],
    ]
    for (const [line, opened] of cases) {
      const { turn, made } = open(kept(line.startsWith('long') ? { long } : { shop, lead }), { looks: (text) => three(/=== (shop|long)/.test(text) ? 3 : 0), answer: () => line })
      await turn(0)
      expect([line, made.length]).toEqual([line, opened])
      await think!.close()
    }
  })

  it('is opened at its line, while the session goes on writing', async () => {
    let during = -1
    const { turn, made } = open(kept({ shop, docs: [[0, 'agent', 'Live too?']] }), {
      looks: () => three(3),
      answer: async (_, write) => {
        write('shop: bri')
        await new Promise(setImmediate)
        expect(made).toHaveLength(0)
        write('shop: bring')
        await vi.waitFor(() => expect(made).toHaveLength(1))
        write('shop: bring\ndocs: same as d1')
        await new Promise(setImmediate)
        // d1 could still become d12.
        expect(made[0]!.also).toBeUndefined()
        during = made.length
        write('Now the page.')
        await vi.waitFor(() => expect(made[0]!.also).toHaveLength(1))
        return 'The page is written.'
      },
    })
    await turn(0)
    expect(during).toBe(1)
    expect(made).toMatchObject([{ agent: 'shop', also: [{ agent: 'docs' }] }])
  })

  it('is not opened once the person answered, or for the question they have already', async () => {
    const answered = open(kept({ shop: [...shop, [1, 'person', 'After it']] }), { looks: () => three(3), answer: () => { answered.go(1); return 'shop: bring' } })
    await answered.turn(0)
    expect(answered.made).toHaveLength(0)
    await think!.close()
    const twice = open(kept({ shop: [...shop, [15, 'tool', 'Bash: ls'], [20, 'agent', 'Still waiting for your word: live tonight?']] }), { looks: () => three(3) })
    await twice.turn(0)
    await twice.turn(20)
    expect(twice.made).toHaveLength(1)
    expect(twice.looked[1]).toContain('The person was already brought d1 for it: Put it live tonight?')
  })
})

describe('what the session is told', () => {
  it('stays under its size: the rest is told next, and none is lost', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `agent${i}`)
    const { turn, asked } = open(kept(Object.fromEntries(names.map((name, i): [string, Said[]] => [name, [[-50, 'person', 'Do it'], ...Array.from({ length: 30 }, (_, j): Said => [-40 + j, 'agent', 'words '.repeat(400)]), [-i / 60, 'agent', `Done ${name}. ${'More words. '.repeat(1500)}`]]]))))
    await turn(0)
    for (const batch of asked) expect(tokens(batch)).toBeLessThanOrEqual(BATCH_TOKENS)
    expect(asked.flatMap(agents)).toEqual(names)
    expect(asked.length).toBeGreaterThan(2)
  })

  it('has a question on a screen first, then a failure, then what is newest', async () => {
    const { turn } = open(kept({
      old: [[-9, 'agent', 'Done, old.']], fresh: [[0, 'agent', 'Done, fresh.']], broke: [[-20, 'harness', 'It stopped.']], asks: [[-30, 'agent', 'Which one?\n- A\n- B']],
    }, { broke: { state: 'failed' }, asks: { state: 'asking', question: { id: 'q', text: 'Which one?', options: ['A', 'B'] } } }))
    expect(agents((await turn(0))!.batch)).toEqual(['asks', 'broke', 'fresh', 'old'])
  })

  it('names the page and the rules once, and the rules again when they change', async () => {
    const { turn, rules, notes } = open(kept({ a: [[0, 'agent', 'One.'], [1, 'person', 'Go on'], [2, 'agent', 'Two.'], [3, 'person', 'Go on'], [4, 'agent', 'Three.'], [5, 'person', 'Go on'], [6, 'agent', 'Four.']] }))
    rules.push('Never ask me about branches')
    notes.writePage('## Shop\n- It sells (29 Dec 13:00)\n')
    expect((await turn(0))!.batch).toMatch(/- Never ask me about branches[^]*The page as it stands:\n## Shop\n- It sells/)
    const second = (await turn(2))!.batch
    expect(second).toContain('Projects on the page: Shop')
    expect(second).not.toMatch(/Never ask|It sells/)
    rules.push('Releases go out on Mondays')
    expect((await turn(4))!.batch).toContain('- Never ask me about branches\n- Releases go out on Mondays')
    think!.fresh()
    expect((await turn(6))!.batch).toMatch(/Releases go out[^]*It sells/)
  })

  it('names what is open beside the agent it is for, and what was decided until its outcome is known', async () => {
    const { turn, made } = open(kept({ shop: [[-9, 'person', 'Go'], [0, 'agent', 'Live tonight?'], [5, 'agent', 'I put it live behind a switch.'], [20, 'person', 'yes'], [22, 'agent', 'It is live.'], [40, 'person', 'Good'], [41, 'agent', 'Thanks.']] }))
    await turn(0)
    made.push(decision({}))
    expect((await turn(5))!.batch).toMatch(/already brought to the person:\n- d1, shop: Live tonight\?[^]*=== shop[^]*brought d1 for it: Live tonight\? If what is new settles that, d1 is over\./)
    made[0] = decision({ how: 'typed', words: 'yes' })
    const { batch } = (await turn(22))!
    expect(batch).toContain('already brought to the person:\nnone')
    expect(batch).toContain('- d1, shop: Live tonight? They said: "yes". Which was it, 0 Yes, 1 After the sale?')
    // It is asked once which option that was.
    expect((await turn(41))!.batch).not.toContain('Which was it')
  })

  it('is told again with all of it when the session fails, smaller, and the page with it', async () => {
    const big: Said[] = Array.from({ length: 25 }, (_, i) => [-30 + i, 'agent', 'words '.repeat(250)])
    let down = 0
    const { turn, asked } = open(kept(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`a${i}`, big]))), { answer: () => { if (down++ < 3) throw new SessionFailed('model'); return 'ok' } })
    for (const minute of [0, 1, 2]) await expect(turn(minute)).rejects.toThrow('model')
    await turn(3)
    expect(asked.slice(1, 4).every((batch) => batch.includes('The page as it stands'))).toBe(true)
    expect(tokens(asked[3]!)).toBeLessThan(tokens(asked[0]!) / 4)
    expect(new Set(asked.slice(3).flatMap(agents)).size).toBe(12)
  })

  it('keeps what came while it was told for the next turn', async () => {
    const all = open(kept({ a: [[0, 'agent', 'One.'], [1, 'person', 'And?'], [2, 'agent', 'Two.']] }), { answer: () => { all.go(2); return 'ok' } })
    expect((await all.turn(0))!.batch).toMatch(/\| One\.[^]*THE PERSON:\n\| And\?[^]*\| Two\./)
  })

  it('keeps what came while it was put together for the next turn', async () => {
    const at = clock(kept({ a: [[0, 'agent', 'One.'], [1, 'person', 'And?'], [2, 'agent', 'Two.']] }), START - MINUTE)
    let reads = 0
    // The look reads once, and what the session is told is read after it.
    const all = open(kept({}), { now: at.now, reader: { ...at.reader, read: (...args) => { if (++reads === 2) at.go(START + 2 * MINUTE); return at.reader.read(...args) } } })
    at.go(START)
    await think!.turn()
    await think!.turn()
    expect(all.asked).toHaveLength(2)
    expect(all.asked[0]).toContain('| One.')
    expect(all.asked[0]).not.toContain('| Two.')
    expect(all.asked[1]).toMatch(/THE PERSON:\n\| And\?[^]*\| Two\./)
    expect(all.looked).toHaveLength(2)
  })

  it('has nothing of one that is gone', async () => {
    expect(await open(kept({ a: [[-1, 'agent', 'Bye.']] }, { a: { state: 'gone' } })).turn(0)).toBeUndefined()
  })
})

describe('for whoever watches', () => {
  const shop: Said[] = [[-9, 'person', 'Build it'], [0, 'agent', 'It is **ready**. Every test passes. Live tonight, or after the sale? Tell me.']]
  /** The steps a step came from, back to the first. */
  const story = (steps: Step[], id: string): string[] => { const step = steps.find((one) => one.id === id)!; return [...(step.from ?? []).flatMap((one) => story(steps, one)), step.title] }

  it('each step is there, whole, and a decision goes back to the message it came from', async () => {
    const run: Run = { thought: 'Nothing else is open.', tools: [{ name: 'mcp__chief__write_page', in: '{"project":"Shop","lines":["It is ready (29 Dec 14:00)"]}', out: 'Written.', ms: 2 }], out: 'shop: bring', ms: 5, tokens: 9 }
    const { turn, steps, made, looked, asked } = open(kept({ shop }), { looks: () => [yes, no, yes], answer: () => 'shop: bring' })
    await turn(0)
    expect(made).toHaveLength(1)
    const [message, look, think, decision] = steps
    expect(message).toMatchObject({ kind: 'message', title: 'shop stopped and asks: Live tonight, or after the sale?', agent: 'shop', in: expect.stringContaining('#2 agent: It is **ready**.'), code: ['It is looked at on its own now, three times side by side.'] })
    expect(look).toMatchObject({ kind: 'look', title: 'Looked at shop: 2 of 3 would bring it', agent: 'shop', from: [message!.id], in: looked[0], prompt: 'think-look', code: ['2 of 3 would bring it, and 2 are enough: it opens, unless Think knows something no look could see.'] })
    expect(look!.runs).toHaveLength(3)
    expect(look!.runs![1]).toMatchObject({ thought: 'I think: a report', out: expect.stringContaining('"bring":false') })
    expect(think).toMatchObject({ kind: 'think', title: 'Thought about shop', from: [look!.id], in: asked[0], prompt: 'think', runs: [{ out: 'shop: bring' }], code: ['Its session is new, so it was told the page and the rules again.'] })
    expect(decision).toMatchObject({ kind: 'decision', title: 'Opened d1 for shop: Put it live tonight?', agent: 'shop', decision: 'd1', from: [look!.id, think!.id] })
    expect(decision!.code).toEqual([
      '2 of 3 looks would bring it, so it is theirs to decide.', 'Think knows nothing against it.', expect.stringMatching(/^It is said in the words of look [13]/),
      'They hear: "The checkout is ready. Put it live tonight?"', 'They can answer: Yes, tonight / No, after the sale', 'Chief would choose "No, after the sale": the sale matters more',
    ])
    expect(story(steps, decision!.id)).toEqual(expect.arrayContaining([message!.title, look!.title]))
    await think_page(run)
  })

  /** What the session's tools did is told once it says so. */
  async function think_page(run: Run) {
    await think!.close()
    const at = clock(kept({ shop }), START - 60 * MINUTE)
    const steps: Array<Parameters<Trace>[0]> = []
    think = openThink({
      folder, reader: at.reader, now: at.now, timed: false, log: () => {}, trace: (step) => `s${steps.push(step)}`,
      decisions: { all: () => [], get: () => undefined } as unknown as Decisions, notes: { page: () => '', rules: () => [] } as unknown as Notes,
      session: { ask: async () => ({ text: 'x', tokens: 1, run }), close: async () => {} } as Session, look: async () => ({ answers: [no, no, no], failed: [], runs: [] }),
    })
    at.go(START)
    await think.turn()
    expect(steps).toContainEqual(expect.objectContaining({ runs: [run] }))
    expect(steps.at(-1)).toEqual({ kind: 'page', title: 'Wrote the page: Shop', from: ['s4'], in: 'It is ready (29 Dec 14:00)' })
  }

  it('says why one is not opened, held back or put with another', async () => {
    const lead: Said[] = [[-40, 'person', 'The shop goes live after the sale, tell everyone'], [-1, 'agent', 'I will.']]
    for (const [line, title, rule] of [
      ['shop: settled by lead #1', 'Held back for shop: it is settled already', 'Held back: the person settled it, in lead #1: "The shop goes live after the sale, tell everyone"'],
      ['shop: settled by lead #7', 'Opened d1 for shop: Put it live tonight?', 'Think says lead #7 settles it, but there is no such message, so it opens.'],
      ['shop: same as d9', 'Opened d1 for shop: Put it live tonight?', 'Think says it is the same as d9, but no decision of that is open, so it opens by itself.'],
      ['', 'Opened d1 for shop: Put it live tonight?', 'Think said nothing against it.'],
    ] as const) {
      const { turn, steps } = open(kept({ shop, lead }), { looks: (text) => three(text.includes('=== shop') ? 3 : 0), answer: () => line })
      await turn(0)
      const step = steps.find((one) => one.kind === 'decision')!
      expect([line, step.title]).toEqual([line, title])
      expect(step.code).toContain(rule)
      await think!.close()
    }
  })

  it('says what became of a look nobody could take, and of one that news overtook', async () => {
    const none = open(kept({ shop }), { looks: () => ({ answers: [], failed: ['refused', 'refused', 'timeout'] }) })
    await none.turn(0)
    const looks = none.steps.filter((one) => one.kind === 'look')
    expect(looks.map((one) => one.title)).toEqual(['Looked at shop: no answer', 'Looked at shop: no answer'])
    expect(looks[0]!.code).toEqual(['One look was refused: the key is not good.', 'One look was refused: the key is not good.', 'One look took longer than a minute.', 'No look gave an answer: it is looked at again in 5 seconds.'])
    expect(looks[1]!.from).toEqual(['s1', looks[0]!.id])
    await think!.close()

    const news = open(kept({ shop: [...shop, [1, 'person', 'Tonight']] }), { looks: (_, signal) => new Promise((done) => signal!.addEventListener('abort', () => done([]))) })
    news.go(0)
    await vi.waitFor(() => expect(news.steps).toHaveLength(2))
    expect(news.steps[1]!.title).toBe('Looking at shop')
    news.go(1)
    await vi.waitFor(() => expect(news.steps[1]!.title).toBe('Stopped looking at shop'))
    expect(news.steps[1]!.code).toEqual(['The agent wrote or was spoken to in the meantime: it is looked at anew when it stops again.'])
  })

  it('says when the session gave no answer, and that it opens all the same', async () => {
    const { turn, steps } = open(kept({ shop }), { looks: () => three(3), answer: () => { throw new SessionFailed('timeout') } })
    await turn(0).catch(() => {})
    expect(steps.find((one) => one.kind === 'think')).toMatchObject({ title: 'Think gave no answer about shop', runs: [{ failed: 'timeout' }], code: expect.arrayContaining(['It is told all of this again later, and less at once.']) })
    expect(steps.find((one) => one.kind === 'decision')!.code).toContain('Think gave no answer (timeout), so it opens without.')
  })
})

describe('by itself', () => {
  const live = { timed: true, now: () => Date.now() }

  it('looks at once, brings at once, and tells the news at most every 30 seconds', async () => {
    vi.useFakeTimers({ now: START })
    const { go, asked, looked, made } = open(kept({ ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`a${i}`, [[i / 6, 'agent', 'Done.'] as Said]])), shop: [[1.1, 'agent', 'Live tonight?']] }), { ...live, looks: (text) => three(text.includes('=== shop') ? 3 : 0) })
    const opened: number[] = []
    for (let second = 0; second < 120; second++) {
      go(second / 60)
      await vi.advanceTimersByTimeAsync(1000)
      if (made.length && !opened.length) opened.push(second)
    }
    expect(looked).toHaveLength(12 + 1)
    expect(opened).toEqual([66])
    const news = asked.filter((batch) => !batch.includes('TO BRING'))
    expect(news.length).toBeGreaterThanOrEqual(3)
    expect(news.length).toBeLessThanOrEqual(120_000 / NEWS_MS + 1)
    await think!.close()
    const before = asked.length + looked.length
    go(60)
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(asked.length + looked.length).toBe(before)
  })

  it('brings it without the session when that is busy for longer than 30 seconds', async () => {
    vi.useFakeTimers({ now: START })
    const { go, made } = open(kept({ docs: [[0, 'agent', 'Done.']], shop: [[0.1, 'agent', 'Live tonight?']] }), { ...live, looks: (text) => three(text.includes('=== shop') ? 2 : 0), answer: () => new Promise(() => {}) })
    go(0)
    await vi.advanceTimersByTimeAsync(6_000)
    go(0.1)
    await vi.advanceTimersByTimeAsync(CHECK_MS - 100)
    expect(made).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(made).toMatchObject([{ agent: 'shop' }])
  })

  it('looks again when no look gave an answer, later each time', async () => {
    vi.useFakeTimers({ now: START })
    let down = 3
    const { go, looked, made, logged } = open(kept({ shop: [[0, 'agent', 'Live tonight?']] }), { ...live, looks: () => (down-- > 0 ? { answers: [], failed: ['model', 'timeout', 'model'] } : three(3)) })
    go(0)
    for (const [ms, times] of [[4_900, 1], [200, 2], [10_000, 3], [20_000, 4]]) {
      await vi.advanceTimersByTimeAsync(ms!)
      expect(looked).toHaveLength(times!)
    }
    expect(logged[0]).toBe('[chief] look: 3 of 3 gave no answer (model, timeout)')
    await vi.advanceTimersByTimeAsync(100)
    expect(made).toHaveLength(1)
  })

  it('waits longer after each failure of the session', async () => {
    vi.useFakeTimers({ now: START })
    const { go, asked, logged } = open(kept({ a: [[0, 'agent', 'Done.']] }), { ...live, answer: () => { throw new SessionFailed('timeout') } })
    go(0)
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    // At 0, 1, 3 and 7 minutes, then every 5.
    expect(asked).toHaveLength(4)
    expect(logged).toContain('[chief] think: no answer (timeout), told again later')
  })

  it('takes no news from what comes in behind, from a day ago, or from what it told before a restart', async () => {
    let tell: (change: ChiefChange) => void = () => {}
    const at = clock(kept({ far: [[-30, 'person', 'Go'], [-3, 'agent', 'Which one?']], old: [[-3000, 'agent', 'Which one?']] }), START)
    const { looked } = open(kept({}), { folder, reader: { ...at.reader, follow: (changed) => { tell = changed; return () => {} } } })
    const heard = (id: string, more: Partial<ChiefChange> = {}) => at.reader.read(id).then((messages) => { tell({ agent: at.reader.agent(id)!, messages, ended: true, ...more }); return think!.turn() })
    await heard('old')
    await heard('far', { older: true, ended: false })
    expect(looked).toHaveLength(0)
    await heard('far')
    expect(looked.flatMap(agents)).toEqual(['far'])
    await think!.close()
    const second = open(kept({}), { folder, reader: { ...at.reader, follow: (changed) => { tell = changed; return () => {} } } })
    await heard('far')
    expect(second.looked).toHaveLength(0)
  })

  it('goes on after a restart where it stopped, and brings nothing twice', async () => {
    vi.useFakeTimers({ now: START + 3 * MINUTE })
    const of = kept({ a: [[-30, 'person', 'Go'], [0, 'agent', 'One.'], [2, 'person', 'And?'], [10, 'agent', 'Two.']], b: [[-3000, 'agent', 'Long ago.']], c: [[1, 'agent', 'Yes.']] })
    const first = open(of, { ...live, folder })
    first.go(3)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(first.looked.flatMap(agents)).toEqual(['c'])
    await think!.close()
    expect(statSync(join(folder, 'read.json')).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(join(folder, 'read.json'), 'utf8')).read).toEqual({ c: 1 })

    vi.setSystemTime(START + 20 * MINUTE)
    const second = open(of, { ...live, folder, reader: clock(of, Date.now()).reader })
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(second.looked.flatMap(agents)).toEqual(['a'])
    expect(second.asked).toHaveLength(1)
    expect(second.asked[0]).toMatch(/=== a[^]*\| Two\./)
  })
})
