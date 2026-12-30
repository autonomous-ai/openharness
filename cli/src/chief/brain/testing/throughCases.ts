/**
 * What a person says to Chief on the light, and whether they are through with it: made up, in English and in Vietnamese. For the real model alone
 * (throughScore.ts): how often it tells who has stopped in the middle (prompts/through.md) as a person would, and how long the microphone waits then.
 */
export interface ThroughCase { said: string; isThrough: boolean; /** What Chief had said last. */ before?: string }
const all = (isThrough: boolean, before: string | undefined, ...said: string[]): ThroughCase[] => said.map((one) => ({ said: one, isThrough, ...(before !== undefined && { before }) }))

export const THROUGH_CASES: ThroughCase[] = [
  ...all(true, undefined, "What's going on?", 'Is the build done?', 'Which one needs me first?', 'what is new with the shop', 'Tell docs to use the short title.', 'Ask the planner how long the fence takes.', "Can you, um, can you tell the painter to stop?",
    'How many pages are there?', 'Did the garden team push the new map?', 'Give me the update.', 'Tell the painter to stop and wait for me.', "What's the ferry one doing right now?", 'Any news from the bakery?', 'Send it to the planner', 'I want the docs agent to write a page about the new map.',
    'Tell website the blue is too dark and it should be lighter.', 'Why is the shop so slow today?', 'Read me the last one again.', 'So what do we do about the ferry?', 'And what about the garden?', "Let's talk about the shop.", 'Remind me tomorrow at nine.',
    'Tell the planner that I moved the meeting to Friday.', 'Is anybody stuck?', 'Can you make the voice a bit slower?', 'What did I ask the painter this morning?', 'Okay tell the bakery to go on.', 'Who is working on the map', "I don't like the new colour, tell them to go back to the old one."),
  ...all(true, 'The map is ready. Open it to everyone tonight?', 'Yes.', 'Yeah, go ahead.', 'No, keep it closed.', 'Tomorrow.', 'Not yet.', 'Sure', 'Hmm, no.', 'Wait until Monday.', 'Yes, but only for our own people.', 'What do you think?', 'Who asked for that?', 'Let me think about it later.'),
  ...all(true, 'Which one, the painter for spring or the painter for the fair?', 'The second one.', 'The fair.', 'Both of them.', 'The spring one please.'),
  ...all(true, 'Sent! The planner has it.', 'Thanks.', 'Great.', "That's it.", "That's all for now.", 'Okay.', 'Good, and how is the ferry?'),
  ...all(true, "Sure. What do you want to tell it?", 'Use the short title.', 'Ship it.', 'That the fence can wait.', 'To stop.'),
  ...all(false, undefined, 'Can you tell the painter to', 'Did the garden team push the latest map onto the branch so', 'I want you to', 'Tell docs that the', 'So I was thinking', 'I think', 'The thing is,', 'And then', 'Because', "What I'd like is", 'Tell the planner,', 'Ask the shop if',
    'If the tests are green,', 'When docs is done with the page,', 'Okay so', 'Chief,', 'One more thing.', 'I have a question about the map.', "Okay, here's what I want you to do.", 'Two things.', 'First, the login page is too slow.', 'Tell website that the blue is too dark and', 'What about the',
    'Send the painter a message and say', 'Can you ask the bakery whether they', "I'm looking at the shop and", 'You know,', 'I mean,', 'Um', 'Tell the ferry to go on, but', 'Actually', 'No wait', 'The planner should first finish the fence and then', 'I would like to know how', 'Let me see.', 'It should be blue or',
    'Tell docs to write a page with three parts. The first one is the map.', 'So the idea is that everybody has their own', 'Remind me to', 'Is the', "How about we", 'Tell the painter I need the picture by', 'My problem with the shop is', 'Give the garden team the', 'For the fair I want a big'),
  ...all(false, 'The map is ready. Open it to everyone tonight?', 'Yes, but', "I'm not sure, I mean", 'Well,', 'Let me think.', 'Yes and tell the', 'No, because', 'Maybe if', 'Hmm.', 'Only for the'),
  ...all(false, "Sure. What do you want to tell it?", 'Tell it that', 'That the fence', 'So,', 'Say that I', 'That we should use the short title and'),
  ...all(true, undefined, 'Có gì mới không?', 'Bản dựng xong chưa?', 'Bảo nhóm vẽ dừng lại nhé.', 'Nhắn cho kho hàng là mai mình qua.', 'Cái bản đồ tới đâu rồi?', 'Ai đang làm trang chủ vậy', 'Tóm tắt tình hình đi.', 'Hỏi bên bánh còn bao nhiêu.', 'Bảo trang web đổi lại màu cũ đi.', 'Nhắc mình chín giờ sáng mai.', 'Con nào đang cần mình?', 'Kể lại cái cuối đi.', 'Vậy còn cái phà thì sao?', 'Nói với bên vườn là màu xanh đậm quá, nhạt hơn chút.'),
  ...all(true, 'Bản đồ xong rồi. Mở cho mọi người tối nay luôn không?', 'Ừ.', 'Ừ, làm đi.', 'Khoan, để mai.', 'Không.', 'Chưa.', 'Thứ hai đi.', 'Chỉ mở cho người mình thôi.'),
  ...all(true, 'Gửi rồi! Bên kế hoạch nhận được rồi.', 'Cảm ơn nha.', 'Được rồi.', 'Vậy thôi.'),
  ...all(false, undefined, 'Bảo nhóm vẽ là', 'Nhắn cho kho hàng rằng', 'Mình muốn', 'Mình nghĩ là', 'Cái trang chủ thì', 'Nếu mà xong rồi thì', 'Tại vì', 'Hỏi bên bánh xem', 'À mà', 'Ờ', 'Có hai việc.', 'Để coi.', 'Bảo trang web đổi màu xanh nhạt hơn và', 'Rồi sau đó', 'Thứ nhất là trang đăng nhập chậm quá.', 'Cái mình cần là', 'Nói với bên kế hoạch là họp dời qua', 'Mình có câu hỏi về cái bản đồ.', 'Ý là'),
  ...all(false, 'Bản đồ xong rồi. Mở cho mọi người tối nay luôn không?', 'Ừ nhưng mà', 'Thì', 'Để mình nghĩ.', 'Không, tại', 'Chỉ mở cho'),
]
