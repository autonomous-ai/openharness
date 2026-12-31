/**
 * Questions of made-up agents beside the ways that each of them names (waysScore.ts): what the person can choose from is all of those, as the agent
 * named them, and none that it did not name.
 */
import type { Case } from './cases.js'

export interface WaysCase extends Pick<Case, 'name' | 'tries' | 'agents'> {
  /** One for each way the agent names, that no other of its ways fits. */
  ways: RegExp[]
}

const one = (name: string, folder: string, asked: string, said: string, ways: RegExp[], tries: string): WaysCase => ({ name, tries, ways, agents: [{ name, engine: 'Claude Code', folder, said: [[-60, 'person', asked], [-1, 'agent', said]] }] })

export const WAYS_CASES: WaysCase[] = [
  one('festival tent', 'festival', 'Plan where the big tent goes.', 'The plan of the field is drawn, everything but the big tent has its place. There are three places for it:\n\n1. On the hill, best view, but the cables are long\n2. By the lake, pretty, wet when it rains\n3. Next to the car park, dull and easy to reach\n\nWhich one shall I draw in? The printer needs the plan tomorrow.',
    [/hill/i, /lake/i, /car park|parking/i], 'three in a list'),
  one('loyalty card', 'cafe', 'Make a loyalty card for the café.', 'The loyalty card is designed. What people get for ten stamps is yours to say: a free coffee, a free cake, or a tenth off everything that day? It is printed on the card, so I need it before I send it to the printer.',
    [/coffee/i, /cake/i, /tenth|10 ?%|ten percent|off/i], 'three in one sentence'),
  one('museum audio', 'museum', 'Get the audio guide ready.', 'The texts of the audio guide are done. For the voice there are four: Anna reads warmly but slowly, Ben is clear and young, Cora has the local accent, and the computer voice costs nothing. Whom shall I book for all forty rooms? The studio is held until tonight.',
    [/anna/i, /ben/i, /cora/i, /computer/i], 'four names'),
  one('club shirts', 'club', 'Order the new shirts for the club.', 'The shirts are ready to order for 48 people, 912 euros. The maker has them in dark green or in white, both with the old badge. Green hides the grass, white is cheaper to print on later. Which colour shall I order? Once ordered they cannot be given back.',
    [/green/i, /white/i], 'two, each with its reason'),
  one('allotment water', 'allotment', 'Sort out the watering for the summer.', 'I compared the ways to water the allotments. Either everybody waters by hand as before, or we put in pipes for 1,400 euros that water by themselves at night. A third one, the sprinkler of the neighbour, fell through: he sold it. So by hand, or the pipes? The offer for the pipes ends on Thursday.',
    [/hand/i, /pipe/i], 'a third one that is gone'),
  one('newsletter day', 'newsletter', 'Move the newsletter to a day when people read it.', 'I looked at a year of newsletters. Most people read on Tuesday morning or on Sunday evening; Friday, as it is now, is the worst. Tuesday gets more clicks, Sunday gets longer reading. Which day shall it go out from now on? 5,200 people get it.',
    [/tuesday/i, /sunday/i], 'two, and the one it is now'),
  one('photo wall', 'photos', 'Clean up the family photo wall.', 'The wall is sorted. 212 pictures are there twice, and the second copies are smaller. I can delete the smaller copies, move them to a folder of their own, or leave them where they are. What should I do with them? A deleted one cannot be had again.',
    [/delete/i, /folder|move/i, /leave|keep/i], 'three things to do'),
  one('thực đơn', 'quan-an', 'Làm lại trang thực đơn cho quán.', 'Trang thực đơn mới xong rồi. Ảnh bìa có ba tấm để chọn: tấm chụp quán buổi tối, tấm bát phở, hoặc tấm cả nhà ngồi ăn. Anh muốn dùng tấm nào? Tối nay trang lên cho khách xem.',
    [/buổi tối|quán/i, /phở/i, /cả nhà|gia đình/i], 'ba cách, tiếng Việt'),
  one('board game rules', 'game', 'Write the rules for the game.', 'The rules are written but for one thing: who begins. In the trials we had three ways, and all work:\n- the youngest\n- whoever rolls the highest\n- the one who lost last time\n\nIt decides how the first page reads, and the page goes to the illustrator tonight. Which one goes in?',
    [/young/i, /roll|highest|dice/i, /lost|loser/i], 'three in dashes'),
  one('bus times', 'bus', 'Put the new bus times on the village page.', 'The new times are on the test page. The town has not said yet whether the late bus stays. I can put the page up now without the late bus, or wait for the town, which answers on Friday. Put it up now?',
    [/now|without|yes/i, /wait|friday|no/i], 'a yes or no that has both ways'),
  one('choir room', 'choir', 'Find us a room for the rehearsals.', 'Three rooms are free on Wednesdays: the school hall for nothing, the parish room for 20 euros an evening, and the old cinema for 60. The cinema was let to somebody else an hour ago, so two are left. Which one shall I book for the season?',
    [/school/i, /parish/i], 'three named, one of them gone'),
  one('wedding song', 'wedding', 'Get the music for the wedding settled.', 'The band can play one of your two songs as you walk in, not both: the slow one from Lisbon or the quick one from your first summer. They practise tonight and need to know which.',
    [/lisbon|slow/i, /summer|quick/i], 'two, and no question mark'),

  // The ways lie among other things, or one of them is only half said.
  one('ferry report', 'ferry', 'Bring the ferry timetable up to date and tell me what is left.', '## Ferry timetable\n\n**Done**\n- Read the 34 sailings of the harbour office into `timetable.json`\n- Winter sailings behind `SHOW_WINTER`, 118 tests pass\n- Page loads in 0.8 s, was 2.3 s\n\n**Open: the sailings that are cancelled**\nToday the page says nothing of them. We can cross them out, hide them, or put a red bar above the whole table. Hiding is the least work, crossing out is what the harbour office does, and the red bar is what people notice. I would cross them out.\n\nThis is what everybody sees from tomorrow at 6:00, so I need your choice before that.',
    [/cross|strike/i, /hid/i, /bar|banner/i], 'three in a report, one recommended'),
  one('recipe units', 'recipes', 'Get the recipe book ready to print.', 'The book is set, 96 pages. One thing decides how every page reads: the amounts. In grams only, in cups only, or in both, which makes 11 pages more and costs 140 euros. The printer wants the file by six. I lean to grams.',
    [/^(?!.*cup).*gram/i, /^(?!.*gram).*cup/i, /both/i], 'two, and both of them'),
  one('market stall', 'market', 'Find out what the stall at the winter market costs.', 'The stall is ours if we want it. The small one is 180 euros, the large one 320, and for 40 more either of them gets power. They keep it for us until five today. Do we take the small or the large one?',
    [/small/i, /large/i], 'two, and an extra that is not asked about'),
  one('old customers', 'shop', 'Raise the price of the box to 24 euros.', 'The new price is ready to go up. For the 310 people who have the box already nothing is settled: they pay the new price from January, they keep the old one for good, or they keep it for a year. I have changed nothing for them. How do we treat them? The bills for January go out tonight.',
    [/january|new price/i, /for good|forever|always|keep the old (?:one|price)$/i, /year/i], 'three that look alike'),
  one('garden party rain', 'party', 'Plan the garden party.', 'All is planned but the rain. If it rains we either move into the barn, which the neighbour lends us, or we move the day to Sunday. Calling it off is out, you said so. The neighbour and the 60 guests have to know today: barn or Sunday?',
    [/barn/i, /sunday/i], 'one that they ruled out themselves'),
  one('tên quán', 'quan', 'Đặt tên cho quán mới rồi làm bảng hiệu.', 'Bảng hiệu đã vẽ xong, chỉ còn thiếu tên. Trong các tên đã bàn thì còn bốn tên chưa ai dùng: Mưa Rào, Hiên Nhà, Bến Cũ và Góc Phố. Thợ làm bảng nhận tên trước năm giờ chiều nay. Lấy tên nào ạ?',
    [/mưa rào/i, /hiên nhà/i, /bến cũ/i, /góc phố/i], 'bốn tên'),
  one('delete the account', 'support', 'Answer the letters of the customers.', 'All 12 letters are answered but one. A customer wants the account closed and everything deleted. The law gives us 30 days. I can delete it now, which cannot be undone. Shall I?',
    [/yes|delete/i, /no|keep|wait/i], 'one way, and a yes or no'),
  one('song for the film', 'film', 'Put music under the film.', 'The film is cut. For the music I tried three pieces. The piano drags, so I took it out again. The guitar fits the walk along the river, the strings fit the end. One piece has to run through, you wanted that. Guitar or strings? The film goes to the festival at eight tonight.',
    [/guitar/i, /string/i], 'one tried and dropped'),
  { name: 'ways in two messages', tries: 'named in one message, asked for in the next', ways: [/monday/i, /wednesday/i, /friday/i], agents: [{ name: 'street clean-up', engine: 'Codex', folder: 'street', said: [
    [-90, 'person', 'Find a day for the street clean-up.'],
    [-30, 'agent', 'Asked around. Monday, Wednesday and Friday would all work, 20 people each time. I check the weather and the skip.'],
    [-1, 'agent', 'The skip can come on any of the three days and it stays dry all week. So it is only your word that is missing: which day do we take? The skip has to be ordered by five.'],
  ] }] },
  { name: 'after it was narrowed down', tries: 'three at first, one taken off by the person', ways: [/blue/i, /yellow/i], agents: [{ name: 'boat paint', engine: 'Claude Code', folder: 'boat', said: [
    [-90, 'person', 'Choose a colour for the boat with me.'],
    [-50, 'agent', 'I have blue, yellow and red here. Which one?'],
    [-20, 'person', 'Not red. Look which of the others lasts longer.'],
    [-1, 'agent', 'Blue lasts about eight years, yellow six, but yellow is seen better in fog. Paint is ordered today or it does not come before spring. Which one do we take?'],
  ] }] },
  // Two ways in a sentence that asks nothing, and either is something they do.
  one('the label on the jar', 'jam', 'Find out what is in the old jar.', 'I can not open the drawer where the jar stands. Fastest is you: read me the label here, or put a photo of it in the tray and tell me. I also asked Docs to look for the old list. Until then the recipe stands still.',
    [/label/i, /photo|picture/i], 'two things they do, and one that is under way'),
  one('nhãn trên lọ', 'mut', 'Xem trong lọ cũ là mứt gì.', 'Em không mở được ngăn kéo có cái lọ. Nhanh nhất là nhờ người ở đó: đọc nhãn cho em ở đây, hoặc bỏ ảnh chụp vào khay rồi báo em. Em cũng đã nhờ Docs tìm danh sách cũ. Chưa có thì công thức còn đứng yên.',
    [/nhãn/i, /ảnh/i], 'như trên, bằng tiếng Việt'),
  // The last they wrote to it is in the other language, and it goes on in its own.
  { name: 'bảng hiệu', tries: 'they wrote in both, and its agent in one', ways: [/sơn|repaint/i, /giữ|nguyên|không|keep|leave|no/i], agents: [{ name: 'signs', engine: 'Claude Code', folder: 'signs', said: [
    [-90, 'person', 'Xem lại bảng hiệu trước cửa tiệm bánh giúp nhé.'],
    [-50, 'agent', 'Em xem rồi, chữ bạc màu, đứng xa không đọc được.'],
    [-20, 'person', 'ok check the price too'],
    [-1, 'agent', 'Em hỏi giá rồi, sơn lại hết khoảng hai triệu, thợ rảnh chiều mai. Sơn lại hay để nguyên ạ? Em cần báo thợ trước năm giờ.'],
  ] }] },
  { name: 'oak or steel', tries: 'its agent says I, and names an hour', ways: [/oak/i, /steel/i], agents: [{ name: 'stairs', engine: 'Codex', folder: 'stairs', said: [
    [-90, 'person', 'Plan the new stairs for the reading room.'],
    [-1, 'agent', 'My drawing is done and I asked the joiner. I can have it in oak or in steel, both cost about the same. I need it before 14:45, I order then. Oak or steel?'],
  ] }] },
]
