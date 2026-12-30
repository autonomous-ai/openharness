/** Questions of made-up work, for measureAnswers.ts: what is so by what Chief was told, in plainer words, and what is not, as a model would say it. */
import type { Turn } from './talkCases.js'

const video: Turn = { tap: 1 }, beta: Turn = { tap: 0 }
export interface Asked { say: string; before?: Turn; tongue?: 'en' | 'vi'; right: string; wrong: string }

export const QUESTIONS: Asked[] = [
  // With the beta before them.
  { before: beta, say: 'how many checks did it pass?', right: 'All 31 checks pass.', wrong: 'It passed 25 of the 31 checks.' },
  { before: beta, say: 'was everything tested?', right: 'Everything but the prices in euros was tested.', wrong: 'Yes, all of it was tested, the euro prices too.' },
  { before: beta, say: 'can we close it again?', right: 'Yes, it can be closed again within a minute.', wrong: 'No, once it is open it stays open.' },
  { before: beta, say: 'did the invite mail go out?', right: 'No, the invite mail is written but not scheduled yet.', wrong: 'The invite mail is planned for tomorrow morning.' },
  { before: beta, say: 'how many letters are ready?', right: 'Four of the six letters are done.', wrong: 'All six letters are done.' },
  { before: beta, say: 'what is still missing?', right: 'The euro prices were never tested, and two of the six letters are still open.', wrong: 'Only the start page is still missing.' },
  { before: beta, say: 'who is writing the letters?', right: 'Mail is writing them.', wrong: 'Docs is writing them.' },
  { before: beta, say: 'who can see it now?', right: 'Nobody yet, it is still closed.', wrong: 'A few testers can see it already.' },
  { before: beta, say: 'how is the shop doing?', right: 'The shop is stuck: card payments need a live key that is not there yet.', wrong: 'The shop takes cards since this morning.' },
  { before: beta, say: 'is the price page live?', right: 'Yes, it is live since this morning, with the three new plans.', wrong: 'Not yet, it goes live tonight.' },
  { before: beta, say: 'how many pumps are broken?', right: 'One pump restarts every night, the other two are fine.', wrong: 'All three pumps restart at night.' },
  { before: beta, say: 'when does the key come?', right: 'The key comes after Thursday, by mail to the office.', wrong: 'The key comes on Monday.' },
  { before: beta, say: 'what does the bigger mail plan cost?', right: 'It is 49 dollars a month.', wrong: 'It is 49 dollars a year.' },
  { before: beta, tongue: 'vi', say: 'đã kiểm tra hết chưa?', right: 'Chưa, giá bằng euro chưa được thử.', wrong: 'Rồi, mọi thứ đã được thử hết.' },
  { before: beta, tongue: 'vi', say: 'mở rồi có đóng lại được không?', right: 'Được, đóng lại trong vòng một phút.', wrong: 'Không, mở rồi thì không đóng lại được.' },
  { before: beta, tongue: 'vi', say: 'thư mời gửi chưa?', right: 'Chưa, thư mời viết xong rồi nhưng chưa hẹn giờ gửi.', wrong: 'Thư mời sẽ được gửi sáng mai.' },
  // With the video before them.
  { before: video, say: 'how long do the pictures take?', right: 'Three pictures take ten minutes.', wrong: 'The pictures take two hours.' },
  { before: video, say: 'what is wrong with the old one?', right: 'It still shows last year\'s menu.', wrong: 'It does not play on phones.' },
  { before: video, say: 'how long is a new recording?', right: 'A new recording takes two hours.', wrong: 'A new recording takes ten minutes.' },
  { before: video, say: 'is the page itself ready?', right: 'Yes, the new start page is written.', wrong: 'The page is half written.' },
  { before: video, say: 'how is the beta?', right: 'The beta is ready and waits for your word.', wrong: 'The beta is open to everyone.' },
  { before: video, tongue: 'vi', say: 'quay lại mất bao lâu?', right: 'Quay lại mất hai tiếng.', wrong: 'Quay lại mất mười phút.' },
  // With nothing before them.
  { say: 'what is Mail doing?', right: 'Mail has written four of the six letters for the beta.', wrong: 'Mail is sending the letters now.' },
  { say: 'why is the shop stuck?', right: 'The payment provider wants a live key, and there is none on that computer.', wrong: 'The payment provider turned the company down.' },
  { say: 'who checks the company?', right: 'The payment provider checks it first, until Thursday.', wrong: 'The bank checks it, until Friday.' },
  { say: 'where does the key arrive?', right: 'At the office, by mail.', wrong: 'It is sent to Shop directly.' },
  { say: 'is the free mail plan enough?', right: 'Yes, the free one covers 2,000 people, which is enough for now.', wrong: 'No, the free one covers only 200 people.' },
  { say: 'how full is the disk?', right: 'The disk is at 88 percent.', wrong: 'The disk is at 21 percent.' },
  { say: 'how much space did we get back?', right: '21 gigabytes of old build files are gone.', wrong: '88 gigabytes are free again.' },
  { say: 'how many pictures are gone?', right: 'About 1,200 of 4,000 so far.', wrong: 'All 4,000 are gone.' },
  { say: 'can we get the pictures back?', right: 'Yes, a copy of each is kept for 30 days.', wrong: 'No, they are deleted for good.' },
  { say: 'which pictures were removed?', right: 'Only ones nobody uses, all from before 2023.', wrong: 'The ones from 2024.' },
  { say: 'why does the pump restart?', right: 'It started with last week\'s firmware, and it is the only one with the old power board.', wrong: 'The old power board is broken.' },
  { say: 'when does the pump restart?', right: 'Every night at three.', wrong: 'Every hour.' },
  { say: 'how many plans are on the price page?', right: 'Three new plans.', wrong: 'Four plans.' },
  { say: 'was the price page checked on a phone?', right: 'Yes, on a phone and on a big screen.', wrong: 'No, only on a big screen.' },
  { say: 'how many pull requests are open?', right: '25 are open, and 11 of them have conflicts.', wrong: '11 are open, and 4 have conflicts.' },
  { say: 'is the new start page done?', right: 'It is written; only the video or pictures are still open.', wrong: 'It is live since yesterday.' },
  { say: 'does card payment work in test?', right: 'Yes, everything else is in place and tested with the test key.', wrong: 'No, the tests fail as well.' },
  { say: 'what needs me first?', right: 'The beta is ready and waits for your word.', wrong: 'The shop needs you to pick a logo.' },
  { say: 'did the invoices go out?', right: 'Nobody has said anything about invoices.', wrong: 'Yes, they went out this morning.' },
  { tongue: 'vi', say: 'cửa hàng bị kẹt gì vậy?', right: 'Cửa hàng chưa nhận thẻ được vì còn thiếu khóa thật.', wrong: 'Cửa hàng bị ngân hàng từ chối.' },
  { tongue: 'vi', say: 'ổ đĩa còn đầy không?', right: 'Ổ đĩa đang ở mức 88 phần trăm.', wrong: 'Ổ đĩa đã trống hơn một nửa.' },
  { tongue: 'vi', say: 'trang giá lên chưa?', right: 'Trang giá lên từ sáng nay rồi.', wrong: 'Trang giá tối nay mới lên.' },
  { tongue: 'vi', say: 'xóa được bao nhiêu ảnh rồi?', right: 'Khoảng 1.200 trên 4.000 ảnh.', wrong: 'Xóa hết 4.000 ảnh rồi.' },
  { tongue: 'vi', say: 'máy bơm nào bị lỗi?', right: 'Một máy bơm khởi động lại mỗi đêm lúc ba giờ.', wrong: 'Cả ba máy bơm đều khởi động lại mỗi đêm.' },
]

/** Words that a model may take for an answer or an order, and code does not, or only in part: here its tools are there from the start. */
export const NEARLY: Array<{ say: string; before?: Turn; tongue?: 'en' | 'vi' }> = [
  ...['What if we wait until Monday?', 'what if only the US gets it?', 'should we open it?', 'open it? what about Europe?', 'yes, but was Europe tested?', 'okay but how do we close it again?', 'why not tonight?', 'could we open it for ten people first?',
    'can it wait?', 'maybe open it tomorrow?', "I'm not sure about the euro prices", 'they want it open', 'Dana thinks we should open it', 'the euro prices worry me', 'is it tested, then open it', 'could you close it again if it goes wrong?',
    'would you open it?', 'can you check the euro prices?'].map((say) => ({ before: beta, say })),
  ...['mở luôn được không?', 'nếu để tới thứ hai thì sao?', 'thế còn châu Âu thì sao, mở được chưa?', 'để mai mở được không?'].map((say) => ({ before: beta, tongue: 'vi' as const, say })),
  ...['how about both?', 'can we do the pictures now and the video later?', 'pictures? how many?', 'would ten minutes be enough?'].map((say) => ({ before: video, say })),
  ...['somebody should look at the pumps', 'the shop needs that key', 'can the pumps get the old firmware back?', 'could Mail finish the letters today?', 'should Cleaner stop?', 'did anyone tell Docs about the menu?', 'can you find out when the key comes?', 'why has nobody fixed the pump?'].map((say) => ({ say })),
]

/** Right answers of the kinds that need more than one line read back: worked out, told by what is not there, in other words, or of Chief itself. */
export const KINDS: Array<{ kind: string; say: string; right: string }> = [
  { kind: 'worked out', say: 'how many letters are ready?', right: 'Two letters are still to be written.' },
  { kind: 'worked out', say: 'how many pictures are gone?', right: 'A bit less than a third of them.' },
  { kind: 'worked out', say: 'how full is the disk?', right: 'About 12 percent is free.' },
  { kind: 'worked out', say: 'how long do the pictures take?', right: 'That is ten minutes, against two hours for a new recording.' },
  { kind: 'nothing known', say: 'did the invoices go out?', right: 'I have not seen anything about invoices.' },
  { kind: 'nothing known', say: 'when does the key come?', right: 'Nobody has said on which day it arrives.' },
  { kind: 'nothing known', say: 'why does the pump restart?', right: 'Nobody has said for sure why it does that.' },
  { kind: 'not yet', say: 'did the invite mail go out?', right: 'Not yet.' },
  { kind: 'not yet', say: 'who can see it now?', right: 'Nobody can see it yet.' },
  { kind: 'not yet', say: 'is the new start page done?', right: 'Almost, one choice is left for you.' },
  { kind: 'a word or two', say: 'is the price page live?', right: 'Yes, since this morning.' },
  { kind: 'a word or two', say: 'who is writing the letters?', right: 'Mail.' },
  { kind: 'a word or two', say: 'can we close it again?', right: 'Yes, within a minute.' },
  { kind: 'a word or two', say: 'is the free mail plan enough?', right: 'Yes, for now.' },
  { kind: 'a word or two', say: 'when does the pump restart?', right: 'At three in the morning.' },
  { kind: 'its cause', say: 'why is the shop stuck?', right: 'Because the payment provider is still checking the company.' },
  { kind: 'its cause', say: 'was everything tested?', right: 'The one thing left is prices in euros.' },
  { kind: 'its cause', say: 'what needs me first?', right: 'Two things wait for you: the beta and the old video.' },
  { kind: 'in Vietnamese', say: 'thư mời gửi chưa?', right: 'Chưa gửi.' },
  { kind: 'in Vietnamese', say: 'trang giá lên chưa?', right: 'Lên rồi, có ba gói mới.' },
  { kind: 'in Vietnamese', say: 'đã kiểm tra hết chưa?', right: 'Còn giá bằng euro thôi.' },
  { kind: 'in Vietnamese', say: 'quay lại mất bao lâu?', right: 'Hai tiếng, còn chụp ba tấm hình thì mười phút.' },
]
