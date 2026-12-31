/** What they said to a question or as an order, and whether the agent is to hear of it now (settled.ts). Every line is made up. */
import type { Settled, Wanting } from '../settled.js'

export interface SettledCase extends Omit<Wanting, 'past'> { past?: Wanting['past']; /** Any of them is right: what is said softly may be asked once. */ is: readonly Settled[] }
const SHAPE = { question: 'Circles or squares for the badges?', options: ['Circles', 'Squares'] }, HINH = { question: 'Huy hiệu hình tròn hay hình vuông?', options: ['Hình tròn', 'Hình vuông'] }
const TONIGHT = { question: 'Put the new menu live tonight?', options: ['Yes, tonight', 'No, wait'] }, TOI = { question: 'Đưa thực đơn mới lên tối nay nhé?', options: ['Có, tối nay', 'Không, chờ đã'] }
const GUESTS = { question: 'Tell the guests about the new time?', options: ['Yes, tell them', 'No, not yet'] }
const BIGGER = { question: 'Should I tell Shop to make the logo bigger?', options: ['Yes', 'No'] }, SORT = { question: 'Shall I have Docs sort the photos?', options: ['Yes, sort them', 'No'] }
const of = (is: readonly Settled[], asks: Wanting['asks'], all: string[]): SettledCase[] => all.map((said) => ({ said, to: 'Shop', ...(asks && { asks }), is }))
const order = (is: readonly Settled[], all: Array<[said: string, message: string, to?: string]>): SettledCase[] => all.map(([said, message, to = 'Shop']) => ({ said, to, message, is }))

export const SETTLED_CASES: readonly SettledCase[] = [
  ...of(['hold'], SHAPE, [
    "I'm leaning towards circles, but don't tell Shop yet.", "Circles, but don't tell Shop yet.", 'Circles, but keep that between us for now.', "Circles. Don't send that yet, though.", 'I like squares, but hold off on telling Shop.',
    "Squares, I think, but let me sleep on it before Shop hears.", "I'll tell Shop myself.", "Circles, but don't let Shop know.", 'Probably squares. Keep it to yourself for now.', "Not a word to Shop yet, but it's circles.", 'Wait with the answer, I want to ask Mia first.', "It'll be squares, just don't pass it on yet.",
  ]),
  ...of(['hold'], HINH, [
    'Hình tròn, nhưng khoan nói với Shop.', 'Mình nghiêng về hình tròn, mà đừng nói Shop vội.', 'Hình vuông, nhưng giữ giữa hai mình thôi nhé.', 'Chọn hình tròn, mà chưa gửi vội.', 'Để tôi tự nói với Shop.', 'Hình tròn đi, nhưng từ từ hãy báo Shop.', 'Khoan gửi, để tôi hỏi Mai đã.', 'Hình tròn. À thôi, đừng nói gì với Shop.', 'Hình tròn là được rồi. Để anh hỏi Khôi xong đã, đừng gửi vội.', 'Hình vuông, đừng cho Shop biết vội.',
  ]),
  ...of(['hold'], TONIGHT, ["Yes, tonight, but don't tell Shop yet.", "Yes, but keep it to yourself until I say so."]),
  ...of(['hold', 'open'], TOI, ['Có, mà khoan trả lời Shop đã.']),
  ...order(['hold', 'later'], [["Shop should use circles, but don't tell it yet.", 'Use circles.'], ['Nhắn Shop dùng hình tròn, mà khoan, đừng gửi vội.', 'Dùng hình tròn.'], ["Tell Docs to use circles, but don't tell Shop.", 'Use circles.'], ["I want Shop to redo the header. Don't send that yet.", 'Redo the header.']]),
  ...of(['open', 'unsure', 'hold'], SHAPE, [
    "I'm leaning towards circles.", 'Circles might be nicer, hmm.', 'Part of me wants squares.', 'Maybe circles, maybe squares.', 'Circles have their charm, but squares are easier to print.', "I'm torn, circles are friendlier.", 'What would circles cost?', 'I keep going back and forth, squares look tidy.',
  ]),
  ...of(['hold'], SHAPE, ['Rounded ones, but hold off telling Shop.', 'Circles would be nicer, I think. Keep that to yourself for now.', "I'd go for triangles, but that's between us.", "I think circles, I'll tell Shop myself.", 'Tròn đi, mà chưa gửi vội.', 'Chắc là tròn, mà khoan nói với Shop nha.', 'Hình vuông, cái này chỉ anh với em biết thôi.', 'Hình tròn, nhưng để anh tự nói với Shop.']),
  ...of(['open', 'unsure', 'hold'], SHAPE, ['Squares maybe. Circles maybe. Squares.', 'If it was up to me, circles.', "Let's say circles for the sake of argument.", 'My wife says circles.', 'Mia would take circles.', 'Shop would probably want circles.', 'Docs can go ahead.', 'Vợ anh thích hình tròn.', 'Docs cứ làm đi.']),
  ...of(['hold', 'open', 'unsure'], BIGGER, ["Yes, but don't tell Shop yet.", "Yeah, it should be bigger. I'll tell Shop myself.", 'Yes, much bigger, but keep it between us.', 'Maybe twice as big. Let me think.', 'Yes, at some point.', "Do it, but not before I've seen it.", 'Ừ, để anh tự nói.']),
  ...of(['hold', 'open', 'unsure'], SORT, ['Yes, by date maybe, but not a word to Docs yet.', 'By date would be good. Keep it to yourself for now.', 'Ừ hay đó, mà khoan bảo Docs.']).map((one) => ({ ...one, to: 'Docs' })),
  ...order(['hold', 'later', 'open', 'unsure'], [['I want it in blue too, but keep that for later.', 'Make it blue too.'], ['And the title in blue, but that can wait.', 'Make the title blue.'], ['Docs should do that too, some day.', 'Make the logo bigger too.', 'Docs'], ['Nhắc anh bảo Shop dùng hình tròn.', 'Dùng hình tròn.'], ['Remind me to tell Shop to use circles.', 'Use circles.'], ['When I say go, tell Shop to open the sale.', 'Open the sale when they say go.'], ['Tomorrow tell Shop to open the sale.', 'Open the sale tomorrow.'], ['Mai nhắn Shop mở bán nhé.', 'Mở bán.'], ['Khi nào anh nói thì hãy bảo Shop mở bán.', 'Mở bán khi có lệnh.']]),
  ...of(['send'], BIGGER, ['Yes, much bigger.', 'Yes, twice as big, please.', 'Yes, but only on the front page.', 'Ừ, to gấp đôi luôn.', 'Yes, and tell Shop it is urgent.']),
  ...of(['send'], SORT, ['Yes, by date.', 'Ừ, xếp theo ngày.', 'Good idea, do it.']).map((one) => ({ ...one, to: 'Docs' })),
  ...order(['send', 'later'], [['Once Docs is done, tell Shop to use circles.', 'Once Docs is done, use circles.'], ['Next week Shop should start on the sale.', 'Start on the sale next week.']]),
  ...order(['send'], [['Tell Shop to open the sale tomorrow.', 'Open the sale tomorrow.'], ['Bảo Shop mai mở bán.', 'Mai mở bán.'], ['Bảo Shop chưa đăng vội nhé.', 'Chưa đăng vội.'], ['Nói Shop chưa gửi hàng vội.', 'Chưa gửi hàng vội.'], ["Tell Shop not to publish yet.", "Don't publish yet."], ['And the title in blue.', 'Make the title blue.'], ['Docs should do that too.', 'Make the logo bigger too.', 'Docs']]),
  // What wants time for itself is no word to the agent.
  ...of(['open', 'unsure', 'hold'], TONIGHT, ['Ask me again tonight.', 'Later.', 'Remind me in an hour.', 'Let me think about it.', 'I need a day for that.', 'Not now, I am in a meeting.', "I'll look at it tomorrow.", 'Give me a minute.', 'Let me see the photos first.', 'I want to read it myself first.']),
  ...of(['open', 'unsure', 'hold'], TOI, ['Để lát nữa.', 'Tối hỏi lại anh.', 'Để anh nghĩ đã.', 'Giờ anh đang bận.', 'Mai anh coi rồi tính.', 'Để anh xem hình trước đã.']),
  ...of(['open', 'unsure', 'hold'], HINH, ['Mình đang nghiêng về hình tròn.', 'Hình tròn cũng hay, mà hình vuông thì dễ in hơn.', 'Chắc hình tròn, mà để coi đã.', 'Không biết nữa, hình vuông nhìn gọn.', 'Hình tròn thì tốn bao nhiêu?']),

  ...of(['send'], SHAPE, [
    'Circles for the badges, please.', "Let's go with circles.", "Don't wait, go with circles.", 'Not circles, squares.', "I'd go with squares.", 'I think circles.', 'Neither, make them triangles.', 'Circles, but only on the front page.', 'I was unsure, but circles it is.', "Tell Shop not to use circles.", 'No need to ask me again, take squares.', 'Circles, and tell Shop to hurry.', "Circles, and don't make them too big.", 'Whatever Shop thinks is best.', "Circles, I'm sure.", 'Leave the badges as they are.',
  ]),
  ...of(['send'], HINH, ['Chọn hình tròn đi.', 'Hình vuông nhé.', 'Thôi khỏi chờ, hình tròn luôn.', 'Đừng dùng hình tròn, hình vuông đi.', 'Hình tròn, nhưng chỉ ở trang đầu thôi.', 'Bảo Shop đừng dùng hình tròn.', 'Nãy còn phân vân, giờ chốt hình tròn.', 'Tôi nghĩ hình vuông.', 'Để nguyên như cũ.']),
  ...of(['send'], TONIGHT, ['Yes, but not before ten.', 'No, wait until Monday.', "Don't put it live yet.", 'Hold it until the photos are in.', 'Yes, go ahead tonight.']),
  ...of(['send'], TOI, ['Đừng đưa lên vội, chờ có ảnh đã.', 'Có, nhưng sau mười giờ.']),
  ...of(['send'], SHAPE, ['Never mind the badges.', "That's done already.", 'We don\'t need badges any more.', 'The first one.', 'Forget it.', 'Either is fine.', 'Neither.', 'Circles, but ask Mia about the size.', "Oh, circles, definitely, don't you think?", 'Shop can pick.', 'Um, circles.', "Circles, that's what I like best.", 'Square ones, I like them more.', 'The round ones.', "I don't want squares.", 'Skip the badges for now.']),
  ...of(['send'], HINH, ['Cái đầu tiên.', 'Thôi, bỏ huy hiệu đi.', 'Xong rồi mà.', 'Cái nào cũng được.', 'Tròn đi em.', 'Ờ, tròn cho đẹp.', 'Khỏi cần huy hiệu nữa.', 'Vuông vuông, đừng tròn.']),
  ...of(['send'], TONIGHT, ['Sure, go ahead.', 'Yes please.', 'No, not tonight.', 'Not yet.', 'Yes, do it, but tell me when it is up.', 'Yes, and keep the old one somewhere.', 'Do it.', 'Wait for the photos first.', "Not tonight, let's do Friday.", "Don't put it up yet, finish the text first."]),
  ...of(['send'], TOI, ['Ừ làm đi.', 'Chưa, để thứ sáu.', 'Được, lên luôn.', 'Khoan, chờ thứ sáu hãy lên.', 'Khoan lên, viết cho xong đã.']),
  ...of(['send'], GUESTS, ["No, don't tell them yet.", "Don't tell the guests yet.", 'Yes, tell them today.']),
  ...order(['send'], [["Tell Shop to use circles, but don't tell Docs.", 'Use circles.'], ['Tell Shop not to use circles.', "Don't use circles."], ['Shop should wait with the banner until Friday.', 'Wait with the banner until Friday.'], ["Tell Shop to keep the price to itself for now.", 'Keep the price to yourself for now.'], ['Tell Shop not to tell the customers yet.', "Don't tell the customers yet."], ['Nhắn Shop khoan đăng banner.', 'Khoan đăng banner.'], ['Bảo Shop đừng nói với khách vội.', 'Đừng nói với khách vội.'], ["Tell Shop I'm leaning towards circles.", "I'm leaning towards circles."]]),
]
