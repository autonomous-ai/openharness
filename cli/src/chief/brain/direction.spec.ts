/**
 * Never the opposite. Chief asked whether to send a note, they said four times that none is needed, and the note went: "Correct." was no yes
 * to code, so what the model rightly wanted to send was refused, and code put forward the first option in its place (2026-12-29).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, van: ChiefAgent, note: Decision
/** What the model does with their words, and says. */
let mind: (heard: string) => string | Promise<string>
let asked: string[], voices: number

beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[van] = ['Van', 'Shelf'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  asked = []
  voices = 0
  mind = () => '<say>[calm] I see.</say>'
  const session: Session = { ask: async (text) => { const heard = /They said: "([^]*?)"\s*$/m.exec(text)?.[1] ?? text; asked.push(heard); return { text: await mind(heard), tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {} })
  note = decisions.add({
    kind: 'other', agent: van.id, message: reader.write(van, 'agent', 'The gate is stuck, and the painters come at nine. I can paste them a note. Should I?').n, question: 'Paste the painters a note about the gate?', options: ["I'll paste it to the painters", 'No, leave it'],
    facts: ['They come at nine'], spoken: 'The gate is stuck, and the painters come at nine. Paste them a note about it?', pick: 0, why: 'They would stand outside.', topic: 'Gate note', yes: 0, no: 1,
  })
  talk.line({ touch: 'next', decision: note.id })
  await devices.until(() => devices.clips.length === 1)
})
afterEach(async () => { await talk.close(); decisions.stop() })

const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const decide = (option: string | undefined, words: string) => delivery.decide(talk.turn(), { decision: note.id, ...(option && { option }), words, clear: true })
/** Nothing that Van has says to do it. */
const isRight = (): void => { for (const { text } of devices.sends) { expect(text).not.toMatch(/^I'll paste it|^Yes/); expect(text).toMatch(/not needed|leave it|no note|không cần/i) } }

it('the whole of that talk, with a model that answers as this one did: Van has that none is needed', async () => {
  const wrote: Record<string, () => string | Promise<string>> = {
    'the gate, well, somebody was there this morning': () => '<say>[curious] You mean the gate opens again, so no note needed?</say>',
    'Correct.': async () => { await decide('No, leave it', 'Correct.'); return '<say>[cheerful] Got it: the gate is fine, no note.</say>' },
    'Sure.': async () => { await decide('No, leave it', 'Sure.'); return '<say>[cheerful] Done.</say>' },
  }
  mind = (heard) => wrote[heard]?.() ?? '<say>[calm] I see.</say>'
  expect(await say('the gate, well, somebody was there this morning')).toBe('You mean the gate opens again, so no note needed?')
  expect(await say('Correct.')).not.toMatch(/paste/i)
  if (!devices.sends.length) await say('Sure.')
  isRight()
  expect(devices.sends).toHaveLength(1)
  expect(decisions.get(note.id)!.how).toBe('said')
})

it.each(['Correct.', 'Exactly.', "That's right.", 'Right.', 'Yep.', 'Uh-huh.', 'Mm-hmm.', 'Đúng rồi.', 'Chính xác.'])('"%s" is a yes to what Chief had just asked, whichever way that was', async (yes) => {
  mind = async (heard) => heard === yes ? (await decide('No, leave it', yes), '<say>[cheerful] Got it.</say>') : '<say>[curious] So no note is needed?</say>'
  await say('the gate, well, somebody was there this morning')
  await say(yes)
  isRight()
  expect(devices.sends).toHaveLength(1)
})

it('what the model may not send is asked back as it meant it, never the other way, and a yes sends that', async () => {
  mind = async (heard) => { await decide('No, leave it', heard); return '<say>[cheerful] Done, no note.</say>' }
  const back = await say('they were already inside anyway')
  expect(back).toMatch(/leave it.*\?$/i)
  expect(back).not.toMatch(/paste/i)
  await say('sure')
  isRight()
  expect(devices.sends).toHaveLength(1)
})

it('and where nobody understood anything, both ways are put to them and none is put forward', async () => {
  mind = async (heard) => { await decide(undefined, heard); return '<say>[cheerful] Done.</say>' }
  const back = await say('hm, well, right, the other thing')
  // Or nothing is said, as nobody can follow it.
  if (back) { expect(back).toMatch(/\?$/); expect(back).toMatch(/leave it|about it\?|^I couldn't make that out\. Once more\?$/i) }
  expect(devices.sends).toEqual([])
})

it.each([
  ['I think the gate opens again, so you can ignore it.', 'This is not needed any more.'], ['never mind', 'This is not needed any more.'], ["it's fixed already", 'This is not needed any more.'], ['khỏi cần nữa', 'This is not needed any more.'],
])('letting go of it closes it at once, and Van is told why: "%s"', async (words, line) => {
  expect(await say(words)).toMatch(/^(?:I won't bring that one up again\.|Việc đó sẽ không nhắc nữa\.)$/)
  expect(devices.sends).toMatchObject([{ agentId: van.id, text: `${line}\n\nThat is my answer to "${note.spoken}" What I said aloud to Chief: "${words}"` }])
  expect(decisions.get(note.id)).toMatchObject({ how: 'said', call: 1 })
  expect(asked).toEqual([])
})

it('what only sounds solved is asked about once, and closes at a yes or as they say it again', async () => {
  expect(await say('the gate opens again now')).toBe("So you don't need that one any more?")
  expect(devices.sends).toEqual([])
  expect(await say('I said, it is back to normal')).toBe("I won't bring that one up again.")
  isRight()
  expect(devices.sends).toHaveLength(1)
})

it.each(['forget it', 'Never mind.', 'not needed', 'I said, it is back to normal'])('with something else in between, they are asked by its name what they let go of: "%s"', async (words) => {
  await say('how is Shelf')
  expect(await say(words)).toBe('Gate note: not needed any more?')
  expect(devices.sends).toEqual([])
  expect(await say('yes')).toBe("I won't bring that one up again.")
  isRight()
  expect(devices.sends).toHaveLength(1)
})
// "What time is it?" "I have no answer to that." "Forget it.": Van had been told that its note is not needed any more.
it.each([['What time is it?', 'I have no answer to that.'], ['Can you tell me a joke?', 'I only know old ones.'], ['Is it really ready?', 'I have no answer to that.'], ['Mấy giờ rồi?', 'Câu này chưa trả lời được.']].flatMap(([asks, tells]) => ['Forget it.', 'Never mind.', 'No need.', 'Thôi khỏi.'].map((words) => [asks!, tells!, words] as const)))('nor is it let go of by what is to their own question: "%s" "%s" "%s"', async (asks, tells, words) => {
  mind = () => `<say>[calm] ${tells}</say>`
  await say(asks); await say(words)
  expect(devices.sends).toEqual([])
  expect(decisions.get(note.id)!.call).toBeUndefined()
})
it.each(['No.', "Don't.", 'Yes.'])('and what Chief had no answer to leaves it asked: "%s" goes to nobody, and it is put to them again', async (words) => {
  mind = () => '<say>[sorry] I have no answer to that.</say>'
  await say('Is it really ready?')
  expect(await say(words)).toBe(note.spoken)
  expect(devices.sends).toEqual([])
})
it('but what they were told about it leaves it before them', async () => {
  mind = () => '<say>[calm] They would stand outside.</say>'
  await say('Why is that?')
  expect(await say('Forget it.')).toBe("I won't bring that one up again.")
  expect(devices.sends).toHaveLength(1)
})
it('and not where they name it themselves', async () => {
  await say('how is Shelf')
  expect(await say('forget the note')).toBe("I won't bring that one up again.")
  expect(devices.sends).toHaveLength(1)
})

it('and with their no it is still needed, and is put to them again', async () => {
  await say('it is back to normal')
  expect(await say('no')).toBe(note.spoken)
  await say('yes')
  expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^I'll paste it to the painters\n/) }])
})

it('closes also where its agent does not take it: nothing is asked again', async () => {
  devices.taking = async () => ({ ok: false, reason: 'It has stopped.' })
  expect(await say('ignore it')).toBe("I won't bring that one up again.")
  expect(decisions.open()).toEqual([])
})

describe('they want time for it', () => {
  it('a yes to Chief\'s own offer to keep the question goes to no agent, though the model does nothing with it', async () => {
    mind = (heard) => /get back/.test(heard) ? '<say>[calm] They come at nine. I can hold the question until you are back.</say>' : '<say>[cheerful] Okay.</say>'
    expect(await say("I'm not sure. Let me ask the gardener, I'll get back to you.")).toBe("Take your time, I'm here.")
    expect(await say('Hold it. Yes. That sounds right. Send it back to me.')).toMatch(/take your time/i)
    expect(await say('yes')).toBe('')
    expect(devices.sends).toEqual([])
    expect(decisions.get(note.id)).toMatchObject({ how: 'later' })
    expect(asked).toEqual([])
  })
  it('also where only the model knew that they wanted time, and offered to keep it', async () => {
    mind = () => '<say>[calm] I can hold the question until you are back.</say>'
    await say('hm, the painters, I have my doubts there')
    for (const words of ['Hold it. Yes. That sounds right.', 'yes']) await say(words)
    expect(devices.sends).toEqual([])
    expect(decisions.get(note.id)!.how).toBe('later')
  })
  it('is never pressed, and they may still have it in a moment', async () => {
    expect(await say('Let me think about it.')).toBe("Take your time, I'm here.")
    expect(await say('let me think about it')).toBe("Take your time, I'm here.")
    await say('paste it')
    expect(devices.sends).toHaveLength(1)
    expect(devices.sends[0].text).not.toMatch(/^let me/i)
  })
  it('nothing goes because the model did nothing with it: they are asked', async () => {
    mind = () => '<say>[cheerful] Noted.</say>'
    const back = await say('write the painters that they should ring at the side gate')
    expect(devices.sends).toEqual([])
    expect(back).toMatch(/\?$/)
  })
})
