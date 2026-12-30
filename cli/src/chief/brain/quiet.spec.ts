import { expect, it } from 'vitest'
import { hushSaid, quietWish } from './quiet.js'

const now = new Date(2026, 11, 30, 15, 26).getTime(), HOUR = 60
const minutes = (heard: string): number | undefined => { const wish = quietWish(heard, now); return wish && Math.round((wish.until - now) / 60_000) }

it.each<[string, number]>([
  ['Please stay quiet for the next hour. I have a client here.', HOUR], ['Chief, be quiet for twenty minutes.', 20], ['Can you stay silent for half an hour?', 30], ['Could you please not talk for an hour?', HOUR],
  ["Don't say anything for the next two hours.", 120], ['Not a word until four.', 34], ["Don't speak, somebody is here.", HOUR], ['Do not disturb me for the next 40 minutes', 40], ['Quiet please, there is a customer with me.', HOUR],
  ['I need some quiet for an hour.', HOUR], ['Give me an hour of silence.', HOUR], ['Okay, no talking for a while.', HOUR], ['Keep quiet while I am in this call.', HOUR], ['Hold your tongue for ten minutes', 10],
  ['I have a client here.', HOUR], ["I'm not alone right now.", HOUR], ['There is somebody in the room.', HOUR], ['My boss just walked in.', HOUR], ['We have guests here.', HOUR], ['Someone is sitting next to me.', HOUR], ["Not in front of the client.", HOUR],
  ['Giữ im lặng một tiếng nhé, đang có khách.', HOUR], ['Đừng nói gì trong một tiếng tới.', HOUR], ['Em im lặng giúp anh nửa tiếng.', 30], ['Yên lặng 20 phút đi.', 20], ['Đang có khách ở đây.', HOUR], ['Có người ngồi cạnh anh.', HOUR], ['Đừng làm phiền anh trong 40 phút.', 40], ['Anh đang tiếp khách.', HOUR], ['Đừng lên tiếng, sếp đang ở đây.', HOUR],
])('"%s" wants quiet, for %d minutes', (heard, lasts) => { expect(minutes(heard)).toBe(lasts) })

it.each(['Tell Docs to be quiet for an hour.', 'The room video is too quiet.', 'Make the second page quiet.', "Don't say anything about the price on the page.", "Don't tell Docs anything.", 'Is anybody here?', 'Is there a client here?', 'The client is happy.', 'I have a client.', 'There is a mistake here.',
  'A customer wants a refund.', 'How do I make you quiet?', 'Why are you so quiet?', 'Keep the door quiet.', 'I have a question here.', "Don't talk to Docs.", 'Is it quiet today?', 'The boss is happy with the page here.', 'Khách hàng muốn hoàn tiền.', 'Có khách không?', 'Bảo Docs im lặng đi.', 'Có người mua chưa?', 'Trang này im lặng quá.', 'Wait an hour.', 'Someone is here to fix the page of Docs, tell him yes'])('"%s" wants none', (heard) => { expect(minutes(heard)).toBeUndefined() })

it('says for how long, and nothing else', () => {
  const said = (ms: number): string[] => (['en', 'vi'] as const).map((tongue) => hushSaid(now + ms * 60_000, now, tongue))
  expect(said(60)).toEqual(['Quiet for an hour.', 'Im lặng trong một tiếng.'])
  expect(said(20)).toEqual(['Quiet for 20 minutes.', 'Im lặng trong 20 phút.'])
  expect(said(120)).toEqual(['Quiet for 2 hours.', 'Im lặng trong 2 tiếng.'])
})
