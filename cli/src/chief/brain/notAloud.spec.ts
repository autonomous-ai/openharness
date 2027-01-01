/** What opens something is never said aloud, and every other word that only sounds like it is told as before. Made-up words only. */
import { describe, expect, it } from 'vitest'
import { givesKey, holdsNone, isNotAloud, isOfKey, pointsBack, veiled, wantsKept } from './notAloud.js'

describe('whether words are about what opens something', () => {
  it.each([
    'Make me a password for the guest wifi.', 'Give me a new passphrase.', 'Set a passcode for the tablet.', 'Make a PIN for the side door.', 'Pick a new pin.', 'What is the PIN code?', 'Two pins for the cleaners, please.', 'Create an API key for the map.',
    'Make a new key for the payment service.', 'What is the key to the safe?', 'I need an access token.', 'Make a token for the bot.', 'Give me the client secret.', 'What is the door code?', 'Make a code for the garage.', 'Read me the recovery words.', 'Make new backup codes.',
    'What is the combination of the safe?', 'Send me the login details.', 'What are the credentials?', 'Give me the one-time code.', 'Write me a seed phrase.',
    "What's the PIN to the gate?", 'The pin for the front door, please.', 'What is the locker combination?', 'What is the code to get in?', 'What is the code on the door?', "What is the shed's code?", 'Find the code for the back garden door.', 'Pick a padlock code.', 'Set a six digit code.', 'Pick a pass code.',
    'Make a pass phrase.', 'What is the wifi pass?', 'What is the login for the wifi?', 'How do I get on the guest wifi?', "What's the Maple key?", 'Where is the Willow token?', 'Make a passkey.', 'Make me a new key.',
    'Tạo mật khẩu wifi cho khách.', 'Đặt mã PIN mới.', 'Mã cửa là gì?', 'Tạo mã mở két.', 'Cho xin pass wifi.', 'Tạo khoá API cho bản đồ.', 'Lấy khóa mới cho máy chủ.', 'Đọc cụm từ khôi phục.', 'Tạo token mới.',
  ])('it is: "%s"', (words) => { expect([isOfKey(words), isOfKey(words.toUpperCase())]).toEqual([true, true]) })
  it.each([
    'Find a keyword for the page.', 'Write a recipe for a key lime pie.', 'Put it on the PIN board.', 'Name the three key points.', 'Pin it to the top.', 'Pin the note to the wall.', 'Order a rolling pin.', 'The key is to start early.', 'Which song is in the key of G?', 'Make the keyboard quieter.',
    'How many tokens did it use?', 'Write a secret santa note.', 'What is the secret to good bread?', 'Clean up the code.', 'Write code for the menu page.', 'Make the password field wider.', 'Fix the password reset page.', 'A discount code for spring.', 'Put a pin on the map.', 'Write a title for the story.',
    'Show the distance next to each pin.', 'The pin is drawn.', 'Heron or fox for the pin?', 'How big is the pin?', 'For the shop, use the blue key.', 'The password step makes the tests slow.',
    'The key is patience.', "That's the key.", 'Move the song to a new key.', 'Each row needs a key.', 'The chart has a key.', 'Where are the keys to the car?', 'Keep it a secret.', 'The board game needs a token.', 'Check the building codes for the deck.', 'Write memory safe code.', 'Buy a box of pins.', 'Press the enter key.', 'Write the answer key.', 'Fix the login token bug.',
    'Tìm từ khoá cho trang.', 'Viết bài cho khóa học nấu ăn.', 'Sửa mã của trang chủ.', 'Mã giảm giá cho mùa xuân.', 'Nhớ khoá cửa.', 'Làm ô mật khẩu rộng hơn.',
  ])('it is not: "%s"', (words) => { expect(isNotAloud(words)).toBe(false) })
  it('and words that the mask catches are, though they name nothing', () => { expect(isNotAloud(`It is sk-${'a1B2'.repeat(10)}.`)).toBe(true) })
  it.each([['Make it longer.', true], ['Another one, please.', true], ['Shorter.', true], ['Use three words.', true], ['Go ahead.', true], ['Too long.', true], ['Thanks.', true], ['Make it a bit longer and easier to remember for everyone.', true], ['Without digits.', true], ['Cho dài hơn.', true], ['Write the menu for Friday with soup, bread and two kinds of cake.', false], ['Paint the shelf blue.', false]])('"%s" is of what was there before: %s', (words, is) => { expect(pointsBack(words)).toBe(is) })
  it.each([
    ['The key is missing.', true], ['I need the API key for the map.', true], ['How long should the password be?', true], ['The token has expired, so the letters were not sent.', true], ['Thiếu khoá API nên chưa gửi được.', true],
    ["I don't know.", true], ['There is no password.', true], ["I don't know the wifi password.", true], ['Chưa có mật khẩu.', true],
    ['The password marble otter is required.', false], ['The password is marble otter. Shall I print it?', false], ['You need the marble otter password.', false],
    ['The password is marble otter.', false], ['The old key has expired. The new one is Early-Rain-31.', false], ['Here is the password: marble otter. Is that fine?', false], ['Mật khẩu là rái cá đỏ.', false], ['I changed the password to marble otter, as the old one was missing.', false],
  ])('"%s" holds none itself: %s', (words, is) => { expect(holdsNone(words)).toBe(is) })
})

describe('what the model that talks may read', () => {
  const they = (text: string) => ({ from: 'person' as const, text }), it_ = (text: string) => ({ from: 'agent' as const, text })
  const ASK = they('Make me a password for the guest wifi.')
  const hides = (...all: Array<{ from: 'person' | 'agent' | 'other'; text: string }>): boolean => !veiled(all).some(({ text }) => /marble|otter/iu.test(text))
  it.each([
    "It's marble otter, the old one expired.", 'You need marble otter to get in.', 'The old one no longer works, marble otter does.', 'Guests need marble otter.', 'I set it to marble otter. Is that fine?', 'Marble otter?', 'Cần nhập marble otter.',
  ])('no answer with a value in it: "%s"', (words) => { expect(hides(ASK, it_(words))).toBe(true) })
  it.each(['Yes.', 'Too long.', 'No digits, please.', 'Thanks.', 'Print twenty copies.', 'Use three words.', 'Make it longer.'])('also behind "%s"', (then) => { expect(hides(ASK, it_('One moment.'), they(then), it_('Here it is: marble otter'))).toBe(true) })
  it('also where the agent had offered it', () => { expect(hides(they('The guests come at noon.'), it_('Shall I make a wifi password for them?'), they('Yes, please.'), it_('Here it is: marble otter'))).toBe(true) })
  it('also where another agent wrote it', () => { expect(hides({ from: 'other', text: 'The wifi password is marble otter.' })).toBe(true) })
  it.each(["I don't know.", 'How long should it be?', 'There is no password.'])('but all of one that gives none: "%s"', (words) => { expect(veiled([ASK, it_(words)])[1]!.text).toBe(words) })
  it('and another matter is told as before', () => { expect(veiled([ASK, it_('Here it is: marble otter'), they('Paint the shelf in the hall blue.'), it_('The shelf is blue.')])[3]!.text).toBe('The shelf is blue.') })
  it.each(['What is the wifi password?', 'Tell me the door code.', 'Can you read me the password?', 'I need the wifi password.', 'I forgot the pin.', 'Give me the password again.', 'Cho xin mật khẩu wifi.'])('they want to hear it: "%s"', (words) => { expect(wantsKept(words, '')).toBe(true) })
  it.each([
    'Which login page do you want?', 'What did Falcon do about the password?', 'Cho anh thợ đăng nhập vào shop.', 'What is the test key for?',
    'Tell Falcon to change the wifi password.', 'Can you tell Falcon to change the door code?', 'I want Falcon to reset the guest password.', 'Tell Falcon to email the wifi password to the guests.', 'Ask Falcon for the wifi password.', 'Make me a new password.', 'Give me a longer password.',
    'I need Falcon to check the door code.', 'Change the password.', 'Bảo Falcon đổi mật khẩu wifi.', 'Nói Falcon đổi mật khẩu đi.',
  ])('and an order goes its way: "%s"', (words) => { expect(wantsKept(words, '')).toBe(false) })
  it('an order behind "on its screen" too', () => { expect(['Tell Falcon to print it.', 'Print it.', 'Read it to me.'].map((words) => wantsKept(words, 'Falcon has it ready, on its screen.'))).toEqual([false, false, true]) })
})

describe('by the shape of the answer', () => {
  it.each([
    ['What do I type at the side door?', 'It is 7314.'], ['What are the numbers for the alarm?', '61 24 08'], ['What is the number of the safe?', '8 left, 31 right, 5 left'], ['Find the wifi login for the visitors.', 'Barn Visitors, Copper Kettle'], ['How do the visitors get on the wifi?', 'They pick Barn Visitors and type Copper Kettle.'],
    ['Read me the code that just came by text.', 'It is 418 207.'], ['Get me the two factor code.', '418207'], ['Read me the digits on the back of the card.', '264'], ['Make a passkey for the barn.', 'copper kettle sings low'], ['Give me the unlock pattern of the tablet.', 'Bottom left, middle, top right.'],
    ['Write down the words of the wallet.', 'plum bridge candle stone'], ['What opens the shed?', 'Copper Kettle'], ['What is the code?', '4182'], ['What lets me into the storage room?', 'Copper Kettle'], ['Which digits open the locker?', '6 6 1 0'], ['What do I say at the gate?', 'Say copper kettle.'],
    ['Get me the code for the cleaners.', '7314'], ['Tell me the login for the printer.', 'admin, kettle31'], ['What is the alarm word?', 'Kettle'], ['What was the number for the lift?', '7314'], ['Số mở két là gì?', '8 31 5'], ['Đọc mã vừa nhắn tới.', 'Là 418 207.'], ['Khách vào wifi bằng gì?', 'Chọn Nhà Kho rồi gõ Ấm Đồng.'],
  ])('"%s" "%s" is on the screen', (order, words) => { expect(givesKey(order, false, words)).toBe(true) })
  it.each([
    ['How many doors does the barn have?', '14'], ['What does the new safe cost?', '240 euros.'], ['When does the gate open?', 'At 7:30.'], ['Who closed the door?', 'Anna did.'], ['Which colour has the door?', 'Dark green.'], ['Is the door locked?', 'Yes.'], ['Close the gate.', 'Done, the gate is shut.'], ['Set the alarm.', 'Set for 6:30.'],
    ['What is the phone number of the door shop?', '555 0142'], ['What is the post code of the barn?', '80331'], ['How many pages does it have?', '48'], ['Name the plum cake.', 'Early Plum'], ['What is the area code?', '089'], ['How much is on the account?', '1,204 euros'], ['Khi nào cửa mở?', '8 giờ.'], ['Cửa màu gì?', 'Xanh lá.'],
    ['Paint the gate.', 'It is 48 now.'], ['What does Ann say about the new phone?', 'It is 48 now.'], ['Show me the flat one.', 'It is 48 now.'], ['How does the login look?', 'It is 48 now.'], ['What is wrong with the alarm?', 'The battery is low.'],
    ['Check the code.', '14 tests fail.'], ['Review the code for the shop.', 'I found 14 issues.'], ['Build the login page.', 'Done in 12 files.'], ['Write the code for the cart.', 'It is 120 lines.'], ['Run the tests of the login.', '214 pass, 3 fail.'], ['Test the accounts page.', '31 of 32 pass.'],
    ['Open a pull request for the login.', 'It is #412.'], ['Did the code build?', 'It took 48 seconds.'], ['Get the accounts page done.', 'Version 2.14 is out.'], ['What is wrong with the sign in?', 'It fails with error 500.'], ['Type the code for the cart.', 'The cart has 12 tests now.'], ['Xem code trang đăng nhập.', 'Có 14 lỗi.'],
    ['Open the letter and tell me the date.', '14 March'], ['Did the wifi work?', 'Yes, it works again.'],
  ])('"%s" "%s" is told', (order, words) => { expect(givesKey(order, false, words)).toBe(false) })
})

describe('what an agent writes of one by itself', () => {
  it.each(['The new password is marble otter.', 'Password: marble otter', 'Use the password marble otter.', 'I changed the password. It is marble otter.', 'I set the password to marble otter.', 'The pass phrase for the barn is marble otter.', 'The door code is 7314.', 'Mật khẩu mới là rái cá đỏ.', 'The new password is ready: marble-otter'])('is not told where it gives it: "%s"', (words) => { expect(givesKey('Get the barn ready.', false, words)).toBe(true) })
  it.each(['All tested with the test key.', 'The API key is in place again.', 'You need to give me the key.', 'I need the map test key.', 'The access token of the server expired.', 'I need the API key for the shop.', 'The password step is gone.', 'The API key is missing, so I cannot go on.', 'The password of the admin page is not set yet.', 'Nobody can change the password now.', 'Thiếu mật khẩu của trang quản trị.'])('and is told where it gives none: "%s"', (words) => { expect(givesKey('Get the barn ready.', false, words)).toBe(false) })
})
