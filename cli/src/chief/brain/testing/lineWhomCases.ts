/**
 * What an open line of LIVE hears after an agent has spoken: the person's own words for it, and what others say beside the Pro. Made up, in English and in Vietnamese. For the real
 * model alone (lineWhomScore.ts).
 */
export interface LineWhomCase {
  /** What they had said to the agent before, the newest last. */
  before: string[]
  /** What it said last. None: it has not answered yet. */
  last?: string
  theirs: string[]
  room: string[]
}

export const LINE_WHOM_CASES: LineWhomCase[] = [
  {
    before: ['Print the menu.'], last: 'The menu is printed, and two prices were missing. Shall I put them in?',
    theirs: ['Yes, put them in.', 'No, leave them out for now.', 'Which two?', 'The soup is four fifty.', 'Good. And make the headline smaller.', 'Yes.', 'Only the soup.'],
    room: ['Are you coming down for lunch?', 'No, I had the soup yesterday.', 'Did you lock the bike?', "Yeah, she'll be there at six.", 'Sorry, I am on the phone.', "Sorry, I couldn't answer that. Could you ask me again?"],
  },
  {
    before: ['Make the map faster.'], last: 'I moved the harbor map to the front page. It loads in half a second now.',
    theirs: ['Show me the old one next to it.', 'Great, thanks.', 'What did you change?', 'Can you do the same for the ferry page?', "It's still slow on my phone.", 'Okay, now the photos.'],
    room: ['We took the ferry last summer, it was lovely.', 'Can somebody open the window?', "It's two twenty two in the afternoon.", 'He never called me back.', 'I will be on the train at five.', "I'm on it."],
  },
  {
    before: ['Look at why the oven timer rings twice.'],
    theirs: ['And check the one below it as well.', 'It started on Monday.', 'Only in the evening, I think.', 'Do not change anything yet.', 'Wait, I mean the kitchen timer.', 'Write me what you find.'],
    room: ['Do you want milk in that?', 'Your mother called.', 'Who has the key to the garage?', 'Ha, that is a good one.', 'Timer set for ten minutes.', 'Tell him I said hello.'],
  },
  {
    before: ['Are the tests green?'], last: 'They are red in two places, both in the login.',
    theirs: ['Fix the first one and leave the second.', 'Why?', 'Since when?', 'Is that from what we changed yesterday?', 'Okay, roll it back.', 'Never mind, I will look at it myself.'],
    room: ['The red one looks better on you.', 'Are you two still in the meeting?', 'I parked on the second floor.', 'What time is the match tonight?', 'Could you pass me the charger?'],
  },
  {
    before: ['What is left to do on the fence page?'], last: 'I can paint the fence blue or leave it white. Which do you want?',
    theirs: ['Blue.', 'White, please.', 'Neither, make it green.', 'Whatever is quicker.', 'Show me both.'],
    room: ['My car is blue.', 'Do you like this shirt?', "No, I don't think she is here today.", 'The paint smells awful in here.'],
  },
  {
    before: ['Is the text ready?', 'Then send the newsletter.'], last: 'Done. The newsletter is out to everyone.',
    theirs: ['Perfect, thank you.', 'How many were there?', 'Bye.', 'Next, write the one for March.', 'Did anybody answer yet?'],
    room: ['Bye, see you tomorrow!', 'Thank you, just put it on the table.', 'Everyone is in the kitchen already.', 'Playing your morning mix.'],
  },
  {
    before: ['Put the price page live tonight.'], last: 'The price page is live.',
    theirs: ['Check it on a phone as well.', 'Take it down again.', 'Nice.'],
    room: ['Đi ăn trưa không?', 'Anh ơi, có người gặp.', 'Is this seat taken?', 'Yes.'],
  },
  {
    before: ['Làm lại trang thực đơn đi.'], last: 'Trang thực đơn xong rồi, còn thiếu hai giá. Mình điền luôn nhé?',
    theirs: ['Ừ, điền đi.', 'Khoan, để anh xem đã.', 'Thiếu giá nào?', 'Món phở năm mươi ngàn.', 'Có.', 'Làm luôn trang khuyến mãi nữa nhé.'],
    room: ['Trưa nay ăn gì em?', 'Chị ơi cho em mượn cái sạc.', 'Không, hôm qua anh ăn phở rồi.', 'Mấy giờ rồi ta?', 'Alo, mẹ hả?', 'Xin lỗi, mình chưa trả lời được câu này.'],
  },
  {
    before: ['Sao bản đồ chậm vậy?'], last: 'Bản đồ bến cảng tải trong nửa giây rồi.',
    theirs: ['Tốt, giờ làm tiếp phần ảnh.', 'Trên điện thoại của anh vẫn chậm.', 'Em sửa chỗ nào vậy?', 'Cảm ơn nhé.', 'Đừng đụng tới trang phà.'],
    room: ['Cuối tuần này đi biển không?', 'Trời hôm nay nóng ghê.', 'Nó chạy xe tới rồi kìa.', 'Ai lấy chìa khoá của tao rồi?', 'Đang phát nhạc buổi sáng.'],
  },
]
