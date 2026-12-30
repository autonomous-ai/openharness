/** Which words are a yes with the agent's name, and which only have both in them. */
import { expect, it } from 'vitest'
import { answerByName, isBareAnswer, nameCue, needsName, takeByName } from './byName.js'
import { FakeReader } from './testing/fakes.js'
import { isNo, isYes } from './heard.js'

const reader = new FakeReader(), [shop, docs, harbor] = ['Shop', 'Docs', 'Harbor'].map((name) => reader.add(name).id) as [string, string, string]
const by = (heard: string, ...whom: string[]): string | undefined => { const one = answerByName(heard, whom, reader.agents()); return one === undefined ? undefined : isNo(one) ? 'no' : isYes(one) ? 'yes' : one }

it.each(['Yes, Shop.', 'yes shop', 'Yeah, Shop.', 'Shop, yes.', 'Tell Shop yes.', 'Please tell Shop yes.', 'Okay, Shop.', 'Yes. Shop.', 'Yes, the Shop.', 'Yes please, Shop.', 'Ừ, Shop.', 'Ừ Shop nhé.', 'Shop, ừ.', 'Bảo Shop ừ.', 'Nói với Shop có.', 'Được, Shop.'])('"%s" is a yes', (heard) => {
  expect(by(heard, shop)).toBe('yes')
})
it.each(['No, Shop.', 'Tell Shop no.', 'Không, Shop.', 'Shop, no.', 'Bảo Shop không.'])('"%s" is a no', (heard) => { expect(by(heard, shop)).toBe('no') })
it.each([
  'Yes, Shop is open till six.', "Shop? Yeah, I'll call them.", 'Yes, the shop closes at ten.', 'Shop?', 'Shop.', 'Yes.', 'Yeah, I went to the shop.', 'Yes, Docs.', 'Did you say yes to Shop?', 'Yes, Shop?', 'No, Shop is closed on Mondays.',
  'Yes, shop there if you like.', 'Yes, Shop and Docs.', 'Ừ, Shop mở cửa tới sáu giờ.', 'Shop à? Ừ, để gọi cho.', "Yes. Shop wasn't there.", 'Say yes to the shop on Monday.',
])('"%s" is none', (heard) => { expect(by(heard, shop)).toBeUndefined() })
it('a yes for two has both their names, and for more all of them', () => {
  expect([by('Yes, Shop and Docs.', shop, docs), by('Yes, Shop.', shop, docs), by('Yes, all of them.', shop, docs, harbor), by('Ừ, tất cả.', shop, docs, harbor), by('Yes.', shop, docs, harbor)]).toEqual(['yes', undefined, 'yes', 'yes', undefined])
})

it.each(['Yes.', 'Yeah.', 'Sure.', 'Okay.', 'Go ahead.', 'Mm-hm.', 'No.', 'Ừ.', 'Được luôn.', 'Chốt vậy.', 'Không.', 'Thôi.', 'Yes, yes, yes, it is.', 'Yes, mum.', "No, that's mine."])('"%s" needs the name', (heard) => {
  expect(needsName(heard, 'The poster is ready. Print it? Print it now Wait with it', reader.agents())).toBe(true)
})
it.each(['Print it.', 'Yes, print it.', 'Tell Shop to print it.', 'The short one.', 'Friday.', 'Wait with it.', 'In đi.'])('"%s" does not', (heard) => {
  expect(needsName(heard, 'The poster is ready. Print it? Print it now Wait with it', reader.agents())).toBe(false)
  expect(isBareAnswer(heard)).toBe(false)
})

it('the cue names whom it is for', () => {
  expect([nameCue(['Shop'], 'en'), nameCue(['Shop'], 'vi'), nameCue(['Shop', 'Docs'], 'en'), nameCue(['Shop', 'Docs', 'Harbor'], 'en')])
    .toEqual(['To confirm, say “yes, Shop.”', 'Để xác nhận, nói “ừ, Shop”.', 'To confirm, say “yes, Shop and Docs.”', 'To confirm, say “yes, all of them.”'])
})
const cue = (over?: number) => ({ whom: [shop], text: 'Should I ask Shop to print it?', hasCue: true, ...(over !== undefined && { over }) })
it("Chief's own cue, heard back, is no yes, whatever of it the microphone caught", () => {
  for (const said of ['Yes, Shop.', 'yes shop']) expect([takeByName(said, 1_000, cue(), reader.agents()), takeByName(said, 1_200, cue(1_000), reader.agents())]).toEqual([{ isEcho: true }, { isEcho: true }])
  expect(takeByName('To confirm, say yes, Shop.', 1_100, cue(1_000), reader.agents()) ?? {}).not.toHaveProperty('heard')
})
it.each([[600, { heard: 'Yes.' }], [8_500, { heard: 'Yes.' }], [9_500, { heard: 'Yes.', needsName: true, isLate: true }]])('the name counts for that question alone: %i ms after it', (after, taken) => {
  expect(takeByName('Yes, Shop.', 1_000 + after, { ...cue(1_000), hasCue: false }, reader.agents())).toEqual(taken)
})
it('once it was asked for it counts however late, but for what is private', () => {
  expect(takeByName('Yes, Shop.', 30_000, cue(1_000), reader.agents())).toEqual({ heard: 'Yes.' })
  expect(takeByName('Yes, Shop.', 30_000, { ...cue(1_000), isToRead: true }, reader.agents())).toMatchObject({ needsName: true })
})
it('and behind a question with no cue in it, also where they come in early', () => {
  expect(takeByName('Yes, Shop.', 1_000, { ...cue(), hasCue: false }, reader.agents())).toEqual({ heard: 'Yes.' })
})
