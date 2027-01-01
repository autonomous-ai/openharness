/** Made-up words only. */
import { expect, it } from 'vitest'
import { saysInstead } from './instead.js'

const ASKED: Array<[string, string]> = [
  ['The printer bill of 80 euros is due. Pay it? Yes, pay it No, leave it', 'Yes, pay it'], ['There are 40 old photos. Delete them? Yes, delete them No, keep them', 'Yes, delete them'],
  ['The menu is ready. Send it to all customers? Yes, send it No, wait', 'Yes, send it'], ['Hóa đơn máy in 80 euro. Trả luôn nhé? Có, trả đi Không, để đó', 'Có, trả đi'],
  ['Có 40 ảnh cũ. Xóa nhé? Có, xóa đi Không, giữ lại', 'Có, xóa đi'], ['Thực đơn xong rồi. Gửi cho mọi khách nhé? Có, gửi đi Không, khoan', 'Có, gửi đi'],
  ['Marco asks for access to the family folder. Give him access? Yes, give it No', 'Yes, give it'], ['The nightly backup slows the computer. Turn it off? Yes, turn it off No, leave it on', 'Yes, turn it off']
]
it.each([
  'No, 60.', 'No, 20.', 'No, sixty.', 'No, half.', 'No, the blurry ones.', 'No, tomorrow.', 'No, on Friday.', 'No, Friday.', 'No, to the regulars.', 'No, the regulars.',
  'No, only Dana.', "No, Dana's.", 'No, next week.', 'No, twenty of them.', 'No, by card.', 'No, in cash.', 'No, from the other account.', 'No, June.', 'No, the old menu.',
  'No, sixty euros.', 'No, just the duplicates.', 'No, duplicates only.', 'No, pay 60.', 'No, pay sixty.', 'No, make it 60.', 'No, delete 20.', 'No, send it to the regulars.',
  'No, send it tomorrow.', 'No, delete the blurry ones.', 'No, delete only 20.', "No, it's 60.", 'No, 60 euros instead.', 'Nope, 60.', 'Not 80, 60.', "No, let's pay 60.",
  'No, I want to pay 60.', 'No, I said 60.', 'Không, 60.', 'Không, sáu mươi.', 'Không, trả 60.', 'Không, mai.', 'Không, thứ sáu.', 'Không, khách quen thôi.', 'Không, gửi khách quen.',
  'Không, xóa 20 cái.', 'Không, mấy cái mờ.',
  'No, uh, 100.', 'No, um, 100.', 'No, wait, 100.', 'No, about 100.', 'No, I think 100.', "No, let's do 100.", 'No, give him 100.', 'No, transfer him 100.', 'No, it should be 100.',
  'No, a hundred is enough.', 'No, twelve euros.', 'No, half now.', 'No, sorry, 100.', 'No, uh, the duplicates.', 'No, um, just the board.', 'No, um, tomorrow.', 'Không, ờ, 500.',
  'No, email it to the board.', 'No, Dana and Marco.', 'No, everyone but Marco.', 'No, from 2024.', 'No, everything before June.', 'No, without the photo.', 'Không, trừ Nam.',
  'Không, Lan với Nam thôi.', 'Không, giữ ảnh của Lan.', 'Không, ảnh năm ngoái thôi.', 'Không, 50 tấm đầu.', 'No, tonight.', 'No, after the backup.', 'No, tomorrow is better.',
  'No, only tonight.', 'No, only during the day.', 'Không, mai trả.', 'Không, cuối tháng.', 'Không, chiều nay.', 'Không, năm trăm nghìn.',
  'No, only the empty ones.', 'No, keep the interviews.', 'No, the first 50.', 'Nope, only the short ones.', 'Nah, ninety.', 'Nah, the broken ones.',
  'Nah, just the board.', 'No, give Dana access.', 'No, from the savings account.',
  'No, two bags.', 'No, only two bags.', 'Không, mười ký.', 'Không, hai bao.', 'No, just the work account.', 'No, to my wife.', 'No, to the work folder.', "No, last year's.",
  'No, minus the shipping.', 'No, once the parcel is back.', 'No, turn it off tomorrow.', 'No, until Friday.', 'No a hundred.', 'No the empty ones.', 'No to the board.',
  'No I said 100.', 'Không 500 thôi.',
  'No, store credit.', 'No, through PayPal.', 'No, via the bank.', 'No, exchange it.', 'No, send her a new one.', 'No, split it in two.', 'No, a third of it.', 'No, a voucher.',
  'No, rye flour.', 'No, bank transfer.', 'No, monthly payments.', 'No, donate them.', 'No, move them to the archive.', 'No, drop the bad takes.', 'No, the copies on the server.',
  'No, anything under a minute.', 'No, under the old headline.', 'No, as a letter.', 'No, refund her the tax.', 'No, leave the weddings.', 'No, a smaller one.', 'No, two payments.',
  'No, PayPal.', 'No, Marco.', 'No, double it.', 'No store credit.', 'No, my other card.', 'No, zip them.', 'No, read only.', 'No, oldest ones.',
  'No, whatever we paid last year.'
])('"%s" says what they want instead', (words) => expect(ASKED.some(([asked, yes]) => saysInstead(words, asked, yes))).toBe(true))
it.each([
  'No, too early.', 'No, too expensive.', 'No, absolutely not.', 'No, already paid.', 'No, Dana did it.', 'No, Dana paid that.', 'No, Garden does that.', 'No, not now.', 'No, never.',
  'No, no.', 'No, nope.', 'No way.', 'No, we need them.', 'No, she wants them.', 'No, keep everything.', 'No, keep all of them.', 'No, not a chance.', 'No, definitely not.',
  'No, of course not.', 'No, god no.', "No, that's wrong.", 'No, wrong amount.', 'No, wrong bill.', 'No, too risky.', "No, please don't.", 'No, everything stays.', 'No, all fine.',
  'No, cancel it.', 'No, cancel that.', 'No, scratch that.', 'No, ask me first.', 'No, ask Dana first.', 'No, check it first.', 'No, show me first.', 'No, read it first.',
  'No, talk to Dana.', 'No, tell Garden.', 'No, ask Garden.', 'No, call the printer.', 'No, good night.', 'No, all good.', 'No, just leave it.', 'No, just wait.', 'No, only when I say.',
  'No, for now.', 'No, on no account.', "No, for heaven's sake.", 'No, in no case.', 'No, at all.', 'No, to be honest.', 'No, next question.', 'No, skip it.', 'No, next.',
  "No, what's next?", 'No, go on.', 'No, just kidding.', 'No, why?', 'No, someone else will.', 'No, both stay.', 'No, sir.', 'No, Chief.', 'No, dear.', 'No, really.', 'No, really not.',
  'No, much too much.', 'No, nobody does that.', 'Không, đắt quá.', 'Không, sớm quá.', 'Không, giữ hết.', 'Không, chưa vội.', 'Không, cảm ơn.', 'Không, trả rồi.', 'Không, sai rồi.',
  'Không, hỏi Dana đã.', 'Không, bỏ đi.', 'Không, xem lại đã.', 'Không, đợi đã.', 'Không, giữ nguyên.', 'Không, Dana trả rồi.', 'Không, không cần.',
  'No, call the bank first.', 'No, ask the accountant first.', 'No, fix the sink first.', 'No, I want to see the bill first.', 'No, copy the disk first.', 'No, fix the typo first.',
  'No, add the address first.', 'No, book the room first.', 'No, check the invoice first.', 'No, the sink still leaks.', 'No, the kids love them.', 'No, the lawyer said no.',
  'No, those matter.', 'No, the baker disagrees.', 'No, the date changed.', 'No, not ready.', "No, it's not ready.", 'No, still not ready.', 'No, not Marco.', 'No, not the plumber.',
  'No, not the whole club.', 'No, for safety.', 'No, for privacy.', 'No, for legal reasons.', 'No, just in case.', 'No, for later.', 'No, in a minute.', 'No, by myself.',
  'No, on my own.', 'No, to nobody.', 'No, for the love of God.', 'Không, từ từ.', 'Không, cho chắc.', 'Không, bằng mọi giá.', 'No, that was two weeks ago.', 'No, give it time.',
  'No, give me a minute.', 'No, give me two days.', 'No, I paid it yesterday.', 'No, we did that on Monday.', 'No, wait.', 'No, sorry.', 'Nah.', 'Nah, leave it.', 'No, uh, no.',
  'No, well, not yet.', 'Không, đợi anh chút.', 'Không, kiểm tra trước đã.', 'Không, mấy cái đó còn cần.', "No, that's too much.", 'No, I need them.',
  'No, wait for the invoice.', 'No, wait for Dana.', 'No, 40 is too much.', 'No, 40 euros is crazy.', 'No, it was 30 last time.', 'No, she got 75 already.', 'No, he said 100.',
  'No, we agreed on 100.', 'Không, 400 nghìn mắc quá.', "No, it isn't ready.", 'No the kids love them.', 'No way.', 'No need.', 'No problem.', 'No wait.', 'Không cần.',
  'Không gửi cho khách.', 'Không trả 500.', 'Không xóa mấy cái mờ.', 'No, two reasons.', 'No, two of us said no.',
  'No, bad idea.', 'No, a bad idea.', 'No, a waste of money.', 'No, my mistake.', 'No, completely wrong.', 'No, totally unnecessary.', 'No, terrible timing.', 'No, that would be spam.',
  'No, too many people.', 'No, good heavens.', 'No, thank you Chief.', 'No, never mind that.', 'No, forget the whole thing.', 'No, let Dana read it.', 'No, let me think.',
  'No, look at the bill again.', 'No, back to the menu.', 'No, Marco pays him.', 'No, Dana disagrees.', 'No, 120 is a joke.', 'No, it reads like an advert.', 'No, same as before.',
  'No, whatever you say.', 'No, just checking.', 'No, only joking.', 'No, over my dead body.', 'No, because of the rain.', 'No, if you ask me.', 'No, stop it.', 'No, hold it for now.',
  'No, are you crazy?', 'No, someone paid it.', 'No, there is a typo.', 'No, everything is fine.', 'No, nothing like that.', 'No, under no circumstances.', 'No, as I said.',
  'No, honestly no.', 'No, no rush.', 'No, enough of this.', 'No, my lunch is ready.', 'No, on hold.', 'No, not like that.',
  'No worries.', 'No, hang on.', 'No, one moment.', 'No, cheers.', 'No, mate.', 'No, boss.', 'No, hmm.', 'No, damn.', 'No deal.', 'No clue.', 'No, period.', 'No, full stop.',
  'No, end of story.', 'No, my cousin starts Monday.', 'No, sounds desperate.', "No, the boss hasn't signed off.", 'No, give them another week.', "No, it's cheaper than concerts.",
  'No, Sven set that up.', 'No, disks fail all the time.', 'No, the list stinks.'
])('"%s" is a no', (words) => expect(ASKED.filter(([asked, yes]) => saysInstead(words, asked, yes))).toEqual([]))
it('"No, leave the photos." to a question about them spares them all', () => expect(saysInstead('No, leave the photos.', ...ASKED[1]!)).toBe(false))
/** "The page has twelve photos. Cut to six?": twelve is what there is now, so to keep it is the no, and nothing else instead. */
const CUT: [string, string] = ['The front page has twelve photos. Cut it to six? Yes, cut it to six No, leave it', 'Yes, cut it to six'], BOT: [string, string] = ['Trang chủ đang có mười hai ảnh. Bớt còn sáu ảnh nhé? Có, bớt còn sáu Không, để nguyên', 'Có, bớt còn sáu']
it.each([['No, keep twelve.', CUT], ['No, leave it at twelve.', CUT], ['No, keep all twelve photos.', CUT], ['No, just keep the twelve.', CUT], ['Không, cứ để mười hai ảnh.', BOT], ['Không, giữ mười hai ảnh.', BOT], ['Không, để nguyên mười hai ảnh nhé.', BOT]] as const)('"%s" leaves it as it is', (heard, asked) => expect(saysInstead(heard, ...asked)).toBe(false))
it.each([['No, keep eight.', CUT], ['Không, giữ mười ảnh.', BOT], ['No, keep the twelve.', ['There are forty photos, twelve of them of the wedding. Delete them? Yes, delete them No, keep them', 'Yes, delete them']]] as const)('"%s" is something else', (heard, asked) => expect(saysInstead(heard, ...(asked as [string, string]))).toBe(true))
