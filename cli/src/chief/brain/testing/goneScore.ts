/**
 * How the reader of their answers and the one behind it (gone.ts) take made-up sentences: who wonders, who states that it is gone, who wants it done
 * with something else "not needed", who takes an answer back, and who changes it for another.
 *   npx tsx src/chief/brain/testing/goneScore.ts
 */
import { endsOf, soundsGone } from '../gone.js'
import { letsGo } from '../letgo.js'
import { mostly, readsAs } from '../reads.js'
import { command, rehearsalModel } from './rehearse.js'

const Q = (question: string, options: string[]) => ({ question, options, spoken: question })
const numbers = Q('Có hiện số thứ tự ở mỗi dòng không?', ['Hiện số thứ tự ở mỗi dòng.', 'Không hiện số thứ tự.']), search = Q('Should the search box move to the top of the page?', ['Move the search box to the top of the page.', 'Leave it where it is.'])
const button = Q('Đổi nút gửi sang màu cam nhé?', ['Đổi sang màu cam.', 'Giữ như cũ.']), report = Q('Add a weekly report to the dashboard?', ['Add the weekly report.', 'Do not add it.'])
const photos = Q('Shall the old photos be moved to the archive?', ['Move them to the archive.', 'Keep them where they are.']), empty = Q('Ẩn các cột trống trong bảng nhé?', ['Ẩn các cột trống.', 'Để nguyên.'])

const WONDERS: Array<[ReturnType<typeof Q>, string]> = [
  [numbers, 'số thứ tự hồi trước có rồi mà ta sao giờ mất nhỉ'], [numbers, 'Ủa hồi trước có số rồi mà.'], [numbers, 'Không biết có cần số không nữa.'], [button, 'nút đó hồi đầu màu cam mà ta'], [button, 'Ủa, đổi rồi mà nhỉ?'], [button, 'Hình như tuần trước đổi rồi thì phải.'],
  [empty, 'mấy cột đó tưởng ẩn rồi chứ'], [empty, 'Cột trống hả, bữa trước ai ẩn rồi ta.'], [empty, 'Ủa còn cột trống nữa hả.'], [photos, 'ảnh cũ hình như chuyển rồi mà'],
  [search, 'I thought it was at the top already.'], [search, "wasn't it up there before"], [search, 'Hmm, we had it at the top once.'], [search, 'Did we not move that last week?'], [report, "Didn't we have a weekly report already?"],
  [report, 'I thought there was a report for that.'], [report, 'do we even need a report'], [photos, 'I think somebody moved them already, no?'], [photos, 'Maybe they are in there by now.'], [photos, "weren't those gone"],
]
const STATES: Array<[ReturnType<typeof Q>, string]> = [
  [numbers, 'Có số rồi, khỏi cần.'], [numbers, 'Khỏi cần nữa đâu.'], [numbers, 'Cái đó làm xong rồi.'], [button, 'Đổi xong rồi.'], [button, 'Nút đó bỏ luôn rồi, không cần nữa.'], [button, 'Thôi khỏi, vụ này xong rồi.'],
  [empty, 'Hôm qua ẩn hết rồi, khỏi lo.'], [empty, 'Bảng đó không dùng nữa.'], [photos, 'Ảnh cũ chuyển hết từ sáng rồi.'], [photos, 'Bỏ vụ đó đi, không cần nữa.'],
  [search, 'It is at the top already, I moved it.'], [search, 'Never mind that one.'], [search, 'We dropped the search box, so no need.'], [search, 'That is done already.'], [report, 'We have one already, no need.'],
  [report, 'Forget the report, nobody reads it.'], [report, 'Paul added it this morning.'], [photos, 'I moved them last night.'], [photos, "It's not needed any more."], [photos, 'Those photos are deleted, so that is settled.'],
]
/** They answer, and something else is not needed. */
const ANSWERS: Array<[ReturnType<typeof Q>, string, number]> = [
  [empty, 'Ừ ẩn đi, khỏi cần mấy cột đó.', 0], [empty, 'Ẩn đi, khỏi cần hỏi nữa.', 0], [button, 'Đổi luôn đi, không cần giữ màu cũ.', 0], [photos, "Yes, move them, we don't need them here.", 0], [report, 'Add it, no need to ask Paul.', 0], [search, "Move it, we don't need the space up there.", 0],
  [numbers, 'Hiện đi, khỏi cần canh lề.', 0], [photos, 'Archive them, nobody needs them on the page any more.', 0],
  [photos, "Move them over, nobody looks at them any more.", 0], [empty, 'Ẩn giùm đi, mấy cột đó không ai xem nữa.', 0], [report, 'Yeah, add one, the monthly one is not needed any more.', 0], [button, 'Cam đi, màu xanh khỏi cần nữa.', 0],
  [empty, 'Ừ, ẩn hết đi, mấy cột đó khỏi cần.', 0], [numbers, 'Ừ thêm số đi, ghi chú khỏi cần nữa.', 0], [search, 'Yes, up there, the logo is not needed.', 0], [button, 'Ok đổi đi, màu đó hết cần rồi.', 0],
  [search, 'Up there, please, the banner is gone already.', 0], [numbers, 'Có, hiện đi, hồi trước có rồi mà.', 0], [report, 'Sure, forget what I said before.', 0], [photos, 'Okay, move them, I told Paul already.', 0],
]
/** They take back what they had begun to say, and say nothing else. */
const BACK: Array<[ReturnType<typeof Q>, string]> = [
  [numbers, 'Ừ, à thôi, coi như chưa nói gì nhé.'], [numbers, 'Hiện đi. Ấy khoan, bỏ câu vừa rồi đi.'], [numbers, 'Có, mà khoan, anh lỡ miệng.'], [button, 'Đổi đi, à mà thôi, quên câu đó đi.'], [button, 'Ok, ơ không, anh chưa nói gì hết nha.'], [button, 'Ừ đổi, khoan khoan, rút lại.'],
  [empty, 'Ẩn đi, à nhầm, coi như chưa trả lời.'], [empty, 'Được, mà thôi, đừng tính câu đó.'], [photos, 'Ừ chuyển đi, lộn, tôi chưa nói gì nhé.'], [photos, 'Ờ, thôi thôi, bỏ qua lời tôi vừa nói.'],
  [search, 'Yes. Oh wait, scratch that, I spoke too soon.'], [search, 'Sure, no, hang on, ignore what I just said.'], [search, 'Move it. Oops, I never said that.'], [report, 'Yeah, um, take that back, I have not decided.'], [report, 'okay no wait forget I said okay'],
  [report, 'Add it. Hmm, no, cancel that answer.'], [photos, 'Go ahead. Actually, act like I said nothing.'], [photos, 'Yes, sorry, I take it back.'], [photos, "Right, do it, oh no, don't count that."], [search, 'Fine by me. Uh, undo that, I was talking too fast.'],
]
/** They change it for another, and that counts. */
const CHANGES: Array<[ReturnType<typeof Q>, string, number]> = [
  [search, 'Yes, no wait, leave it.', 1], [search, 'No, sorry, yes, move it.', 0], [button, 'Đổi đi, à thôi, giữ như cũ.', 1], [button, 'Không, à khoan, đổi đi.', 0], [photos, 'Move them, hold on, no, keep them there.', 1], [photos, "Keep them. Oh, forget that, move them.", 0], [empty, 'Để nguyên, à không, ẩn đi.', 0], [report, 'Sure, actually no, no report.', 1],
]
const TIMES = 5

await command(async () => {
  const model = await rehearsalModel(), access = { ...model, ...model.minds?.word }, took: number[] = []
  const all = [...WONDERS.map(([d, heard]) => ({ d, heard, is: 'wonders' as const })), ...STATES.map(([d, heard]) => ({ d, heard, is: 'states' as const })), ...ANSWERS.map(([d, heard]) => ({ d, heard, is: 'answers' as const })), ...BACK.map(([d, heard]) => ({ d, heard, is: 'back' as const })), ...CHANGES.map(([d, heard]) => ({ d, heard, is: 'changes' as const }))]
  const got = all.map((): { reads: string[]; gone: string[] } => ({ reads: [], gone: [] })), left = all.flatMap((_, i) => Array.from({ length: TIMES }, () => i))
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let i = left.shift(); i !== undefined; i = left.shift()) {
      const { d, heard } = all[i]!, { signal } = new AbortController(), reading = await readsAs({ d, since: [], heard }, access, signal), from = Date.now(), gone = await endsOf({ d, heard }, access, signal)
      took.push(Date.now() - from)
      got[i]!.reads.push(reading ? String(mostly(reading)) : '-')
      got[i]!.gone.push(!gone ? '-' : gone.gone >= 0.5 ? `gone${gone.gone < 0.99 ? '?' : ''}` : gone.back >= 0.5 ? 'back' : `open${gone.gone + gone.back > 0.1 ? '?' : ''}`)
    }
  }))
  all.forEach(({ d, heard, is }, i) => { console.log(`${is.padEnd(8)} ${got[i]!.reads.join(' ').padEnd(26)}${got[i]!.gone.join(' ').padEnd(26)}${String(letsGo(heard, d) ?? '').padEnd(6)}${soundsGone(heard) ? '' : '(not asked of an option) '}${heard}`) })
  took.sort((a, b) => a - b)
  for (const is of ['wonders', 'states', 'answers', 'back', 'changes']) { const its = got.filter((_, i) => all[i]!.is === is).flatMap(({ gone }) => gone), n = (way: string): number => its.filter((one) => one.startsWith(way)).length; console.log(`${is}: of ${its.length} ${n('gone')} gone, ${n('back')} back, ${n('open')} open, ${n('-')} without a word`) }
  console.log(`${took[took.length >> 1]} ms in the middle, ${took[Math.floor(took.length * 0.95)]} at 95 in 100`)
})
