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
