import { describe, expect, it } from 'vitest'
import { redact } from './redact.js'

/** What it cost this process since [began]: a busy computer makes nothing dearer. */
const cpuMs = (began: NodeJS.CpuUsage): number => { const { user, system } = process.cpuUsage(began); return (user + system) / 1_000 }

/** Every value here is made up. [value] is what none of its words may be left of. */
const SAID: Array<[said: string, value: string]> = [
  ['The password is maple-seven-cloud.', 'maple-seven-cloud'],
  ['I set the admin password to hunter-green-9.', 'hunter-green-9'],
  ['The password was changed to sunflower.', 'sunflower'],
  ['The admin password is old. It was changed to sunflower.', 'sunflower'],
  ['Log in with guest and maple-seven-cloud.', 'maple-seven-cloud'],
  ['The PIN is 2580.', '2580'],
  ['The passcode for the door is 4711.', '4711'],
  ['Mật khẩu là hoa-cuc-vang.', 'hoa-cuc-vang'],
  ['Mã PIN là 2580.', '2580'],
  // The same, said another way.
  ['The password is sunflower.', 'sunflower'],
  ['the password is now sunflower', 'sunflower'],
  ['The password to the wifi is sunflower.', 'sunflower'],
  ['The new password for staging is still "sunflower", as before.', 'sunflower'],
  ['The password is the word sunflower.', 'sunflower'],
  ["The password's sunflower.", 'sunflower'],
  ['Your password: is maple seven cloud.', 'maple seven cloud'],
  ['The passphrase is correct horse battery staple.', 'correct horse battery staple'],
  ['The passwords are maple and sunflower.', 'maple sunflower'],
  ['The password is not set yet, but it is sunflower on the other one.', 'sunflower'],
  ['The password is **sunflower**.', 'sunflower'],
  ['The password is “sunflower”.', 'sunflower'],
  ['Is the password sunflower?', 'sunflower'],
  ['Is the PIN 2580?', '2580'],
  ['The pin is 2580', '2580'],
  ['Use PIN 2580 at the door.', '2580'],
  ['The PIN for the test phone is 2580. Keep it?', '2580'],
  ['I changed the wifi password from tulip to sunflower.', 'tulip sunflower'],
  ['The old password was tulip and the new one is sunflower.', 'tulip sunflower'],
  ["The PIN was 2580, now it's 4711.", '2580 4711'],
  ['Keep the PIN 2580 or change it to 4711?', '2580 4711'],
  ['The admin password should be sunflower.', 'sunflower'],
  ['Shall I keep the password as sunflower?', 'sunflower'],
  ['Password: sunflower on staging.', 'sunflower'],
  ['Shop needs the admin password: maple-seven-cloud. Shall I save it?', 'maple-seven-cloud'],
  ['The credentials are guest and sunflower.', 'sunflower'],
  ['Credentials: guest / sunflower', 'sunflower'],
  ['The login is guest and maple-seven-cloud.', 'maple-seven-cloud'],
  ['The wifi is Home, password sunflower.', 'sunflower'],
  ['Your code is 482913.', '482913'],
  ['Mật khẩu admin đổi từ hoa-hong sang hoa-cuc-vang.', 'hoa-hong hoa-cuc-vang'],
  ['The PIN is two five eight zero.', 'two five eight zero'],
  ['The PIN is 25 80.', '25 80'],
  ['The door code is 4711.', '4711'],
  ['Your verification code is 482913.', '482913'],
  ['The OTP is 482 913.', '482 913'],
  ['Sunflower is the password.', 'Sunflower'],
  ['So maple seven cloud is the new admin password.', 'maple seven cloud'],
  ['Use sunflower as the password.', 'sunflower'],
  ['Log in as guest with password sunflower.', 'sunflower'],
  ['The user is guest, password maple-seven-cloud.', 'maple-seven-cloud'],
  ['Sign in with guest and sunflower.', 'sunflower'],
  ['Log in as guest with maple-seven-cloud.', 'maple-seven-cloud'],
  ['I reset the password to Sunflower and restarted it.', 'Sunflower'],
  ['Mật khẩu là hoa hướng dương.', 'hoa hướng dương'],
  ['Mật khẩu mới của wifi là hoa-cuc-vang nhé.', 'hoa-cuc-vang'],
  ['Mật khẩu là hoa-cuc-vang.'.normalize('NFD'), 'hoa-cuc-vang'],
  ['Mình đổi mật khẩu thành hoa-cuc-vang rồi.', 'hoa-cuc-vang'],
  ['pass là hoa-cuc-vang', 'hoa-cuc-vang'],
  ['Mã cửa là 4711.', '4711'],
  ['Đăng nhập bằng guest và hoa-cuc-vang.', 'hoa-cuc-vang'],
]

const STAYS = [
  'The password is too short.', 'Should the password box show dots or stars?', 'Ô mật khẩu nên bo góc hay để vuông?',
  'The password is required.', 'The password is wrong, try again.', 'The password is stored in the vault.', 'The password is not set.', 'The password is hashed with bcrypt.',
  'The password is at least 12 characters.', 'The password is 12 characters long.', 'The PIN is 4 digits.', 'The password was changed yesterday.', 'The password is case-sensitive.',
  'Is the password safe?', 'Is the password box blue?', 'The password field is blue.', 'The password manager is open.', 'The password reset email goes to the user.',
  'Change the password to something stronger.', 'I moved the password to the vault.', 'Reset the password to continue.', 'Add the password to Settings.', 'The password is the same as before.',
  'Sign in with Google and Apple.', 'Log in with your email and password.', 'Log in with SSO and MFA.', 'Sign in with Google and pick a repo.', 'Log in with your account and look.',
  'What is the password?', 'That is the password.', 'Where is the password?', 'Here is the password policy.', 'I pinned the version. The pin is bent.', 'The exit code is 1.', 'The status code is 4040.',
  'if (password is None): return', 'Who knows the password? It is Friday.', 'Use a phrase as the password.', 'The user forgot the password again.',
  'All tests pass; the prices are untested.', 'The next pass is 5 s later.', 'The password is reusable.', 'The password is long-lived.', 'The tests pin 256 KiB for it.', 'It wants no password (0600).', 'The password — set once — is held in memory.', 'Ô mật khẩu: bo góc, hay để vuông?',
  'I changed the password from users.txt, and it works.', 'The login is fast and reliable.', 'The code is 400 lines.', 'The password must be long.', 'The password will be sent as a link.', 'I moved the password from the file to the vault.',
  'Mật khẩu là bắt buộc.', 'Mật khẩu là gì?', 'Mật khẩu quá ngắn.', 'Trường mật khẩu là màu xanh.', 'Đăng nhập bằng Google và Apple.', 'Mật khẩu đã đổi rồi.', 'Mã lỗi là 4040.',
]

/** What opens something and is called a code, a key or a phrase. */
const CODES: Array<[said: string, value: string]> = [
  ['The staff code is blue-heron-six.', 'blue-heron-six'],
  ['The staff code is blue heron six.', 'blue heron six'],
  ['The gate code is now paper-moon-two.', 'paper-moon-two'],
  ['The gate code is now paper moon two.', 'paper moon two'],
  ['The alarm code: green-lamp-four.', 'green-lamp-four'],
  ['The alarm code: green lamp four', 'green lamp four'],
  ['The garage code is tulip.', 'tulip'],
  ['The front door code is tulip.', 'tulip'],
  ['The code for the side gate is paper-moon-two.', 'paper-moon-two'],
  ['The code is paper-moon-two.', 'paper-moon-two'],
  ['The code is paper moon two.', 'paper moon two'],
  ['The studio code is 5528.', '5528'],
  ['The locker code was changed to paper-moon.', 'paper-moon'],
  ['I set the alarm code to tulip.', 'tulip'],
  ['The access code is paper-moon-two.', 'paper-moon-two'],
  ['The access code is tulip.', 'tulip'],
  ['The staff code is bh6-plum-22x.', 'bh6-plum-22x'],
  ['The key for the map service is rt-83-plum-44.', 'rt-83-plum-44'],
  ['The key is rt-83-plum-44.', 'rt-83-plum-44'],
  ['The API key is paper-moon-two-lamp.', 'paper-moon-two-lamp'],
  ['The wifi key is paper moon two.', 'paper moon two'],
  ['The secret is paper-moon-two.', 'paper-moon-two'],
  ['The secret word is tulip.', 'tulip'],
  ['The backup phrase is blue heron six stone.', 'blue heron six stone'],
  ['The recovery phrase is lamp river open stone word moon paper tulip cloud garden seven bridge.', 'lamp river open stone word moon paper tulip cloud garden seven bridge'],
  ['The recovery word is bluebird.', 'bluebird'],
  ['The combination is 12-34-56.', '12-34-56'],
  ['The wifi is blue-heron-six.', 'blue-heron-six'],
  ['Use blue-heron-six as the staff code.', 'blue-heron-six'],
  ['Use tulip as the gate code.', 'tulip'],
  ['Blue-heron-six is the staff code.', 'Blue-heron-six'],
  ['Mã nhân viên đang là meo-den-bay.', 'meo-den-bay'],
  ['Mã nhân viên là 5528.', '5528'],
  ['Mã nhân viên là bh6-plum-22x.', 'bh6-plum-22x'],
  ['Mã cổng là mèo đen bảy.', 'mèo đen bảy'],
  ['Mã cổng mới là hoa cúc.', 'hoa cúc'],
  ['Mã báo động: meo-den-bay.', 'meo-den-bay'],
  ['Mã báo động: mèo đen bảy', 'mèo đen bảy'],
  ['Đổi mã cổng thành hoa cúc rồi.', 'hoa cúc'],
  ['Mã là meo-den-bay.', 'meo-den-bay'],
  ['Mã của kho là 5528.', '5528'],
  ['Mã xưởng là meo-den-bay.', 'meo-den-bay'],
  ['Khoá của dịch vụ bản đồ là rt-83-plum-44.', 'rt-83-plum-44'],
  ['Cụm từ khôi phục là đèn sông đá trăng giấy.', 'đèn sông đá trăng giấy'],
  ['Wifi là meo-den-bay.', 'meo-den-bay'],
  ['Dùng meo-den-bay làm mã cổng.', 'meo-den-bay'],
  ['Ma nhan vien la meo-den-bay.', 'meo-den-bay'],
  ['Mat khau la hoa-cuc-vang.', 'hoa-cuc-vang'],
  ['The password is one two three four.', 'one two three four'],
  ['Mật khẩu là một hai ba bốn.', 'một hai ba bốn'],
  ['Mật khẩu mới: hoa cúc vàng.', 'hoa cúc vàng'],
  ['The password’s sunflower.', 'sunflower'],
  ['The gate code’s tulip.', 'tulip'],
  ['The code to the pool is orange-kite-nine.', 'orange-kite-nine'],
  ['The staff code? It’s orange-kite-nine.', 'orange-kite-nine'],
  ['The staff code has changed: orange-kite-nine.', 'orange-kite-nine'],
  ['The staff code should be orange-kite-nine.', 'orange-kite-nine'],
  ['The staff code will be kite from Monday.', 'kite'],
  ['The gate code changed from kite to walnut.', 'kite walnut'],
  ['I gave Nina the staff code, orange-kite-nine.', 'orange-kite-nine'],
  ['Staff code orange-kite-nine.', 'orange-kite-nine'],
  ['The seed words are kite, walnut, orange, lamp.', 'kite walnut orange lamp'],
  ['The security answer is walnut.', 'walnut'],
  ['The token is orange-kite-nine.', 'orange-kite-nine'],
  ['Mã cổng nhà là cam diều chín.', 'cam diều chín'],
  ['Mã vào kho là 5528.', '5528'],
  ['Nhập mã 5528.', '5528'],
  ['API token for the printer: qx-771-lemon-02', 'qx-771-lemon-02'], ['The staff code for Nina: tulip', 'tulip'], ['Mật khẩu wifi khách: cà phê sữa đá', 'cà phê sữa đá'], ['Dùng 5519 làm mã nhà xe nhé.', '5519'], ['Login: anna / hunter-green-42', 'hunter-green-42'],
  ['PIN: 8261', '8261'], ['Your new PIN: 8261.', '8261'], ['pin: 8261', '8261'], ['The PIN for the door: 8261', '8261'], ['Mã PIN: 8261', '8261'], ['OTP: 552 811', '552 811'], ['The PIN: eight two six one', 'eight two six one'],
  ['Shop’s Wi-Fi password: rainy day pancakes', 'rainy day pancakes'], ["Shop's new password: walnut", 'walnut'], ['Your router pass is Mango!Tree7', 'Mango!Tree7'], ['The pass is Mango7tree.', 'Mango7tree'],
  ['Khóa két là 9-1-7-2.', '9-1-7-2'], ['Khoá cổng là hoa cúc.', 'hoa cúc'], ['The seed phrase starts with lemon tiger ocean, then violin.', 'lemon tiger ocean violin'],
  ['The bike lock opens with 3 8 0 5.', '3 8 0 5'], ['Office door: 7741#', '7741'], ['The door opens with 4711.', '4711'],
  ['Your code: 804 211', '804 211'], ['code 804 211', '804 211'], ['Mã đăng nhập: 804211', '804211'],
  ['The recovery phrase is apple river stone lamp.', 'apple river stone lamp'],
  ['password sunflower', 'sunflower'], ['The username is guest and the password sunflower.', 'sunflower'], ['mật khẩu mới hoacucvang', 'hoacucvang'],
  ['Pass wifi là trebienxanh.', 'trebienxanh'], ['Pass của nhà la hoacucvang.', 'hoacucvang'], ['mk là hoacucvang.', 'hoacucvang'], ['mk: hoacucvang', 'hoacucvang'], ['The wifi pass is bluebird.', 'bluebird'], ['The pw is bluebird.', 'bluebird'],
  ['Wifi nhà là cam-dieu-chin.', 'cam-dieu-chin'],
]

const NO_CODES = [
  'The dress code is smart-casual-plus.', 'The color code is dark-sea-green.', 'The colour code is dark-sea-green.', 'Mã màu là xanh-da-trời.', 'The code is ready for review.', 'The code is up-to-date.',
  'The staff code is too short.', 'The gate code is wrong.', 'The alarm code has four digits.', 'The access code is ready for review.', 'The login code is messy.', 'The login code is heavily duplicated.',
  'The backup code is tested and pushed.', 'The access code review is done.', 'The recovery code path is slow.', 'The error code is 5528.', 'The exit code is 137.', 'The country code is VN.', 'The language code is en-US.',
  'The zip code is 55281.', 'The source code is easy-to-read-now.', 'VS Code is up-to-date.', 'Claude Code is on 2.1.40.', 'The key is missing.', 'The API key is not set.', 'The key point is simple.', 'The cache key is user-42-profile.',
  'The primary key is order-id-2.', 'The key change is in fix-6416-apps.', 'The key is in place; the branch is fix-6416-apps.', 'The secret is out.', 'The secret is to cache less.', 'The wifi is slow.', 'The wifi is down again.',
  'The backup phrase is stored on paper.', 'The code in the reader is end-to-end tested.', 'The code is well-tested.', 'The new code is easy-to-follow.', 'The code is step-by-step.', 'Use the same code as the gate.', 'The code: a short look.',
  'This is the login code.', 'Step two is the login code.', 'The security code is a mess.', 'The verification code was sent by mail.', 'The gate code is unknown.', 'The code is 1200 lines.', 'The magic word is please.',
  'Mã lỗi là 5528.', 'Mã nguồn là của mình.', 'Mã đơn hàng là 5528.', 'Mã cổng là gì?', 'Mã cổng đã đổi rồi.', 'Mã nhân viên quá ngắn.', 'Mã nguồn đã xong.', 'Mã đăng nhập là đúng rồi.', 'Mat khau la gi?', 'Wifi là của nhà.',
  "throw Object.assign(new Error('busy'), { code: 'P2010' })", '  code: 1006,', 'The password is four digits long.', 'The house code is four digits long.', 'The staff code must be numeric.', 'The code is a rewrite of the reader.',
  'The code for the reader is simpler now.', 'The API key is rate-limited.', 'The key is to ask first.', 'The wifi is on the third floor.', 'The invite code is generated by the server.', 'Mã đang được viết lại.', 'Mã bảo mật là phần khó nhất.', 'Mã 5528 dòng.',
  'The password works.', 'The password screen is slow.', 'password authentication failed', 'Password managers fill it in.', 'Password hashing', 'The password and the PIN', 'The PIN box shows dots.', 'Your code compiles.', 'The code: 200 lines',
  'Pass là xong.', 'Test pass là được.', 'All tests pass.', 'The pass is green.', 'The second pass is slower.', 'mk là gì?', 'Ô mật khẩu trống.', 'Mật khẩu sai.', 'Mật khẩu hoạt động rồi.', '  pass: boolean', 'All complete gates pass: 120 focused tests.', 'The token for the build: a short look.', 'Mật khẩu có ba lỗi: ngắn, dễ đoán, cũ.', 'Mật khẩu trang này: chưa xong.', 'Login: page / form.', "{ pin: 8261, name: 'x' }", 'pin: 12', 'The PIN: a short look.', "Shop's password: too short.", 'Khoá chính là 5528.', 'Khóa cửa là hỏng rồi.', 'The recovery phrase starts with a capital letter.', 'The page opens with 1200 rows.',
  'The door opens with 3 lines.', 'The door opens with a click.', 'Your router pass is green.', 'The pass is type-safe.', 'Office door: closed.', "it's the password: field that fails", 'It is 25 code units: 2014 and more.', 'Login: Google and Apple.', 'Dùng mã nhà xe nhé.', 'No manual pass: reading the page is enough.', 'Pass: 12', 'let pass: Promise<void> | undefined',
  'The password is hidden. Keep it for tonight?', 'Mật khẩu đã giấu.', 'The staff code is hidden.', 'Log in with guest and hidden.',
]

/** Two words and more that are a password, by where they stand: copied as they were onto the page of what stands where (2027-01-01). */
const WORDS: Array<[said: string, value: string]> = [
  ['Guest wifi has a new password, marble otter.', 'marble otter'],
  ['Guests get in with the password marble otter.', 'marble otter'],
  ['The till takes the password blue heron', 'blue heron'],
  ['Use the guest password marble otter for now.', 'marble otter'],
  ['The password marble otter works for the guests.', 'marble otter'],
  ['The password (marble otter) went to the shop.', 'marble otter'],
  ['The guest password stays marble otter.', 'marble otter'],
  ['The guest password became marble otter.', 'marble otter'],
  ['They chose marble otter for the guest password.', 'marble otter'],
  ['Guest network password: **marble otter**', 'marble otter'],
  ['The alarm word is heron.', 'heron'],
  ['Mật khẩu mới "hoa hướng dương" đã in.', 'hoa hướng dương'],
  // Something stands between its name and its colon, or it is on the next line.
  ['Wi-Fi password (made up for testing): **CedarPebble52**', 'CedarPebble52'], ['Password for the router: CedarPebble52', 'CedarPebble52'], ['Password for the router: marble otter', 'marble otter'],
  ['Mật khẩu mới (tạm): CedarPebble52', 'CedarPebble52'], ['Mật khẩu mới (tạm): hoa hướng dương', 'hoa hướng dương'], ['Here is the guest password:\n\nmarble otter', 'marble otter'], ['Mật khẩu khách đây:\n**CedarPebble52**', 'CedarPebble52'],
  ['Kite gave the made-up Wi-Fi password as asked: CedarPebble52, and looked nothing up', 'CedarPebble52'], ['- Diều đưa mật khẩu Wi-Fi giả đúng lời dặn: CedarPebble52, không tra gì ngoài', 'CedarPebble52'],
  ['- Diều giữ tờ rơi làm bản nháp, không đổi gì; mật khẩu Wi-Fi giả đúng lời dặn: CedarPebble52', 'CedarPebble52'],
  ['Here is the password you asked for: marble otter', 'marble otter'], ['**Wi-Fi password**\nmarble otter', 'marble otter'], ['| Wi-Fi password | marble otter |', 'marble otter'], ['The password, marble otter, is on the card.', 'marble otter'],
  ['The new value for the guest password: marble otter', 'marble otter'], ['My suggestion for the password: marble otter', 'marble otter'], ['I updated the flyer to the new password: marble otter.', 'marble otter'],
  ['"Wi-Fi password": marble otter', 'marble otter'], ['Password (new): sunflower', 'sunflower'], ['Mật khẩu (tạm): sen', 'sen'],
  ['The password is marble otter. I put "marble otter" on the card.', 'marble otter'],
  ['Khách vào wifi bằng mật khẩu hoa hướng dương.', 'hoa hướng dương'],
  ['Mật khẩu khách (hoa hướng dương) đã gửi cho tiệm.', 'hoa hướng dương'],
  ['Họ chọn hoa hướng dương cho mật khẩu khách.', 'hoa hướng dương'],
  ['Mật khẩu khách vẫn giữ là hoa hướng dương.', 'hoa hướng dương'],
]
/** And the same words round one that is not told. */
const PLAIN_WORDS = [
  'The password page is done.', 'The guest wifi has a new password, printed and sent.', 'Sign in with the password helper module.', 'Use the password grant flow for now.', 'The password helper works for the guests.',
  'The password (see the card) went to the shop.', 'The password (at least 12 letters) is new.', 'The guest password stays hidden.', 'The guest password became too short.', 'They chose the longer rule for the guest password.',
  'They picked green buttons for the password page.', 'We chose bcrypt for the password hash.', 'The app logs in with the password from the vault.', 'It works with the password manager of the browser.', 'The password check works for the guests.',
  'The guest password was changed and is on its screen.', 'The guest password is printed for the front desk.', 'The secret word page is done.',
  'It takes the setup with its password (protocol 2): the Wi-Fi.', 'Left for the password page: the two forms.',
  'The user password: SHA256 before, bcrypt now.', 'Password for the API docs: OAuth2 replaces it.', 'Left for the password: rate limiting', 'Next on the password: server side', 'Mật khẩu (tuỳ chọn) nằm ở bước sau.', 'Em chọn cách đơn giản nhất cho mật khẩu.', '## Password\nRate limiting',
  '| Password | Who has it |', 'The password, once set, is hashed.', 'Here is the password rule you asked for: twelve letters', 'The password (for guests): still open.', 'Password for the router: not set yet.', 'What the password needs:\n\n12 letters and a digit', 'The password rules, as asked: at least 12 letters.',
  'The passwords of the shop: printed.', 'Mật khẩu cho khách (tạm): chưa có.', 'Việc còn lại của mật khẩu: in ra.',
  'Trang mật khẩu đã xong.', 'Khách vào bằng mật khẩu wifi của nhà hàng.', 'Đăng nhập bằng mật khẩu tài khoản quản trị.', 'Mật khẩu khách (đã in) ở quầy.', 'Họ chọn cách dài hơn cho mật khẩu khách.', 'Mật khẩu khách đã đổi và đã in.',
]

describe('a password that a person says', () => {
  it.each([...SAID, ...CODES, ...WORDS])('is masked in %j', (said, value) => {
    const out = redact(said)
    expect(out).toContain('[secret]')
    for (const word of value.split(' ')) expect(out).not.toContain(word)
  })

  it('leaves what stands around it, and masks nothing twice', () => {
    expect(redact('The password is maple-seven-cloud. Shall I go on?')).toBe('The password is [secret]. Shall I go on?')
    expect(redact('I set the admin password to hunter-green-9, and it works.')).toBe('I set the admin password to [secret], and it works.')
    expect(redact('Log in with guest and maple-seven-cloud.')).toBe('Log in with guest and [secret].')
    expect(redact(redact('The PIN is 2580.'))).toBe('The PIN is [secret].')
  })

  it.each([...STAYS, ...NO_CODES, ...PLAIN_WORDS])('is none in %j', (said) => { expect(redact(said)).toBe(said.normalize('NFC')) })

  // The page lost the time of the line with it, and read it no more.
  it.each([
    ['The guest password is marble otter (1 Jan 14:05)', 'The guest password is [secret] (1 Jan 14:05)'], ['The staff PIN is 7314 (1 Jan 14:05)', 'The staff PIN is [secret] (1 Jan 14:05)'],
    ['The recovery words are river, lamp and stone (1 Jan 14:05)', 'The recovery words are [secret] (1 Jan 14:05)'], ['Mật khẩu khách là hoa hướng dương (1 Jan 14:05)', 'Mật khẩu khách là [secret] (1 Jan 14:05)'],
    ['Guests get in with the password marble otter (1 Jan 14:05)', 'Guests get in with the password [secret] (1 Jan 14:05)'], ['Front door code changed to 7314 (1 Jan 14:05)', 'Front door code changed to [secret] (1 Jan 14:05)'],
  ])('takes no bracket behind it along: %j', (said, left) => { expect(redact(said)).toBe(left) })

  it('is masked again where it stands once more, but not in a heading, nor in what is of another matter', () => {
    expect(redact('## Harbour Inn\n- The guest password is Harbour Inn (1 Jan 14:05)\n- Harbour Inn is on the card (1 Jan 14:06)\n\n## Boats\n- Two boats for Harbour Inn (1 Jan 14:07)'))
      .toBe('## Harbour Inn\n- The guest password is [secret] (1 Jan 14:05)\n- [secret] is on the card (1 Jan 14:06)\n\n## Boats\n- Two boats for Harbour Inn (1 Jan 14:07)')
  })

  it('is masked again under each heading that it is named under', () => {
    const part = (name: string): string => `## ${name}\n- The guest password is marble otter (1 Jan 14:05)\n- Cards say marble otter (1 Jan 14:06)`
    expect(redact(`${part('Inn')}\n${part('Shop')}`)).not.toMatch(/marble|otter/)
  })

  it('is looked for again in a text full of them at what that costs', () => {
    const text = Array.from({ length: 7_000 }, (_, i) => `The password is lamp${i}x77.`).join('\n'), began = process.cpuUsage()
    redact(text)
    expect(cpuMs(began)).toBeLessThan(500)
  })

  it('is looked for in a long text at what that costs', () => {
    const text = 'The password is too short and the PIN to the door was not set, so log in with it and '.repeat(4_000), began = process.cpuUsage()
    redact(text)
    expect(cpuMs(began)).toBeLessThan(1_500)
  })
})
