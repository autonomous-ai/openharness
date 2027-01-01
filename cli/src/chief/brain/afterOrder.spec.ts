/** What Chief offers behind an order that went is held for their yes, or it is not offered. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, wren: ChiefAgent, says: string, tells: string | undefined, order: string | undefined, streams: boolean, reading: object | undefined
/** The model writes on. */
const pass_ = () => new Promise((done) => setTimeout(done, 20))
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 14, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); says = ''; tells = order = undefined; streams = false; reading = undefined
  wren = reader.add('Wren'); reader.add('Harbor')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, reads: (async () => reading) as never,
    session: { ask: async (text, options) => {
      if (tells) { const message = tells; tells = undefined; await delivery.tell(talk.turn()!, { agents: ['Wren'], message, words: order ?? talk.turn()!.heard }) }
      const out = written(says, text)
      if (streams) for (let at = 9; at < out.length + 9; at += 9) { options?.onText?.(out.slice(0, at), false); await pass_() }
      return { text: out, tokens: 1 }
    }, close: async () => {} },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
let voices = 0
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `q${++voices}`, text } }); await pass(4_000); return devices.clips.slice(from).map((one) => one.text.replace(/^\[\w+\] /, '')).join(' ') }

describe('behind an order that went', () => {
  it.each([
    ['Tell Wren to use the old font again. What was that font called?', 'Use the old font again.', 'Nobody has said what it is called. Should Wren repeat it?', "I'm asking Wren what it is called."],
    ['Tell Wren to use the old font again. What was that font called?', 'Use the old font again.', 'Nobody has said what it is called, shall Wren look it up?', "I'm asking Wren what it is called."],
    ['Tell Wren to use the old font again. What was that font called?', 'Use the old font again.', 'Nobody has said it — did Wren mention it?', "Nobody has said it. I'm asking Wren."],
    ['Tell Wren to use the old font again. What was that font called?', 'Use the old font again.', 'Nobody has said it. Shall I ask Wren?', "Nobody has said it. I'm asking Wren."],
    ['Cho Wren dùng lại phông cũ. Phông đó tên gì nhỉ?', 'Dùng lại phông cũ.', 'Tên phông thì chưa ai nói, để Wren nhắc lại nhé?', 'Tên phông thì chưa ai nói. Để hỏi Wren.'],
  ])('"%s": what they asked beside it is asked, and not offered (%s, %s)', async (heard, message, reply, left) => {
    tells = message; says = reply
    const said = await say(heard)
    expect(said).toContain(left)
    expect(said).not.toContain('?')
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual([message, heard.slice(heard.indexOf('. ') + 2)])
  })
  it.each([
    ['Wren called it the round one, right?', ''], ['I will have Wren repeat it, okay?', ''], ['Did Wren mention it?', ''], ['If you like, shall Wren repeat it?', ''],
    ['Should Wren check the header, too?', ''], ['Để Wren nhắc lại, được không?', ''],
    ['It was the round one, did Wren say so?', ''], ['In that case, shall Wren repeat it?', ''], ['I will find out right away, with Wren?', ''], ['If nobody has said it, shall Wren repeat it?', ''], ['At 10:30 nobody had said it, shall Wren repeat it?', 'At 10:30 nobody had said it.'],
  ])('"%s" leaves no promise and no broken piece: "%s"', async (reply, left) => {
    tells = 'Use the old font again.'; says = reply
    const said = await say('Tell Wren to use the old font again. What was that font called?')
    expect(said.replace(/\[\w+\] /g, '')).toBe(`Told Wren: use the old font again. ${left || 'I have no answer to that.'}`)
  })
  it.each([['Could you ask Wren to think of a name for the kite?', 'ask Wren to think of a name for the kite?'], ['Can you please tell Wren to think of a name for the kite?', 'tell Wren to think of a name for the kite'], ['Bảo Wren nghĩ tên cho con diều được không?', 'Bảo Wren nghĩ tên cho con diều']])('"%s" asks nothing beside the order', async (heard, words) => {
    tells = heard.startsWith('B') ? 'Nghĩ tên cho con diều.' : 'Think of a name for the kite.'; order = words; says = ''
    const said = await say(heard)
    expect(said.replace(/\[\w+\] /g, '')).toMatch(/^(?:Told Wren: think of a name for the kite|(?:Đã )?(?:[Nn]hắn|[Bb]áo|[Nn]ói).*Wren.*[Nn]ghĩ tên cho con diều)\.$/)
  })
  it.each(['Do you mean Harbor?', 'Should Harbor wait as well?'])('"%s" asks about somebody who got nothing: it is asked', async (reply) => {
    tells = 'Use the old font again.'; says = reply
    expect(await say('Tell Wren to use the old font again, and the other one to wait.')).toContain(reply)
  })
  it('a question that takes their words, and no yes, is asked', async () => {
    tells = 'Use the old font again.'; says = 'Which font do you mean, the round one or the thin one?'
    expect(await say('Tell Wren to use the old font again. What was that font called?')).toContain('the round one or the thin one?')
  })
  it.each(['Shall I ask Harbor?', 'Shall I pass that on to Harbor?'])('"%s": that one gets the rest of what they said, and nothing of the order to Wren', async (offer) => {
    tells = 'Use the old font again.'; order = 'Tell Wren to use the old font again.'; says = `Nobody has said it. ${offer}`
    await say('Tell Wren to use the old font again. What was that font called?')
    says = 'I see.'
    await say('Yes.')
    expect(devices.sends.slice(1).map((one) => one.text.split('\n')[0]).filter((one) => /old font again/.test(one))).toEqual([])
    expect(devices.sends.filter((one) => reader.agent(one.agentId)!.name === 'Wren')).toHaveLength(1)
  })
  it.each(['And make it blue.', 'And print the poster in blue.', 'And make it blue?', 'Can you make it blue too?'])('nor what they put behind that order: "%s"', async (more) => {
    tells = 'Use the old font again.'; order = 'Tell Wren to use the old font again.'; says = 'Nobody has said it. Shall I ask Harbor?'
    await say(`Tell Wren to use the old font again. ${more} What was that font called?`)
    says = 'I see.'
    await say('Yes.')
    expect(devices.sends.filter((one) => reader.agent(one.agentId)!.name === 'Harbor' && /blue|again/.test(one.text.split('\n')[0]!))).toEqual([])
  })
  it('an offer to tell somebody who got nothing is held: a yes to it goes to that one', async () => {
    tells = 'Use the old font again.'; order = 'Tell Wren to use the old font again'; says = 'Shall I tell Harbor to wait as well? <offer to="Harbor">Wait as well.</offer>'
    expect(await say('Tell Wren to use the old font again, and the other one to wait.')).toMatch(/Harbor.*\?$/)
    await say('Yes.')
    expect(devices.sends.map((one) => reader.agent(one.agentId)!.name)).toEqual(['Wren', 'Harbor'])
  })
  it.each([
    ['How many tests are red? And tell Wren to mend the sign-in first.', 'Mend the sign-in first.', 'I have not seen anything about that.', 'Yes.', 'How many tests are red?'],
    ['How many tests are red? Also, tell Wren to mend the sign-in first.', 'Mend the sign-in first.', 'I have not seen anything about that.', 'Yes.', 'How many tests are red?', 'tell Wren to mend the sign-in first.'],
    ['How many tests are red? Oh, and tell Wren to mend the sign-in first.', 'Mend the sign-in first.', 'I have not seen anything about that.', 'Yes.', 'How many tests are red?', 'tell Wren to mend the sign-in first.'],
    ['Có mấy kiểm thử bị đỏ? Với lại kêu Wren sửa cái đăng nhập trước.', 'Sửa cái đăng nhập trước.', 'Chưa ai nói gì về chuyện đó.', 'Ừ.', 'Có mấy kiểm thử bị đỏ?', 'kêu Wren sửa cái đăng nhập trước.'],
    ['Có mấy kiểm thử bị đỏ? Với lại kêu Wren sửa cái đăng nhập trước.', 'Sửa cái đăng nhập trước.', 'Chưa ai nói gì về chuyện đó.', 'Ừ.', 'Có mấy kiểm thử bị đỏ?'],
  ].flatMap((one) => [false, true].map((is) => [one[0]!, is, one.slice(1)] as const)))('"%s": a yes to "Shall I ask Wren?" asks the question, and that alone (its words come bit by bit: %s)', async (heard, is, [message, reply, yes, question, part]) => {
    streams = is
    reader.write(wren, 'agent', 'I am on the tests and the sign-in. Kiểm thử và đăng nhập.')
    tells = message; says = reply; order = part
    expect(await say(heard)).toMatch(/(?:Shall I ask Wren|Hỏi Wren nhé)\?$/)
    says = 'Nobody has said anything about that.'
    await say(yes)
    expect(devices.sends.map((one) => one.text.split('\n')[0]).slice(1)).toEqual([question])
  })
  it.each(['Since when?', 'And green?', 'From which day?'])('what they said behind the question is kept: "%s"', async (more) => {
    reader.write(wren, 'agent', 'I am on the tests and the sign-in.')
    tells = 'Mend the sign-in first.'; order = 'Tell Wren to mend the sign-in first.'; says = 'I have not seen anything about that.'
    expect(await say(`How many tests are red? ${more} Tell Wren to mend the sign-in first.`)).toMatch(/Shall I ask Wren\?$/)
    await say('Yes.')
    expect(devices.sends.slice(1).map((one) => one.text).join(' ')).toContain(more.replace(/[?.]$/, ''))
  })
  // The yes to "Shall I ask Wren?" sent the order for nobody with the question (2026-12-31).
  it.each([
    ['How many tests are red? Also make the header blue. And tell Wren to mend the sign-in first.', 'Mend the sign-in first.', 'tell Wren to mend the sign-in first.', 'Yes.', 'How many tests are red?'],
    ['How many tests are red? Since when? Also make the header blue. And tell Wren to mend the sign-in first.', 'Mend the sign-in first.', 'tell Wren to mend the sign-in first.', 'Yes.', 'How many tests are red? Since when?'],
    ['Có mấy kiểm thử bị đỏ? Với lại đổi đầu trang sang xanh. Rồi kêu Wren sửa cái đăng nhập trước.', 'Sửa cái đăng nhập trước.', 'kêu Wren sửa cái đăng nhập trước.', 'Ừ.', 'Có mấy kiểm thử bị đỏ?'],
  ].flatMap((one) => [false, true].map((is) => [one[0]!, is, one.slice(1)] as const)))('an order for nobody beside the question never goes by a yes to that: "%s" (%s)', async (heard, is, [message, part, yes, question]) => {
    streams = is
    reader.write(wren, 'agent', 'I am on the tests and the sign-in. Kiểm thử và đăng nhập.')
    tells = message; order = part; says = 'I have not seen anything about that.'
    await say(heard)
    says = 'Nobody has said anything about that.'
    await say(yes!)
    expect(devices.sends.slice(1).map((one) => one.text.split('\n')[0])).toEqual([question])
  })
  it.each(['No.', 'Thôi.', 'Yes…', 'Mm.'])('"%s" to the offer sends nothing, where its reader finds no answer in it', async (words) => {
    reader.write(wren, 'agent', 'I am on the tests and the sign-in.')
    tells = 'Mend the sign-in first.'; says = 'I have not seen anything about that.'
    expect(await say('How many tests are red? And tell Wren to mend the sign-in first.')).toMatch(/Shall I ask Wren\?$/)
    reading = { options: [0.1, 0], ways: { own: 0, later: 0, over: 0, else: 0.9 } }
    expect(await say(words)).not.toMatch(/Wren has it|Sent to Wren/)
    expect(devices.sends).toHaveLength(1)
  })
  // "Nhớ hỏi Wren số của tuần trước." was read back as "Bảo Wren nhớ hỏi Wren …": Wren would have been told to ask itself (2026-12-31).
  it.each([
    ['Nhớ hỏi Wren số của tuần trước.', 'Chuyển chuyện đó cho Wren nhé?', "Hỏi Wren ‘số của tuần trước’ nhé?", 'Ừ.', 'Số của tuần trước?'],
    ['Đừng quên hỏi Wren số của tuần trước nha.', 'Chuyển chuyện đó cho Wren nhé?', "Hỏi Wren ‘số của tuần trước’ nhé?", 'Ừ.', 'Số của tuần trước?'],
    ['Nhớ bảo Wren in lại tờ giá.', 'Chuyển chuyện đó cho Wren nhé?', 'Bảo Wren in lại tờ giá nhé?', 'Ừ.', 'In lại tờ giá.'],
    ['Remember to ask Wren for the numbers of last week.', 'Shall I pass that on to Wren?', 'Should I ask Wren, ‘the numbers of last week’?', 'Yes.', 'The numbers of last week?'],
    ["Don't forget to tell Wren to print the price list again.", 'Shall I pass that on to Wren?', 'Should I tell Wren, ‘print the price list again’?', 'Yes.', 'Print the price list again.'],
  ])('"%s": what it asks back is what that agent is asked or told, and a yes sends just that', async (heard, reply, asks, yes, goes) => {
    says = reply
    expect(await say(heard)).toBe(asks)
    says = 'I see.'
    await say(yes)
    expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual([goes])
  })
  // The reader took "Ừ." for no answer, and "Hỏi Wren nhé?" was all they heard to it, again (2026-12-31).
  it.each([['How many tests are red? And tell Wren to mend the sign-in first.', 'Mend the sign-in first.', 'I have not seen anything about that.', 'Yes.', 'How many tests are red?'],
    ['Có mấy kiểm thử bị đỏ? Với lại kêu Wren sửa cái đăng nhập trước.', 'Sửa cái đăng nhập trước.', 'Chưa ai nói gì về chuyện đó.', 'Ừ.', 'Có mấy kiểm thử bị đỏ?']])('"%s": a bare yes is one, whatever its reader makes of it', async (heard, message, reply, yes, question) => {
    reader.write(wren, 'agent', 'I am on the tests and the sign-in. Kiểm thử và đăng nhập.')
    tells = message; says = reply
    expect(await say(heard)).toMatch(/(?:Shall I ask Wren|Hỏi Wren nhé)\?$/)
    reading = { options: [0.1, 0], ways: { own: 0, later: 0, over: 0, else: 0.9 } }
    await say(yes)
    expect(devices.sends.map((one) => one.text.split('\n')[0]).slice(1)).toEqual([question])
  })
})

// "Who changed that deadline?", right after what Bakery needs by five, was offered to an agent that has nothing to do with it (2026-12-31).
describe('whom Chief would ask, of what was just spoken of', () => {
  const about = async (): Promise<void> => {
    reader.write(wren, 'agent', 'The banner has to be ready by five.')
    says = 'Wren needs the banner by five.'
    await say('What is Wren doing?')
  }
  it.each([['Who changed that deadline?', 'Harbor'], ['Who came up with that?', 'Harbor'], ['Ai đổi giờ đó vậy?', 'Harbor']])('is only who it is of: "%s" goes to nobody else, and nobody else is offered', async (heard, other) => {
    await about()
    says = `Nobody has said.<offer to="${other}">${heard}</offer>`
    const said = await say(heard)
    expect([said, devices.sends]).toEqual([expect.not.stringContaining(other), []])
    expect(said).toMatch(/Nobody has said|no answer|chưa/iu)
  })
  it('nor by code, for one word that it wrote', async () => {
    await about()
    reader.write(reader.agents().find(({ name }) => name === 'Harbor')!, 'agent', 'I moved the deadline page.')
    says = 'Nobody has said who. Shall I ask Harbor?'
    expect([await say('Who changed that deadline?'), devices.sends]).toEqual([expect.not.stringContaining('Harbor'), []])
  })
  it.each([['Who changed that deadline?', 'Wren'], ['Does Harbor know about that?', 'Harbor'], ['How many tests are red?', 'Harbor']])('and else as before: "%s" to %s', async (heard, other) => {
    await about()
    says = `Nobody has said.<offer to="${other}">${heard}</offer>`
    expect(await say(heard)).toContain(other)
  })
})
