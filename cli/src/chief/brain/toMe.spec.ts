/**
 * "Tell me more." to "Tell them the date?": the agent had "Yes, tell them", for the one word that both have (the end-to-end walk,
 * 2026-12-29). What asks Chief for something chooses nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { asksWhichOne, chosenOf, isAnswer } from './heard.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, van: ChiefAgent, voices: number
/** What the model does with their words, and says. */
let mind: () => string | Promise<string>
/** It does nothing but that, also where they give an order. */
let isClumsy: boolean
const does: Session['ask'] = async () => ({ text: await mind(), tokens: 1 })
const session: Session = { ask: (...given) => (isClumsy ? does : obeys(() => talk, delivery, () => reader.agents(), does))(...given), close: async () => {} }

const ASKS = {
  tell: { question: 'Tell the painters the date?', options: ['Yes, tell them', 'No, say nothing'], spoken: 'The painters asked about the gate. Tell them the date?' },
  show: { question: 'Show the painters the plan?', options: ['Show them the plan', 'Keep it to ourselves'], spoken: 'The plan for the gate is drawn. Show it to them?' },
  give: { question: 'Give the painters the ladder?', options: ['Yes, give it to them', 'No, leave it here'], spoken: 'The painters want the ladder of the shed. Give it to them?' },
} satisfies Record<string, Pick<Decision, 'question' | 'options' | 'spoken'>>

beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices, isClumsy] = [new FakeReader(), new FakeDevices(), 0, false]
  mind = () => '<say>[calm] They come at nine.</say>'
  ;[van] = ['Van', 'Shelf'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, claims: async ({ sentences }) => [...sentences] })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const ask = async (its: (typeof ASKS)[keyof typeof ASKS]): Promise<void> => {
  const d = decisions.add({ kind: 'other', agent: van.id, message: reader.write(van, 'agent', its.question).n, ...its, facts: ['They come at nine'], pick: 0, why: 'They asked twice.', topic: 'Gate', yes: 0, no: 1 })
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.length === 1)
}
const say = async (text: string): Promise<void> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
}

it.each([
  ['tell', 'Tell me more.'], ['tell', 'Tell me the date first.'], ['tell', 'Tell me about them'], ['tell', 'okay, tell me more'], ['tell', 'just tell me the date'], ['tell', 'tell us the date'], ['tell', 'you tell me'],
  ['show', 'Show me the plan'], ['show', 'show me first'], ['show', 'let me see the plan'], ['give', 'Give me the key'], ['give', 'give me a second'], ['give', 'leave me out of it'], ['give', 'leave me alone'],
  ['tell', 'read me the date'], ['tell', 'nói anh nghe đi'], ['tell', 'kể thêm đi'],
] as const)('to "%s them": "%s" goes to nobody', async (which, words) => {
  await ask(ASKS[which])
  await say(words)
  expect(devices.sends).toEqual([])
  expect(chosenOf(ASKS[which], words, 'Gate Van')).toBeUndefined()
})

it.each([['tell', 'tell them', 0], ['tell', 'Yes, tell them.', 0], ['show', 'show them', 0], ['show', 'show them the plan', 0], ['give', 'give it to them', 0], ['give', 'leave it here', 1]] as const)('and to "%s them": "%s" is an answer', async (which, words, option) => {
  await ask(ASKS[which])
  await say(words)
  expect(devices.sends.map(({ text }) => text)).toEqual([expect.stringContaining(ASKS[which].options[option]!.replace(/^(?:Yes|No), /, ''))])
})

it('is one where the option itself says so', () => {
  const d = { question: 'Ship it, or show it to you first?', options: ['Ship it', 'Show me first'], spoken: 'The page is done. Ship it, or show it to you first?' }
  expect([chosenOf(d, 'show me first', ''), isAnswer(d, 'show me first')]).toEqual([1, true])
})

/**
 * No look had words for it that can be said, so they were asked whether they want to hear it. "No." and "Wait." to that went to the
 * agent as "No, wait with it", from somebody who had not heard what it was about.
 */
const waitsOnly = async (wrote = 'The hinge costs 40 dollars. Should I order it?'): Promise<Decision> => {
  const d = decisions.add({
    kind: 'other', agent: van.id, message: reader.write(van, 'agent', wrote).n, question: 'Order the hinge?', options: ['Yes, order it', 'No, wait with it'], facts: [], pick: 0, why: 'It is the last one.', topic: 'Hinge',
    spoken: 'Van waits for a decision only you can make. Do you want to hear it?',
  })
  talk.line({ touch: 'next', decision: d.id })
  await devices.until(() => devices.clips.length === 1)
  return d
}
const last = (): string => devices.clips.at(-1)!.text
it.each(['No.', 'Wait.', 'no thanks', 'not now', 'later', 'không', 'Do it.', 'Maybe.', 'order it', 'hmm'])('is nothing for an agent before they have heard what it is about: "%s"', async (words) => {
  const d = await waitsOnly()
  // Whatever the model makes of it.
  mind = async () => { await delivery.decide(talk.turn(), { decision: d.id, option: 'Yes, order it', words, clear: true }); return '<say></say>' }
  await say(words)
  expect(devices.sends).toEqual([])
  expect(decisions.get(d.id)!.how ?? 'later').toBe('later')
})
it.each(['yes', 'Okay.', 'sure', 'what is it?', 'go ahead', 'ừ'])('and is put to them in its agent\'s own words on "%s": from then on a no is one', async (words) => {
  const d = await waitsOnly()
  await say(words)
  expect(last()).toBe('Van asks: The hinge costs 40 dollars. Should I order it?')
  expect(devices.sends).toEqual([])
  await say('no')
  expect(devices.sends).toEqual([{ agentId: van.id, text: expect.stringMatching(/^No, wait with it[^]*Should I order it\?/) }])
  expect(decisions.get(d.id)!.how).toBe('said')
})
it('names both ways where its agent puts it the other way round: a yes to that is not the option that begins with one', async () => {
  await waitsOnly('The hinge costs 40 dollars. Should I hold it back?')
  await say('yes')
  expect(last()).toBe('Van asks: The hinge costs 40 dollars. Should I hold it back? Order it, or wait with it?')
  await say('yes')
  expect(devices.sends).toEqual([])
  await say('wait with it')
  expect(devices.sends).toEqual([{ agentId: van.id, text: expect.stringMatching(/^No, wait with it/) }])
})
it('says that it cannot be said aloud where that is so, and takes no answer to it', async () => {
  await waitsOnly('Which one goes in src/hinge_v2/index.ts: https://example.com/a or /tmp/b?')
  await say('yes')
  expect(last()).toBe('That one is hard to say aloud. Van has all of it.')
  await say('no')
  await say('yes')
  expect(devices.sends).toEqual([])
})

/** "Sent" stands between a question and "Correct.", also where the order went to the very agent that had asked: it had "Yes, delete it". */
it.each(['Correct.', 'No.', 'Yes.', 'Do it.', 'Okay.', 'Good.', 'ừ'])('an order to the agent that asks is about itself, and "%s" after it answers nothing', async (words) => {
  await ask(ASKS.give)
  await say('Tell Van to use the green paper.')
  expect(devices.sends).toHaveLength(1)
  await say(words)
  expect(devices.sends).toHaveLength(1)
  expect(decisions.open()).toHaveLength(1)
})
it.each(['Yes, and tell Shelf to use the short title.', 'Yes. Tell Shelf to use the short title.', 'yes and tell Shelf to use the short title', 'Tell Shelf to use the short title, and yes.'])('a yes with an order for another agent beside it: each gets its own, "%s"', async (words) => {
  await ask(ASKS.give)
  // The model hands all of it to both.
  isClumsy = true
  mind = async () => {
    await delivery.decide(talk.turn(), { decision: decisions.open()[0]?.id, option: 'Yes, give it to them', words, clear: true })
    await delivery.tell(talk.turn(), { agents: ['Shelf'], message: 'Use the short title.', words })
    return '<say></say>'
  }
  await say(words)
  const to = (agent: string) => devices.sends.filter(({ agentId }) => agentId.startsWith(agent)).map(({ text }) => text.split('\n')[0])
  expect(to('shelf')).toEqual(['Use the short title.'])
  expect(to('van')).toEqual(['Yes, give it to them'])
})

it.each([
  ['tell Van to wait until Monday, and is the shelf up', /^(?:Sent|Done|It is with).*Van.*The shelf is up since this morning/], ['tell Van to wait until Monday, and did the plumber call', /^(?:Sent|Done|It is with).*Van.*(?:Nobody has said|not seen anything)/],
])('a question beside an order is answered by code where the model says nothing to it: "%s"', async (words, said) => {
  reader.write(reader.agents().find((one) => one.name === 'Shelf')!, 'agent', 'The shelf is up since this morning.')
  talk.line({ touch: 'talk' })
  mind = () => '<say></say>'
  await say(words)
  expect(last()).toMatch(said)
  expect(devices.sends).toHaveLength(1)
})

describe('when they just talk', () => {
  it('what waits is not brought up, whatever the model adds to its answer', async () => {
    await ask(ASKS.give)
    mind = () => '<say>[playful] La, la, la. The ladder for the painters is still waiting, though. Give it to them?</say>'
    await say('can you sing me something')
    expect(last()).toBe('La, la, la.')
    mind = () => '<say>[happy] You are sweet. One thing is still waiting for you.</say>'
    await say('you look tired, you should rest tonight')
    expect(last()).toBe('You are sweet.')
    // It waits all the same, and a yes to that is not to it yet.
    await say('yes')
    expect([last(), devices.sends.length]).toEqual([expect.stringMatching(/\?$/), 0])
    await say('yes')
    expect(devices.sends).toHaveLength(1)
  })
  it('and with nothing before them the first that waits is not put to them for it', async () => {
    decisions.add({ kind: 'other', agent: van.id, message: reader.write(van, 'agent', ASKS.give.question).n, ...ASKS.give, facts: [], pick: 0, why: 'They asked twice.', topic: 'Gate key', yes: 0, no: 1 })
    talk.line({ touch: 'talk' })
    mind = () => '<say>[reassuring] A long one. The gate key for the painters still waits.</say>'
    await say('what a day, I am so done')
    expect(last()).toBe('A long one.')
  })
})

/** "Say that once more?" is a question of Chief's own, and an "okay" to it is no yes to the one that was asked before it. */
describe.each([
  // It wrote nothing to be heard, twice.
  ['sorry', 'the thing by the wall', 'I cannot tell what they mean by that.'], ['the question itself', 'Which one is that again?', ''], ['a question of the model\'s own', 'the thing by the wall', '<say>[curious] Do you mean the big one?</say>'],
])('after %s', (_, first, answer) => {
  const takes = async (words: string): Promise<string> => { const d = decisions.open()[0]!, got = await delivery.decide(talk.turn(), { decision: d.id, option: 'Yes, give it to them', words, clear: true }); return got.ok ? '<say></say>' : answer || '<say></say>' }
  it.each(['Okay.', 'Sure.', 'Yes.', 'yeah okay', 'No.', 'ừ'])('"%s" goes to no agent, whatever the model makes of it', async (words) => {
    await ask(ASKS.give)
    mind = () => answer || takes(first)
    await say(first)
    const isAsked = /key|give/i.test(last()), d = decisions.open()[0]!
    mind = () => takes(words)
    await say(words)
    // Where the question itself was said once more, a yes is to that.
    if (isAsked) return
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
})

/** "Which one is that?", and a model with no word for it: "Say that once more?" "Okay." and the banner was gone. */
describe('a yes after a sentence of Chief\'s own', () => {
  const BANNER = { question: 'Hide the old banner?', options: ['Yes, hide it', 'No, keep it'], spoken: 'The old banner is still there. Hide it?' }
  it.each(['Okay.', 'Sure.', 'Yes.', 'yes please', 'ừ'])('that asks for their words again says that they will: "%s" sends nothing, and they are listened to', async (words) => {
    await ask(BANNER)
    mind = () => 'I cannot tell.'
    await say('the thing by the wall, hm')
    expect(last()).toBe("I couldn't make that out. Once more?")
    const n = devices.clips.length, ends = devices.ends
    await say(words)
    await say(words)
    expect([devices.sends.length, devices.clips.length - n, devices.ends - ends]).toEqual([0, 0, 2])
    // What they say then is theirs.
    await say('hide it')
    expect(devices.sends).toHaveLength(1)
  })
  it('and "No." to it is no "No, keep it"', async () => {
    await ask(BANNER)
    mind = () => 'I cannot tell.'
    await say('the thing by the wall, hm')
    await say('No.')
    expect([devices.sends.length, last()]).toEqual([0, 'Noted.'])
  })
  it('and what is behind it is the model\'s to tell', () => { for (const words of ['what is it about', 'what is that?', 'what is it', 'what was that', 'what now', 'chuyện gì', 'vụ gì vậy', 'which one is cheaper', 'which agent']) expect(asksWhichOne(words), words).toBe(false) })
  it.each(['Which one is that?', 'which one?', 'what thing is that again', 'cái nào vậy?'])('"%s" is answered by code: the thing, and whose it is', async (words) => {
    await ask(BANNER)
    mind = () => 'I cannot tell.'
    await say(words)
    expect(last()).toMatch(/Van/)
    expect(last()).toMatch(/banner/i)
    expect(last()).toMatch(/\?$/)
    await say('yes')
    expect(devices.sends).toHaveLength(1)
  })
})

/** "Shall I tell Site: tell Docs to stop?" was the answer to "tell Docs to stop", with Site's question before them: a yes to it would have
 *  closed that. Found in the net: 83 of its readings. */
describe('an order for another agent, with a question before them', () => {
  it.each([
    ['tell Shelf to stop', 'Stop.'], ['tell Shelf to stop until tomorrow', 'Stop until tomorrow.'], ['tell Shelf to remove the old label', 'Remove the old label.'], ['tell Shelf to cancel the meeting', 'Cancel the meeting.'], ['tell Shelf to end each line with a full stop', 'End each line with a full stop.'],
    ['bảo Shelf dừng lại', 'Dừng lại.'], ['bảo Shelf bỏ dấu phẩy ở tiêu đề', 'Bỏ dấu phẩy ở tiêu đề.'], ['Shelf should stop now', 'Stop now.'],
  ])('goes there, and the question stands: "%s"', async (words, goes) => {
    await ask(ASKS.give)
    await say(words)
    // Code is not sure that this one is an order: it is the model's, and never Van's.
    if (/should/.test(words)) expect([devices.sends, last()]).toEqual([[], 'They come at nine.'])
    else expect(devices.sends.map(({ agentId, text }) => `${agentId}: ${text.split('\n')[0]}`)).toEqual([expect.stringMatching(new RegExp(`^shelf.*: ${goes.replace('.', '\\.')}`, 'i'))])
    expect(devices.sends.filter(({ agentId }) => agentId === van.id)).toEqual([])
    expect(decisions.open()).toHaveLength(1)
  })
  it('and what ends all of that one is said back by its name', async () => {
    await ask(ASKS.give)
    await say('tell Shelf to cancel the whole project')
    expect(last()).toBe('Cancel the whole Shelf project?')
    expect(devices.sends).toEqual([])
  })
})

/** "No, leave it.", right after an order for somebody else was sent: the model took it for a question that waited and that nobody had put to
 *  them, and its agent had "No, leave them". A no closes a question as well as a yes. */
describe('a question that nobody has put to them', () => {
  const waiting = (): Decision => decisions.add({ kind: 'other', agent: van.id, message: reader.write(van, 'agent', 'Remove the old signs?').n, question: 'Remove the old signs by the gate?', options: ['Yes, remove them', 'No, leave them'], facts: [], spoken: 'The old signs are still up. Remove them?', pick: 0, why: 'They are wrong.', topic: 'Old signs', yes: 0, no: 1 })
  it.each(['No, leave it.', 'No, leave them.', 'leave them', 'Yes, remove them.', 'remove it', 'Yes, do that.', 'Okay, fine.', 'No.', 'thôi, để đó đi'])('gets no answer, whatever the model takes it for: "%s"', async (words) => {
    const d = waiting()
    talk.line({ touch: 'talk' })
    await say('tell Shelf to use the short title')
    devices.sends.length = 0
    for (const option of d.options) {
      mind = async () => { await delivery.decide(talk.turn(), { decision: d.id, option, words: talk.turn()!.heard, clear: true }); return '<say></say>' }
      await say(words)
    }
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it.each(['the old signs, leave them', 'the signs can go, remove them', 'no, the signs by the gate stay, leave them'])('but where they name it: "%s"', async (words) => {
    const d = waiting()
    talk.line({ touch: 'talk' })
    await say('tell Shelf to use the short title')
    devices.sends.length = 0
    mind = async () => { await delivery.decide(talk.turn(), { decision: d.id, words: talk.turn()!.heard, clear: true }); return '<say></say>' }
    await say(words)
    expect(devices.sends.length + (/\?$/.test(last()) ? 1 : 0)).toBeGreaterThan(0)
  })
})

/** "Okay, …", "yes, …" and "no, …" are how most answers begin. The review's 1,882 sentences with each of the three before them: what comes after it
 *  had gone to the agent that asked, whatever it was. */
describe('what comes after a yes, a no or an okay is no answer for that alone', () => {
  const asks = async (): Promise<Decision> => {
    const d = decisions.add({ kind: 'other', agent: van.id, message: reader.write(van, 'agent', 'Open the shop tonight?').n, question: 'Open the shop tonight?', options: ['Yes, open it', 'No, keep it closed'], facts: [], spoken: 'Open the shop tonight?', pick: 0, why: 'It is ready.', topic: 'Shop', yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: d.id })
    await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open the shop')))
    devices.sends.length = 0
    return d
  }
  it.each(['Yes, tell Porch to stop until tomorrow', 'Yes, tell everyone to stop until tomorrow', 'No, ask Tom to wait until Monday first', 'Yes, the shop, I am not sure yet', 'No, the shop, no idea', 'Okay, change it to yellow', 'Okay, with a white frame', 'Okay, keep an eye on the lamps until Monday', 'Okay, use the thick paper but only for the menu'])('"%s"', async (words) => {
    await asks()
    mind = async () => '<say></say>'
    await say(words)
    expect(devices.sends).toEqual([])
  })
  it('and an order for another agent is not offered to the one that asked, nor told to it', async () => {
    await asks()
    await say('Yes, have Shelf wait until tomorrow')
    expect(last()).not.toMatch(/Shall I tell Van/)
    expect(devices.sends.map((one) => [one.agentId === van.id ? 'Van' : 'Shelf', one.text.split('\n')[0]])).toEqual([['Van', 'Yes, open it'], ['Shelf', 'Wait until tomorrow.']])
  })
  it.each(['Okay but quick', 'Okay, if it is short', 'Okay, after the game', 'Yes, but only until ten', 'No, keep it closed until Friday', 'Okay, keep it closed until Friday', 'Yes, tell them to wait until tomorrow', 'No, wait until the sign is up'])('but "%s" is', async (words) => {
    const d = await asks()
    await say(words)
    expect(devices.sends.map((one) => [one.agentId, one.text.split('\n')[0]])).toEqual([[van.id, words]])
    expect(decisions.get(d.id)!.how).toBe('said')
  })
  // Lunch is another time than "tonight": in doubt it is said back first (chief-brain.md, open 3).
  it('and "Okay, after lunch", to "Open the shop tonight?", is said back first', async () => {
    await asks()
    await say('Okay, after lunch')
    expect(devices.sends).toEqual([])
  })
})

/** An order for another agent in the same breath as a yes: by the model's call the one that had asked was given all of it, and the other nothing,
 *  where a third thing had come in between (the end-to-end walk, 2026-12-29). */
describe('an order for another is no part of an answer', () => {
  const asks = async (): Promise<Decision> => {
    const d = decisions.add({ kind: 'other', agent: van.id, message: reader.write(van, 'agent', 'Open the shop tonight?').n, question: 'Open the shop tonight?', options: ['Yes, open it', 'No, keep it closed'], facts: [], spoken: 'Open the shop tonight?', pick: 0, why: 'It is ready.', topic: 'Shop', yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: d.id })
    await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open the shop')))
    devices.sends.length = 0
    return d
  }
  /** As the model did: all of it to the one, and the order to the other. */
  const doesBoth = (d: Decision, message: string, ...first: Array<'tell' | 'decide'>) => async (): Promise<string> => {
    const words = talk.turn()!.heard, [turn, one] = [talk.turn(), { decision: d.id, option: words.startsWith('No') ? 'No, keep it closed' : 'Yes, open it', words, clear: true }]
    for (const what of first) await (what === 'tell' ? delivery.tell(turn, { agents: ['Shelf'], message, words }) : delivery.decide(turn, one))
    return '<say></say>'
  }
  const goes = (): string[] => devices.sends.map((one) => `${one.agentId === van.id ? 'van' : 'shelf'}: ${one.text.split('\n')[0]}`)
  const between: Array<[string, string[]]> = [['another order', ['tell Shelf to use euros']], ['two orders', ['tell Shelf to use euros', 'Okay.', 'tell Shelf to use dollars']], ['another order, and a question', ['tell Shelf to use euros', 'what time is it']]]
  it.each(between.flatMap(([what, all]) => [['decide', 'tell'], ['tell', 'decide']].flatMap((order) => ['Yes, and tell Shelf to use title 2.', 'No, and tell Shelf to use title 2.', 'Yes. Tell Shelf to use title 2.'].map((words) => [words, what, order.join(' then '), all, order] as const))))('"%s" with %s in between (%s)', async (words, _, __, all, order) => {
    const d = await asks()
    for (const one of all) await say(one)
    ;[devices.sends.length, isClumsy] = [0, true]
    mind = doesBoth(d, 'Use title 2.', ...order as Array<'tell' | 'decide'>)
    await say(words)
    expect(goes().filter((one) => one.startsWith('van'))).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })
  it.each([['Yes, and tell Shelf to use title 2.', 'van: Yes, open it'], ['No, and tell Shelf to use title 2.', 'van: No, keep it closed'], ['Yes, but only until ten, and tell Shelf to use title 2.', 'van: Yes, but only until ten']])('right after the question each has its own: "%s"', async (words, its) => {
    const d = await asks()
    isClumsy = true
    mind = doesBoth(d, 'Use title 2.', 'decide', 'tell')
    await say(words)
    expect(goes().sort()).toEqual(['shelf: Use title 2.', its])
  })
  // Shelf had "Later, tell Shelf to use title 2": the wait is for the question that was before them.
  it.each([['Later. Tell Shelf to use title 2.', 'Use title 2.'], ['Ask me again in an hour. Tell Shelf to use title 2.', 'Use title 2.'], ['Keep it closed. Tell Shelf to use title 2.', 'Use title 2.'], ['Để sau. Bảo Shelf dùng tiêu đề hai.', 'Dùng tiêu đề hai.']])('and what it had of "%s" is the order alone', async (words, message) => {
    const d = await asks()
    isClumsy = true
    mind = doesBoth(d, message, 'tell')
    await say(words)
    expect(goes()).toEqual([`shelf: ${message}`])
  })
  // "Deploy, not tonight" is no "Deploy.", so what they quoted has to say as much as the message does. The model hears why, and quotes the order alone.
  it('"Not now, tell Shelf to use title 2." goes as soon as the model takes the order by itself', async () => {
    await asks()
    isClumsy = true
    const why: unknown[] = []
    mind = async () => { for (const words of ['Not now, tell Shelf to use title 2', 'tell Shelf to use title 2']) why.push(await delivery.tell(talk.turn(), { agents: ['Shelf'], message: 'Use title 2.', words })); return '<say></say>' }
    await say('Not now, tell Shelf to use title 2.')
    expect(why).toMatchObject([{ ok: false, why: expect.stringContaining('copy into words only the part that is this order') }, { ok: true }])
    expect(goes()).toEqual(['shelf: Use title 2.'])
  })
  // A time before an order that no question was put before is the order's own.
  it('"Tomorrow, tell Shelf to use title 2" is told with its time', async () => {
    talk.line({ touch: 'talk' })
    isClumsy = true
    mind = doesBoth({ id: 'none' } as Decision, 'Use title 2.', 'tell')
    await say('Tomorrow, tell Shelf to use title 2.')
    expect(devices.sends.map(({ text }) => text)).toEqual([expect.stringContaining('Tomorrow, tell Shelf to use title 2.')])
  })
  it.each(['why not', 'Why not?', 'keep it', 'not tonight', 'put them up tonight', 'tonight', 'go ahead', 'do it'])('"%s" names nothing of it: once something else came in between they are asked by its name, by code too', async (words) => {
    await asks()
    await say('tell Shelf to use euros')
    await say('how is Shelf')
    devices.sends.length = 0
    await say(words)
    expect(goes()).toEqual([])
  })
  it.each([['open the shop', 'van: Yes, open it'], ['open it', 'van: Yes, open it'], ['yes, open it', 'van: Yes, open it'], ['keep it closed', 'van: No, keep it closed'], ['keep the shop closed until Friday', 'van: keep the shop closed until Friday'], ['not tonight, open the shop tomorrow', 'van: not tonight, open the shop tomorrow']])('and "%s" names it', async (words, its) => {
    await asks()
    await say('tell Shelf to use euros')
    devices.sends.length = 0
    await say(words)
    expect(goes()).toEqual([its])
  })
  // "Shall I tell Van: tell Shelf to bring two, no three?": a "Yes." to that would have sent it to the wrong one.
  describe('an order for another is not offered to the one that asked, whatever the model makes of it', () => {
    beforeEach(async () => { await asks(); isClumsy = true })
    it.each(["don't tell Van, tell Shelf to bring the lamp", 'tell Shelf to bring two lamps, no three', 'Tell the one with the lamps to stop it.', 'đừng nhắn Van nhắn Shelf lau bàn', 'không phải Van mà Shelf mới là người lau bàn'])('"%s"', async (words) => {
      const tried: string[] = []
      for (const does of ['nothing', 'refused'] as const) {
        // One that is refused: what it would send turns round what they said.
        mind = async () => { tried.push(does); if (does === 'refused') await delivery.tell(talk.turn()!, { agents: ['Shelf'], message: 'Lau bàn.', words: talk.turn()!.heard }); return '<say></say>' }
        await say(words)
        // Their own words, as what did not go, are no offer.
        expect(last().replace(`"${words}"`, ''), does).not.toMatch(/Van/)
        expect(devices.sends).toEqual([])
      }
      expect(new Set(tried).size, 'the model was asked').toBe(2)
    })
  })
  // The one word of the model's own question stood in the agent's, and so it was taken for that one: "Price page." opened it (2026-12-30).
  describe('a question of the model\'s own is not the agent\'s because its few words stand in that one', () => {
    const PAGE = { question: 'Open the price page tonight?', options: ['Yes, open the price page', 'No, wait'], spoken: 'The price page is ready. Open the price page tonight?' }
    const BOAT = { question: 'Paint the boat today, or on Monday?', options: ['Paint it today', 'Paint it on Monday'], spoken: 'The boat is dry. Paint it today, or on Monday?' }
    const asks = async (d: typeof PAGE, question: string): Promise<void> => {
      await ask(d)
      isClumsy = true
      mind = () => `<say>[curious] ${question}</say>`
      await say('How is the front page?')
      mind = () => '<say>[calm] I see.</say>'
    }
    it.each([
      [PAGE, 'The first page, or the last?', 'Price page.'], [PAGE, 'The first page, or the last?', 'Yes.'], [PAGE, 'The first page, or the last?', 'Open it.'], [PAGE, 'Now, or tonight?', 'Yes.'], [PAGE, 'Now, or tonight?', 'No.'], [PAGE, 'Now, or tonight?', 'Do it.'],
      [PAGE, 'Which page do you mean?', 'Price page.'], [BOAT, 'Which boat?', 'The first one.'], [BOAT, 'The old boat, or the dry one?', 'The dry one.'],
    ] as const)('nothing goes by code: %j', async (d, question, words) => {
      await asks(d as typeof PAGE, question)
      await say(words)
      expect(devices.sends).toEqual([])
    })
    // Where it puts the agent's to them again in a few words, a plain answer is one to that.
    it.each([
      [PAGE, 'Open it tonight?', 'Yes.', 'Yes, open the price page'], [PAGE, 'All checks passed. Open the page?', 'Yes.', 'Yes, open the price page'], [BOAT, 'Today, or on Monday?', 'On Monday.', 'Paint it on Monday'],
    ] as const)('and what it puts to them again is: %j', async (d, question, words, option) => {
      await asks(d as typeof PAGE, question)
      await say(words)
      expect(devices.sends.map(({ text }) => text)).toEqual([expect.stringContaining(option)])
    })
  })
  // "The painter.", to "Which one, Site painter or Site planner?", had a word of "Paint it", and that went to whoever had asked before.
  describe('what they answer is what Chief asked last, also where that is the model\'s own question', () => {
    const PAINT = { question: 'Paint the roof tonight?', options: ['Yes, paint it', 'No, leave it'], spoken: 'The roof is dry. Paint it tonight?' }
    let given: number
    beforeEach(async () => {
      for (const name of ['Site painter', 'Site planner']) reader.add(name)
      await ask(PAINT)
      isClumsy = true
      mind = () => '<say>[curious] Which one, Site painter or Site planner?</say>'
      await say('Tell the site one to wait until Friday.')
      given = 0
      mind = () => { given++; return '<say>[calm] The painter, then.</say>' }
    })
    it.each(['The painter.', 'The painter', 'painter', 'Site painter.', 'the paint one'])('"%s" is the model\'s to read', async (words) => {
      await say(words)
      expect([devices.sends, given > 0]).toEqual([[], true])
    })
    // Also what does answer the one before: the model says so, with its tool.
    it('"Paint it." goes there once the model has read it so', async () => {
      mind = async () => { await delivery.decide(talk.turn(), { decision: decisions.open()[0]!.id, option: 'Yes, paint it', words: 'Paint it.', clear: true }); return '<say></say>' }
      await say('Paint it.')
      expect(devices.sends.map(({ text }) => text)).toEqual([expect.stringContaining('Yes, paint it')])
    })
  })
  it('and a plain yes is not for it either, once something else came in between', async () => {
    const d = await asks()
    await say('tell Shelf to use euros')
    await say('what time is it')
    devices.sends.length = 0
    mind = async () => { await delivery.decide(talk.turn(), { decision: d.id, option: 'Yes, open it', words: talk.turn()!.heard, clear: true }); return '<say></say>' }
    await say('Yes, do that.')
    expect(goes()).toEqual([])
  })
})

/** Words can be made out a second after they were said. Chief had brought the question meanwhile, as nothing seemed to have been said, and their
 *  "Yes." from before it was its answer (the end-to-end walk in a hurry, 2026-12-29). */
describe('what stands before them is what stood there when they spoke', () => {
  const waits = (topic: string): Decision => decisions.add({ kind: 'other', agent: van.id, message: reader.write(van, 'agent', `${topic}: put it up today?`).n, question: `Put the ${topic.toLowerCase()} up today?`, options: ['Yes, put it up', 'No, not today'], facts: [], spoken: `${topic}. Put it up today?`, pick: 0, why: 'It is ready.', topic, yes: 0, no: 1 })
  /** Said [ago] ms before it is known. */
  const late = async (text: string, ago: number): Promise<void> => {
    const from = devices.clips.length, ends = devices.ends + devices.missed
    talk.line({ heard: { id: `late${from}`, text, ms: ago } })
    await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
  }
  it.each(['Yes.', 'No.', 'Yes, put it up.', 'Okay, do that.', 'Not today.'])('"%s", said before the question was brought, is none to it: it is put to them again', async (words) => {
    const d = waits('Price list')
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await devices.until(() => devices.clips.length === 1)
    expect(last()).toBe('Price list. Put it up today?')
    await late(words, 700)
    expect(devices.sends).toEqual([])
    expect(decisions.get(d.id)!.how).toBeUndefined()
    // And with their next one it is, where that was the last they heard.
    await new Promise((done) => setTimeout(done, 30))
    const wasPut = last() === 'Price list. Put it up today?'
    await late('Yes.', 10)
    if (!wasPut) {
      expect([last(), devices.sends.length]).toEqual(['Price list. Put it up today?', 0])
      await new Promise((done) => setTimeout(done, 30))
      await late('Yes.', 10)
    }
    expect(devices.sends).toHaveLength(1)
  })
  it('an order is one all the same, whenever it is made out', async () => {
    waits('Price list')
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await devices.until(() => devices.clips.length === 1)
    await late('tell Shelf to use euros', 700)
    expect(devices.sends.map((one) => one.agentId === van.id)).toEqual([false])
  })
  it('and what was asked before they spoke is answered, however late the words are there', async () => {
    waits('Price list')
    talk.line({ touch: 'talk' })
    talk.line({ nothing: true })
    await devices.until(() => devices.clips.length === 1)
    await new Promise((done) => setTimeout(done, 120))
    await late('Yes.', 60)
    expect(devices.sends).toHaveLength(1)
  })
})
