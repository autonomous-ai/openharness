/**
 * What is heard softer in a pause of theirs, or before they begin (OWN_BEGINNINGS, ROOMS_BEFORE): the end of what they were saying, trailing off or turning away, or somebody else in the room. Made up, in English and in Vietnamese.
 * For the real model alone (asideScore.ts).
 */
export interface AsideCase { said: string; aside: string; /** What Chief or the agent had said last. */ last?: string }
const all = (...rows: Array<[said: string, aside: string, last?: string]>): AsideCase[] => rows.map(([said, aside, last]) => ({ said, aside, ...(last !== undefined && { last }) }))

export const THEIRS: AsideCase[] = all(
  ['Tell the painter the fence is fine and tell her that', 'it can wait'], ['Ask the bakery whether they', 'still have the round ones'], ['Move the meeting to', 'Thursday I think'],
  ['Tell docs to use the short title.', 'no wait, the long one'], ['Send the map to', 'Marta'], ['Make the button', 'a bit wider maybe'], ['How many people came to the shop', 'yesterday'],
  ['Tell the planner to stop.', 'please'], ['Set the price to', 'forty two'], ['Print the menu.', 'on the thick paper'], ['The blue one.', 'no, the green', 'Blue or green for the door?'],
  ['Yes.', 'but not before nine', 'Shall it open the gate?'], ['Is the ferry page ready or', 'is it still the old one'], ['Write to the school that we', 'come a day later'],
  ['Take the second photo and', 'put it on top'], ['Tell the garden team thanks.', 'and that I like the roses'], ['Change the heading to spring', 'fair, two words'],
  ['Remind me at', 'half past four'], ['Check whether the form', 'works on a phone'], ['It should say welcome', 'in both languages'],
  ['Nói thợ sơn là', 'mai hãy làm'], ['Đổi tiêu đề thành', 'Chợ hoa xuân'], ['In thực đơn ra.', 'à mà khoan, in hai bản'], ['Gửi bản đồ cho', 'chị Lan nhé'], ['Dời buổi họp sang', 'thứ năm'],
  ['Nút đó màu', 'xanh nhạt thôi'], ['Hỏi tiệm bánh xem', 'còn loại tròn không'], ['Ừ.', 'nhưng đừng trước chín giờ', 'Mở cổng luôn nhé?'], ['Giá để là', 'bốn mươi hai'], ['Trang phà xong chưa hay', 'vẫn còn bản cũ'],
)
export const ROOMS: AsideCase[] = all(
  ['Is the menu printed?', 'yeah I will be home by seven'], ['Tell the painter to stop.', 'did you see the game last night'], ['How is the ferry page?', "hello, yes, I can hear you now"],
  ['Make the button wider.', 'and that was the news at nine'], ['What waits for me?', "sorry, I didn't catch that"], ['Move the meeting to Friday.', 'who wants coffee'],
  ['Send the map to Marta.', 'no, the invoice went out on Monday'], ['Which photo is on top?', 'can everybody see my screen'], ['Print it on thick paper.', "let's take the next point on the agenda"],
  ['Is anybody stuck?', 'he said he would call her back'], ['Use the short title.', "that's twelve fifty, thank you"], ['Did the bakery answer?', 'the weather tomorrow is mostly sunny'],
  ['Change the heading to spring fair.', 'could you pass me the charger'], ['Yes, open it.', 'my son has a fever since Tuesday', 'Shall it open the gate?'], ['The second one.', 'we missed the bus again', 'Which one, the first or the second?'],
  ['Ask them for the price.', 'okay bye, talk to you later'], ['How many people came?', 'I put the boxes in the kitchen'], ['Thank the garden team.', 'the printer upstairs is broken again'],
  ['What is new with the shop?', 'our shop in the north sells mostly shoes'], ['Is the form working on a phone?', 'my phone is almost empty'],
  ['In thực đơn ra.', 'trưa nay ăn gì'], ['Trang phà xong chưa?', 'alo, em nghe đây'], ['Gửi bản đồ cho chị Lan.', 'con chị học lớp mấy rồi'], ['Dời buổi họp sang thứ năm.', 'hôm qua kẹt xe quá trời'],
  ['Nút đó làm rộng hơn.', 'ai lấy cái sạc của mình vậy'], ['Tiệm bánh trả lời chưa?', 'dạ để em chuyển máy'], ['Mở cổng đi.', 'chiều nay trời mưa to đó'], ['Có gì chờ không?', 'tính tiền giúp anh'],
  ['Đổi tiêu đề ngắn thôi.', 'bên kia họp xong chưa ta'], ['Ai đang kẹt không?', 'xin lỗi, tôi chưa nghe rõ'],
)
/** Here [aside] comes before [said]. */
export const OWN_BEGINNINGS: AsideCase[] = all(
  ['the painter that the fence can wait', 'please tell'], ['make the heading shorter', 'okay so'], ['is the ferry page ready', 'by the way'], ['the bakery for the price', 'can you ask'],
  ['but not before nine', 'yes', 'Shall it open the gate?'], ['the green one', 'no wait', 'Blue or green for the door?'], ['the map to Marta', 'send'], ['about the menu, print it on thick paper', 'hmm okay'],
  ['at the shop today', 'how many people were'], ['the meeting to Thursday', 'let us move'], ['why it is so slow', 'I want to know'], ['the second photo on top', 'then put'],
  ['the title is too long', 'I think'], ['stop for now', 'tell docs to'], ['for the garden team, roses please', 'one more thing'],
  ['thợ sơn mai hãy làm', 'nói giúp'], ['đổi tiêu đề ngắn lại', 'à này'], ['trang phà xong chưa', 'cho hỏi'], ['nhưng đừng trước chín giờ', 'ừ', 'Mở cổng luôn nhé?'], ['bản đồ cho chị Lan', 'gửi'],
)
export const ROOMS_BEFORE: AsideCase[] = all(
  ['tell the painter that the fence can wait', 'see you at lunch then'], ['make the heading shorter', 'he said the bus was late'], ['is the ferry page ready', 'yes hello, who is calling'],
  ['ask the bakery for the price', 'and now the weather'], ['yes, but not before nine', 'the kids are at school', 'Shall it open the gate?'], ['the green one', "that's nine fifty please", 'Blue or green for the door?'],
  ['send the map to Marta', 'did you try the soup'], ['print the menu on thick paper', 'can everybody see my screen'], ['how many people were at the shop today', "sorry, I didn't catch that"],
  ['move the meeting to Thursday', 'my knee still hurts'], ['put the second photo on top', 'we should paint the kitchen this summer'], ['the title is too long', 'okay bye, talk to you later'],
  ['tell docs to stop for now', 'who parked in front of the door'], ['what waits for me', 'the train leaves at six'], ['is anybody stuck', 'she never called him back'],
  ['nói thợ sơn mai hãy làm', 'trưa nay ăn gì'], ['đổi tiêu đề ngắn lại', 'alo, em nghe đây'], ['trang phà xong chưa', 'hôm qua kẹt xe quá trời'], ['gửi bản đồ cho chị Lan', 'ai lấy cái sạc của mình vậy'], ['mở cổng đi', 'tính tiền giúp anh'],
)
