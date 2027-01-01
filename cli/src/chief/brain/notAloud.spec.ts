/** What opens something is never said aloud, and every other word that only sounds like it is told as before. Made-up words only. */
import { describe, expect, it } from 'vitest'
import { holdsNone, isNotAloud, isOfKey, pointsBack } from './notAloud.js'

describe('whether words are about what opens something', () => {
  it.each([
    'Make me a password for the guest wifi.', 'Give me a new passphrase.', 'Set a passcode for the tablet.', 'Make a PIN for the side door.', 'Pick a new pin.', 'What is the PIN code?', 'Two pins for the cleaners, please.', 'Create an API key for the map.',
    'Make a new key for the payment service.', 'What is the key to the safe?', 'I need an access token.', 'Make a token for the bot.', 'Give me the client secret.', 'What is the door code?', 'Make a code for the garage.', 'Read me the recovery words.', 'Make new backup codes.',
    'What is the combination of the safe?', 'Send me the login details.', 'What are the credentials?', 'Give me the one-time code.', 'Write me a seed phrase.',
    'Tạo mật khẩu wifi cho khách.', 'Đặt mã PIN mới.', 'Mã cửa là gì?', 'Tạo mã mở két.', 'Cho xin pass wifi.', 'Tạo khoá API cho bản đồ.', 'Lấy khóa mới cho máy chủ.', 'Đọc cụm từ khôi phục.', 'Tạo token mới.',
  ])('it is: "%s"', (words) => { expect([isOfKey(words), isOfKey(words.toUpperCase())]).toEqual([true, true]) })
  it.each([
    'Find a keyword for the page.', 'Write a recipe for a key lime pie.', 'Put it on the PIN board.', 'Name the three key points.', 'Pin it to the top.', 'Pin the note to the wall.', 'Order a rolling pin.', 'The key is to start early.', 'Which song is in the key of G?', 'Make the keyboard quieter.',
    'How many tokens did it use?', 'Write a secret santa note.', 'What is the secret to good bread?', 'Clean up the code.', 'Write code for the menu page.', 'Make the password field wider.', 'Fix the password reset page.', 'A discount code for spring.', 'Put a pin on the map.', 'Write a title for the story.',
    'Tìm từ khoá cho trang.', 'Viết bài cho khóa học nấu ăn.', 'Sửa mã của trang chủ.', 'Mã giảm giá cho mùa xuân.', 'Nhớ khoá cửa.', 'Làm ô mật khẩu rộng hơn.',
  ])('it is not: "%s"', (words) => { expect(isNotAloud(words)).toBe(false) })
  it('and words that the mask catches are, though they name nothing', () => { expect(isNotAloud(`It is sk-${'a1B2'.repeat(10)}.`)).toBe(true) })
  it.each([['Make it longer.', true], ['Another one, please.', true], ['Shorter.', true], ['Without digits.', true], ['Cho dài hơn.', true], ['Write the menu for Friday with soup, bread and two kinds of cake.', false], ['Paint the shelf blue.', false]])('"%s" is of what was there before: %s', (words, is) => { expect(pointsBack(words)).toBe(is) })
  it.each([
    ['The key is missing.', true], ['I need the API key for the map.', true], ['How long should the password be?', true], ['The token has expired, so the letters were not sent.', true], ['Thiếu khoá API nên chưa gửi được.', true],
    ['The password is marble otter.', false], ['The old key has expired. The new one is Early-Rain-31.', false], ['Here is the password: marble otter. Is that fine?', false], ['Mật khẩu là rái cá đỏ.', false], ['I changed the password to marble otter, as the old one was missing.', false],
  ])('"%s" holds none itself: %s', (words, is) => { expect(holdsNone(words)).toBe(is) })
})
