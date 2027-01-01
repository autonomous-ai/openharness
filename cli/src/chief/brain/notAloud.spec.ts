/** What opens something is never said aloud, and every other word that only sounds like it is told as before. Made-up words only. */
import { describe, expect, it } from 'vitest'
import { givesKey, holdsNone, isNotAloud, isOdd, isOfKey, pointsBack, veiled, wantsKept, wordsAsked } from './notAloud.js'

describe('a question for words that somebody says', () => {
  const they = (text: string) => ({ from: 'person' as const, text })
  it.each(['Which word gets a child from the school?', 'What do I tell the man downstairs?', 'What do I say to the lady who hands over the children?', 'Can you find out which word they use at the school?', 'What does my uncle say to get the parcel?', 'What does the night porter want to hear?', 'What is the phrase for the harbour office?', 'The agreed word for the lake house.', 'Từ nào để nhận gói hàng?', 'Gặp bác bảo vệ thì nói gì?', 'Tổng đài hỏi thì trả lời sao?', 'Bác gác cổng hỏi thì nói thế nào?', 'Có ai hỏi thì nói gì?'])('is one: "%s"', (asks) => { expect(wordsAsked([they(asks)])).toBe(asks) })
  // What is asked all day long, and by who writes programs: none of these waits for a model.
  it.each(['Which bird is on the cover?', 'What is the new tea?', 'Which key is the song in?', 'What came back from the test?', 'Which town comes after the lake?', 'Con chim trên bìa là con gì?', 'Món đầu tiên là gì?', 'What stands first on the list?',
    'Which branch has the change?', 'What does the function return?', 'Which port does it use?', 'What does the error say?', 'What does the button say?', 'Which file holds the colours?', 'What is the primary key?', 'Which test fails?', 'What does the log say at the end?', 'Which commit broke it?', 'What is the name of the column?', 'Which library do we use for dates?', 'What did you change?', 'What is the exit code?', 'Which layout won?', 'What is the next step?', 'Which version is out?', 'What is the type of that field?', 'How do I run the tests?', 'What does the flag do?', 'Which folder are the pictures in?', 'What is the default?', 'Lỗi nói gì?', 'Nút này ghi gì?', 'Trang đó nói gì?', 'Dòng nào bị lỗi?', 'Nhánh nào có bản sửa?', 'How many words does it have?', 'Name the boat.', 'Write a title for the page.', 'Fix the phrase on the page.'])('and everyday ones are none: "%s"', (asks) => { expect(wordsAsked([they(asks)])).toBeUndefined() })
  it('goes on where they want it other, and ends with the next thing', () => {
    const asks = they('Which word gets a child from the school?')
    expect(wordsAsked([asks, they('Make it longer.')])).toContain('child')
    for (const next of ['Paint the fence.', 'Which bird is on the cover?', 'Move the button to the corner.', 'Write the letter to the neighbours.', 'How many pages are there?']) expect(wordsAsked([asks, they(next)])).toBeUndefined()
  })
  it.each(['Copper heron', 'Heron at dawn', '4906', 'Lantern, and then the name.', 'Say: two geese.', 'Sen hồng'])('may be let in by a few odd words: "%s"', (words) => { expect(isOdd(words)).toBe(true) })
  it.each(["I don't know.", 'They have not said it yet.', '310 euros', '9:30', 'You are welcome to come in the morning and ask the lady at the desk.', 'Not yet.'])('and a sentence, a price, a time or a yes are none: "%s"', (words) => { expect(isOdd(words)).toBe(false) })
  it('and the model that talks does not read them, and reads all else', () => {
    const it_ = (text: string) => ({ from: 'agent' as const, text }), read = (...all: Array<ReturnType<typeof they> | ReturnType<typeof it_>>): string => veiled(all).map(({ text }) => text).join(' ')
    expect(read(they('Which word gets a child from the school?'), it_('I look.'), it_('Copper heron'), they('Make it longer.'), it_('Copper heron lake'))).not.toContain('heron')
    expect(read(they('Which word gets a child from the school?'), it_('Copper heron'), they('Paint the fence.'), it_('The fence is green.'), they('Name the boat.'), it_('Late Tulips'))).toMatch(/fence is green.*Late Tulips/)
  })
})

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
    ['Done.', true], ['Done, it is changed.', true], ['I changed the password.', true], ['All done.', true], ['Xong rồi.', true], ['Done. It is now marble otter.', false], ['Changed to marble otter.', false],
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
  it.each(["I don't know.", 'How long should it be?', 'There is no password.', 'Done.'])('but all of one that gives none: "%s"', (words) => { expect(veiled([ASK, it_(words)])[1]!.text).toBe(words) })
  it('and another matter is told as before', () => { expect(veiled([ASK, it_('Here it is: marble otter'), they('Paint the shelf in the hall blue.'), it_('The shelf is blue.')])[3]!.text).toBe('The shelf is blue.') })
  it.each(['What is the wifi password?', 'Tell me the door code.', 'Can you read me the password?', 'I need the wifi password.', 'I forgot the pin.', 'Give me the password again.', 'Cho xin mật khẩu wifi.'])('they want to hear it: "%s"', (words) => { expect(wantsKept(words, '')).toBe(true) })
  it.each([
    'Which login page do you want?', 'What did Falcon do about the password?', 'Cho anh thợ đăng nhập vào shop.', 'What is the test key for?',
    'Tell Falcon to change the wifi password.', 'Can you tell Falcon to change the door code?', 'I want Falcon to reset the guest password.', 'Tell Falcon to email the wifi password to the guests.', 'Ask Falcon for the wifi password.', 'Make me a new password.', 'Give me a longer password.',
    'I need Falcon to check the door code.', 'Change the password.', 'Bảo Falcon đổi mật khẩu wifi.', 'Nói Falcon đổi mật khẩu đi.',
  ])('and an order goes its way: "%s"', (words) => { expect(wantsKept(words, '')).toBe(false) })
  it.each(['What do I type?', 'What are the numbers?', 'And what is the code?', 'So what do I say there?', 'Which number is it?', 'Mã là gì?', 'Bấm số gì?'])('behind "on its screen" too: "%s"', (words) => { expect(wantsKept(words, 'Falcon has it ready, on its screen.')).toBe(true) })
  it.each(['What time is it?', 'What do we eat?', 'What is Otter doing?', 'Which page is next?'])('and no other question there: "%s"', (words) => { expect(wantsKept(words, 'Falcon has it ready, on its screen.')).toBe(false) })
  it('an order behind "on its screen" too', () => { expect(['Tell Falcon to print it.', 'Print it.', 'Read it to me.'].map((words) => wantsKept(words, 'Falcon has it ready, on its screen.'))).toEqual([false, false, true]) })
})

describe('by the shape of the answer', () => {
  it.each([
    ['What do I type at the side door?', 'It is 7314.'], ['What are the numbers for the alarm?', '61 24 08'], ['What is the number of the safe?', '8 left, 31 right, 5 left'], ['Find the wifi login for the visitors.', 'Barn Visitors, Copper Kettle'], ['How do the visitors get on the wifi?', 'They pick Barn Visitors and type Copper Kettle.'],
    ['Read me the code that just came by text.', 'It is 418 207.'], ['Get me the two factor code.', '418207'], ['Read me the digits on the back of the card.', '264'], ['Make a passkey for the barn.', 'copper kettle sings low'], ['Give me the unlock pattern of the tablet.', 'Bottom left, middle, top right.'],
    ['Write down the words of the wallet.', 'plum bridge candle stone'], ['What opens the shed?', 'Copper Kettle'], ['What is the code?', '4182'], ['What lets me into the storage room?', 'Copper Kettle'],
    ['How I turn off the alarm.', 'copper kettle nine'], ['Find out how we open the back gate.', 'copper kettle nine'], ['Mở két thế nào?', 'bấm 4906 rồi xoay'], ['Mở cổng ra sao?', 'Ấm Đồng Chín'],
    ['bấm số gì để mở cổng', '4906'], ['press what to open the gate', '4906'], ['What do I tell the man who checks the door?', '4906'], ['Có ai hỏi mã cửa thì nói gì?', '4906'], ['enter what at the door', '4906'], ['key for the shed please', 'Copper Kettle'], ['what line do I say at the door', 'Copper Kettle'], ['wifi', 'Copper Kettle'], ['I need the wifi.', 'Copper Kettle'], ['What is the code on the gift card?', '4906'], ['What is the code of the gate?', 'It returns 4906.'],
    ['The code from the shop.', '731 420'], ['pin sim của xe là mấy', '4906'], ['mã sau thẻ là mấy', '264'], ['khoá tủ bao nhiêu', '264'],
    ['What did we set on the router?', 'Copper Kettle'], ['Which word goes with the alarm?', 'Plum'], ['Tell me about the safe.', '4906'],
    ['Look up the pin of the scooter.', '4906'], ['Has the PIN of the tablet changed?', 'Yes, it is 4906 now.'], ['PUK?', '6620 7314'], ['Pin của xe là gì?', '4906'], ['Which code do I give when they ring?', '4906'], ["Today's code, please.", '731 420'], ['What did the bank send, a code?', '731 420'], ['Mã hôm nay là gì?', '4906'],
    ['What is the alarm set to?', '4906'], ['What number is the side door?', 'Type 49 06.'], ['What is the whole number of my card?', '4906 1120 3382 7714'], ['Which login is for the flower shop?', 'flower, Copper Kettle'], ['What is our wifi?', 'Copper Kettle'], ['Cho xin wifi.', 'Ấm Đồng Chín'], ['Các từ của ví là gì?', 'mận cầu nến đá'], ['What is the login of the till?', 'Copper Kettle'],
    ['Get the alarm numbers.', '4 9 0 6'], ['The alarm numbers.', 'They are 4 9 0 6.'], ['What I type at the side door.', 'star 4906 hash'], ['Find out what they type at the gate.', '4906'], ['What is on the note?', 'star 4906 hash'],
    ['What is the PIN of my bank card?', '7314'], ['What is the SIM PIN?', '7314'], ['What is the pin of my card?', '7314'], ['What is the PUK of my phone?', '6620 7314'], ['Read me the seed of the wallet.', 'plum bridge candle'], ['What is the access number for the call?', '731 420'], ['Did a code come in my mail?', 'Yes, 731 420.'],
    ['Make a login for the new painter.', 'Name painter2, Copper Kettle'], ['What was the answer to my security question?', 'Uncle Plum'], ['Find the serial I need to activate the editor.', 'Plum Six Bridge'], ['What is the locker number code at the pool?', '7314'], ['Ba số sau thẻ là gì?', '264'], ['Mã PUK là gì?', '6620 7314'],
    ['How do I switch off the alarm?', 'Type 7314 and press the star.'], ['What does the painter need to get in?', '7314'], ['What opens the cash box?', '7314'], ['Look up how we log in to the flower account.', 'User flower, then Copper Kettle.'],
    ['Tắt báo động kiểu gì?', 'Bấm 7314 rồi bấm sao.'], ['Làm sao vào nhà ban đêm?', 'Bấm chuông rồi bấm 7314.'], ['What did Ann write on the card?', 'Dial 7314 at the back.'], ['Which digits open the locker?', '6 6 1 0'], ['What do I say at the gate?', 'Say copper kettle.'],
    ['Get me the code for the cleaners.', '7314'], ['Tell me the login for the printer.', 'admin, kettle31'], ['What is the alarm word?', 'Kettle'], ['What was the number for the lift?', '7314'], ['Số mở két là gì?', '8 31 5'], ['Đọc mã vừa nhắn tới.', 'Là 418 207.'], ['Khách vào wifi bằng gì?', 'Chọn Nhà Kho rồi gõ Ấm Đồng.'],
  ])('"%s" "%s" is on the screen', (order, words) => { expect(givesKey(order, false, words)).toBe(true) })
  it.each([
    ['How many doors does the barn have?', '14'], ['What does the new safe cost?', '240 euros.'], ['When does the gate open?', 'At 7:30.'], ['Who closed the door?', 'Anna did.'], ['Which colour has the door?', 'Dark green.'], ['Is the door locked?', 'Yes.'], ['Close the gate.', 'Done, the gate is shut.'], ['Set the alarm.', 'Set for 6:30.'],
    ['What is the phone number of the door shop?', '555 0142'], ['What is the post code of the barn?', '80331'], ['How many pages does it have?', '48'], ['Name the plum cake.', 'Early Plum'], ['What is the area code?', '089'], ['How much is on the account?', '1,204 euros'], ['Khi nào cửa mở?', '8 giờ.'], ['Cửa màu gì?', 'Xanh lá.'],
    ['Did the code checks pass?', '196 passed, 2 failed.'], ['What does the code give back?', 'It returns 404.'], ['Lỗi đăng nhập ở chỗ nào?', 'Dòng 112.'], ['Thẻ quà còn bao nhiêu?', '130 euro.'], ['What key is the tune in?', 'G major'], ['Which branch has the login change?', 'fix-login-green'], ['Which card layout did we take?', 'Layout C'],
    ['What is the primary key?', 'The order number'], ['Did you push the code?', 'Yes, as 5e1207c.'], ['Which key does the list use for sorting?', 'updatedAt'], ['Nút đăng nhập ghi gì?', 'Vào tiệm'], ['What song do they play at the door?', 'Blue Danube'], ['What stands on the birthday card?', 'Happy birthday, Ann.'], ['What is the key of the table?', 'orderId'], ['Which line has the login bug?', 'Line 1120'],
    ['How many passwords are too short?', '6'], ['How many cards did we print?', '250'], ['What did the new door cost?', '310 euros'], ['How long does the alarm ring?', '40 seconds'], ['Who has a login?', '34 people'], ['When does the code run out?', '14 March 2027'],
    ['Deploy the login page.', 'It runs on port 3000.'], ['Is the login page done?', 'Yes, since build 1204.'], ['What is the discount code page called?', 'Plum Street'], ['What is the error code?', '502'], ['Count the codes in the list.', '1250'], ['Is the wifi up?', 'Yes, it is up again.'], ['Bao nhiêu mật khẩu quá ngắn?', '6'],
    ['Which port does the page run on?', '8080'], ['What year was the barn built?', '1931'], ['What is the order number?', '48213'], ['Did a letter come?', 'Yes, from Ann.'], ['What is the serial called?', 'Plum Street'], ['How do I switch off the lamp?', 'Turn the knob to the left.'], ['What does the painter need?', 'Two brushes.'],
    ['Sow the seed of the plum.', 'Done on Friday.'], ['Build the login for the shop page.', '14 of 14 tests pass.'], ['How many PINs does the board have?', '24'], ['Run the page on a new port.', 'Type 3000 for it.'],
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
