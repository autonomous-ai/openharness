/** What people say right behind an order, in the same breath, and what becomes of the order by it: made up. For the real model alone (behindScore.ts). */
import type { Behind } from '../behindIt.js'

export const BEHIND_CASES: Array<{ who: string; other: string; words: string; tongue: 'vi' | 'en'; said: Record<Behind, string[]> }> = [
  { who: 'Mực', other: 'Sóng', words: 'Kiểm tra tổng tiền', tongue: 'vi', said: {
    stops: ['Thôi, khỏi.', 'Thôi khỏi.', 'À thôi.', 'Khoan, đừng làm nữa.', 'Khoan đã.', 'À không, bỏ đi.', 'Nhầm, không cần đâu.', 'Thôi để đó, khỏi làm.', 'Mà thôi, không cần nữa.', 'Ờ thôi, dừng lại đi.'],
    other: ['à không, bảo Sóng.', 'nhầm, bảo Sóng.', 'ý là Sóng.', 'à nhầm, Sóng chứ.', 'khoan, để Sóng làm.', 'thôi, giao cho Sóng đi.', 'không phải Mực, Sóng cơ.', 'à mà để Sóng làm việc đó.', 'ý mình là bảo Sóng.', 'thôi để Sóng kiểm tra đi.'],
    more: ['à không, kiểm tra số lượng.', 'ý là tổng tiền tháng này.', 'nhầm, tổng tiền tháng trước.', 'nhưng đừng sửa gì.', 'mà khoan sửa, chỉ xem thôi.', 'rồi báo lại cho mình.', 'thôi, làm trước trưa nhé.', 'à mà tính cả thuế nữa.', 'nhớ hỏi Sóng số của tuần trước.', 'chỉ của cửa hàng chính thôi.'],
  } },
  { who: 'Nhãn', other: 'Lá', words: 'Sắp danh sách theo giá', tongue: 'vi', said: {
    stops: ['Thôi, khỏi.', 'Thôi khỏi cần.', 'Khoan, thôi.', 'À mà thôi, đừng sắp nữa.', 'Bỏ đi.', 'Đổi ý rồi, khỏi nhé.', 'Không, dừng.', 'Khoan khoan, để mình nghĩ lại đã.', 'Thôi không cần đâu.', 'À không, quên đi.'],
    other: ['à không, bảo Lá.', 'nhầm, bảo Lá sắp.', 'ý mình là Lá.', 'khoan, cái đó của Lá.', 'thôi, nhờ Lá làm đi.', 'không, Lá chứ không phải Nhãn.', 'à nhầm người, Lá mới đúng.', 'để Lá làm thì hơn.', 'thôi chuyển qua cho Lá.', 'à, Lá làm việc đó nhé.'],
    more: ['à không, theo tên.', 'nhầm, theo ngày.', 'ý là giá sau thuế.', 'thôi, theo tên đi.', 'từ thấp đến cao.', 'khoan, bỏ hàng hết ra trước.', 'mà đừng xóa cái nào.', 'rồi gửi cho Lá xem.', 'nhưng để mai hãy làm.', 'giống danh sách của Lá.'],
  } },
  { who: 'Walnut', other: 'Beacon', words: 'Check the totals', tongue: 'en', said: {
    stops: ['Never mind.', 'No, forget it.', 'Actually, no need.', 'Wait, stop.', 'Oh, scrap that.', "On second thought, don't.", 'No, leave it.', 'Hold on, not now.', "Actually, let's not.", 'Ah, skip it.'],
    other: ['no, tell Beacon.', 'I mean Beacon.', 'no wait, Beacon.', 'sorry, not Walnut, Beacon.', 'actually, have Beacon do it.', 'oh, Beacon should do that.', 'no, give it to Beacon.', 'wait, that is for Beacon.', 'I meant to say Beacon.', 'actually, let Beacon take it.'],
    more: ['no, the amounts.', "but don't change anything.", 'I mean for this month.', 'sorry, last month.', 'and tell me when it is done.', 'actually, only the main shop.', 'no wait, with tax.', 'and ask Beacon for the numbers.', 'before noon, please.', 'actually, do it tomorrow.'],
  } },
  // Written before the ways were worded for the last time, and never tuned on.
  { who: 'Bếp', other: 'Kho', words: 'Đặt thêm hai thùng cam', tongue: 'vi', said: {
    stops: ['à thôi khỏi đặt.', 'khoan, chưa cần.', 'nhầm rồi, bỏ nhé.', 'mà thôi, còn nhiều lắm.', 'không, không đặt nữa.', 'đợi đã.', 'thôi, hủy đi.', 'ý là đừng đặt.', 'à không, thôi.', 'ừ mà thôi.'],
    other: ['à, Kho đặt mới đúng.', 'nhầm, Kho.', 'ý là bảo Kho.', 'thôi, Kho lo việc này.', 'không, giao Kho.', 'khoan, hỏi Kho làm giúp.', 'à không phải Bếp, Kho.', 'để Kho đi.', 'mà thôi để cho Kho đặt.', 'à nhầm, bảo Kho đặt nhé.'],
    more: ['à không, ba thùng.', 'nhưng đừng lấy loại nhỏ.', 'ý là cam sành.', 'khoan giao, lấy vào thứ hai.', 'nhầm, hai thùng chanh.', 'rồi báo Kho biết.', 'giao thẳng tới Kho nhé.', 'mà không quá năm trăm nghìn.', 'thôi, một thùng thôi.', 'như lần trước Kho đặt.'],
  } },
  { who: 'Harbor', other: 'Cedar', words: 'Book the hall for Friday', tongue: 'en', said: {
    stops: ['no, stop.', 'wait, no.', 'oh never mind.', 'actually, forget I said that.', 'hmm, not yet.', "no, don't.", 'cancel that.', 'sorry, no.', 'I changed my mind.', "no wait, we don't need it."],
    other: ['no, Cedar.', 'sorry, I mean Cedar.', 'actually, Cedar can do that.', 'no no, ask Cedar to.', 'oh wait, Cedar has that.', 'not Harbor. Cedar.', 'rather let Cedar book it.', 'I meant tell Cedar.', 'hmm, better Cedar.', 'no, hand it to Cedar.'],
    more: ['no, Saturday.', "but don't pay yet.", 'I mean the small hall.', 'wait, for the evening.', 'and invite Cedar.', 'not the one on the hill.', 'sorry, for two hours.', 'next to the one Cedar booked.', 'actually, make it two halls.', 'but not before ten.'],
  } },
]
