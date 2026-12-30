/** What Chief answers for the person by itself, a rule at a time (devices/harness-pro/docs/decision-model.md). Made-up work only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDecisions, type Decisions } from '../brain/decisions.js'
import { FakeDevices, FakeReader, folder } from '../brain/testing/fakes.js'
import { authorOf } from '../listen/authors.js'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision, Mode } from '../types.js'
import { autoText, IN_A_ROW, inARow, openAuto, theirs, WEIGHS_MS, type Auto } from './auto.js'

const NOW = Date.parse('2026-12-30T05:00:00Z')
const site = { id: 'site', machine: 'm1', machineName: 'Mac', name: 'Site', engine: 'Codex', folder: '/work', state: 'idle', last: 7, answered: 6, person: 6, personAt: '2026-12-30T04:00:00.000Z', at: '2026-12-30T04:59:00.000Z' } as ChiefAgent
/** One that Chief may take. */
const page: Decision = {
  id: 'd1-abc', t: '2026-12-30T04:59:50.000Z', kind: 'design', agent: 'site', machine: 'm1', message: 7, question: 'Topics or dates on the page?', options: ['Topics', 'Dates'], facts: [], spoken: 'The page needs an order. Topics, or dates?', pick: 0, why: '',
  by: 'own', sure: 0.95, enough: true, proposed: 0,
}
const why = (d: Partial<Decision> = {}, { mode = 'auto', agent = {}, all = [] }: { mode?: Mode; agent?: Partial<ChiefAgent> | null; all?: Decision[] } = {}): string | undefined => theirs({ ...page, ...d }, { mode, agent: agent === null ? undefined : { ...site, ...agent }, all })

it('takes one that holds all five', () => expect(why()).toBeUndefined())

describe('1. the mode is Auto, it is open, nobody has answered, and its agent waits for it', () => {
  it.each<[string, Partial<Decision>, { mode?: Mode; agent?: Partial<ChiefAgent> | null }?]>([
    ['the mode is Advice', {}, { mode: 'advice' }], ['or Ask', {}, { mode: 'ask' }],
    ['they said it', { how: 'said', call: 0 }], ['they typed it', { how: 'typed', call: 1 }], ['Chief took it already', { how: 'auto', call: 0 }], ['its agent went on without it', { how: 'moved_on' }], ['they put it off', { how: 'later', until: '2026-12-30T06:00:00.000Z' }],
    ['they answered, and nobody took it', { call: 1, words: 'dates', sent: [{ agent: 'site', ok: false }] }],
    ['its agent works', {}, { agent: { state: 'working' } }], ['or is closed', {}, { agent: { state: 'stopped' } }], ['or failed', {}, { agent: { state: 'failed' } }], ['or is gone', {}, { agent: null }],
    ['somebody wrote to it since', {}, { agent: { answered: 8 } }], ['this computer has not read that message', { message: 0 }],
  ])('not where %s', (_, d, around) => expect(why(d, around)).toEqual(expect.any(String)))
})

describe('2. their own model picked, and is as sure as it has to be', () => {
  it.each<[string, Partial<Decision>]>([['another picked', { by: 'm' }], ['it is less sure', { enough: undefined }], ['another picked, whatever else it says', { by: 'm', enough: true, sure: 1 }], ['their past calls picked', { by: 'm', beside: 16, enough: undefined }]])('not where %s', (_, d) => expect(why(d)).toEqual(expect.any(String)))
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
})

describe('5. three in a row for one agent, and the next is theirs', () => {
  const took = (n: number, more: Partial<Decision> = {}): Decision[] => Array.from({ length: n }, (_, i) => ({ ...page, id: `a${i}`, how: 'auto', call: 0, called: `2026-12-30T04:3${i}:00.000Z`, ...more }))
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
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, auto: Auto, agent: ChiefAgent, mode: Mode, isTalking: boolean, isHere: boolean, isSmall: boolean, waits: () => boolean
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(1) }
  const { id: _, t: __, by: ___, machine: ____, ...bare } = page
  /** One that opened, and what its own model picks a moment later. */
  const opens = (more: Partial<Decision> = {}, picks: Partial<Decision> | null = {}): Decision => {
    const d = decisions.add({ ...bare, agent: agent.id, message: reader.write(agent, 'agent', 'Topics or dates?').n, by: 'm', enough: undefined, sure: undefined, proposed: undefined, ...more } as Parameters<Decisions['add']>[0])
    return picks ? decisions.better(d.id, { pick: 0, proposed: 0, by: 'own', sure: 0.95, enough: true, ...picks })! : d
  }
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW })
    reader = new FakeReader()
    devices = new FakeDevices()
    agent = reader.add('Site')
    ;[mode, isTalking, isHere, isSmall, waits] = ['auto', false, true, true, () => true]
    decisions = await openDecisions({ book: new Book(folder()), reader, model: 'm', log: () => {}, weighs: (d) => auto?.weighs(d) ?? 0 })
    auto = openAuto({ reader, decisions, devices, modes: { get: () => mode }, isHere: () => isHere, isTalking: () => isTalking, still: async () => waits(), small: async () => isSmall, trace: () => 's1', log: () => {} })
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
    const asks = async (): Promise<string | undefined> => { const d = opens(); auto.look(d.id); await settle(); await vi.advanceTimersByTimeAsync(60_000); return decisions.get(d.id)!.how }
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
  it('one that its agent did not take is theirs, and is not sent again by itself', async () => {
    devices.taking = async () => ({ ok: false, reason: 'no window' })
    const d = opens()
    auto.look(); await settle(); auto.look(); await settle()
    expect(devices.sends).toHaveLength(1)
    expect(decisions.open().map((one) => one.id)).toEqual([d.id])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })

  describe('while it is weighed', () => {
    /** Their model was sure enough of one before. */
    const before = async (): Promise<void> => { opens(); auto.look(); await settle(); agent = reader.add('Docs') }
    it('it waits for nobody: the light does not go on for what is taken seconds later', async () => {
      await before()
      const told: number[] = []
      decisions.follow((open) => told.push(open.length))
      const d = opens({}, null)
      expect(decisions.open()).toEqual([])
      decisions.better(d.id, { pick: 0, proposed: 0, by: 'own', sure: 0.95, enough: true })
      auto.look(d.id); await settle()
      expect([decisions.get(d.id)!.how, told.filter((n) => n > 0)]).toEqual(['auto', []])
    })
    it('and is there as soon as it is known to be theirs, or after so many seconds with no word of that model', async () => {
      await before()
      const d = opens({}, null)
      expect(decisions.open()).toEqual([])
      decisions.better(d.id, { pick: 0, proposed: 1, by: 'own', sure: 0.95, enough: true })
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
      agent = reader.add('Shop')
      const late = opens({}, null), told: string[][] = []
      decisions.follow((open) => told.push(open.map((one) => one.id)))
      expect(decisions.open().map((one) => one.id)).toEqual([d.id])
      await vi.advanceTimersByTimeAsync(WEIGHS_MS + 10)
      expect(told.at(-1)).toEqual([d.id, late.id])
    })
    it('what it never takes, and all in another mode or where their model was never sure enough, is there at once', async () => {
      const first = opens({}, null)
      expect(decisions.open().map((one) => one.id)).toEqual([first.id])
      decisions.better(first.id, { pick: 0, proposed: 0, by: 'own', sure: 0.95, enough: true })
      auto.look(); await settle()
      agent = reader.add('Docs')
      const final = opens({ kind: 'delete' }, null)
      expect(decisions.open().map((one) => one.id)).toEqual([final.id])
      mode = 'advice'
      agent = reader.add('Shop')
      const asked = opens({}, null)
      expect(decisions.open().map((one) => one.id)).toContain(asked.id)
    })
  })
})
