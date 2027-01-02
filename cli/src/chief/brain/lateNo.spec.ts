/** A no that comes once Chief has said that the order went: the ten seconds are counted from there, as the sending and the sentence had used them up (2027-01-02). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys } from './testing/fakes.js'
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, kite: ChiefAgent, delivery: Delivery, voices = 0, odds = 4, lasts: boolean | undefined = false, gives: { agents: string[]; message: string } | undefined, fits: () => Promise<string> = async () => 'so', settles: () => Promise<string> = async () => 'send', model: string | undefined
let through: number | undefined, lastsIf: ((of: string) => boolean) | undefined, steps = 0, asked: string[][] = [], /** What the small question says: the first part where nothing is set, null for none, and "" where nobody could say. */ part: string | null | undefined
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let closed = 0
const RUN = ['Blue ledger', 'Veranda', 'Cargo', 'Yard sale list for spring', 'Harbor log', 'Big red barn']
beforeEach(async () => {
  lasts = false; odds = 4; gives = undefined; fits = async () => 'so'; settles = async () => 'send'; model = undefined; part = undefined; asked = []; lastsIf = undefined; through = undefined
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 12, 0) })
  const dir = folder(); reader = new FakeReader(); devices = new FakeDevices()
  kite = reader.add('Kite'); reader.add('Site')
  // As on a computer in use, 156 names: those of 36 more that run, and a few names that had some thirty agents before, "the third old Kite", "number 30 of old Kite".
  if ('hasClosed' in globalThis) {
    for (const name of [...RUN, ...Array.from({ length: 36 - RUN.length }, (_, i) => `Lantern ${i + 1}`)]) reader.add(name)
    for (const name of [...Array.from({ length: 114 }, (_, i) => ['Kite', 'Site', 'Veranda', 'Cargo'][i % 4]!), 'Salt and Pepper', 'Work on the Harbor', 'The old mill', 'Green door']) reader.add(name, { id: `closed-${closed++}-4000`, state: 'stopped' })
  }
  const book = new Book(dir), notes = await openNotes({ book, log: () => {} })
  decisions = await openDecisions({ book: new Book(dir), reader, model: 'm', log: () => {} })
  talk = openTalk({ book, reader, decisions, notes, devices, log: () => {}, trace: (() => `s${++steps}`) as never, through: async () => (through === undefined ? undefined : { through, telling: 0.1 }), otherPart: async ({ parts, heard }) => { asked.push([...parts]); return part === '' ? undefined : part !== undefined ? part : /designer|editor|architect|mobile app|details|version|mistake|color|team|rang|opened|broke|minute|volume|news|weather|summary|message|rest|coffee|calendar|louder|quiet|perfect|work|done|bye|tomorrow|slower|once|question|agent|laptop|hello|Ben|hundred|đang|want/u.test(heard) ? null : parts[0] }, whom: async () => odds, delivery: (delivery = openDelivery({ reader, decisions, devices, fits: (async () => await fits()) as never, settles: (async () => await settles()) as never, lasts: async (one: unknown) => lastsIf ? lastsIf(JSON.stringify(one)) : lasts })),
    session: { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { const turn = talk.turn()!; if (gives) await delivery.tell(turn, { ...gives, words: turn.heard }); return { text: model ?? '<say>[calm] MODEL</say>', tokens: 1, run: { out: model ?? '', ms: 1 } } }), close: async () => {} } })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' }); await pass(50)
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const say = async (text: string, loud = -25): Promise<string> => {
  const n = devices.clips.length
  talk.line({ heard: { id: `v${++voices}`, text, loud } }); await pass(1_500)
  return devices.clips.slice(n).map((one) => one.text).join(' ')
}
const went = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
/** The order goes, Chief tells it in six seconds, and [gap] later the microphone has heard nothing yet. */
const order = async (words: string, { gap = 3_400, isDone = false, yes = false } = {}): Promise<void> => {
  await say(words)
  if (yes) { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(500); await say('Yes.') }
  reader.write(kite, 'person', went().at(-1)!, { state: 'working' })
  const { id } = devices.clips.at(-1)!
  talk.line({ speaks: { id, voice: 'v' } } as never); await pass(3_000)
  if (isDone) reader.write(kite, 'agent', 'It is there.', { state: 'idle' })
  await pass(3_000); talk.line({ said: { id, ok: true } }); await pass(gap)
}
const BASE = 'Tell Kite to put a green sticker on the base.', STOP = 'Please stop that: I changed my mind.', UNDO = 'Please undo that: "Put a green sticker on the base."'
const NOS = ["No, don't do that, thank you.", "Sorry, don't do that.", 'No, do not.', 'No. Do not.', 'No.', "Don't do that.", 'Stop.', 'No, stop.']

describe('3.4 s after Chief has told that it went', () => {
  it.each(NOS)('"%s" stops it at once, and that is said', async (no) => {
    await order(BASE)
    expect([await say(no), went().slice(1)]).toEqual(['It had reached Kite already. I told Kite to stop.', [STOP]])
  })
  it.each(NOS)('"%s", and it is through with it: nothing goes, and they are asked whether it is to be undone', async (no) => {
    await order(BASE, { isDone: true })
    expect([await say(no), went().slice(1)]).toEqual(['Kite has finished with that already. Should I ask it to undo it?', []])
    expect([await say('Yes.'), went().slice(1)]).toEqual([expect.stringContaining('Kite'), [UNDO]])
  })
  it('a no to that leaves it as it is', async () => {
    await order(BASE, { isDone: true }); await say('No, do not.'); await say('No.')
    expect(went()).toHaveLength(1)
  })
  it('of a delete no undo is promised', async () => {
    lasts = true
    await order('Tell Kite to delete the old photos.', { isDone: true, yes: true })
    expect(went()).toEqual(['Delete the old photos.'])
    expect([await say('No, do not.'), went().slice(1)]).toEqual(['Kite has finished with that already.', []])
  })
  it('what was only asked has nothing to undo', async () => {
    await order('Ask Kite how many stickers are left.', { isDone: true })
    expect([await say('Cancel that.'), went().slice(1)]).toEqual(['Kite has finished with that already.', []])
  })
  it.each([
    'No, on the vase.', 'No, a red one.',
    'No, thank you.', 'No, thanks.', 'No thanks.', 'No, sorry.', 'Không, cảm ơn.', 'No, that is fine.', 'No, later.', 'No, we are late.', 'No, the base.', 'No problem.', 'No, hang on.', 'No, is it the vase?',
    'No, louder.', 'No, slower please.', 'No, quiet.', 'No, repeat that.', 'No, once more.', 'No, in English.', 'No, the other question.', 'No, the other agent.', 'No, the other one.', 'No, the one on the laptop.', 'No, the same question again.',
    'No, perfect.', 'No, nice work.', 'No, well done.', 'No, bye.', 'No, coffee.', 'No, tomorrow.', 'No, in the kitchen.', 'No, two minutes.', 'No, the last thing you said.', 'No, the news.',
    'No, the weather.', 'No, the summary.', 'No, the details.', 'No, the whole message.', 'No, the short version.', 'No, the volume.', 'No, the rest.', 'No, a mistake.', 'No, on the contrary.', 'No, on the phone.', 'No, on hold.',
    'No, I meant yes.', 'No, I said hello.', 'No, I meant Ben.', 'No, the wrong color.',
  ])('"%s" is no change of it: code sends nothing', async (no) => {
    await order(BASE); await say(no)
    expect(went().slice(1)).toEqual([])
  })
  it.each([['Tell Kite to print twelve menus.', 'No, twenty.'], ['Tell Kite to open the gate on Monday.', 'No, on Friday.'], ['Tell Kite to open the gate at noon.', 'No, at two.'], ['Tell Kite to open the gate at noon.', 'No, I said at two.']])('"%s" "%s": another time or number goes at once, with what it puts right', async (words, no) => {
    await order(words); const was = went()[0]!
    expect([await say(no), devices.sends.slice(1).map(({ text }) => text)]).toEqual([`Told Kite: ${no.charAt(0).toLowerCase()}${no.slice(1)}`, [`${no}\n\nThis puts right what I said just before: "${was}"`]])
  })
  it.each([['Tell Kite to print twelve menus.', 'No, two minutes.'], ['Tell Kite to print twelve menus.', 'No, twelve.'], ['Tell Kite to open the gate at noon.', 'No, at noon.']])('"%s" "%s": nothing else is wanted of it, and code sends nothing', async (words, no) => {
    await order(words); await say(no)
    expect(went().slice(1)).toEqual([])
  })
  it('behind such a change the next says nothing of what it puts right', async () => {
    await order('Tell Kite to open the gate at noon on Friday.'); await say('No, at two.')
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(2_000); await say('No, on Monday.')
    expect(devices.sends.slice(2).map(({ text }) => text)).toEqual(['No, on Monday.'])
  })
  describe('whether it has finished with that', () => {
    const since = async (happens: () => void): Promise<string[]> => {
      await say(BASE); const { id } = devices.clips.at(-1)!
      talk.line({ speaks: { id, voice: 'v' } } as never); await pass(3_000)
      happens(); await pass(3_000); talk.line({ said: { id, ok: true } }); await pass(3_400)
      await say('No, do not.')
      return went().slice(1)
    }
    const has = (): void => { reader.write(kite, 'person', went()[0]!, { state: 'working' }) }
    it('the end of what it was at before is not the end of that', async () => {
      reader.write(kite, 'person', 'Sweep the yard.', { state: 'working' })
      expect(await since(() => reader.write(kite, 'agent', 'It is clean.', { state: 'idle' }))).toEqual([STOP])
    })
    it('the same order of another day is not that one', async () => {
      reader.write(kite, 'person', 'Put a green sticker on the base.'); reader.write(kite, 'agent', 'It is there.'); await pass(24 * 3_600_000)
      talk.line({ touch: 'talk' }); await pass(50)
      expect(await since(() => reader.change(kite, { at: new Date().toISOString() }))).toEqual([STOP])
    })
    it('something of it runs on', async () => { reader.still.set(kite.id, 1); expect(await since(() => { has(); reader.write(kite, 'agent', 'It runs in the background.', { state: 'idle' }) })).toEqual([STOP]) })
    it('it only asks back', async () => expect(await since(() => { has(); reader.write(kite, 'agent', 'Which base do you mean, the round one or the square one?', { state: 'idle' }) })).toEqual([STOP]))
    it('it failed', async () => expect(await since(() => { has(); reader.write(kite, 'agent', 'It broke.', { state: 'failed' }) })).toEqual([STOP]))
  })
  it.each([[true], [undefined]])('what the reader says cannot be undone, or cannot tell (%s): no undo is promised', async (is) => {
    await order('Tell Kite to merge the two lists.', { isDone: true }); lasts = is
    expect([await say('No, do not.'), went().slice(1)]).toEqual(['Kite has finished with that already.', []])
  })
})
it.each(['No, do not.', 'Stop.'])('"%s", 11 s after it: nothing goes by code', async (no) => {
  await order(BASE, { gap: 11_000 }); await say(no)
  expect(went().slice(1)).toEqual([])
})
it('"Stop." as Chief has just told it may be for Chief: they are asked', async () => {
  await order(BASE, { gap: 200 })
  expect([await say('Stop.'), went().slice(1)]).toEqual(['Stop Kite?', []])
})

describe('where others may have said it, they are asked first', () => {
  const heard = async (): Promise<void> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(500) }
  const yes = async (): Promise<string> => { await heard(); return await say('Yes.') }
  beforeEach(async () => { await say('Chief, hello.'); odds = -5; for (const words of ['What time is the meeting this afternoon?', 'Three, in the small room.', 'I will bring the cake.']) await say(words, -31); odds = 4 })
  it.each(['No, do not.', "Don't do that.", 'Stop.'])('"%s", and it is through with it: whether that is to be undone, and not whether it stops', async (no) => {
    await order(BASE, { isDone: true })
    expect([await say(no), went().slice(1)]).toEqual(['Kite has finished with that already. Should I ask it to undo it?', []])
    await yes()
    expect(went().slice(1)).toEqual([UNDO])
  })
  it('it is at work still: "Stop Kite?", and the yes stops it', async () => {
    await order(BASE)
    expect([await say('No, do not.'), went().slice(1)]).toEqual(['Stop Kite?', []])
    await yes()
    expect(went().slice(1)).toEqual([STOP])
  })
  it('it gets through with it before the yes: nothing is stopped, and that is said', async () => {
    await order(BASE); await say('No, do not.')
    reader.write(kite, 'agent', 'It is there.', { state: 'idle' })
    expect([await yes(), went().slice(1)]).toEqual(['Kite has finished with that already. Should I ask it to undo it?', []])
    await yes()
    expect(went().slice(1)).toEqual([UNDO])
  })
  it('of two, one got through: who is at it still is asked about, and the yes tells each apart', async () => {
    const site = reader.agents().find(({ name }) => name === 'Site')!, both = 'Put a green sticker on the base.'
    await order('Tell Kite and Site to put a green sticker on the base.')
    reader.write(site, 'person', both, { state: 'working' }); reader.write(kite, 'agent', 'It is there.', { state: 'idle' })
    expect(await say('No, do not.')).toBe('Kite has finished with that already. Stop Site?')
    reader.write(kite, 'person', both, { state: 'working' }); reader.write(site, 'agent', 'It is there.', { state: 'idle' })
    expect([await yes(), went().slice(2)]).toEqual(['Site has finished with that already. Should I ask it to undo it?', []])
  })
  it('of a delete that got through before the yes no undo is promised', async () => {
    await order('Tell Kite to delete the old photos.'); lasts = true
    await say('No, do not.'); reader.write(kite, 'agent', 'They are gone.', { state: 'idle' })
    expect([await yes(), went().slice(1)]).toEqual(['Kite has finished with that already.', []])
  })
})
describe('what puts an order right and names nobody is for the agent of that order, whoever else has such a thing', () => {
  const to = (): string[] => devices.sends.slice(1).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  it.each([
    ['Tell Kite to print the mat.', 'No, the map.', 'Print the map.'], ['Tell Kite to print the mat.', 'No, I said the map.', 'Print the map.'], ['Tell Kite to print the mat.', 'No, print the map.', 'Print the map.'],
    ['Bảo Kite in bản nhạc.', 'Không, bản đồ.', 'In bản đồ.'],
  ])('"%s" "%s"', async (words, no, message) => {
    await order(words); gives = { agents: ['Site'], message }; await say(no)
    expect(to()).toEqual([`Kite: ${message}`])
  })
  it.each([
    ['No, tell Site to print the map.', 'Print the map.'], ['No, the other one.', 'Print the mat.'], ['No, another agent.', 'Print the mat.'], ['No, wash the van.', 'Wash the van.'], ['No, the map is wrong.', 'The map is wrong.'], ['Không, bên kia.', 'In bản đồ.'],
    // Whom they mean, by what that one is, or by a name that was heard a little wrong.
    ['No, the designer.', 'Print the mat.'], ['No, I meant the designer.', 'Print the mat.'], ['No, on the laptop.', 'Print the mat.'], ['No, sight.', 'Print the mat.'], ['No, the website.', 'Print the mat.'], ['Không, cái máy tính.', 'In bản nhạc.'],
    ['No, the map designer.', 'Print the mat.'], ['No, the mat designer.', 'Print the mat.'], ['No, the printer guy.', 'Print the mat.'], ['No, the one with the mat.', 'Print the mat.'],
    ['No, leave it. Print the map.', 'Print the map.'], ['No, perfect. Print the map.', 'Print the map.'],
  ])('"%s" is not', async (no, message) => {
    await order('Tell Kite to print the mat.'); gives = { agents: ['Site'], message }; await say(no)
    expect(to().filter((one) => one === `Kite: ${message}`)).toEqual([])
  })
  it('"Tell Kite to print the mat. No, sight.", in one breath, is not for Kite by code', async () => {
    const words = 'Tell Kite to print the mat. No, sight.', turn = { heard: words, before: '', stands: {}, signal: new AbortController().signal, sent: [], done: new Map(), talk: [], code: [], step: '', since: Date.now() }
    await delivery.tell(turn as never, { agents: ['Site'], message: 'Print the mat.', words })
    expect(devices.sends).toEqual([])
  })
  it('with the question of another open it is not by code', async () => {
    await order('Tell Kite to print the mat.')
    const site = reader.agents().find(({ name }) => name === 'Site')!
    decisions.add({ kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'Should I put up the map?').n, question: 'Should I put up the map?', options: ['Put it up', 'Leave it'], facts: [], spoken: 'Should I put up the map?', pick: 0, why: '' })
    await pass(1_500); gives = { agents: ['Site'], message: 'Put up the map.' }; await say('No, the map.')
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
  it.each(['No, the map.', 'Not the mat, the map.', 'I meant the map.', 'No, blue.', 'Wait, no, the map.'])('behind two orders "%s" is for the one that the model picks of the two', async (no) => {
    await order('Tell Site to print the mat.', { gap: 300 }); await order('Tell Kite to close the door.', { gap: 1_000 })
    gives = { agents: ['Site'], message: no.includes('blue') ? 'Print the blue mat.' : 'Print the map.' }; await say(no)
    expect(devices.sends.slice(2).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)).toEqual([`Site: ${gives.message}`])
  })
  it.each(['Not the mat, the map.', 'No, not the mat, the map.'])('behind two orders "%s" is for the one that had the mat, whoever the model picks', async (no) => {
    await order('Tell Site to print the mat.', { gap: 300 }); await order('Tell Kite to close the door.', { gap: 1_000 })
    gives = { agents: ['Kite'], message: 'Print the map.' }; await say(no)
    expect(devices.sends.slice(2).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)).toEqual(['Site: Print the map.'])
  })
  it('later than those seconds it is not by code', async () => {
    await order('Tell Kite to print the mat.', { gap: 11_000 }); gives = { agents: ['Site'], message: 'Print the map.' }; await say('No, the map.')
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
  it.each([['Tell Kite to print the mat. No, the map.', 'Print the map.'], ['Bảo Kite in bản nhạc. Không, bản đồ.', 'In bản đồ.']])('"%s", in one breath', async (words, message) => {
    await say('Hello.'); const turn = Object.assign(Object.create(null), { heard: words, before: '', stands: {}, signal: new AbortController().signal, sent: [], done: new Map(), talk: [], code: [], step: '', since: Date.now() })
    await delivery.tell(turn as never, { agents: ['Site'], message, words })
    expect(devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)).toEqual([`Kite: ${message}`])
  })
})

describe('"No, Site." behind what went to Kite', () => {
  const MAT = 'Tell Kite to print the mat.', NOT = 'Please stop that: it was not meant for you.'
  const to = (from = 1): string[] => devices.sends.slice(from).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  const heard = async (): Promise<void> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(500) }
  const WAYS = ['No, Site.', 'No. Site.', 'No, I said Site.', 'No, I meant Site.', 'No, tell Site.', 'No, for Site.', 'No, not Kite, Site.', 'Not Kite, Site.', 'Site, not Kite.', 'Sorry, Site.', 'I said Site.', 'Oh, I meant Site.', 'Không, Site.', 'Không, Site cơ.', 'Không, bảo Site.', 'Nhầm, Site.', 'Không phải Kite, Site.']
  it.each(WAYS)('"%s": Kite, at it still, is told to stop, and Site has the order', async (no) => {
    await order(MAT); const said = await say(no)
    expect(to()).toEqual([expect.stringMatching(/^Kite: (?:Please stop that: it was not meant|Dừng việc vừa rồi)/u), 'Site: Print the mat.'])
    expect(said).toMatch(/^(?:I told Kite to stop\. Told Site: print the mat|Đã nhắn Kite dừng lại\. Gửi cho Site)/u)
  })
  const ROLES = ['No, the one who does the radio show.', 'No, the designer.', 'No, the one with the map.', 'No, the map designer.', 'No, not that one, the designer.', 'No, tell Site to print the mat.', 'Không, cái máy tính.', 'Không, bên làm chương trình.']
  it.each(ROLES)('"%s": the model makes out whom they mean, that one has it, and Kite is told to stop', async (no) => {
    await order(MAT); gives = { agents: ['Site'], message: 'Print the mat.' }; const said = await say(no)
    expect(to()).toEqual([expect.stringMatching(/^Kite: (?:Please stop that: it was not meant|Dừng việc vừa rồi)/u), 'Site: Print the mat.'])
    expect(said).toMatch(/Kite.*Site/iu)
  })
  it('the model makes out whom they mean, and Kite is through with it: that is said', async () => {
    await order(MAT, { isDone: true }); gives = { agents: ['Site'], message: 'Print the mat.' }
    expect([await say('No, the designer.'), to()]).toEqual(['Kite has finished with that already. Told Site: print the mat.', ['Site: Print the mat.']])
  })
  it('of a delete Kite is stopped, and it is read back for the one that the model makes out', async () => {
    await order('Tell Kite to delete the old photos.'); lasts = true; gives = { agents: ['Site'], message: 'Delete the old photos.' }
    expect(await say('No, the designer.')).toMatch(/Kite.*Site.*delete the old photos\?/iu)
    expect(to()).toEqual([`Kite: ${NOT}`])
  })
  it.each(['No, the designer too.', 'The designer.', 'No, the designer wants the blue one.'])('"%s": nobody is stopped by it', async (no) => {
    await order(MAT); gives = { agents: ['Site'], message: 'Print the blue one.' }; await say(no)
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
  it('Kite is through with it: Site has the order, and they are asked whether Kite is to undo it', async () => {
    await order(MAT, { isDone: true })
    expect([await say('No, Site.'), to()]).toEqual(['Told Site: print the mat. Kite has finished with that already. Should I ask it to undo it?', ['Site: Print the mat.']])
    await heard(); await say('Yes.')
    expect(to(2)).toEqual(['Kite: Please undo that: "Print the mat."'])
  })
  it.each([['Tell Kite to delete the old photos.', true], ['Tell Kite to pay the printer.', true], ['Tell Kite to publish the menu.', true], ['Tell Kite to merge the two lists.', undefined]] as const)('"%s": Kite is stopped at once, and it is read back for Site before it goes', async (words, is) => {
    await order(words); lasts = is; const was = went()[0]!
    expect(await say('No, Site.')).toMatch(new RegExp(`Kite.*Shall I tell Site: ${was.slice(0, -1)}\\?`, 'iu'))
    expect(to()).toEqual([`Kite: ${NOT}`])
    await heard(); await say('Yes.')
    expect(to(2)).toEqual([`Site: ${was}`])
  })
  it('what cannot be undone is done already: that is said, and it is read back for Site', async () => {
    await order('Tell Kite to delete the old photos.', { isDone: true }); lasts = true
    expect([await say('No, Site.'), to()]).toEqual(['Kite has finished with that already. Shall I tell Site: delete the old photos?', []])
  })
  it('nobody can tell whether it is said to Chief: they are asked, and their yes does both', async () => {
    await order(MAT); odds = 1
    expect([await say('No, Site.'), to()]).toEqual(['Shall I tell Site: print the mat?', []])
    odds = 4; await heard(); await say('Yes.')
    expect(to()).toEqual([`Kite: ${NOT}`, 'Site: Print the mat.'])
  })
  it('a no to that does nothing', async () => {
    await order(MAT); odds = 1; await say('No, Site.'); odds = 4; await heard(); await say('No.')
    expect(to()).toEqual([])
  })
  it('of a long order, of which only the beginning is kept, nothing goes by code', async () => {
    const long = `Print the mat ${'with a thin blue line and a thick red line '.repeat(8)}on it.`
    await order(`Tell Kite to ${long.charAt(0).toLowerCase()}${long.slice(1)}`); await say('No, Site.')
    expect(to()).toEqual([])
  })
  it.each([['No, Kite.', 'Kite has it.'], ['Không, Kite.', 'Kite nhận được rồi.'], ['No, I said Kite.', 'Kite has it.']])('"%s": Kite has it, and nothing new goes', async (no, said) => {
    await order(MAT)
    expect([await say(no), to()]).toEqual([said, []])
  })
  it.each(['No, Site has the map.', 'No, Site too.', 'No, Site and Kite.', 'No, is it Site?', 'No, ask Site how it goes.', 'Site.', 'No, not Site.', 'No, tell Site to print the map.'])('"%s" says more, or less: code moves nothing', async (no) => {
    await order(MAT); await say(no)
    expect(to().filter((one) => one.startsWith('Kite') || one === 'Site: Print the mat.')).toEqual([])
  })
  it.each(['No, Site.', 'No, the designer.'])('"%s": what Kite was at by itself before is not cut off, as nothing of the order is grave', async (no) => {
    await order(MAT); gives = no.includes('designer') ? { agents: ['Site'], message: 'Print the mat.' } : undefined; await say(no)
    expect([devices.stopping, to()]).toEqual([[], [`Kite: ${NOT}`, 'Site: Print the mat.']])
  })
  it('with a newer order on its way the older one is not moved', async () => {
    await order(MAT); devices.taking = () => new Promise(() => {}) as never
    await say('Tell Site to close the door.'); await say('No, Site.')
    expect(to().filter((one) => one.startsWith('Kite') || one.includes('mat'))).toEqual([])
  })
  it('a delete is cut off', async () => {
    await order('Tell Kite to delete the old photos.'); lasts = true; await say('No, Site.')
    expect(devices.stopping).toEqual([kite.id])
  })
  it.each(['No, both.', 'No, both of them.', 'No, everybody.', 'No, not only Kite.', 'No, not just Kite, Site.', 'Không, cả hai.', 'Không, cả Site.'])('"%s": Kite keeps it, and is told nothing', async (no) => {
    await order(MAT); gives = { agents: ['Site'], message: 'Print the mat.' }; await say(no)
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
  it.each(['No, him.', 'No, that one.', 'No, the first one.'])('"%s" says not whom: nobody has it, and Kite is not stopped', async (no) => {
    await order(MAT); gives = { agents: ['Site'], message: 'Print the mat.' }; await say(no)
    expect(to()).toEqual([])
  })
  it.each(['Oh, Site.', 'Oh, tell Site.'])('"%s" is no no: nobody is stopped by it', async (no) => {
    await order(MAT); await say(no)
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
  it.each(['No, the map instead.', 'No, the map, quickly.', 'No, the map please.'])('"%s" is for Kite, whoever the model picks', async (no) => {
    await order(MAT); gives = { agents: ['Site'], message: 'Print the map.' }; await say(no)
    expect(to()).toEqual(['Kite: Print the map.'])
  })
  it('they say one word more while it is judged whether that can be undone: Kite is not stopped with nobody at it', async () => {
    await order(MAT); let judged = (_: boolean): void => {}; lasts = new Promise<boolean>((done) => { judged = done }) as never
    await say('No, Site.'); expect(to()).toEqual([]); await say('Thanks.'); judged(false); await pass(2_000)
    expect(to()).toEqual([])
  })
  describe('they say one word more while the word to stop is on its way, which an agent takes in 1 to 7 s', () => {
    const slow = (ms: number): void => { const taking = devices.taking; devices.taking = async (to) => { await new Promise((done) => setTimeout(done, ms)); return await taking.call(devices, to) } }
    it.each(['No, Site.', 'No, the designer.'].flatMap((no) => [1_000, 3_000, 7_000].flatMap((ms) => ['Thanks.', 'How is Kite?'].map((more) => [no, ms, more] as const))))('"%s", %d ms, "%s": Site has the order all the same', async (no, ms, more) => {
      await order(MAT); slow(ms); gives = no.includes('designer') ? { agents: ['Site'], message: 'Print the mat.' } : undefined
      talk.line({ heard: { id: `v${++voices}`, text: no, loud: -25 } }); await pass(700); gives = undefined
      await say(more); await pass(ms + 8_000)
      expect(to()).toEqual([`Kite: ${NOT}`, 'Site: Print the mat.'])
    })
    it('and they can ask whether it got there', async () => {
      await order(MAT); slow(1_000); talk.line({ heard: { id: `v${++voices}`, text: 'No, Site.', loud: -25 } }); await pass(700)
      await say('Thanks.'); await pass(3_000); await say('Did Site get it?')
      expect(devices.clips.at(-1)!.text).toMatch(/Site/)
    })
    it.each(['No, Site.', 'No, the designer.'].flatMap((no) => ['No, leave it.', 'Stop.', 'Never mind.', 'No, do not.', 'Cancel that.'].map((more) => [no, more] as const)))('"%s", then "%s": a no never leaves Site at it', async (no, more) => {
      await order(MAT); slow(2_000); gives = no.includes('designer') ? { agents: ['Site'], message: 'Print the mat.' } : undefined
      talk.line({ heard: { id: `v${++voices}`, text: no, loud: -25 } }); await pass(700); gives = undefined
      const from = devices.clips.length
      await say(more); await pass(15_000)
      const site = to().filter((one) => one.startsWith('Site: '))
      expect([site.length === 0 || /stop/i.test(site.at(-1)!), site, devices.clips.slice(from).map(({ text }) => text)]).toEqual([true, expect.anything(), expect.anything()])
    })
    /** [no], and 700 ms later [more], while Kite takes 2 s to take the stop. */
    const both = async (no: string, more: string, again?: string): Promise<string[]> => {
      await order(MAT); slow(2_000); gives = no.includes('designer') ? { agents: ['Site'], message: 'Print the mat.' } : undefined
      talk.line({ heard: { id: `v${++voices}`, text: no, loud: -25 } }); await pass(700); gives = again ? { agents: [again], message: 'Print the mat.' } : undefined
      const from = devices.clips.length
      await say(more); await pass(20_000)
      return devices.clips.slice(from).map(({ text }) => text)
    }
    it.each(['No, Site.', 'No, the designer.'].flatMap((no) => ['Not Site.', 'No, not Site.', 'Not Site, Shop.', 'No, Shop.', 'No, I mean Shop.', 'No, Kite.', 'Stop Site.'].map((more) => [no, more] as const)))('"%s", then "%s": Site does not get it', async (no, more) => {
      reader.add('Shop'); await both(no, more)
      expect(to().filter((one) => one === 'Site: Print the mat.')).toEqual([])
    })
    it.each(['No, Site.', 'No, the designer.'])('"%s", then "No, Shop.": they are asked about Shop', async (no) => {
      reader.add('Shop'); expect((await both(no, 'No, Shop.')).join(' ')).toMatch(/Shop/)
    })
    it.each([['No, the designer.', 'No, the designer.', 'Site'], ['No, the designer.', 'The designer, please.', 'Site'], ['No, Site.', 'No, Site!'], ['No, Site.', 'No, I said Site.'], ['No, Site.', 'No, tell Site to print the mat.', 'Site']] as Array<[string, string, string?]>)('"%s", then "%s": it goes once', async (no, more, again) => {
      await both(no, more, again)
      expect(to().filter((one) => one.startsWith('Site: '))).toEqual(['Site: Print the mat.'])
    })
    it.each(['No, Site.', 'No, the designer.'].flatMap((no) => ['Sorry.', 'Oh, sorry.', 'Not Kite.', 'I said not Kite.', 'I said that.', 'No, that one.', 'Thanks, Site.', 'Tell Shop to close the door.', 'Tell Site to close the door.', 'And Site, sweep the yard.'].map((more) => [no, more] as const)))('"%s", then "%s": that takes nothing back, and Site has the mat', async (no, more) => {
      reader.add('Shop'); await both(no, more)
      expect(to().filter((one) => one === 'Site: Print the mat.')).toHaveLength(1)
    })
    it('two by what they do: both have it', async () => {
      reader.add('Shop'); await order(MAT); slow(1_000)
      gives = { agents: ['Site'], message: 'Print the mat.' }; talk.line({ heard: { id: `v${++voices}`, text: 'No, the designers.', loud: -25 } }); await pass(10)
      const turn = talk.turn()!; void delivery.tell(turn, { agents: ['Shop'], message: 'Print the mat.', words: turn.heard }); await pass(9_000)
      expect(to().filter((one) => one.endsWith('Print the mat.')).sort()).toEqual(['Shop: Print the mat.', 'Site: Print the mat.'])
    })
    it('of a delete nothing goes to Site, and it is asked about still', async () => {
      await order('Tell Kite to delete the old photos.'); lasts = true; slow(1_000)
      talk.line({ heard: { id: `v${++voices}`, text: 'No, Site.', loud: -25 } }); await pass(700); const from = devices.clips.length
      await say('Thanks.'); await pass(20_000)
      expect([to(), devices.clips.slice(from).map(({ text }) => text).join(' ')]).toEqual([[`Kite: ${NOT}`], expect.stringMatching(/Site/)])
    })
  })
  it('a delete is stopped at once, whatever the judge takes', async () => {
    await order('Tell Kite to delete the old photos.'); lasts = new Promise<boolean>(() => {}) as never
    await say('No, Site.'); expect(to()).toEqual([`Kite: ${NOT}`])
  })
  it.each(['No, just Site.', 'No, only Site.', 'Không, chỉ Site.'])('"%s" is for Site alone', async (no) => {
    await order(MAT); await say(no)
    expect(to()).toEqual([expect.stringContaining('Kite: '), 'Site: Print the mat.'])
  })
  it('11 s after it code moves nothing', async () => { await order(MAT, { gap: 11_000 }); await say('No, Site.'); expect(to()).toEqual([]) })
})

describe('the judges of an order took a move for no order, as with the real ones', () => {
  const MAT = 'Tell Kite to print the mat.', NOT = 'Please stop that: it was not meant for you.'
  const to = (): string[] => devices.sends.slice(1).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  const heard = async (): Promise<void> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(500) }
  const refuses = (how: string): void => { if (how === 'open' || how === 'unsure') settles = async () => how; else fits = async () => how }
  const HOWS = ['open', 'unsure', 'against', 'before']
  it.each(HOWS.flatMap((how) => ['No, Site.', 'No, the designer.', 'No, the one who does the radio show.'].map((no) => [no, how] as const)))('"%s", judged "%s": Site has it and Kite is stopped, and they are asked nothing', async (no, how) => {
    await order(MAT); refuses(how); gives = no.includes('Site') ? undefined : { agents: ['Site'], message: 'Print the mat.' }; model = '<say>[curious] So it goes to Site - shall I tell Site to print it?</say>'
    expect([await say(no), to()]).toEqual(['I told Kite to stop. Told Site: print the mat.', [`Kite: ${NOT}`, 'Site: Print the mat.']])
  })
  it.each(HOWS.flatMap((how) => ['No, the designer.', 'No, the one who does the radio show.'].map((no) => [no, how] as const)))('"%s", judged "%s", and it is less sure that it is to Chief: code asks for whom and what, and one yes stops Kite and sends it', async (no, how) => {
    await order(MAT); refuses(how); odds = 1.7; gives = { agents: ['Site'], message: 'Print the mat.' }; model = '<say>[sorry] Site has it now.</say>'
    expect([await say(no), to()]).toEqual(['Shall I tell Site: print the mat?', []])
    gives = undefined; odds = 7; await heard(); await say('Yes.')
    expect(to()).toEqual([`Kite: ${NOT}`, 'Site: Print the mat.'])
  })
  it.each(['No.', 'No, leave it.'])('"%s" to that: nothing goes', async (no) => {
    await order(MAT); odds = 1.7; gives = { agents: ['Site'], message: 'Print the mat.' }; await say('No, the one who does the radio show.'); gives = undefined; odds = 7; await heard(); await say(no)
    expect(to()).toEqual([])
  })
  it('of a delete one yes sends it, and Kite is stopped before', async () => {
    await order('Tell Kite to delete the old photos.'); refuses('open'); lasts = true; gives = { agents: ['Site'], message: 'Delete the old photos.' }
    expect([await say('No, the designer.'), to()]).toEqual(['I told Kite to stop. Should I ask Site to delete the old photos?', [`Kite: ${NOT}`]])
    gives = undefined; await heard(); await say('Yes.')
    expect(to().slice(1)).toEqual(['Site: Delete the old photos.'])
  })
  it.each(['Should Site print the mat?', 'Kite got it by mistake. Shall I send the mat to Site instead?'])('"%s", asked by the model in words alone: one yes sends the order that lies open', async (asks) => {
    await order(MAT); model = `<say>[curious] ${asks}</say>`; await say('No, the designer.')
    gives = { agents: ['Site'], message: 'Print the mat.' }; model = '<say>[calm] It is Site.</say>'; await heard(); await say('Yes.')
    expect(to()).toEqual([`Kite: ${NOT}`, 'Site: Print the mat.'])
  })
  it.each([['No, we ran out of paper.', 'Should Site order paper?'], ['No, Site should close the door.', 'Should Site close the door?'], ["No, I don't like the colors.", 'Should Site pick new ones?']])('"%s" "%s" is no question about that order: a yes to it moves nothing', async (no, asks) => {
    await order(MAT); model = `<say>[curious] ${asks}</say>`; await say(no); model = undefined; await heard(); await say('Yes.')
    expect(to()).toEqual([])
  })
  it.each([['No, the designer can do it tomorrow.', 'later'], ['No, the designer should look at that.', 'hold'], ['No, the designer should wait with that.', 'send'], ['No, maybe the designer.', 'send'], ["No, don't give it to the designer.", 'send'], ['No, I think the designer.', 'send']])('"%s", judged "%s": nobody is stopped and nothing goes before they were asked', async (no, how) => {
    await order(MAT); settles = async () => how; gives = { agents: ['Site'], message: 'Print the mat.' }
    expect([await say(no), to()]).toEqual(['Shall I tell Site: print the mat?', []])
  })
  it.each(['No, Shop.', 'Yes, Shop.'])('"%s" to whether Site gets it: Shop has it at their yes, and Kite is stopped', async (no) => {
    reader.add('Shop'); await order(MAT); odds = 1.7; gives = { agents: ['Site'], message: 'Print the mat.' }; await say('No, the designer.'); gives = undefined; odds = 7; await heard(); await say(no)
    if (to().length === 0) { await heard(); await say('Yes.') }
    expect(to()).toEqual([`Kite: ${NOT}`, 'Shop: Print the mat.'])
  })
  it('"No, Kite." to that: it has it, and nothing goes twice', async () => {
    await order(MAT); odds = 1.7; gives = { agents: ['Site'], message: 'Print the mat.' }; await say('No, the designer.'); gives = undefined; odds = 7; await heard()
    expect([await say('No, Kite.'), to()]).toEqual(['Kite has it.', []])
  })
  const slowly = (ms: number): void => { const taking = devices.taking; devices.taking = async (to) => { await new Promise((done) => setTimeout(done, ms)); return await taking.call(devices, to) } }
  /** Asked about Site, [yes], and 700 ms later [more], while Kite takes 2 s to take the stop. */
  const over = async (yes: string, more: string, first = MAT): Promise<string> => {
    reader.add('Shop'); await order(first); lasts = first !== MAT; odds = 1.7; gives = { agents: ['Site'], message: first.replace('Tell Kite to p', 'P').replace('Tell Kite to d', 'D') }; await say('No, the designer.'); gives = undefined; odds = 7; await heard()
    slowly(2_000); talk.line({ heard: { id: `v${++voices}`, text: yes, loud: -25 } }); await pass(700); const from = devices.clips.length
    await say(more); await pass(20_000)
    return devices.clips.slice(from).map(({ text }) => text).join(' ')
  }
  it.each(['Yes.', 'Yes, Shop.'].flatMap((yes) => ['Thanks.', 'How is Kite?'].map((more) => [yes, more] as const)))('"%s", and "%s" while Kite is being stopped: that one has the order all the same, once', async (yes, more) => {
    await over(yes, more)
    expect(to().filter((one) => !one.startsWith('Kite'))).toEqual([`${yes === 'Yes.' ? 'Site' : 'Shop'}: Print the mat.`])
  })
  it.each(['Yes.', 'Yes, Shop.', 'No, Shop.'])('"%s", and "Stop." while Kite is being stopped: nobody gets the order', async (yes) => {
    await over(yes, 'Stop.')
    expect(to().filter((one) => one.endsWith('Print the mat.'))).toEqual([])
  })
  it('of a delete "Yes, Shop." is asked about for Shop, and one yes stops Kite and sends it', async () => {
    reader.add('Shop'); await order('Tell Kite to delete the old photos.'); lasts = true; odds = 1.7; gives = { agents: ['Site'], message: 'Delete the old photos.' }; await say('No, the designer.'); gives = undefined; odds = 7; await heard()
    expect([await say('Yes, Shop.'), to()]).toEqual(['Shall I tell Shop: delete the old photos?', []])
    await heard(); await say('Yes.')
    expect(to()).toEqual([`Kite: ${NOT}`, 'Shop: Delete the old photos.'])
  })
  it('"No, the chairs." said again is no yes to whether Site gets the mat', async () => {
    await order(MAT); part = null; gives = { agents: ['Site'], message: 'Print the mat.' }; await say('No, the chairs.'); gives = undefined; await heard(); await say('No, the chairs.')
    expect(to()).toEqual([])
  })
  it('"No, the designer." said again is one', async () => {
    await order(MAT); odds = 1.7; gives = { agents: ['Site'], message: 'Print the mat.' }; await say('No, the designer.'); gives = undefined; odds = 7; await heard(); await say('No, the designer.')
    expect(to()).toEqual([`Kite: ${NOT}`, 'Site: Print the mat.'])
  })
  it.each(['Yes, Site and Kite.', 'Yes, Kite and Site.'])('"%s": Kite keeps it, and Site has it too', async (yes) => {
    await order(MAT); odds = 1.7; gives = { agents: ['Site'], message: 'Print the mat.' }; await say('No, the designer.'); gives = undefined; odds = 7; await heard(); await say(yes)
    if (to().length === 0) { await heard(); await say('Yes.') }
    expect(to()).toEqual(['Site: Print the mat.'])
  })
  it.each(['Wait, no, the designer.', 'Hang on, no, the designer.', 'Hold on, no, the designer.', 'No, hold on, the designer.', "No, I don't mean Kite, I mean the designer.", 'No, the designer, thanks.', "No, the one who can't spell."])('"%s": that is clear, and goes', async (no) => {
    await order(MAT); gives = { agents: ['Site'], message: 'Print the mat.' }; await say(no)
    expect(to()).toEqual([`Kite: ${NOT}`, 'Site: Print the mat.'])
  })
  it.each(['No, wait for the designer.', 'No, wait with it, the designer is not here.', 'No, hold on to it, the designer is out.', "No, don't let the designer do it.", 'No, wait, let me think.', 'No, the designer might do it.', 'No, never the designer.', 'No, the designer already did it.'])('"%s": they are asked first', async (no) => {
    await order(MAT); settles = async () => 'open'; gives = { agents: ['Site'], message: 'Print the mat.' }; await say(no)
    expect(to()).toEqual([])
  })
  it('"Thanks." while it is judged whether that is now: Site has it all the same', async () => {
    await order(MAT); settles = async () => { await new Promise((done) => setTimeout(done, 1_200)); return 'send' }; gives = { agents: ['Site'], message: 'Print the mat.' }
    talk.line({ heard: { id: `v${++voices}`, text: 'No, the designer.', loud: -25 } }); await pass(700); gives = undefined; await say('Thanks.'); await pass(10_000)
    expect(to()).toEqual([`Kite: ${NOT}`, 'Site: Print the mat.'])
  })
  it.each(['No.', 'Wait.', 'Never mind.', 'Stop.'])('"%s" while that is judged: nobody is stopped for an order that goes nowhere', async (more) => {
    await order(MAT); settles = async () => { await new Promise((done) => setTimeout(done, 1_200)); return 'send' }; gives = { agents: ['Site'], message: 'Print the mat.' }
    talk.line({ heard: { id: `v${++voices}`, text: 'No, the designer.', loud: -25 } }); await pass(700); gives = undefined; await say(more); await pass(10_000)
    expect(to().filter((one) => one === `Kite: ${NOT}` || one.startsWith('Site: Print'))).toEqual([])
  })
  it.each(['Shall I send it to Site instead?', 'Should Site take it?', 'You mean Site?', 'Should Site do that instead?'])('"%s", asked by the model: code asks it whole, and one yes does it', async (asks) => {
    await order(MAT); model = `<say>[curious] ${asks}</say>`; const said = await say('No, the designer.'); model = undefined; await heard(); await say('Yes.')
    expect([said, to()]).toEqual(['Should I tell Site, ‘print the mat’?', [`Kite: ${NOT}`, 'Site: Print the mat.']])
  })
  it('a yes to what names nobody sends nothing by that', async () => {
    await order(MAT); model = '<say>[curious] Is the mat ready?</say>'; await say('No, the designer.')
    gives = { agents: ['Site'], message: 'Print the mat.' }; await heard(); await say('Yes.')
    expect(to()).toEqual([])
  })
})
describe('a thing that another agent has as well', () => {
  const to = (from = 1): string[] => devices.sends.slice(from).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  const has = (what: string, name = 'Site'): void => { const one = reader.agents().find((its) => its.name === name)!; reader.write(one, 'person', what); reader.write(one, 'agent', 'It is done.', { state: 'idle' }) }
  const PICKS = [['the same order', { agents: ['Site'], message: 'Print the mat.' }], ['the new one', { agents: ['Site'], message: 'Print the map.' }], ['nothing', undefined]] as const
  it.each(PICKS.flatMap(([what, pick]) => ['No, the map.', 'No, I said the map.', 'Not the mat, the map.', 'I meant the map.', 'No, the map, please.'].map((no) => [no, what, pick] as const)))('"%s", and the model writes %s for who has one: it stays with Kite', async (no, _, pick) => {
    has('Draw the trail map.'); await order('Tell Kite to print the mat.'); gives = pick && { agents: [...pick.agents], message: pick.message }; model = "<say>[calm] The map is Site's.</say>"
    expect([await say(no), to()]).toEqual(['Told Kite: print the map.', ['Kite: Print the map.']])
    expect(devices.sends.at(-1)!.text).toContain('This puts right what I said just before: "Print the mat."')
  })
  it.each(PICKS)('behind two orders, and the model writes %s: it is for the one with the word that it sounds like', async (_, pick) => {
    const shop = reader.add('Shop'); has('Draw the trail map.'); await order('Tell Kite to print the mat.', { gap: 300 }); await order('Tell Shop to count the lamps.', { gap: 1_000 })
    gives = pick && { agents: [...pick.agents], message: pick.message }; await say('No, the map.')
    expect([shop.name, to(2)]).toEqual(['Shop', ['Kite: Print the map.']])
  })
  it('and nobody is stopped by it, where code can not write the order anew either', async () => {
    has('Draw the trail map.'); await order('Tell Kite to look at the mat for the show in the hall.'); gives = { agents: ['Site'], message: 'Look at the mat for the show in the hall.' }
    await say('No, the map.')
    expect(to()).toEqual(['Kite: No, the map.'])
  })
  it.each([['Tell Kite to make the mat bigger.', 'No, the map.'], ['Tell Kite to print the mat tomorrow.', 'No, the map.'], ['Tell Kite to check whether the mat is dry.', 'No, the map.']])('"%s" "%s": nothing that stands behind the thing is dropped', async (words, no) => {
    has('Draw the trail map.'); await order(words); await say(no)
    expect(to()).toEqual(['Kite: No, the map.'])
  })
  it.each(['No, the editor.', 'No, the architect.', 'No, the mobile app.', 'No, the volume.', 'No, the news.', 'No, the time.', 'No, the last message.', 'No, the kids want pizza.', 'No, the map can wait.'])('"%s", and another has spoken of that: code sends nothing', async (no) => {
    has('Ask the editor and the architect about the mobile app, the volume, the news, the time, the last message, the kids, the pizza and the map.'); await order('Tell Kite to print the mat.'); await say(no)
    expect(to()).toEqual([])
  })
  it.each(['No, the chairs.', 'No, the mobile app.', 'No, the editor.'])('"%s", and the model gives who has such a thing the order as it was: a thing or whom they mean nobody can tell, and they are asked once', async (no) => {
    has('Count the chairs of the mobile app with the editor.'); await order('Tell Kite to print the mat.'); gives = { agents: ['Site'], message: 'Print the mat.' }
    if (no.includes('chairs')) { await say(no); return expect(to()).toEqual(['Kite: Print the chairs, not the mat.']) }
    expect([await say(no), to()]).toEqual([no.includes('editor') ? 'I told Kite to stop. Told Site: print the mat.' : 'Shall I tell Site: print the mat?', no.includes('editor') ? [expect.stringContaining('Kite: '), 'Site: Print the mat.'] : []])
  })
  it('what cannot be undone with that thing is no change by code', async () => {
    has('Draw the map.'); await order('Tell Kite to clear the mat.'); lasts = true; await say('No, the map.')
    expect(to()).toEqual([])
  })
  it.each(['No, the website.', 'No, the designer.', 'No, the one with the map.', 'No, the map designer.', 'No, the gardener.', 'No, the chef.'])('"%s" is no thing: that says whom they mean', async (no) => {
    has('Draw the trail map, call the chef and the gardener, and design the website.'); await order('Tell Kite to print the mat.'); gives = { agents: ['Site'], message: 'Print the mat.' }; await say(no)
    expect(to()).toEqual(['Kite: Please stop that: it was not meant for you.', 'Site: Print the mat.'])
  })
  it.each(['No, the mat.', 'No, the news.', 'No, the volume.', 'No, the last thing you said.'])('"%s": code sends nothing', async (no) => {
    has('Draw the trail map.'); await order('Tell Kite to print the mat.'); await say(no)
    expect(to()).toEqual([])
  })
  it('a delete is never written anew by code', async () => {
    has('Draw the trail map.'); lasts = true; await order('Tell Kite to delete the mat.', { yes: true }); await say('No, the map.')
    expect(to()).toEqual([])
  })
})

// Both on a real Pro: every letter made out, behind one order, and nothing went (2027-01-02).
describe('"No. The telescope.", right behind an order: that order goes again with it, whatever the model does', () => {
  const to = (): string[] => devices.sends.slice(1).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  const heard = async (): Promise<void> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(500) }
  const COMPASS = 'Tell Kite to put the compass in the drawer.', TELESCOPE = 'Kite: Put the telescope in the drawer, not the compass.'
  const SAYS = [undefined, '<say>[curious] The telescope — what about it?</say>', "<say>[curious] I'm not sure what the telescope refers to — which agent should I ask about it?</say>", '<say>[curious] Which agent do you mean by the telescope?</say>', '<say>[calm] Noted.</say>', '<say></say>', '<say>[curious] Should I ask Site about the telescope?</say>']
  it.each(SAYS.flatMap((says) => [false, true].map((isDone) => [says, isDone] as const)))('the model: %s; Kite is through: %s', async (says, isDone) => {
    await order(COMPASS, { isDone }); model = says
    expect([await say('No. The telescope.'), to()]).toEqual(['Told Kite: put the telescope in the drawer, not the compass.', [TELESCOPE]])
    expect(devices.sends.at(-1)!.text).toContain('This puts right what I said just before: "Put the compass in the drawer."')
  })
  it.each(['No, the telescope.', 'no the telescope', 'NO. THE TELESCOPE.', 'No! The telescope!', 'No, I said the telescope.', 'I meant the telescope.', 'Not the compass, the telescope.', 'No, no, the telescope.', 'Sorry, the telescope.', 'No, I mean the telescope.', 'Actually, the telescope.', 'Oh, the telescope.', 'Wait, the telescope.', 'The telescope, not the compass.', 'No, the telescope, please.', 'No, a telescope.'])('"%s"', async (no) => {
    await order(COMPASS); await say(no)
    expect(to().map((one) => one.toLowerCase())).toEqual([TELESCOPE.toLowerCase().replace('the telescope', no.includes(' a ') ? 'a telescope' : 'the telescope')])
  })
  it('of the second part, where that is what it takes the place of', async () => {
    await order(COMPASS); part = 'the drawer'; await say('No. The shelf.')
    expect([to(), asked]).toEqual([['Kite: Put the compass in the shelf, not the drawer.'], [['the compass', 'the drawer']]])
  })
  it('"No. The Waffles.", as the recognizer wrote it', async () => {
    await order('Tell Kite to put the pancakes on the tray.'); model = '<say>[curious] Which agent do you mean by the Waffles?</say>'; await say('No. The Waffles.')
    expect(to()).toEqual(['Kite: Put the Waffles on the tray, not the pancakes.'])
  })
  it.each([['Bảo Kite đặt cái la bàn vào ngăn kéo.', 'Không. Cái kính thiên văn.', 'Kite: Đặt cái kính thiên văn vào ngăn kéo, không phải cái la bàn.'], ['Bảo Kite in bản nhạc.', 'Không, bản đồ.', 'Kite: In bản đồ, không phải bản nhạc.'], ['Bảo Kite sơn cái ghế.', 'Ý mình là cái quạt.', 'Kite: Sơn cái quạt, không phải cái ghế.'], ['Bảo Kite sơn cái ghế.', 'Không, cái bàn to.', 'Kite: Sơn cái bàn to, không phải cái ghế.']])('"%s" "%s"', async (words, no, goes) => {
    await order(words); await say(no)
    expect(to()).toEqual([goes])
  })
  it.each(['No, the vase.', 'No, I said the vase.'])('"%s", where the model does nothing with it', async (no) => {
    await order('Tell Kite to put a green sticker on the base.'); part = 'the base'; await say(no)
    expect(to()).toEqual(['Kite: Put a green sticker on the vase, not the base.'])
  })
  it.each(['Oh wait, no, the telescope.', 'Wait, I meant the telescope.', 'Oh, not the compass, the telescope.', 'Oh, the telescope, not the compass.'])('"%s" says that it was not so, also where nobody can tell the part', async (no) => {
    await order(COMPASS); part = ''
    expect([await say(no), to()]).toEqual(['Shall I tell Kite: make that the telescope?', []])
  })
  it('"No, the minutes." are a thing', async () => {
    await order('Tell Kite to print the agenda.'); part = 'the agenda'; await say('No, the minutes.')
    expect(to()).toEqual(['Kite: Print the minutes, not the agenda.'])
  })
  it('where nobody can tell the part they are asked, and one yes sends it', async () => {
    await order(COMPASS); part = ''
    expect([await say('No. The telescope.'), to()]).toEqual(['Shall I tell Kite: make that the telescope?', []])
    await heard(); await say('Yes.'); expect(to()).toEqual(['Kite: Make that the telescope.'])
  })
  it('where it takes the place of none, and the model says nothing of use, they are asked for all of it', async () => {
    await order(COMPASS); part = null; model = '<say>[calm] Noted.</say>'
    expect([await say('No. The telescope.'), to()]).toEqual(['Shall I tell Kite: make that the telescope?', []])
  })
  it('and whom they mean by it is asked as the model asks it', async () => {
    await order(COMPASS); model = '<say>[curious] Which agent is the editor?</say>'
    expect([await say('No. The editor.'), to()]).toEqual(['Which agent is the editor?', []])
  })
  it('the model gives the old order to who has one: a thing stays with the order', async () => {
    await order(COMPASS); gives = { agents: ['Site'], message: 'Put the compass in the drawer.' }; await say('No. The telescope.')
    expect(to()).toEqual([TELESCOPE])
  })
  it('and who somebody is goes where the model picks', async () => {
    await order(COMPASS); gives = { agents: ['Site'], message: 'Put the compass in the drawer.' }; await say('No. The designer.')
    expect(to()).toEqual([expect.stringMatching(/^Kite: Please stop that/u), 'Site: Put the compass in the drawer.'])
  })
  it('what the model sends itself goes once', async () => {
    await order(COMPASS); gives = { agents: ['Kite'], message: 'Put the telescope in the drawer.' }; await say('No. The telescope.')
    expect(to()).toEqual(['Kite: Put the telescope in the drawer.'])
  })
  const others = async (): Promise<void> => { await say('Chief, hello.'); odds = -5; for (const words of ['What time is the meeting this afternoon?', 'Three, in the small room.', 'I will bring the cake.']) await say(words, -33); odds = 7 }
  it.each([-1.6, 1])('with others heard, where it may be said to one of them (%d), they are asked for all of it, and one yes sends it', async (is) => {
    await others(); await order(COMPASS); const n = went().length; odds = is
    expect([await say('No. The telescope.'), went().slice(n)]).toEqual(['Shall I tell Kite: put the telescope in the drawer, not the compass?', []])
    odds = 7; await heard(); await say('Yes.'); expect(went().slice(n)).toEqual(['Put the telescope in the drawer, not the compass.'])
  })
  it('a no to that sends nothing', async () => {
    await order(COMPASS); part = null; await say('No. The telescope.'); await heard(); await say('No.')
    expect(to()).toEqual([])
  })
  it('what cannot be undone is read back first', async () => {
    await order('Tell Kite to delete the old photos.'); lasts = true
    expect([await say('No. The telescope.'), to()]).toEqual(['Shall I tell Kite: make that the telescope?', []])
    await heard(); await say('Yes.'); expect(to()).toEqual(['Kite: Make that the telescope.'])
  })
  // Read back as sense, or not at all: what stands before the thing is who gets it, and what stands behind it may be a part of it.
  it.each([
    ['Tell Kite to send Bob the report.', 'No. The invoice.', 'Kite: Send Bob the invoice, not the report.'], ['Tell Kite to paint the fence green.', 'No. The gate.', 'Kite: Make that the gate.'],
    ['Tell Kite to water the roses every morning.', 'No. The tulips.', 'Kite: Water the tulips every morning, not the roses.'], ['Tell Kite to make the logo bigger.', 'No. The title.', 'Kite: Make that the title.'],
    ['Bảo Kite gửi Lan cái bản đồ.', 'Không, cái la bàn.', 'Kite: Gửi Lan cái la bàn, không phải cái bản đồ.'],
  ])('"%s" "%s"', async (words, no, goes) => { await order(words); await say(no); expect(to()).toEqual([goes]) })
  it.each(['No, my phone rang.', 'No, the door opened.', 'No, the telescope broke.', 'No, my mistake.', 'No, a minute.', 'Không, con đang ăn.'].flatMap((no) => [[no, undefined], [no, '']] as const))('"%s" is nothing for that agent, also where nobody could say (%j)', async (no, is) => {
    await order(COMPASS); part = is; model = '<say>[calm] Noted.</say>'
    expect([await say(no), to()]).toEqual([no.startsWith('Không') ? 'Ghi nhận rồi.' : 'Noted.', []])
  })
  it.each(['No. Telescope.', 'No, the screen.'])('"%s" may be that, and is asked whole', async (no) => {
    await order(COMPASS); model = '<say>[calm] Noted.</say>'; const thing = no.replace(/^No[.,] |\.$/gu, '').toLowerCase().replace(/^(?!the )/u, 'the ')
    expect([await say(no), to()]).toEqual([`Shall I tell Kite: put ${thing} in the drawer, not the compass?`, []])
  })
  it.each(['Okay, the telescope it is.', 'I changed it to the telescope.'])('"%s" from the model, and nothing went: it goes, or is asked', async (says) => {
    await order(COMPASS); model = `<say>[calm] ${says}</say>`; await say('No. The telescope.'); expect(to()).toEqual([TELESCOPE])
    await pass(60_000); await order('Tell Kite to put the lamp in the box.'); part = ''; model = `<say>[calm] ${says.replace('telescope', 'fan')}</say>`; await say('No. The fan.')
    expect(devices.clips.at(-1)!.text).toContain('tell Kite: make that the fan?')
  })
  it('"No. The designer." with no word of use from the model asks who that is', async () => {
    await order(COMPASS); model = '<say>[calm] Noted.</say>'
    expect([await say('No. The designer.'), to()]).toEqual(['Which agent is the designer?', []])
  })
  it.each([['No, the calendar.', 'You meet Anna at nine.'], ['No, the volume.', 'The volume is at forty.'], ['No, the red boat telescope.', 'I know no agent with that.']].flatMap((one) => [[...one, null], [...one, '']] as Array<[string, string, string | null]>))('"%s": what Chief itself can say to it is heard, "%s" (%j)', async (no, says, is) => {
    await order(COMPASS); part = is; model = `<say>[calm] ${says}</say>`
    expect([await say(no), to()]).toEqual([says, []])
  })
  it.each(['Oh, the phone.', 'Wait, the door.', 'Hold on a moment.', 'Ơ, con mèo.'])('"%s" may be for the room: with no part of the order told nothing goes, and nobody is asked', async (words) => {
    await order(COMPASS); part = ''; model = '<say></say>'
    expect([await say(words), to()]).toEqual([expect.not.stringContaining('Kite'), []])
  })
  it('the old order with the new thing is what may not be undone', async () => {
    await order('Tell Kite to clear the table.'); part = ''; lastsIf = (one) => one.includes('database')
    expect([await say('No. The database.'), to()]).toEqual(['Shall I tell Kite: clear the database, not the table?', []])
  })
  it('a thing that may be somebody is asked about', async () => {
    await order(COMPASS); const said = await say('No. The hammer.')
    expect([said, to()]).toEqual(['Shall I tell Kite: put the hammer in the drawer, not the compass?', []])
  })
  it.each(['No, the volume.', 'No, the news.', 'No, the compass.', 'No, the website.', 'No. The telescope is broken.', 'No. Do the telescopes work?', 'The telescope.'])('"%s" is none', async (no) => {
    await order(COMPASS); await say(no)
    expect(to()).toEqual([])
  })
  it('later than those seconds, and behind another talk, it is none', async () => {
    await order(COMPASS, { gap: 11_000 }); await say('No. The telescope.'); expect(to()).toEqual([])
    await order(COMPASS); model = '<say>[calm] It is noon.</say>'; await say('What time is it?'); await heard(); await say('No. The telescope.')
    expect(to().filter((one) => one.includes('telescope'))).toEqual([])
  })
  it('behind two orders it is of the one that it fits', async () => {
    await order('Tell Site to close the door.', { gap: 300 }); await order(COMPASS, { gap: 1_000 })
    const was = part; part = undefined; let n = 0
    vi.spyOn(asked, 'push').mockImplementation((...parts) => { part = parts[0]!.includes('the door') ? 'the door' : null; return n++ })
    await say('No. The window.'); part = was
    expect(to().slice(1)).toEqual(['Site: Close the window, not the door.'])
  })
  it('a question of another that speaks of it is answered, and the order stays', async () => {
    await order(COMPASS); const site = reader.agents().find(({ name }) => name === 'Site')!
    decisions.add({ kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'The telescope or the lamp?').n, question: 'The telescope or the lamp?', options: ['The telescope', 'The lamp'], facts: [], spoken: 'The telescope or the lamp?', pick: 0, why: '' })
    await pass(1_500); await say('No. The telescope.')
    expect(to().filter((one) => one.startsWith('Kite'))).toEqual([])
  })
})

// Behind the front of somebody else Chief asks about theirs alone: a yes had sent both (2027-01-02).
it.each([['We should delete the old photos.', 'Shall I tell Kite: print the menu?'], ['Tell Kite to delete the old photos.', undefined], ['Delete the old photos.', undefined]])('"%s" in front of their order, every word doubted', async (front, asks) => {
  const words = `${front} Tell Kite to print the menu.`, n = devices.clips.length; gives = { agents: ['Kite'], message: 'Print the menu.' }
  talk.line({ heard: { id: 'f1', text: words, loud: -25, unsure: words.split(' ') } } as never); await pass(1_500)
  const said = devices.clips.slice(n).map(({ text }) => text.replace(/\[\w+\] ?/gu, '')).join(' ')
  expect(went()).toEqual([])
  if (asks === undefined) expect(said).toContain('delete the old photos')
  else expect(said).not.toContain('photos')
})

// Both with real models: each letter as it was played, in a talk with nobody else heard (2027-01-02).
/** Chief asks first whether [words] are to go, and nothing of them went. */
const asksFirst = async (words: string): Promise<string> => {
  if (/publish|delete/iu.test(words)) lastsIf = (one) => /publish|delete/iu.test(one)
  else settles = async () => 'unsure'
  const said = await say(words); settles = async () => 'send'
  talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(2_000)
  model = '<say>[calm] The trail map is drawn.</say>'
  return said
}
const allOf = (): string[] => devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
describe('another thing, to what Chief asks whether to send, goes into that order', () => {
  it.each([
    ['hang up the lantern', 'No, the bell.', 'the lantern', 'hang up the bell'], ['hang up the lantern', 'No. The bell.', '', 'hang up the bell'], ['hang up the lantern', 'No, the muffin menu.', null, 'hang up the muffin menu'], ['hang up the lantern', 'Actually, the bell', 'the lantern', 'hang up the bell'],
    ['polish the telescope, not the compass', 'No, the lamp.', 'the telescope', 'polish the lamp, not the compass'], ['hang up the lantern', 'No, the website.', 'the lantern', 'hang up the website'], ['copy the trail map', 'No, the letter.', 'the trail map', 'copy the letter'],
    ['hang up the lantern', 'The bell, not the lantern.', 'the lantern', 'hang up the bell'], ['hang up the compass', 'No, not the compass, the bell.', 'the compass', 'hang up the bell'], ['copy the trail map', 'The letter, not the trail map.', 'the trail map', 'copy the letter'], ['hang up the lantern', 'No, the big bell, not the small one.', 'the lantern', 'hang up the big bell'],
    ['put the compass in the drawer', 'No, the box.', '', 'put the compass in the drawer, make that the box'], ['paint the fence green', 'No, the wall.', 'the fence green', 'paint the fence green, make that the wall'],
  ])('"Shall I tell Kite: %s?" "%s" (%j)', async (first, no, which, then) => {
    reader.add('Shop'); expect(await asksFirst(`Tell Kite to ${first}.`)).toBe(`Shall I tell Kite: ${first}?`)
    part = which; gives = { agents: ['Shop'], message: `${first[0]!.toUpperCase()}${first.slice(1)}.` }
    expect([await say(no), allOf()]).toEqual([`Shall I tell Kite: ${then}?`, []]); gives = undefined
    await say('Yes.'); expect(allOf()).toEqual([`Kite: ${then[0]!.toUpperCase()}${then.slice(1).replace(', make', '. Make')}.`])
  })
  it.each([['publish the leaflet', 'No, the poster.', 'the leaflet', 'publish the poster'], ['delete the two old drafts', 'No, the recipes.', 'the two old drafts', 'delete the recipes'], ['delete the photo album', 'No. The recipes.', '', 'delete the recipes']])('what cannot be taken back is read back with it: %s, "%s" (%j)', async (first, no, which, then) => {
    reader.add('Shop'); expect(await asksFirst(`Tell Kite to ${first}.`)).toBe(`Should I ask Kite to ${first}?`)
    part = which; gives = { agents: ['Shop'], message: `${first[0]!.toUpperCase()}${first.slice(1)}.` }
    expect([await say(no), allOf()]).toEqual([`Should I ask Kite to ${then}?`, []]); gives = undefined
    await say('Yes.'); expect(allOf()).toEqual([`Kite: ${then[0]!.toUpperCase()}${then.slice(1)}.`])
  })
  it('where nobody can tell how a delete reads with it they are asked what that agent is to do, and a yes to that sends nothing', async () => {
    await asksFirst('Tell Kite to delete the drafts of the week.'); part = ''
    expect(await say('No, the recipes.')).toBe('What should Kite do?'); await say('Yes.'); expect(allOf()).toEqual([])
  })
  it('two have it', async () => {
    reader.add('Shop'); await asksFirst('Tell Kite and Shop to hang up the lantern.'); part = 'the lantern'
    expect(await say('No, the bell.')).toBe('Both, hang up the bell?'); await say('Yes.'); expect(allOf()).toEqual(['Kite: Hang up the bell.', 'Shop: Hang up the bell.'])
  })
  it.each([['No, the top of', 'The cupboard.', 'the top of the cupboard'], ['No, the big', 'bell.', 'the big bell']])('"%s" "%s" is put together too', async (half, rest, thing) => {
    await asksFirst('Tell Kite to hang up the lantern.'); part = 'the lantern'
    expect(await say(half)).toMatch(/… what\?$/u); await pass(1_000); expect([await say(rest), allOf()]).toEqual([`Shall I tell Kite: hang up ${thing}?`, []])
  })
  it.each([['Tell Kite to print the letter.', 'No, print the card.'], ['Tell Kite to delete the old drafts.', 'No, keep the drafts.'], ['Tell Kite to delete the old drafts.', 'No, archive the drafts.']])('%s "%s" says what is to be done, and is no thing in it', async (first, no) => {
    await asksFirst(first); part = first.includes('letter') ? 'the letter' : 'the old drafts'; expect(await say(no)).not.toMatch(/(?:print print|delete (?:keep|archive))/u)
    await say('Yes.'); expect(allOf().filter((one) => /print print|Delete/u.test(one))).toEqual([])
  })
  it.each(['No, not page number two.', 'No, not now.', 'No, not yet.', 'No, not him.', 'No, never mind.', 'No, nothing.', 'No, both.', 'No, later.', 'No, not my letters, please.', 'Actually, not today.', 'I said not before six.', 'No, I meant not before Friday.', 'No, before six.', 'No, until Friday.', 'No, Monday.', 'No, without the cover.', 'No, hang up the bell.', 'No, back up the folder.', 'No, stop.', 'No, enough.', 'No, whatever.'])('"%s" names nothing that is to go into it', async (no) => {
    await asksFirst('Tell Kite to delete the letters.'); part = 'the letters'; expect(await say(no)).not.toMatch(/delete (?!the letters)/u); await say('Yes.')
    expect(allOf().filter((one) => !/^Kite: Delete the letters(?:\.$|, )/u.test(one))).toEqual([])
  })
  it.each([['No, her blue cup.', 'her blue cup'], ['No, both lamps.', 'both lamps'], ['No, only the bell.', 'only the bell'], ['No, just the bell.', 'just the bell'], ['The bell, not the small one.', 'the bell'], ["No, today's menu.", "today's menu"], ["No, tomorrow's menu.", "tomorrow's menu"], ['No, not the compass, the bell.', 'the bell']])('"%s" names a thing', async (no, thing) => {
    await asksFirst('Tell Kite to hang up the lantern.'); part = 'the lantern'; expect(await say(no)).toBe(`Shall I tell Kite: hang up ${thing}?`)
  })
  it.each(['until Friday', 'before six', 'but only the small one', 'if Ben is there', 'unless it rains', 'and not before six', 'but ask Ben first', 'on Friday', 'tonight', 'tomorrow', 'later', 'slowly', 'at six', 'as soon as it is dry', 'with Ben', 'in the hall', 'then stop', 'no later than six'])('"No, the bell, not the lantern %s.": no yes sends it without that', async (limit) => {
    for (const first of ['Tell Kite to delete the lantern.', 'Tell Kite to hang up the lantern.']) {
      await asksFirst(first); part = 'the lantern'; await say(`No, the bell, not the lantern ${limit}.`); await say('Yes.'); lastsIf = undefined; await pass(200_000)
    }
    expect(allOf().filter((one) => /the bell\.$/u.test(one))).toEqual([])
  })
  it('so where the delete is only offered, and not read back as one', async () => {
    settles = async () => 'unsure'; expect(await say('Tell Kite to delete the drafts of the week.')).toBe('Shall I tell Kite: delete the drafts of the week?'); settles = async () => 'send'
    talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(1_000); part = ''; expect(await say('No, the recipes.')).toBe('What should Kite do?'); await say('Yes.'); expect(allOf()).toEqual([])
  })
  it('a yes to "The top of… what?" sends nothing', async () => {
    await asksFirst('Tell Kite to hang up the lantern.'); await say('No, the top of'); await pass(1_000); await say('Yes.'); expect(allOf()).toEqual([])
  })
  it.each(['No.', 'No, the lantern.', 'No, my phone rang.'])('"%s" is no other thing for it, and nothing goes', async (no) => {
    await asksFirst('Tell Kite to hang up the lantern.'); part = null; await say(no); await say('Yes.'); expect(allOf()).toEqual([])
  })
  it('asked whether another gets it, "No, the bell." is still for who has it', async () => {
    reader.add('Shop'); await order('Tell Kite to hang up the lantern.'); part = null; odds = 1.7; gives = { agents: ['Shop'], message: 'Hang up the lantern.' }
    expect(await say('No, the florist.')).toBe('Shall I tell Shop: hang up the lantern?'); gives = undefined; odds = 7; part = 'the lantern'; talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(1_000); await say('No, the bell.')
    expect(allOf()).toEqual(['Kite: Hang up the lantern.', 'Kite: Hang up the bell, not the lantern.'])
  })
  it('"No, Shop." still says whom', async () => {
    reader.add('Shop'); await asksFirst('Tell Kite to hang up the lantern.'); expect(await say('No, Shop.')).toBe('Shall I tell Shop: hang up the lantern?')
  })
  it('"Actually, the bell" without a full stop is all of it there too, and "No, the big" is not', async () => {
    await asksFirst('Tell Kite to hang up the lantern.'); through = 0.02; part = 'the lantern'
    talk.line({ perhaps: { id: 'u1', text: 'Actually, the bell', loud: -25 } } as never); await pass(2_400); const early = Math.max(0, ...devices.read.map(([, chance]) => chance)); await pass(1_000)
    expect([early < 0.5, Math.max(...devices.read.map(([, chance]) => chance)) >= 0.5]).toEqual([true, true])
  })
  it('right behind an order that went: where nobody can tell the part, and the model gives the old one to another, they are asked about the new thing for the same agent', async () => {
    reader.add('Shop'); await order('Tell Kite to hang up the lantern.'); part = ''; gives = { agents: ['Shop'], message: 'Hang up the lantern.' }; const n = allOf().length
    expect([await say('No, the bell.'), allOf().slice(n)]).toEqual([expect.stringMatching(/^Shall I tell Kite: .*the bell.*\?$/u), []])
  })
})
describe('another thing, right behind their order, never ends in silence, nor in what somebody else has of it', () => {
  const to = (): string[] => devices.sends.slice(1).map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text.split('\n')[0]}`)
  const yes = async (): Promise<void> => { odds = 7; talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); await pass(500); await say('Yes.') }
  it.each([-2.2, -5])('"No. The kettle." that the judge has for the room (%d), and it is surely a part of the order: it goes', async (is) => {
    await order('Tell Kite to polish the telescope.'); odds = is
    expect([await say('No. The kettle.'), to(), asked]).toEqual(['Told Kite: polish the kettle, not the telescope.', ['Kite: Polish the kettle, not the telescope.'], [['the telescope']]])
  })
  it.each([[-2.2, null], [-2.2, ''], [4, null]])('and where it is not sure of a part they are asked, never silence (%d, %j)', async (is, which) => {
    await order('Tell Kite to polish the telescope.'); odds = is; part = which
    expect([await say('No. The kettle.'), to()]).toEqual(['Shall I tell Kite: polish the kettle, not the telescope?', []])
    await yes(); expect(to()).toEqual(['Kite: Polish the kettle, not the telescope.'])
  })
  it.each(['No, my phone rang.', 'No, the kettle is fine.'])('"%s", for the room to the judge, is the room\'s', async (words) => {
    await order('Tell Kite to polish the telescope.'); odds = -5; part = null
    expect([await say(words), to()]).toEqual(['', []])
  })
  it.each([['No. The kettle.', -33], ['No, my phone rang.', -25]])('"%s" at %d, for the room to the judge, is asked and never sent, though it may be a part of the order', async (words, loud) => {
    await say('Chief, hello.'); await order('Tell Kite to polish the telescope.'); const n = went().length; odds = -5; part = 'the telescope'
    expect([await say(words, loud), went().slice(n)]).toEqual([expect.stringContaining('Shall I tell Kite: polish'), []])
  })
  it.each([['No, the calendar.', 'Which day do you mean?'], ['No, the status.', 'Nothing needs you.']])('"%s": what is Chief\'s own is answered by it, "%s"', async (words, says) => {
    await order('Tell Kite to polish the telescope.'); part = null; model = `<say>${says}</say>`
    expect([await say(words), to()]).toEqual([says, []])
  })
  const others = async (): Promise<number> => {
    await say('Chief, hello.'); odds = -5; for (const words of ['What time is the meeting this afternoon?', 'Three, in the small room.', 'I will bring the cake.']) await say(words, -33)
    odds = 4; await order('Tell Kite to polish the telescope.'); return went().length
  }
  it.each([-2.03, -3.9, undefined])('with others heard (%s) they are asked where it is surely a part of the order, and nothing goes unasked', async (is) => {
    const n = await others(); odds = is as never
    expect([await say('No, the kettle.'), went().slice(n)]).toEqual(['Shall I tell Kite: polish the kettle, not the telescope?', []])
    await yes(); expect(went().slice(n)).toEqual(['Polish the kettle, not the telescope.'])
  })
  it.each([[-5, undefined], [-2.03, null]])('with others heard it is silent as ever where the judge is sure of the room, or no part is (%s, %s)', async (is, which) => {
    const n = await others(); odds = is as never; part = which
    expect([await say('No. The kettle.'), went().slice(n)]).toEqual(['', []])
  })
  const half = async (words: string, is: number | undefined): Promise<void> => {
    await order('Tell Kite to polish the telescope.'); through = is; part = 'the telescope'
    talk.line({ perhaps: { id: 'h1', text: words, loud: -25 } } as never); await pass(600)
    talk.line({ speaking: true } as never); await pass(300)
    talk.line({ heard: { id: 'h1', text: words, loud: -25 } }); await pass(1_500)
  }
  it.each(['No, the top of', 'No, the kettle or', 'Actually, the kettle and', 'No, the big', 'I meant the red', 'No, the kettle…', 'No, the top of.', 'No, the very', 'No, the blue.', 'No, the other'].flatMap((words) => [[words, 0.04], [words, 0.9]] as const))('"%s" (%s) is half of something: they are asked for the rest, and nothing goes', async (words, is) => {
    await half(words, is)
    expect([to(), devices.clips.at(-1)!.text.endsWith('… what?')]).toEqual([[], true])
    if (is < 0.5) expect(devices.read.at(-1)![1]).toBeLessThan(0.2)
  })
  // As it is at a real Pro: the microphone waits twelve seconds behind a half, and what comes then counts from its own end.
  const waited = async (words: string, is: number, ms = 12_400): Promise<void> => {
    await order('Tell Kite to polish the telescope.'); through = is; part = 'the telescope'
    talk.line({ perhaps: { id: 'h1', text: words, loud: -25 } } as never); await pass(ms)
    talk.line({ heard: { id: 'h1', text: words, loud: -25, ms: 300 } }); await pass(1_500)
  }
  it.each(['No, the top of.', 'No, the top of', 'Actually, the kettle and', 'No, the big', 'No, the blue.'])('"%s", and twelve seconds of waiting: they are asked for the rest, and nothing goes', async (words) => {
    await waited(words, 0.01)
    expect([to(), devices.clips.at(-1)!.text.endsWith('… what?')]).toEqual([[], true])
  })
  it.each([4, -3])('and the rest of it, said late behind that question, is read back (%s)', async (is) => {
    await waited('No, the big', 0.01); through = 0.9; odds = is; await pass(4_000)
    talk.line({ perhaps: { id: 'h2', text: 'kettle.', loud: -25 } } as never); await pass(2_000)
    talk.line({ heard: { id: 'h2', text: 'kettle.', loud: -25, ms: 300 } }); await pass(1_500)
    expect([to(), devices.clips.at(-1)!.text]).toEqual([[], 'Shall I tell Kite: polish the big kettle, not the telescope?'])
    await yes(); expect(to()).toEqual(['Kite: Polish the big kettle, not the telescope.'])
  })
  it('"No. The kettle", read as a half and waited for, goes', async () => {
    await waited('No. The kettle', 0.3); await pass(3_000)
    expect(to()).toEqual(['Kite: Polish the kettle, not the telescope.'])
  })
  it.each([['No, the top of.', 'The kettle.', 'polish the top of the kettle'], ['Actually, the kettle and', 'The teapot.', 'polish the kettle and the teapot'], ['No, the big', 'The big kettle.', 'polish the big kettle'], ['No, the steps behind.', 'the gate.', 'polish the steps behind the gate']])('"%s" "%s" is put together as they meant it', async (words, rest, order) => {
    await waited(words, 0.01); through = 0.9; await pass(2_000)
    expect([await say(rest), to()]).toEqual([`Shall I tell Kite: ${order}, not the telescope?`, []])
  })
  it.each(['Stop.', 'Wait.'])('"%s" behind that question is no rest of it', async (words) => {
    await waited('No, the big', 0.01); through = 0.9; await pass(2_000)
    expect([(await say(words)).toLowerCase().includes('the big'), to().some((one) => one.includes('the big'))]).toEqual([false, false])
  })
  it.each(['No, the steps behind.', 'No, the steps behind', 'No, the chair next to', 'No, the jar under.', 'No, the kettle with', 'No, the kettle for', 'No, the kettle on', 'No, the main', 'No, the spare', 'No, the left.'])('"%s" is open at its end', async (words) => {
    await waited(words, 0.01)
    expect([to(), devices.clips.at(-1)!.text.endsWith('… what?')]).toEqual([[], true])
  })
  it.each(['No, the top of', 'No, the big', 'No, the kettle or', 'No, the kettle and the', 'No, the page after', 'No, the one on the', 'No, my', 'No, a', 'No, not the', 'Actually, the', 'No, the kettle but', 'No, the jar in the', 'Không, cái'])('"%s" is asked for its rest also where its words speak against it, with nobody else heard', async (words) => {
    await order('Tell Kite to polish the telescope.'); through = 0.01; odds = -3; part = null
    talk.line({ perhaps: { id: 'h1', text: words, loud: -25 } } as never); await pass(12_400)
    talk.line({ heard: { id: 'h1', text: words, loud: -25, ms: 300 } }); await pass(1_500)
    expect([to(), /… (?:what|gì)\?$/u.test(devices.clips.at(-1)!.text)]).toEqual([[], true])
  })
  it('and among others, for the room to the judge, it is silent', async () => {
    const n = await others(); odds = -3; part = null
    expect([await say('No, the top of'), went().slice(n)]).toEqual(['', []])
  })
  it('"No, the blue." "Kettle." is put together too', async () => {
    await waited('No, the blue.', 0.01); through = 0.9; await pass(2_000)
    expect(await say('kettle.')).toBe('Shall I tell Kite: polish the blue kettle, not the telescope?')
  })
  it.each([['Tell Kite to take the red pen.', 'No, the blue.'], ['Tell Kite to pack the big box.', 'No, the small.']])('"%s" "%s" is all of it', async (words, no) => {
    await order(words); part = 'the red pen'; await say(no)
    expect(devices.clips.at(-1)!.text.endsWith('… what?')).toBe(false)
  })
  it.each([['No, the top of the kettle.', 'the top of the kettle'], ['No, the kettle and the teapot.', 'the kettle and the teapot'], ['Actually, the kettle and teapot.', 'the kettle and teapot'], ['No. The steps behind the gate.', 'the steps behind the gate']])('"%s" goes past the judge as "the kettle" does', async (words, thing) => {
    await order('Tell Kite to polish the telescope.'); const n = went().length; part = 'the telescope'; odds = -4.7
    // Two things in one may be a whole sentence for somebody: where its words speak against it they are asked.
    expect([await say(words), went().slice(n)]).toEqual([`Shall I tell Kite: polish ${thing}, not the telescope?`, []])
    await yes(); expect(to()).toEqual([`Kite: Polish ${thing}, not the telescope.`])
  })
  it.each(['No, the top of the kettle.', 'No, the kettle and the teapot.'])('"%s" goes at once where the judge has it for Chief', async (words) => {
    await order('Tell Kite to polish the telescope.'); part = 'the telescope'; await say(words)
    expect(to()).toEqual([`Kite: Polish ${words.slice(4, -1)}, not the telescope.`])
  })
  it('the rest counts from when they said it too', async () => {
    await waited('No, the big', 0.01); through = 0.2; await pass(3_000)
    talk.line({ perhaps: { id: 'h2', text: 'kettle.', loud: -25 } } as never); await pass(12_400)
    talk.line({ heard: { id: 'h2', text: 'kettle.', loud: -25, ms: 300 } }); await pass(1_500)
    expect(devices.clips.at(-1)!.text).toBe('Shall I tell Kite: polish the big kettle, not the telescope?')
  })
  it('a pause in a recording that came to nothing makes the same words no older', async () => {
    await order('Tell Kite to polish the telescope.'); part = 'the telescope'
    talk.line({ perhaps: { id: 'h1', text: 'No, the kettle.', loud: -25 } } as never); await pass(60_000)
    talk.line({ perhaps: { id: 'h2', text: 'No, the kettle.', loud: -25 } } as never); await pass(600)
    talk.line({ heard: { id: 'h2', text: 'No, the kettle.', loud: -25, ms: 300 } }); await pass(1_500)
    expect(to()).toEqual([])
  })
  it.each(['Wait.', 'Hold on.', 'Stop.'])('"%s" behind "Tell Kite to print the… what?" is no rest of it', async (words) => {
    through = 0.01; talk.line({ perhaps: { id: 'h1', text: 'Tell Kite to print the', loud: -25 } } as never); await pass(12_400)
    talk.line({ heard: { id: 'h1', text: 'Tell Kite to print the', loud: -25, ms: 300 } }); await pass(1_500)
    expect(devices.clips.at(-1)!.text).toMatch(/… what\?$/u); through = 0.9; await pass(2_000)
    expect([(await say(words)).toLowerCase().includes('print the'), went()]).toEqual([false, []])
  })
  it.each([-1.1, -1.3, -1.5])('a longer thing is asked wherever its words speak against it (%s)', async (is) => {
    await order('Tell Kite to polish the telescope.'); part = 'the telescope'; odds = is
    expect([await say('No, the milk and the eggs.'), to()]).toEqual(['Shall I tell Kite: polish the milk and the eggs, not the telescope?', []])
  })
  it('and where they are softer than they mostly are', async () => {
    await order('Tell Kite to polish the telescope.'); part = 'the telescope'; odds = -1.2
    expect([await say('No, the milk and the eggs.', -30), to()]).toEqual(['Shall I tell Kite: polish the milk and the eggs, not the telescope?', []])
  })
  it.each([['Tell Kite to highlight the title in yellow.', 'No. The subtitle.', 'the title', 'Highlight the subtitle in yellow, not the title.'], ['Tell Kite to display the sneakers on the middle shelf.', 'Actually, the sandals.', 'the sneakers', 'Display the sandals on the middle shelf, not the sneakers.'], ['Tell Kite to display the sneakers on the middle shelf.', 'I mean the sandals.', 'the sneakers', 'Display the sandals on the middle shelf, not the sneakers.'], ['Tell Kite to display the sneakers on the middle shelf.', 'The sandals, not the sneakers.', 'the sneakers', 'Display the sandals on the middle shelf, not the sneakers.']])('"%s" "%s" goes, and is asked where nobody can tell the part: never how it stands', async (words, no, its, message) => {
    await order(words); model = '<say>[calm] Kite is working on that.</say>'; part = its
    expect([(await say(no)).startsWith('Told Kite: '), to()]).toEqual([true, [`Kite: ${message}`]])
  })
  it.each([[null, false], [null, true], ['', false], ['', true]])('"No. The subtitle." with no part told (%j, others heard: %s) is asked, and never met with how it stands', async (which, isOthers) => {
    if (isOthers) { await say('Chief, hello.'); odds = -5; await say('What time is the meeting this afternoon?', -33); odds = 6.8 }
    await order('Tell Kite to highlight the title in yellow.'); const n = went().length; model = '<say>[calm] Kite is working on the title highlight.</say>'; part = which
    expect([await say('No. The subtitle.'), went().slice(n)]).toEqual([expect.stringMatching(/^Shall I tell Kite: .*\?$/u), []])
  })
  it.each(['the blue cup', 'the red and the green one'.replace(' one', ' cups'), 'the car', 'the fork', 'the kettle and the teapot', 'the old kettle', 'the spring flowers'])('"No, %s." goes, whatever agents there are', async (thing) => {
    await order('Tell Kite to polish the telescope.'); model = '<say>[calm] Kite is working on that.</say>'; part = 'the telescope'
    expect([await say(`No, ${thing}.`), to()]).toEqual([expect.stringContaining('Told Kite: '), [`Kite: Polish ${thing}, not the telescope.`]])
  })
  it.each(['the site map', 'the website', ...('hasClosed' in globalThis ? ['the sale list', 'the door', 'the sale', 'the blue ledger page'] : [])])('"No, %s." may be an agent or a thing: they are asked', async (thing) => {
    await order('Tell Kite to polish the telescope.'); part = 'the telescope'; await say(`No, ${thing}.`)
    expect([devices.clips.at(-1)!.text, to()]).toEqual([`Shall I tell Kite: polish ${thing}, not the telescope?`, []])
  })
  it.each([null, 'the mat', ''])('"No, the map.", with Trail Map Studio at work, is asked or stays with Kite, and goes to no other unasked (%j)', async (which) => {
    reader.add('Trail Map Studio'); await order('Tell Kite to print the mat.'); part = which; gives = { agents: ['Site'], message: 'Print the mat.' }
    const said = await say('No, the map.'); gives = undefined
    expect([said, to()]).toEqual([expect.stringMatching(which ? /^(?:Shall I tell|Told) Kite: print the map/u : /^Shall I tell .*\?$/u), which ? expect.any(Array) : []])
    expect(to().filter((one) => one.startsWith('Site'))).toEqual([])
  })
  it('"Actually, the sandals" without a full stop is all of it, and the microphone closes', async () => {
    await order('Tell Kite to display the sneakers on the middle shelf.'); through = 0.2; part = 'the sneakers'
    talk.line({ perhaps: { id: 'h1', text: 'Actually, the sandals', loud: -25 } } as never); await pass(2_000); expect(devices.read.at(-1)![1]).toBeLessThan(0.5); await pass(1_600)
    expect(devices.read.at(-1)![1]).toBeGreaterThanOrEqual(0.5)
    talk.line({ heard: { id: 'h1', text: 'Actually, the sandals', loud: -25, ms: 300 } }); await pass(1_500)
    expect(to()).toEqual(['Kite: Display the sandals on the middle shelf, not the sneakers.'])
  })
  it.each(['Actually, never mind.', 'No, that is fine.', 'No, how is it going?', 'No, tell Site to print the menu.'])('"%s" is no other thing for it', async (words) => {
    await order('Tell Kite to polish the telescope.'); part = 'the telescope'; await say(words)
    expect(to().filter((one) => one.includes('not the telescope'))).toEqual([])
  })
  it('the same words, told under another id behind a sound, are as old as their pause', async () => {
    await order('Tell Kite to polish the telescope.'); part = 'the telescope'; through = 0.3
    talk.line({ perhaps: { id: 'h1', text: 'No, the kettle.', loud: -25 } } as never); await pass(9_000)
    talk.line({ heard: { id: 'h9', text: 'No, the kettle.', loud: -25, ms: 300 } }); await pass(3_000)
    expect(to()).toEqual(['Kite: Polish the kettle, not the telescope.'])
  })
  it.each(['Tell Site to', 'Tell Site', 'Ask Site'])('"Stop." behind "%s… what?" is for Site', async (words) => {
    through = 0.01; talk.line({ perhaps: { id: 'h1', text: words, loud: -25 } } as never); await pass(12_400)
    talk.line({ heard: { id: 'h1', text: words, loud: -25, ms: 300 } }); await pass(1_500)
    expect(devices.clips.at(-1)!.text).toMatch(/… what\?$/u); through = 0.9; await pass(2_000)
    expect(await say('Stop.')).toContain('Site')
  })
  it.each([[-2.9, 'Shall I tell Kite: polish the top of the kettle, not the telescope?'], [-5, '']])('and among others it is asked down to the same border (%s)', async (is, said) => {
    await others(); odds = is
    expect(await say('No, the top of the kettle.')).toBe(said)
  })
  it('what they say long behind the order is no other thing for it', async () => {
    await order('Tell Kite to polish the telescope.'); await pass(12_000); through = 0.04; part = 'the telescope'
    talk.line({ perhaps: { id: 'h1', text: 'No, the big', loud: -25 } } as never); await pass(600)
    talk.line({ heard: { id: 'h1', text: 'No, the big', loud: -25, ms: 300 } }); await pass(1_500)
    expect([to(), devices.clips.at(-1)!.text]).toEqual([[], 'Told Kite: polish the telescope.'])
  })
  it('and the rest of it is put behind it, and read back', async () => {
    await half('No, the big', 0.04); through = undefined; expect(await say('kettle.')).toBe('Shall I tell Kite: polish the big kettle, not the telescope?')
    await yes(); expect(to()).toEqual(['Kite: Polish the big kettle, not the telescope.'])
  })
  it.each([0.04, 0.9])('"No. The kettle" without a full stop, and with nothing open at its end, goes (%s)', async (is) => {
    await half('No. The kettle', is); await pass(3_000)
    expect(to()).toEqual(['Kite: Polish the kettle, not the telescope.'])
  })
  it('"No, the blue." is all of it where the order ends so itself', async () => {
    await order('Tell Kite to paint the door red.'); part = 'red'; await say('No, the blue.')
    expect(devices.clips.at(-1)!.text.endsWith('… what?')).toBe(false)
  })
  it.each(['No. The muffin menu.', 'No, the kettle.'])('"%s" is all of it, though the reader of pauses has it for a half', async (words) => {
    await order('Tell Kite to fold the napkins.'); part = null; through = 0.42
    talk.line({ perhaps: { id: 'h1', text: words, loud: -25 } } as never); await pass(600)
    // Their Pro hears them go on, and there was no more.
    talk.line({ speaking: true } as never); await pass(300)
    talk.line({ heard: { id: 'h1', text: words, loud: -25 } }); await pass(1_500)
    expect(devices.clips.at(-1)!.text).toContain('Shall I tell Kite: fold the')
    expect(devices.read.at(-1)![1]).toBeGreaterThanOrEqual(0.5)
  })
  it.each([
    ['Tell Kite to copy the letter.', 'No, the trail map.', '', 'The trail map is drawn, with two bridges, and nothing is published yet.', 'copy the trail map, not the letter'],
    ['Tell Kite to copy the letter.', 'No. The trail map.', null, 'The trail map is drawn, with two bridges, and nothing is published yet.', 'copy the trail map, not the letter'],
    ['Tell Kite to fold the napkins.', 'No. The muffin menu.', null, 'The muffin menu is drafted, six muffins, and nothing is published yet.', 'fold the muffin menu, not the napkins'],
  ])('"%s" "%s" (%j): what the model tells of it is not the end, and one yes sends it', async (words, no, which, says, asks) => {
    const site = reader.agents().find(({ name }) => name === 'Site')!; reader.write(site, 'agent', says)
    await order(words); part = which; model = `<say>${says}</say>`
    expect([await say(no), to()]).toEqual([`Shall I tell Kite: ${asks}?`, []])
    model = undefined; await yes(); expect(to()).toEqual([`Kite: ${asks[0]!.toUpperCase()}${asks.slice(1)}.`])
  })
})
