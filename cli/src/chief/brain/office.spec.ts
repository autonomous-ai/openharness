/**
 * A talk in a loud office. Chief cannot tell their voice from another's, so the words have to: where it is in doubt whether something was
 * for it in the middle of a talk, silence is the better mistake. Right after its question a short answer in the language of the talk
 * counts (the lead, 2026-12-29).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, van: ChiefAgent, note: Decision
/** What the model does with their words, and says. */
let mind: (heard: string) => string | Promise<string>
let asked: string[], voices: number, isWriting: boolean, odds: number | undefined

beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[van] = ['Van', 'Shelf'].map((name) => reader.add(name))
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  asked = []
  voices = 0
  isWriting = false
  odds = undefined
  mind = () => '<say>[calm] I see.</say>'
  const session: Session = {
    ask: obeys(() => talk, delivery, () => reader.agents(), async (text, options) => {
      const heard = /They said: "([^]*?)"\s*$/m.exec(text)?.[1] ?? text
      asked.push(heard)
      const out = await mind(heard)
      // As the real one writes: bit by bit.
      if (isWriting) for (let at = 9; at < out.length + 9; at += 9) { options?.onText?.(out.slice(0, at), false); await new Promise((done) => setImmediate(done)) }
      return { text: out, tokens: 1 }
    }),
    close: async () => {},
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, whom: async () => odds })
  note = decisions.add({
    kind: 'other', agent: van.id, message: reader.write(van, 'agent', 'The gate is stuck, and the painters come at nine. I can paste them a note. Should I?').n, question: 'Paste the painters a note about the gate?', options: ["I'll paste it to the painters", 'No, leave it'],
    facts: ['They come at nine'], spoken: 'The gate is stuck, and the painters come at nine. Paste them a note about it?', pick: 0, why: 'They would stand outside.', topic: 'Gate note', yes: 0, no: 1,
  })
  talk.line({ touch: 'next', decision: note.id })
  await devices.until(() => devices.clips.length === 1)
})
afterEach(async () => { await talk.close(); decisions.stop() })

/** [unsure]: words of it that the recognizer doubts, so that what would be sent of it is asked first. */
const say = async (text: string, unsure?: string[]): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text, ...(unsure && { unsure }) } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const decide = (option: string | undefined, words: string) => delivery.decide(talk.turn(), { decision: note.id, ...(option && { option }), words, clear: true })

it.each([
  'let me ask my wife first', 'let me finish this first', "don't tell me", 'go back to the other tab', 'keep the change', 'hold the door for me', 'the meeting moved to Tuesday', 'make mine a small one',
])('what says nothing of the question is not its answer, by code or with a model that takes it for one: "%s"', async (words) => {
  mind = async (heard) => { await decide(undefined, heard); return '<say>[cheerful] Done.</say>' }
  await say(words)
  expect(devices.sends).toEqual([])
  // Or they want time for it.
  expect(decisions.get(note.id)!.how ?? 'later').toBe('later')
})

it.each(['chờ anh xem đã', 'không rảnh', 'để anh hỏi vợ đã'])('nor by code in the other language, where only a model can tell: "%s"', async (words) => {
  await say(words)
  expect(devices.sends).toEqual([])
})

it.each(['only the painters, not the plumber', 'wait until Monday', 'paste it but leave out the time', 'just tell them to ring', 'not before nine', 'đợi đến thứ hai'])('and what does goes in their own words: "%s"', async (words) => {
  mind = async (heard) => { await decide(undefined, heard); return '<say>[cheerful] Done.</say>' }
  await say(words)
  if (devices.sends.length) expect(devices.sends).toMatchObject([{ agentId: van.id, text: expect.stringContaining(words) }])
  else expect(devices.clips.at(-1)!.text).toMatch(/\?$|^Okay/)
})

it('people who speak to each other get nothing, in either language, and the talk stays in its own', async () => {
  mind = () => '<say>[curious] The question is still: paste them a note?</say>'
  await say('what is Shelf doing')
  const clips = devices.clips.length
  // That these are not for Chief the judge tells, and no rule about the question.
  odds = -6
  for (const words of ['cái đó để trên bàn đi', 'anh gửi cho chị Lan chưa', 'mấy giờ họp vậy', 'so I told him it was on the second floor and he went up', 'yeah the blue ones came in yesterday, they are really nice']) expect(await say(words), words).toBe('')
  expect(devices.clips).toHaveLength(clips)
  // And they are not listened to for longer: "yeah …" may have been an answer.
  expect(devices.missed).toBeGreaterThanOrEqual(4)
  odds = 4
  mind = () => '<say>[cheerful] Shelf waits for the oak.</say>'
  expect(await say('what does Shelf wait for')).toBe('Shelf waits for the oak.')
})

it.each(['đang bận', 'lúc khác nhé', 'mười phút nữa', 'sau bữa trưa đi'])('before they have said a word the talk is in no language of theirs, and what they say first is heard in either: "%s"', async (words) => {
  mind = () => '<say>[calm] Ừ, để sau nhé.</say>'
  expect(await say(words)).not.toBe('')
})

it('what is long is not dropped for that: the model tells whom it is for', async () => {
  await say('what is Shelf doing')
  mind = () => '<say></say>'
  for (const words of ['from now on nothing goes out to anybody on a Friday', 'so I told him it was on the second floor and he went up']) { await say(words); expect(asked).toContain(words) }
})

it('a call beside the Pro, in another language than they talk to Chief in, is no answer, however often "right" comes in it', async () => {
  await say('what is Shelf doing')
  // One word of the call is in what an agent wrote last.
  reader.write(van, 'agent', 'Hết giấy in rồi.')
  const from = asked.length, call = 'Dạ, đúng xe đó nha. Tự lái về. Đúng rồi, đúng rồi, đúng rồi. Thì chiếc xe màu trắng là xe của anh Tư, không có đồ gì trong đó hết, mai em qua lấy.'
  // Whose the first of it is the model tells, and the rest is the call's too.
  odds = -6
  for (const words of [call, 'Đúng rồi.', 'Dạ, vâng.', call, 'Ừ.']) expect(await say(words), words).toBe('')
  expect(asked).toHaveLength(from)
  expect(devices.sends).toEqual([])
  // It is still before them, and what they say to Chief itself is heard as before.
  odds = 3
  expect(await say('yes, paste it')).toMatch(/^Told Van: [^.]+\.$/)
})

it('a long turn of theirs in the other language, with nothing asked before it, is the model\'s to tell too: it is not thrown away by code', async () => {
  await say('what is Shelf doing')
  mind = async () => '<say>[calm] Bên đó sửa xong giá rồi.</say>'
  odds = 3
  expect(await say('Giá vẫn ghi bằng đô la. Hai cái nút trông giống nhau. Chân trang mất trên điện thoại. Bên đó có gì mới?')).toBe('Bên đó sửa xong giá rồi.')
})
/** Made up: an answer of theirs, as long as a call, in the other language. */
const LONG = 'cứ dán cho họ đi em nha, mà viết to to lên một chút, tại mấy người đó hay đi nhanh lắm, không ai chịu đứng lại đọc đâu'
it('a long one right after a question of Chief\'s may be their answer: the model tells, and what it takes it for is said back before it goes', async () => {
  await say('what is Shelf doing')
  talk.line({ touch: 'next', decision: note.id }); await devices.until(() => /Paste them a note/.test(devices.clips.at(-1)!.text) && devices.clips.length > 2)
  const from = asked.length
  mind = async (heard) => { if (heard.startsWith('cứ dán')) await decide("I'll paste it to the painters", heard); return '<say>[curious] Dán một tờ cho họ, viết to, đúng không?</say>' }
  expect(await say(LONG)).toBe('Dán một tờ cho họ, viết to, đúng không?')
  expect([asked.length > from, devices.sends]).toEqual([true, []])
  await say('ừ')
  expect(devices.sends).toMatchObject([{ agentId: van.id }])
})

it('and where the model says nothing to it, it was a call: so is each "right" of the next minute', async () => {
  await say('what is Shelf doing')
  talk.line({ touch: 'next', decision: note.id }); await devices.until(() => /Paste them a note/.test(devices.clips.at(-1)!.text) && devices.clips.length > 2)
  const from = asked.length, clips = devices.clips.length
  mind = () => '<say></say>'
  expect(await say(LONG)).toBe('')
  expect(asked.length).toBe(from + 1)
  for (const words of ['Đúng rồi.', 'Ừ.', LONG, 'Dạ, vâng.']) expect(await say(words), words).toBe('')
  expect([asked.length, devices.clips.length, devices.sends]).toEqual([from + 1, clips, []])
  // The talk is in its own language still.
  odds = 3
  expect(await say('yes, paste it')).toMatch(/^Told Van: [^.]+\.$/)
})

it.each([['marks nothing', async (): Promise<string> => 'It is a call.'], ['takes it for an answer, and says nothing then', async (heard: string): Promise<string> => { await decide("I'll paste it to the painters", heard); return '<say></say>' }], ['takes it for an order, and says nothing then', async (heard: string): Promise<string> => { await delivery.tell(talk.turn(), { agents: ['Shelf'], message: heard, words: heard }); return '<say></say>' }]] as const)('nor does code speak for a model that %s: it was a call', async (_, does) => {
  await say('what is Shelf doing')
  talk.line({ touch: 'next', decision: note.id }); await devices.until(() => /Paste them a note/.test(devices.clips.at(-1)!.text) && devices.clips.length > 2)
  const clips = devices.clips.length
  mind = does as typeof mind
  for (const words of [LONG, 'Đúng rồi.']) expect(await say(words), words).toBe('')
  expect([devices.clips.length, devices.sends]).toEqual([clips, []])
})

it('but as much in it of what they were asked, or of an agent of theirs, is for the model to tell', async () => {
  await say('what is Shelf doing')
  mind = () => '<say>[calm] Ừ.</say>'
  const words = 'Dạ, nói với bên sơn là cái cổng bị kẹt rồi, sáng mai chín giờ họ tới thì cứ gọi cho Van ra mở, đừng để họ đứng chờ ngoài đường lâu quá.'
  await say(words)
  expect([...asked, ...devices.sends.map((one) => one.text), ...devices.clips.map((one) => one.text)].join(' ')).toMatch(/cái cổng bị kẹt/)
})

it.each(['the painters, hm, right', 'the painters, okay, yeah?', 'the painters, à, ừ nhỉ'])('the question they have heard is not put again beside an answer, and never for words that were for somebody else: "%s"', async words => {
  mind = () => '<say>[curious] They come at nine. Paste them a note about it?</say>'
  expect(await say('when do the painters come')).toBe('They come at nine.')
  expect(await say('and who are they')).toBe('They come at nine.')
  mind = () => '<say>[curious] The question is still whether to paste the painters a note.</say>'
  odds = -6
  // Right behind Chief's words it may be asked back once (silence.ts), and never with the question.
  expect(await say(words)).toMatch(/^(?:|I couldn't make that out\. Once more\?|Chưa nghe ra câu đó\. Nói lại giúp nhé\?)$/)
})

it('nor where they ask about it: that is answered, and it is put again to a bare yes', async () => {
  mind = () => '<say>[curious] They come at nine. Paste them a note about it?</say>'
  for (const words of ['when do the painters come', 'and who are they', 'what would the note say']) await say(words)
  mind = () => '<say>[curious] That the gate is stuck. Paste them a note about it?</say>'
  expect(await say('what is the note about')).toBe('That the gate is stuck.')
  expect(await say('Yes.')).toMatch(/Paste them a note about it\?$/)
  expect(devices.sends).toEqual([])
  await say('Yes.')
  expect(devices.sends).toHaveLength(1)
})

it('nor is it put behind every answer where they only share a word with it', async () => {
  mind = () => '<say>[curious] They come at nine. Paste them a note about it?</say>'
  await say('when do the painters come')
  for (const words of ['who has the note paper', 'is the old gate gone', 'how many people come']) expect(await say(words), words).toBe('They come at nine.')
})

it('says no sentence twice in one clip, whoever wrote it', async () => {
  mind = () => '<say>[calm] They come at nine. They come at nine. The gate is stuck.</say>'
  expect(await say('when do the painters come')).toBe('They come at nine. The gate is stuck.')
})

it('a yes before a full stop is the yes to what was said back, and what comes after it is heard on', async () => {
  decisions.close(note.id, 'later', {}, 'x')
  talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
  expect(await say('Tell Shelf to stop', ['stop'])).toMatch(/Shelf: stop\?$/)
  expect(await say('Yes. You know what?')).toBe('Told Shelf: stop.')
  expect(devices.sends).toMatchObject([{ text: expect.stringMatching(/^Stop\./) }])
  // What is something by itself is done as well.
  expect(await say('Tell Van to stop', ['stop'])).toMatch(/Van: stop\?$/)
  mind = () => '<say>[cheerful] Shelf has stopped.</say>'
  expect(await say('Yes. And what is Shelf doing?')).toMatch(/Van.*Shelf has stopped\.$/)
  expect(devices.sends).toHaveLength(2)
})

describe('a bare yes or no answers a question only where that was the last thing Chief said', () => {
  it.each(['Okay.', 'Yes.', 'Good.', 'Right.', 'Sure.', 'Alright.'])('"%s" after "Sent" takes note of that, and nothing is said', async (words) => {
    expect(await say('Tell Shelf to use the oak.')).toMatch(/Shelf/)
    expect(await say(words)).toBe('')
    expect(devices.sends).toHaveLength(1)
    // It is still before them, and what names it answers it.
    expect(await say('paste them the note')).not.toBe('')
  })
  it.each([['Do it.', /a note about it\?$/], ['Correct.', /a note about it\?$/]])('"%s" gets the question once more, and is no answer yet', async (words, name) => {
    await say('Tell Shelf to use the oak.')
    const back = await say(words)
    expect(back).toMatch(name)
    expect(back).toMatch(/\?$/)
    expect(devices.sends).toHaveLength(1)
  })
  it('"No." right after something went sends nothing, and is no answer to that question', async () => {
    await say('Tell Shelf to use the oak.')
    await say('No.')
    expect(devices.sends).toHaveLength(1)
    expect(decisions.get(note.id)!.how).toBeUndefined()
  })
  it('and after an answer to what they asked about it, it is still that question', async () => {
    mind = () => '<say>[calm] They come at nine.</say>'
    await say('when do the painters come')
    await say('yes, do it')
    expect(devices.sends).toMatchObject([{ agentId: van.id, text: expect.stringMatching(/^I'll paste it to the painters\n/) }])
  })
  it('also where that answer shares no word with it; an "okay" or a bare "yes" may be to either, and is asked', async () => {
    mind = () => '<say>[calm] Four of them.</say>'
    await say('how many are they')
    expect(await say('okay')).toMatch(/Paste them a note about it\?$/)
    expect(devices.sends).toEqual([])
    await say('how many are they')
    expect(await say('yes')).toMatch(/Paste them a note about it\?$/)
    expect(devices.sends).toEqual([])
    expect(await say('yes')).toMatch(/^(?:Sent|Told|Done|They have)/)
    expect(devices.sends).toMatchObject([{ agentId: van.id, text: expect.stringMatching(/^I'll paste it to the painters\n/) }])
  })
  it('and with no question before them "okay" and "great" say that they heard it: no model is asked, and nothing is said', async () => {
    decisions.close(note.id, 'later', {}, 'x')
    talk.line({ over: 'silence' }); talk.line({ touch: 'talk' })
    await say('Tell Shelf to use the oak.')
    for (const words of ['okay', 'great', 'perfect, thanks', 'alright then']) await say(words)
    expect(devices.clips.slice(2).map(({ text }) => text)).toEqual([])
    expect(asked).toEqual([])
  })
  it('but not after an answer about something else', async () => {
    mind = () => '<say>[calm] Shelf waits for the oak.</say>'
    await say('what does Shelf wait for')
    await say('okay')
    expect(devices.sends).toEqual([])
  })
})

describe('"That is not sent yet" is said of what they wanted sent, and of nothing else', () => {
  it.each(['get us a pizza, please', 'get the door, will you', 'let the cat in'])('an order by its form alone, of no agent: the model says twice that nothing is to be sent, and its own answer is said: "%s"', async (words) => {
    talk.line({ over: 'silence' })
    talk.line({ touch: 'talk' })
    mind = () => '<say>[calm] That is for you to do.</say>'
    expect(await say(words)).toBe('That is for you to do.')
  })
  it('what is for an agent, or an answer to its question, is still told as not sent', async () => {
    mind = () => '<say>[calm] The painters come at nine.</say>'
    expect(await say('tell Shelf to paint it white')).toMatch(/Shelf|didn't send/)
    expect(devices.sends.length === 1 || devices.clips.at(-1)!.text.includes("didn't send")).toBe(true)
  })
  it('an answer that was heard already is whole: a promise after it is left out, and nothing is said of sending', async () => {
    talk.line({ over: 'silence' })
    talk.line({ touch: 'talk' })
    isWriting = true
    mind = () => '<say>[calm] The gate is stuck, and the painters come at nine. I have told Van.</say>'
    const said = await say('how is it going with the gate')
    expect(said).toContain('painters')
    expect(said).not.toMatch(/didn't send|say the whole/)
  })
})
