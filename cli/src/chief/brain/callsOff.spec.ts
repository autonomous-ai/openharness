/** Which order they call off before it went, by code alone. Made-up words only. */
import { expect, it } from 'vitest'
import { callsOff } from './callsOff.js'
import { FakeReader } from './testing/fakes.js'

const reader = new FakeReader(), [site, garden, docs] = ['Site', 'Garden', 'Docs'].map((name) => reader.add(name).id) as [string, string, string]
const names: Record<string, string> = { [site]: 'Site', [garden]: 'Garden', [docs]: 'Docs' }
const SITE = { agent: site, words: 'Tell Site to draft a lunch invitation.' }, GARDEN = { agent: garden, words: 'Tell Garden to water the roses.' }
const off = (heard: string, waiting = [SITE, GARDEN]): string | undefined => {
  const its = callsOff(heard, waiting, [site, garden], reader.agents())
  return its && (its.agents.map((id) => names[id]).sort().join(' ') || 'which')
}

it.each([
  'Cancel the Garden one.', 'Actually, not Garden.', 'Not Garden.', 'Cancel the order to Garden, please.', "Don't tell Garden.", "Wait, don't send it to Garden.", 'No, drop the one for Garden.',
  'Never mind Garden.', 'Forget about the Garden one.', 'Skip Garden.', 'Leave Garden out.', 'Can you cancel the Garden one?', 'Cancel the second one.', 'Cancel the last one.', 'Forget the roses.',
  'No need to tell Garden.', 'Stop the Garden one.', 'Hold off on Garden.', "Don't tell Garden to water the roses.", 'The Garden one, forget it.', "Cancel the Garden one, it's raining.", 'Actually, scratch Garden.',
  'Khoan, đừng gửi cho Garden.', 'Thôi, bỏ cái cho Garden.', 'Hủy cái cho Garden đi.', 'Huỷ lệnh cho Garden nhé.', 'Đừng nhắn Garden nữa.', 'Không phải Garden.', 'Thôi không gửi cho Garden nữa.', 'Khỏi nhắn Garden.',
  'Không cần bảo Garden đâu.', 'Cái cho Garden thì thôi.', 'Bỏ cái thứ hai đi.', 'Khoan đừng gửi cho Garden.', 'À, bỏ Garden nhé.', 'Dừng cái của Garden lại.',
])('"%s" is of Garden, and Site goes on', (heard) => { expect(off(heard)).toBe('Garden') })

it.each(['Forget it.', 'Cancel that.', 'Never mind.', 'Stop.', 'No, stop.', "Don't send it.", 'Scratch that.', 'Thôi.', 'Thôi, bỏ đi.', 'Hủy đi.', 'Đừng gửi nữa.', 'Khoan, đừng gửi.', 'Cancel the garden party.', 'Forget about the meeting.'])('"%s" may be of either: code does not guess', (heard) => {
  expect(off(heard)).toBe('which')
})
it.each(['Forget it.', 'Cancel that.', 'Never mind.', 'Stop.', "Don't send it.", 'Thôi, bỏ đi.', 'Đừng gửi nữa.', 'Cancel the last one.'])('"%s" is of the one that waits, where the other went', (heard) => {
  expect(off(heard, [GARDEN])).toBe('Garden')
})
it.each(['Cancel both.', 'Forget all of it.', 'Cancel them.', 'Cancel everything.', 'Never mind both.', 'Cancel Site and Garden.', 'Bỏ cả hai đi.', 'Hủy hết đi.', 'Hủy tất cả.'])('"%s" is of both', (heard) => { expect(off(heard)).toBe('Garden Site') })

it.each([
  'Thanks.', 'Okay.', 'How is Garden doing?', 'How is Site doing?', 'Actually, make it the tulips.', 'And tell Docs to wait.', 'Tell Garden to stop at six.', 'Did you cancel the Garden one?', 'Should I cancel the Garden one?',
  "Don't cancel the Garden one.", 'Not before six.', 'But not before six.', 'Wait.', 'No.', 'Garden is great.', 'I am not in the garden.', 'Never tell Docs.', "Don't tell Docs.", 'Cancel the Docs one.', 'Why not Garden?',
  'Cảm ơn.', 'Garden sao rồi?', 'Đừng hủy cái cho Garden.', 'Khoan hủy cái cho Garden.', 'Khoan đã.', 'Nhắn Garden dừng lúc sáu giờ.', 'Không gửi cho Garden à?', 'Đổi thành hoa tulip đi.',
])('"%s" calls off neither', (heard) => { expect(off(heard)).toBeUndefined() })

it.each(['Cancel the Site one.', 'Not Site.', 'Bỏ cái cho Site đi.', 'Cancel the first one.'])('"%s" is of what went: what waits is left alone', (heard) => { expect(off(heard, [GARDEN])).toBeUndefined() })

it.each([
  ['Cancel the Garden one. How is Site doing?', 'How is Site doing?'],
  ['Cancel the Garden one and tell Docs to wait.', 'and tell Docs to wait.'],
  ['Not Garden, Docs.', 'Docs.'],
  ["Cancel the Garden one, it's raining.", ''],
  ['Forget it, thanks.', ''],
])('of "%s" the rest is "%s"', (heard, rest) => { expect(callsOff(heard, [GARDEN], [site, garden], reader.agents())).toMatchObject({ agents: [garden], rest }) })

/** Waiting in this order, each with its own words. */
const among = (names: string[], orders: Array<[string, string]>, heard: string): string | undefined => {
  const read = new FakeReader(), ids = new Map(names.map((name) => [name, read.add(name).id])), whose = new Map([...ids].map(([name, id]) => [id, name]))
  const its = callsOff(heard, orders.map(([name, words]) => ({ agent: ids.get(name)!, words })), orders.map(([name]) => ids.get(name)!), read.agents())
  return its && (its.agents.map((id) => whose.get(id)).sort().join(' ') || 'which')
}

// As people speak, and as a recognizer writes them.
it.each([
  'no wait cancel that garden one', "don't bother Garden with that", "no don't send that to garden", "Let's not send the Garden one.", "You don't need to tell Garden.", 'Take back the Garden one.', 'Delete the Garden one.',
  'Can you not send the Garden one?', "Hold up, don't send Garden anything.", 'Cancel the Garden one, will you?', 'Cancel the Garden one because it rains.', "Don't tell Garden until I say so.", "Don't water the roses.",
  'khoan đừng gửi cho garden nữa', 'thôi khỏi garden', 'Khoan đã, đừng gửi cho Garden vội.', 'Hủy giùm anh cái cho Garden.', 'Cái cho Garden đừng gửi nữa.', 'Cái Garden bỏ đi.', 'Anh không muốn gửi cho Garden nữa.', 'Khoan gửi cho Garden nhé.',
  'Cancel the Garden one but not Site.', 'Cancel the Garden one, not Site.', 'Cancel everything but Site.', 'Hủy hết trừ Site.', 'Hủy cái cho Garden, giữ Site.',
])('"%s" is of Garden alone', (heard) => { expect(off(heard)).toBe('Garden') })
it.each(['cancel cancel', 'stop stop stop', 'thôi khỏi', 'hủy hủy', 'Take that back.', 'Hủy cái vừa rồi đi.', 'Anh đổi ý rồi.', 'Cancel Site, no, Garden.', 'Cancel Site, I mean Garden.'])('"%s" may be of either', (heard) => { expect(off(heard)).toBe('which') })

// A new order, a limit, a correction, or said to an agent: they are heard with what they said before, and nothing is called off.
it.each([
  'Tell Garden to cancel the party.', 'Tell Garden not to water the lilies.', 'Tell Garden: cancel that.', 'Garden, cancel the party.', 'Stop at six.', "Don't tell Garden before six.", "Don't send it before noon.", 'Cancel the Garden one if it rains.',
  'Drop the price to five.', 'Skip the intro.', 'Skip the first line.', 'Hold the roses for Friday.', 'Pull the numbers first.', "Don't give it too much water.", "Don't do it twice.", "Don't tell anyone.", 'Cancel my meeting at three.', 'Actually, not before noon.',
  'Never mind the roses, do the tulips.', 'I changed my mind, make it tulips.', 'Not just Garden.', 'Not only Garden, Docs too.',
  'Bỏ thêm muối.', 'Quên mất, thêm muối nữa.', 'Dừng lúc sáu giờ.', 'Đừng gửi cho Garden trước sáu giờ.', 'Không cần vội.', 'Khỏi thêm đường.', 'Đổi ý rồi, lấy hoa cúc.', 'Bảo Garden thôi.', 'Gửi cho Garden thôi.', 'Khoan, gửi cho Garden đi.',
])('"%s" calls off nothing', (heard) => { expect(off(heard)).toBeUndefined(); expect(off(heard, [GARDEN])).toBeUndefined() })

it.each([
  ['Cancel the Garden one.', 'Garden'], ['Cancel the Garden Shop one.', 'Garden Shop'], ['Not Garden.', 'Garden'], ['Bỏ cái cho Garden Shop.', 'Garden Shop'],
])('two of near names: "%s" is of %s', (heard, whom) => { expect(among(['Garden', 'Garden Shop'], [['Garden', 'Tell Garden to water the roses.'], ['Garden Shop', 'Tell Garden Shop to list the pots.']], heard)).toBe(whom) })
it.each([
  ['Cancel the Design one.', 'Design'], ['Not research, just a quick look.', undefined], ['Skip the design part.', undefined], ['Stop the research at noon.', undefined], ['Not by design.', undefined],
])('names that are plain words: "%s" is of %s', (heard, whom) => { expect(among(['Research', 'Design'], [['Research', 'Tell Research to look up vases.'], ['Design', 'Tell Design to draw a label.']], heard)).toBe(whom) })
it('the Garden one may be the one that Site is told of Garden, and is never that where Garden has its own', () => {
  const ASKS: [string, string] = ['Site', 'Tell Site to ask Garden for the numbers.']
  expect(among(['Site', 'Garden', 'Docs'], [ASKS, ['Docs', 'Tell Docs to wait.']], 'Cancel the Garden one.')).toBe('Site')
  expect(among(['Site', 'Garden', 'Docs'], [ASKS, ['Garden', 'Tell Garden to water the roses.']], 'Cancel the Garden one.')).toBe('Garden')
})
it('what they want in its place is not lost', () => {
  expect(callsOff('Cancel that, plant tulips instead.', [GARDEN], [garden], reader.agents())).toMatchObject({ agents: [garden], rest: 'plant tulips instead.' })
})
