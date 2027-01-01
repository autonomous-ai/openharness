/** How the model writes the one order that is left of an order and what they leave out of it, and how long that takes (oneOrder.ts). Made-up words only. `npx tsx src/chief/brain/testing/oneOrderScore.ts` */
import { errorKind } from '../../../lib/log.js'
import { redact } from '../../listen/redact.js'
import { accessOf } from '../door.js'
import { readOneOrder, type TwoInOne } from '../oneOrder.js'
import { prompt } from '../prompts.js'
import { reason } from '../reason.js'
import { rehearsalModel } from './rehearse.js'

const PAIRS: Array<[string, string]> = [
  ['publish the aquarium photo story with the videos', 'Yes, no videos.'], ['delete the harbor and garden drafts', 'Yes. Garden stays.'], ['delete the red, blue and green folders', 'Yes, but keep the blue one.'], ['publish the spring menu with the prices', 'Yes, without the prices.'],
  ['delete the May and June receipts', 'Yes. The June ones stay.'], ['send the newsletter to the members and the press', 'Yes, not the press.'], ['pay the printer bill and the cleaner bill', 'Yes, not the cleaner bill.'], ['delete the old logs and the test photos', 'Yes, leave the photos.'],
  ['publish the recipe page and the contact page on Friday', 'Ok, but not the contact page.'], ['delete the 12 lamp drafts and the 3 chair drafts', 'Yes. The chair drafts stay.'], ['give Mona access to the calendar and the budget', 'Yes, no budget.'], ['publish the boat trip post with the map and the phone number', 'Sure, no phone number.'],
  ['remove the winter and summer banners from the shop page', 'Yes, keep the summer banner.'], ['email the price list and the photos to the florist', 'Yes, no photos.'], ['delete the backups from March and April', 'Yes. April stays.'], ['publish the choir video with the names of the children', 'Yes, but no names.'],
  ['xóa bản nháp Mực và bản nháp Sóng', 'Ừ, giữ bản nháp Sóng.'], ['đăng bài hồ cá kèm video', 'Ừ, không kèm video.'], ['xóa ảnh tháng Năm và ảnh tháng Sáu', 'Ừ, ảnh tháng Sáu thì để lại.'], ['gửi thực đơn và bảng giá cho khách', 'Ừ, không gửi bảng giá.'],
]
const ROUNDS = 2, BESIDE = 4
async function main(): Promise<void> {
  const model = await rehearsalModel(), access = accessOf(model, 'talk'), left: TwoInOne[] = Array.from({ length: ROUNDS }, () => PAIRS.map(([order, said]) => ({ order, said }))).flat(), took: number[] = []
  const all = left.length; let held = 0
  await Promise.all(Array.from({ length: BESIDE }, async () => {
    for (let one = left.shift(); one; one = left.shift()) {
      const since = Date.now(), wrote = await reason({ system: prompt('one-order'), text: redact(`The order: "${one.order}"\nThey said: "${one.said}"`), access, thinking: 0, maxTokens: 80, timeoutMs: 8_000, theirs: true }).then(({ text }) => text, (error: unknown) => `FAILED ${errorKind(error)}`)
      const ms = Date.now() - since, holds = readOneOrder(wrote, one) !== undefined
      took.push(ms); if (holds) held++
      console.log(`${holds ? 'holds' : 'ASKED'} ${ms} ms  "${one.order}" + "${one.said}" -> ${wrote}`)
    }
  }))
  took.sort((a, b) => a - b)
  console.log(`${held} of ${all} hold. ${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.9)]} at nine in ten, ${took.at(-1)} the longest. ${all} calls.`)
}
if (process.argv[1] && /[\\/]oneOrderScore\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
