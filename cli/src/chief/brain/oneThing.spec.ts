/** While something is being talked over, nothing of another agent's comes behind an answer or an order: it comes once that is done (2026-12-31). Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import type { AskOptions } from './session.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const QUESTION = 'The market sign is ready: should it show a fish or a crab?'
let devices: FakeDevices, decisions: Decisions, talk: Talk, gives: string, tells: string | undefined, tellsNext: string | undefined, bakery: ChiefAgent, isUrgent: boolean, isWritten: boolean, offers: string | undefined, decides: string | undefined, hears: number, dir: string, its: FakeReader, thinksMs: number
/** Chief as it starts, also once more on what it had written down. */
const start = async (): Promise<void> => {
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book, reader: its, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader: its, decisions, devices })
  talk = openTalk({
    book, reader: its, decisions, notes, delivery, devices, log: () => {},
    session: { ask: async (text: string, { onText }: Partial<AskOptions> = {}) => {
      if (tells) { const message = tells; tells = undefined; await delivery.tell(talk.turn()!, { agents: ['Site'], message, words: talk.turn()!.heard }) }
      if (decides) { const option = decides; decides = undefined; await delivery.decide(talk.turn()!, { decision: decisions.open().find(({ topic }) => topic === 'guest pass')!.id, option, words: talk.turn()!.heard }) }
      if (tellsNext) { const message = tellsNext; tellsNext = undefined; await delivery.tell(talk.turn()!, { agents: ['Garden'], message, words: talk.turn()!.heard }) }
      if (thinksMs) await new Promise((done) => { setTimeout(done, thinksMs) })
      // As it writes: they hear its first sentence before the rest is there.
      if (isWritten) for (const part of [gives.replace(/(?<=[.?!] )[^]*$/, ''), gives.replace('</say>', ' ')]) { onText?.(part, false); await new Promise((done) => { setTimeout(done, 1_500) }) }
      return { text: offers ? `${gives}<offer code="${/code="(\w+)"/.exec(text)?.[1]}" to="Site">${offers}</offer>` : gives, tokens: 1 }
    }, close: async () => {} },
    whom: async () => 4, isUrgent: () => isUrgent, trace: (step) => step.id ?? `t${++hears}`,
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
}
/** What Bakery asks opens, and Chief comes for it. */
const comes = async (due?: Date): Promise<void> => {
  its.write(bakery, 'agent', QUESTION)
  decisions.add({ kind: 'design', agent: bakery.id, message: 1, question: QUESTION, options: ['A fish', 'A crab'], facts: [], spoken: QUESTION, pick: 0, why: 'x', yes: 0, topic: 'market sign', ...(due && { due: due.toISOString() }) })
  talk.changed(); await pass(25_000)
  expect(devices.clips.at(-1)?.text).toMatch(/market sign/i)
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new FakeDevices(); gives = '<say></say>'; tells = tellsNext = undefined; isUrgent = isWritten = false; offers = decides = undefined; hears = thinksMs = 0
  dir = folder(); its = new FakeReader()
  bakery = ['Site', 'Garden', 'Bakery'].map((name) => its.add(name))[2]!
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string, answer = ''): Promise<string> => {
  gives = `<say>${answer}</say>`
  const from = devices.clips.length; talk.line({ heard: { id: randomUUID(), text, ms: 2_000 } }); await pass(8_000)
  return devices.clips.slice(from).map((one) => one.text).join(' ')
}
const TURNS = [
  ['How is Garden doing?', '[calm] The map has three rivers by now.'],
  ['Why does that take so long?', '[calm] The river was drawn twice.'],
  ['And the other one?', '[calm] The price list has two pages.'],
] as const

describe('something of theirs is being talked over', () => {
  beforeEach(() => comes())
  it('no answer carries what Chief came for, and it comes once they are done with that', async () => {
    for (const [words, answer] of TURNS) {
      const heard = await say(words, answer)
      expect(heard).toContain(answer.replace('[calm] ', ''))
      expect(heard).not.toMatch(/fish|crab|Bakery/)
    }
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it.each([false, true])('an order is done with no word of it, and it comes as they take note of that (urgent: %s)', async (urgent) => {
    isUrgent = urgent; tells = 'Draft a lunch invitation for noon.'
    const heard = await say('Tell Site to draft a lunch invitation for noon.')
    expect(devices.sends).toHaveLength(1)
    expect(heard).toMatch(/Site/)
    expect(heard).not.toMatch(/fish|crab|Bakery/)
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it('what is urgent comes behind no answer either', async () => {
    isUrgent = true
    for (const [words, answer] of TURNS) expect(await say(words, answer)).not.toMatch(/fish|crab|Bakery/)
    expect(await say('How fast do you usually answer?')).toMatch(/^(?:\[\w+\] )?I usually answer in a few seconds\. Looking things up can take longer\.$/)
    expect(await say('What waits?')).toMatch(/fish|market sign/)
  })
  it('what is urgent comes a minute after they fell silent', async () => {
    isUrgent = true
    await say(...TURNS[0])
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    await pass(2 * 60_000)
    expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/Bakery|market sign/)
  })
  it('they say no more: it comes again soon after that talk, and does not rest for an hour', async () => {
    await say(...TURNS[0])
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    await pass(11 * 60_000)
    expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toContain('Bakery')
  })
  it('a yes to "Got a minute?" has it said at once', async () => {
    expect(await say('Yes.')).toContain('a fish or a crab?')
  })
})

const ORDER = 'Tell Site to draft a lunch invitation for noon.', MESSAGE = 'Draft a lunch invitation for noon.', ASKS = /a fish or a crab\?/
describe('what Chief came for is not lost behind an order of theirs', () => {
  /** All that was said within [ms]. */
  const within = async (ms: number): Promise<string> => { const from = devices.clips.length; await pass(ms); return devices.clips.slice(from).map((one) => one.text).join(' ') }
  const order = async (): Promise<string> => { tells = MESSAGE; const heard = await say(ORDER); expect(heard).not.toMatch(/fish|crab|market sign/); return heard }
  /** It is 12:00. */
  const at = (hour: number, minute: number): Date => new Date(2026, 11, 29, hour, minute)

  it('the agent did not take the order: they are asked whether to send it again, and nothing else', async () => {
    await comes()
    devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
    expect(await order()).toMatch(/That did not reach Site\..*Send it again\?$/)
  })
  it('the agent took it after half a minute: one line as it goes, one as it is there, and then it comes', async () => {
    await comes()
    let landed = (_: { ok: boolean }): void => {}
    devices.taking = () => new Promise((done) => { landed = done })
    tells = MESSAGE
    const from = devices.clips.length
    talk.line({ heard: { id: randomUUID(), text: ORDER, ms: 2_000 } }); await pass(32_000)
    landed({ ok: true }); await pass(5_000)
    expect(devices.clips.slice(from).map((one) => one.text)).toEqual([expect.stringMatching(/^[^.]+\.$/), expect.stringMatching(/Site/)])
    expect(await say('Okay, thanks.')).toMatch(ASKS)
  })
  it('they speak into the answer as it is still written: "Sent to Site!" was heard, and the rest never', async () => {
    await comes()
    tells = MESSAGE; thinksMs = 5_000
    talk.line({ heard: { id: randomUUID(), text: `${ORDER} And how is Garden doing?`, ms: 2_000 } }); await pass(3_000)
    expect(devices.sends).toHaveLength(1)
    expect(devices.pieces.at(-1)).toMatchObject({ text: expect.stringMatching(/Site/), more: true })
    thinksMs = 0
    expect(await say('Okay, thanks.')).toMatch(ASKS)
  })
  it('they were asked whose work they mean: it waits behind that answer too', async () => {
    for (const one of its.agents().filter(({ name }) => name !== 'Bakery')) its.write(one, 'person', 'make the button a bit larger please', { state: 'working' })
    await comes()
    expect(await say('Would blue suit it better?', '[curious] Which one, Site or Garden?')).toMatch(/^Which one, /)
    expect(await say('Garden.', '[calm] It is nearly there.')).toMatch(/nearly there\.$/)
    expect(await say('Okay.')).toMatch(ASKS)
  })
  it('two orders, and the second is slow: all that they heard is written down', async () => {
    await comes()
    let landed = (_: { ok: boolean }): void => {}
    const [site] = its.agents()
    devices.taking = ({ agentId }) => (agentId === site!.id ? Promise.resolve({ ok: true }) : new Promise((done) => { landed = done }))
    tells = MESSAGE; tellsNext = 'Water the roses.'
    talk.line({ heard: { id: randomUUID(), text: `${ORDER} And tell Garden to water the roses.` } }); await pass(32_000)
    landed({ ok: true }); await pass(8_000)
    const heard = devices.clips.map((one) => one.text).slice(1).join(' '), kept: string[] = []
    new Book(dir).news('talk', (line) => { const { said, sent } = line as unknown as { said: string; sent?: unknown }; if (sent) kept.push(said) })
    expect(kept).toEqual([heard])
  })
  it.each(['Yes.', 'Yes, go ahead.', 'Sure, go on.'])('a yes to "Got a minute?" after it has it said, and answers nothing: "%s"', async (words) => {
    await comes(); await order()
    expect(await say(words)).toMatch(ASKS)
    expect(devices.sends).toHaveLength(1)
  })
  it('its time is set: it comes a minute after they fell silent', async () => {
    await comes(at(15, 0)); isUrgent = true; await order()
    talk.line({ over: 'silence' })
    expect(await within(50_000)).toBe('')
    expect(await within(70_000)).toMatch(/market sign/)
  })
  it.each(['tap', 'end'] as const)('its time is set, and they end the talk (%s): it comes while there is time to act', async (how) => {
    await comes(at(12, 50)); await order()
    talk.line({ over: how })
    expect(await within(30 * 60_000)).toBe('')
    expect(await within(8 * 60_000)).toMatch(/market sign/)
  })
  it('nor as Chief starts anew after that', async () => {
    await comes(at(12, 50)); await order()
    talk.line({ over: 'tap' }); await pass(1_000)
    await talk.close(); decisions.stop(); await start()
    expect(await within(30 * 60_000)).toBe('')
    expect(await within(8 * 60_000)).toMatch(/market sign/)
  })
  it('its time is up before that minute is: it comes at once', async () => {
    await comes(at(12, 2)); await order()
    await pass(30_000)
    talk.line({ over: 'silence' })
    expect(await within(20_000)).toMatch(/market sign/)
  })
  it('what they heard is not said once more for its time', async () => {
    await comes(at(12, 50)); await order()
    expect(await say('Okay.')).toMatch(ASKS)
    talk.line({ over: 'silence' })
    expect(await within(45 * 60_000)).not.toMatch(/market sign/)
  })
})

describe('nothing of another agent stands behind an answer, whoever would put it there', () => {
  const NONE = /fish|crab|Bakery|market sign|minute\?/i
  it.each([false, true])('the answer is said as it is written: with its end nothing is done yet (urgent: %s)', async (urgent) => {
    await comes(); isWritten = true; isUrgent = urgent
    for (const [words, answer] of TURNS) {
      const heard = await say(words, answer)
      expect(heard).toContain(answer.replace('[calm] ', ''))
      expect(heard).not.toMatch(NONE)
    }
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it('two sentences, as they are written', async () => {
    await comes(); isWritten = true
    const heard = await say('How is Garden doing?', '[calm] The map has three rivers by now. The fourth comes at noon.')
    expect(heard).toContain('The fourth comes at noon.')
    expect(heard).not.toMatch(NONE)
  })
  it.each(['How fast do you usually answer?', 'What voice do you use?'])('to "Got a minute?" they ask of Chief itself: that is answered, and it is not asked again ("%s")', async (words) => {
    await comes()
    const heard = await say(words)
    expect(heard).toMatch(/seconds|voice/)
    expect(heard).not.toMatch(NONE)
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it('they want what Chief offered to pass on called off: what they had been asked long before that is not asked again', async () => {
    await comes()
    expect(await say('Yes.')).toContain('a fish or a crab?')
    await say(...TURNS[0]); offers = 'Put the new prices on the home page.'
    expect(await say('The home page has the old prices.', 'Should I tell Site to put the new prices on the home page?')).toContain('home page?')
    offers = undefined
    const heard = await say('No.')
    expect(devices.sends).toHaveLength(0)
    expect(heard).toMatch(/Nothing sent|Okay/)
    expect(heard).not.toMatch(NONE)
    expect(decisions.open()).toHaveLength(1)
  })
  // Round after round the question that they had heard stood behind "Nothing sent." once more (2026-12-31).
  const CALLED_OFF = [['Tell Site to delete the old picnic draft.', 'Delete the old picnic draft.', 'Actually, no need.'], ['Tell Site to pay the printer\'s invoice.', 'Pay the printer\'s invoice.', 'Don\'t send that to Site.'], ['Tell Site to publish the tulip newsletter.', 'Publish the tulip newsletter.', 'Cancel that request to Site.'], ['Tell Site to delete the old picnic draft.', 'Delete the old picnic draft.', 'No.'], ['Bảo Site xoá bản nháp cũ.', 'Xoá bản nháp cũ.', 'Thôi khỏi.']] as const
  it.each(CALLED_OFF.flatMap((one) => [[...one, 0], [...one, 1]] as const))('an order that is read back is called off: the question they have heard is not read again: "%s" (%s) "%s", %i turns behind it', async (words, message, off, between) => {
    await comes()
    expect(await say('Yes.')).toContain('a fish or a crab?')
    if (between) await say(...TURNS[0])
    tells = message
    expect(await say(words)).toMatch(/\?$/)
    const heard = await say(off)
    expect(devices.sends).toHaveLength(0)
    expect(heard).toMatch(/Nothing sent|Okay|Chưa gửi|Được/)
    expect(heard).not.toMatch(NONE)
    expect(decisions.open()).toHaveLength(1)
    // It waits on, and they hear it as they ask.
    expect(await say(words.startsWith('Bảo') ? 'Đọc lại câu hỏi của Bakery đi.' : 'What does Bakery want?')).toMatch(/fish.*crab/)
  })
  // "What's the downside of circles?" was answered, and the question that they had just heard was read once more, with what Chief would take (2026-12-31).
  it.each(["What's the downside of a fish?", 'Who asked for that sign?', 'Tell me more about it.', 'Is the fish harder to paint?'].flatMap((words) => ['', ' Fish or crab?', ' Should it show a fish or a crab?', ' So, a fish or a crab? I would take the fish.'].map((more) => [words, more] as const)))('they ask more of a question they have heard: the answer is the end, and their next words are still its answer: "%s" (the model adds "%s")', async (words, more) => {
    await comes()
    expect(await say('Yes.')).toContain('a fish or a crab?')
    const heard = await say(words, `[calm] The paint has to dry for a day.${more}`)
    expect(heard).toMatch(/dry for a day\.$/)
    expect(heard).not.toContain('?')
    expect(decisions.open()).toHaveLength(1)
    await say('A crab.')
    expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/crab/i) }])
  })
  it.each(['Sorry, which two?', 'What was that about the sign?', 'What was it you wanted to know?', 'What am I choosing between?', 'What is there to choose?', 'Chọn giữa gì với gì?'])('they ask what there is to choose: it is read again: "%s"', async (words) => {
    await comes()
    await say('Yes.')
    expect(await say(words, '[calm] It is about the sign for the market. A fish or a crab?')).toMatch(/fish or a crab\?/)
  })
  it.each([
    ['A fish or a crab? The crab needs two days more.', 'The crab needs two days more.'], ['A fish or a crab? The fish is my pick.', ''], ['A fish or a crab? My pick would be the fish.', ''],
    ['A fish or a crab? Or should it show a fish and a crab on two boards?', 'Or should it show a fish and a crab on two boards?'], ['Do you mean the fish or the crab?', 'Do you mean the fish or the crab?'],
    ['Which one, the fish or the crab?', ''], ['So which should it be, the fish or the crab?', ''],
  ])('of what stands behind the answer the question goes, and what Chief would take, and nothing else: "%s"', async (more, stays) => {
    await comes()
    await say('Yes.')
    expect(await say('How long does the fish take to dry?', `[calm] The paint dries in a day. ${more}`)).toBe(['The paint dries in a day.', stays].filter(Boolean).join(' '))
  })
  it('what they ask of something else goes to the agent of the question only with their yes', async () => {
    its.write(bakery, 'agent', `The door of the stall does not open well. ${QUESTION}`)
    decisions.add({ kind: 'design', agent: bakery.id, message: 1, question: QUESTION, options: ['A fish', 'A crab'], facts: [], spoken: QUESTION, pick: 0, why: 'x', yes: 0, topic: 'market sign' })
    talk.changed(); await pass(25_000)
    await say('Yes.')
    await say('When does the fair open?', '[calm] I have not seen anything on that.')
    expect(devices.sends).toHaveLength(0)
  })
  it('they do not know what it is about: it is told, and they are asked', async () => {
    await comes()
    await say('Yes.')
    expect(await say('What is this about?', '[calm] Bakery paints the sign for the market. Should it show a fish or a crab?')).toMatch(/fish or a crab\?/)
  })
  it('called off by the name of another agent it is not that order: that one stays before them', async () => {
    tells = 'Delete the old picnic draft.'
    await say('Tell Site to delete the old picnic draft.')
    expect(await say("Don't send that to Garden.")).not.toMatch(/^Nothing sent\.$/)
    expect(devices.sends).toHaveLength(0)
  })
  it.each(['Leave it to Site.', 'Leave that to Site.', "It doesn't matter to Site.", 'Để đó cho Site.', "Don't cancel that request to Site."])('words with its name that call no message off are no such no: "%s"', async (words) => {
    tells = 'Delete the old picnic draft.'
    expect(await say('Tell Site to delete the old picnic draft.')).toMatch(/\?$/)
    expect(await say(words, '[calm] Let me see.')).not.toMatch(/Nothing sent|Chưa gửi gì/)
    expect(devices.sends).toHaveLength(0)
  })
  it.each(['Stop Site.', 'Dừng Site lại.'])('nor is a stop by its name: it goes, and a yes behind it deletes nothing: "%s"', async (words) => {
    tells = 'Delete the old picnic draft.'
    expect(await say('Tell Site to delete the old picnic draft.')).toMatch(/\?$/)
    expect(await say(words)).not.toMatch(/Nothing sent|Chưa gửi gì/)
    await say('Yes.')
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual([expect.stringMatching(/^(?:Please stop what you are doing|Dừng việc đang làm nhé)\.$/)])
  })
  it.each(["Don't send that to Site yet.", 'Stop that message to Site.', 'Skip that for Site.', 'Đừng gửi tin đó cho Site.'])('and these are: "%s"', async (words) => {
    tells = 'Delete the old picnic draft.'
    await say('Tell Site to delete the old picnic draft.')
    expect(await say(words)).toMatch(/Nothing sent|Chưa gửi/)
    expect(devices.sends).toHaveLength(0)
  })
  // "What time did Docs put on the invitation?" "Noon, as you asked. garden asks: The rose page background is pale. ... Tide chart or bird list? I'd say bird list." (2026-12-31)
  it.each([
    ['What time did Site put on the invitation?', 'Noon, as you asked.'], ['What did those two suggest?', 'Site would take the blue one, and Garden the green one.'],
  ].flatMap(([words, answer]) => ['Bakery asks: The market sign is ready. Should it show a fish or a crab? I would say the fish.', 'Bakery asks: a fish or a crab?', 'And the market sign: a fish or a crab?'].map((more) => [words!, answer!, more] as const)).flatMap((one) => [[...one, false], [...one, true]] as const))('what they ask of the work of one is answered with that alone: "%s" "%s" (the model adds "%s", as it is written: %s)', async (words, answer, more, written) => {
    await comes(); tells = MESSAGE; await say(ORDER)
    isWritten = written
    const heard = await say(words, `[calm] ${answer} ${more}`)
    expect(heard.replace(/^\[\w+\] /, '')).toBe(answer)
    expect(decisions.open()).toHaveLength(1)
  })
  const OF_OTHERS = ['Bakery still needs your pick for the market sign.', 'Bakery asks: a fish or a crab?', 'And the market sign is waiting: a fish or a crab?']
  it.each(OF_OTHERS.flatMap((more) => [[more, false], [more, true]] as const))('nor what the model adds of it: "%s" (as it is written: %s)', async (more, written) => {
    await comes(); isWritten = written
    const heard = await say('How is Garden doing?', `[calm] The map has three rivers by now. ${more}`)
    expect(heard).toContain('three rivers by now.')
    expect(heard).not.toMatch(NONE)
    expect(await say('Okay, thanks.')).toContain('a fish or a crab?')
  })
  it('what Chief would take of what they asked about is the answer, whatever stands before it', async () => {
    await comes()
    expect(await say('Which river should Garden draw?', '[calm] There are three. Bakery still needs your pick for the market sign. I would take the longest river.')).toBe('There are three. I would take the longest river.')
  })
  it('nor where nothing had been begun of it: it stands in the list alone', async () => {
    decisions.add({ kind: 'design', agent: bakery.id, message: its.write(bakery, 'agent', QUESTION).n, question: QUESTION, options: ['A fish', 'A crab'], facts: [], spoken: QUESTION, pick: 0, why: 'x', yes: 0, topic: 'market sign' })
    talk.line({ touch: 'talk' }); await pass(50)
    expect(await say('How is Garden doing?', `[calm] The map has three rivers by now. ${OF_OTHERS[0]}`)).not.toMatch(NONE)
  })
  it.each([
    ['What does Bakery need from me?', '[calm] Its stall opens at noon. Bakery needs your pick for the market sign.'],
    ['How are Garden and Bakery doing?', '[calm] The map has three rivers by now. Bakery needs your pick for the market sign.'],
    ['Is anything on the market sign still open?', '[calm] The paint is dry. Bakery needs your pick for the market sign.'],
    ['How is everybody doing?', '[calm] Garden drew three rivers. Bakery needs your pick for the market sign.'],
    ['What is still open for me today?', '[calm] Garden is done. Bakery needs your pick for the market sign.'],
    ['Who else needs me?', '[calm] Garden is done. Bakery needs your pick for the market sign.'],
  ])('what they asked for they hear: "%s"', async (words, answer) => {
    await comes()
    expect(await say(words, answer)).toMatch(/market sign|a fish or a crab/)
  })
  it.each([false, true])('nor is what belongs to the answer left out for the name in it (as it is written: %s)', async (written) => {
    await comes(); isWritten = written
    expect(await say('Where is the map now?', '[calm] The map is done. Garden sent it to Bakery an hour ago.')).toContain('Garden sent it to Bakery an hour ago.')
  })
  it('and what else it needs is not said either', async () => {
    await comes()
    expect(await say('Where is the map now?', '[calm] The map is done. Bakery is still waiting for you, by noon.')).not.toMatch(NONE)
  })

  /** It stands in the list alone, and nothing was begun of it. */
  const waits = async (question = QUESTION, options = ['A fish', 'A crab'], topic = 'market sign'): Promise<void> => {
    decisions.add({ kind: 'design', agent: bakery.id, message: its.write(bakery, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, why: 'x', yes: 0, topic })
    talk.line({ touch: 'talk' }); await pass(50)
  }
  const PICKS = 'Bakery needs your pick for the market sign.'
  it.each([
    ['two words of its question say nothing of it', 'How is Garden doing?', 'Garden drew it twice.', 'The map is ready and shows three rivers.'],
    ['another agent waits for it, and not they', 'Why is the map late?', 'It is not finished yet.', 'Garden is waiting for Bakery.'],
    ['it was asked, and asks nothing', 'What did Garden do about the paint?', 'It ran out of paint.', 'It asked Bakery for more.'],
    ['it wants what they ask about', 'Where is the map now?', 'It is still at the desk.', 'Bakery is waiting for the map as well.'],
    ['Chief offers to ask it', 'Where is the blue paint?', 'Nobody has told me that.', 'Should I ask Bakery?', /Bakery/],
    ['Chief asks whether that is the one', 'Where is the blue paint?', 'There is some at two of them.', 'Do you mean the paint of Bakery?'],
    ['where that is, by the words of a matter', 'How is Garden doing?', 'The map is done.', 'It is at the market sign now.'],
    ['and a matter stands behind it', 'How is Garden doing?', 'The map is ready and shows three rivers.', `The fourth comes at noon. ${PICKS}`, /comes at noon\.$/],
  ] as Array<[string, string, string, string, RegExp?]>)('what belongs to the answer stays: %s', async (_, words, first, second, said?: RegExp) => {
    for (const written of [false, true]) {
      isWritten = written
      if (!written) await waits()
      const heard = await say(words, `[calm] ${first} ${second}`)
      expect(heard).toContain(first)
      expect(heard).toMatch(said ?? second)
    }
  })
  it('they name it, and the name was heard wrong', async () => {
    await waits()
    expect(await say('How is Bakary doing?', `[calm] Its stall opens at noon. ${PICKS}`)).toMatch(/market sign/)
  })
  it('nor is half of what it asks told, and all of it taken for told', async () => {
    await waits(); await waits('The oven light is broken: should it be fixed today or on Friday?', ['Today', 'On Friday'], 'oven light')
    const heard = await say('What does Bakary want?', '[calm] The market sign: a fish or a crab. And the oven light: today or on Friday?')
    expect(heard).toMatch(/crab/)
    expect(heard).toMatch(/oven light/)
  })
  it.each(['Is that all?', 'How are my agents doing?', 'What about the rest?', 'Is there anything to do?', 'Any questions for me?', 'Mấy đứa kia sao rồi?'])('nor what waits, to who asks of all of them: "%s"', async (words) => {
    await waits()
    expect(await say(words, `[calm] Garden is done. ${PICKS}`)).toMatch(/market sign/)
  })
  it.each([
    ['one word of its question is in theirs', 'Is the map ready?', PICKS],
    ['a day is one of its ways', 'How is Garden doing today?', PICKS],
    ['the shop is what is open', 'When does the shop open?', 'Bakery is still waiting for you.'],
    ['it has a question', 'How is Garden doing?', 'Bakery has a question. Want to hear it?'],
    ['Chief asks for a minute first', 'How is Garden doing?', `Got a minute? ${PICKS}`],
    ['more of it stands behind', 'How is Garden doing?', `${PICKS} It wants to know by noon.`],
    ['it stands in the same sentence', 'How is Garden doing?', `The fourth comes at noon, and ${PICKS}`],
  ])('nothing of it is left: %s', async (_, words, more) => {
    await waits(QUESTION, ['A fish today', 'A crab']); isWritten = true
    for (const written of [false, true]) {
      isWritten = written
      const heard = await say(words, `[calm] The map has three rivers by now. ${more}`)
      expect(heard).toContain('three rivers by now.')
      expect(heard).not.toMatch(/fish|crab|Bakery|market sign|minute\?|hear it|by noon/i)
      if (more.startsWith('The fourth')) expect(heard).toContain('The fourth comes at noon.')
    }
  })
  it('nor in the only sentence there is', async () => {
    await waits()
    const heard = await say('How is Garden doing?', `[calm] The map has three rivers by now, and ${PICKS}`)
    expect(heard).toBe('The map has three rivers by now.')
  })
  it('they had spoken of it, and went on to another', async () => {
    await waits()
    await say('How is Bakery doing?', '[calm] Bakery opens its stall at noon.')
    expect(await say('And how is Garden doing?', `[calm] The map has three rivers by now. ${PICKS}`)).not.toMatch(NONE)
  })
  it('nor beside an offer of Chief to tell another', async () => {
    await waits(); offers = 'Put the new prices on the home page.'
    const heard = await say('The home page has the old prices.', `[calm] Those are from May. ${PICKS} Should I tell Site to put the new prices on the home page?`)
    expect(heard).toContain('home page?')
    expect(heard).not.toMatch(NONE)
  })
  it('nor in Vietnamese, and what belongs to the answer stays there too', async () => {
    await waits('Biển hiệu cho chợ xong rồi: vẽ con cá hay con cua?', ['Con cá', 'Con cua'], 'biển hiệu')
    for (const more of ['Bakery đang chờ chọn biển hiệu.', 'Bakery có một câu hỏi. Nghe luôn không?', 'Con sông thứ tư trưa nay có, còn Bakery cần chọn biển hiệu.']) {
      const heard = await say('Garden sao rồi?', `[calm] Bản đồ có ba con sông rồi. ${more}`)
      expect(heard).toContain('ba con sông rồi.')
      expect(heard).not.toMatch(/Bakery|biển hiệu|Nghe luôn/)
      if (more.startsWith('Con sông')) expect(heard).toContain('trưa nay có.')
    }
    expect(await say('Sao bản đồ trễ vậy?', '[calm] Bản đồ chưa xong. Garden đang chờ Bakery.')).toContain('Garden đang chờ Bakery.')
  })
})

describe('they had one question read, and it is not the one that Chief came for', () => {
  const OTHERS = /fish|crab|Bakery|market sign/
  /** Chief has come for Bakery's, and Site asks something too. */
  const both = async (due?: Date): Promise<void> => {
    await comes(due)
    const [site] = its.agents(), question = 'The guest pass is ready: circles or squares?'
    its.write(site!, 'agent', question)
    decisions.add({ kind: 'design', agent: site!.id, message: 1, question, options: ['Circles, friendlier', 'Squares, room for longer names'], facts: [], spoken: question, pick: 0, why: 'x', topic: 'guest pass' })
    talk.changed()
  }
  const settle = async (): Promise<string> => {
    decides = 'Squares, room for longer names'
    const heard = await say('Tell Site to use squares for the guest passes.')
    expect(devices.sends).toHaveLength(1)
    return heard
  }
  it.each([false, true])('their answer to it ends there, and the other one comes as they take note of that (urgent: %s)', async (urgent) => {
    isUrgent = urgent
    await both()
    expect(await say("Read me Site's question.")).toMatch(/circles or squares\?$/)
    expect(await say("What's the downside of circles?", '[calm] Circles leave less room for long names.')).not.toMatch(OTHERS)
    const heard = await settle()
    expect(heard).toContain('Site')
    expect(heard).not.toMatch(OTHERS)
    expect(await say('What exactly did you tell Site?')).not.toMatch(OTHERS)
    expect(await say('Okay, thanks.')).toMatch(ASKS)
  })
  it.each(['No, squares.', 'Squares.'])('a "No" that begins their answer is none to what Chief came for: "%s"', async (words) => {
    await both(); await say("Read me Site's question.")
    decides = 'Squares, room for longer names'
    const heard = await say(words)
    expect(devices.sends).toHaveLength(1)
    expect(heard).not.toMatch(OTHERS)
    expect(await say('Okay, thanks.')).toMatch(ASKS)
  })
  it.each(['The guest pass.', 'Site first.', 'Okay, read me Site\'s question.', 'Được rồi, đọc câu hỏi của Site đi.'])('in whatever words they pick it: "%s"', async (words) => {
    await both()
    expect(await say(words)).toMatch(/circles or squares\?/)
    expect(await settle()).not.toMatch(OTHERS)
    expect(await say('Okay, thanks.')).toMatch(ASKS)
  })
  it('of two that Chief came for "Next." brings the one, and the other is not lost', async () => {
    const [, garden] = its.agents(), roses = 'The rose bed is bare: red roses or white ones?'
    its.write(garden!, 'agent', roses)
    decisions.add({ kind: 'design', agent: garden!.id, message: 1, question: roses, options: ['Red roses', 'White roses'], facts: [], spoken: roses, pick: 0, why: 'x', topic: 'rose bed' })
    its.write(bakery, 'agent', QUESTION)
    decisions.add({ kind: 'design', agent: bakery.id, message: 1, question: QUESTION, options: ['A fish', 'A crab'], facts: [], spoken: QUESTION, pick: 0, why: 'x', yes: 0, topic: 'market sign' })
    talk.changed(); await pass(25_000)
    expect(devices.clips.at(-1)?.text).toMatch(/Two things/)
    const [site] = its.agents(), question = 'The guest pass is ready: circles or squares?'
    its.write(site!, 'agent', question)
    decisions.add({ kind: 'design', agent: site!.id, message: 1, question, options: ['Circles, friendlier', 'Squares, room for longer names'], facts: [], spoken: question, pick: 0, why: 'x', topic: 'guest pass' })
    talk.changed()
    await say("Read me Site's question."); await settle()
    const heard = [await say('Next.')]
    heard.push(await say(/roses/.test(heard[0]!) ? 'Red roses.' : 'A fish.'), await say('Okay, thanks.'))
    expect(heard[0]).toMatch(/\?$/)
    expect(heard.join(' ')).toMatch(/red roses or white ones\?/)
    expect(heard.join(' ')).toMatch(ASKS)
  })
  it('nor where they had asked something else before', async () => {
    await both()
    expect(await say(...TURNS[0])).not.toMatch(OTHERS)
    expect(await say("Read me Site's question.")).toMatch(/circles or squares\?$/)
    expect(await settle()).not.toMatch(OTHERS)
    expect(await say('Okay, thanks.')).toMatch(ASKS)
  })
  it('it comes back by itself where they say no more', async () => {
    await both(new Date(2026, 11, 29, 12, 50))
    await say("Read me Site's question."); await settle()
    talk.line({ over: 'silence' })
    const from = devices.clips.length
    await pass(40 * 60_000)
    expect(devices.clips.slice(from).map((one) => one.text).join(' ')).toMatch(/market sign/)
  })
  it('had they said yes to what Chief came for, that comes behind it', async () => {
    await both()
    await say("Yes, read me Site's question.")
    expect(await settle()).toMatch(ASKS)
  })
})
