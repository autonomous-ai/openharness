/** What they hold back beside a yes is part of it, by its form alone: whatever its words are, and whoever reads it as a yes. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { yesIn } from './second.js'
import { openTalk } from './talk.js'
import { coded, FakeDevices, FakeReader, folder } from './testing/fakes.js'

beforeEach(() => { vi.useFakeTimers({ now: new Date(2027, 0, 2, 15).getTime() }) })
afterEach(() => { vi.useRealTimers() })

/** Chief offers to have Garden do [order], or reads it back where it cannot be taken back. They answer with [answers], and a reader takes every one of them for a yes: what goes, and what is said at the end. */
const played = async (order: string, answers: string[]): Promise<{ went: string[]; to: string[]; said: string }> => {
  const reader = new FakeReader(), devices = new FakeDevices(), pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  // Names that sound like the small words of a limit: "left", "road", "that one".
  for (const name of ['Garden', 'Docs', 'Loft', 'Quarry road', 'Third floor']) { reader.add(name); reader.add(name, { id: `closed-${name}`, state: 'gone' }) }
  const book = new Book(folder()), decisions = await openDecisions({ book, reader, model: 'm', log: () => {} }), delivery = openDelivery({ reader, decisions, devices })
  const talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {}, whom: async () => 6, isQuietOver: async () => true, orders: async () => true, claims: async () => [],
    reads: async ({ d }: { d: { options: string[] } }) => ({ options: d.options.map((_, at) => (at === 0 ? 0.97 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }),
    session: { ask: async (text: string) => { const out = coded(`<say>Garden has them ready.</say><offer to="Garden">${order}</offer>`, text); return { text: out, tokens: 1, run: { out, ms: 1 } } } },
  } as unknown as Parameters<typeof openTalk>[0])
  const says = async (id: string, text: string): Promise<void> => { talk.line({ touch: 'talk' }); await pass(50); talk.line({ perhaps: { id, text } }); await pass(200); talk.line({ heard: { id, text } }); await pass(12_000) }
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); await pass(3_000)
  await says('a', 'What is Garden at?')
  for (const [at, one] of answers.entries()) await says(`b${at}`, one)
  const its = { went: devices.sends.map(({ text }) => text.split('\n')[0]!), to: devices.sends.map(({ agentId }) => reader.agents().find(({ id }) => id === agentId)!.name), said: devices.clips.at(-1)!.text }
  await talk.close(); decisions.stop()
  return its
}
const HELD = [
  'Yes, but not the third one.', 'Yes, but not the left one.', 'Yes, but not that one.', 'Yes, if it is the old one.', 'Yes, unless it is the old one.', 'Yes, only the first one.', 'Yes, just that one.', 'Yes, the last one only.',
  'Yes, just not the third.', 'Yes, apart from the last one.', 'Yes, save the first one.', 'Yes, leave the third one.', 'Yes, the third one is my favourite.', 'Yes, keep that one.', 'Go ahead, but not the old one.', 'Go ahead, except the third one.', 'Do it, but not that one.', 'Yes. Not the last one.',
]
const limit = (answer: string): string => answer.replace(/^(?:Yes|Go ahead|Do it)[,.] /u, '').replace(/\.$/u, '').toLowerCase()
it.each(HELD)('"%s": an everyday order goes with that in it, and they hear it', async (answer) => {
  const { went, said } = await played('Wash the cans.', [answer])
  expect(went).toEqual([`Wash the cans, ${limit(answer)}`])
  expect(said.toLowerCase()).toContain(limit(answer))
})
it.each(HELD)('"%s": what cannot be taken back is read back once with that, and goes so', async (answer) => {
  const once = await played('Delete the photos.', [answer])
  expect(once.went).toEqual([])
  expect(once.said.toLowerCase()).toMatch(/\?$/u)
  expect(once.said.toLowerCase()).toContain(limit(answer))
  expect((await played('Delete the photos.', [answer, 'Yes.'])).went).toEqual([`Delete the photos, ${limit(answer)}`])
})
it.each(['Yes.', 'Yes, thank you.', 'Yes, just do it.', 'Yes, go ahead.', 'Go ahead.', 'Yes, not a problem.', 'Yes, but of course.', 'Yes, all of them.'])('"%s" holds nothing back: it goes as it was asked', async (answer) => {
  expect((await played('Wash the cans.', [answer])).went).toEqual(['Wash the cans.'])
})
const ASKED = 'Should I ask Garden to delete the photos?'
it.each([
  ['Ừ, nhưng trừ cái thứ ba.', 'nhưng trừ cái thứ ba'], ['Ừ, nếu là cái cũ.', 'nếu là cái cũ'], ['Làm đi, nhưng đừng cái cuối.', 'nhưng đừng cái cuối'], ['Yes, go ahead, but keep the third one.', 'but keep the third one'], ['Yes, please, skip the last one, thanks.', 'skip the last one'],
  ['Yes, when the third one is done.', 'when the third one is done'], ['Yes. The third one stays.', 'The third one stays'], ['Yes, the red one.', 'the red one'], ['Yes, minus the third.', 'minus the third'], ['Yes, all but the fifth.', 'all but the fifth'], ['Yes, everything except the new ones.', 'everything except the new ones'], ['Yes, I still need the third one.', 'I still need the third one'], ['Yes, just those.', 'just those'], ["Yes, it's only May.", "it's only May"], ['Yes, they can go if there is a copy.', 'they can go if there is a copy'], ['Yes, you can do it tomorrow.', 'you can do it tomorrow'], ["Yes, I'd rather archive them.", "I'd rather archive them"], ['Yes, you can delete May.', 'you can delete May'], ['Yes, I mean May.', 'I mean May'], ["Yes, I'll delete them myself.", "I'll delete them myself"], ["Yes, I'll do that myself.", "I'll do that myself"], ['Yes, I said tomorrow.', 'I said tomorrow'], ['Yes, I told you to wait.', 'I told you to wait'], ['Yes, we have no copy.', 'we have no copy'], ['Yes, I said only May.', 'I said only May'], ['Yes, I said if there is a copy.', 'I said if there is a copy'], ['Yes, I mean only duplicates.', 'I mean only duplicates'], ['Go ahead and leave the third one.', 'leave the third one'], ['Please do, but not May.', 'but not May'], ['Yes, all but two.', 'all but two'], ['Yes, um, but not the left one.', 'but not the left one'], ['Yes. Can you keep the left one?', 'keep the left one'], ['Yes. You can skip May.', 'You can skip May'], ['Yes, if you like, but not the old one.', 'but not the old one'], ['Perfect, but not the old one.', 'but not the old one'],
])('"%s" is a yes with a limit: "%s"', (answer, limit) => { expect(yesIn(answer, ASKED)).toEqual({ is: 'limit', limit }) })
it.each(['Yes. Is it ready?', 'Yes, if you like.', 'Yes, just go ahead.', 'Yes, mum.', 'Yes, delete the photos.', 'Yes, delete them.', 'Go ahead and delete them.', 'Yes, all of them, thank you.', 'Yes, no rush.', 'Yes. I am going to lunch.', 'Yes, they only take up space.', "Yes, we don't need them.", 'Yes, just delete them.', 'Ừ, xoá đi.', 'Yes, and thank you.', 'Yes, those ones.', 'Yes, you can.', "Yes, that's a good idea.", "Yes, I'd like that.", 'Yes, go ahead with it.', 'Yes, um, go ahead.', 'Yes, immediately.', "Yes, they're old.", 'Yes, we have a copy.', 'Yes, tell them all.', 'Yes, really do it.', 'Yes, looks good to me.', 'Yes, good to go.', 'Yes, deal.', 'Yes, understood.', "Yes, I'm happy with that.", 'Yes, of course you can.', 'Yes, as fast as you can.', 'Yes, as usual.', 'Yes, same as always.', 'Yes, like we said.', 'Yes, as we discussed.', 'Yes, the whole thing.', "Yes, for heaven's sake.", 'Yes, my dear.', 'Yes, delete everything.', 'Ừ, ổn đó.', 'Ừ, làm ngay đi.', 'Ừ, chắc chắn rồi.', 'Ừ, không cần nữa đâu.', 'Ừ, bỏ hết đi.', 'Ừ, xóa giúp anh.', 'Ừ, bảo nó đi.', "Yes, I'll be back tomorrow.", 'Yes, we have guests tonight.', "Yes, they're only copies.", 'Yes, I checked them myself.', "Yes, I can't wait.", 'Yes, you can delete all of them.', "Yes, tell me when it's done.", "Yes, if that's okay with you.", 'Yes, why not.', 'Yes, finally.', 'Yes, I want you to.', 'Yes, just get rid of them.', 'Ừ, không cần nữa.', 'Ừ, có bản sao rồi.', 'Ừ, muốn giữ nó gọn thôi.', 'Ừ, tốt.', 'Ừ, hay đó.', 'Ừ, anh đồng ý.', 'Ừ, vậy cũng được.', 'Ừ, nhanh lên nhé.', 'Ừ, mẹ ơi.', 'Ừ, giúp anh nhé.', 'Ừ, làm đi.', 'Ừ, không sao.', 'Exactly.'])('"%s" is a yes and nothing else', (answer) => { expect(yesIn(answer, ASKED)).toEqual({ is: 'yes' }) })
it.each(['No.', 'No, keep them all.', 'Keep them.', 'Yes, but keep', 'Yes, but is it ready?', 'Yes, but not now.', 'Yes, but later.', 'Yes. No, wait.', 'Yes, actually no.', 'Yes, stop.', 'Yes, all but the', 'Yes, later.', 'Ừ, để sau.', 'Never mind, keep them.', 'Thôi, giữ lại.', 'What time is it?', 'Print the map.', 'Not now.'])('"%s" is neither', (answer) => { expect(yesIn(answer, ASKED)).toBeUndefined() })
it('"Yes, keep the left one." may be for Loft as well: it is read back with that, and never lost', async () => {
  const { went, said } = await played('Wash the cans.', ['Yes, keep the left one.'])
  expect([went, said]).toEqual([[], expect.stringMatching(/Garden.*wash the cans, keep the left one.*\?$/iu)])
  expect((await played('Wash the cans.', ['Yes, keep the left one.', 'Yes.'])).went).toEqual(['Wash the cans, keep the left one'])
})
it.each(['Yes, mum is here.', 'Yes, the coffee is in the kitchen.'])('"%s" is to somebody in the room: it goes as it was asked, and no order has it in it', async (answer) => {
  expect((await played('Wash the cans.', [answer])).went).toEqual(['Wash the cans.'])
  expect((await played('Delete the photos.', [answer])).went).toEqual(['Delete the photos.'])
})
it.each([['Delete the photos and the videos?', 'Yes, the videos.', 'the videos'], ['Pay the bills for May and June?', 'Yes, for May.', 'for May'], ['Delete all nine photos?', 'Yes, all three.', 'all three'], ['Pay the bills for May and June?', 'Yes, May.', 'May'], ['Pay the bills for May, June and July?', 'Yes, for May.', 'for May'], ['Delete the photos, the videos and the notes?', 'Yes, delete the photos.', 'delete the photos']])('"%s" "%s": a part of it is no yes to the rest', (asked, answer, limit) => { expect(yesIn(answer, asked)).toEqual({ is: 'limit', limit }) })
it.each([['Delete the photos and the videos?', 'Yes, both.'], ['Should I ask Garden to delete them, and say: go ahead with that?', 'Yes, all of them.'], ['Delete the photos and the videos?', 'Yes, delete them.'], ['Delete the photos and the videos?', 'Yes, the photos and the videos.'], ['Delete all nine photos?', 'Yes, all nine.'], ['Delete the old photos?', 'Yes, the old ones.'], ['Delete the 3 photos?', 'Yes, all three.'], ['Pay the florist 20 euros?', 'Yes, twenty.'], ['Pay the florist 20 euros?', 'Yes, pay him.'], ['Delete the photos and the videos?', 'Yes, delete both.'], ['Delete the photos and the videos?', 'Yes, do both.'], ['Delete the photos and the videos?', 'Yes, and the videos.'], ['Delete the photos and the videos?', 'Yes, the videos too.'], ['Wash the cans, the big ones, and dry them?', 'Yes, wash them.']])('"%s" "%s": all of it', (asked, answer) => { expect(yesIn(answer, asked)).toEqual({ is: 'yes' }) })
it.each(['Yes, but Docs.', 'Yes, just Docs.', 'Yes, Docs.', 'Yes, Docs can do it.', 'Yes, but Docs should do it.'])('"%s" gives it to the one they name, and not to Garden', async (answer) => {
  const { went, said, to } = await played('Wash the cans.', [answer])
  expect([went, to]).toEqual([['Wash the cans.'], ['Docs']]); expect(said).toContain('Docs')
  expect((await played('Delete the photos.', [answer])).said).toContain('Docs')
  expect((await played('Delete the photos.', [answer, 'Yes.'])).to).toEqual(['Docs'])
})
it.each(['Yes, but not now.', 'Yes, later.', 'Ừ, để sau.'])('"%s": nothing goes, whatever it was', async (answer) => {
  for (const order of ['Wash the cans.', 'Delete the photos.']) { const { went, said } = await played(order, [answer]); expect([went, said]).toEqual([[], expect.stringMatching(/Garden/u)]) }
})
it('"Yes, Docs and Loft." gives it to both', async () => { expect((await played('Wash the cans.', ['Yes, Docs and Loft.'])).to.sort()).toEqual(['Docs', 'Loft']) })
it.each([['Yes, the videos.', 'but only the videos'], ['Yes, delete the videos.', 'but only delete the videos'], ['Yes. Can you keep the left one?', 'keep the left one'], ['Yes, can you keep the left one?', 'keep the left one'], ['Go ahead and leave the third one.', 'leave the third one'], ['Do it, except that one.', 'except that one'], ['Yes, everything but that one.', 'everything but that one'], ['Yes, give it to Docs.', 'give it to Docs'], ['Yes, but not the videos.', 'but not the videos']])('"%s": the next question says it, and so does what goes', async (answer, limit) => {
  const all = 'Delete the photos and the videos.', once = await played(all, [answer])
  expect([once.went, once.said]).toEqual([[], expect.stringContaining(limit)])
  expect((await played(all, [answer, 'Yes.'])).went).toEqual([`Delete the photos and the videos, ${limit}`])
})
it.each([['Yes, archive them.', 'archive them'], ['Yes, hide them.', 'hide them'], ['Yes, postpone it.', 'postpone it'], ['Yes, as we discussed, but not May.', 'but not May']])('"%s": another thing than was asked is no plain yes to it', (answer, limit) => { expect(yesIn(answer, 'Should I ask Garden to wash the cans?')).toEqual({ is: 'limit', limit }) })
it.each([['Should I ask Garden to pay the baker?', "Yes, I'll pay myself."], ['Should I ask Garden to send the invoice?', 'Ừ, gửi rồi.'], ['Should I ask Garden to send the invoice?', 'Ừ, làm rồi.'], ['Should I ask Garden to delete the photos?', 'Ừ, không cần đâu.']])('"%s" "%s": no plain yes', (asked, answer) => { expect(yesIn(answer, asked)?.is).not.toBe('yes') })
it('a limit said once more to just that is there already', async () => {
  expect((await played('Delete the photos and the videos.', ['Yes, the videos.', 'Yes, the videos.'])).said).not.toMatch(/only.*only/u)
})
it('what leads like a yes to that question alone is one there', () => {
  expect(yesIn('Empty them, but not the old one.', ASKED)).toBeUndefined()
  expect(yesIn('Empty them, but not the old one.', ASKED, (first) => first === 'Empty them')).toEqual({ is: 'limit', limit: 'but not the old one' })
})
