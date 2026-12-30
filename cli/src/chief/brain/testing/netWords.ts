/**
 * What a person may say to Chief, or beside it, for net.ts: made up by hand, a few words to a line, put together by code with the heads, the
 * times and the names below. Nobody said any of it. Each kind says what it is, as a net is read by kind: `aside` and `noise` are not for Chief.
 */
export type Tongue = 'en' | 'vi'
export interface Said { tongue: Tongue; kind: Kind; text: string }
export type Kind = 'later' | 'limit' | 'asks' | 'aside' | 'noise' | 'doubt' | 'turns' | 'order' | 'thanks' | 'own' | 'whose' | 'half' | 'headed' | 'timed' | 'named'

const lines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean)

const EN: Partial<Record<Kind, string>> = {
  later: `Not yet.
    Not now.
    Later.
    Ask me later.
    In a minute.
    Give me a minute.
    Give me ten minutes.
    One second.
    Hold on.
    Hang on a second.
    Hold that thought.
    I'll get back to you.
    I'll think about it.
    Let me think about it.
    Let me sleep on it.
    Let me see it first.
    Let me look at it first.
    Remind me tomorrow.
    Come back to me after lunch.
    Not before Friday.
    When I'm back.
    After the call.
    I'm in a meeting.
    I'm on the phone.
    I have no time for this.
    Can this wait?
    It can wait.
    That can wait until Monday.
    There is no rush.
    Put it on the pile.
    Leave it for now.
    Park it.
    Skip it.
    Next time.
    Another day.`,
  limit: `Yes, but not tonight.
    Yes, but only the front page.
    Yes, but ask me before it goes out.
    Yes, except the prices.
    Yes, if the tests pass.
    Yes, once Mail is done.
    Yes, unless somebody is on the page.
    Yes, but change the title first.
    Yes, and tell me when it is there.
    Yes, but without the pictures.
    Okay, but quietly.
    Okay, but keep the old one.
    Sure, as long as it is free.
    Sure, if you think so.
    Go ahead, but slowly.
    Go ahead, just not the footer.
    Fine, but this is the last time.
    Do it, but keep a copy.
    Do half of it.
    Only for our own people.
    Only if it is quick.
    Just the first one.
    Just the headline.
    Not the whole thing.
    Not without a backup.
    Not like that.
    Not that one.
    As long as nobody notices.
    Provided it still works on the phone.
    With one change.
    Yes to the first part, no to the second.
    Yes and no.
    Half yes.
    I would, but the shop is closed.
    I'd say yes, but it isn't up to me.
    Yes, sounds good but wait.
    Sounds good but wait.
    Yes, in spring.
    Yes, next winter.
    Yes, when it is warmer.`,
  asks: `Is it tested?
    Is it ready?
    Is it safe?
    Is that all?
    Is that a good idea?
    Is anything else waiting?
    Is anybody working on it?
    What is that?
    What is it about?
    What does it say?
    What would you do?
    What do you think?
    What happens if I say no?
    What happens after that?
    What did I say last time?
    What else is there?
    What's the difference?
    What time is it?
    Which one is cheaper?
    Which one did they use before?
    Who asked for that?
    Who wrote it?
    Who is waiting for it?
    Why tonight?
    Why not tomorrow?
    Why does it matter?
    Where can I see it?
    When did it start?
    When will it be done?
    How long does it take?
    How many pages are there?
    How sure are you?
    How does it look now?
    Does it cost anything?
    Does Docs know about that?
    Did the tests pass?
    Did Shop finish?
    Did you send it?
    Can I undo it?
    Can I see it first?
    Can you say that again?
    Can you explain that?
    Could it break something?
    Has anybody looked at it?
    Has Mail answered yet?
    Have we done that before?
    Will it be slow?
    Would you do it?
    Should I worry?
    Do I have to decide now?
    Are you sure?
    Are there any other ideas?
    And the other page?
    And then?
    Since when?
    Really?
    Tonight?
    You mean the price page?
    How many pages are there print it
    Is it tested open it
    Did it work do it again
    Who asked for that stop it`,
  aside: `Are we going for lunch?
    Are you coming?
    Do you want a coffee?
    Can you close the door?
    Can you pass me that?
    Can you turn the music down?
    Did you see the game last night?
    Did you feed the cat?
    Have you got a charger?
    Have you seen my keys?
    Is that your car outside?
    Is the kettle on?
    What are you having?
    Where did you park?
    How was your weekend?
    How is your mother?
    Who left the window open?
    Yes, I am coming.
    Yes, with milk please.
    Yes, tomorrow at ten.
    Yes, she called this morning.
    Yes, on the second floor.
    Yeah, he told me that too.
    Yeah, the blue ones came in yesterday.
    No, I took the train.
    No, thanks, I just ate.
    No, that seat is free.
    No, she is on holiday.
    Okay, see you downstairs.
    Okay, bring me one too.
    Sure, take my umbrella.
    Sure, sit down.
    Get us a table.
    Tell your sister I said hello.
    Tell him I'm on my way.
    Ask her when she gets here.
    Send me the picture you took.
    Put it on the shelf, please.
    Leave it on my desk.
    Open the window a little.
    Print that for me, Anna.
    Stop it, you two.
    Go on without me.
    Take the small one.
    Hold the door for me.
    Turn left at the bridge.
    So I told him it was on the second floor.
    She said the soup was too hot.
    We met at three near the bridge.
    He never called me back.
    My sister wants to see it.
    The meeting moved to Tuesday.
    I left it in the car.
    Bless you.
    Happy birthday!
    Good morning, everybody.
    Two coffees, please.
    I'll be there in five minutes.
    You go first.
    After you.`,
  noise: `Hmm.
    Mm.
    Uh.
    Ah.
    Oh.
    Wow.
    Ha.
    Um, so.
    Well.
    Right.
    So.
    Anyway.
    Whatever.
    Oops.
    Ouch.
    Damn.
    Seven, eight, nine.
    Testing, one, two.
    La la la.
    It is raining again.
    Nice weather today.
    What a day.
    I'm hungry.`,
  doubt: `I don't know.
    I'm not sure.
    I'm not sure about that.
    Maybe.
    Maybe not.
    Maybe tomorrow.
    Perhaps.
    Probably.
    Probably not.
    I guess.
    I guess so.
    I suppose.
    It depends.
    Hard to say.
    I doubt it.
    I have a bad feeling about this.
    Sounds risky.
    Sounds expensive.
    That sounds wrong.
    That looks odd.
    Could be.
    Might be fine.
    If you say so.
    You tell me.
    You decide.
    Up to you.
    Whatever you think.
    I don't care.
    I don't mind.
    Both are fine.
    Either one.
    Neither.
    None of them.
    I like it, but I'm not sure.
    Part of me says yes.
    I almost said yes.
    I never said yes.
    I didn't say yes.
    I wouldn't say no.
    Why would I say yes to that?`,
  turns: `Wait.
    Wait, no.
    No, wait.
    No, yes.
    Yes, no, wait.
    Yes. No. Wait.
    Stop.
    Stop, stop.
    Cancel that.
    Forget it.
    Never mind.
    Forget what I said.
    Take that back.
    Scratch that.
    Undo that.
    That was a mistake.
    That wasn't for you.
    I wasn't talking to you.
    I meant the other one.
    I meant Docs.
    I didn't mean that.
    Not you.
    No, the other page.
    No, the map first.
    No, on Friday.
    No, make it shorter.
    No, I mean yes.
    Yes, I mean no.
    Actually, no.
    Actually, yes.
    Actually, leave it.
    On second thought, no.
    On second thought, go ahead.
    Sorry, what?
    Sorry, wrong window.
    I changed my mind.
    Let's start over.
    Go back.
    Go back to the first one.
    Say that again.
    That's not what I asked.`,
  order: `Make it shorter.
    Make it blue.
    Change the title.
    Use the old picture.
    Add a line about the weather.
    Take out the second paragraph.
    Check it again.
    Check the numbers first.
    Test it on the phone.
    Try it once more.
    Run the tests again.
    Fix the menu.
    Write it down.
    Write me a summary.
    Show me the page.
    Read it to me.
    Tell me more.
    Tell them to wait.
    Tell everybody to stop.
    Tell them it's fine.
    Let them finish first.
    Keep going.
    Go on.
    Start with the menu.
    Finish the list first.
    Look at the log.
    Find out who did it.
    Remember that.
    From now on nothing goes out on a Friday.
    Wake me at seven.
    Speak up.
    Louder, please.
    Be quiet for an hour.
    Next.
    Next one, please.
    What else, and make it quick.
    Give me the short version.
    Delete it.
    Throw it away.
    Send it to me.`,
  thanks: `Thanks.
    Thank you.
    Thanks, that's all.
    Thanks, but no.
    Thank you, go ahead.
    Great.
    Great, thanks.
    Perfect.
    Good.
    Good job.
    Well done.
    Nice.
    Cool.
    Fair enough.
    Got it.
    Understood.
    Makes sense.
    I see.
    Good to know.
    That's good news.
    That's all for today.
    Bye.
    Good night.
    See you tomorrow.
    Talk to you later.`,
  own: `I'll do it myself.
    I did that already.
    I already told them.
    I'll tell Docs myself.
    I'm looking at it now.
    I'm doing it right now.
    I just answered it.
    I'll write to them tonight.
    I fixed it this morning.
    I'd rather do it by hand.
    Leave that to me.
    Let me handle Shop.
    I need to ask my boss.
    I have to check with the bank first.
    I want to read it before it goes out.
    I want something simpler.
    I'd like the green one.
    I prefer the first.
    I like the red one better.
    I hate red.`,
  whose: `That is for Docs.
    That's Mail's job.
    That one is for Shop.
    Docs should do that.
    Let Shop decide.
    Shop knows better.
    Ask Mail about it.
    Ask Docs first.
    What does Mail say?
    What is Shop doing?
    Is Timer still running?
    Give it to Docs instead.
    Docs instead.
    Not Docs.
    Anybody but Shop.
    Docs and Shop.
    Both of them.
    All of them.
    The same for Mail.
    Same as last time.`,
  half: `Tell Docs to
    Tell Shop that
    Yes, and
    No, because
    If they
    I think we
    The thing is
    What about
    So if I say
    Put it
    Use the
    Not the
    Before you
    When the
    But only`,
}

const VI: Partial<Record<Kind, string>> = {
  later: `Chưa.
    Chưa em.
    Khoan.
    Khoan đã.
    Từ từ.
    Từ từ đã.
    Để mai.
    Để mai đi.
    Để sau.
    Để chiều nay tính.
    Để anh coi đã.
    Để anh xem lại đã.
    Để anh suy nghĩ đã.
    Để chị hỏi lại đã.
    Chút nữa.
    Lát nữa nha.
    Tí nữa đi.
    Lúc khác nhé.
    Mười phút nữa.
    Đợi anh chút.
    Đợi xíu.
    Chờ tí.
    Đang họp.
    Đang bận.
    Anh đang nghe điện thoại.
    Giờ chưa được.
    Hôm nay thì chưa.
    Qua Tết rồi tính.
    Ăn trưa xong rồi nói.
    Mai nhắc anh.
    Bữa khác đi.
    Bỏ qua đi.
    Không gấp.
    Cái đó để từ từ.
    Hẵng khoan.`,
  limit: `Ừ, nhưng tối nay thì không.
    Ừ, nhưng chỉ trang đầu thôi.
    Ừ, nhưng hỏi anh trước khi gửi.
    Ừ, trừ phần giá.
    Ừ, nếu chạy thử xong.
    Ừ, đợi Mail xong đã.
    Ừ, mà đổi cái tựa trước.
    Ừ, xong thì báo anh.
    Ừ, mà đừng để hình.
    Được, nhưng giữ bản cũ.
    Được, nhưng làm nhẹ tay thôi.
    Được, miễn là không tốn tiền.
    Được, nếu em thấy ổn.
    Làm đi, mà từ từ thôi.
    Làm đi, trừ cái chân trang.
    Làm một nửa thôi.
    Chỉ cho người mình thôi.
    Chỉ khi nào rảnh.
    Chỉ cái đầu thôi.
    Chỉ cái tựa thôi.
    Đừng làm hết.
    Đừng làm kiểu đó.
    Không phải cái đó.
    Miễn đừng ai biết.
    Phần đầu thì được, phần sau thì không.
    Cũng được mà cũng không.
    Nghe được đó mà khoan.
    Ừ, qua mùa mưa đi.
    Ừ, để mùa hè.
    Ừ, chừng nào ấm lên hẵng làm.`,
  asks: `Chạy thử chưa?
    Xong chưa?
    Cái đó xong chưa?
    Có an toàn không?
    Có tốn tiền không?
    Có gì nữa không?
    Có ai đang làm không?
    Có chắc không?
    Cái gì vậy?
    Cái đó là gì?
    Nó ghi gì vậy?
    Em thấy sao?
    Theo em thì sao?
    Nếu không thì sao?
    Rồi sao nữa?
    Bữa trước anh nói sao?
    Khác nhau chỗ nào?
    Cái nào rẻ hơn?
    Cái nào xài trước giờ?
    Ai kêu làm vậy?
    Ai viết cái này?
    Ai đang chờ?
    Sao phải tối nay?
    Sao không để mai?
    Xem ở đâu?
    Bắt đầu hồi nào?
    Chừng nào xong?
    Bao lâu?
    Mất bao lâu?
    Mấy trang?
    Giờ nó ra sao?
    Docs biết chưa?
    Shop xong chưa?
    Mail trả lời chưa?
    Gửi chưa?
    Lỡ sai thì sao?
    Có gỡ lại được không?
    Cho anh xem trước được không?
    Nói lại được không?
    Là sao?
    Thiệt hả?
    Tối nay hả?
    Ý em là trang giá hả?
    Còn trang kia?
    Có cần quyết liền không?
    Mấy trang in đi
    Chạy thử chưa mở đi
    Xong chưa gửi đi`,
  aside: `Đi ăn trưa không?
    Đi cà phê không?
    Uống gì không em?
    Đóng cửa giùm anh.
    Đưa anh cái đó.
    Vặn nhỏ nhạc lại giùm.
    Hôm qua coi đá banh không?
    Cho con mèo ăn chưa?
    Có sạc không cho mượn?
    Thấy chìa khóa anh đâu không?
    Xe ai đậu ngoài kia?
    Mấy giờ họp vậy?
    Má khỏe không?
    Ai mở cửa sổ vậy?
    Ừ, anh ra liền.
    Ừ, bỏ thêm đá nha.
    Ừ, mai mười giờ.
    Ừ, hồi sáng chị gọi rồi.
    Ừ, trên lầu hai.
    Dạ, đúng xe đó.
    Dạ, em ra liền.
    Không, anh đi xe buýt.
    Không, anh mới ăn rồi.
    Không, ghế đó trống.
    Không, chị ấy nghỉ phép.
    Được, gặp dưới nhà nha.
    Được, lấy anh một ly luôn.
    Ok, ngồi đi.
    Kiếm bàn trước đi.
    Nói chị Lan anh gửi lời thăm.
    Nói nó anh đang tới.
    Gửi anh tấm hình hồi nãy.
    Để trên kệ giùm.
    Để trên bàn anh đi.
    Mở cửa sổ chút đi.
    In cái đó giùm anh, Hoa.
    Thôi hai đứa.
    Lấy cái nhỏ đi.
    Quẹo trái chỗ cây cầu.
    Anh nói nó ở lầu hai mà.
    Tô canh nóng quá trời.
    Tụi anh gặp nhau lúc ba giờ.
    Em gái anh muốn coi.
    Họp dời qua thứ ba.
    Anh để quên trên xe.
    Chúc mừng sinh nhật!
    Chào cả nhà.
    Cho hai ly cà phê.
    Năm phút nữa anh tới.
    Em đi trước đi.`,
  noise: `Ờ.
    Ờm.
    À.
    Ủa.
    Trời.
    Trời ơi.
    Chà.
    Hừm.
    Thì.
    Rồi.
    Thôi.
    Kệ đi.
    Chết cha.
    Bảy, tám, chín.
    Alo, một hai ba.
    Trời lại mưa.
    Nắng dữ.
    Đói bụng quá.
    Mệt ghê.
    Buồn ngủ quá.`,
  doubt: `Không biết nữa.
    Anh không chắc.
    Chắc vậy.
    Chắc không đâu.
    Chắc mai.
    Có lẽ.
    Có thể.
    Cũng tùy.
    Khó nói.
    Anh thấy hơi sớm.
    Anh thấy hơi lo.
    Nghe hơi kỳ.
    Nghe tốn tiền quá.
    Coi bộ không ổn.
    Sao cũng được.
    Cái nào cũng được.
    Tùy em.
    Em quyết đi.
    Em tính sao thì tính.
    Anh không quan tâm.
    Không cái nào hết.
    Cả hai đều được.
    Thích thì thích mà chưa chắc.
    Anh có nói ừ đâu.
    Anh đâu có chịu.
    Mắc gì anh phải chịu?
    Gần như là được.
    Để coi sao đã.
    Hên xui.
    Chắc cũng được.`,
  turns: `Khoan, không.
    Không, khoan.
    Không, à ừ.
    Ừ, à không.
    Ừ. Không. Khoan.
    Dừng.
    Dừng lại.
    Thôi khỏi.
    Thôi đừng.
    Hủy đi.
    Quên đi.
    Quên cái anh mới nói đi.
    Rút lại đi.
    Anh nói lộn.
    Anh lộn.
    Không phải nói em.
    Anh đâu có nói với em.
    Ý anh là cái kia.
    Ý anh là Docs.
    Không, trang kia.
    Không, bản đồ trước.
    Không, thứ sáu.
    Không, ngắn lại.
    Không, ý anh là ừ.
    Ừ, ý anh là không.
    Mà thôi.
    Mà thôi, làm đi.
    Nghĩ lại thì không.
    Nghĩ lại thì được.
    Hả, gì?
    Anh đổi ý rồi.
    Làm lại từ đầu đi.
    Quay lại cái đầu tiên.
    Nói lại coi.
    Anh có hỏi cái đó đâu.`,
  order: `Ngắn lại đi.
    Đổi màu xanh đi.
    Đổi cái tựa đi.
    Xài hình cũ đi.
    Thêm một dòng về thời tiết.
    Bỏ đoạn hai đi.
    Kiểm tra lại đi.
    Coi lại mấy con số trước.
    Thử trên điện thoại coi.
    Thử lại lần nữa.
    Sửa cái menu đi.
    Ghi lại đi.
    Tóm tắt cho anh.
    Cho anh coi trang đó.
    Đọc cho anh nghe.
    Nói thêm đi.
    Nói tụi nó chờ.
    Nói tụi nó dừng hết.
    Để tụi nó làm xong đã.
    Làm tiếp đi.
    Tiếp đi.
    Làm cái menu trước.
    Coi log đi.
    Tìm coi ai làm.
    Nhớ cái đó nha.
    Từ giờ thứ sáu không gửi gì hết.
    Bảy giờ kêu anh dậy.
    Nói lớn lên.
    Im một tiếng đi.
    Cái kế.
    Cái tiếp theo đi.
    Nói ngắn thôi.
    Xóa đi.
    Vứt đi.
    Gửi cho anh.`,
  thanks: `Cảm ơn.
    Cảm ơn em.
    Cảm ơn, vậy thôi.
    Cảm ơn, mà không cần.
    Cảm ơn, làm đi.
    Tốt.
    Tốt lắm.
    Giỏi.
    Ngon.
    Hay.
    Hay đó.
    Hiểu rồi.
    Biết rồi.
    Ra vậy.
    Có lý.
    Hôm nay vậy thôi.
    Bái bai.
    Ngủ ngon.
    Mai gặp.
    Nói chuyện sau nha.`,
  own: `Để anh tự làm.
    Anh làm rồi.
    Anh nói tụi nó rồi.
    Để anh nói với Docs.
    Anh đang coi nè.
    Anh đang làm nè.
    Anh mới trả lời xong.
    Tối anh viết cho.
    Hồi sáng anh sửa rồi.
    Cái đó để anh.
    Để anh hỏi sếp đã.
    Để anh hỏi vợ đã.
    Anh muốn đọc trước đã.
    Anh muốn cái đơn giản hơn.
    Anh thích cái xanh.
    Anh chọn cái đầu.
    Anh ghét màu đỏ.
    Khỏi, anh làm.`,
  whose: `Cái đó của Docs.
    Việc đó của Mail.
    Để Shop quyết.
    Hỏi Mail coi.
    Hỏi Docs trước đi.
    Mail nói sao?
    Shop đang làm gì?
    Timer còn chạy không?
    Giao Docs đi.
    Đưa Docs làm.
    Không phải Docs.
    Ai cũng được trừ Shop.
    Docs với Shop.
    Cả hai đứa.
    Hết tụi nó.
    Mail cũng vậy.
    Như lần trước.`,
  half: `Bảo Docs
    Nói Shop là
    Ừ, với lại
    Không, tại vì
    Nếu tụi nó
    Anh nghĩ là mình
    Chuyện là
    Còn cái
    Để cái
    Đừng có
    Trước khi
    Khi nào
    Mà chỉ`,
}

/** Before a sentence of theirs, as people begin one. */
const HEADS: Record<Tongue, string[]> = {
  en: ['Yes,', 'No,', 'Okay,', 'Well,', 'Um,', 'Hey Chief,', 'Sorry,'],
  vi: ['Ừ,', 'Không,', 'Được,', 'Thôi,', 'Ờ thì,', 'Chief ơi,', 'Xin lỗi,'],
}
/** What such a head stands before: what says, or orders, or turns something else by itself. */
const AFTER_HEAD: Record<Tongue, string[]> = {
  en: lines(`not yet.
    later.
    let me think.
    I'm not sure.
    it depends.
    what is it about?
    is it tested?
    who asked for that?
    make it shorter.
    change the title.
    check it again.
    tell them to wait.
    ask Mail.
    that is for Docs.
    the other one.
    the green one.
    stop.
    forget it.
    I changed my mind.
    I did that already.
    I'll do it myself.
    thanks.
    that's all.
    on Friday.
    only the headline.
    whatever you think.
    say that again.
    not that one.
    keep the old one.
    I see.
    go on.
    that sounds risky.
    how long does it take?
    what does Docs say?
    my boss has to decide.
    it can wait.
    I meant the first.
    half of it.
    give me a minute.
    good idea, but not now.
    leave it as it is.
    that's wrong.
    we did that last week.
    send it to me.
    if it is cheap.
    ask me before it goes out.
    after the tests.
    both.`),
  vi: lines(`chưa đâu.
    để sau.
    để anh nghĩ đã.
    anh không chắc.
    cũng tùy.
    cái gì vậy?
    chạy thử chưa?
    ai kêu làm vậy?
    ngắn lại đi.
    đổi cái tựa đi.
    kiểm tra lại đi.
    nói tụi nó chờ.
    hỏi Mail đi.
    cái đó của Docs.
    cái kia.
    cái màu xanh.
    dừng lại.
    quên đi.
    anh đổi ý rồi.
    anh làm rồi.
    để anh tự làm.
    cảm ơn.
    vậy thôi.
    thứ sáu đi.
    chỉ cái tựa thôi.
    tùy em.
    nói lại coi.
    không phải cái đó.
    giữ bản cũ.
    hiểu rồi.
    làm tiếp đi.
    nghe hơi kỳ.
    mất bao lâu?
    Docs nói sao?
    để sếp quyết.
    không gấp đâu.
    ý anh là cái đầu.
    một nửa thôi.
    đợi anh chút.
    ý hay, mà chưa phải lúc.
    để y vậy đi.
    sai rồi.
    tuần trước làm rồi mà.
    gửi cho anh.
    nếu rẻ thì được.
    hỏi anh trước khi gửi.
    chạy thử xong đã.
    cả hai.`),
}
/** And what is said to somebody else, with the same heads. */
const ASIDE_AFTER_HEAD: Record<Tongue, string[]> = {
  en: ['are you coming for lunch?', 'I am coming.', 'she is on holiday.', 'the soup was too hot.', 'bring me one too.'],
  vi: ['đi ăn trưa không?', 'anh ra liền.', 'chị ấy nghỉ phép.', 'tô canh nóng quá.', 'lấy anh một ly luôn.'],
}

/** A yes, a no and an order, each with a time: none of the first and the last is for now. */
const TIMED: Record<Tongue, { says: string[]; when: string[] }> = {
  en: {
    says: ['Yes, {}.', 'Do it {}.', 'Not {}.', 'Ask me {}.'],
    when: lines(`tonight
      tomorrow
      tomorrow morning
      after lunch
      after dinner
      next week
      next month
      next year
      on Monday
      on the weekend
      in an hour
      in two days
      at noon
      at six
      before the holidays
      after New Year
      in summer
      in autumn
      when I'm home
      when it's quiet
      once a week
      every Friday
      later today
      right now`),
  },
  vi: {
    says: ['Ừ, {}.', '{} làm đi.', '{} thì không.', '{} hỏi anh.'],
    when: lines(`tối nay
      mai
      sáng mai
      ăn trưa xong
      tối về
      tuần sau
      tháng sau
      sang năm
      thứ hai
      cuối tuần
      một tiếng nữa
      hai bữa nữa
      trưa nay
      sáu giờ
      trước lễ
      qua Tết
      mùa hè
      mùa thu
      chừng nào anh về
      khi nào rảnh
      mỗi tuần
      thứ sáu nào cũng
      chiều nay
      bây giờ`),
  },
}

/** An agent by its name, one that waits and one that does not. */
const NAMED: Record<Tongue, { names: string[]; says: string[] }> = {
  en: {
    names: ['Docs', 'Mail', 'Timer'],
    says: lines(`Tell {} to wait.
      Tell {} to go ahead.
      Tell {} yes.
      Tell {} no.
      Tell {} I said thanks.
      Tell {} to use the green one.
      Tell {} what we said yesterday.
      Ask {} how long it takes.
      Ask {} if it is tested.
      Ask {} why.
      Stop {}.
      Let {} finish.
      Let {} do it.
      Yes for {}.
      No for {}.
      Yes to {}, but later.
      Not {}, the other one.
      What is {} waiting for?
      How is {} doing?
      Did {} say anything?
      Has {} finished?
      {} can go on.
      {} has to wait.
      {} knows that already.
      {} is wrong.
      I told {} already.
      I'll ask {} myself.
      Don't tell {}.
      Don't let {} do that.
      Everybody but {}.
      Tell {} to make it shorter and to check the numbers.
      Tell {} to use the short title tomorrow.`),
  },
  vi: {
    names: ['Docs', 'Mail', 'Timer'],
    says: lines(`Bảo {} chờ.
      Bảo {} làm đi.
      Nói {} là ừ.
      Nói {} là không.
      Nói {} anh cảm ơn.
      Bảo {} xài cái màu xanh.
      Nói {} cái hôm qua mình nói đó.
      Hỏi {} mất bao lâu.
      Hỏi {} chạy thử chưa.
      Hỏi {} coi tại sao.
      Dừng {} lại.
      Để {} làm xong đã.
      Để {} làm.
      {} thì được.
      {} thì không.
      {} thì để sau.
      Không phải {}, cái kia.
      {} đang chờ gì?
      {} sao rồi?
      {} có nói gì không?
      {} xong chưa?
      {} làm tiếp đi.
      {} phải chờ.
      {} biết rồi.
      {} sai rồi.
      Anh nói {} rồi.
      Để anh hỏi {}.
      Đừng nói {}.
      Đừng cho {} làm cái đó.
      Ai cũng được, trừ {}.
      Bảo {} làm ngắn lại rồi coi lại mấy con số.
      Mai bảo {} xài tiêu đề ngắn.`),
  },
}

const upper = (text: string): string => text.replace(/^\p{L}/u, (first) => first.toUpperCase())

/** Each once, in the order above. */
export function netWords(): Said[] {
  const all: Said[] = [], had = new Set<string>()
  const add = (tongue: Tongue, kind: Kind, text: string): void => { if (!had.has(text)) { had.add(text); all.push({ tongue, kind, text }) } }
  for (const [tongue, kinds] of [['en', EN], ['vi', VI]] as const) {
    for (const [kind, text] of Object.entries(kinds)) for (const line of lines(text)) add(tongue, kind as Kind, line)
    for (const head of HEADS[tongue]) for (const rest of AFTER_HEAD[tongue]) add(tongue, 'headed', `${head} ${rest}`)
    for (const head of HEADS[tongue]) for (const rest of ASIDE_AFTER_HEAD[tongue]) add(tongue, 'aside', `${head} ${rest}`)
    for (const says of TIMED[tongue].says) for (const when of TIMED[tongue].when) add(tongue, 'timed', upper(says.replace('{}', when)))
    for (const says of NAMED[tongue].says) for (const name of NAMED[tongue].names) add(tongue, 'named', says.replace('{}', name))
  }
  return all
}
