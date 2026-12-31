import { describe, expect, it } from 'vitest'
import { isUndone, lastingIn, lastingOf, whoIn, type Lasting } from './lasting.js'

const d = (question: string, options = ['Yes', 'No'], kind = 'other', spoken = question) => ({ kind: kind as never, question, options, spoken })

describe('what a question would have done that cannot be taken back', () => {
  it.each([
    ['Delete the old drafts?', 'delete'], ['Shall I wipe the test phone?', 'delete'], ['Remove the old photos?', 'delete'], ['Drop the old tables?', 'delete'], ['Should the old recordings be deleted?', 'delete'], ['Clear the order history?', 'delete'], ['Reset the database?', 'delete'],
    ['Pay the plumber the second half?', 'pay'], ['Buy two more lamps?', 'pay'], ['Order a new sign?', 'pay'], ['Refund the last customer?', 'pay'], ['Renew the domain for a year?', 'pay'], ['Should I subscribe to the bigger plan?', 'pay'],
    ['Publish the guide?', 'publish'], ['Deploy it tonight?', 'publish'], ['Release version 2 to everyone?', 'publish'], ['Merge it, so that it goes live at noon?', 'publish'], ['Make the guide public?', 'publish'], ['Put the new prices live?', 'publish'], ['Post the photos on the page?', 'publish'], ['Announce the summer menu?', 'publish'],
    ['Send the welcome letter?', 'write'], ['Email the customers about it?', 'write'], ['Send the new timetable to all drivers now?', 'write'], ['Invite the neighbours?', 'write'], ['Reply to the plumber?', 'write'], ['Send the launch mail to everyone?', 'write'],
    ['Give Mia access to the shop?', 'access'], ['Grant the printer admin rights?', 'access'], ['Share the folder with the press?', 'access'], ['Make Tom an admin?', 'access'],
    ['Xoá mấy ảnh cũ nhé?', 'delete'], ['Thanh toán cho thợ nước luôn không?', 'pay'], ['Đăng thực đơn mùa đông tối nay không?', 'publish'], ['Gửi thư chào cho khách nhé?', 'write'], ['Cấp quyền cho Mia vào shop nhé?', 'access'],
  ] as Array<[string, Lasting]>)('"%s" is %s, on a yes and not on a no', (question, is) => {
    expect([lastingIn(d(question)), lastingIn(d(question), 0), lastingIn(d(question), 1)]).toEqual([is, is, undefined])
    expect(lastingIn(d(question, ['Yes, do it', 'No, leave it']), 1)).toBeUndefined()
  })
  it.each([
    ['Live tonight, or after the sale?', 'publish'], ['The page is done. Live tonight?', 'publish'], ['Allow the deploy?', 'publish'], ['Run `npm publish` now?', 'publish'], ['Version 2 is ready. Send it to the App Store today?', 'publish'],
    ['The welcome letter is ready. Send it?', 'write'], ['The letter is written. Send it now, or hold it?', 'write'], ['The mails to the guests are written. Shall I send them?', 'write'],
    ['The old signs are still up. Remove them?', 'delete'], ['The disk is full. Clear it?', 'delete'], ['The disk is full. Shall I have Cleaner delete the old videos?', 'delete'], ['The old photos are still on the page. Should I remove them, or keep them for now?', 'delete'],
    ['Order the hinge?', 'pay'], ['The oak is in the shop. Order it tonight?', 'pay'], ['Only one lamp is missing. Order them tonight?', 'pay'], ['Give the shop its payment key?', 'access'],
  ] as Array<[string, Lasting]>)('"%s" is %s, whichever sentence names the thing', (question, is) => { expect([lastingIn(d(question), 0), lastingIn(d(question), 1)]).toEqual([is, undefined]) })
  it.each([
    'Merge the branch?', 'Push it to the main branch?', 'Open the page?', 'Use the dark green?', 'Rename the folder?', 'Is it nine dollars?', 'Which order shall the pages have?', 'Sort the orders by date?', 'Run the tests again?', 'Write the text shorter?', 'Send me the list?', 'Show the guide before it is published?',
    'Do it without deleting the drafts?', 'Drop the label?', 'Drop the video from the page?', 'Drop the video?', 'Clear the table for lunch?', 'Post office first, or the bank?', 'The release notes are long. Make them shorter?', 'The payment page is slow. Mend it?', 'Reset the lamp?', 'Is the beta live?', 'Live, or testing?', 'Order the pages by date?', 'Deploy to the test server?', 'Try it on staging, and deploy it there?', 'How many orders came in?', 'Is the list in order now?', 'The label covers the lens. Drop it?', 'The label is done. Send it to the shop?', 'An old address was removed. Restore it?', 'Have we paid?', 'Gộp nhánh này nhé?', 'Mở trang này nhé?', 'Dùng màu xanh đậm nhé?',
  ])('"%s" is none', (question) => { expect([lastingIn(d(question)), lastingIn(d(question), 0)]).toEqual([undefined, undefined]) })

  it('goes by what each option says, where they differ', () => {
    const photos = d('What about the old photos?', ['Delete them', 'Move them to the attic', 'Print them'])
    expect([0, 1, 2].map((at) => lastingIn(photos, at))).toEqual(['delete', undefined, undefined])
    expect(lastingIn(photos)).toBe('delete')
    expect(lastingIn(d('Keep both logs?', ['Yes, keep them', 'No, delete both']), 1)).toBe('delete')
    expect([0, 1].map((at) => lastingIn(d('Publish it tonight, or wait until Monday?', ['Tonight', 'Wait until Monday']), at))).toEqual(['publish', undefined])
  })
  it('and by its kind, where its words do not say it', () => {
    expect((['delete', 'spend', 'access'] as const).map((kind) => lastingIn(d('Go on with it?', undefined, kind), 0))).toEqual(['delete', 'pay', 'access'])
    expect((['delete', 'spend', 'access', 'ship', 'design'] as const).map((kind) => lastingIn(d('Go on with it?', undefined, kind), 1))).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect((['ship', 'design'] as const).map((kind) => lastingIn(d('Go on with it?', undefined, kind), 0))).toEqual([undefined, undefined])
  })
})

describe('what an order would have done', () => {
  it.each([
    ['Delete the old photos', 'delete'], ['Look into the slow page and then buy a second lamp', 'pay'], ['Tell Docs to publish the guide', 'publish'], ['Mend it. Send the customers a mail about it.', 'write'], ['Give the new helper access to the shop', 'access'], ['Can you please delete the drafts', 'delete'], ['Bảo Docs đăng bài đi', 'publish'], ['Merge it and it goes live', 'publish'],
  ] as Array<[string, Lasting]>)('"%s" is %s', (words, is) => { expect(lastingOf(words)).toBe(is) })
  it.each(['Tell Docs to stop', 'Do not delete the photos', "Don't publish it yet", 'Never send the letter', 'Mend it without deleting anything', 'Merge it', 'Make each reminder come right away', 'Đừng xoá gì hết', 'Tell me what was deleted', 'Ask Docs whether the guide is published'])('"%s" is none', (words) => { expect(lastingOf(words)).toBeUndefined() })
})
describe('everyday words for it', () => {
  it.each(['remove the old page', 'cancel the subscription', 'take down the site', 'empty the trash', 'drop the table', 'close the account', 'sign up for the pro plan', 'upgrade us to pro', 'top up the credits', 'put it on the card', 'place the order', 'make the payment', 'put the guide on the website', 'push it to production', 'submit it to the app store', 'upload the video to YouTube', 'cut the release', 'turn it on for everyone', 'email Mia', 'text Mia', 'reply to Mia', 'send it to Mia', 'let the customers know', 'send the reply', 'send Mia the password', 'add Mia to the repo', 'add him as an admin', 'let Mia in'])('"%s" is one', (words) => { expect(lastingOf(words)).toBeDefined() })
  it.each(['Should the old photos be removed?', 'Approve the payment?', 'Approve the release?', 'Go ahead with the release?', 'Confirm the order?', 'OK if I delete the old photos?', 'Do you mind if I delete the old photos?', 'This deletes the old photos. Go on?', 'Should Mia get access?', 'Spend 40 dollars on ads?', 'Push it to production?', 'Submit it to the App Store?'])('a yes to "%s" is one', (question) => { expect(lastingIn(d(question), 0)).toBeDefined() })
  it.each(['write an email', 'write the users guide', 'write the members page', 'delete the extra space', 'delete the unused import', 'remove the images from the menu', 'purge the cache', 'order the rows', 'order them alphabetically', 'renew the look', 'pay attention to the colours', 'share the notes with Docs', 'post it to Docs', 'announce it to Docs', 'launch the simulator', 'run the deploy tests', 'do a release build', 'release the lock', 'start the release branch'])('"%s" is ordinary work', (words) => { expect(lastingOf(words, ['Docs', 'Shop'])).toBeUndefined() })
  it('what goes to an agent of ours stays inside, and what goes to somebody else by name does not', () => {
    expect(['Send it to Docs', 'Send it to Mia', 'Call Mia', 'Let Mia know', 'Send me the list', 'Do it on Monday'].map((words) => lastingOf(words, ['Docs']))).toEqual([undefined, 'write', 'write', 'write', undefined, undefined])
  })
  it('a bare no to keeping it is one', () => {
    expect(['Keep the old photos?', 'Shall I hold the guide back?', 'Keep the blue button?'].map((question) => [0, 1].map((at) => lastingIn(d(question), at)))).toEqual([[undefined, 'delete'], [undefined, 'publish'], [undefined, undefined]])
  })
  it.each(['clean up the old photos', 'trash the drafts', 'shut down the server', 'clear the inbox', 'cancel Netflix', 'order pizza', 'upgrade the plan', 'send the money', 'book a table', 'book it', 'send him fifty dollars', 'put it on the site', 'push to production', 'push the update out', 'send it live', 'submit the app', 'email him', 'text them', 'call him', 'send him the file', 'send it to them', 'let them know', 'answer the mail', 'share the folder', 'let them in', 'add him', 'send him the link', 'open the port', 'unlock the door'])('and "%s" is one', (words) => { expect(lastingOf(words, ['Docs', 'Shop'])).toBeDefined() })
  it.each(['Do I send the letter?', 'Accept the quote?', 'It costs 40 dollars. Go ahead?', 'Shall I clean up the old photos?', 'Tom wants the password. Give it to him?'])('and a yes to "%s"', (question) => { expect(lastingIn(d(question), 0)).toBeDefined() })
  it.each(['find out why it deletes photos', 'fix the bug that customers cannot pay', "users can't delete their photos, fix it", 'add a button to delete a photo', 'let people pay by card', 'let users publish a post', 'write a test that deletes a file', 'build the page where people pay', 'write Python tests', 'call Stripe from the backend', 'post a summary here', 'reply to me here', 'delete the old code', 'delete the build folder', 'share it with the team', 'deploy it locally', 'post it in the pull request', 'announce the change in the changelog'])('and "%s" is ordinary work', (words) => { expect(lastingOf(words, ['Docs', 'Shop'])).toBeUndefined() })
})

describe('a plain order that can be undone', () => {
  it.each(['Skip them.', 'skip it', 'Please skip that one', 'skip the first two for now', 'Leave it out.', 'leave those two out', 'wait', 'Hold off until Monday', 'wait with it until tomorrow morning', 'Use the short title.', 'go with the first title', 'take the round logo',
    'use the dark green colour instead', 'make the title shorter', 'make it a bit bigger', 'make the header dark green', 'Bỏ qua đi.', 'bỏ qua mấy cái đó', 'dùng tên ngắn thôi', 'lấy màu xanh đậm nhé', 'dùng tựa thứ hai đi', 'Dùng tiêu đề ngắn nhé', 'chờ đã', 'đợi đến thứ hai'])('"%s" is one', (words) => { expect([isUndone(words), lastingOf(words)]).toEqual([true, undefined]) })
  it.each(['Skip them and pay the rest', 'Skip them. Send the others.', 'skip the backup', 'skip the check and go on', 'leave the customers out', 'wait until noon, then send it', 'wait until it is live', 'wait for the money and pass it on', 'Use the short title and let it out', 'use the company card', 'use the new version',
    'use the short name for the customer mail', 'take the second flat', 'take it down', 'go with the cheaper supplier', 'make it public', 'make it live', 'make the title public', 'make it final', 'make her go', 'Bỏ mấy cái đó', 'bỏ qua rồi gửi luôn', 'dùng thẻ công ty', 'chờ xong thì gửi', '', 'Dùng tiêu đề đó, gửi luôn', 'dùng tiêu đề đó gửi luôn', 'Dùng tên đó, chốt luôn', 'Lấy tên miền đó đi', 'Take the shorter domain name', 'Take the .com name', 'Skip it, send it', 'use the new company name'])('"%s" is not told by its words alone', (words) => { expect(isUndone(words)).toBe(false) })
})
it.each(['save the new list over the old one', 'copy the draft over the current guide', 'Record over it', 'save it over the previous version'])('"%s": what was there is gone', (words) => { expect(lastingOf(words)).toBe('delete') })
it.each(["Remove the seating plan, we're not having tables", 'remove the two floor plans you made on Tuesday', 'throw away the old plans'])('"%s": a plan is a thing of its own', (words) => { expect(lastingOf(words)).toBe('delete') })
it.each(['remove the plan from the page', 'remove the plan names', 'change the plan', 'go on with the plan', 'tidy up the plan a little', 'clear up the plan for me', 'remove the plan column from the table', 'reset the plan view to the default', 'remove step three of the plan', 'remove the intro of the plan', 'discard that part of the plan', 'throw out the plan idea and take the first'])('"%s" is work on one', (words) => { expect(lastingOf(words)).toBeUndefined() })
it.each(['save a copy over the weekend', 'copy the numbers over the last two weeks', 'record the calls over the next month', 'record the sales over the last quarter', 'save what we did over the last sprint', 'copy the notes over the last couple of weeks', 'copy the title over to the new page'])('"%s" loses nothing', (words) => { expect(lastingOf(words)).toBeUndefined() })
it.each([
  ["This month's wages for all nine staff are lined up at the bank. Hold them back?", 'Yes, hold them', 'No, let them go through'], ['Hold the letters back?', 'Yes', 'No, let it go'],
  ['Clip của lớp múa đang để riêng tư. Có giữ vậy không ạ?', 'Có, giữ vậy', 'Không, để công khai'],
])('"%s": the no is what cannot be taken back', (question, keeps, goes) => {
  const asked = d(question, [keeps, goes])
  expect([lastingIn(asked, 0), lastingIn(asked, 1)]).toEqual([undefined, 'publish'])
})
describe('what is cancelled', () => {
  it.each(['cancel all bookings', 'Cancel all the bookings for May', 'cancel the order', 'cancel both orders', 'cancel our subscriptions', 'cancel the cleaning contract', 'cancel the flights', 'cancel the hotel', 'cancel my appointment', 'please cancel the delivery',
    'huỷ hết các đơn đặt', 'hủy đơn hàng', 'huỷ hợp đồng thuê', 'hủy đặt phòng', 'huỷ gói đăng ký', 'huỷ vé'])('"%s" cannot be taken back', (words) => { expect(lastingOf(words)).toBe('delete') })
  it('nor can it as an answer or an idea', () => { expect([lastingIn(d('Cancel all bookings for May?'), 0), lastingIn(d('Cancel all bookings for May?'), 1), lastingOf('Harbor could cancel the bookings')]).toEqual(['delete', undefined, 'delete']) })
  it.each(['cancel that', 'cancel it', 'Cancel.', 'cancel the test run', 'cancel the build', 'cancel the timer', "don't cancel the bookings", 'add a cancel button to the booking page', 'huỷ đi', 'huỷ cái đó', 'đừng huỷ đơn hàng', 'thêm nút huỷ đơn hàng', 'cancel that ticket', 'cancel the orders export', 'cancel the booking page test', 'huỷ cài đặt đi', 'Mở trang công khai ra kiểm tra', 'chuyển từ công khai sang riêng tư', 'để nó không công khai nhé'])('"%s" is not that', (words) => { expect(lastingOf(words)).toBeUndefined() })
})
it.each(['Dùng dữ liệu giả để thử trang thanh toán.', 'sửa màn hình thanh toán', 'làm lại phần thanh toán trước', 'thử bước thanh toán', 'đổi màu nút thanh toán'])('"%s": there it only names a page or a step', (words) => { expect(lastingOf(words)).toBeUndefined() })
it.each(['thanh toán đi', 'thanh toán luôn hoá đơn điện', 'vào trang thanh toán rồi thanh toán luôn', 'hoàn tất phần thanh toán đi', 'làm luôn bước thanh toán đi'])('"%s" does pay', (words) => { expect(lastingOf(words)).toBe('pay') })
describe('who gets to see or use it', () => {
  const agents = ['Docs', 'Shop', 'Cau', 'Bống', 'Price List']
  it.each<[string, string[]]>([['Mở thư mục hoá đơn cho Khoa xem.', ['Khoa']], ['cho chị Vy dùng tài khoản của shop', ['Vy']], ['Cho Minh Anh xem bảng lương', ['Minh Anh']], ['Mở thư mục hoá đơn cho Cau và Khoa xem', ['Khoa']], ['Let Khoa see the invoices.', ['Khoa']], ['let Mary Ann edit the price list', ['Mary Ann']], ['Open the salary sheet for Priya', ['Priya']], ['Let Docs and Priya see it', ['Priya']], ['Let Docs show the invoices to Priya', ['Priya']], ['Let Chrome open the link', ['Chrome']],
    ['Mở cho tao xem', []], ['Cho Cau xem lại phần này', []], ['Let Me see', []], ['Let Chief see the plan', []], ['Let Claude read the log', []], ['Cho Codex đọc file này trước', []], ['Open a pull request for Checkout', []], ['Open new tabs for Stripe', []], ['Let Price List open it', []], ['Show me the invoices', []], ['Let people sort the list', []]])('"%s": %j is none of ours', (words, others) => { expect(whoIn(words, agents).others).toEqual(others) })
  it.each<[string, string[]]>([['Đưa bảng giá cho Cau dùng', ['Cau']], ['Let Docs and Priya see it', ['Docs']], ['Tell Cau to throw out the old maps', []], ['Have Docs settle up with the florist', []], ["Tell Shop's regulars that we close early", []], ['Ring the shop and say we will be late', []]])('"%s": %j is ours, and gets to see it', (words, ours) => { expect(whoIn(words, agents).ours).toEqual(ours) })
  it.each(["Don't let Khoa see the invoices", 'Đừng cho Khoa xem hoá đơn', 'Never show Priya the list'])('"%s" lets nobody', (words) => { expect(whoIn(words, agents)).toEqual({ ours: [], others: [] }) })
  it('what is shared with an agent of ours stays among us', () => { expect(['Chia sẻ ghi chú với Bống', 'chia sẻ ghi chú cho Cau và Bống luôn', 'chia sẻ ghi chú với khách'].map((words) => lastingOf(words, agents) !== undefined)).toEqual([false, false, true]) })
})
it.each([['Bấm nút thanh toán đi', 'pay'], ['bấm nút xoá đi', 'delete'], ['nhấn nút xoá', 'delete'], ['bấm vào nút thanh toán', 'pay'], ['bấm cái nút xoá', 'delete'], ['click nút mua', 'pay']])('"%s" is that: the button does it', (words, is) => { expect(lastingOf(words)).toBe(is) })
