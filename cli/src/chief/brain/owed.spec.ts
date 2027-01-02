/** What Chief asked an agent for them is owed to them: the answer is said by itself as soon as it is there, whatever went to that agent since. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'
import type { Reading } from './reads.js'

let given: string[] = [], logged: string[] = [], steps: Array<{ kind?: string; began?: string; code?: string[] }> = [], at = ''
/** So long it takes to read what an agent wrote. */
let readsMs = 0
/** What the model makes of that, where each agent has its own. */
let reads_: ((text: string) => string | undefined) | undefined
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, falcon: ChiefAgent, harbor: ChiefAgent, says: string, does: (() => Promise<unknown>) | undefined, wrote: string | undefined, delivery: ReturnType<typeof openDelivery>
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 14, 0) })
  const book = new Book(at = folder())
  reader = new FakeReader(); devices = new FakeDevices(); says = ''; does = undefined; wrote = reads_ = undefined; given = []; readsMs = 0; logged = []; steps = []
  falcon = reader.add('Falcon'); harbor = reader.add('Harbor')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  await open(book)
})
/** [whom]: the judge of whom they speak to. [reads]: the reader of their answers. */
const open = async (book: Book, whom?: () => Promise<number>, reads?: () => Promise<Reading | undefined>): Promise<void> => {
  talk = openTalk({
    ...(whom && { whom }), ...(reads && { reads }), book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: (line) => { logged.push(line) }, trace: ((step: { kind?: string; began?: string; code?: string[] }) => { steps.push(step); return `s${steps.length}` }) as never,
    session: { ask: async (text) => { given.push(text); const doing = does; does = undefined; await doing?.(); return { text: written(says, text), tokens: 1 } }, close: async () => {} },
    report: async ({ text }) => { if (readsMs) await new Promise((done) => setTimeout(done, readsMs)); return { text: reads_?.(text) ?? wrote ?? '{"done":"no","said":""}', ms: 1 } },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
}
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
let voices = 0
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const clips = (from: number): string => devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] ?/g, '')).join(' | ')
/** Each clip came to its end. */
const heardAll = async (): Promise<void> => { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(50) }
const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `o${++voices}`, text } }); await pass(1_000); return clips(from) }
/** They ask what only Falcon knows, and it is asked. */
const asks = async (question: string, first: string): Promise<void> => {
  says = `${first}<offer to="Falcon">${question}</offer>`
  await say(question)
  expect(devices.sends.at(-1)?.text.split('\n')[0]).toBe(question)
  reader.write(falcon, 'person', devices.sends.at(-1)!.text, { state: 'working' })
}
const answers = (text: string): void => { reader.write(falcon, 'agent', text, { state: 'idle' }) }
const over = async (by: 'silence' | 'tap' = 'silence'): Promise<void> => { talk.line({ over: by } as Parameters<Talk['line']>[0]); await pass(10) }

const ROWS = [
  { question: 'How many pages does Falcon have?', first: "Falcon hasn't said how many.", answer: 'It has 40 pages.', said: 'Falcon says: It has 40 pages.', what: 'What did Falcon say?', order: 'Tell Falcon to print it in blue.', message: 'Print it in blue.' },
  { question: 'Falcon có bao nhiêu trang?', first: 'Falcon chưa nói có bao nhiêu.', answer: 'Có 40 trang tất cả.', said: 'Falcon báo: Có 40 trang tất cả.', what: 'Falcon nói gì?', order: 'Bảo Falcon in màu xanh.', message: 'In màu xanh.' },
]
describe('the answer to what Chief asked for them', () => {
  it.each(ROWS)('is said in the same talk, once Chief is through and nobody speaks: "$question"', async ({ question, first, answer, said }) => {
    await asks(question, first)
    const from = devices.clips.length
    answers(answer); await pass(2_000)
    // Chief still says that it asks.
    expect(clips(from)).toBe('')
    await heardAll(); await pass(3_100)
    expect(clips(from)).toBe(said)
    await heardAll(); await pass(5 * 60_000)
    expect(clips(from)).toBe(said)
  })
  // It was told 18 to 20 s after the agent was done: the microphone is open behind each clip, and that was taken for their speaking (2027-01-01).
  it.each(ROWS)('is said while the microphone is open and nobody has spoken for three seconds: "$question"', async ({ question, first, answer, said }) => {
    await asks(question, first); await heardAll(); answers(answer)
    const from = devices.clips.length
    talk.line({ speaking: true }); await pass(2_900)
    expect(clips(from)).toBe('')
    await pass(200)
    expect(clips(from)).toBe(said)
    await heardAll(); talk.line({ speaking: true }); await pass(30_000)
    expect(clips(from)).toBe(said)
  })
  it('at once where it has been open for longer as the agent answers', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length
    talk.line({ speaking: true }); await pass(8_000); answers(ROWS[0].answer); await pass(1_000)
    expect(clips(from)).toBe(ROWS[0].said)
  })
  it.each(ROWS)('not into their words: "$question"', async ({ question, first, answer, said }) => {
    await asks(question, first); await heardAll()
    const from = devices.clips.length, isEn = question.startsWith('How'), begins = isEn ? 'The roses' : 'Hoa hồng', all = isEn ? 'The roses are nice this year.' : 'Hoa hồng năm nay đẹp quá.'
    talk.line({ speaking: true }); await pass(1_000); answers(answer)
    talk.line({ perhaps: { id: 'p1', text: begins, silentMs: 450 } }); await pass(300)
    // They go on: two seconds from there.
    talk.line({ speaking: true }); await pass(1_800)
    expect(clips(from)).toBe('')
    says = isEn ? 'All right.' : 'Ừ, đẹp thật.'
    await say(all); await heardAll(); await pass(3_100)
    expect(clips(from)).toContain(said)
  })
  // The Pro holds a clip that comes as they begin, and drops it at their words.
  it.each([['before a sound of it was made', 0], ['as it had just begun', 200]])('once more, behind their words, and not a third time: one that they spoke over, %s', async (_, heard) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    const from = devices.clips.length, cut = async (): Promise<void> => {
      const { id, text } = devices.clips.at(-1)!
      expect(text).toContain('It has 40 pages.')
      if (heard) { talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(heard) }
      talk.line({ said: { id, ok: false } })
    }
    says = 'All right.'
    await cut(); await say('The roses are nice this year.'); await heardAll(); talk.line({ speaking: true }); await pass(3_100)
    await cut()
    for (const words of ['The tulips are late.', 'The lilies are late too.']) { await say(words); await heardAll(); talk.line({ speaking: true }); await pass(3_100) }
    const all = ['All right.', 'Falcon says: It has 40 pages.', 'All right.', 'All right.'].join(' | ')
    expect(clips(from)).toBe(all)
    // Nor does a talk begin with it.
    await over(); await pass(10 * 60_000)
    expect(clips(from)).toBe(all)
    talk.line({ touch: 'talk' }); says = 'I do not know.'
    expect(await say('What did Falcon say?')).toContain('40 pages')
  })
  // One small word as it began, and the answer that Chief had fetched for them was never heard (2027-01-01).
  it.each(['Mm.', 'Okay.', 'Yes?', 'And?', 'So?', 'What?', 'Sorry?', 'Hm?', 'Go on.', 'Sorry, what did it say?', 'What did it say?', 'What did you say?', 'Say that again.'].flatMap((words) => [[words, 0], [words, 600]] as const))('is heard where "%s" fell %d ms after it began', async (words, ms) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    const from = devices.clips.length
    const { id } = devices.clips.at(-1)!
    if (ms) { talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(ms) }
    talk.line({ said: { id, ok: false } }); says = 'All right.'
    await say(words); await heardAll(); talk.line({ speaking: true }); await pass(10_000); await heardAll(); await pass(10_000)
    expect(clips(from).split('40 pages').length - 1).toBe(1)
  })
  it.each(['Not now.', 'Not now, please.', 'Later.', 'Maybe later.', 'Tell me later.', 'Tell me that later.', 'Stop.', 'Stop it.', 'No.', 'Never mind.', 'Enough.', 'Để sau.', 'Dừng.'])('"%s" over its beginning is a no: it does not come again by itself, and is there as they ask', async (words) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } }); says = ''
    const from = devices.clips.length, first = words.split(' ')[0]!
    talk.line({ perhaps: { id: 'no', text: first } } as Parameters<Talk['line']>[0]); await pass(300)
    talk.line({ perhaps: { id: 'no', text: words } } as Parameters<Talk['line']>[0]); talk.line({ heard: { id: 'no', text: words } }); await pass(300)
    talk.line({ speaking: true }); await pass(20_000); await over(); await pass(10 * 60_000)
    expect(clips(from)).not.toContain('40 pages')
    talk.line({ touch: 'talk' })
    expect(await say('What did Falcon say?')).toContain('40 pages')
  })
  it.each(['No, what did it say?', 'Not now? What did it say?', 'It opens at five.', 'Wait.'])('but "%s" is none', async (words) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } }); says = ''
    const from = devices.clips.length
    talk.line({ heard: { id: 'small', text: words } }); await pass(300); if (devices.clips.length > from) await heardAll(); talk.line({ speaking: true }); await pass(10_000)
    expect(clips(from)).toContain('40 pages')
  })
  // "Docs s...", "Mm.", and it never came back (2027-01-01).
  it.each([[300, 2], [700, 2], [2_500, 1]])('is begun once more where it was cut before they heard what it says: after %d ms, %d in all', async (ms, times) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    const cut = async (): Promise<void> => { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(ms); talk.line({ said: { id, ok: false } }) }
    await cut(); says = ''
    talk.line({ heard: { id: 'mm', text: 'Mm.' } }); await pass(300); talk.line({ speaking: true }); await pass(10_000)
    expect(clips(from).split('40 pages').length - 1).toBe(times)
    if (times === 1) return
    await cut(); talk.line({ heard: { id: 'mm2', text: 'Mm.' } }); await pass(300); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from).split('40 pages').length - 1).toBe(times)
    expect(await say('What did Falcon say?')).toContain('40 pages')
  })
  const cutAfter = async (ms: number): Promise<number> => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    const { id } = devices.clips.at(-1)!, from = devices.clips.length
    if (ms) { talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(ms) }
    talk.line({ said: { id, ok: false } })
    return from
  }
  it.each(['What?', 'Sorry?', 'Huh?', 'Say that again.', 'What was that?'])('"%s" behind the first sound of it is answered with it at once, and then not once more', async (words) => {
    const from = await cutAfter(600)
    expect(await say(words)).toContain('40 pages')
    await heardAll(); talk.line({ speaking: true }); await pass(20_000); await over(); await pass(10 * 60_000)
    expect(clips(from).split('40 pages').length - 1).toBe(1)
  })
  it.each([0, 600, 1_200])('tapped shut %d ms into it, it does not begin a talk again', async (ms) => {
    const from = await cutAfter(ms)
    await over('tap'); await pass(10 * 60_000)
    expect(clips(from)).toBe('')
    talk.line({ touch: 'talk' }); says = 'I do not know.'
    expect(await say('What did Falcon say?')).toContain('40 pages')
  })
  // They wanted Chief to hold its tongue, and the agent was told to stop (2027-01-02).
  const BARE = ['Stop.', 'Okay, stop.', 'No, stop.', 'Stop now.', 'Wait.', 'Enough.', "That's enough.", 'Dừng.'], OF_IT = ['Stop it.', 'Stop that.']
  it.each([0, 600, 1_700].flatMap((ms) => [...BARE, ...OF_IT].map((words) => [words, ms] as const)))('"%s" %d ms into it is for Chief: no agent gets anything of it, and no model is asked', async (words, ms) => {
    await cutAfter(ms); const sent = devices.sends.length, asked = given.length
    const from = devices.clips.length
    await say(words); await pass(3_000)
    expect([devices.sends.length, given.length]).toEqual([sent, asked])
    expect(clips(from)).not.toContain('Stop Falcon')
  })
  it.each(BARE)('"%s" right behind it is too', async (words) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000); await heardAll(); await pass(1_000)
    const sent = devices.sends.length, asked = given.length, from = devices.clips.length
    await say(words); await pass(3_000)
    expect([devices.sends.length, given.length]).toEqual([sent, asked])
    expect(clips(from)).not.toContain('Stop Falcon')
  })
  it.each([0, 600].flatMap((cut) => ['Stop.', 'Okay, stop.', 'No, stop.', ...(cut ? ['Stop that.'] : [])].map((words) => [words, cut] as const)))('"%s" to "Told Falcon: …" (cut after %d ms, 0: heard) asks whether Falcon is to stop, and stops nobody', async (words, cut) => {
    const message = 'Print the map.', order = 'Tell Falcon to print the map.'
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message, words: order }) }
    await say(order)
    if (cut) { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(cut); talk.line({ said: { id, ok: false } }) } else { await heardAll(); await pass(1_000) }
    expect(await say(words)).toBe('Stop Falcon?')
    expect(devices.sends).toHaveLength(1)
    await heardAll(); await say('Yes.')
    expect(devices.sends).toHaveLength(2)
  })
  it('"Wait." to an answer is for Chief too', async () => {
    says = 'Harbor is fine.'; await say('How is Harbor?'); await heardAll()
    const from = devices.clips.length, asked = given.length
    await say('Wait.'); await pass(3_000)
    expect([clips(from), given.length]).toEqual(['', asked])
  })
  it.each([['Stop.', 1], ['Okay, stop.', 1], ['Yes, stop.', 1], ['Please stop.', 1], ['I said stop.', 1], ['Stop it.', 1], ['Stop it now.', 1], ['Stop Falcon.', 1], ['Dừng.', 1], ['Yes.', 1], ['No.', 0], ["No, don't stop.", 0], ['Wait.', 0], ['Stop Harbor.', 0]] as const)('"%s" to "Stop Falcon?": %d told to stop', async (words, n) => {
    const order = 'Tell Falcon to print the map.'
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message: 'Print the map.', words: order }) }
    await say(order); await heardAll(); await pass(1_000)
    expect(await say('Stop.')).toBe('Stop Falcon?')
    does = undefined; await heardAll(); await say(words)
    expect(devices.sends.slice(1).filter(({ agentId }) => agentId === falcon.id).map(({ text }) => /stop that/.test(text))).toEqual(Array(n).fill(true))
  })
  const READ_AS: Record<string, Reading> = {
    no: { options: [0.02, 0.95], ways: { own: 0, later: 0, over: 0, else: 0 } }, else: { options: [0, 0], ways: { own: 0, later: 0, over: 0, else: 0.95 } },
    over: { options: [0, 0], ways: { own: 0, later: 0, over: 0.95, else: 0 } }, later: { options: [0, 0], ways: { own: 0, later: 0.95, over: 0, else: 0 } },
  }
  // Nothing came of it: it was no answer to the reader (2027-01-02).
  it.each(['Stop.', 'Stop it.', 'I said stop.', 'Yes, stop it.', 'Stop Falcon.', 'Dừng lại.', 'No, stop.', 'No, no, stop it!', 'Không, dừng lại.'].flatMap((words) => Object.keys(READ_AS).map((as) => [words, as] as const)))('"%s" to "Stop Falcon?" is the yes, whatever a reader makes of it: %s', async (words, as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    const order = 'Tell Falcon to print the map.'
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message: 'Print the map.', words: order }) }
    await say(order); await heardAll(); await pass(1_000)
    expect(await say('Stop.')).toBe('Stop Falcon?')
    does = undefined; await heardAll(); reading = READ_AS[as]
    await say(words)
    expect(devices.sends.slice(1).map(({ agentId, text }) => [agentId, /stop that|Dừng việc vừa rồi/.test(text)])).toEqual([[falcon.id, true]])
  })
  it.each(Object.keys(READ_AS))('and so it is to a stop of two: %s', async (as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    const order = 'Tell Falcon and Harbor to print the map.'
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon', 'Harbor'], message: 'Print the map.', words: order }) }
    await say(order); await heardAll(); await pass(1_000)
    expect(await say('Stop.')).toBe('Stop Falcon and Harbor?')
    does = undefined; await heardAll(); reading = READ_AS[as]
    await say('Stop.')
    expect(devices.sends.slice(2).map(({ agentId }) => agentId).sort()).toEqual([falcon.id, harbor.id].sort())
  })
  // It ran on until they had answered "Stop Falcon?" (2027-01-02).
  it.each(['Delete the old maps.', 'Publish the map.', 'Pay the printer 40 dollars.'].flatMap((message) => ['Stop!', 'No, stop.', 'Dừng lại.'].flatMap((words) => [0, 600].map((cut) => [message, words, cut] as const))))('what cannot be taken back is stopped at once, and that is said: "%s" "%s" (cut after %d ms, 0: heard)', async (message, words, cut) => {
    const order = `Tell Falcon to ${message[0]!.toLowerCase()}${message.slice(1)}`
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message, words: order }) }
    await say(order)
    if (!devices.sends.length) { does = undefined; await heardAll(); await say('Yes.') }
    expect(devices.sends).toHaveLength(1)
    does = undefined
    if (cut) { const { id } = devices.clips.at(-1)!; talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(cut); talk.line({ said: { id, ok: false } }) } else { await heardAll(); await pass(1_000) }
    expect(await say(words)).toMatch(/told Falcon to stop\.$|nhắn Falcon dừng lại\.$/)
    expect(devices.sends).toHaveLength(2)
  })
  it.each([['Should I delete the old maps?', 'Delete them', /told Falcon to stop\.$/], ['Should I delete the old maps?', 'Yes', /told Falcon to stop\.$/], ['Should I print the map?', 'Print it', /^Stop Falcon\?$/], ['Should I delete the old maps?', 'Delete them', /^Stop Falcon\?$/, 'Keep them until Friday.']] as const)('and so is what went by their yes to its agent: "%s" "%s"', async (question, option, then, answer: string = 'Yes.') => {
    decisions.add({ kind: 'ship', agent: falcon.id, message: reader.write(falcon, 'agent', question).n, question, options: [option, 'Keep them'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
    talk.line({ touch: 'next', decision: decisions.open()[0]!.id }); await pass(50); await heardAll()
    if (answer !== 'Yes.') does = async () => { await delivery.decide(talk.turn(), { decision: decisions.open()[0]!.id, words: answer, clear: true }) }
    await say(answer); if (!devices.sends.length) { await heardAll(); await say('Yes.') }
    expect(devices.sends).toHaveLength(1)
    await heardAll(); await pass(1_000)
    expect(await say('Stop!')).toMatch(then)
  })
  /** Falcon got their yes to [question], and Harbor's question came behind it in one breath. */
  const wentAndAsked = async (question: string, option: string, next = 'Should I print the menu?', options = ['Print it', 'Wait with it']): Promise<void> => {
    for (const [agent, asks, all] of [[falcon, question, [option, 'Keep them']], [harbor, next, options]] as const) {
      decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', asks).n, question: asks, options: [...all], facts: [], spoken: asks, pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
    }
    const first = decisions.open().find((d) => d.agent === falcon.id)!
    talk.line({ touch: 'next', decision: first.id }); await pass(50); await heardAll()
    await say('Yes.'); if (!devices.sends.length) { await heardAll(); await say('Yes.') }
    expect(devices.sends).toHaveLength(1)
    await heardAll(); await pass(1_000)
    if (!devices.clips.at(-1)!.text.includes(next)) { talk.line({ touch: 'next', decision: decisions.open()[0]!.id }); await pass(50); await heardAll(); await pass(1_000) }
    expect(devices.clips.at(-1)!.text).toContain(next)
  }
  // Read as a no it went to Harbor, and read as no answer nothing came of it: the delete ran on (2027-01-02).
  it.each(['Stop!', 'No, stop.', 'Stop it!', 'Dừng lại.'].flatMap((words) => Object.keys(READ_AS).map((as) => [words, as] as const)))('"%s" stops it with the question of another before them, whatever a reader makes of it: %s', async (words, as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    reading = READ_AS[as]
    await say(words)
    expect(devices.sends.slice(1).map(({ agentId, text }) => [agentId, /stop that|Dừng việc vừa rồi/.test(text)])).toEqual([[falcon.id, true]])
    expect(decisions.open().map(({ agent }) => agent)).toEqual([harbor.id])
  })
  // "Don't delete them!" was the no to Harbor's question, and the delete ran on (2027-01-02).
  const ITS_WORDS = ["Don't delete them!", "Stop, don't delete them.", 'Stop deleting.', 'Stop the delete.', 'No, stop deleting the maps!', 'Cancel the deletion.', 'Cancel that.', 'Undo that.']
  it.each([...ITS_WORDS.map((words) => ['Should I delete the old maps?', 'Delete them', words]), ...['Đừng xóa!', 'Dừng, đừng xoá nữa.', 'Khoan xóa!', 'Hủy đi.'].map((words) => ['Xóa bản đồ cũ nhé?', 'Xóa đi', words]), ['Should I pay the printer 40 dollars?', 'Pay it', "Don't pay!"], ['Should I publish the map?', 'Publish it', 'Stop publishing it.']]
    .flatMap((row) => Object.keys(READ_AS).map((as) => [...row, as] as [string, string, string, string])))('nor do other words for it: "%s" "%s" "%s", read as %s', async (question, option, words, as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked(question, option)
    reading = READ_AS[as]
    await say(words)
    expect(devices.sends.slice(1).map(({ agentId, text }) => [agentId, /stop that|Dừng việc vừa rồi/.test(text)])).toEqual([[falcon.id, true]])
    expect(decisions.open().map(({ agent }) => agent)).toEqual([harbor.id])
  })
  it.each([['Should I delete the old menus?', 'Delete them', "Don't delete them!"], ['Should I print the menu?', 'Print it', "Don't print it."], ['Should I print the menu?', 'Print it', "Don't stop deleting."], ['Should I print the menu?', 'Print it', 'Không dừng xóa.']])('and what is of the open question is its answer, or goes to nobody: "%s" "%s" "%s"', async (next, option, words) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them', next, [option, 'Wait with it'])
    reading = READ_AS.no
    await say(words)
    expect(devices.sends.slice(1).filter(({ agentId }) => agentId === falcon.id)).toEqual([])
  })
  it.each(["Stop, don't delete them.", 'Stop deleting.'])('and a stop is of the delete at work also where the next question is of a delete: "%s"', async (words) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them', 'Should I delete the old menus?', ['Delete them', 'Keep them'])
    reading = READ_AS.no
    await say(words)
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([falcon.id])
  })
  it.each(["Don't delete them!", 'Stop deleting.', "Stop, don't delete them.", 'Stop the delete.', 'Cancel that.', 'Đừng xóa!'])('and so with no question before them: "%s"', async (words) => {
    const [order, message] = words === 'Đừng xóa!' ? ['Bảo Falcon xóa bản đồ cũ.', 'Xóa bản đồ cũ.'] : ['Tell Falcon to delete the old maps.', 'Delete the old maps.']
    does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message, words: order }) }
    await say(order); does = undefined
    if (!devices.sends.length) { await heardAll(); await say('Yes.') }
    await heardAll(); await pass(1_000)
    expect(await say(words)).toMatch(/told Falcon to stop\.$|nhắn Falcon dừng lại\.$/)
    expect(devices.sends).toHaveLength(2)
  })
  it.each(['Stop deleting.', "Don't delete them!"])('and so where the question before them asks whether to stop something else: "%s"', async (words) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them', 'Should I stop the press?', ['Stop it', 'Let it run'])
    reading = READ_AS.no
    await say(words)
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([falcon.id])
  })
  it.each(['Stop Falcon.', 'Falcon, stop!'].flatMap((words) => Object.keys(READ_AS).map((as) => [words, as] as const)))('and by its name: "%s", read as %s', async (words, as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    reading = READ_AS[as]
    await say(words)
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([falcon.id])
    expect(decisions.open().map(({ agent }) => agent)).toEqual([harbor.id])
  })
  // "Shall I tell Harbor: stop that?", 20 s behind it, and Falcon was deleting still (2027-01-02).
  it.each(['Stop!', 'Stop it!', 'Cancel that.'].flatMap((words) => Object.keys(READ_AS).map((as) => [words, as] as const)))('later "%s" is asked of the one that is at it still, and nothing goes to the other, read as %s', async (words, as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    reader.change(falcon, { state: 'working' }); await pass(20_000)
    reading = READ_AS[as]
    expect(await say(words)).toBe('Stop Falcon?')
    expect(devices.sends).toHaveLength(1)
    reading = undefined; await heardAll(); await say('Yes.')
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([falcon.id])
    expect(decisions.open().map(({ agent }) => agent)).toEqual([harbor.id])
  })
  it('and a no to that leaves it at work, and the question open', async () => {
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    reader.change(falcon, { state: 'working' }); await pass(20_000)
    expect(await say('Stop!')).toBe('Stop Falcon?')
    await heardAll(); await say('No.'); await pass(3_000)
    expect(devices.sends).toHaveLength(1)
    expect(decisions.open().map(({ agent }) => agent)).toEqual([harbor.id])
  })
  it.each(['Yes, cancel it.', "Don't delete them!", 'Stop deleting.'].flatMap((words) => Object.keys(READ_AS).map((as) => [words, as] as const)))('"%s" to "Stop Falcon?" is a yes too, read as %s', async (words, as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    reader.change(falcon, { state: 'working' }); await pass(20_000)
    expect(await say('Stop!')).toBe('Stop Falcon?')
    await heardAll(); reading = READ_AS[as]; await say(words)
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([falcon.id])
  })
  it.each(["Don't send it!", "Stop, don't send it."])('and "%s" stops what went to somebody, where the open question sends nothing', async (words) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I publish the poster?', 'Publish it')
    reading = READ_AS.no
    await say(words)
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([falcon.id])
  })
  // Falcon was stopped by it, and Harbor asked once more.
  it.each([['Should I send it to Mia tonight?', 'Send it', "Don't send it."], ['Cancel the meeting on Friday?', 'Cancel it', 'Cancel it.'], ['Should I cancel the order?', 'Cancel the order', 'Cancel that.'], ['Should I go on with cancelling the order?', 'Go on', 'Cancel it.'], ['Gửi cho Mia tối nay nhé?', 'Gửi đi', 'Đừng gửi.']])('what answers the open question is no stop: "%s" "%s" "%s"', async (next, option, words) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them', next, [option, 'Keep it'])
    reading = /^(?:Don't|Đừng)/.test(words) ? READ_AS.no : { options: [0.97, 0], ways: { own: 0, later: 0, over: 0, else: 0 } }
    await say(words); if (devices.sends.length < 2) { await heardAll(); await say('Yes.') }
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([harbor.id])
  })
  it.each(["Don't delete them!", 'Stop deleting.', 'Cancel that.'].flatMap((words) => [-0.5, -3, -6].map((odds) => [words, odds] as const)))('and "%s", as said to somebody in the room (the judge: %s), is asked', async (words, odds) => {
    await talk.close(); await open(new Book(folder()), async () => (devices.sends.length === 1 ? odds : 6))
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    expect(await say(words)).toBe('Stop Falcon?')
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['No.', "No, don't stop.", 'Không dừng.', "No, don't."])('"%s" to "Stop Falcon?" stops nothing', async (words) => {
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    reader.change(falcon, { state: 'working' }); await pass(20_000)
    expect(await say('Stop!')).toBe('Stop Falcon?')
    await heardAll(); await say(words)
    expect(devices.sends).toHaveLength(1)
  })
  // It was Harbor's answer, and the delete ran on (2027-01-02).
  const WHICH = 'Which one should stop: Falcon, or what Harbor asks about?'
  it.each([['Stop.', 'Falcon.', 'falcon'], ['Stop!', 'The delete.', 'falcon'], ['Stop.', 'Stop.', 'falcon'], ['No, stop.', 'Both.', 'falcon'], ['Stop.', 'Harbor.', 'harbor'], ['Stop it.', 'The press.', 'harbor'], ['Stop.', 'No.', ''], ['Stop.', 'Neither.', ''], ['Stop.', 'Everything.', 'falcon'], ['Stop.', 'Both of them.', 'falcon'], ['Stop.', "Don't delete them!", 'falcon'], ['Stop.', 'Cancel that.', 'falcon'], ['Stop.', 'Falcon and Harbor.', 'falcon'], ['Stop.', 'The first one.', 'falcon'], ['Stop.', 'The second one.', 'harbor'], ['Stop.', 'The press, please.', 'harbor'], ['Stop.', 'Stop Falcon.', 'falcon']].flatMap((row) => ['no', 'else'].map((as) => [...row, as] as [string, string, string, string])))('"%s" to "Should I stop the press?" right behind a delete: they are asked which, and "%s" stops %s, read as %s', async (words, one, who, as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them', 'Should I stop the press?', ['Stop it', 'Let it run'])
    reading = { options: [0.97, 0], ways: { own: 0, later: 0, over: 0, else: 0 } }
    expect(await say(words)).toBe(WHICH)
    expect(devices.sends).toHaveLength(1)
    reading = READ_AS[as]; await heardAll(); await say(one)
    expect(devices.sends.slice(1).map(({ agentId, text }) => [agentId.split('-')[0], text.split('\n')[0]])).toEqual(who === 'harbor' ? [['harbor', 'Stop it']] : who ? [['falcon', expect.stringMatching(/stop that/)]] : [])
    if (who !== 'harbor') expect(decisions.open().map(({ agent }) => agent)).toEqual([harbor.id])
  })
  it.each(['The other one.', "Don't stop Falcon.", "Harbor can go on.", 'Harbor, not Falcon.', 'Tell Harbor to check the press.'].flatMap((one) => ['no', 'else', 'yes'].map((as) => [one, as] as const)))('"%s" to that says it not plainly: they are asked once more, and nothing goes, read as %s', async (one, as) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them', 'Should I stop the press?', ['Stop it', 'Let it run'])
    expect(await say('Stop.')).toBe(WHICH)
    reading = READ_AS[as] ?? { options: [0.97, 0], ways: { own: 0, later: 0, over: 0, else: 0 } }; await heardAll()
    expect(await say(one)).toBe(WHICH)
    expect(devices.sends).toHaveLength(1)
    await heardAll(); await say('Falcon.')
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([falcon.id])
  })
  it.each(["Don't stop the press.", 'Let it run.', 'Not the press.'])('"%s" to that is no stop of it', async (one) => {
    let reading: Reading | undefined
    await talk.close(); await open(new Book(folder()), undefined, async () => reading)
    await wentAndAsked('Should I delete the old maps?', 'Delete them', 'Should I stop the press?', ['Stop it', 'Let it run'])
    await say('Stop.'); reading = READ_AS.no; await heardAll(); await say(one)
    expect(devices.sends.slice(1).map(({ text }) => text.split('\n')[0])).toEqual(['Let it run'])
  })
  it('and "The press." is never the option that lets it go on', async () => {
    await wentAndAsked('Should I delete the old maps?', 'Delete them', 'Should I stop the press?', ['Never stop it', 'Stop it'])
    await say('Stop.'); await heardAll(); await say('The press.')
    expect(devices.sends.slice(1).map(({ text }) => text.split('\n')[0])).toEqual(['Stop it'])
  })
  it.each([-3, -6])('"Stop." once more stops the delete, as the judge takes it for the room\'s: %s', async (odds) => {
    await talk.close(); await open(new Book(folder()), async () => (devices.sends.length === 1 ? odds : 6))
    await wentAndAsked('Should I delete the old maps?', 'Delete them', 'Should I stop the press?', ['Stop it', 'Let it run'])
    expect(await say('Stop.')).toBe(WHICH)
    await heardAll(); await say('Stop.')
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([falcon.id])
  })
  it('and later than ten seconds, or named, it is the answer', async () => {
    await wentAndAsked('Should I delete the old maps?', 'Delete them', 'Should I stop the press?', ['Stop it', 'Let it run'])
    await pass(31_000); await say('Stop it.'); if (devices.sends.length < 2) { await heardAll(); await say('Yes.') }
    expect(devices.sends.slice(1).map(({ agentId }) => agentId)).toEqual([harbor.id])
  })
  it.each([['Should I halt the press?', 'Halt it'], ['Shall I pause the upload?', 'Pause it'], ['Có nên ngưng in không?', 'Ngưng in']])('and "Stop." to a question that asks just that is asked back, and nothing goes: "%s"', async (next, option) => {
    await talk.close(); await open(new Book(folder()), undefined, async () => ({ options: [0.97, 0], ways: { own: 0, later: 0, over: 0, else: 0 } }))
    await wentAndAsked('Should I delete the old maps?', 'Delete them', next, [option, 'Go on'])
    expect(await say('Stop.')).toMatch(/^Which one should stop: Falcon, or what Harbor asks about|^Dừng cái nào: Falcon, hay việc Harbor đang hỏi/)
    expect(devices.sends).toHaveLength(1)
  })
  // "Shall I tell Falcon: stop?", and the delete ran on (2027-01-02).
  it.each(['Stop!', 'No, stop.', 'Stop it!', 'Dừng lại.'].flatMap((words) => [undefined, 6, -3.7].map((odds) => [words, odds] as const)))('"%s" stops what cannot be taken back with the question of another before them too, and that one is asked again (the judge: %s)', async (words, odds) => {
    if (odds !== undefined) { await talk.close(); await open(new Book(folder()), async () => (devices.sends.length === 1 ? odds : 6)) }
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    const from = devices.clips.length
    await say(words); await heardAll(); await pass(3_000)
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([falcon.id, falcon.id])
    expect(clips(from)).toMatch(/(?:told Falcon to stop|nhắn Falcon dừng lại)\..*Should I print the menu\?/)
    await say('Yes.')
    expect(devices.sends.at(-1)!.agentId).toBe(harbor.id)
  })
  it('but not one that went long before the question was put', async () => {
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    await over(); await pass(40 * 60_000)
    talk.line({ touch: 'next', decision: decisions.open()[0]!.id }); await pass(50); await heardAll(); await pass(1_000)
    expect(await say('Stop!')).not.toContain('Falcon')
    expect(devices.sends).toHaveLength(1)
  })
  it('where they are asked first, the question behind it comes again too, and their yes to that goes', async () => {
    await wentAndAsked('Should I delete the old maps?', 'Delete them')
    talk.line({ heard: { id: 'shaky', text: 'Stop!', unsure: ['Stop!'] } }); await pass(1_000)
    expect(devices.clips.at(-1)!.text).toMatch(/Stop Falcon\?$/)
    // Of words made out unsurely it may be read back once more.
    let then = ''
    for (let n = 0; n < 2 && devices.sends.length < 2; n++) { await heardAll(); then = await say('Yes.') }
    expect(then).toContain('Should I print the menu?')
    await heardAll(); await say('Yes.')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([falcon.id, falcon.id, harbor.id])
  })
  it.each([['an everyday act', 'Should I print the map?', 'Print it', undefined, undefined], ['it is an answer to that question', 'Should I delete the old maps?', 'Delete them', 'Should I stop the press?', ['Stop it', 'Let it run']]] as const)('and not where it is for that question: %s', async (_, question, option, next, options) => {
    await wentAndAsked(question, option, next, options && [...options])
    await say('Stop!')
    expect(devices.sends.filter(({ agentId }) => agentId === falcon.id)).toHaveLength(1)
  })
  // The model had it, and asked: "Nothing went to Falcon yet. Should I tell Falcon to stop?" (2027-01-02).
  const NAMED = ['Stop Falcon.', 'Tell Falcon to stop.', 'Falcon, stop.', 'Please stop Falcon now.', 'No, stop Falcon!', 'Dừng Falcon lại.', 'Bảo Falcon dừng lại.']
  const BEFORE: Record<string, () => Promise<unknown>> = {
    nothing: async () => {},
    'an answer': async () => { says = 'It is fine.'; await say('How is the weather?'); await heardAll() },
    'an order to Harbor': async () => { says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Harbor'], message: 'Print the map.', words: 'Tell Harbor to print the map.' }) }; await say('Tell Harbor to print the map.'); await heardAll() },
    'its news, cut': async () => { await cutAfter(600) },
    'a delete 5 min ago': async () => { await wentAndAsked('Should I delete the old maps?', 'Delete them'); await pass(5 * 60_000) },
  }
  it.each(Object.keys(BEFORE).flatMap((was) => NAMED.map((words) => [words, was] as const)))('"%s" goes to Falcon at once, and that is said, behind %s', async (words, was) => {
    await BEFORE[was]!(); await pass(1_000)
    const sent = devices.sends.length, asked = given.length, from = devices.clips.length
    await say(words)
    expect(devices.sends.slice(sent).map(({ agentId }) => agentId)).toEqual([falcon.id])
    expect(given.length).toBe(asked)
    expect(clips(from)).toMatch(/^(?:I told Falcon to stop|Đã nhắn Falcon dừng lại)\./)
  })
  it('"Stop Falcon and Harbor." tells both', async () => {
    expect(await say('Stop Falcon and Harbor.')).toBe('I told Falcon and Harbor to stop.')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([falcon.id, harbor.id])
  })
  it('with the question of another open that one is asked again, and "Yes." is to it', async () => {
    await wentAndAsked('Should I print the map?', 'Print it')
    expect(await say('Stop Falcon.')).toMatch(/I told Falcon to stop\. Should I print the menu\?$/)
    await heardAll(); await say('Yes.')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([falcon.id, falcon.id, harbor.id])
  })
  it.each(["Don't stop Falcon.", 'Did Falcon stop?', 'Stop Falcon?', 'Should Falcon stop.', 'Stop asking Falcon.', "Stop Falcon's tests.", 'Falcon stopped.', 'Tell Falcon to stop at six.', 'Stop Falcon if it is late.', 'Đừng dừng Falcon.', 'Không dừng Falcon.', 'Khoan dừng Falcon đã.', 'Falcon, khoan dừng.', 'Falcon không dừng.', 'Falcon đã dừng lại.', 'Falcon bảo dừng.', 'Falcon nói dừng.'])('"%s" is no such order', async (words) => {
    await say(words); await pass(2_000)
    expect(devices.sends).toEqual([])
  })
  it.each(['Khoan, dừng Falcon.', 'Không, dừng Falcon lại.', 'Nói Falcon dừng lại đi.'])('but "%s" is one', async (words) => {
    expect(await say(words)).toBe('Đã nhắn Falcon dừng lại.')
  })
  it.each(['stopped', 'gone'] as const)('of one that is %s nobody hears that it was told', async (state) => {
    reader.write(falcon, 'agent', 'The map is done.', { state })
    expect(await say('Stop Falcon.')).not.toContain('I told Falcon')
    expect(devices.sends).toEqual([])
  })
  it('made out unsurely it is asked first', async () => {
    talk.line({ heard: { id: 'shaky', text: 'Stop Falcon.', unsure: ['Falcon.'] } }); await pass(1_000)
    expect(devices.sends).toEqual([])
    expect(devices.clips.at(-1)!.text).toMatch(/Falcon.*\?$/)
  })
  // A busy agent had "stop" only as it was through, and a delete ran to its end (2027-01-02).
  describe('interrupts what it is at', () => {
    /** What came of each word to stop, by its agent. */
    const became = (of: Record<string, object>): void => { devices.taking = async ({ agentId, stops }) => (stops ? { ok: true, held: false, ...of[agentId] } : { ok: true, held: false }) }
    const order = async (message: string): Promise<void> => {
      const words = `Tell Falcon to ${message[0]!.toLowerCase()}${message.slice(1)}`
      says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message, words }) }
      await say(words); does = undefined; await heardAll()
      if (!devices.sends.length) { await say('Yes.'); await heardAll() }
      await pass(1_000)
    }
    it.each<[string, object, string]>([
      ['Stop Falcon.', { stop: 'over' }, 'Falcon has stopped.'],
      ['Stop Falcon.', { ok: false, reason: 'x', stop: 'over' }, 'Falcon has stopped.'],
      ['Stop Falcon.', { held: true, id: 'w1', stop: 'on' }, 'Falcon did not stop. It is still at work.'],
      ['Stop Falcon.', { held: true, id: 'w1', inApp: 'Cursor' }, "I can't interrupt Falcon in Cursor. It gets your stop when it finishes."],
      ['Stop Falcon.', {}, 'I told Falcon to stop.'],
      ['Dừng Falcon lại.', { stop: 'over' }, 'Falcon đã dừng.'],
      ['Dừng Falcon lại.', { held: true, id: 'w1', stop: 'on' }, 'Falcon chưa dừng, vẫn đang làm.'],
      ['Dừng Falcon lại.', { held: true, id: 'w1', inApp: 'Cursor' }, 'Không ngắt được Falcon trong Cursor. Làm xong thì Falcon mới nhận được lời dừng.'],
    ])('"%s" by its name, and what came of it is said: %j', async (words, came, said) => {
      became({ [falcon.id]: came })
      expect(await say(words)).toBe(said)
      expect(devices.stopping).toEqual([falcon.id])
    })
    it('where nobody knows yet whether it stopped, what it says is told as soon as it is there', async () => {
      await say('Stop Falcon.'); await heardAll()
      reader.write(falcon, 'person', devices.sends.at(-1)!.text, { state: 'working' }); await pass(1_000)
      const from = devices.clips.length
      wrote = '{"done":"yes","said":"it has stopped, and three maps are deleted"}'
      answers('I stopped. Three maps are deleted.'); talk.line({ speaking: true }); await pass(12_000)
      expect(clips(from)).toMatch(/^Falcon .*(?:stopped|Three maps are deleted)/)
    })
    it('of two each is said as it is', async () => {
      became({ [falcon.id]: { stop: 'over' }, [harbor.id]: { held: true, id: 'w1', stop: 'on' } })
      expect(await say('Stop Falcon and Harbor.')).toBe('Falcon has stopped. Harbor did not stop. It is still at work.')
      became({ [falcon.id]: { stop: 'over' }, [harbor.id]: { stop: 'over' } }); await heardAll()
      expect(await say('Stop Falcon and Harbor.')).toBe('Falcon and Harbor have stopped.')
      became({ [falcon.id]: { stop: 'over' } }); await heardAll()
      expect(await say('Stop Falcon and Harbor.')).toBe('Falcon has stopped. I told Harbor to stop.')
    })
    it.each(['Delete the old maps.', 'Publish the map.'].flatMap((message) => ['Stop!', 'No, stop.'].map((words) => [message, words] as const)))('a bare stop behind what cannot be taken back: "%s" "%s"', async (message, words) => {
      became({ [falcon.id]: { stop: 'over' } }); await order(message)
      expect(devices.stopping).toEqual([])
      expect(await say(words)).toBe('Falcon has stopped.')
      expect(devices.stopping).toEqual([falcon.id])
    })
    it('the same with the question of another before them, which is asked again', async () => {
      became({ [falcon.id]: { stop: 'over' } }); await wentAndAsked('Should I delete the old maps?', 'Delete them')
      expect(await say('Stop!')).toBe('Falcon has stopped. Should I print the menu?')
      expect(devices.stopping).toEqual([falcon.id])
    })
    it.each([['Yes.', 1], ['Stop.', 1], ['No.', 0]] as const)('behind an everyday order it is asked first, and "%s" stops %d', async (words, n) => {
      became({ [falcon.id]: { stop: 'over' } }); await order('Print the map.')
      expect(await say('Stop.')).toBe('Stop Falcon?')
      expect(devices.stopping).toEqual([]); await heardAll()
      const said = await say(words)
      expect(devices.stopping).toEqual(Array(n).fill(falcon.id))
      if (n) expect(said).toBe('Falcon has stopped.')
    })
    it('a name made out unsurely, or one who may not be them, is asked first', async () => {
      talk.line({ heard: { id: 'shaky', text: 'Stop Falcon.', unsure: ['Falcon.'] } }); await pass(1_000)
      expect(devices.stopping).toEqual([])
      expect(devices.clips.at(-1)!.text).toMatch(/Falcon.*\?$/)
    })
    it('no other word does, whoever wrote it: the model\'s own, a taking back of an everyday order, or what was not meant for it', async () => {
      await order('Print the map.')
      await say('Stop that.'); await heardAll()
      expect(devices.sends).toHaveLength(2)
      says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message: 'Stop the press at six.', words: 'Tell Falcon to stop the press at six.' }) }
      await say('Tell Falcon to stop the press at six.')
      expect(devices.sends).toHaveLength(3)
      expect(devices.stopping).toEqual([])
    })
  })
  it('"Wait." long after is no more to what Chief had said', async () => {
    says = 'Harbor is fine.'; await say('How is Harbor?'); await heardAll(); await pass(20_000)
    const asked = given.length
    await say('Wait.'); await pass(3_000)
    expect(given.length).toBe(asked + 1)
  })
  it('and "Stop that." behind it stops Falcon at once', async () => {
    const order = 'Tell Falcon to print the map.'
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message: 'Print the map.', words: order }) }
    await say(order); await heardAll(); await pass(1_000)
    expect(await say('Stop that.')).toMatch(/I told Falcon to stop\.$/)
  })
  /** No talk was on: Chief began one with the answer, and was cut [ms] into it. */
  const begunAndCut = async (ms: number): Promise<number> => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll(); await over()
    await pass(3_000); answers(ROWS[0].answer); await pass(3_000)
    const { id, text } = devices.clips.at(-1)!
    expect(text).toContain('It has 40 pages.')
    if (ms) { talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(ms) }
    talk.line({ said: { id, ok: false } })
    return devices.clips.length
  }
  const times = (from: number): number => clips(from).split('40 pages').length - 1
  it.each([0, 600].flatMap((ms) => ['Mm.', 'Okay.', 'How is Harbor?'].map((words) => [words, ms] as const)))('"%s" %d ms into a talk that Chief began with it: it comes once more, and not a third time', async (words, ms) => {
    const from = await begunAndCut(ms), cut = async (): Promise<void> => { const { id } = devices.clips.at(-1)!; if (ms) { talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(ms) } talk.line({ said: { id, ok: false } }) }
    says = words.includes('Harbor') ? 'Harbor is fine.' : ''
    await say(words); if (devices.clips.length > from) await heardAll()
    expect(times(from)).toBe(0)
    // What they say over it is answered.
    expect(clips(from)).toContain(says)
    talk.line({ speaking: true }); await pass(5_000)
    expect(times(from)).toBe(1)
    says = ''; await cut(); await say('Mm.'); talk.line({ speaking: true }); await pass(10_000); await over(); await pass(10 * 60_000)
    expect(times(from)).toBe(1)
    talk.line({ touch: 'talk' })
    expect(await say('What did Falcon say?')).toContain('40 pages')
  })
  it.each<[string, number, number]>([['', 0, 1], ['', 600, 1], ['Mm.', 2_500, 0], ['Not now.', 0, 0], ['Not now.', 600, 0], ['Stop.', 600, 0], ['What?', 0, 1], ['What?', 600, 1], ['Sorry, what did it say?', 600, 1]])('"%s" %d ms into one: %d more in all', async (words, ms, n) => {
    const from = await begunAndCut(ms); says = ''
    if (words) { await say(words); if (devices.clips.length > from) await heardAll() }
    talk.line({ speaking: true }); await pass(5_000); if (devices.clips.length > from) await heardAll()
    await over(); await pass(10 * 60_000)
    expect(times(from)).toBe(n)
  })
  it.each(['Mm.', 'And then', 'Hold on.'])('and never on top of what they say next: "%s"', async (words) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } }); says = ''
    const from = devices.clips.length
    talk.line({ heard: { id: 'small', text: words } }); await pass(300); talk.line({ speaking: true }); await pass(2_500)
    expect(clips(from)).not.toContain('40 pages')
    await pass(2_000)
    expect(clips(from)).toContain('40 pages')
  })
  it.each(['Sorry, what did it say?', 'What did it say?', 'Sorry, what did Falcon say?'])('"%s" brings it at once, also where it was cut a second time', async (words) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    const cut = (): void => talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } })
    cut(); says = ''; const from = devices.clips.length; await say('Mm.'); talk.line({ speaking: true }); await pass(4_000)
    expect(clips(from)).toContain('40 pages')
    cut()
    expect(await say(words)).toContain('40 pages')
  })
  it.each([['and they say nothing', 'over'], ['and the microphone opens again', 'open']])('one that no voice was there for, %s, is said still', async (_, then) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); answers(ROWS[0].answer); await pass(4_000)
    const { id } = devices.clips.at(-1)!, from = devices.clips.length
    talk.line({ said: { id, ok: false } }); await pass(5_000)
    if (then === 'over') { await over(); await pass(60_000) } else { talk.line({ speaking: false }); talk.line({ speaking: true }); await pass(3_100) }
    expect(clips(from)).toContain('40 pages')
  })
  it('only into a silence: one that the Pro does not take as somebody speaks is not told yet, and comes behind the answer', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length
    talk.line({ speaking: true }); answers(ROWS[0].answer); let isNews: boolean | undefined
    devices.takes = ({ news }) => { isNews = news; return false }; await pass(4_000)
    expect(isNews).toBe(true)
    devices.takes = () => true; says = 'All right.'
    await say('The roses are nice this year.'); await heardAll(); await pass(3_100)
    expect(clips(from)).toBe(`All right. | ${ROWS[0].said}`)
  })
  it('one that the answer has told by then is not told again', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length
    talk.line({ speaking: true }); answers(ROWS[0].answer); devices.takes = () => false; await pass(4_000)
    devices.takes = () => true; says = 'Falcon says it has 40 pages.'
    await say('How many pages has Falcon now?'); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from)).toBe('Falcon says it has 40 pages.')
  })
  it('one of which no sound was made is said again at the next pause and not before, until they have heard it', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length, times = (): number => clips(from).split('It has 40 pages.').length - 1
    const fails = (): void => { const { id } = devices.clips.at(-1)!; talk.line({ said: { id, ok: false } }); talk.line({ failed: { id, isSilent: true } }) }
    answers(ROWS[0].answer); await pass(4_000); fails(); await pass(60_000)
    expect(times()).toBe(1)
    talk.line({ speaking: true }); await pass(3_100); fails(); await pass(15_000)
    expect(times()).toBe(2)
    says = 'All right.'
    await say('The roses are nice this year.'); await heardAll(); await pass(3_000); await heardAll()
    talk.line({ speaking: true }); await pass(15_000)
    expect(times()).toBe(3)
  })
  it.each(ROWS)('an order that went to the same agent since does not take its place: "$question"', async ({ question, first, answer, said, order, message }) => {
    await asks(question, first); await heardAll()
    answers(answer)
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Falcon'], message, words: order }) }
    const from = devices.clips.length
    await say(order)
    expect(devices.sends).toHaveLength(2)
    reader.write(falcon, 'person', devices.sends.at(-1)!.text, { state: 'working' })
    await heardAll(); await pass(3_100)
    expect(clips(from)).toContain(said)
  })
  it.each(ROWS)('comes at once where the microphone has closed, before any other news: "$question"', async ({ question, first, answer, said }) => {
    await asks(question, first); await heardAll(); await over()
    const from = devices.clips.length
    await pass(3_000); answers(answer); await pass(3_000)
    expect(clips(from)).toBe(said)
    // Nor once more as that clip has come to its end.
    await heardAll(); await pass(3_000)
    expect(clips(from)).toBe(said)
  })
  it.each(ROWS)('is what they hear as they ask for it, and then not once more: "$what"', async ({ question, first, answer, said, what, order, message }) => {
    await asks(question, first)
    answers(answer)
    reader.write(falcon, 'person', message, { state: 'working' }); answers('Blue ink is in.')
    await pass(900)
    says = 'Blue ink is in.'
    const from = devices.clips.length
    expect(await say(what)).toBe(said)
    await heardAll(); await pass(3_100)
    expect(clips(from)).toBe(said)
    void order
  })
  // It came once more two seconds later as news, and took the microphone from the order that they had begun (2027-01-01).
  it.each(['It has 40 pages.', 'Forty pages, all in all.', "It's 40 pages long."])('told as the answer to what they ask of that agent it is no news any more, whatever the words: "%s"', async (answer) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); await pass(300); answers(ROWS[0].answer); await pass(900)
    says = answer
    const from = devices.clips.length
    expect(await say('What did Falcon come up with?')).toBe(answer)
    await heardAll(); talk.line({ speaking: true }); await pass(20_000); await over(); await pass(5 * 60_000)
    expect(clips(from)).toBe(answer)
  })
  it.each([['Is Falcon printing in blue?', 'It is, in blue.'], ['What did Falcon come up with?', 'I don\'t know that yet.']])('but an answer that does not tell it leaves it news: "%s" "%s"', async (question, answer) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); await pass(300); answers(ROWS[0].answer); await pass(900)
    says = answer
    const from = devices.clips.length
    await say(question); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from)).toMatch(/40 pages/)
  })
  it.each([
    ['What did Falcon say about the ink?', 'Blue ink is in.'], ['What did Falcon decide on the cover?', 'A plain one.'], ['What did Falcon write yesterday?', 'A list of maps.'], ['Falcon viết gì hôm qua?', 'Một danh sách.'],
    ['What did I say about Falcon?', 'You like its maps.'], ['What did Falcon come up with?', 'Nothing yet.'], ['What did Falcon come up with?', 'Falcon is counting the pages.'],
  ])('nor is it told where they ask of something else, or nothing came yet: "%s" "%s"', async (question, answer) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); await pass(300); answers(ROWS[0].answer); await pass(900)
    says = answer
    const from = devices.clips.length
    await say(question); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from)).toMatch(/40 pages/)
  })
  // They asked while it was still being read: the answer was the bare quote, and six seconds later it came as news (2027-01-01).
  it.each([
    ['What did Falcon come up with?', '"It has 40 pages."'], ['What did Falcon come up with?', 'Forty, all in all.'], ['And what is the number?', '"It has 40 pages."'], ['How many is it now?', 'Falcon says it has 40 pages.'],
  ])('nor where what it wrote was read only behind that answer: "%s" %s', async (question, answer) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    readsMs = 4_000; talk.line({ speaking: true }); await pass(300); answers(ROWS[0].answer); await pass(400)
    says = answer
    const from = devices.clips.length
    await say(question); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    await over(); await pass(10 * 60_000)
    expect(clips(from)).toBe(answer)
  })
  it.each(['It has only 40 pages.', 'The cover is not printed yet.'])('nor where that quote denies something itself: "%s"', async (words) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    readsMs = 4_000; talk.line({ speaking: true }); await pass(300); answers(words); await pass(400)
    says = `"${words}"`
    const from = devices.clips.length
    await say('And what is the answer?'); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from)).toBe(says)
  })
  it('nor where it writes more under the same order, and they heard that', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    answers(ROWS[0].answer); await pass(900)
    readsMs = 4_000; answers('The cover is white now.'); await pass(300)
    says = '"The cover is white now."'
    const from = devices.clips.length
    await say('What did Falcon come up with?'); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from).split(/cover is white/iu).length - 1).toBe(1)
  })
  it('nor is one of two of an agent taken for the other, as a third comes', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    says = "Harbor hasn't said.<offer to=\"Harbor\">How many jars does Harbor have?</offer>"
    await say('How many jars does Harbor have?'); await heardAll(); reader.write(harbor, 'person', devices.sends.at(-1)!.text, { state: 'working' })
    talk.line({ speaking: true }); await pass(300); answers(ROWS[0].answer); await pass(900)
    await asks('Which ink does Falcon take?', "Falcon hasn't said which."); await heardAll(); answers('Blue ink from Japan.'); await pass(900)
    says = 'Blue ink from Japan.'
    await say('What did Falcon come up with?')
    const from = devices.clips.length
    reader.write(harbor, 'agent', 'There are nine jars.', { state: 'idle' }); await pass(900)
    await heardAll(); talk.line({ speaking: true }); await pass(20_000); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from)).toMatch(/nine jars\. And one more\./)
  })
  it.each([['How long is the Harbor one?', 'Harbor has 40 pages.', true], ['How many pages has Harbor?', 'It has 40 pages.', true], ['Is it 40 pages?', 'No, it is not 40 pages.', true], ['Make the brochure longer.', 'Do you want 40 pages?', true],
    ['What is the time?', 'It is four.', true], ['What did Falcon come up with?', 'It is at it still.', true], ['What did Falcon come up with?', '"It has 40 pages."', false]])('but is news where that answer did not tell it, or they did not hear it: "%s" %s', async (question, answer, isHeard) => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    readsMs = 4_000; talk.line({ speaking: true }); await pass(300); answers(ROWS[0].answer); await pass(400)
    says = answer
    await say(question)
    if (isHeard) await heardAll(); else talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } })
    const from = devices.clips.length
    await pass(100); talk.line({ speaking: true }); await pass(20_000)
    // A question of Chief's own is theirs to answer first: behind that it comes once the talk is over.
    await over(); await pass(60_000)
    expect(clips(from)).toMatch(/40 pages/)
  })
  it('nor where no sound of that answer was made', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    talk.line({ speaking: true }); await pass(300); answers(ROWS[0].answer); await pass(900)
    says = 'Forty, all in all.'; await say('What did Falcon come up with?')
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: false } }); await pass(50)
    says = 'It is four.'; const from = devices.clips.length
    await say('What time is it?'); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from)).toMatch(/40 pages/)
  })
  it('what came only behind that answer is news still', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    says = 'It is counting them.'
    const from = devices.clips.length
    expect(await say('How is Falcon doing?')).toBe(says)
    answers(ROWS[0].answer); await heardAll(); talk.line({ speaking: true }); await pass(20_000)
    expect(clips(from)).toBe(`It is counting them. | ${ROWS[0].said}`)
  })
  it('never begins as a clip ends and the microphone is theirs', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    says = 'It is four o\'clock.'
    await say('What time is it?'); answers(ROWS[0].answer); await pass(1_000)
    const from = devices.clips.length, { id } = devices.clips.at(-1)!
    talk.line({ speaks: { id, voice: 1, began: 1 } }); talk.line({ said: { id, ok: true } }); await pass(300); talk.line({ speaking: true }); await pass(1_500)
    expect(clips(from)).toBe('')
    await pass(3_000); expect(clips(from)).toBe(ROWS[0].said)
  })
  it('a question of Chief\'s that stands is not talked over', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    says = 'Should the roses be red or white?'
    await say('Which roses?')
    const from = devices.clips.length
    await heardAll(); answers(ROWS[0].answer); await pass(4_000)
    expect(clips(from)).toBe('')
    says = 'White it is.'
    await say('White.'); await heardAll(); await pass(3_100)
    expect(clips(from)).toContain(ROWS[0].said)
  })
  it('a long one is told in one sentence by the model, as what it says and not as work that is done', async () => {
    wrote = '{"done":"yes","said":"it has 40 pages, ten of them pictures"}'
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length
    answers(`It has 40 pages. ${'The first part tells of the garden and of all that grows there. '.repeat(6)}Ten of them are pictures.`); await pass(3_000)
    expect(clips(from)).toBe('Falcon says: it has 40 pages, ten of them pictures.')
  })
  /** They have [agent] do something, and hear that it is told. */
  const orders = async (agent: ChiefAgent, name: string, message: string): Promise<void> => {
    const words = `Tell ${name} to ${message[0]!.toLowerCase()}${message.slice(1)}`
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: [name], message, words }) }
    await say(words); await heardAll()
    reader.write(agent, 'person', devices.sends.at(-1)!.text, { state: 'working' }); await pass(1_000)
  }
  // A joke holds a question, and the note that the agent's own app gave it for that had it write one line more: nobody heard the joke (2027-01-01).
  it.each([
    ['Write a joke about a ladder.', 'Why did the ladder quit? It was tired of being walked on.'], ['Write a riddle about a clock.', 'What has hands and never claps?'],
  ])('words that they asked for are said as they are, once, and hold back nothing that comes after them: "%s"', async (message, words) => {
    await orders(falcon, 'Falcon', message); await orders(harbor, 'Harbor', 'Paint the sign blue.')
    const from = devices.clips.length
    wrote = JSON.stringify({ done: 'yes', said: 'it is written', words })
    answers(words); await pass(300)
    reader.write(falcon, 'harness', 'Continuing: Harness: if your question needs the person, ring their dial.', { state: 'working' }); await pass(900)
    answers('No question is waiting on you.'); talk.line({ speaking: true }); await pass(12_000)
    expect(clips(from)).toBe(`Falcon is done: ${words}`)
    await heardAll()
    wrote = JSON.stringify({ done: 'yes', said: 'the sign is blue', words: '' })
    reader.write(harbor, 'agent', 'The sign is blue now.', { state: 'idle' }); talk.line({ speaking: true }); await pass(12_000)
    expect(clips(from)).toBe(`Falcon is done: ${words} | Harbor is done: the sign is blue.`)
  })
  it('not over a question that Chief asks behind what it tells', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const did = 'Harbor printed the menu.', d = decisions.add({ kind: 'yesno', agent: harbor.id, message: 1, question: did, spoken: did, options: [], pick: -1, why: '', facts: [], warning: { did, against: 'Do not print the menu yet.' } } as never)
    talk.line({ touch: 'next', decision: d.id }); await pass(1_000); await heardAll()
    expect(devices.clips.at(-1)!.text).toMatch(/\?$/)
    const from = devices.clips.length
    answers(ROWS[0].answer); talk.line({ speaking: true }); await pass(15_000)
    expect(clips(from)).toBe('')
  })
  it('that it will look is no answer yet', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length
    answers("I'm waiting for the count, I'll report back."); await pass(3_000)
    expect(clips(from)).toBe('')
    answers(ROWS[0].answer); await pass(4_000)
    expect(clips(from)).toBe(ROWS[0].said)
  })
  it('what they typed to it themselves is theirs to read', async () => {
    reader.write(harbor, 'person', 'How deep is it?', { state: 'working' })
    const from = devices.clips.length
    reader.write(harbor, 'agent', 'Nine metres.', { state: 'idle' }); await pass(10_000)
    expect(clips(from)).toBe('')
  })
  it('while it is quiet it waits, as all does', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll(); await over()
    talk.line({ pro: true, quiet: true })
    const from = devices.clips.length
    answers(ROWS[0].answer); await pass(60_000)
    expect(clips(from)).toBe('')
  })
})

/** A sound of the room cut the news 0.2 s after it began, the Pro did not take the next, a question came as the talk was over, and the news was told nowhere (2027-01-02). */
describe('news that was cut before a whole sentence of it was heard', () => {
  const LONG = 'The map is printed twice, once for the hall and once for the garden gate by the wall.', SAID_LONG = `Falcon says: ${LONG}`
  /** It is said over an open microphone, and cut [ms] into its sound (0: before any). */
  const cutAt = async (ms: number): Promise<void> => { const { id } = devices.clips.at(-1)!; if (ms) { talk.line({ speaks: { id, voice: 1, began: 1 } }); await pass(ms) } talk.line({ said: { id, ok: false } }) }
  const begun = async (answer = LONG): Promise<number> => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length
    talk.line({ speaking: true }); answers(answer); await pass(4_000)
    return from
  }
  const times = (from: number): number => clips(from).split('printed twice').length - 1
  const asksHarbor = (): void => {
    reader.write(harbor, 'agent', 'Blue or red?', { state: 'asking' })
    decisions.add({ kind: 'choice', agent: harbor.id, message: 9, question: 'Blue or red?', spoken: 'Harbor asks: blue or red?', topic: 'The ink', options: ['Blue', 'Red'], pick: -1, why: '', facts: [], sure: 0.9 } as never)
  }
  it.each([[200, 2], [3_000, 2], [5_500, 2], [7_500, 1]])('comes once more, %d ms into it: %d in all', async (ms, n) => {
    const from = await begun(); says = ''
    await cutAt(ms); await say('Mm.'); talk.line({ speaking: true }); await pass(10_000); if (n > 1) await heardAll(); await over(); await pass(10 * 60_000)
    expect(times(from)).toBe(n)
  })
  it('two times at most, also where no word was made out, and then it is there as they ask what else there is', async () => {
    const from = await begun(); says = 'I do not know.'
    for (let n = 0; n < 4; n++) { if (times(from) > n) await cutAt(200); talk.line({ speaking: false }); talk.line({ speaking: true }); await pass(5_000) }
    await over(); await pass(10 * 60_000)
    expect(times(from)).toBe(2)
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('What else?')).toContain('printed twice')
  })
  it('one that the Pro did not take is no such time, as nothing of it was heard', async () => {
    await asks(ROWS[0].question, ROWS[0].first); await heardAll()
    const from = devices.clips.length
    devices.takes = () => false; talk.line({ speaking: true }); answers(LONG); await pass(4_000)
    for (let n = 0; n < 3; n++) { talk.line({ speaking: false }); talk.line({ speaking: true }); await pass(5_000) }
    devices.takes = () => true
    talk.line({ speaking: false }); talk.line({ speaking: true }); await pass(5_000)
    expect(clips(from)).toBe(SAID_LONG)
    await cutAt(200); talk.line({ speaking: false }); talk.line({ speaking: true }); await pass(5_000)
    expect(times(from)).toBe(2)
  })
  it('comes before what is newer, and that behind it', async () => {
    await begun()
    await cutAt(200); const from = devices.clips.length
    const said = 'All forty letters are sorted by street.'
    reads_ = (text) => (text.includes(said) ? JSON.stringify({ done: 'yes', said: 'all forty letters are sorted by street', words: '' }) : undefined)
    says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: ['Harbor'], message: 'Sort the letters.', words: 'Tell Harbor to sort the letters.' }) }
    await say('Tell Harbor to sort the letters.'); reader.write(harbor, 'person', devices.sends.at(-1)!.text, { state: 'working' }); await pass(300)
    reader.write(harbor, 'agent', said, { state: 'idle' }); await pass(2_500)
    await heardAll(); talk.line({ speaking: true }); await pass(4_000)
    expect(clips(from).split(' | ').at(-1)).toBe(SAID_LONG)
    await heardAll(); talk.line({ speaking: true }); await pass(4_000)
    expect(clips(from).split(' | ').at(-1)).toContain('forty letters')
  })
  it.each([[false], [true]])('is said as the talk is over and a question waits, before that (they are just back: %s)', async (isBack) => {
    await begun(); await cutAt(0); talk.line({ speaking: true }); devices.takes = () => false; await pass(4_000)
    const from = devices.clips.length, left = new Date().toISOString(), was = reader.presence()
    asksHarbor()
    if (isBack) reader.goes({ ...was, there: false, since: left, lastWord: left, deskAt: left })
    await over(); if (isBack) await pass(30 * 60_000)
    devices.takes = () => true; const now = new Date().toISOString()
    if (isBack) { reader.goes({ ...was, there: true, since: now, lastWord: left, deskAt: now, wentAt: left }); reader.touches() }
    await pass(3 * 60_000)
    if (isBack) expect(clips(from)).toMatch(/^Welcome back/)
    expect(clips(from)).toContain('printed twice')
    if (clips(from).includes('ink')) expect(clips(from).indexOf('printed twice')).toBeLessThan(clips(from).indexOf('ink'))
  })
  it('is none that they touched to stop', async () => {
    const from = await begun(); await cutAt(200); talk.line({ touch: 'stop' }); talk.line({ speaking: true }); await pass(20_000); await over(); await pass(10 * 60_000)
    expect(times(from)).toBe(1)
  })
})

/** Of several at once the newest was said and the rest counted: "What did they do?" had brought one more and a number again, and the last of them was never told (2027-01-02). */
describe('the rest of several, of which only the newest was said', () => {
  const SAID = ['The map is printed twice, once for the hall and once for the garden gate by the wall.', 'All forty letters are sorted by street, and the two without one lie on the table.', 'The gate is painted green, and the hinges that were loose are all tight again.', 'The jars are on the shelf.', 'The lamp hangs in the hall.', 'The seeds are in the ground.']
  const SAID_VI = ['Bản đồ đã in hai lần.', 'Bốn mươi lá thư đã xếp xong.', 'Cổng đã sơn màu xanh.']
  const low = (at: number, all = SAID): string => all[at]!.replace(/^./u, (first) => first.toLowerCase())
  const NAMES = ['Falcon', 'Harbor', 'Quill', 'Ember', 'Birch', 'Cedar'], line = (at: number): string => `${NAMES[at]} is done: ${low(at)}`, all = (...at: number[]): string => at.map(line).join(' ')
  /** So many are done one after the other while Chief still speaks, and they hear of it. */
  const end = async (count: number, tongue: 'en' | 'vi' = 'en'): Promise<number> => {
    const wrote = tongue === 'vi' ? SAID_VI : SAID
    reads_ = (text) => { const at = wrote.findIndex((one) => text.includes(one)); return at < 0 ? undefined : JSON.stringify({ done: 'yes', said: low(at, wrote).slice(0, -1), words: '' }) }
    const agents = NAMES.slice(0, count).map((name) => reader.agents().find((one) => one.name === name) ?? reader.add(name))
    for (const [at, agent] of agents.entries()) {
      const message = tongue === 'vi' ? `Làm phần ${at + 1}.` : `Do part ${at + 1}.`, words = tongue === 'vi' ? `Bảo ${NAMES[at]} làm phần ${at + 1}.` : `Tell ${NAMES[at]} to do part ${at + 1}.`
      if (at) await heardAll()
      says = ''; does = async () => { await delivery.tell(talk.turn()!, { agents: [NAMES[at]!], message, words }) }
      await say(words)
      reader.write(agent, 'person', devices.sends.at(-1)!.text, { state: 'working' }); await pass(500)
    }
    const from = devices.clips.length
    for (const [at, agent] of agents.entries()) { reader.write(agent, 'agent', wrote[at]!, { state: 'idle' }); await pass(10) }
    await pass(3_000); await heardAll(); talk.line({ speaking: true }); await pass(4_000)
    return from
  }
  const COUNT = ['', '', 'And one more.', 'And two more.', 'And three more.', 'And four more.', 'And five more.']
  it.each(['What else?', 'What did they do?', 'What did they say?', 'And the other two?', 'The other two?', 'What about the other two?', 'What are the other two?', 'What were the other two?', 'Tell me the other two.', 'What about the others?', 'And the rest?', 'Tell me the rest.', 'Which ones?', 'Who else?'])('is all said as they ask, in the order in which they ended: "%s"', async (words) => {
    const from = await end(3)
    expect(clips(from)).toBe(`${line(2)} ${COUNT[3]}`)
    await heardAll(); says = 'I do not know.'
    expect(await say(words)).toBe(all(0, 1))
    await heardAll(); talk.line({ speaking: true }); await pass(30_000); await over(); await pass(20 * 60_000)
    // That was all of it.
    expect(clips(from)).toBe(`${line(2)} ${COUNT[3]} | ${all(0, 1)}`)
  })
  it.each(['Còn gì nữa không?', 'Còn hai việc kia?', 'Hai việc nữa là gì?', 'Mấy việc kia thì sao?', 'Còn lại thì sao?'])('in Vietnamese too: "%s"', async (words) => {
    const from = await end(3, 'vi')
    expect(clips(from)).toBe(`Quill xong rồi: ${low(2, SAID_VI)} Và hai việc nữa.`)
    await heardAll(); says = 'Chưa rõ.'
    expect(await say(words)).toBe(`Falcon xong rồi: ${low(0, SAID_VI)} Harbor xong rồi: ${low(1, SAID_VI)}`)
  })
  it('does not come by itself where they do not ask', async () => {
    const from = await end(3); await heardAll(); says = 'All right.'
    await say('The roses are nice this year.'); await heardAll(); talk.line({ speaking: true }); await pass(30_000); await over(); await pass(20 * 60_000)
    expect(clips(from)).toBe(`${line(2)} ${COUNT[3]} | All right.`)
    // It is there as they ask in a talk of their own, as nobody has told it yet.
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('What did they do?')).toBe(all(0, 1))
  })
  it('is three and a number where there are more, and those come as they ask again', async () => {
    const from = await end(6)
    expect(clips(from)).toBe(`${line(5)} ${COUNT[6]}`)
    await heardAll(); says = 'I do not know.'
    expect(await say('What else?')).toBe(`${all(0, 1, 2)} ${COUNT[3]}`)
    await heardAll(); talk.line({ speaking: true }); await pass(30_000)
    expect(await say('And the other two?')).toBe(all(3, 4))
  })
  it('is one of them where they name it, and the other stays', async () => {
    await end(3); await heardAll(); says = 'I do not know.'
    expect(await say('What did Harbor do?')).toBe(line(1))
    await heardAll()
    expect(await say('What did they do?')).toBe(line(0))
  })
  it('is without one that Chief has told in words since', async () => {
    await end(3); await heardAll(); says = `Harbor says: ${SAID[1]}`
    await say('Are the letters of Harbor sorted?'); await heardAll()
    expect(await say('What did they do?')).toBe(line(0))
  })
  it('is without one that was given more to do', async () => {
    await end(3); await heardAll()
    reader.write(falcon, 'person', 'Print it once more.', { state: 'working' }); await pass(1_000); says = 'I do not know.'
    expect(await say('What else?')).toBe(line(1))
  })
  // It was told to words of something else, up to 16 hours later (2027-01-02).
  const POINTS = ['The other one.', 'The others.', 'And the rest?', 'What about the other one?', 'Which one?', 'Which ones?', 'Who?', 'Who else?', 'Ai?', 'Cái nào?', 'Còn lại thì sao?', 'What happened?']
  it.each(['Do you mean the blue one or the red one?', 'Falcon or Harbor?', 'Two shops have it: the one by the station and the one at the port.'].flatMap((before) => POINTS.map((words) => [words, before] as const)))('is not meant by what only points, where Chief has said something else since: "%s" behind "%s"', async (words, before) => {
    await end(3); await heardAll(); says = before
    await say('Where can I buy ink?'); await heardAll(); says = 'The model answers.'
    expect(await say(words)).not.toMatch(/ is done: /)
    await heardAll()
    // As they ask for it, it is.
    expect(await say('What did they do?')).toBe(all(0, 1))
  })
  it.each(['What did Dana say?', 'What did the doctor say?', 'What did she say?', 'What did you say?', 'What did it say?', 'Dana nói gì?'])('is not meant where they ask of somebody else: "%s"', async (words) => {
    await end(3); await heardAll(); says = 'The model answers.'
    expect(await say(words)).not.toMatch(/(?:Falcon|Harbor) is done: /)
  })
  it.each(['What else?', 'Anything else?', 'What did they say?', 'What did all of them do?', 'Còn gì nữa không?', 'Tụi nó làm gì rồi?', 'What did Harbor do?'])('is meant later too, and for an hour at most: "%s"', async (words) => {
    for (const [minutes, isTold] of [[50, true], [70, false]] as const) {
      await end(3); await heardAll(); says = 'All right.'
      await say('The roses are nice this year.'); await heardAll(); await over(); await pass(minutes * 60_000)
      talk.line({ touch: 'talk' }); await pass(50); says = 'The model answers.'
      const back = await say(words)
      if (isTold) expect(back).toMatch(/Harbor (?:is done|xong rồi): /); else expect(back).not.toMatch(/ is done: | xong rồi: /)
      await heardAll()
    }
  })
  it('is not there an hour later right behind the number either', async () => {
    await end(3); await heardAll(); await over(); await pass(16 * 60 * 60_000)
    talk.line({ touch: 'talk' }); await pass(50); says = 'The model answers.'
    expect(await say('Which ones?')).not.toMatch(/ is done: /)
  })
  it('is there after a restart', async () => {
    await end(3); await heardAll(); await over(); await talk.close()
    await open(new Book(at))
    await pass(10_000); talk.line({ touch: 'talk' }); await pass(2_000); says = 'I do not know.'
    expect(await say('What did they do?')).toBe(all(0, 1))
  })
  it('"What else?" is of what waits where something does, and nothing was counted just now', async () => {
    await end(3); await heardAll(); says = 'All right.'
    await say('The roses are nice this year.'); await heardAll()
    reader.write(harbor, 'agent', 'Blue or red?', { state: 'asking' })
    decisions.add({ kind: 'choice', agent: harbor.id, message: 9, question: 'Blue or red?', spoken: 'Harbor asks: blue or red?', topic: 'The ink', options: ['Blue', 'Red'], pick: -1, why: '', facts: [] } as never)
    await pass(100)
    expect(await say('What else?')).toMatch(/blue or red/iu)
  })
})
describe('what opens something, and was asked for', () => {
  const ROWS_: Array<[string, string, string, string[]]> = [
    ['What is the guest wifi password?', "Falcon hasn't said.", 'Falcon has it ready, on its screen.', ['What is the password?', 'Read it to me.', 'Tell me the wifi password, please.', "What's the password for the guests?", 'Can you read it out?']],
    ['Mật khẩu wifi cho khách là gì?', 'Falcon chưa nói.', 'Nó ở trên màn hình của Falcon.', ['Mật khẩu là gì?', 'Đọc nó lên đi.', 'Cho xin mật khẩu wifi.']],
  ]
  it.each(ROWS_.flatMap(([asks_, first, kept, again]) => again.map((one) => [one, asks_, first, kept] as const)))('is on its screen, by itself and when they want to hear it: "%s"', async (again, question, first, kept) => {
    await asks(question, first); await heardAll()
    const from = devices.clips.length
    answers('Amber-Kettle-58'); await pass(3_000)
    expect(clips(from)).toBe(kept)
    await heardAll(); says = 'It is Amber-Kettle-58.'
    expect(await say(again)).toBe(kept)
  })
  it('and the model that talks is not given it, whatever they say next', async () => {
    await asks('What is the guest wifi password?', "Falcon hasn't said."); await heardAll()
    answers('Amber-Kettle-58'); await pass(3_000); await heardAll(); given = []; says = 'It wrote one.'
    for (const one of ['What did Falcon write?', 'How is Falcon?', 'What did Falcon say about the guests?']) { await say(one); await heardAll() }
    expect(given.length).toBeGreaterThan(0)
    expect(given.join('\n')).not.toContain('Kettle')
    expect(clips(0)).not.toContain('Kettle')
  })
  it.each(['What did Falcon write?', 'Did Falcon get it?', 'What did Falcon say?', 'Is Falcon done?'])('nor does code quote it: "%s"', async (then) => {
    await asks('What is the guest wifi password?', "Falcon hasn't said."); await heardAll()
    answers('Amber-Kettle-58'); await pass(3_000); await heardAll(); says = 'It wrote one.'
    expect(await say(then)).not.toContain('Kettle')
  })
  it('what was kept once is kept in all that the model reads behind it, and as they ask again', async () => {
    await asks('What do I type at the side door?', "Falcon hasn't said."); await heardAll()
    answers('star 4906 hash'); await pass(3_000); await heardAll()
    answers('The shelf is next.'); answers('It will be blue.'); await pass(3_000); await heardAll(); given = []; says = '<say>It is at the shelf.</say>'
    await say('And what colour does the shelf get?'); await heardAll()
    await say('How is it going over there?'); await heardAll()
    expect(given.join('\n')).not.toContain('4906')
    const from = devices.sends.length
    talk.line({ heard: { id: 'again', text: 'What do I type at the side door?' } }); await pass(1_000); await heardAll()
    expect(await say('What do I type?')).toBe('Falcon has it ready, on its screen.')
    expect(devices.sends.slice(from)).toEqual([])
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain('4906')
  })
  it('a few odd words that may let somebody in are on the screen, and read by nobody who talks', async () => {
    await asks('Which word gets a child from the school?', "Falcon hasn't said."); await heardAll()
    const from = devices.clips.length
    answers('Copper heron'); await pass(3_000); await heardAll()
    expect(clips(from)).toBe('Falcon has it ready, on its screen.')
    given = []; says = '<say>It is at the shelf.</say>'
    await say('And what colour does the shelf get?'); await heardAll(); await say('How is it going over there?'); await heardAll()
    expect(given.length).toBeGreaterThan(0)
    expect(given.join('\n')).not.toContain('heron')
    expect(devices.clips.map(({ text }) => text).join(' ')).not.toContain('heron')
  })
  it('an order about it is sent, though one is there', async () => {
    await asks('What is the guest wifi password?', "Falcon hasn't said."); await heardAll()
    answers('Amber-Kettle-58'); await pass(3_000); await heardAll(); says = ''
    const from = devices.sends.length
    does = () => delivery.tell(talk.turn(), { agents: ['Falcon'], message: 'Change the wifi password.', words: talk.turn()!.heard })
    expect(await say('Tell Falcon to change the wifi password.')).toBe('Should I ask Falcon to change the wifi password?')
    await heardAll(); await say('Yes.')
    expect(devices.sends.slice(from).map(({ text }) => text.split('\n')[0])).toEqual(['Change the wifi password.'])
  })
  it('that it does not know is said, and not that it is there', async () => {
    await asks('What is the guest wifi password?', "Falcon hasn't said."); await heardAll()
    const from = devices.clips.length
    answers("I don't know."); await pass(3_000)
    expect(clips(from)).toBe("Falcon says: I don't know.")
  })
  it('what an agent writes of anything else is told as it was', async () => {
    await asks('Which colour has the door of the barn?', "Falcon hasn't said."); await heardAll()
    answers('The door of the barn is green.'); await pass(3_000)
    expect(clips(0)).toContain('The door of the barn is green.')
  })
  it('a new one is an order as any, and with none there nothing is made up', async () => {
    says = 'Who should make one?'
    expect(await say('What is the password?')).toBe('Who should make one?')
  })
})

// The talk ended by silence in the milliseconds in which the Pro took news of Chief's: they heard it to its end, and their question behind it had silence, as no talk was on (2027-01-02).
describe('what Chief says as the talk ends', () => {
  const QUESTION = 'How much is a ticket for a child?'
  /** What the judge says, and that it is our own model that does. */
  let odds: number | undefined, isOurs = true
  const whom = ((_all: unknown, _signal: unknown, byOurs?: () => void): Promise<number | undefined> => { if (isOurs) byOurs?.(); return Promise.resolve(odds) }) as never
  const sayAt = async (text: string, loud?: number, ms?: number): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `o${++voices}`, text, ...(loud !== undefined && { loud }), ...(ms !== undefined && { ms }) } }); await pass(3_000); return clips(from) }
  const began = (): Array<string | undefined> => steps.filter(({ kind }) => kind === 'conversation').map((one) => one.began)
  const broken = (): string[] => logged.filter((one) => one.includes('failed'))
  /** They talk, and ask what only Falcon knows. The Pro says that the talk is over, and takes the news that was on its way. */
  const told = async (ends = true, before = async (): Promise<void> => {}, earlier = async (): Promise<void> => {}): Promise<number> => {
    await talk.close(); odds = 5; isOurs = true; await open(new Book(folder()), whom)
    await sayAt('how is Harbor', -21); await heardAll()
    await earlier(); await over(); await pass(1_000); talk.line({ touch: 'talk' })
    await sayAt('how is Harbor', -21); await heardAll()
    await asks(ROWS[0]!.question, ROWS[0]!.first); await heardAll(); await before()
    const from = devices.clips.length; steps.length = 0
    if (ends) devices.takes = () => { devices.takes = () => true; talk.line({ over: 'silence' }); return true }
    answers(ROWS[0]!.answer); await pass(3_500)
    expect(clips(from)).toBe(ROWS[0]!.said)
    await heardAll()
    return from
  }
  it('begins a talk of its own, and is said once', async () => {
    const from = await told()
    expect(began()).toEqual(['chief'])
    await pass(5 * 60_000); await over(); await pass(60_000)
    expect(clips(from)).toBe(ROWS[0]!.said)
  })
  it.each([[5, true], [-3.5, true], [-4.2, true], [-3.5, false], [-3.9, false], [undefined, false]])('and a whole question of theirs behind it is answered, with the judge at %s (our own: %s) and no tap', async (is, its) => {
    await told(); await pass(9_000); odds = is; isOurs = its; says = 'Nine euros.'
    expect(await sayAt(QUESTION, -21)).toContain('Nine euros')
    expect(broken()).toEqual([])
  })
  it.each([[true], [false]])('so is one they ask as the microphone closes, and what they say behind its answer is in a talk (ended: %s)', async (ends) => {
    await told(ends); await pass(9_000); await over(); odds = -3.5; says = 'Nine euros.'
    expect(await sayAt(QUESTION, -21, 1_500)).toContain('Nine euros')
    steps.length = 0; await heardAll()
    expect(began()).toEqual(['person'])
    says = 'Six euros.'
    expect(await sayAt('And how much is one for a dog?', -21)).toContain('Six euros')
    expect(broken()).toEqual([])
  })
  // A colleague at the same desk, as loud as the person, was answered 7 times of 8 (2027-01-02): nobody has touched it there, so the judge is heard.
  it.each(['Are you coming to lunch?', 'Your sister called this morning.', 'What time is your train?'].flatMap((words) => [[words, -5, true], [words, -5, false], [words, -4.1, false]] as const))('"%s" to somebody at the same desk is left, with the judge at %d (our own: %s)', async (words, is, its) => {
    await told(); await pass(3_000); odds = is; isOurs = its; says = 'No train for me.'
    expect(await sayAt(words, -21)).toBe('')
    expect(broken()).toEqual([])
  })
  it('an order in the place of the question is asked first where its words alone speak against it', async () => {
    await told(); await pass(3_000); odds = -3.5; says = ''
    const from = devices.sends.length
    does = () => delivery.tell(talk.turn(), { agents: ['Harbor'], message: 'Paint the gate green.', words: talk.turn()!.heard })
    expect(await sayAt('Tell Harbor to paint the gate green.', -21)).toContain('paint the gate green?')
    expect(devices.sends).toHaveLength(from)
    await heardAll(); odds = 5; await sayAt('Yes.', -21)
    expect(devices.sends.slice(from).map(({ text }) => text.split('\n')[0])).toEqual(['Paint the gate green.'])
  })
  it('and goes at once where the judge has it for Chief', async () => {
    await told(); await pass(3_000); says = ''
    const from = devices.sends.length
    does = () => delivery.tell(talk.turn(), { agents: ['Harbor'], message: 'Paint the gate green.', words: talk.turn()!.heard })
    await sayAt('Tell Harbor to paint the gate green.', -21)
    expect(devices.sends.slice(from).map(({ text }) => text.split('\n')[0])).toEqual(['Paint the gate green.'])
  })
  it('what they only tell is for Chief too', async () => {
    await told(); await pass(3_000); odds = -3.5; says = 'Good to hear.'
    expect(await sayAt('We moved the long desk over to the window.', -21)).toContain('Good to hear')
  })
  const others = async (): Promise<void> => { odds = -6; for (const one of ['they moved the desk over there', 'she is back on Thursday']) expect(await sayAt(one, -29)).toBe(''); odds = 5 }
  it.each([[-3.5], [undefined]])('so is a question where others were heard before their talk, with the judge at %s', async (is) => {
    await told(true, undefined, others); await pass(3_000); odds = is; says = 'Nine euros.'
    expect(await sayAt(QUESTION, -21)).toContain('Nine euros')
  })
  it.each([['in their talk', -3.5], ['behind the news', -3.5], ['behind the news', undefined]])('but the judge alone decides where somebody else was heard %s: %s', async (when, is) => {
    await told(true, when === 'in their talk' ? others : undefined); await pass(3_000)
    if (when !== 'in their talk') { odds = 5; await sayAt('how is Harbor', -21); await heardAll(); await others() }
    odds = is; says = 'Nine euros.'
    expect(await sayAt(QUESTION, -21)).toBe('')
  })
  it.each([[-3.5], [undefined]])('what is only told with others about is left, with the judge at %s', async (is) => {
    await told(true, others); await pass(3_000); odds = is; says = 'Good to hear.'
    expect(await sayAt('We moved the long desk over to the window.', -21)).toBe('')
  })
  it('a question in another language behind it is answered with no judge in time', async () => {
    await told(); await pass(3_000); odds = undefined; says = 'Chín euro.'
    expect(await sayAt('Vé trẻ em bao nhiêu tiền?', -21)).toContain('Chín euro')
  })
  it.each([[-38, -3.5], [-29, -3.5]])('a voice from further off is not theirs: %d', async (loud, is) => {
    await told(); await pass(3_000); odds = is; says = 'Nine euros.'
    expect(await sayAt(QUESTION, loud)).toBe('')
    expect(broken()).toEqual([])
  })
  it('and where nobody says anything Chief is silent', async () => {
    const from = await told(); await pass(20_000); await over(); await pass(10 * 60_000)
    expect(clips(from)).toBe(ROWS[0]!.said)
  })
  // "Quiet, please." there was taken for the room: the talk was new, and in it nobody had said anything yet (2027-01-02).
  it.each([['as the talk ended', true], ['in their talk', false]])('"Quiet, please." behind news %s makes it quiet, whatever the judge says', async (_when, ends) => {
    await told(ends); await pass(3_000); odds = -5
    expect(await sayAt('Quiet, please.', -21)).not.toBe('')
    expect(devices.clips.at(-1)!.quiet).toBeDefined()
  })
  it.each([['as the talk ended', true], ['in their talk', false]])('nor is "Stop." behind news %s for somebody else', async (_when, ends) => {
    await told(ends); await pass(3_000); odds = -5; logged = []
    await sayAt('Stop.', -21)
    expect(logged.filter((one) => one.includes('for=another'))).toEqual([])
  })
  it.each([['as the talk ended', true], ['in their talk', false]])('and an order for an agent of theirs behind news %s is asked first', async (_when, ends) => {
    await told(ends); await pass(3_000); odds = -5; says = ''
    does = () => delivery.tell(talk.turn(), { agents: ['Harbor'], message: 'Paint the gate green.', words: talk.turn()!.heard })
    const from = devices.sends.length
    expect(await sayAt('Tell Harbor to paint the gate green.', -21)).toContain('paint the gate green?')
    expect(devices.sends).toHaveLength(from)
  })
  it('but not once somebody else was heard in the talk that ended', async () => {
    await told(true, others); await pass(3_000); odds = -5; says = ''
    expect(await sayAt('Tell Harbor to paint the gate green.', -21)).toBe('')
  })
  // "Where did we put the brass cloth?", four seconds behind "the brass clock is on the windowsill", had -5 for its "we", and silence (2027-01-02).
  describe('a question that takes up what was spoken of with Chief in the last hour', () => {
    /** They order it of Harbor, which is done with it [ms] later: the news comes in their talk, or as that ends. */
    const puts = async (order: string, done: string, ends = false, before = async (): Promise<void> => {}): Promise<void> => {
      await talk.close(); odds = 5; isOurs = false; await open(new Book(folder()), whom)
      await sayAt('how is Falcon', -21); await heardAll(); await before(); says = ''
      does = () => delivery.tell(talk.turn(), { agents: ['Harbor'], message: order, words: talk.turn()!.heard })
      await sayAt(`Tell Harbor to ${order[0]!.toLowerCase()}${order.slice(1)}`, -21); await heardAll()
      reader.write(harbor, 'person', devices.sends.at(-1)!.text, { state: 'working' })
      if (ends) devices.takes = () => { devices.takes = () => true; talk.line({ over: 'silence' }); return true }
      const from = devices.clips.length
      wrote = '{"done":"yes","said":""}'; reader.write(harbor, 'agent', done, { state: 'idle' }); await pass(8_000)
      expect(clips(from)).not.toBe('')
      await heardAll(); await pass(4_000); odds = -5; says = 'On the windowsill.'
    }
    const CLOCK = ['Put the brass clock on the windowsill.', 'The brass clock is on the windowsill.'] as const, LANTERN = ['Put the red lantern by the door.', 'The red lantern is by the door.'] as const
    it.each([['Where did we put the brass cloth?', CLOCK], ['Where did we put the brass clock?', CLOCK], ['Where did we put the lantern?', LANTERN]] as const)('is for Chief, whatever the judge says: "%s"', async (words, [order, done]) => {
      await puts(order, done); expect(await sayAt(words, -21)).toContain('windowsill')
      await puts(order, done, true); expect(await sayAt(words, -21)).toContain('windowsill')
    })
    it.each(['Are you coming to lunch?', 'What time is your train?', 'Where did we put the ladder?', 'Is the harbor open?', 'We moved the brass clock.', 'Dana, where did we put the brass clock?'])('but "%s" is not', async (words) => {
      await puts(...CLOCK); expect(await sayAt(words, -21)).toBe('')
    })
    // A colleague's everyday question had an answer 756 times of 816, as soon as its noun had been in the talk (2027-01-02).
    it.each([
      ['Are you coming to lunch?', 'Book lunch for eight people.', 'Lunch for eight people is booked.'], ['What time is the meeting?', 'Move the meeting to Friday.', 'The meeting is on Friday.'],
      ['Do you want coffee?', 'Order coffee for the team.', 'The coffee is ordered.'], ['Have we got any coffee?', 'Order coffee for the team.', 'The coffee is ordered.'], ['Is that your brass clock?', ...CLOCK], ['Do we need a clock?', ...CLOCK], ['Did you take the brass clock?', ...CLOCK],
    ])('nor is "%s", though its thing was spoken of: it asks nothing of what they did', async (words, order, done) => {
      await puts(order, done); expect(await sayAt(words, -21)).toBe('')
    })
    it.each(['Mình để cái brass clock ở đâu?', 'Have we put the brass clock up?', 'Where had I put the clock?', 'Did I say the brass one?'])('but "%s" is', async (words) => { await puts(...CLOCK); expect(await sayAt(words, -21)).toContain('windowsill') })
    it.each([[20, 'windowsill'], [61, '']])('"How many plum pies did we set aside?", ordered in a talk %d minutes before, six seconds behind a word of a far voice', async (minutes, answer) => {
      await puts('Put six plum pies aside.', 'Six plum pies are set aside.'); await over(); await pass(minutes * 60_000)
      talk.line({ touch: 'talk' }); odds = 5; await sayAt('how is Falcon', -21); await heardAll(); await pass(3_000)
      odds = -5; expect(await sayAt('certainly', -32)).toBe(''); await pass(3_000); says = 'On the windowsill.'
      const said = await sayAt('How many plum pies did we set aside?', -21)
      if (answer) expect(said).toContain(answer); else expect(said).toBe('')
    })
    it('also with a read-back open and a soft stray word of the room between', async () => {
      await puts(...CLOCK); odds = 5; says = ''
      does = () => delivery.ask(talk.turn()!, { agents: ['Harbor'], words: talk.turn()!.heard })
      await sayAt('Where is the brass cloth?', -21); await heardAll(); await pass(3_000)
      odds = -5; await sayAt('over there', -38); await pass(2_000); says = 'On the windowsill.'
      expect(await sayAt('Where did we put the brass clock?', -21)).toContain('windowsill')
    })
    it('nor one from further off, or one in a talk in which others were heard', async () => {
      await puts(...CLOCK); expect(await sayAt('Where did we put the brass clock?', -38)).toBe('')
      await puts(...CLOCK, false, others); odds = -5; expect(await sayAt('Where did we put the brass clock?', -21)).toBe('')
    })
  })
  it('words made out after the end, with nothing said behind it, break nothing', async () => {
    await talk.close(); odds = 5; await open(new Book(folder()), whom)
    await sayAt('how is Falcon', -21); await heardAll(); await over(); odds = -6
    expect(await sayAt('They moved the desk over there.', -21)).toBe('')
    expect(broken()).toEqual([])
  })
})

// A turn that failed by an error of Chief's own was silence: nobody knew whether they had been heard (2027-01-02).
describe('a turn in which Chief itself breaks', () => {
  const breaks = (): void => { does = () => { throw new TypeError('the barn is red') } }
  it.each([['How much is a ticket for a child?', "I couldn't make that out. Once more?"], ['Vé cho trẻ em bao nhiêu tiền?', 'Chưa nghe ra câu đó. Nói lại giúp nhé?']])('asks for their words once more: "%s"', async (words, said) => {
    talk.line({ touch: 'talk' }); breaks()
    expect(await say(words)).toBe(said)
    expect(logged.filter((one) => one.includes('a turn failed'))).toEqual(['talk: a turn failed: TypeError'])
    expect(steps.filter(({ kind }) => kind === 'fault').map(({ code }) => code![0])).toEqual([expect.stringMatching(/^TypeError at [\w.-]+\.ts:\d+$/)])
    expect(`${logged.join(' ')} ${JSON.stringify(steps.filter(({ kind }) => kind === 'fault'))}`).not.toContain('barn')
    await heardAll(); says = 'Nine euros.'
    expect(await say(words)).toBe('Nine euros.')
  })
  it('but not where it had sent something: they would send that twice', async () => {
    talk.line({ touch: 'talk' })
    does = async () => { await delivery.tell(talk.turn(), { agents: ['Harbor'], message: 'Paint the gate green.', words: talk.turn()!.heard }); throw new TypeError('x') }
    expect(await say('Tell Harbor to paint the gate green.')).not.toContain('Once more')
    expect(devices.sends).toHaveLength(1)
  })
  // "Chief, be quiet until Monday at eight." had silence three times, and no quiet: the turn that held the wish broke, and nothing was said of either (2027-01-02).
  const HOUR = 3_600_000
  it.each([['What time does the fair open?', "Quiet for an hour."], ['Hội chợ mở cửa lúc mấy giờ?', 'Im lặng trong một tiếng.']])('with a wish for quiet in it, it is quiet all the same, and they hear so: "%s"', async (words, said) => {
    talk.line({ touch: 'talk' })
    does = async () => { talk.turn()!.hush = Date.now() + HOUR; throw new TypeError('x') }
    expect(await say(words)).toBe(said)
    expect(devices.clips.at(-1)).toMatchObject({ quiet: new Date(2026, 11, 31, 15, 0).toISOString(), ends: true })
  })
  it('and what they asked beside the quiet is not passed over', async () => {
    talk.line({ touch: 'talk' }); breaks()
    expect(await say('What time does the fair open? And be quiet for an hour.')).toBe("That isn't done yet. Quiet for an hour.")
  })
  it('says so behind "Just a second." too', async () => {
    talk.line({ touch: 'talk' })
    does = async () => { await new Promise((done) => setTimeout(done, 5_000)); throw new TypeError('x') }
    const from = devices.clips.length
    await say('What time does the fair open?'); await pass(6_000)
    expect(clips(from)).toMatch(/^.+ I couldn't make that out\. Once more\?$/)
  })
  it('and to who taps and asks while it is quiet', async () => {
    talk.line({ touch: 'talk' })
    expect(await say('Be quiet for an hour.')).toBe('Quiet for an hour.')
    await heardAll(); await over(); await pass(60_000)
    talk.line({ touch: 'talk' }); breaks()
    expect(await say('What time does the fair open?')).toBe("I couldn't make that out. Once more?")
  })
  it('where their words were put together with those before them as well', async () => {
    talk.line({ touch: 'talk' })
    does = () => new Promise((done) => setTimeout(done, 3_000))
    talk.line({ heard: { id: `o${++voices}`, text: 'What time does the fair open' } }); await pass(200)
    const agents = reader.agents.bind(reader)
    let left = Infinity
    vi.spyOn(reader, 'agents').mockImplementation(() => { if (--left === 0) throw new TypeError('x'); return agents() })
    talk.line({ heard: { id: `o${++voices}`, text: 'on Sunday?' } }); left = 1
    const from = devices.clips.length
    await pass(2_000)
    expect(logged.filter((one) => /failed/.test(one))).toHaveLength(1)
    expect(clips(from)).toBe("I couldn't make that out. Once more?")
  })
  describe('as it sends', () => {
    const order = () => delivery.tell(talk.turn(), { agents: ['Harbor'], message: 'Paint the gate green.', words: talk.turn()!.heard })
    it('says that it cannot tell where that is not known, and not that it is on its way', async () => {
      talk.line({ touch: 'talk' })
      vi.spyOn(devices, 'send').mockImplementation(() => { throw new TypeError('x') }); does = order
      expect(await say('Tell Harbor to paint the gate green.')).toBe("I can't tell whether that got there.")
    })
    it('asks for their words once more where nothing of it went', async () => {
      talk.line({ touch: 'talk' })
      does = async () => { await delivery.tell(talk.turn(), { agents: ['Nobody'], message: 'Paint the gate green.', words: talk.turn()!.heard }); throw new TypeError('x') }
      expect(await say('Tell Harbor to paint the gate green.')).toBe("I couldn't make that out. Once more?")
    })
    it('and says what came of it where it was still going', async () => {
      talk.line({ touch: 'talk' })
      const send = devices.send.bind(devices)
      vi.spyOn(devices, 'send').mockImplementation(async (...all) => { await new Promise((done) => setTimeout(done, 300)); return send(...all) })
      does = async () => { void order().catch(() => {}); await new Promise((done) => setTimeout(done, 100)); throw new TypeError('x') }
      expect(await say('Tell Harbor to paint the gate green.')).toMatch(/Harbor/)
      expect(devices.sends).toHaveLength(1)
    })
  })
  describe('before a turn of it begins', () => {
    /** The next that asks who is there breaks, once. */
    const breaksOnce = (): void => {
      const agents = reader.agents.bind(reader)
      let isBroken = false
      vi.spyOn(reader, 'agents').mockImplementation(() => { if (isBroken) return agents(); isBroken = true; throw new TypeError('the barn is red') })
    }
    it.each([['How much is a ticket for a child?', "I couldn't make that out. Once more?"], ['Vé cho trẻ em bao nhiêu tiền?', 'Chưa nghe ra câu đó. Nói lại giúp nhé?'], ['Tell Harbor to paint the gate green.', "I couldn't make that out. Once more?"]])('asks for their words once more too, and nothing goes: "%s"', async (words, said) => {
      talk.line({ touch: 'talk' }); breaksOnce()
      expect(await say(words)).toBe(said)
      expect(devices.sends).toEqual([])
      expect(logged.filter((one) => /failed|could not be taken/u.test(one))).toEqual(['talk: what came in could not be taken: TypeError'])
      expect(`${logged.join(' ')} ${JSON.stringify(steps.filter(({ kind }) => kind === 'fault'))}`).not.toMatch(/barn|ticket|trẻ em|gate/)
      await heardAll(); says = 'Nine euros.'
      expect(await say('How much is a ticket for a child?')).toBe('Nine euros.')
    })
    it('and lets nothing go that is still thought about, as the words may have called it off', async () => {
      talk.line({ touch: 'talk' })
      does = async () => { await new Promise((done) => setTimeout(done, 3_000)); await delivery.tell(talk.turn(), { agents: ['Harbor'], message: 'Paint the gate green.', words: talk.turn()?.heard ?? '' }) }
      talk.line({ heard: { id: `o${++voices}`, text: 'Could Harbor maybe paint the gate green?' } }); await pass(200)
      breaksOnce()
      expect(await say("No, don't.")).toBe("I couldn't make that out. Once more?")
      await pass(5_000)
      expect(devices.sends).toEqual([])
    })
    it('but says nothing where nobody was in a talk, or nothing was made out', async () => {
      breaksOnce()
      talk.line({ touch: 'talk' })
      expect(await say('')).toBe('')
      await over(); await pass(60_000)
      const from = devices.clips.length
      breaksOnce()
      expect(() => { talk.line({ heard: { id: `o${++voices}`, text: 'How much is a ticket?' } }) }).not.toThrow()
      await pass(1_000)
      expect(clips(from)).toBe('')
    })
  })
})

describe('a wish for quiet that they never heard the answer of', () => {
  it.each([
    ['Chief, be quiet until Monday at eight.', 'Quiet until Monday at 8.'], ['Chief, be quiet for two hours.', 'Quiet for 2 hours.'], ['Be quiet until Monday at eight.', 'Quiet until Monday at 8.'], ['Chief, be quiet until Monday at eight. The red tulips.', 'Quiet until Monday at 8.'],
    ['Chief, im lặng hai tiếng nhé.', 'Im lặng trong 2 tiếng.'],
  ])('leaves the next one to code, with its own time: "%s"', async (words, said) => {
    talk.line({ touch: 'talk' })
    // The model took it for quiet, and they went on before they heard so.
    does = async () => { talk.turn()!.hush = Date.now() + 3_600_000; await new Promise((done) => setTimeout(done, 3_000)) }
    talk.line({ heard: { id: `o${++voices}`, text: 'Hold all calls.' } }); await pass(500)
    expect(given).toHaveLength(1)
    expect(await say(words)).toBe(said)
    // What is said beside it is still read by the model, and nobody hears more of it.
    if (!words.includes('tulips')) expect(given).toHaveLength(1)
    expect(devices.clips.at(-1)).toMatchObject({ ends: true })
  })
  it('and so behind a question that they went on from', async () => {
    talk.line({ touch: 'talk' })
    does = () => new Promise((done) => setTimeout(done, 3_000))
    talk.line({ heard: { id: `o${++voices}`, text: 'What time does the fair open? And be quiet for an hour.' } }); await pass(500)
    says = 'It opens at nine.'
    expect(await say('Chief, be quiet until Monday at eight.')).toMatch(/Quiet until Monday at 8\.$/)
  })
  it('and holds where the next words have none', async () => {
    talk.line({ touch: 'talk' })
    does = () => new Promise((done) => setTimeout(done, 3_000))
    talk.line({ heard: { id: `o${++voices}`, text: 'What time does the fair open? And be quiet for an hour.' } }); await pass(500)
    expect(await say('Tell Harbor to paint the gate green.')).toMatch(/Quiet for an hour\.$/)
  })
})

describe('quiet for a time that everybody says', () => {
  it.each([['Chief, be quiet until midnight.', 'Quiet until midnight.'], ['Be quiet for a day.', 'Quiet until tomorrow at 2.'], ['Be quiet until next week.', 'Quiet until Monday at 9.'], ['Be quiet until after lunch.', 'Quiet until tomorrow at 1:30.'], ['Be quiet until I say so.', 'Quiet until midnight.'], ['Im lặng đến tuần sau nhé.', 'Im lặng tới 9 giờ sáng thứ hai.']])('is set by code, and they hear it: "%s"', async (words, said) => {
    talk.line({ touch: 'talk' }); says = 'Noted.'
    expect(await say(words)).toBe(said)
    expect(given).toHaveLength(0)
    expect(devices.clips.at(-1)).toMatchObject({ ends: true })
  })
  it.each([['No news until three.', 'Quiet for an hour.'], ['No updates for twelve hours.', 'Quiet until tomorrow at 2 am.'], ['No updates until midnight.', 'Quiet until midnight.'], ['Đừng báo tin gì đến nửa đêm.', 'Im lặng tới nửa đêm.']])('and so is no news, which is no rule, and ends as any quiet: "%s"', async (words, said) => {
    await talk.close(); await open(new Book(folder()), async () => 9)
    talk.line({ touch: 'talk' })
    expect(await say(words)).toBe(said); expect(given).toHaveLength(0)
    await heardAll(); await over(); await pass(60_000)
    talk.line({ touch: 'talk' })
    expect(await say('You can talk again.')).toMatch(/Speaking up again|Nói lại đây/)
  })
  it.each(['Docs and Falcon, no updates until Monday.', 'Tell Falcon and Harbor, no updates until Monday.', 'Tell Falcon to print it, and no updates until Monday.'])('but not with an order or an agent beside it: "%s"', async (words) => {
    await talk.close(); await open(new Book(folder()), async () => 9)
    talk.line({ touch: 'talk' })
    expect(await say(words)).not.toMatch(/Quiet (?:until|for)/)
  })
  it('and no news is left with the room where it is somebody else who is meant', async () => {
    await talk.close(); await open(new Book(folder()), async () => -9)
    talk.line({ touch: 'talk' }); await say('What is Falcon doing?')
    expect(await say('No updates until Monday.')).not.toMatch(/Quiet/)
  })
  it('and one that no rule can place has the time that the model sets, or an hour', async () => {
    talk.line({ touch: 'talk' }); says = 'Noted.'
    expect(await say('Be quiet until the ferry lands.')).toBe('Quiet for an hour.')
    expect(given).toHaveLength(1)
    await heardAll(); await over(); await pass(60_000)
    talk.line({ touch: 'talk' })
    does = async () => { talk.turn()!.hush = Date.now() + 20 * 60_000 }
    expect(await say('Be quiet until the cake is done.')).toBe('Quiet for 20 minutes.')
  })
  it.each([['You can talk again.', 'Speaking up again.'], ["I'm back.", 'Speaking up again.'], ['You may speak.', 'Speaking up again.'], ['Nói lại được rồi.', 'Nói lại đây.'], ['Anh về rồi.', 'Nói lại đây.']])('is over by "%s", with no model asked whether it is', async (words, said) => {
    talk.line({ touch: 'talk' })
    await say('Be quiet until midnight.'); await heardAll(); await over(); await pass(60_000)
    talk.line({ touch: 'talk' }); says = 'Noted.'
    expect(await say(words)).toBe(said)
    expect(Date.parse(devices.clips.at(-1)!.quiet!)).toBeLessThanOrEqual(Date.now())
  })
})
it.each([['No deploys until after lunch.', 'Got it. No deploys until 1:30 pm.'], ['No deploys until after dinner.', 'Got it. No deploys until 8 pm.'], ['Đừng deploy đến sau bữa trưa.', 'Đã rõ. Không deploy đến 1 giờ 30 trưa.']])('a rule is not asked about how long where that stands in it: "%s"', async (words, said) => {
  vi.setSystemTime(new Date(2026, 11, 31, 9, 0))
  await talk.close(); await open(new Book(folder()), async () => 9)
  talk.line({ touch: 'talk' })
  expect(await say(words)).toBe(said)
})
