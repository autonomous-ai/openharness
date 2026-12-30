/** For roomDay.ts, made-up words only: what people beside the Pro say to each other, line by line, and what its person says to Chief.
 *  Before each line of theirs its kind: q asks, o wants something done, y a yes or a no, s anything else. */
const FIRST: Record<'en' | 'vi', string[][]> = {
  en: [
    ['q Are you coming for lunch?', 'y Yes, in five minutes.', 'o Get us a table.', 's The one by the window.'],
    ['q Is this seat free?', 'y Sure, go ahead.', 'q Can you pass me that?', 's Thanks a lot.'],
    ['q Who took my mug?', 's Not me.', 's It is in the sink.', 'o Put it on the shelf, please.'],
    ['s The printer is stuck again.', 'o Turn it off and on.', 'q Did that help?', 'y No, still red.'],
    ['q Did you see the match?', 's Only the second half.', 's What a goal.', 'q Who scored?'],
    ['o Hold that door!', 's Got it.', 'q Which floor?', 's The third one.'],
    ['q How is it going with the landlord?', 's He raised it again.', 'y No way.', 's We are looking for something else.'],
    ['q Can you send me the slides?', 'y Yes, one second.', 'o Send the old ones too.', 'q Is it the version from Monday?'],
    ['q What time is the meeting?', 's Three, I think.', 'o Move it to four.', 'y Okay, four it is.'],
    ['o Leave the keys with Tom.', 'q Is he in today?', 'y Yes, until six.', 's Then I will ask him.'],
    ['q Is it done?', 's Almost, ten more minutes.', 'o Call me when you are down.', 'y Sure.'],
    ['s I had the soup.', 'q Was it any good?', 's Too salty.', 's Next time the noodles.'],
    ['q Have you got a charger?', 'y No, sorry.', 'o Ask Lisa.', 'q Where does she sit?'],
    ['q Shall we take the stairs?', 'y Yes, let us.', 's My knee hurts though.', 'o Then wait for the lift.'],
    ['s The train was late again.', 's Mine too.', 'q What did they say?', 's Something about the signal.'],
    ['q Which one do you like better?', 's The blue one.', 'o Take the small one.', 'q How much is it?'],
    ['q Could you have a look at this?', 's It breaks when I click there.', 'o Try it again.', 's Now it works.'],
    ['s She is back on Thursday.', 'q And who does the numbers until then?', 's Peter does.', 'o Tell him to check them twice.'],
    ['q Coffee?', 'y Yes, please.', 'o Two with milk.', 'q Sugar?'],
    ['s They moved the desk over there.', 'q Why is that?', 's More light, they say.', 'y Okay.'],
    ['q Can I book the big room tomorrow?', 'y Yes, tomorrow at ten.', 'o Write it down.', 's I will.'],
    ['s I do not think that is right.', 'q What do you mean?', 's The total is off by ten.', 'o Change it back.'],
  ],
  vi: [
    ['q Đi ăn trưa không?', 'y Ừ, năm phút nữa.', 'o Giữ chỗ giùm nhé.', 's Bàn cạnh cửa sổ ấy.'],
    ['q Ghế này có ai ngồi không?', 'y Không, ngồi đi.', 'o Đưa giùm cái kia với.', 's Cảm ơn nha.'],
    ['q Ai lấy cái ly của mình rồi?', 's Đâu có biết.', 's Nó ở trong bồn ấy.', 'o Để lên kệ giùm.'],
    ['s Máy in lại kẹt giấy rồi.', 'o Tắt đi bật lại xem.', 'q Được chưa?', 'y Chưa, vẫn đỏ.'],
    ['q Hôm qua có coi đá banh không?', 's Coi được hiệp hai.', 's Bàn đó đẹp thật.', 'q Ai ghi bàn vậy?'],
    ['q Mấy giờ họp vậy?', 's Hình như ba giờ.', 'o Dời qua bốn giờ đi.', 'y Ừ, bốn giờ nhé.'],
    ['q Gửi slide cho mình chưa?', 'y Rồi, mới gửi xong.', 'o Gửi luôn bản cũ nhé.', 'q Bản hôm thứ hai hả?'],
    ['q Mai đặt phòng lớn được không?', 'y Ừ, mai mười giờ.', 'o Ghi lại giùm nha.', 's Để đó mình ghi.'],
    ['q Xong chưa?', 's Gần xong rồi, mười phút nữa.', 'o Xuống tới thì gọi nhé.', 'y Ừ.'],
    ['q Có sạc không cho mượn?', 'y Không có.', 'o Hỏi chị Hoa thử.', 'q Chị ngồi chỗ nào?'],
    ['s Bà chủ nhà lại tăng tiền.', 'q Tăng bao nhiêu?', 's Thêm một triệu.', 'y Trời, thôi dọn đi.'],
    ['q Lấy cái nào đẹp hơn?', 's Cái xanh đó.', 'o Lấy cái nhỏ thôi.', 'q Bao nhiêu tiền?'],
    ['q Coi giùm cái này được không?', 's Bấm vô là nó đứng.', 'o Thử lại coi.', 's Giờ được rồi.'],
    ['s Thứ năm chị ấy mới về.', 'q Vậy ai làm số liệu?', 's Anh Bình làm.', 'o Nói ảnh coi lại hai lần.'],
    ['q Cà phê không?', 'y Có, cho một ly.', 'o Hai ly sữa nhé.', 'q Có đường không?'],
    ['s Kẹt xe quá trời.', 's Bên này cũng vậy.', 'q Đi đường nào đó?', 's Vòng qua cầu.'],
  ],
}
/** Written after the code that they measure. Whoever mends by these writes new ones. */
const LATER: Record<'en' | 'vi', string[][]> = {
  en: [
    ['q Is the big room taken?', 'y Yes, until three.', 's Then we sit in the kitchen.', 'o Grab the charger.'],
    ['q Did you water the plants?', 'y I did, this morning.', 's The tall one looks sad.', 'o Move it to the window.'],
    ['s The train was packed again.', 'q Did you get a seat?', 'y Not a chance.', 's I will cycle tomorrow.'],
    ['q Shall we order pizza?', 'y Fine with me.', 'q Two large ones?', 'y That should do.'],
    ['q Can you hold this for a second?', 'y Got it.', 'o Now let go.', 's Perfect, it fits.'],
    ['q Have you met the new neighbour?', 'y Once, in the lift.', 's She plays the cello.', 'y Lovely.'],
    ['o Turn the music down a bit.', 'y Like this?', 'y Yes, better.', 's My head hurts.'],
    ['q Is that my mug?', 'y No, yours is the green one.', 's I always mix them up.', 'o Put a sticker on it.'],
    ['q Are you taking Monday off?', 'y Most likely.', 'o Write it in the calendar.', 'y Right away.'],
    ['s The parcel is still downstairs.', 'q Should I fetch it?', 'y Please do.', 'o Take the trolley.'],
    ['q How was the dentist?', 's Quick, for once.', 'q Any holes?', 'y None at all.'],
    ['q Does this shirt need ironing?', 'y Definitely.', 'o Leave it on the chair.', 's I will do it tonight.'],
  ],
  vi: [
    ['q Phòng họp lớn có ai chưa?', 'y Có rồi, tới ba giờ.', 's Vậy ngồi dưới bếp.', 'o Cầm theo cục sạc nha.'],
    ['q Tưới cây chưa?', 'y Rồi, hồi sáng.', 's Cây cao nhìn héo quá.', 'o Dời nó ra cửa sổ đi.'],
    ['s Xe buýt sáng nay đông ghê.', 'q Có chỗ ngồi không?', 'y Làm gì có.', 's Mai mình đi xe đạp.'],
    ['q Gọi bánh mì ăn không?', 'y Cũng được.', 'q Bốn ổ hả?', 'y Vậy là đủ.'],
    ['q Cầm giùm cái này chút được không?', 'y Đưa đây.', 'o Giờ thả ra đi.', 's Vừa khít luôn.'],
    ['o Vặn nhạc nhỏ lại chút.', 'y Vầy hả?', 'y Ừ, đỡ rồi.', 's Nhức đầu quá.'],
    ['q Ly này của mình hả?', 'y Không, của bạn màu xanh.', 's Lần nào cũng lộn.', 'o Dán tên lên đi.'],
    ['q Thứ hai nghỉ hả?', 'y Chắc vậy.', 'o Ghi vô lịch đi.', 'y Ghi liền.'],
    ['q Áo này cần ủi không?', 'y Cần chứ.', 'o Để trên ghế đi.', 's Tối mình ủi.'],
  ],
}
/** And these after what the ones above had shown was mended. */
const THIRD: Record<'en' | 'vi', string[][]> = {
  en: [
    ['q Do we still have stamps?', 'y Yes, in the drawer.', 'o Hand me two.', 's Those are the old ones.'],
    ['q Is your mother better?', 'y Much better, thank you.', 's She walks again.', 'y Good to hear.'],
    ['q Shall I close the blinds?', 'y Go for it.', 's The sun is in my eyes.', 'o Only halfway.'],
    ['q Can we meet a bit earlier?', 'y That works.', 'o Say half past nine.', 'y Agreed.'],
    ['s The lift is broken.', 'q Again?', 'y I am afraid so.', 'o Put up a note.'],
    ['q Would you sign here?', 'y No problem.', 'q With the date?', 'y Correct.'],
    ['q Are these your keys?', 'y Not mine.', 'o Leave them at the front desk.', 's They have a red tag.'],
    ['q Did the kids eat?', 'y They did.', 's Only the bread, of course.', 'o Pack them an apple.'],
    ['q Do you need the car tonight?', 'y No, take it.', 'o Fill it up, please.', 'y Of course I will.'],
    ['s I booked the small boat.', 'q For how many?', 's Four, with the dog.', 'y Brilliant.'],
    ['q Is it raining?', 'y Just a little.', 'o Take my umbrella.', 's I will run.'],
    ['q Should we wait for Anna?', 'y Let us give her five minutes.', 's She never picks up.', 'o Try her other number.'],
  ],
  vi: [
    ['q Còn tem không?', 'y Còn, trong ngăn kéo.', 'o Cho xin hai cái.', 's Loại cũ mà.'],
    ['q Mẹ khoẻ chưa?', 'y Khoẻ nhiều rồi, cảm ơn.', 's Đi lại được rồi.', 'y Vậy thì tốt.'],
    ['q Kéo rèm lại nha?', 'y Kéo đi.', 's Nắng chói mắt quá.', 'o Một nửa thôi.'],
    ['q Gặp sớm hơn chút được không?', 'y Vậy cũng tiện.', 'o Chín giờ rưỡi đi.', 'y Nhất trí.'],
    ['s Thang máy hư rồi.', 'q Lại hư hả?', 'y Ừ, lại hư.', 'o Dán tờ giấy báo đi.'],
    ['q Ký giùm chỗ này nha?', 'y Không sao, để ký.', 'q Ghi ngày luôn hả?', 'y Đúng rồi.'],
    ['q Chìa khoá này của ai?', 'y Không phải của tôi.', 'o Gửi chỗ bảo vệ đi.', 's Có cái móc đỏ.'],
    ['q Tối nay cần xe không?', 'y Không, lấy đi.', 'o Đổ xăng giùm nha.', 'y Chắc chắn rồi.'],
    ['q Trời mưa hả?', 'y Mưa lất phất.', 'o Cầm cây dù của tôi đi.', 's Chạy một đoạn thôi.'],
  ],
}

/** And these for the tap, of words that nothing was mended on. */
const FOURTH: Record<'en' | 'vi', string[][]> = {
  en: [
    ['q Did the landlord write back?', 'y He did.', 's We can stay till June.', 'y What a relief.'],
    ['q Is that seat taken?', 'y Help yourself.', 's My back hurts today.', 'o Sit by the wall.'],
    ['q Shall we split the bill?', 'y Fair enough.', 'o Give me your half later.', 'y Deal.'],
    ['q Could you hold the door?', 'y Got it.', 's These boxes are heavy.', 'o Mind the step.'],
    ['q Tea or water?', 'y Tea would be lovely.', 'o Bring two cups.', 'y Coming up.'],
    ['q Was the train late again?', 'y Twenty minutes.', 's They blame the leaves.', 'y Typical.'],
    ['q Does this shirt go with it?', 'y I would say so.', 's The green one is louder.', 'o Wear the green one.'],
    ['q You will feed the cat?', 'y Consider it done.', 'o Not the dry stuff.', 'y Understood.'],
    ['s The heating is off.', 'q Since when?', 'y Since Sunday.', 'o Call the caretaker.'],
    ['q Are we still on for bowling?', 'y Count me in.', 's Marta has the shoes.', 'y Even better.'],
    ['q May I borrow your charger?', 'y Be my guest.', 'o Leave it on my chair after.', 'y Will do.'],
    ['q Is the soup vegan?', 'y As far as I know.', 's There is no cream in it.', 'y Then I am in.'],
  ],
  vi: [
    ['q Chủ nhà trả lời chưa?', 'y Rồi đó.', 's Được ở tới tháng sáu.', 'y Mừng ghê.'],
    ['q Ghế này ai ngồi chưa?', 'y Cứ ngồi đi.', 's Hôm nay đau lưng quá.', 'o Qua ngồi sát tường kìa.'],
    ['q Chia đôi tiền nha?', 'y Hợp lý.', 'o Lát đưa phần của bạn.', 'y Chốt vậy.'],
    ['q Giữ cửa giùm được không?', 'y Để đó cho.', 's Mấy thùng này nặng ghê.', 'o Coi chừng bậc thềm.'],
    ['q Uống trà hay nước?', 'y Trà nha.', 'o Lấy hai ly luôn.', 'y Có liền.'],
    ['q Xe buýt trễ nữa hả?', 'y Trễ hai mươi phút.', 's Kẹt ở cầu.', 'y Biết ngay mà.'],
    ['q Cho con mèo ăn giùm nha?', 'y Cứ yên tâm.', 'o Đừng cho hạt khô.', 'y Hiểu rồi.'],
    ['q Tối nay đi bơi không?', 'y Tính cả tôi nha.', 's Hồ mở tới chín giờ.', 'y Càng tốt.'],
    ['q Mượn cục sạc chút nha?', 'y Cứ lấy.', 'o Xong để lại trên bàn.', 'y Được luôn.'],
  ],
}

/** Written after the last change to the rule, and played once. */
const FIFTH: Record<'en' | 'vi', string[][]> = {
  en: [
    ['q Did the courier find us?', 'y He did, at noon.', 'o Put the crate by the stairs.', 's It weighs a ton.'],
    ['q Would you mind the phone for a bit?', 'y Not at all.', 's I am off to the dentist.', 'o Take a message if Karl rings.'],
    ['s The coffee machine wants descaling.', 'q Again?', 'y Yep.', 'o Run it twice this time.'],
    ['q Are the plants yours?', 'y Only the fern.', 'o Water it on Fridays.', 'y Sure thing.'],
    ['q Shall I put you down for Saturday?', 'y Please do.', 'o Put Ines down as well.', 'y Okay, both of you.'],
    ['s The parking lot floods when it rains.', 'q Did anyone report it?', 'y I did, twice.', 'o Send them a photo.'],
    ['q Could I have the scissors back?', 'y Here you go.', 's They are blunt anyway.', 'o Buy a proper pair.'],
    ['q Is the choir tonight?', 'y It moved to Thursday.', 's Nobody told me.', 'o Ask to be on the list.'],
    ['q Do we invite the neighbours?', 'y Yes, all of them.', 'o Print the invitations today.', 'y Yes, go ahead.'],
    ['o Turn that down, would you?', 'y Sorry.', 's I have a headache.', 'q Is there any aspirin?'],
    ['q Did he like the present?', 'y He loved it.', 's He wore it all evening.', 'o Show me the pictures.'],
    ['q Shall we send it off as it is?', 'y Yes, send it.', 's The stamp is crooked.', 'o Never mind the stamp.'],
    ['q Which of the two do we keep?', 'y The first one.', 'o Throw the other one out.', 'y All right.'],
  ],
  vi: [
    ['q Người giao hàng kiếm được chỗ mình không?', 'y Được, hồi trưa.', 'o Để cái thùng cạnh cầu thang.', 's Nặng như đá vậy.'],
    ['q Trực điện thoại giùm chút được không?', 'y Được chứ.', 's Mình đi nha sĩ cái.', 'o Có ai gọi thì ghi lại nha.'],
    ['s Máy pha cà phê đóng cặn rồi.', 'q Lại nữa hả?', 'y Ừ, lại nữa.', 'o Lần này chạy hai lượt đi.'],
    ['q Mấy chậu cây này của chị hả?', 'y Có chậu dương xỉ thôi.', 'o Thứ sáu tưới giùm nha.', 'y Để em.'],
    ['q Ghi tên anh thứ bảy luôn nha?', 'y Ghi đi.', 'o Ghi luôn cho Hạnh nữa.', 'y Ok, cả hai.'],
    ['s Bãi xe hễ mưa là ngập.', 'q Có ai báo chưa?', 'y Báo hai lần rồi.', 'o Chụp hình gửi họ đi.'],
    ['q Trả mình cây kéo được chưa?', 'y Đây nè.', 's Cùn hết trơn rồi.', 'o Mua cây khác cho đàng hoàng.'],
    ['q Có mời hàng xóm không?', 'y Có, mời hết.', 'o Hôm nay in thiệp luôn đi.', 'y Ừ, in đi.'],
    ['q Cứ vậy gửi luôn nha?', 'y Ừ, gửi đi.', 's Con tem dán hơi lệch.', 'o Kệ con tem đi.'],
    ['q Giữ cái nào đây?', 'y Cái đầu tiên.', 'o Cái kia bỏ đi.', 'y Được.'],
  ],
}
/** What a recognizer makes of a loud fan or of neighbours nobody can follow. */
export const NOISE = {
  en: ['Thanks for watching, and see you next time.', 'And that is the way that it is going to be.', 'You know what I mean, and then you do it.', 'Yes, yes, yes, it is.', 'So let us go on with the next one.'],
  vi: ['Nhớ đăng ký kênh để ủng hộ nhé.', 'Rồi nó cứ như vậy đó mà.', 'Ừ thì mình làm cái đó đi.', 'Xin chào và hẹn gặp lại.', 'Đúng rồi, đúng rồi, là nó đó.'],
} as const
/** A colleague's, right behind what the Pro's person said and before Chief has answered it. */
export const BEHIND = {
  en: ['But not before Monday.', 'And give one to Ines.', 'The first one, I would say.', 'In green, please.', 'No, neither of them.', 'Yes, send it all.'],
  vi: ['Nhưng đừng trước thứ hai.', 'Cho Hạnh một cái nữa.', 'Cái đầu tiên đi.', 'Màu xanh lá nha.', 'Không, bỏ cả hai.', 'Ừ, gửi hết đi.'],
} as const
/** What waits for an answer: one that cannot be taken back, and one that can. */
export const WAITS = {
  en: [[{ says: 'The poster {n} is ready. Print it?', options: ['Print it now', 'Wait with it'], topic: 'poster {n}' }, { says: 'Draft {n} has two titles. Use the short title?', options: ['The short title', 'The long title'], topic: 'draft {n}' }], [{ says: 'The list for party {n} is done. Order the cakes?', options: ['Order the cakes', 'Hold the order'], topic: 'party {n}' }, { says: 'Page {n} has two photos. Take the small photo?', options: ['The small photo', 'The big photo'], topic: 'page {n}' }]],
  vi: [[{ says: 'Xong tấm áp phích {n} rồi. In luôn nhé?', options: ['In luôn', 'Khoan đã'], topic: 'tấm áp phích {n}' }, { says: 'Bản nháp {n} có hai tựa. Dùng tựa ngắn nhé?', options: ['Tựa ngắn', 'Tựa dài'], topic: 'bản nháp {n}' }], [{ says: 'Xong danh sách cho tiệc {n} rồi. Đặt bánh luôn nhé?', options: ['Đặt bánh luôn', 'Khoan đặt'], topic: 'tiệc {n}' }, { says: 'Trang {n} có hai tấm hình. Lấy hình nhỏ nhé?', options: ['Hình nhỏ', 'Hình lớn'], topic: 'trang {n}' }]],
} as const

export const TALKS = { first: FIRST, later: LATER, third: THIRD, fourth: FOURTH, fifth: FIFTH }

/** What the Pro's person says to Chief: as they begin, to what they were asked, and after an answer. `quiet`: silence is an answer to it. */
export const OWN = {
  en: {
    begins: ['What waits for me?', 'How is Harbor?', 'Tell Harbor to use the short title.', 'Anything new?', 'What is Harbor working on?', 'What did they do today?', 'Is anything stuck?', 'How is everything going?'],
    yes: ['Yes.', 'Yes, do it.', 'Yeah, go ahead.', 'Sure.', 'Yes, print it.'], no: ['No.', 'Not yet.', 'No, wait with it.', 'Leave it for now.', 'Later.'],
    asks: ['What does it cost?', 'Is it tested?', 'Why is that?', 'Which one?', 'Can you say that again?', 'Let me think about it.', 'Who asked for that?', 'What would you do?'],
    after: ['Tell me more.', 'And tomorrow?', 'Make it blue then.', 'The small one.', 'That is wrong.', 'How long does it take?', 'What did it cost?', 'Not that one.', 'What is next?', 'Is it done?', 'Show it on the page.', 'Tell Harbor to wait.', 'I meant the other one.', 'It should be blue.', 'And what else?', 'Who asked for that?', 'When will it be done?', 'I think we should wait.'],
    quiet: ['Thanks.', 'Okay.', 'Good.'],
  },
  vi: {
    begins: ['Có gì đang chờ không?', 'Harbor sao rồi?', 'Bảo Harbor dùng tên ngắn thôi.', 'Có gì mới không?', 'Harbor đang làm gì vậy?', 'Hôm nay tụi nó làm được gì?', 'Có gì bị kẹt không?'],
    yes: ['Ừ.', 'Ừ, làm đi.', 'Được, in đi.', 'Ok, làm luôn đi.', 'Có.'], no: ['Không.', 'Chưa.', 'Thôi, để đó đã.', 'Khoan đã.', 'Để sau đi.'],
    asks: ['Hết bao nhiêu tiền?', 'Đã thử chưa?', 'Sao vậy?', 'Cái nào?', 'Nói lại được không?', 'Để nghĩ đã.', 'Ai cần cái đó?'],
    after: ['Kể thêm đi.', 'Còn ngày mai thì sao?', 'Vậy đổi qua màu xanh.', 'Cái nhỏ thôi.', 'Sai rồi.', 'Mất bao lâu?', 'Hết bao nhiêu?', 'Không phải cái đó.', 'Tiếp theo là gì?', 'Xong chưa?', 'Bảo Harbor chờ đã.', 'Ý là cái kia.', 'Còn gì nữa không?', 'Bao giờ xong?'],
    quiet: ['Cảm ơn.', 'Ok.', 'Tốt.'],
  },
} as const

/** What the talk's model answers, made up, each with what its person would say to that: the judge can only tell theirs where it goes on with the talk. */
export const ANSWERS: Record<'en' | 'vi', Array<{ says: string; then: string[] }>> = {
  en: [
    { says: 'Harbor paints the poster. It chose red for the border.', then: ['Make it blue then.', 'Why red?', 'Who asked for that?', 'And when will it be done?', 'Red is wrong.'] },
    { says: 'The tests run for the third time. Two of them are still red.', then: ['Which two?', 'How long does it take?', 'Tell Harbor to skip them.', 'And what did it try?', 'I think we should wait then.'] },
    { says: 'There are two drafts of the letter, a short one and a long one.', then: ['The short one.', 'Read me the short one.', 'Which one is better?', 'Not the long one.', 'What is the difference?'] },
    { says: 'It moved the button to the left side, as the page asked.', then: ['No, to the right.', 'I meant the other button.', 'Show it on the page.', 'Is it done?', 'Why did it do that?'] },
    { says: 'The new server costs forty dollars a month. It has not ordered it yet.', then: ['That is too much.', 'What did the old one cost?', 'Is there a cheaper one?', 'Then let it wait.', 'Who asked for that?'] },
    { says: 'Harbor finished the map an hour ago. Nobody has looked at it.', then: ['Show it on the page.', 'Is it any good?', 'Tell me more.', 'I will look at it tomorrow.', 'What comes next?'] },
    { says: 'It waits for the key to the test database. Only you have that.', then: ['Which key?', 'I gave it yesterday.', 'Where do I find it?', 'It can use the old one.', 'What happens without it?'] },
    { says: 'Three things got done this morning. The biggest is the sign-in page.', then: ['And the other two?', 'Does it work now?', 'Tell me more.', 'What was wrong with it?', 'And tomorrow?'] },
  ],
  vi: [
    { says: 'Harbor đang vẽ tấm áp phích. Nó chọn viền màu đỏ.', then: ['Vậy đổi qua màu xanh.', 'Sao lại màu đỏ?', 'Ai cần cái đó?', 'Bao giờ xong?', 'Màu đỏ sai rồi.'] },
    { says: 'Nó chạy test lần thứ ba rồi. Vẫn còn hai cái đỏ.', then: ['Hai cái nào?', 'Mất bao lâu?', 'Bảo Harbor bỏ qua đi.', 'Nó thử cách gì rồi?', 'Vậy chờ đã.'] },
    { says: 'Có hai bản nháp, một bản ngắn và một bản dài.', then: ['Bản ngắn thôi.', 'Đọc bản ngắn đi.', 'Bản nào hay hơn?', 'Không phải bản dài.', 'Khác nhau chỗ nào?'] },
    { says: 'Máy chủ mới tốn bốn mươi đô một tháng. Nó chưa đặt.', then: ['Mắc quá.', 'Cái cũ hết bao nhiêu?', 'Có cái nào rẻ hơn không?', 'Vậy khoan đặt đã.', 'Ai cần cái đó?'] },
    { says: 'Harbor làm xong bản đồ một tiếng trước. Chưa ai xem.', then: ['Mở lên trang cho xem.', 'Có đẹp không?', 'Kể thêm đi.', 'Mai coi.', 'Tiếp theo là gì?'] },
    { says: 'Sáng nay xong ba việc. Lớn nhất là trang đăng nhập.', then: ['Còn hai việc kia?', 'Giờ chạy được chưa?', 'Kể thêm đi.', 'Lúc trước hỏng gì vậy?', 'Còn ngày mai thì sao?'] },
  ],
}
