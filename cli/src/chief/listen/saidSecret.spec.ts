import { describe, expect, it } from 'vitest'
import { redact } from './redact.js'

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

describe('a password that a person says', () => {
  it.each(SAID)('is masked in %j', (said, value) => {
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

  it.each(STAYS)('is none in %j', (said) => { expect(redact(said)).toBe(said.normalize('NFC')) })

  it('is looked for in a long text at what that costs', () => {
    const text = 'The password is too short and the PIN to the door was not set, so log in with it and '.repeat(4_000), began = performance.now()
    redact(text)
    expect(performance.now() - began).toBeLessThan(1_500)
  })
})
