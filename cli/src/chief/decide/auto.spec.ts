/** What Chief answers for the person by itself, a rule at a time (devices/harness-pro/docs/decision-model.md). Made-up work only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDecisions, type Decisions } from '../brain/decisions.js'
import { FakeDevices, FakeReader, folder } from '../brain/testing/fakes.js'
import { authorOf } from '../listen/authors.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Mode } from '../types.js'
import { autoText, IN_A_ROW, inARow, openAuto, theirs, WEIGHS_MS, type Auto, WITH_MS } from './auto.js'

const NOW = Date.parse('2026-12-30T05:00:00Z')
const site = { id: 'site', machine: 'm1', machineName: 'Mac', name: 'Site', engine: 'Codex', folder: '/work', state: 'idle', last: 7, answered: 6, person: 6, personAt: '2026-12-30T04:00:00.000Z', at: '2026-12-30T04:59:00.000Z' } as ChiefAgent
/** One that Chief may take. */
const page: Decision = {
  id: 'd1-abc', t: '2026-12-30T04:59:50.000Z', kind: 'design', agent: 'site', machine: 'm1', message: 7, question: 'Topics or dates on the page?', options: ['Topics', 'Dates'], facts: [], spoken: 'The page needs an order. Topics, or dates?', pick: 0, why: '',
  by: 'own', sure: 0.55, proposed: 0,
}
const why = (d: Partial<Decision> = {}, { mode = 'auto', agent = {}, all = [] }: { mode?: Mode; agent?: Partial<ChiefAgent> | null; all?: Decision[] } = {}): string | undefined => theirs({ ...page, ...d }, { mode, agent: agent === null ? undefined : { ...site, ...agent }, all })

it('takes one that holds all five', () => expect(why()).toBeUndefined())

describe('1. the mode is Auto, it is open, nobody has answered, and its agent waits for it', () => {
  it.each<[string, Partial<Decision>, { mode?: Mode; agent?: Partial<ChiefAgent> | null }?]>([
    ['the mode is Advice', {}, { mode: 'advice' }], ['or Ask', {}, { mode: 'ask' }],
    ['they said it', { how: 'said', call: 0 }], ['they typed it', { how: 'typed', call: 1 }], ['Chief took it already', { how: 'auto', call: 0 }], ['its agent went on without it', { how: 'moved_on' }], ['they put it off', { how: 'later', until: '2026-12-30T06:00:00.000Z' }],
    ['they answered, and nobody took it', { call: 1, words: 'dates', sent: [{ agent: 'site', ok: false }] }],
    ['Chief sent it once, and nobody knows what came of that', { tried: true }], ['they put it off, and it is back: they wanted to be asked', { brought: 'them' }],
    ['its agent works', {}, { agent: { state: 'working' } }], ['or is closed', {}, { agent: { state: 'stopped' } }], ['or failed', {}, { agent: { state: 'failed' } }], ['or is gone', {}, { agent: null }],
    ['somebody wrote to it since', {}, { agent: { answered: 8 } }], ['this computer has not read that message', { message: 0 }],
  ])('not where %s', (_, d, around) => expect(why(d, around)).toEqual(expect.any(String)))
})

describe('what was settled before stands', () => {
  const before = (more: Partial<Decision> = {}): Decision[] => [{ ...page, id: 'd0-abc', t: '2026-12-30T04:00:00.000Z', message: 3, how: 'said', call: 1, words: 'dates', called: '2026-12-30T04:01:00.000Z', ...more }]
  it.each<[string, Partial<Decision>]>([
    ['they said it', {}], ['they typed it', { how: 'typed' }], ['Chief took it, and that did not settle it', { how: 'auto', call: 0, words: undefined }], ['it was asked in other words', { question: 'On the page: topics, or dates?' }],
  ])('a question that its agent asks again is theirs: %s', (_, more) => expect(why({}, { all: before(more) })).toEqual(expect.any(String)))
  it('one message has one answer of Chief\'s, however many questions two computers made of it', () => {
    expect(why({}, { all: before({ question: 'Blue or white?', options: ['Blue', 'White'], message: 7, how: 'auto', call: 0 }) })).toEqual(expect.any(String))
  })
  it('and nothing else does: another question, another agent, one that its agent went on without, or of the week before', () => {
    for (const more of [{ question: 'Blue or white?', options: ['Blue', 'White'] }, { agent: 'docs' }, { how: 'moved_on', call: undefined }, { how: undefined, call: undefined }, { t: '2026-12-20T04:00:00.000Z', called: '2026-12-20T04:01:00.000Z' }] as Array<Partial<Decision>>) {
      expect(why({}, { all: before(more) })).toBeUndefined()
    }
  })
})

describe('2. whoever picked does not find it likelier that they take none of the options', () => {
  it.each<[string, Partial<Decision>]>([['their own model finds that', { other: true }], ['recalling finds that', { by: 'm', beside: 16, sure: undefined, other: true }]])('not where %s', (_, d) => expect(why(d)).toBe('they would want something else than what is offered'))
  it.each<[string, Partial<Decision>]>([['their own model, however little sure', { sure: 0.3 }], ['their past calls', { by: 'm', beside: 16, sure: undefined }], ['the look, where nothing else is known of them', { by: 'm', sure: undefined }]])('and it may be picked by %s', (_, d) => expect(why(d)).toBeUndefined())
})

describe('3. it is what the agent itself proposes', () => {
  it.each<[string, Partial<Decision>]>([['it proposes the other', { proposed: 1 }], ['it proposes none', { proposed: -1 }], ['nobody knows what it proposes', { proposed: undefined }], ['their model would take the other', { pick: 1 }]])('not where %s', (_, d) => expect(why(d)).toEqual(expect.any(String)))
})

describe('4. it can be taken back, and is a question to them alone', () => {
  it.each<[string, Partial<Decision>]>([
    ['it goes out', { kind: 'ship' }], ['it costs', { kind: 'spend' }], ['it deletes', { kind: 'delete' }], ['it lets somebody in', { kind: 'access' }],
    ['the question has a word of that', { question: 'Delete the old page first?' }], ['an option has', { options: ['Topics', 'Topics, and send it to everyone'] }], ['the option that it would not take has', { options: ['Topics', 'Delete the page'] }], ['they hear one', { spoken: 'The page needs an order. Topics, or publish it as it is?' }],
    ['the model says so', { final: true }], ['in Vietnamese', { question: 'Xoá trang cũ trước nhé?', options: ['Có', 'Không'] }],
    ['it is a permission prompt, or another form on its screen', { screen: 'q1' }], ['two agents wait for it', { also: [{ agent: 'docs', message: 3 }] }], ['it is an idea of Chief\'s own', { order: 'Do it.' }], ['there is one option', { options: ['Topics'] }],
  ])('not where %s', (_, d) => expect(why(d)).toEqual(expect.any(String)))
  // What Chief sends for them only at a second yes (brain/lasting.ts) goes with none here.
  it.each(['Put the guide online?', 'Make the page public?', 'Open it to everyone tonight?', 'Give Mia the key?', 'Let the customers know?', 'Get rid of the old shots?'])('nor "%s"', (question) => {
    expect(why({ question, spoken: question, options: ['Yes', 'No'] })).toEqual(expect.any(String))
  })
})

describe('5. three in a row for one agent, and the next is theirs', () => {
  const took = (n: number, more: Partial<Decision> = {}): Decision[] => Array.from({ length: n }, (_, i) => ({ ...page, id: `a${i}`, message: i + 1, question: `Which way for part ${i}?`, how: 'auto', call: 0, called: `2026-12-30T04:3${i}:00.000Z`, ...more }))
  it('counted from their own last word to it', () => {
    expect([0, 1, 2, 3, 4].map((n) => why({}, { all: took(n) }) === undefined)).toEqual([true, true, true, false, false])
    // They wrote to it after the first two.
    expect(why({}, { all: took(3), agent: { personAt: '2026-12-30T04:31:30.000Z' } })).toBeUndefined()
    expect(inARow(site, took(3, { agent: 'docs' }))).toBe(0)
    // What they decided themselves in between is a word of theirs to it, and has its time there; that decision is none of Chief's.
    expect(inARow(site, took(3, { how: 'said' }))).toBe(0)
  })
})

it('what its agent gets says whose answer it is and who gave it, and no reader takes it for the person\'s', () => {
  const text = autoText(page, 0)
  expect(text).toBe('Topics\n\nMy answer to "The page needs an order. Topics, or dates?", given for me by Chief.')
  expect(authorOf(text)).toEqual({ from: 'other', text })
  // What they said to Chief themselves is theirs, as ever.
  expect(authorOf('Topics\n\nThat is my answer to "The page needs an order. Topics, or dates?"')?.from).toBe('person')
})

describe('taking it', () => {
  let at: string, reader: FakeReader, devices: FakeDevices, decisions: Decisions, auto: Auto, agent: ChiefAgent, mode: Mode, isTalking: boolean, isHere: boolean, isSmall: boolean, waits: () => boolean, picking: Map<string, boolean>
  /** The agent that they are talking with themselves. */
  let withThem: string | undefined
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(1) }
  const { id: _, t: __, by: ___, machine: ____, ...bare } = page
  const start = async (): Promise<void> => {
    decisions = await openDecisions({ book: new Book(at), reader, model: 'm', log: () => {}, weighs: (d) => auto?.weighs(d) ?? 0 })
    auto = openAuto({ reader, decisions, devices, modes: { get: () => mode }, isHere: () => isHere, isTalking: () => isTalking, isWith: (one) => one === withThem, picking: (id) => picking.get(id), still: async () => waits(), small: async () => isSmall, trace: () => 's1', log: () => {} })
  }
  /** Chief ends and begins again, with what it had written. */
  const again = async (): Promise<void> => { await auto.close(); decisions.stop(); await start() }
  /** One that opened, and what its own model picks a moment later. */
  const opens = (more: Partial<Decision> = {}, picks: Partial<Decision> | null = {}): Decision => {
    const d = decisions.add({ ...bare, agent: agent.id, message: reader.write(agent, 'agent', 'Topics or dates?').n, by: 'm', sure: undefined, proposed: undefined, ...more } as Parameters<Decisions['add']>[0])
    return picks ? decisions.better(d.id, { pick: 0, proposed: 0, by: 'own', sure: 0.55, ...picks })! : d
  }
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW })
    reader = new FakeReader()
    devices = new FakeDevices()
    agent = reader.add('Site')
    ;[mode, isTalking, isHere, isSmall, waits] = ['auto', false, true, true, () => true]
    picking = new Map()
    withThem = undefined
    at = folder()
    await start()
  })
  afterEach(async () => { await auto.close(); decisions.stop(); vi.useRealTimers() })

  it('sends its option once, and it waits for them no more; it is no call of theirs', async () => {
    const d = opens()
    auto.look(); auto.look(d.id); auto.look()
    await settle()
    expect(devices.sends).toEqual([{ agentId: agent.id, text: autoText(d, 0) }])
    expect(decisions.get(d.id)).toMatchObject({ how: 'auto', call: 0, sent: [{ agent: agent.id, ok: true }], called: expect.any(String) })
    expect(decisions.get(d.id)).not.toHaveProperty('words')
    expect(decisions.open()).toEqual([])
    auto.look()
    await settle()
    expect(devices.sends).toHaveLength(1)
  })
  it('three questions of one agent, and the fourth is theirs, until they have said something to it themselves', async () => {
    let part = 0
    const asks = async (): Promise<string | undefined> => { const d = opens({ question: `Which way for part ${++part}?` }); auto.look(d.id); await settle(); await vi.advanceTimersByTimeAsync(60_000); return decisions.get(d.id)!.how }
    expect([await asks(), await asks(), await asks(), await asks()]).toEqual(['auto', 'auto', 'auto', undefined])
    expect(devices.sends).toHaveLength(IN_A_ROW)
    // Their word to it is a message of theirs, and what comes after that is Chief's again.
    reader.write(agent, 'person', 'Dates, and go on.')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await asks()).toBe('auto')
  })
  it('not while they talk with Chief, and then once that is over', async () => {
    isTalking = true
    opens()
    auto.look()
    await settle()
    expect(devices.sends).toEqual([])
    isTalking = false
    auto.look()
    await settle()
    expect(devices.sends).toHaveLength(1)
  })
  it('not what the agent asks that they are talking with themselves; once they have turned to something else it goes', async () => {
    withThem = agent.id
    const d = opens()
    auto.look(); await vi.advanceTimersByTimeAsync(WEIGHS_MS); auto.look(); await settle()
    // The row is there for them, as in Advice.
    expect([devices.sends, decisions.open().map((one) => one.id)]).toEqual([[], [d.id]])
    withThem = undefined
    auto.look(); await settle(); auto.look(); await settle()
    expect(devices.sends).toEqual([{ agentId: agent.id, text: autoText(d, 0) }])
  })
  it('nor longer than ten minutes', async () => {
    withThem = agent.id
    const d = opens()
    vi.setSystemTime(Date.parse(d.t) + WITH_MS - 1)
    auto.look(); await Promise.resolve()
    expect(devices.sends).toEqual([])
    vi.setSystemTime(Date.parse(d.t) + WITH_MS)
    auto.look(); await settle()
    expect(devices.sends).toHaveLength(1)
  })
  it('nor what they begin to talk with while it is being asked whether its agent waits', async () => {
    const d = opens()
    waits = () => { withThem = agent.id; return true }
    auto.look(); await settle()
    expect([devices.sends, decisions.get(d.id)!.how]).toEqual([[], undefined])
    // Or while the other computers are asked.
    withThem = undefined; waits = () => true
    devices.take = async () => { withThem = agent.id; return true }
    auto.look(); await settle()
    expect(devices.sends).toEqual([])
  })
  it('and another agent has its answer meanwhile', async () => {
    withThem = reader.add('Docs').id
    opens()
    auto.look(); await settle()
    expect(devices.sends).toHaveLength(1)
  })
  it('as its agent comes to rest, where their model had picked before that', async () => {
    const d = opens()
    reader.change(agent, { state: 'working' })
    auto.look(d.id); await settle()
    expect(devices.sends).toEqual([])
    reader.change(agent, { state: 'idle' }); await settle()
    expect(devices.sends).toHaveLength(1)
    // And no more once Chief is over.
    const next = opens({ question: 'Red or blue for the button?' })
    reader.change(agent, { state: 'working' })
    await auto.close()
    reader.change(agent, { state: 'idle' }); await settle()
    expect([devices.sends.length, decisions.get(next.id)!.how]).toEqual([1, undefined])
  })
  it('nor what is being put to them, or answered', async () => {
    const d = opens()
    decisions.put(d.id)
    auto.look()
    await settle()
    expect(devices.sends).toEqual([])
    decisions.put()
    const release = decisions.answering(d.id)
    auto.look()
    await settle()
    expect(devices.sends).toEqual([])
    release()
  })
  it('nor at a computer that does not think, nor where its agent waits no more, nor what was answered at another computer', async () => {
    const d = opens()
    isHere = false; auto.look(); await settle()
    isHere = true; waits = () => false; auto.look(); await settle()
    waits = () => true; devices.take = async () => false; auto.look(); await settle()
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it('what the model does not call a small thing is theirs from then on, at once and on every computer', async () => {
    isSmall = false
    const d = opens()
    auto.look(); await settle()
    expect([devices.sends, decisions.get(d.id)!.final, decisions.open().map((one) => one.id)]).toEqual([[], true, [d.id]])
    isSmall = true
    auto.look(); await settle()
    expect(devices.sends).toEqual([])
  })
  it('what changed while it was asked whether its agent waits counts: right before the words go all of it is held once more', async () => {
    const d = opens()
    waits = () => { mode = 'advice'; return true }
    auto.look(); await settle()
    mode = 'auto'; waits = () => true
    devices.take = async () => { reader.write(agent, 'person', 'dates'); return true }
    auto.look(); await settle()
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)!.how).not.toBe('auto')
  })
  it.each([['did not take', { ok: false, reason: 'no window' }], ['may have taken, which nobody knows', { ok: false, unknown: true as const }]])('one that its agent %s is theirs, and is not sent again by itself, after a restart neither', async (_, answer) => {
    devices.taking = async () => answer
    const d = opens()
    auto.look(); await settle(); auto.look(); await settle()
    expect(devices.sends).toHaveLength(1)
    await again()
    auto.look(); await settle()
    expect(devices.sends).toHaveLength(1)
    expect(decisions.open().map((one) => one.id)).toEqual([d.id])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it('is on record before the words go, so that Chief may end at any moment and sends nothing twice', async () => {
    const d = opens()
    let onRecord: Decision | undefined
    devices.taking = () => { onRecord = decisions.get(d.id); return new Promise(() => {}) }
    auto.look(); await settle()
    expect(onRecord).toMatchObject({ tried: true })
    expect(onRecord!.how).toBeUndefined()
    // It ended there: the next one knows.
    auto = { ...auto, close: async () => {} }
    await again()
    devices.taking = async () => ({ ok: true })
    auto.look(); await settle()
    expect(devices.sends).toHaveLength(1)
    expect(decisions.open().map((one) => one.id)).toEqual([d.id])
  })
  it('asks the other computers as for words of its own, and those go only while its agent rests', async () => {
    const asked: unknown[] = []
    devices.take = async (...of) => { asked.push(of); return true }
    const d = opens()
    auto.look(); await settle()
    expect(asked).toEqual([[d.id, true]])
    expect(devices.resting).toEqual([true])
  })
  it('of two that two computers opened on one message answers one', async () => {
    const d = opens(), other = decisions.add({ ...bare, agent: agent.id, message: d.message, by: 'm', sure: undefined, proposed: undefined } as unknown as Parameters<Decisions['add']>[0])
    decisions.better(other.id, { pick: 0, proposed: 0, by: 'own', sure: 0.55 })
    auto.look(); await settle(); await settle()
    expect(devices.sends).toHaveLength(1)
  })

  describe('while Chief\'s pick is being made', () => {
    /** All that were asked for one have picked, or failed. */
    const over = async (id: string): Promise<void> => { picking.set(id, false); decisions.weighed(); auto.look(id); await settle() }
    it('nothing goes at the first of two picks: their own model takes the other seconds later, and it is theirs', async () => {
      const d = opens({}, null)
      picking.set(d.id, true)
      decisions.better(d.id, { proposed: 0, pick: 0, beside: 16 })
      auto.look(d.id); await settle(); await vi.advanceTimersByTimeAsync(3_000)
      expect([devices.sends, decisions.open()]).toEqual([[], []])
      decisions.better(d.id, { pick: 1, by: 'own', sure: 0.6, beside: undefined })
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
      await over(d.id)
      expect(devices.sends).toEqual([])
    })
    it('where they have no model of their own, or it says nothing in its time, it goes by what recalling picked', async () => {
      const d = opens({}, null)
      picking.set(d.id, true)
      decisions.better(d.id, { proposed: 0, pick: 0, beside: 16 })
      auto.look(d.id); await settle()
      expect(devices.sends).toEqual([])
      await over(d.id)
      expect(decisions.get(d.id)).toMatchObject({ how: 'auto', call: 0, by: 'm', beside: 16 })
    })
    it.each<[string, Partial<Decision>]>([['recalling picks another', { proposed: 0, pick: 1, beside: 16 }], ['nobody knows what its agent proposes', {}], ['they would want something else', { proposed: 0, pick: 0, beside: 16, other: true }]])('where %s it is there at once as that is over', async (_, more) => {
      const d = opens({}, null)
      picking.set(d.id, true)
      decisions.better(d.id, more)
      expect(decisions.open()).toEqual([])
      await over(d.id)
      expect([decisions.open().map((one) => one.id), devices.sends]).toEqual([[d.id], []])
    })
  })

  describe('while it is weighed', () => {
    it('it waits for nobody: the light does not go on for what is taken seconds later', async () => {
      const told: number[] = []
      decisions.follow((open) => told.push(open.length))
      const d = opens({}, null)
      expect(decisions.open()).toEqual([])
      decisions.better(d.id, { pick: 0, proposed: 0, by: 'own', sure: 0.55 })
      auto.look(d.id); await settle()
      expect([decisions.get(d.id)!.how, told.filter((n) => n > 0)]).toEqual(['auto', []])
    })
    it('nor while it is on its way; and where its agent does not take it, it is there', async () => {
      const told: string[][] = []
      let ends: (is: { ok: boolean; reason?: string }) => void = () => {}
      decisions.follow((open) => told.push(open.map((one) => one.id)))
      devices.taking = () => new Promise((done) => { ends = done })
      const d = opens()
      auto.look(d.id); await settle(); await vi.advanceTimersByTimeAsync(WEIGHS_MS + 2_000)
      const meanwhile = [decisions.get(d.id)!.tried, decisions.open().length, told.length]
      ends({ ok: false, reason: 'no window' }); await settle()
      expect([meanwhile, decisions.open().map((one) => one.id), told]).toEqual([[true, 0, 0], [d.id], [[d.id]]])
    })
    it('and is there as soon as it is known to be theirs, or after so many seconds with no word of that model', async () => {
      const d = opens({}, null)
      expect(decisions.open()).toEqual([])
      decisions.better(d.id, { pick: 0, proposed: 1, by: 'own', sure: 0.55 })
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
      agent = reader.add('Shop')
      const late = opens({}, null), told: string[][] = []
      decisions.follow((open) => told.push(open.map((one) => one.id)))
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
      await vi.advanceTimersByTimeAsync(WEIGHS_MS + 10)
      expect(told.at(-1)).toEqual([d.id, late.id])
    })
    it('what the model does not call small is there as soon as it says so', async () => {
      isSmall = false
      const d = opens()
      expect(decisions.open()).toEqual([])
      auto.look(d.id); await settle()
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
    })
    it('what it never takes, what its agent proposes none of, a fourth in a row, and all in another mode are there at once', async () => {
      const final = opens({ kind: 'delete' }, null)
      expect(decisions.open().map((one) => one.id)).toEqual([final.id])
      agent = reader.add('Docs')
      const none = opens({}, null)
      expect(decisions.open()).toHaveLength(1)
      decisions.better(none.id, { proposed: -1 })
      expect(decisions.open().map((one) => one.id)).toContain(none.id)
      agent = reader.add('Yard')
      for (let part = 0; part < IN_A_ROW; part++) { const d = opens({ question: `Which way for part ${part}?` }); auto.look(d.id); await settle(); await vi.advanceTimersByTimeAsync(60_000) }
      const fourth = opens({ question: 'Which way for the last part?' }, null)
      expect(decisions.open().map((one) => one.id)).toContain(fourth.id)
      mode = 'advice'
      agent = reader.add('Shop')
      const asked = opens({}, null)
      expect(decisions.open().map((one) => one.id)).toContain(asked.id)
    })
  })
})
