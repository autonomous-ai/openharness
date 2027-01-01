/** A question comes between what Chief read back and a "Yes.": that yes is to what was asked last, and what cannot be taken back does not go for it. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

const CLIP_MS = 2_000
let devices: FakeDevices, decisions: Decisions, talk: Talk, bakery: ChiefAgent, slow: number, room: number, seen: number, outAt: number
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12, 0) })
  devices = new FakeDevices(); slow = seen = outAt = 0; room = -3.9
  const book = new Book(folder()), reader = new FakeReader(), notes = await openNotes({ book, log: () => {} })
  bakery = ['Site', 'Garden', 'Bakery'].map((name) => reader.add(name))[2]!
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const ask = async (_: string, { signal }: { signal?: AbortSignal } = {}): Promise<{ text: string; tokens: number }> => {
    await new Promise<void>((done) => { setTimeout(done, slow); signal?.addEventListener('abort', () => done()) })
    return { text: '<say></say>', tokens: 1 }
  }
  talk = openTalk({
    book, reader, decisions, notes, delivery: openDelivery({ reader, decisions, devices }), devices, session: { ask, close: async () => {} }, log: () => {}, touches: async () => false,
    whom: async ({ heard }) => (/coffee|car|cà phê/.test(heard) ? room : 5), orders: async () => undefined, claims: async () => [], trace: () => '',
  })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false })
  reader.write(bakery, 'agent', 'The shelf is ready.')
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** Each clip is heard to its end, so long after it began. */
const pass = async (ms: number): Promise<void> => {
  for (let at = 0; at < ms; at += 100) {
    await vi.advanceTimersByTimeAsync(100)
    if (devices.clips.length !== seen) { seen = devices.clips.length; outAt = Date.now() }
    else if (outAt && Date.now() - outAt >= CLIP_MS) { outAt = 0; talk.line({ said: { id: devices.clips.at(-1)!.id!, ok: true } }) }
  }
}
const hear = async (text: string, ms: number): Promise<void> => { const id = randomUUID(); talk.line({ speaking: true }); talk.line({ perhaps: { id, text } }); talk.line({ heard: { id, text, ms: 700 } }); await pass(ms) }
const sent = (): string[] => devices.sends.map(({ text }) => text.split('\n')[0]!)
const KINDS = [['delete', 'Delete the 9 old photos?', 'Delete them', 'Leave them'], ['spend', 'Pay the 900 dollars to the printer?', 'Pay it', 'Wait'], ['ship', 'Send the invitation to all customers?', 'Send it', 'Wait']] as const
/** It is read out, they say yes, and it is read back: the next yes is the one that sends it. */
const readBack = async ([kind, question, yes, no]: readonly [Decision['kind'], string, string, string]): Promise<void> => {
  talk.line({ touch: 'talk' }); await pass(100)
  const d = decisions.add({ kind, agent: bakery.id, message: 1, question, options: [yes, no], facts: [], spoken: question, pick: 0, why: 'x', yes: 0, no: 1 } as Parameters<Decisions['add']>[0]) as Decision
  talk.line({ touch: 'next', decision: d.id }); await pass(4_000)
  await hear('Yes.', 6_000)
  expect(devices.clips.at(-1)!.text).toMatch(/^Should I ask Bakery to .*\?$/); expect(sent()).toEqual([])
}
const ASKED = [['Do you want a coffee?', 'Yes.'], ['Do you want a coffee?', 'Yes, please.'], ['Did you lock the car?', 'Sure.'], ['Did you lock the car.', 'Yes.'], ['Do you want a coffee.', 'Right.']] as const

it.each(KINDS.flatMap((kind) => ASKED.flatMap((words) => [-5, -3.9, 3].map((odds) => [kind, ...words, odds] as const))))('%j, "%s", and "%s" before anything was said to that (%d): nothing goes, and the next yes sends it', async (kind, asks, yes, odds) => {
  await readBack(kind); room = odds; slow = 2_500
  await hear(asks, 1_500); slow = 0
  await hear(yes, 6_000)
  expect(sent()).toEqual([]); expect(devices.clips.at(-1)!.text).toMatch(/\?$/)
  await hear('Yes.', 6_000)
  expect(sent()).toEqual([kind[2]])
})
it.each(['Ừ.', 'Đồng ý.', 'Có.'])('and so in Vietnamese: "%s"', async (yes) => {
  await readBack(KINDS[0]); slow = 2_500
  await hear('Muốn uống cà phê không?', 1_500); slow = 0
  await hear(yes, 6_000)
  expect(sent()).toEqual([])
})
it.each(KINDS)('nor while Chief still reads it once more: %s, "%s"', async (...kind) => {
  await readBack(kind)
  await hear('Do you want a coffee?', 1_500); await hear('Yes.', 6_000)
  expect(sent()).toEqual([])
  await hear('Yes.', 6_000)
  expect(sent()).toEqual([kind[2]])
})
it.each(KINDS)('but once they have heard that to its end, their yes is to it: %s, "%s"', async (...kind) => {
  await readBack(kind)
  await hear('Do you want a coffee?', 6_000); await hear('Yes.', 6_000)
  expect(sent()).toEqual([kind[2]])
})
it.each(KINDS)('and with nothing between, the second yes sends it as before: %s, "%s"', async (...kind) => {
  await readBack(kind); await hear('Yes.', 6_000)
  expect(sent()).toEqual([kind[2]])
})
it('a no is a no, and is not asked for twice', async () => {
  await readBack(KINDS[0]); slow = 2_500; room = 3
  await hear('Do you want a coffee?', 1_500); slow = 0
  await hear('No.', 6_000); expect(devices.clips.at(-1)!.text).not.toMatch(/^Should I ask Bakery/)
  await hear('Yes.', 6_000)
  expect(sent()).not.toContain('Delete them')
})
it('what they asked Chief themselves is answered, and a yes before the end of that is not asked for more than as before', async () => {
  await readBack(KINDS[0]); room = 5
  await hear('What waits for me?', 1_500); expect(devices.clips.at(-1)!.text).toMatch(/delete the 9 old photos\?$/i)
  await hear('Yes.', 6_000); expect(sent()).toEqual([])
  await hear('Yes.', 6_000); expect(sent()).toEqual(['Delete them'])
})
// "Keep the last one?" is taken up in what Chief reads back behind it: that yes is to this, and was asked for once more.
it.each(['Can you keep the last one?', "Can we keep Dana's?"])('a question of theirs that Chief takes up is between nothing: "%s", and a yes to what it says to that', async (asks) => {
  await readBack(KINDS[0]); room = 5
  await hear(asks, 1_500); expect(devices.clips.at(-1)!.text).toMatch(/last one|Dana's/); expect(sent()).toEqual([])
  await hear('Yes.', 6_000); expect(sent()).toEqual([expect.stringMatching(/^Delete them, .*(?:last one|Dana's)/)])
})
// On a call somebody asks that, and the yes is to them: Chief's own "I can hear you. Should I …?" counts once it was heard to its end.
it.each([[1_500, []], [9_000, ['Delete them']]] as const)('"Can you hear me?", and a yes %d ms behind it', async (gap, goes) => {
  await readBack(KINDS[0]); room = 5
  await hear('Can you hear me?', gap); expect(devices.clips.at(-1)!.text).toMatch(/^I can hear you\. Should I ask Bakery to .*\?$/)
  await hear('Yes.', 6_000); expect(sent()).toEqual(goes)
})
const SOON = [3, -1, -3.9].flatMap((odds) => [300, 1_300].map((gap) => [odds, gap] as const))
it.each(KINDS.flatMap((kind) => SOON.map((one) => [kind, ...one] as const)))('%j, where the model is quick (%d), and a yes %d ms behind the question: nothing goes', async (kind, odds, gap) => {
  await readBack(kind); room = odds
  await hear('Do you want a coffee?', gap); await hear('Yes.', 6_000)
  expect(sent()).toEqual([])
})
// The yes made out 0.3 s behind it, and the judge has the question for Chief: both are one recording by then, and nobody knows which was first.
it.each(SOON.filter(([odds, gap]) => odds < 0 || gap > 300))('nor an order to delete that was read back (%d, %d ms)', async (odds, gap) => {
  talk.line({ touch: 'talk' }); await pass(100); await hear('Tell Bakery to delete the nine old photos.', 6_000)
  expect([sent(), devices.clips.at(-1)!.text.endsWith('?')]).toEqual([[], true]); room = odds
  await hear('Do you want a coffee?', gap); await hear('Yes.', 6_000)
  expect(sent()).toEqual([])
})
