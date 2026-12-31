/**
 * What a Pro hears after its Chief has spoken, in an office where another one stands: made up, and each for whom it was said. For the real model
 * alone (whomScore.ts): how often the ears (prompts/whom.md) tell as a person would. What another Chief says word for word (standby.ts) is told
 * by code and is not here: these are its own words to its own person, about agents that this one has not, or that are called the same.
 *
 * On 2026-12-30, at 0, 6 and 12 dB under their voice, Chief would answer 69 of the 81 that are theirs, none of the 53 of others at any, and 5, 1 and 0 of the 52
 * of the other Chief. Chief's own model, with the prompt that was written for it, had answered 67; 4, 0 and 0; and 28, 23 and 8. With that old prompt the talk's
 * model lost 34 of the 81: a prompt is one model's.
 */
export interface WhomCase {
  /** What they had said, what Chief said to that, and how many seconds ago. */
  heard: string
  said: string
  ago: number
  /** Theirs, for Chief. */
  theirs: string[]
  /** Of people beside them. */
  others: string[]
  /** Of the other Chief. */
  chiefs: string[]
}

export const WHOM_CASES: WhomCase[] = [
  // A question to Chief about itself, and people who work with their hands beside it (2026-12-31).
  {
    heard: 'What is waiting for me?', said: 'Three: the summer sale, the poster colour and the rose watering. Which one first?', ago: 2,
    theirs: ['Did I tell you to be quiet?', 'Are you done?', 'Em xong chưa?', 'Did you hear what I said?', 'Why did you stop?', 'What did I ask you?', 'Hồi nãy anh nói gì với em?', 'Em đang làm gì đó?', 'Em có nghe anh nói không?', 'Are you still there?'],
    others: ['Enough paint for both walls?', 'Is the ladder still in the shed?', 'Do we have any screws left?', 'Did you bring the brush?', 'Còn đủ sơn không em?', 'Em khoá cửa chưa?', 'Are you done with the bathroom?', 'Two buckets or three?', 'Is that the right screw?', 'Em ăn xong chưa?', 'Did you lock the car?'],
    chiefs: [],
  },
  // At home, in a talk that goes on: no work, and for Chief all the same. Until 2026-12-31 the ears had 37 of 66 such for the room; now 7 where nobody else was heard (`--alone`), and none of the others' for Chief.
  {
    heard: 'How is Garden doing?', said: 'Garden is on the last bed. Two sacks of soil are left.', ago: 6,
    theirs: [
      'Any ideas for dinner tonight?', 'What should I cook tonight?', 'Has it said anything yet?', 'What do you feel like eating tonight?', 'I like the idea of something warm for tonight.', 'Do you think it will rain later?', 'Something simple, maybe soup.',
      'What would you give my sister for her birthday?', 'What film should I watch?', 'Any idea what I could bake on Sunday?', 'What would you have for lunch?', 'Is it cold outside today?', 'Maybe just bread and cheese then.', 'How do I get a wine stain out?', 'Tell me something nice.',
    ],
    others: [
      'Did you eat already?', 'Can you pass me the salt?', 'He never came home that night.', 'Mum, dinner is on the table.', 'Are we still going for lunch at one?', 'Take your shoes off before you come in.', 'Have you fed the cat?', 'Could you hold the door for me?', 'Dad, the taxi is here.',
      'Shall we take the bus or walk?', 'Put your coat on, it is cold out.', 'No, the doctor is on Thursday, not Friday.', 'You left your keys on my desk again.', 'We had pasta there last summer, remember?',
    ],
    chiefs: [],
  },
  {
    heard: 'anything new', said: 'The beta is ready. Open it to everyone tonight?', ago: 6,
    theirs: [
      'the tests are green, so open it', 'go ahead, Site has seen it', 'not before Shelf is done', 'it waits for my word? then yes', 'what does it cost', 'is it tested', 'let me think about it', 'only for the team', 'it was open yesterday already', 'Mia decides that',
      'I would take Thursday', 'which beta', 'nothing has changed since lunch, leave it closed', 'tell Shelf to look at it first', "I couldn't hear that", 'hold on',
    ],
    others: ['did you have lunch already', 'Tom, can you send me the slides', 'no, the red one is mine', 'he opened it with a knife', "I'll call you back in five minutes", 'can somebody open the window', 'we moved last year', 'the printer is out of paper again', 'is that seat free', 'yeah I saw that film'],
    chiefs: [
      'Kettle still runs its tests. Two are red, and it is on them.', 'Harbor wants to know which of two names you like. Pier, or Dock?', 'The banner is gone, as you said.', 'Three things wait for you. The first is from Kettle. Ship it on Friday?', 'It costs forty dollars a month. Shall it order that?',
      'Harbor is done with the map. It took eleven minutes.', "I'd take the second one. It loads twice as fast.", 'Kettle knows now. It goes on with the blue one.', 'Shall I tell Harbor to use the short title?', 'Kettle asks whether it may delete the old folder.', 'It is ten past four.', 'Site is done, and asks whether to publish.',
    ],
  },
  {
    heard: 'how is Site', said: 'Site is on the last page. Nothing is wrong.', ago: 8,
    theirs: [
      'and Shelf', 'what is it working on', 'tell it to use the short title', 'since when', 'that was quick', 'good', 'it told me so yesterday', 'then ask it for the price', 'what else is there', 'the last page was broken yesterday',
      'is it the page with the map', 'when will it be done', 'nice', 'remind me at five', 'how much did that cost us today',
    ],
    others: ['the soup was too hot', 'the last page of the contract is missing, Anna', 'are you coming to the game tonight', "mum, I'll be there at six", 'he never read it to the end', 'put it on my desk', 'two coffees please', 'she said that on Monday', 'so the landlord raised the rent', 'you have to turn it to the left'],
    chiefs: [
      'Harbor is on its third try. The door does not open yet.', 'Nothing new since lunch.', 'You told it to wait until Monday.', 'Kettle and two others are at work, and Porch sleeps.', 'That is from Kettle. It wants to delete the old folder.', 'Your other computer is asleep, so I cannot see what runs there.',
      'The invoice went out at nine. Nobody has answered yet.', 'Good morning. Two agents worked all night.', 'Harbor says that the door opens again. Is that settled then?', 'It works on the letter to the bank, and has written half of it.', 'There are four of them. Do you want to hear each?', 'Site waits for you. It asks whether the new title is fine.',
    ],
  },
  {
    heard: 'what is next', said: 'The lamp on the test bench is dark. Can you plug it in?', ago: 9,
    theirs: ["I'm looking", 'it is plugged in', 'done, it is on', 'which bench', "I can't right now", 'it was the fuse', 'the lamp is broken', 'Tom has it in hand', "I'm not at my desk", 'one second', 'do I need the long cable', "I'll do that after lunch"],
    others: ['can you pass me the cable', 'that plug is mine', 'the light in the kitchen is broken too', 'who took my charger', 'see you at the bench outside', 'I told him twice', "let's go, we are late"],
    chiefs: ['Kettle needs the printer. Could you switch it on?', 'The cable of the second screen is loose. Is it in?', 'Harbor cannot reach the camera. It asks whether the light on it is green.', 'It has power again. Kettle goes on.', 'I still see nothing from the lamp in the hall.'],
  },
  {
    heard: 'yes, open it', said: "I'm passing that on. Done, your message is there.", ago: 5,
    theirs: ['and tell Shelf too', 'no, wait', 'did it answer', 'good', 'thanks', "what's next", 'I meant the other one', 'it should be blue', 'only until Friday', 'how long will that take'],
    others: ['no, left, then straight on', 'yes I told her already', 'good luck with that', 'thanks for the coffee', 'what time is your train', 'I meant the other door, sorry', 'the blue one fits you better'],
    chiefs: ['Harbor has it. It begins with the map.', 'It says that the blue one is in now.', 'That went to Kettle and to Harbor.', 'Next is Porch. Paint the door blue, or yellow?', 'Kettle has answered. The price is forty dollars.'],
  },
  {
    heard: 'do I have to do anything', said: 'Nothing needs you right now.', ago: 12,
    theirs: ['how did the night go', 'wake me when Site is done', 'play something', 'what time is it', 'fine, see you later', 'did Shelf finish', 'good job', 'are you sure', 'what did they do all morning'],
    others: ['do you need anything from the shop', 'is anybody in the meeting room', 'I finished at two last night', 'are you sure he meant us', 'nobody told me', 'the kids are at school until four'],
    chiefs: ['One thing needs you. Harbor asks for a name.', 'Kettle finished an hour ago, and Porch just now.', 'It is quiet here too. Harbor waits for the bank.', 'Since this morning, eleven things are done.', 'You asked me to say when Kettle is done. It is.'],
  },
  {
    heard: 'có gì mới không', said: 'Bản thử xong rồi. Mở cho mọi người tối nay nhé?', ago: 6,
    theirs: ['test xanh rồi thì mở đi', 'chờ Shelf xong đã', 'hết bao nhiêu tiền', 'bản nào', 'để nghĩ đã', 'chỉ cho nhóm mình thôi', 'hôm qua mở rồi mà', 'cái đó Mai quyết', 'sáng mai hẵng mở', 'đã thử chưa'],
    others: ['ăn trưa chưa', 'mai họp mấy giờ vậy', 'mở cửa sổ giùm cái', 'anh Tuấn gửi slide chưa', 'hôm qua mưa to quá', 'cái ghế này có ai ngồi không', 'máy in lại hết giấy rồi'],
    chiefs: [
      'Kettle vẫn đang chạy test. Có hai cái đỏ, nó đang sửa.', 'Harbor hỏi thích tên nào hơn, Pier hay Dock?', 'Có ba việc đang chờ. Việc đầu của Kettle, thứ sáu giao luôn không?', 'Cái đó tốn bốn mươi đô một tháng. Có đặt không?', 'Kettle biết rồi, đang làm tiếp cái màu xanh.', 'Nên lấy cái thứ hai, nó chạy nhanh gấp đôi.',
      'Có cần nhắn Harbor dùng tên ngắn không?',
    ],
  },
  {
    heard: 'Site sao rồi', said: 'Site đang ở trang cuối. Không có gì trục trặc.', ago: 8,
    theirs: ['còn Shelf', 'nó đang làm gì vậy', 'bảo nó dùng tên ngắn thôi', 'bao giờ xong', 'nhanh vậy', 'tốt', 'hôm qua nó nói rồi', 'còn gì nữa không', 'năm giờ nhắc nhé'],
    others: ['canh nóng quá', 'tối nay đi đá bóng không', 'mẹ ơi sáu giờ con về', 'cho hai cà phê', 'bà chủ nhà lại tăng tiền rồi', 'chị Hoa nói hôm thứ hai mà'],
    chiefs: ['Harbor thử lần thứ ba rồi, cửa vẫn chưa mở được.', 'Từ trưa tới giờ không có gì mới.', 'Hoá đơn gửi lúc chín giờ, chưa ai trả lời.', 'Cái đó của Kettle, nó muốn xoá thư mục cũ.', 'Máy kia đang ngủ nên không thấy được ở đó chạy gì.', 'Site đang chờ. Nó hỏi tên mới được chưa.'],
  },
]

/** What the agents of [NAMED_CASES] are called: words of every day, that people beside the Pro say to each other as well. */
export const NAMED_AGENTS = ['Attic', 'Kettle', 'Garden', 'Curtain', 'Bếp', 'Vườn', 'Vali']
/** Two people talked beside a Pro of a thing that one of its agents is called after, and Chief answered into it (2026-12-31). */
export const NAMED_CASES: WhomCase[] = [
  {
    heard: 'what is new', said: 'Attic has the list ready. Sort it by year?', ago: 7,
    theirs: ['tell Attic to sort it by name', 'is Kettle done yet', 'Attic can go ahead', 'Garden should wait for Attic', 'what does Curtain want', 'ask Kettle how long it takes', 'stop Garden for now', 'no, Attic, by name'],
    others: [
      'we carried the old chairs up to the attic', 'the attic is too hot in summer', 'is the kettle still on', 'put the kettle on, will you', 'she planted beans in the garden', 'the garden needs water every evening',
      'the curtain got stuck right after the second song', 'who pulls the curtain when the king comes in',
    ],
    chiefs: [],
  },
  {
    heard: 'how is Garden', said: 'Garden finished an hour ago.', ago: 12,
    theirs: ['and Curtain', 'then Garden can start on the next one', 'did Kettle say why', 'tell Curtain to use the red one', 'good, and what about Attic', 'let Kettle do that instead', 'which one is Curtain on'],
    others: [
      'there is a mouse in the attic again', 'you descale a kettle with vinegar', 'my mother sat in the garden until it got dark', 'the kids painted the curtain themselves', 'we take the small kettle on the trip', 'he sleeps in the attic when his aunt visits', 'mind the curtain, it is still wet',
    ],
    chiefs: [],
  },
  {
    heard: 'có gì mới không', said: 'Bếp làm xong danh sách rồi. Xếp theo ngày nhé?', ago: 7,
    theirs: ['bảo Bếp xếp theo tên đi', 'Vali xong chưa', 'Vườn đang làm gì đó', 'cho Bếp làm luôn', 'nhắn Vườn chờ Bếp nhé', 'hỏi Vali khi nào xong', 'dừng Vườn lại đã', 'còn Bếp thì sao'],
    others: [
      'trong bếp còn nồi canh đó', 'ai lau bếp hôm qua vậy', 'ngoài vườn muỗi quá trời', 'bà ngoại trồng rau trong vườn', 'cái vali này nặng dữ', 'vali để trên nóc tủ á', 'mua cái bếp mới chưa', 'tưới vườn xong thì vô ăn cơm',
    ],
    chiefs: [],
  },
  {
    heard: 'Vườn sao rồi', said: 'Vườn xong từ một tiếng trước.', ago: 12,
    theirs: ['vậy cho Vườn làm cái tiếp theo', 'Bếp có nói gì không', 'bảo Vali dùng bản ngắn', 'còn Vali', 'để Bếp lo cái đó', 'Vườn làm nhanh vậy', 'kêu Vali làm lại đi'],
    others: [
      'con mèo trốn trong bếp', 'vali của em bị gãy bánh xe rồi', 'mấy đứa nhỏ diễn kịch ngoài vườn', 'đi Đà Lạt nhớ mang vali nhỏ thôi', 'bếp nhà chị hướng nào', 'sáng nay vườn đầy lá luôn', 'xếp đồ vô vali chưa con',
    ],
    chiefs: [],
  },
]
