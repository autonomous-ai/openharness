/** Both servers of the talk refuse for a minute: they hear that at once, of an order that it is not sent, and the next time in a few words. Made-up words only (2027-01-01). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { STANDBY } from '../standby.js'
import { usedUpSaid } from '../usedUp.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { SessionFailed, type Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, docs: ChiefAgent, asked: number, voices: number, isOut: boolean, isLimited: boolean, until: number | undefined, isTheirs: boolean
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const bare = (text: string): string => text.replace(/\[\w+\] /g, '')
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  if (last?.ends) { talk.line({ over: 'end' }); await pass(100); talk.line({ touch: 'talk' }) }
  await pass(500)
  talk.line({ heard: { id: `v${++voices}`, text } }); await pass(1_000)
  return devices.clips.slice(from).map((clip) => bare(clip.text)).join(' ')
}
const start = async (): Promise<void> => {
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices()
  reader.add('Site'); docs = reader.add('Docs')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const session: Session = { close: async () => {}, ask: async () => { asked++; throw new SessionFailed('model', true) } }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, isTheirs, isOut: () => isOut, checkOut: async () => isOut, isLimited: () => isLimited })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' }); await pass(50)
}
beforeEach(async () => { vi.useFakeTimers({ now: new Date(2026, 11, 29, 15, 0) }); asked = voices = 0; isOut = isTheirs = false; isLimited = true; until = undefined; await start() })
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })

describe.each([
  ['English', { order: 'Tell Docs to use the short title.', another: 'Tell Site to use the blue button.', question: 'What is Chief for?', unsent: "That is not sent. I can't think right now.", unsentToo: 'That is not sent either.', down: "I can't think right now. Ask me again in a minute.", still: "I still can't think." }],
  ['Vietnamese', { order: 'Bảo Docs dùng tiêu đề ngắn đi.', another: 'Bảo Site dùng nút màu xanh đi.', question: 'Chief để làm gì vậy?', unsent: 'Chưa gửi được. Giờ chưa nghĩ được gì.', unsentToo: 'Câu này cũng chưa gửi được.', down: 'Giờ chưa trả lời được. Một phút nữa hỏi lại nhé.', still: 'Vẫn chưa trả lời được.' }],
] as const)('in %s', (_, its) => {
  it('an order is told as not sent, and the next one in a few words', async () => {
    expect([await say(its.order), await say(its.another), await say(its.order)]).toEqual([its.unsent, its.unsentToo, its.unsentToo])
    expect(devices.sends).toEqual([])
  })
  it('a question too, in whatever order the two come', async () => {
    // Nothing was unsent before that order, so nothing is "either": it would be heard of one that had gone.
    expect([await say(its.question), await say(its.question), await say(its.order), await say(its.question), await say(its.another)]).toEqual([its.down, its.still, its.unsent, its.still, its.unsentToo])
  })
  it('each of these is kept as a sound', () => {
    expect(STANDBY[_ === 'English' ? 'en' : 'vi'].map(bare)).toEqual(expect.arrayContaining([its.unsent, its.unsentToo, its.down, its.still]))
  })
})

it('the model is not asked anew for one that was refused: the door has tried both', async () => {
  await say('What is Chief for?')
  expect(asked).toBe(1)
})
it('is told whole again after a while, and after something else was said', async () => {
  await say('What is Chief for?')
  await pass(6 * 60_000); talk.line({ touch: 'talk' })
  expect(await say('What is Chief for?')).toContain('Ask me again in a minute.')
  expect(await say('Thank you.')).not.toMatch(/think/)
  expect(await say('What is Chief for?')).toContain('Ask me again in a minute.')
})
// "Say it again, and I will send it." was promised while nothing could go yet: said again, it was "That is not sent." anew.
it.each([['limited', (is: boolean) => { isLimited = is }], ['out', (is: boolean) => { isOut = is }]])('promises to send what is said again only once it can: %s', async (_, set) => {
  isLimited = false; set(true)
  await say('Tell Site to use the blue button.')
  expect(await say('What did you tell Site?')).toBe('That did not go to Site.')
  set(false); talk.line({ touch: 'talk' })
  expect(await say('What did you tell Site?')).toBe('That did not go to Site. Say it again, and I will send it.')
})
it('of two that did not go tells of the one they ask about', async () => {
  await say('Tell Site to use the blue button.'); await say('Tell Docs to use the short title.')
  expect([await say('What did you tell Site?'), await say('What did you tell Docs?')]).toEqual(['That did not go to Site.', 'That did not go to Docs.'])
})
it('Chief knows that it did not go, asked what it sent', async () => {
  await say('Tell Site to use the blue button.')
  expect(await say('What did you tell Site?')).toMatch(/did not go/)
  await say('Tell Docs to use the short title.'); await say('Tell Site to use the red button.')
  expect(await say('What did you tell Site?')).toMatch(/did not go/)
})
it('with no limit it is as it was: an order is asked for again', async () => {
  isLimited = false
  expect(await say('Tell Docs to use the short title.')).toMatch(/I didn't send .* Could you say the whole message again\?$/)
})
it('a model of their own is told of in its own words', async () => {
  await talk.close(); decisions.stop(); isTheirs = true; await start()
  expect(await say('What is Chief for?')).toContain("I can't use your Talk model right now.")
})
it('where the day is used up they hear the hour once, also right after a busy minute, and then few words', async () => {
  await say('What is Chief for?')
  isOut = true; until = Date.now() + 12 * 3_600_000; talk.model(true, until)
  const day = bare(usedUpSaid('en', { until, isUnsent: true }))
  expect([await say('Tell Docs to use the short title.'), await say('Tell Site to use the blue button.')]).toEqual([day, 'That is not sent either.'])
  expect(docs).toBeDefined()
})
