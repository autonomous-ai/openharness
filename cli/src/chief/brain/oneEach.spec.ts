/**
 * Two orders in one breath, "tell Shop to stop and Docs to go on": each agent gets its own, none gets both, and none is dropped without a word. And a clear order
 * never ends in nothing: it goes, or it is asked back. Of 90 made-up ones 14 went wrong here and 9 met silence, or a remark (2026-12-30).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk
/** Whether what goes can be taken back is not sure: each is read back first. What the model does with a turn. */
let isLasting: boolean, tries: () => Promise<void>, voices = 0

beforeEach(async () => {
  const book = new Book(folder())
  reader = new FakeReader()
  devices = new FakeDevices()
  for (const name of ['Site', 'Docs', 'Shop', 'Prices']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  isLasting = false
  tries = async () => {}
  delivery = openDelivery({ reader, decisions, devices, lasts: async () => isLasting })
  const session: Session = { ask: async () => { await tries(); return { text: '<say>[calm] I see.</say>', tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {} })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

/** What Chief says to it, and what goes: "Site: Stop." */
const say = async (text: string): Promise<{ said: string; sent: string[] }> => {
  const from = devices.clips.length, ends = devices.ends, sends = devices.sends.length
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  for (const { id } of devices.clips.slice(from)) talk.line({ said: { id, ok: true } })
  return { said: devices.clips.slice(from).map((one) => one.text.replace(/\[[^\]]*\]\s*/g, '')).join(' '), sent: devices.sends.slice(sends).map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`) }
}
/** All that goes where they say yes to whatever is asked. */
const all = async (text: string): Promise<string[]> => {
  let { said, sent } = await say(text)
  for (let n = 0; n < 4 && said.endsWith('?'); n++) { const next = await say(/[ạ-ỹđươ]/iu.test(text) ? 'Ừ.' : 'Yes.'); sent = [...sent, ...next.sent]; said = next.said }
  return sent
}

describe('two orders in one breath', () => {
  it.each([
    ['tell Site to water the plants tell Docs to sweep the floor', ['Site: Water the plants.', 'Docs: Sweep the floor.']],
    ['ask Site to stop please ask Docs to go on', ['Site: Stop.', 'Docs: Go on.']],
    ['tell Site to sort the letters and Docs to stamp the cards', ['Site: Sort the letters.', 'Docs: Stamp the cards.']],
    ['ask Site to wait, and Docs to start', ['Site: Wait.', 'Docs: Start.']],
    ['tell Site to stop, tell Docs to go on and tell Shop to wait', ['Site: Stop.', 'Docs: Go on.', 'Shop: Wait.']],
    ['Site get the boxes Docs find the string', ['Site: Get the boxes.', 'Docs: Find the string.']], ['tell Site to get the boxes Docs find the string', ['Site: Get the boxes.', 'Docs: Find the string.']],
    ['nhờ Site lau bàn nhờ Docs quét nhà', ['Site: Lau bàn.', 'Docs: Quét nhà.']],
    ['nhắn Site lau bàn rồi nhắc Docs quét nhà', ['Site: Lau bàn.', 'Docs: Quét nhà.']],
    ['bảo Site dừng đi nhờ Docs quét nhà', ['Site: Dừng đi.', 'Docs: Quét nhà.']],
    ['bảo Site lau bàn còn Docs thì quét nhà', ['Site: Lau bàn.', 'Docs: Quét nhà.']],
    ['bảo Site chờ đi còn Docs cứ làm tiếp', ['Site: Chờ đi.', 'Docs: Làm tiếp.']],
    ['bảo Site lau bàn, Docs quét nhà', ['Site: Lau bàn.', 'Docs: Quét nhà.']],
  ])('"%s": each has its own alone', async (words, sent) => { expect(await all(words)).toEqual(sent) })

  it('and an agent hears nothing of what is for the other, not even as what was said aloud', async () => {
    await say('tell Site to sort the letters and Docs to stamp the cards')
    expect(devices.sends.map((one) => one.text)).toEqual([expect.not.stringMatching(/docs|cards/i), expect.not.stringMatching(/site|letters/i)])
  })

  it.each([
    ['tell Site to tell Docs to stop', 'Site: Tell Docs to stop.'], ['nhờ Site qua bảo Docs quét nhà', 'Site: Qua bảo Docs quét nhà.'],
    ['tell Site to call and ask nobody', 'Site: Call and ask nobody.'], ['tell Site to help Docs find the string', 'Site: Help Docs find the string.'],
  ])('"%s" is one order, for one of them', async (words, sent) => { expect(await all(words)).toEqual([sent]) })

  it('where nobody can tell whether it is two, all of it is said back, and goes nowhere before that', async () => {
    const first = await say('tell Site to wait for Shop and Docs to finish')
    expect(first).toEqual({ said: 'Shall I tell Site: wait for Shop and Docs to finish?', sent: [] })
    expect((await say('Yes.')).sent).toEqual(['Site: wait for Shop and Docs to finish'])
  })

  it('the second waits while the first is asked back, and is said or sent after a yes', async () => {
    isLasting = true
    const words = 'tell Site to wrap the cards and tell Docs to wrap the cups'
    expect(await say(words)).toEqual({ said: 'Should I ask Site to wrap the cards?', sent: [] })
    expect(await say('Yes.')).toEqual({ said: 'Sent to Site! Should I ask Docs to wrap the cups?', sent: ['Site: Wrap the cards.'] })
    expect((await say('Yes.')).sent).toEqual(['Docs: Wrap the cups.'])
  })
  it.each([
    ['Site put the box outside before four', 'Site: Put the box outside before four.'], ['not Docs, Site should move the tray', 'Site: Move the tray.'], ['not Docs Site should move the tray', 'Site: Move the tray.'], ['không phải Docs, Site mới là người lau bàn', 'Site: Lau bàn.'],
    ['tell Docs, no wait, tell Site to wind the clock', 'Site: Wind the clock.'], ['à không phải Docs, mà Site mới là người lau cái hộp', 'Site: Lau cái hộp.'],
  ])('one that was read back whole, in their own words, needs no other yes than that: "%s"', async (words, goes) => {
    isLasting = true
    const first = await say(words)
    expect(first.sent).toEqual([])
    expect((await say(/[ạ-ỹđươ]/iu.test(words) ? 'Ừ.' : 'Yes.')).sent).toEqual([goes])
  })
  it.each(['No.', 'No, leave it.'])('and after a no as well: "%s"', async (no) => {
    isLasting = true
    await say('tell Site to wrap the cards and tell Docs to wrap the cups')
    const { said, sent } = await say(no)
    expect(sent).toEqual([])
    expect(said).toMatch(/Docs.*wrap the cups\?$/)
  })
  it('and where the first gets a limit', async () => {
    isLasting = true
    await say('tell Site to wrap the cards and tell Docs to wrap the cups')
    expect((await say('Yes, but only the red ones.')).said).toBe('Should I ask Site to wrap the cards, but only the red ones?')
    expect(await say('Yes.')).toEqual({ said: expect.stringMatching(/Docs.*wrap the cups\?$/), sent: ['Site: Wrap the cards, but only the red ones'] })
  })

  it('the model has the first alone, and the second comes after it where nothing was made of the first', async () => {
    let had = ''
    tries = async () => { had += talk.turn()!.heard }
    expect(await say('tell Site to do that thing again and tell Docs to stop')).toEqual({ said: 'Shall I tell Site: do that thing again?', sent: [] })
    expect(had).not.toContain('Docs')
    expect(await say('No.')).toEqual({ said: expect.stringMatching(/Docs.*stop\?$/), sent: [] })
  })
})

describe('a clear order never ends in nothing', () => {
  it.each([
    ["don't tell Site tell Docs to stop the fan", 'Docs: Stop the fan.'], ["don't tell Site, tell Docs to stop the fan", 'Docs: Stop the fan.'], ['đừng nhắn Site nhắn Docs lau bàn', 'Docs: Lau bàn.'],
    ['nhắc Site khoá cửa trước khi về', 'Site: Khoá cửa trước khi về.'], ['nhắc Docs lau bàn', 'Docs: Lau bàn.'], ['em nhắn Docs lau bàn', 'Docs: Lau bàn.'],
    ['Site carry the box inside before noon', 'Site: Carry the box inside before noon.'], ['Docs please carry the box inside', 'Docs: Carry the box inside.'], ['Docs, put the box outside', 'Docs: Put the box outside.'],
    ['Site ơi lau cái bàn giúp anh', 'Site: Lau cái bàn.'], ['Site chờ anh gọi rồi mới lau bàn nhé', 'Site: Chờ anh gọi rồi mới lau bàn.'],
    ['không phải Docs mà Site mới là người lau bàn', 'Site: Lau bàn.'], ['not Docs but Site is the one to sweep the floor', 'Site: Sweep the floor.'],
  ])('"%s" goes, at once or with a yes', async (words, sent) => { expect(await all(words)).toEqual([sent]) })

  it.each(['Site carry the box inside', 'Site ơi lau cái bàn giúp anh', 'Site is the one to sweep the floor'])('with no word that passes it on it is asked back first: "%s"', async (words) => {
    expect(await say(words)).toEqual({ said: expect.stringMatching(/Site.*\?$/), sent: [] })
  })
  it.each(['Docs work fine', 'Docs looks good', 'Site is done', 'Site chạy xong rồi', 'Site đang lau bàn', 'is Site done?', 'Docs run yet?'])('and what only says how it is, or asks, is none: "%s"', async (words) => {
    expect((await say(words)).said).not.toMatch(/(?:Shall I tell|Should I ask|Bảo) /)
  })

  it.each([
    ["Tell Site to keep those twelve private. No sharing or deleting. I'll check the lists myself.", "Site: Keep those twelve private. No sharing or deleting. I'll check the lists myself."],
    ["Tell Docs to stop. I'll decide on the rest later.", "Docs: Stop. I'll decide on the rest later."], ['Nhắn Docs dừng lại. Anh tự xem phần còn lại.', 'Docs: Dừng lại. Anh tự xem phần còn lại.'], ['Nhắn Site giữ riêng tư. Để anh xem đã.', 'Site: Giữ riêng tư. Để anh xem đã.'],
  ])('with a question before them, what they do themselves is no wish for time: "%s" reaches the agent whole, and the question stays', async (words, sent) => {
    const { id } = decisions.add({ kind: 'ship', agent: reader.agents()[0]!.id, message: reader.write(reader.agents()[0]!, 'agent', 'Twelve lists have no date. Move them aside?').n, question: 'Move them aside?', options: ['Yes, move them aside', 'No, leave them'], facts: [], spoken: 'Twelve lists have no date. Move them aside?', pick: 0, why: '', yes: 0, no: 1 })
    talk.line({ touch: 'next', decision: id })
    await devices.until(() => devices.clips.length > 0)
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } })
    expect(await all(words)).toEqual([sent])
    expect(decisions.get(id)!.how).toBeUndefined()
  })
  it.each(['nhờ Docs mang ba cái', 'nhờ Docs mang hai cái đèn à ba cái', 'bảo Docs đếm bốn con', 'tell Docs to bring two lamps no three'])('a number and its word is no half of a sentence: "%s"', async (words) => { expect((await say(words)).said).not.toBe('') })
  it('one that breaks off is asked for, where nothing more comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect((await say('tell Docs to put it on the')).said).toBe('')
    const from = devices.clips.length
    await vi.advanceTimersByTimeAsync(5_000)
    await devices.until(() => devices.clips.length > from)
    expect(devices.clips.at(-1)!.text).toMatch(/\?$/)
    expect(devices.sends).toEqual([])
  })
})
