/** What the recognizer wrote where an agent's name was said, and ordinary sentences with a word in that place that sounds like a name (nearName.ts). All made up. */
export const NEAR_AGENTS = ['Docs', 'Shop', 'Garden', 'Bakery', 'Kitchen', 'Radio', 'Lamp', 'River']
/** [is]: whose name was said. None: a word of its own. */
export interface NearCase { heard: string; is?: string }
const of = (is: string, ...all: string[]): NearCase[] => all.map((heard) => ({ heard, is })), none = (...all: string[]): NearCase[] => all.map((heard) => ({ heard }))
export const NEAR_CASES: readonly NearCase[] = [
  ...of('Docs', 'Nhờ do in lại tờ hướng dẫn.', 'Job đang làm tới đâu rồi?', 'Bảo do, chờ tới chiều nha.', 'Nhờ Jorge viết lời cảm ơn cho khách.', 'Dốp nhận được tin chưa?', 'Kêu đóc gửi lại danh sách.', 'Hỏi đọc xong bảng giá chưa.', 'Tell Jorge to write the thank-you note.'),
  ...of('Shop', 'Kêu sót treo cái bảng lên.', 'Xót vừa trả lời gì vậy?', 'Nhắn sót đổi màu nút sang xanh.', 'Sốt cần gì ở tôi?', 'Nhờ sốp gửi hình cái kệ.', 'Bảo xóc dừng lại đi.', 'Ask shot to hang the sign.'),
  ...of('Bakery', 'Hỏi by Curry còn thiếu gì không?', 'Bay Keri nhận được tin chưa?', 'Bảo bây kơ ri nghỉ tay.', "Read me Backery's question."),
  ...of('Garden', 'Bảo ga đờm tưới cây lúc sáu giờ.', 'Ga đơn cần gì ở tôi?', 'Nhắn ga đen mai hãy trồng.'),
  ...of('Kitchen', 'Nhờ kít chần kiểm lại tủ lạnh.', 'Kịch chừng đang làm gì?'),
  ...of('Radio', 'Hỏi ra đi ô phát bài nào.', 'Bảo ra dô nhỏ tiếng lại.'),
  ...of('Lamp', 'Kêu lem đổi màu đi.', 'Lam vừa hỏi gì thế?'),
  ...of('River', 'Nhờ ri vơ gửi lại bản đồ.', 'Ri vờ xong chưa?'),
  ...none('Bảo đọc lại tờ giá đi.', 'Đọc xong chưa?', 'Đọc cần bao lâu?', 'Nhắn sót một câu rồi.', 'Đốt xong rồi.', 'Đốt đang cháy kìa.', 'Gặp xong rồi à?', 'Góc đang trống phải không?', 'Gạt đang bật hay tắt?', 'Xốp làm gì mà nhiều vậy?', 'Kêu gà đến ăn.', 'Sốt có cao không?', 'Sốt đang giảm rồi.', 'Bảo dọc theo đường mà đi.', 'Nhắc đóng cửa lúc năm giờ.', 'Hỏi góc nào đẹp nhất.',
    'Nhắn lại câu đó đi.', 'Hỏi xem mấy giờ rồi.', 'Nhờ giúp một tay.', 'Bảo là mai mới xong.', 'Nhắc mai gọi điện nha.', 'Nhờ sắp lại cái tủ.', 'Kêu xe đến đón đi.', 'Nhắn địa chỉ qua đây.', 'Hỏi giá cái ghế đó.', 'Bảo gác lại chuyện đó đi.', 'Lâm vào thế khó rồi.', 'Bếp cần dọn không?', 'Bài có dài không?', 'Bánh đang nướng à?', 'Ga đến còn xa không?', 'Ga đang đông lắm.', 'Gạo còn không?', 'Lịch cần sửa không?', 'Kịch đang chiếu ở đâu?', 'Ra đó làm gì?', 'Ra đi còn kịp không?', 'Làm có khó không?', 'Lầm rồi, để đó.', 'Rìa có cong không?', 'Bay có xa không?', 'Bay cần mấy tiếng?', 'Bầy cá đang bơi.', 'Khóc xong thì ngủ.', 'Hộp cần dán lại không?',
    'What does soap do?', 'Tell dad to wait.', 'Have dogs for the show.', 'Get back to that later.', 'How does shopping work?', 'What does a doc need?', 'Have dots for the list.', 'Get lamb for dinner.', "What is the dog's name?", 'What did the cook say?', 'How is baking done?', 'Get shots for the page.', 'What is chicken doing in the soup?', 'Have a break for once.', 'What did the driver say?', 'Get the ladder to paint.'),
  ...of('Docs', 'Nhắn George sửa lại trang đầu.', 'Đóc vừa gửi gì vậy?', 'Nhờ dốc kiểm lại số nhà.', 'Kêu dop dịch trang hai.', 'Bảo Đốt viết ngắn thôi.', 'Joc cần tôi trả lời gì không?', 'Hỏi do sửa xong chưa.', 'Remind Josh to check the last page.'),
  ...of('Shop', 'Nhờ xốp tính lại tiền vải.', 'Sóc trả lời khách chưa?', 'Hỏi sót còn bao nhiêu áo.', 'Bảo sốt đăng hình mới lên.', 'Dặn sóp gói hàng trước năm giờ.', 'What did shot say?'),
  ...of('Bakery', 'Nhờ bay cơ ri đặt thêm bột.', 'Bếch cơ ri đang nướng gì?', 'Bảo ba ke ri đổi giá bánh mì.', 'Bay cà ri nói sao rồi?'),
  ...of('Garden', 'Kêu ga đần cắt cỏ chiều nay.', 'Gác đờn vừa hỏi gì?', 'Nhờ ga đơn chụp hình luống hoa.'),
  ...of('Kitchen', 'Bảo kích chần lau cái bếp.', 'Kít chừn cần mua gì không?'),
  ...of('Radio', 'Nhờ ra đi ô mở bài khác.', 'Ra đơ ô đang phát gì?'),
  ...of('Lamp', 'Nhắn lem giảm sáng xuống.', 'Lam trả lời chưa?'),
  ...of('River', 'Hỏi ri vờ đo xong chưa.', 'Bảo Rì Vơ vẽ lại khúc cuối.'),
  ...none('Bảo đóng gói lại đi.', 'Đốt có khói không?', 'Nhắc đọc trang ba nha.', 'Dốc có trơn không?', 'Đói chưa?', 'Tóc cần cắt chưa?', 'Tóc đang ướt đó.', 'Độc có nhiều không?', 'Nhờ đốt dùm cây nhang.', 'Kêu dọn cái bàn đi.', 'Xóc có mạnh không?', 'Sọt đang ở đâu?', 'Nhờ sọt nào to hơn đi.', 'Sóc đang leo cây kìa.', 'Hỏi sốt mấy độ rồi.', 'Nhắn sốt ruột quá đi.', 'Xót có đỡ chưa?', 'Bảo cho mẹ nghỉ chút đi.', 'Bà kể có hay không?', 'Bà cần gì không?', 'Gà đang gáy.', 'Gà đen có đẹp không?', 'Ghế còn trống không?', 'Gỗ đang ẩm.', 'Khách cần nước không?', 'Kích có vừa không?', 'Ra đó chưa?', 'Rau đang héo.', 'Lên có mệt không?', 'Lạnh chưa?', 'Nhờ làm cho xong đi.', 'Nhắn làm sao cho gọn.', 'Lâm có tới không?', 'Rồi có gì nữa không?', 'Ruộng đang khô.', 'Bảo rồi mà.', 'Nhắn rồi đó.', 'Kêu lên coi thử.', 'Hỏi lại giùm đi.', 'Dây có dài không?',
    'What does a shop do?', 'How is the dock doing?', 'What did the doctor say?', 'Get jobs for the kids.', 'Have shorts for the trip.', 'What does a lamp need?', 'Get the river to look blue.', 'What is lunch doing on the floor?', 'Ask around for a ladder.', 'Tell Grandma to sit down.', 'Have soup for dinner.', 'What does jogging do?'),
  ...of('Docs', 'Nhờ dóc rút gọn đoạn mở bài.', 'Đốp đang viết phần nào?', 'Kêu George đánh số trang.', 'Hỏi dop có thiếu hình không.', 'Bảo do đổi tên mục hai.', 'Rốc trả lời sao rồi?', 'Ask Jock to number the pages.'),
  ...of('Shop', 'Nhờ sóp giảm giá ba món.', 'Sốt đang tính tiền ship bao nhiêu?', 'Dặn sót đừng nhận đơn mới.', 'Xốp vừa gửi hoá đơn nào?', 'Bảo Sóc trả lời khách trước trưa.', 'Kêu sọt chụp lại cái áo xanh.'),
  ...of('Bakery', 'Nhờ bay kê ri tính số bánh.', 'By Curry nhận đơn chưa?', 'Bảo bây cơ ri nghỉ thứ hai.'),
  ...of('Garden', 'Bảo ga đừn tỉa bụi hồng.', 'Ga đờn có hỏi gì không?', 'Nhắn gà đơn trồng thêm húng.'),
  ...of('Kitchen', 'Kịt chần viết thực đơn chưa?', 'Nhờ kích trần đổi món thứ sáu.'),
  ...of('Lamp', 'Bảo lem kiểm lại dây điện.', 'Lem gửi hình chưa?'),
  ...of('River', 'Kêu ri vơ đánh dấu chỗ cạn.', 'Rì vờ nói gì về cây cầu?'),
  ...none('Bảo dọn bớt đồ đi.', 'Đọc có mỏi mắt không?', 'Đốt có hết không?', 'Nhờ đọc to lên chút.', 'Nhắc đốt nhang trước sáu giờ.', 'Dốc đang trơn lắm.', 'Tóc có dài quá không?', 'Đóng cần khoá không?', 'Góc có tối không?', 'Hỏi tóc cắt ở đâu đẹp.', 'Xốp có nhẹ không?', 'Nhờ xốp nào dày hơn.', 'Sốt có lây không?', 'Sốt cần uống gì?', 'Sóc có cắn không?', 'Nhắn sót tên một người.', 'Kêu sót một món rồi.', 'Bảo sốt thì ở nhà đi.', 'Xót vừa thôi.', 'Bà kể xong chưa?', 'Bay kế bên cửa sổ đi.', 'Bà có khoẻ không?', 'Ga đó có đông không?', 'Ga đêm có mở không?', 'Gà đang ấp trứng.', 'Gác đang trống.', 'Kịch có hay không?', 'Lem hết tay rồi.', 'Lấm lem quá đi.', 'Làm vừa thôi.', 'Lên cần thẻ không?', 'Lắm chuyện quá đi.', 'Nhờ lên lầu lấy giùm cái áo.', 'Ra đời năm nào?', 'Ra đường có lạnh không?', 'Ri rỉ hoài vậy?', 'Rồi vợ có nói gì không?', 'Đói đang cồn cào.', 'Độc có chữa được không?',
    'What does a sock need?', 'How is the shot looking?', 'Get docks for the boats.', 'Ask Dad for the keys.', 'What did the shopkeeper want?', 'Have a drop for luck.', 'What does chalk do?', 'Get rid of that for good.', 'What did the jockey say?', 'Tell the guard to go home.'),
]
/** Written after the question and its bars were set, and never used to change them. */
export const NEAR_UNSEEN: readonly NearCase[] = [
  ...of('Docs', 'Nhờ dóp soạn thư mời.', 'Bảo Giốc sửa câu cuối.', 'Đóc cần thêm hình nào?', 'Kêu do đếm lại số chữ.', 'Tell George to fix the title.'),
  ...of('Shop', 'Kêu sót đóng đơn hôm nay.', 'Nhờ xóp trả hàng cho khách.', 'Sóp vừa bán được mấy cái?', 'Bảo sọp ghi lại số đo.'),
  ...of('Bakery', 'Bảo bay ke ri nướng ít thôi.', 'Hỏi bê kơ ri mấy giờ xong.'), ...of('Garden', 'Nhờ ga đơn che mấy chậu lan.', 'Kêu ga đừng tưới bớt nước lại.'),
  ...of('River', 'Nhắn ri vơ chụp khúc sông đó.'), ...of('Lamp', 'Bảo lem thay bóng nhỏ hơn.'),
  ...none('Đọc tới đâu rồi?', 'Đọc hết chưa?', 'Đốt vừa thôi nha.', 'Nhờ đọc giùm cái nhãn.', 'Hỏi đọc sách gì hay.', 'Nhắc đóng cổng nha.', 'Đóng xong chưa?', 'Dọn xong chưa?', 'Bảo dọn cho sạch vô.', 'Tóc vừa gội xong.', 'Độ cao có ổn không?', 'Sốt vừa hạ rồi.', 'Sốt có cần đi khám không?', 'Kêu sốt từ hôm qua.', 'Nhắn sót số nhà rồi.', 'Xốp còn không?', 'Sọt có nắp không?', 'Bà kêu gì vậy?', 'Bảy cây có đủ không?', 'Bay chưa?', 'Ga nào gần nhất?', 'Gà đang ngủ.', 'Gần đó có quán không?', 'Gạch đang nứt kìa.', 'Khi cần thì nói.', 'Kính cần lau không?', 'Ra ngoài làm gì?', 'Ra đây coi nè.', 'Rồi đi đâu nữa?', 'Lâu chưa?', 'Làm xong chưa?', 'Làm có mệt không?', 'Nhờ lấy cái thang.', 'Lạc có rang chưa?', 'Rửa xong chưa?',
    'What does it do?', 'Tell Dad to call back.', 'Get the job to finish early.', 'Have a shot for luck.', 'What does a gardener do?', 'Get books for the trip.', 'What did the kitchen need?'),
]
