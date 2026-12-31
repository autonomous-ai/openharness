/** Chief has asked whether it shall send something, and nothing went: no sentence of its may sound as if it had. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let devices: FakeDevices, decisions: Decisions, talk: Talk, reply: string, claims: (one: string) => boolean, voices: number, clock: number, delivery: Delivery, tells: string | undefined
beforeEach(async () => {
  clock = Date.now(); voices = 0; reply = 'I see.'; claims = () => false; tells = undefined
  const now = (): number => clock, book = new Book(folder(), now), reader = new FakeReader(now)
  devices = new FakeDevices()
  for (const name of ['Docs', 'Mill']) reader.add(name)
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices })
  const docs = reader.agents()[0]!.id
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, now,
    session: { ask: async () => {
      const message = tells
      tells = undefined
      if (message) { await delivery.tell(talk.turn(), { agents: [docs], message, words: talk.turn()!.heard }); return { text: '<say></say>', tokens: 1 } }
      return { text: `<say>${reply}</say>`, tokens: 1 }
    }, close: async () => {} },
    claims: async ({ sentences }) => sentences.filter((one) => !claims(one)),
  })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string, unsure?: string[]): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `v${++voices}`, text, ...(unsure && { unsure }) } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
}
const sent = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
/** An order whose words are doubted is read back: that question is open. */
const EN = async (): Promise<void> => { const heard = 'Tell Docs to draft a lunch invitation for noon.'; tells = 'Draft a lunch invitation for noon.'; expect(await say(heard, heard.split(' '))).toMatch(/^Shall I tell Docs.*lunch invitation for noon\?$/); expect(sent()).toEqual([]) }
const VI = async (): Promise<void> => { const heard = 'Bảo Docs soạn thư mời ăn trưa lúc mười hai giờ.'; tells = 'Soạn thư mời ăn trưa lúc mười hai giờ.'; expect(await say(heard, heard.split(' '))).toMatch(/Docs.*nhé\?$/); expect(sent()).toEqual([]) }

const YES = ['Paper moon ladder. Yes. Docs.', 'Seven past the Yes. Docs.'], YES_VI = ['Trăng giấy thang. Ừ. Docs.']
const GONE = ['Docs it is: a lunch invitation for noon.', 'A lunch invitation for noon, then.', 'Docs has it.', 'Docs is on it.', 'Okay, Docs.', 'The invitation is on its way.']
const GONE_VI = ['Docs nhé: thư mời ăn trưa lúc mười hai giờ.', 'Docs đang làm rồi.', 'Thư mời ăn trưa đang được soạn.']
describe('its own question to send is open, and nothing went', () => {
  it.each(YES.flatMap((heard) => GONE.map((one) => [heard, one])))('"%s", and "%s" is not said: it asks again', async (heard, one) => {
    await EN(); reply = one
    expect([await say(heard), sent()]).toEqual(['Shall I send it to Docs?', []])
  })
  it.each(YES_VI.flatMap((heard) => GONE_VI.map((one) => [heard, one])))('"%s", and "%s" the same', async (heard, one) => {
    await VI(); reply = one
    expect([await say(heard), sent()]).toEqual(['Gửi cho Docs nhé?', []])
  })
  it.each(['On it.', 'Will do.', 'Consider it done.'])('what names nothing of it is judged: "%s"', async (one) => {
    await EN(); reply = one; claims = (its) => its === one
    expect([await say('Paper moon ladder. Yes. Docs.'), sent()]).toEqual(['Shall I send it to Docs?', []])
  })
  it('the yes to that sends it, whole', async () => {
    await EN(); reply = GONE[0]!; await say(YES[0]!)
    expect(await say('Yes.')).toMatch(/Docs/)
    expect(sent()).toEqual([expect.stringMatching(/^Draft a lunch invitation for noon\.?$/)])
  })
  it('and the same once more is no second asking: it says that nothing went', async () => {
    await EN(); reply = GONE[0]!; await say(YES[0]!)
    expect([await say(YES[1]!), sent()]).toEqual(['Nothing went to Docs yet.', []])
  })
})
describe('and what is so is said as ever', () => {
  it.each([['When is that lunch?', 'The lunch is at noon.'], ['How is Mill doing?', 'Mill is painting the fence.'], ['It is cold in here today.', 'Then keep warm.'], ['What did I ask you to do?', 'You wanted a lunch invitation from Docs, and it has not gone.']])('"%s": "%s"', async (heard, one) => {
    await EN(); reply = one
    expect([await say(heard), sent()]).toEqual([one, []])
  })
  it.each(['No.', 'No, leave it.', "Don't send that."])('"%s" is not asked again', async (heard) => {
    await EN(); reply = 'Leaving Docs be, then.'
    expect(await say(heard)).not.toContain('?')
    expect(sent()).toEqual([])
  })
  it('a plain yes goes at once', async () => {
    await EN(); await say('Yes, Docs.')
    expect(sent()).toHaveLength(1)
  })
  it('with no such question open its words are its own', async () => {
    reply = 'Docs is on it.'
    expect(await say('Docs and the invitation, then?')).toBe('Docs is on it.')
  })
})
