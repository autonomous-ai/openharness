import { describe, expect, it } from 'vitest'
import type { ChiefAgent } from '../types.js'
import { handles } from './names.js'
import { asksDone, order, leavesWhom, saysWhom, sinceSaid, type SentTo, type Since, whetherDone, whomAsked } from './plain.js'

const agent = (name: string, more: Partial<ChiefAgent> = {}): ChiefAgent => ({ id: name, machine: 'm', machineName: 'Studio', name, engine: 'Claude Code', folder: `/work/${name}`, state: 'idle', last: 1, answered: 0, person: 0, personAt: '', at: '2026-12-29T11:40:00.000Z', ...more })
const TEAM = ['Site', 'Docs', 'Mail', 'Cleaner', 'Pumps', 'Shop planner', 'Low mountain bakery business model', 'chief-cable', 'Desk plants', 'Painter 2B'].map((name) => agent(name))
/** "Site, Docs: Stop. | is the price page live", as they said it to [team]. */
const got = (heard: string, team = TEAM): string => { const one = order(heard, team); return one ? `${one.agents?.join(', ') ?? `${one.asks}?`}: ${one.message}${one.besides ? ` | ${one.besides}` : ''}` : '-' }

describe('an order', () => {
  it.each([
    ['tell site to stop until tomorrow', 'Site: Stop until tomorrow.'],
    ['Tell Site to stop until tomorrow.', 'Site: Stop until tomorrow.'],
    ['ask mail and docs to hold the letters', 'Mail, Docs: Hold the letters.'],
    ['please have cleaner wait', 'Cleaner: Wait.'],
    ['can you tell docs to use the blue picture', 'Docs: Use the blue picture.'],
    ['ok tell the cleaner to stop deleting things', 'Cleaner?: Stop deleting things.'],
    ['uh tell um site to go on', 'Site: Go on.'],
    ['tell site not to ship it', 'Site: Do not ship it.'],
    ['tell site to not ship it yet', 'Site: Do not ship it yet.'],
    ["tell docs don't send the letters", "Docs: Don't send the letters."],
    ['tell site do not touch the prices', 'Site: Do not touch the prices.'],
    ['tell mail to never write to customers', 'Mail: Never write to customers.'],
    ['tell site stop until tomorrow', 'Site: Stop until tomorrow.'],
    ['tell docs that the price is twenty dollars', 'Docs: The price is twenty dollars.'],
    ['tell docs we launch on monday', 'Docs: We launch on monday.'],
    ['tell site I want the blue one on top', 'Site: I want the blue one on top.'],
    ['tell site it can go on', 'Site: You can go on.'],
    ['tell the pumps it should wait', 'Pumps?: You should wait.'],
    ['i want site to stop now', 'Site?: Stop now.'],
    ['i need docs to finish the page tonight', 'Docs?: Finish the page tonight.'],
    ["i don't want site to ship today", "Site?: Don't ship today."],
    ['get the cleaner to stop please', 'Cleaner?: Stop.'],
    ['let docs know the tests are red', 'Docs: The tests are red.'],
    ['let site go on', 'Site?: Go on.'],
    ['remind mail to check the list', 'Mail: Check the list.'],
    ['tell the shop planner to restart', 'Shop planner: Restart.'],
    ['tell the bakery business one to pause', 'Low mountain bakery business model: Pause.'],
    ['tell sight to wait for docs', 'Site?: Wait for docs.'],
    ['tell both site and docs to wait', 'Site, Docs: Wait.'],
    ["tell site to wait until i'm back", "Site: Wait until i'm back."],
    ['tell docs to stop when it is done', 'Docs: Stop when it is done.'],
    ['tell site to stop until tomorrow and is the price page live', 'Site: Stop until tomorrow. | is the price page live'],
    ['tell docs to hold the letters, and is the price page live', 'Docs: Hold the letters. | is the price page live'],
    ['Tell Site to stop. How is Docs doing?', 'Site: Stop. | How is Docs doing?'],
    ['tell site to stop and tell docs to wait', 'Site: Stop. | tell docs to wait'],
    ['tell site to clean up and then start again', 'Site: Clean up and then start again.'],
    ['no i said tell site to stop', 'Site: Stop.'],
    ['ask site to try once more', 'Site: Try once more.'],
    ['tell site to wait for a while', 'Site: Wait for a while.'],
    ['tell docs to stop everything', 'Docs: Stop everything.'],
    ["tell site to stop but don't delete anything", "Site: Stop but don't delete anything."],
    ['tell site to stop and not to start again until monday', 'Site: Stop and do not start again until monday.'],
    ['tell mail the letters are fine and it can send them', 'Mail: The letters are fine and you can send them.'],
    ['Tell Site to stop. Until tomorrow.', 'Site: Stop until tomorrow.'],
    ["tell site to stop that's all", "Site: Stop. | that's all"],
    ["Tell Site to stop. That's all.", "Site: Stop. | That's all."],
    ['i want to tell site to stop', 'Site: Stop.'],
    ['remind docs that the page is due today', 'Docs: The page is due today.'],
    ['tell docs to use the first picture', 'Docs: Use the first picture.'],
    // "Docs plus" sounds like "Desk plants".
    ['tell docs plus site to stop', 'Docs, Site: Stop.'],
    ['ask chip cable to try once more', 'chief-cable?: Try once more.'],
    ['tell painter two b to go on', 'Painter 2B: Go on.'],
    ['tell docs to wait until i say so', 'Docs: Wait until i say so.'],
    ['tell docs to check whether the page is up', 'Docs: Check whether the page is up.'],
    ["tell docs that's enough for today", "Docs: That's enough for today."],
    ['tell site to wait for mail and docs', 'Site: Wait for mail and docs.'],
    ['tell docs to stop and what else is there', 'Docs: Stop. | what else is there'],
    ['tell docs to stop and next', 'Docs: Stop. | next'],
    ['tell docs to stop good night', 'Docs: Stop. | good night'],
    ['stop, tell docs to stop', '-'],
  ])('"%s" is %s', (heard, is) => { expect(got(heard)).toBe(is) })

  it.each([
    ['bảo site dừng tới mai', 'Site: Dừng tới mai.'],
    ['nhắn mail là chờ thứ hai', 'Mail: Chờ thứ hai.'],
    ['bảo Site dừng lại đi', 'Site: Dừng lại đi.'],
    ['nói với docs đừng gửi thư', 'Docs: Đừng gửi thư.'],
    ['nhắn cho docs là chờ', 'Docs: Chờ.'],
    ['bảo mail và docs giữ thư lại', 'Mail, Docs: Giữ thư lại.'],
    ['bảo mail với docs chờ tới thứ hai', 'Mail, Docs: Chờ tới thứ hai.'],
    ['kêu cleaner ngưng xoá', 'Cleaner: Ngưng xoá.'],
    ['nhờ docs kiểm tra lại trang đầu', 'Docs: Kiểm tra lại trang đầu.'],
    ['em bảo site dùng bản xanh nhé', 'Site: Dùng bản xanh.'],
    ['bảo con cleaner dừng lại', 'Cleaner: Dừng lại.'],
    ['bảo thằng docs làm tiếp đi em', 'Docs: Làm tiếp đi.'],
    ['vậy bảo site làm tiếp', 'Site: Làm tiếp.'],
    ['bảo site là nó dừng tới mai', 'Site: Dừng tới mai.'],
    ['dặn site không được đụng vào giá', 'Site: Không được đụng vào giá.'],
    ['bảo site đừng đăng hôm nay', 'Site: Đừng đăng hôm nay.'],
    ['nhắn site giá là hai mươi đô', 'Site: Giá là hai mươi đô.'],
    ['báo docs là mai ra mắt', 'Docs: Mai ra mắt.'],
    ['cho site nghỉ tới mai', 'Site?: Nghỉ tới mai.'],
    ['anh muốn site dừng ngay', 'Site?: Dừng ngay.'],
    ['anh không muốn site đăng hôm nay', 'Site?: Không đăng hôm nay.'],
    ['làm ơn bảo mail đợi', 'Mail: Đợi.'],
    ['em ơi bảo docs viết ngắn lại', 'Docs: Viết ngắn lại.'],
    ['bảo site chờ tới khi anh về', 'Site: Chờ tới khi anh về.'],
    ['bảo shop planner chạy lại', 'Shop planner: Chạy lại.'],
    ['yêu cầu cleaner xoá mấy bản cũ', 'Cleaner: Xoá mấy bản cũ.'],
    ['bảo site stop until tomorrow', 'Site: Stop until tomorrow.'],
    ['bảo site dừng lại giùm anh', 'Site: Dừng lại.'],
    ['bảo site dừng rồi mai làm tiếp', 'Site: Dừng rồi mai làm tiếp.'],
    ['bảo site dừng tới mai, rồi trang giá xong chưa', 'Site: Dừng tới mai. | trang giá xong chưa'],
    ['Bảo Site dừng lại. Docs sao rồi?', 'Site: Dừng lại. | Docs sao rồi?'],
    ['bảo site dừng rồi bảo docs chờ', 'Site: Dừng. | bảo docs chờ'],
    ['nói cho site biết giá mới là hai mươi', 'Site: Giá mới là hai mươi.'],
    ['nhắn cho mail là thư ổn rồi', 'Mail: Thư ổn rồi.'],
    ['bảo site khoan đăng', 'Site: Khoan đăng.'],
    ['bảo site đăng lúc chín giờ', 'Site: Đăng lúc chín giờ.'],
    ['bảo site đừng làm gì', 'Site: Đừng làm gì.'],
    ['chief ơi bảo site dừng lại', 'Site: Dừng lại.'],
    ['anh cần site dừng', 'Site?: Dừng.'],
    ['nhờ docs dịch trang này', 'Docs: Dịch trang này.'],
    ['tell site dừng lại', 'Site: Dừng lại.'],
    ['bảo site dừng lại, còn docs sao rồi', 'Site: Dừng lại. | docs sao rồi'],
    ['bảo site dừng lại còn docs sao rồi', 'Site: Dừng lại. | docs sao rồi'],
    ['bảo site dừng lại cảm ơn em', 'Site: Dừng lại.'],
    ['bảo site dừng lại nhé thế thôi', 'Site: Dừng lại. | thế thôi'],
  ])('"%s" is %s', (heard, is) => { expect(got(heard)).toBe(is) })
})

describe('no order that code may carry out', () => {
  it.each([
    // Nobody that is surely one of them.
    'tell them to stop', 'tell everyone to stop until tomorrow', 'tell the other one to wait', 'tell it to stop', 'tell all the agents to wait', 'tell site and the others to stop', 'tell somebody to look at it', 'tell peter to come over', 'tell the team to wait', 'tell me what is new', 'tell site or docs to stop', "tell site's owner to stop", 'tell site planner to wait', 'tell the mail man to wait',
    // A question, a report, a thought, and what they do not want told.
    'did you tell site to stop', 'did you tell Site to stop?', 'I told site to stop', "i'll tell site to stop", 'should we tell site to stop', 'maybe tell site to stop', "don't tell site to stop", 'do not tell site anything', 'never tell docs about it', 'you told site to stop', 'he said tell site to stop', 'what if we tell site to stop', 'how do i tell site to stop', 'we should tell site to stop', 'I wanted site to stop',
    // What an agent cannot know, or that only the talk knows.
    'tell site to ship if i am not back by five', 'tell site to ship it unless docs says no', 'tell docs to start when i say so', 'tell site to do that', 'tell site to use the second one', 'tell docs what i said', 'tell site to do the same', 'tell site to do what you think is best', 'tell docs you found a bug', 'tell site to go with your idea',
    // Not all of it, taken back, or two things at once.
    'tell site', 'tell site to', 'tell site to stop the', 'tell site to stop and', 'tell site to stop no wait tell docs', 'tell site to stop actually no', 'tell site i mean docs to stop', 'tell site to stop and docs to wait', 'tell site to stop or to slow down', 'tell site to stop never mind', 'tell site to ship tomorrow no monday', 'tell site to use twenty no thirty', 'tell site not to wait for docs and to go on', 'tell site to do whatever', 'tell docs to stop and site too', 'tell docs with site to stop', 'tell docs not site to stop', 'tell docs to stop is the page live', "tell docs to stop what's next", 'tell docs to stop how is site', 'tell docs to stop and the same for site', 'tell docs to stop and i want to see the page', 'tell docs to stop and say thanks',
    // Its answer, or nothing to do.
    'tell site yes', 'tell site no', 'tell docs about the new price', 'ask site when it will be done', 'ask docs if the page is live', 'ask site about the colours', 'tell site everything', 'site is done', 'the site is down', 'stop', 'tell site to check it and tell me if it is live',
  ])('"%s"', (heard) => { expect(got(heard)).toBe('-') })

  it.each([
    'bảo nó dừng lại', 'bảo tụi nó dừng đi', 'bảo tất cả dừng tới mai', 'bảo mấy đứa kia chờ', 'bảo site với mấy đứa kia dừng', 'bảo ai đó xem lại', 'bảo mẹ là con về trễ', 'bảo site hay docs dừng',
    'bảo site dừng chưa', 'đã bảo site dừng chưa?', 'anh bảo site dừng rồi', 'hôm qua anh bảo site dừng', 'có nên bảo site dừng không', 'đừng bảo site dừng', 'khỏi nhắn docs', 'chưa cần bảo site', 'chắc là bảo site dừng', 'hay là bảo site dừng', 'không cần nhắn mail nữa',
    'bảo site đăng nếu anh chưa về', 'bảo site đăng trừ khi docs không chịu', 'bảo docs bắt đầu khi nào anh nói', 'bảo site làm cái đó đi', 'bảo site làm như em nói', 'bảo site chọn cái thứ hai', 'bảo docs làm giống vậy',
    'bảo site', 'bảo site là', 'bảo site dừng và', 'bảo site dừng à không bảo docs', 'bảo site dừng thôi khỏi', 'bảo site ý anh là docs dừng', 'bảo site đăng ngày mai không thứ hai', 'bảo site docs dừng', 'bảo site dừng lại còn docs thì làm tiếp', 'nhờ docs giùm', 'bảo site ok', 'bảo site dừng lại không bảo docs', 'bảo site làm việc đó', 'nói chuyện với site', 'nói về site đi', 'nhắn mẹ anh về trễ', 'bảo site dừng hoặc chậm lại',
    'hỏi site khi nào xong', 'hỏi docs về màu', 'bảo site ừ', 'nhắn site về giá mới', 'site xong rồi', 'site bảo dừng', 'dừng lại', 'bảo site xem rồi báo anh biết',
  ])('"%s"', (heard) => { expect(got(heard)).toBe('-') })

  it('is none where two fit the name alike, or none that runs has it', () => {
    const two = [agent('Site red', { folder: '/a' }), agent('Site blue', { folder: '/b' })]
    expect(got('tell site to stop', two)).toBe('-')
    expect(got('tell site red to stop', two)).toBe('Site red: Stop.')
    expect(got('tell site to stop', [agent('Site', { state: 'stopped' }), agent('Docs')])).toBe('-')
    expect(got('tell site to stop', [])).toBe('-')
  })

  it('is none for one that is only told apart as "the other" or "the third" of its name', () => {
    const many = ['Write glowing fish story', 'Write glowing fish story', 'Write glowing fish story', 'Write fish glowing story', 'Write fish glowing story'].map((name, i) => agent(name, { id: `w${i}`, folder: '/w', machineName: 'Mac 2' }))
    const names = handles([...many, ...TEAM])
    for (const { id } of many) {
      const whom = order(`tell ${names.get(id)} to stop until tomorrow`, [...many, ...TEAM])?.agents
      if (/^the (?:other|third)/.test(names.get(id)!)) expect(whom, names.get(id)).toBeUndefined()
      else if (whom) expect(whom).toEqual([id])
    }
    expect(got('tell the other site to stop')).toBe('-')
  })

  it('is for the one whose very name they said, though others sound like it', () => {
    const like = ['Review quotes and await', 'Review quotes and status', 'Review quotes and git', 'Read quotes and wait', 'Review quotes in open air theatre with the whole team on friday'].map((name) => agent(name))
    for (const { name } of like) expect(got(`tell ${name.toLowerCase()} to stop until tomorrow`, like), name).toBe(`${name}: Stop until tomorrow.`)
    expect(got('tell review quotes to stop', like)).toBe('-')
    expect(got('tell wall clock to stop', [agent('Wall clock that learns to chime'), ...TEAM])).toBe('Wall clock that learns to chime: Stop.')
  })

  // Words about an agent, for somebody in the room or for a thing of that name: asked back at most, and never sent.
  it.each([
    // Said to Chief or to somebody in the room, about an agent.
    'I need Docs to finish first before I decide', 'I want Docs to win this one', 'I would like Docs to be the first page people see', 'I want to tell Docs myself', 'I need to ask Docs something later', 'let me tell Docs myself', 'I will tell Docs tomorrow', 'I told Docs to wait', 'I already told Docs to stop', 'we told Docs to use topics',
    'you should tell Docs to wait if it asks', 'did you tell Docs to wait', 'when did I tell Docs to stop', 'why did you tell Docs to stop', 'who told Docs to stop', 'should I tell Docs to wait', 'should we have Docs wait', 'can Docs wait', 'is it okay to have Docs wait', 'remind me to tell Docs to stop',
    'I have Docs open on my screen', 'have Docs open on the big screen', 'have you seen Docs', 'have Docs run yet', 'let us look at Docs', 'let me see Docs', 'make sure Docs is done', 'get me Docs', 'get Docs on the screen', 'tell me what Docs did', 'tell me when Docs is done', 'ask me about Docs later', 'ask Anna to look at Docs', 'tell Anna to use Docs', 'tell the team Docs is done',
    "don't tell Docs to stop", 'never tell Docs to stop', 'do not let Docs stop', 'I did not tell Docs to stop', 'nobody should tell Docs to stop', 'I would never tell Docs to stop', 'stop telling Docs to wait', 'no need to tell Docs to wait', 'forget about telling Docs to wait', 'instead of telling Docs to wait we ship it',
    'tell Docs to wait, no, forget it', 'tell Docs to wait, or maybe not', 'tell Docs to stop, just kidding', 'tell Docs to stop, that was a joke', 'tell Docs to, hmm, what was it', 'tell Docs to do the thing', 'tell Docs to do what we discussed', 'tell Docs to do it like last time', 'tell Docs to use the other one',
    'if Docs asks tell it to wait', 'tell Docs to stop if I am not back by five', 'tell Docs to delete it when I say so', 'say we tell Docs to stop, what happens', 'what if we tell Docs to stop', 'suppose I tell Docs to stop', 'imagine I tell Docs to stop', 'he said tell Docs to stop', 'she wants me to tell Docs to stop', 'the plan was to tell Docs to stop', 'they asked me to have Docs stop',
    'tell them to wait', 'ask them to stop', 'tell it to go on', 'tell him to call me', 'tell her I am late', 'text them I am late', 'message mom I am late', 'make it stop', 'let it run', 'have it wait', 'tell the shop I will be there at five', 'text the shop I will be late', 'I want the pumps to be off', 'have the pumps turn off at ten', 'let the mail wait', 'tell the mail guy to come back later', 'ask the shop to hold my order', 'get the mail to send a picture',
  ])('"%s" goes to nobody by itself', (heard) => { expect(order(heard, ['Site', 'Docs', 'Shop', 'Mail', 'Pumps', 'Thyme', 'Cut back desk plants'].map((name) => agent(name)))?.agents).toBeUndefined() })

  // Names that are words like any other, and people and pronouns that sound like one: "tell them to wait" went to Thyme.
  it.each([
    'tell them to wait', 'ask them to stop', 'tell them all to stop', 'tell everyone to stop', 'tell the team to stop', 'have them wait outside', 'let them go on', 'get them to stop talking', 'I want them to finish it',
    'tell him to check in the guests', 'ask her to move the canvas', 'let us keep the shelf up', 'have the shelf up', 'let the shelf stand all night', 'get the van to wait', 'tell the van driver to wait', 'have the kettle boil something', 'let the kettle run', 'make it gentle', 'have a look at the porch', 'let me see the colours', 'tell me if the shelf is up', 'ask if the canvas works',
    'tell the gardener to stop', 'ask the painter to wait', 'tell gardener to look at it again', 'tell mum to take the shelf down', 'ask Tim to brush it up', 'tell Theo to wait', 'tell Beth to stop', 'ask Rob to stop the timetable', 'tell Candice to wait', 'tell Ed to stop', 'tell Mike to stop', 'ask Cora to stop',
  ])('"%s" goes to nobody by itself, whatever the agents are called', (heard) => { expect(order(heard, ['Shelf', 'Van', 'Brush', 'Porch', 'Colours', 'Kettle', 'Gentle', 'Sunrise', 'Steps', 'Ember', 'Tasting', 'Grid 2', 'Canvas', 'Timetable', 'Painter 2b', 'Gardener 1', 'Gardener 4', 'Thyme', 'Check-in', 'Coral PM'].map((name) => agent(name)))?.agents).toBeUndefined() })

  it('is asked back for one that it was only heard alike, or that may be a thing', () => {
    const some = ['Coral PM', 'Shop', 'Thyme'].map((name) => agent(name))
    expect(got('ask cora to stop', some)).toBe('Coral PM?: Stop.')
    expect(got('tell the shop to wait', some)).toBe('Shop?: Wait.')
    expect(got('tell shop to wait', some)).toBe('Shop: Wait.')
    for (const heard of ['tell the shop agent to wait', 'have the shop agent wait', 'i want the shop agent to wait']) expect(got(heard, some), heard).toBe('Shop: Wait.')
    // A part of its name is not its name (the lead, 2026-12-29).
    for (const heard of ['tell coral to stop', 'tell the coral agent to stop', 'have the coral agent stop']) expect(got(heard, some), heard).toBe('Coral PM?: Stop.')
    // An order to drop something is no word of theirs taken back, and what is meant by "it" they are asked.
    for (const [heard, message] of [['tell shop to forget it', 'Forget it.'], ['tell shop to cancel that', 'Cancel that.'], ['ask shop to never mind that', 'Never mind that.'], ['tell shop never mind', 'Never mind.'], ['tell shop to forget about it', 'Forget about it.'], ['bảo shop thôi bỏ đi', 'Thôi bỏ đi.']]) expect(got(heard, some), heard).toBe(`Shop?: ${message}`)
    for (const heard of ['tell them to wait', 'tell the team to stop', 'ask her to stop', 'bảo tụi nó dừng lại', 'tell shop and cora to stop', 'let the shop run', 'have the shop wait']) expect(got(heard, some), heard).toBe('-')
  })

  // The lead, 2026-12-29: by code alone an order goes to a name as it is written, or to a part of two words or more that no other
  // agent has. All that is less is asked back.
  const NAMED = ['Site', 'Docs', 'Coral PM', 'Coral customize', 'Painter 2b', 'Gardener 1', 'Gardener 4', 'Site planner', 'Cut back desk plants', 'Thyme', 'chief-brain', 'Canvas', 'High mountain bakery business model'].map((name) => agent(name))
  it.each([
    ['tell Docs to stop', 'Docs'], ['tell Coral PM to stop', 'Coral PM'], ['tell coral pm to stop', 'Coral PM'], ['tell Site to stop', 'Site'], ['tell the site planner to stop', 'Site planner'], ['tell Gardener 1 to stop', 'Gardener 1'], ['tell gardener one to stop', 'Gardener 1'], ['tell chief brain to stop', 'chief-brain'], ['tell painter two b to stop', 'Painter 2b'],
    ['ask Canvas to stop', 'Canvas'], ['tell Cut back desk plants to stop', 'Cut back desk plants'], ['tell desk plants to stop', 'Cut back desk plants'], ['tell the desk plants agent to stop', 'Cut back desk plants'], ['tell the business model to stop', 'High mountain bakery business model'], ['tell bakery business to stop', 'High mountain bakery business model'],
  ])('a name as it is written, or two words of it: "%s" goes to %s', (heard, name) => { expect(got(heard, NAMED)).toBe(`${name}: Stop.`) })
  it.each([
    'tell Coral to stop', 'tell the PM to stop', 'tell the gardener to stop', 'tell gardener to stop', 'tell Painter to stop', 'tell the painter to stop', 'tell the desk agent to stop', 'have the desk agent stop', 'tell the planner to stop', 'tell business to stop', 'tell the bakery one to stop', 'tell desc plants to stop', 'tell desk plans to stop', 'tell brain to stop', 'tell chief to stop', 'tell Cora to stop',
    'tell Doc to stop', 'tell Dogs to stop', 'tell Sight to stop', 'tell Kanvas to stop', 'tell them to stop', 'tell they to stop', 'tell the team to stop', 'tell everyone to stop', 'tell all of them to stop', 'tell him to stop', 'tell her to stop', 'tell it to stop', 'tell Coral P to stop', 'tell Gardener 2 to stop', 'tell Gardener 14 to stop', 'tell Painter 2 to stop', 'tell Painter 2c to stop',
  ])('one word of a name, or a sound: "%s" goes to nobody by itself', (heard) => { expect(order(heard, NAMED)?.agents).toBeUndefined() })
  it('two of one name, or with the same two words in it: it goes to neither', () => {
    expect(order('tell Docs to stop', [...NAMED, agent('Docs', { id: 'docs-2', machineName: 'Mac 2' })])?.agents).toBeUndefined()
    for (const state of ['idle', 'stopped'] as const) expect(order('tell desk plants to stop', [...NAMED, agent('Desk plants report', { state })])?.agents, state).toBeUndefined()
  })

  it('never loses a "not" on the way', () => {
    const not = /\b(?:not|don't|never|no|nobody|nothing|without|won't|can't|shouldn't)\b|đừng|không|chưa|khỏi|chẳng/iu
    for (const heard of ['tell site not to stop', "tell site to stop, don't wait", 'tell site we do not ship on monday', "tell docs that it can't wait", 'tell site to go on without the pictures', 'bảo site là chưa đăng được', 'bảo docs không gửi nữa', "i do not want docs to send it", 'tell mail nobody gets a letter today', "tell docs it shouldn't send them", 'tell mail to send no letters']) {
      const one = order(heard, TEAM)
      if (one) expect(`${one.message} ${one.besides ?? ''}`, heard).toMatch(not)
    }
    expect(got("tell docs it shouldn't send them")).toBe("Docs: You shouldn't send them.")
    expect(got('tell mail to send no letters')).toBe('Mail: Send no letters.')
  })
})

const AT = '2026-12-29T12:00:00.000Z'
const sent = (agent: string, words: string, more: Partial<SentTo> = {}): SentTo => ({ agent, words, at: AT, ok: true, ...more })
const EARLIER = { at: '2026-12-29T11:50:00.000Z' }
const TOLD = [sent('Docs', 'tell docs to use the blue picture', EARLIER), sent('Site', 'tell site to stop until tomorrow')]
const BOTH = [sent('Mail', 'ask mail and docs to hold the letters'), sent('Docs', 'ask mail and docs to hold the letters')]
const asks = (heard: string, told = TOLD): string => asksDone(heard, TEAM, told)?.join(', ') ?? '-'

describe('whether it was done', () => {
  it.each([
    ['did site stop', 'Site'], ['Did Site stop?', 'Site'], ['does it have it', 'Site'], ['has mail answered', 'Mail'], ['did docs get it', 'Docs'], ['did it stop', 'Site'], ['has site stopped yet', 'Site'], ['is site done', 'Site'], ['did it answer', 'Site'], ['any answer from site', 'Site'], ['any word from docs', 'Docs'],
    ['did you tell site to stop', 'Site'], ['have you told docs', 'Docs'], ['did docs use the blue picture', 'Docs'], ['did site do it', 'Site'], ['did it work', 'Site'], ['has it stopped', 'Site'], ['did site reply', 'Site'], ['what did site say', 'Site'], ['did site say anything', 'Site'], ['is it done', 'Site'], ['has it finished', 'Site'], ['and did site stop', 'Site'],
    ['ok did sight get my message', 'Site'], ['did site hear me', 'Site'], ['is it stopped now', 'Site'], ['site has it right', 'Site'], ['does site know', 'Site'], ['did they stop', 'Site'], ['has docs written back', 'Docs'], ['did it get through to docs', 'Docs'], ['did the cleaner stop', 'Cleaner'], ['was site told', 'Site'],
    ['did site actually get it', 'Site'], ['is it still running', 'Site'], ['did the desk plants one stop', 'Desk plants'], ['have you heard back from site', 'Site'], ['did you get an answer from docs', 'Docs'], ['nothing from site yet', 'Site'], ["didn't site stop", 'Site'], ['site done yet', 'Site'], ['did site stop already', 'Site'],
  ])('"%s" is of %s', (heard, whom) => { expect(asks(heard)).toBe(whom) })

  it.each([
    ['site dừng chưa', 'Site'], ['nó nhận chưa', 'Site'], ['nó nhận được chưa', 'Site'], ['mail trả lời chưa', 'Mail'], ['docs nhận chưa', 'Docs'], ['nó dừng chưa', 'Site'], ['site dừng lại chưa', 'Site'], ['nó xong chưa', 'Site'], ['site xong chưa', 'Site'], ['xong chưa', 'Site'], ['nó làm chưa', 'Site'],
    ['site nói gì chưa', 'Site'], ['site có nói gì không', 'Site'], ['docs nói gì', 'Docs'], ['bảo site dừng chưa', 'Site'], ['nhắn docs chưa', 'Docs'], ['đã bảo site dừng chưa', 'Site'], ['em nhắn mail chưa', 'Mail'], ['site có dừng không', 'Site'], ['site biết chưa', 'Site'], ['site nghe chưa', 'Site'], ['nó trả lời chưa', 'Site'], ['nó có trả lời không', 'Site'],
    ['docs dùng bản xanh chưa', 'Docs'], ['con cleaner dừng chưa', 'Cleaner'], ['site dừng rồi hả', 'Site'], ['nó dừng rồi à', 'Site'], ['site phản hồi chưa', 'Site'], ['nó làm xong chưa', 'Site'], ['site hiểu chưa', 'Site'], ['vậy site dừng chưa em', 'Site'],
    ['site ngưng chưa', 'Site'], ['nó dừng thiệt chưa', 'Site'], ['trả lời chưa', 'Site'], ['site chưa trả lời hả', 'Site'], ['site chưa dừng à', 'Site'], ['bên docs nhận chưa', 'Docs'],
  ])('"%s" is of %s', (heard, whom) => { expect(asks(heard, [sent('Docs', 'bảo docs dùng bản xanh', EARLIER), sent('Site', 'bảo site dừng tới mai')])).toBe(whom) })

  it.each([
    // Of something else than what was sent, or more than whether.
    'did site ship the new price page', 'did the tests pass', 'is the page done', 'is the price page live', 'what did site do', 'why did site stop', 'when did site stop', 'how is site doing', 'how did it go', 'who stopped site', 'did site stop or is it still running', 'what is new', 'did site delete the old files', 'is site better than docs', 'is site up', 'is site ok', 'does site need anything', 'did site ask me something', 'can site do it', 'should site stop', 'why didn\'t site answer', 'did you tell site to ship', 'did you tell docs to stop', 'did docs write the letter to the bank',
    // Said, not asked; an order; of nobody.
    'site stopped', 'site has stopped until tomorrow', 'tell site to stop', 'ask site if it stopped', 'site is done', 'stop', 'yes', 'did peter call', 'did you eat', 'did it rain', 'do you have it', 'did i leave the lights on', 'has the mailman come', 'is dinner done', 'what does the letter say', 'did everyone stop',
  ])('"%s" is none', (heard) => { expect(asks(heard)).toBe('-') })

  it.each([
    'site đăng trang giá chưa', 'test qua chưa', 'trang giá xong chưa', 'site làm gì', 'sao site dừng', 'tại sao site dừng', 'site dừng khi nào', 'site sao rồi', 'có gì mới không', 'ai dừng site', 'site dừng hay còn chạy', 'site đồng ý không', 'site có cần gì không', 'sao site chưa dừng', 'em bảo site đăng chưa', 'site ổn không', 'docs xoá file cũ chưa', 'site với docs cái nào nhanh hơn',
    'site dừng rồi', 'bảo site dừng', 'hỏi site dừng chưa', 'dừng', 'ừ', 'mẹ gọi chưa', 'ăn cơm chưa', 'trời mưa chưa', 'em biết không', 'anh khoá cửa chưa', 'thư nói gì', 'tất cả dừng chưa', 'cơm xong chưa', 'đèn tắt chưa', 'mấy giờ rồi', 'còn gì nữa không', 'site bao nhiêu tiền', 'nó là gì',
  ])('"%s" is none', (heard) => { expect(asks(heard)).toBe('-') })

  it('is of all that the last words went to, and of nobody where nothing was sent and none is named', () => {
    expect(asks('did they hold the letters', BOTH)).toBe('Mail, Docs')
    expect(asks('does it have it', BOTH)).toBe('Mail, Docs')
    expect(asks('did mail hold the letters', BOTH)).toBe('Mail')
    expect(asks('did it stop', [])).toBe('-')
    // Named, and never told: that is the answer.
    expect(asks('did site stop', [])).toBe('Site')
    expect(asks('did site stop', BOTH)).toBe('Site')
    expect(asks('has site answered', BOTH)).toBe('Site')
    // Of its own work nothing was told: that is no answer to whether it is done.
    expect(asks('is site done', BOTH)).toBe('-')
    // Told something else since: it is that they would hear of.
    expect(asks('did docs stop', TOLD)).toBe('-')
  })
})

describe('what became of it', () => {
  const one = (more: Partial<Since> = {}): Since => ({ who: 'Site', state: 'idle', sent: { ok: true }, ...more })
  it.each<[string, Since[], string, string]>([
    ['has it, and is still', [one()], "Site has it, and hasn't written since.", 'Site nhận rồi, chưa viết gì thêm.'],
    ['is at work', [one({ state: 'working' })], 'Site has it, and is at work.', 'Site nhận rồi, đang làm.'],
    ['wrote since', [one({ wrote: '**Stopped.** I go on tomorrow at nine.\n\n- the tests are green' })], 'Site has it, and wrote: Stopped.', 'Site nhận rồi, và viết: Stopped.'],
    ['was not told', [one({ sent: undefined, state: 'working' })], "Site wasn't told. It is at work.", 'Chưa nhắn gì cho Site. Nó đang làm.'],
    ['was not told, and failed', [one({ sent: undefined, state: 'failed' })], "Site wasn't told. It stopped on a failure.", 'Chưa nhắn gì cho Site. Nó dừng vì lỗi.'],
    ['did not get it', [one({ sent: { ok: false } })], 'It did not reach Site.', 'Chưa gửi được cho Site.'],
    ['gets it later', [one({ sent: { ok: true, held: true }, state: 'working' })], 'Site is busy, and gets it when it finishes.', 'Site đang bận, làm xong sẽ nhận được.'],
    ['asks', [one({ state: 'asking' })], 'Site has it, and asks you something now.', 'Site nhận rồi, và đang hỏi lại.'],
    ['two alike', [one(), one({ who: 'Docs' })], "Site and Docs have it, and haven't written since.", 'Site và Docs nhận rồi, chưa viết gì thêm.'],
    ['two apart', [one(), one({ who: 'Docs', wrote: 'Held.' })], "Site has it, and hasn't written since. Docs has it, and wrote: Held.", 'Site nhận rồi, chưa viết gì thêm. Docs nhận rồi, và viết: Held.'],
  ])('%s', (_, all, en, vi) => { expect([sinceSaid(all, 'en'), sinceSaid(all, 'vi')]).toEqual([en, vi]) })
  // "What did Docs say?" "Docs wasn't told. It is not at work.": nobody had asked that. What it wrote is another question.
  it('is no answer to what an agent wrote that was never told anything', () => {
    const agents = [agent('Docs'), agent('Site')], none: SentTo[] = [], told: SentTo[] = [{ agent: agents[0]!.id, at: '2026-12-29T10:00:00.000Z', words: 'use the short title', ok: true }]
    for (const words of ['What did Docs say?', 'what has Docs written', 'did Docs say anything', 'any news from Docs?', 'anything from Docs?', 'what is Docs saying', 'Docs nói gì?', 'Docs viết gì']) {
      expect(whetherDone(words, agents, none), words).toBeUndefined()
      expect(whetherDone(words, agents, told), words).toMatchObject({ whom: [agents[0]!.id] })
    }
    for (const words of ['did Docs get it', 'was Docs told', 'did Docs answer', 'any answer from Docs?', 'Docs nhận được chưa']) expect(whetherDone(words, agents, none), words).toMatchObject({ whom: [agents[0]!.id] })
  })
  it('and says whether it did it where that is what they ask', () => {
    expect([sinceSaid([one({ state: 'working' })], 'en', true), sinceSaid([one({ state: 'working' })], 'vi', true)]).toEqual([expect.stringMatching(/^\S+ has your word, and is still at work\.$/), expect.stringMatching(/^\S+ nhận rồi, vẫn đang làm\.$/)])
    expect(sinceSaid([one({ state: 'idle' })], 'en', true)).toMatch(/^Not that I know\. .+ has your word, and hasn't written since\.$/)
    // What it wrote tells more.
    expect(sinceSaid([one({ state: 'idle', wrote: 'I stopped the cleaning.' })], 'en', true)).toMatch(/I stopped the cleaning/)
  })

  it('is short, whatever it wrote', () => {
    const said = sinceSaid([one({ wrote: `I looked at ${'every page of it and '.repeat(40)} that is all` })], 'en')
    expect(said.length).toBeLessThan(180)
    expect(said).toMatch(/…$/)
  })
})

describe('which agent an order is for, asked back about', () => {
  const agents = [agent('Docs'), agent('Site'), agent('Shop')]
  it.each([
    ['Tell Shop to add a link.', 'To Docs or to Site?', 'To the docs, at the top.'], ['Tell it to add a link.', 'To the docs or the site?', 'To both pages.'], ['Tell Site to start the backup.', 'When should it start?', 'When Docs is done.'],
    ['Tell Site and Docs to publish it.', 'Should I ask Site and Docs to publish it?', 'Yes.'], ['Tell Shop to add a link.', 'Which one?', 'The docs one.'], ['Update the docs page.', 'Which part?', 'The shop part.'],
  ])('"%s" "%s" "%s" is no answer to that', (order, asks, words) => { expect(whomAsked(agents, order, asks, words)).toBeUndefined() })
  it.each([
    ['Tell Shop to wait.', 'Do you mean Docs or Site?', "Docs can't.", ['Docs', 'Site']], ['Tell Docs or Site to wait.', 'Docs or Site?', 'Yes.', ['Docs', 'Site']], ['Tell them the docs are out.', 'Which one should know?', "Site can't.", []], ['Bảo tụi nó sửa Docs.', 'Con nào?', 'Site được đó.', []], ['Tell it to stop.', 'Do you mean Docs?', "Docs can't.", ['Docs']],
    // "The docs" there is what the order is about, and who has "Should Site and Docs wait?" to answer says no to one of them.
    ['Get the docs updated.', 'Which one should do that?', "Site can't.", []], ['Make the docs shorter.', 'Which one should do that?', "Site can't.", []], ['Have the shop closed.', 'Who should do it?', "Docs can't.", []],
    ['Have Site and Docs wait until ten.', 'Should Site and Docs wait until ten?', "Docs can't.", ['Site', 'Docs']], ['Tell Site and Docs to publish it.', 'Should I ask Site and Docs to publish it?', 'Docs is busy.', ['Site', 'Docs']],
  ])('"%s" "%s" "%s" is one', (order, asks, words, among) => { expect(whomAsked(agents, order, asks, words)).toEqual(among) })
  it.each([['Shop.', true], ['Shop and Docs.', true], ['The shop one.', true], ['Phone.', false], ['Undo.', false], ['Archive.', false], ['Reject.', false], ['Scrap.', true], ['For Mute.', true], ['Yes, for Mute.', true], ['Mute.', false]])('with "Shop redesign", "Undo history" and "Archive photos" named to them, "%s" says it plainly: %s', (words, isPlain) => {
    const its = [agent('Docs'), agent('Shop redesign'), agent('Undo history'), agent('Archive photos'), agent('Reject list'), agent('Phone app'), agent('Mute'), agent('Scrap')]
    expect(saysWhom(its, words, [...its.slice(0, 5), its.at(-1)!].map(({ id }) => id))).toBe(isPlain)
  })
  it.each([['Docs.', true], ['For Docs.', true], ['For the docs one.', true], ["It's for the docs.", false], ['Yes, for the shop.', false], ['Docs and Site and Shop.', true], ['Docs and stop.', false], ['Undo.', false]])('"%s" says it plainly: %s', (words, isPlain) => {
    expect(saysWhom([...agents, agent('Stop button'), agent('Undo history')], words)).toBe(isPlain)
  })
})
describe('leavesWhom', () => {
  const agents = [agent('Archive'), agent('Site'), agent('Docs'), agent('Ignore list'), agent('Mail')]
  it.each([
    ['Which one should do that?', 'Archive.', false], ['Do you mean Docs, Site, Mail, or another agent?', 'Archive.', false], ['Docs, Site, Mail hay agent khác?', 'Archive.', false], ['Which one should do that?', 'Ignore.', true], ['Which one should do that?', 'Cancel.', true],
    ['Where should they go?', 'Archive.', true],
  ])('to "%s" "%s": %s', (question, heard, isLeft) => { expect(leavesWhom(agents, [], question, heard)).toBe(isLeft) })
})
