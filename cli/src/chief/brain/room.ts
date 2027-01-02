/**
 * Whether words are to Chief at all. For twenty seconds after it speaks it hears the room: people who talk to each other, a
 * phone, a device that tells the weather. Code knows most of these before any model is asked.
 *
 * To be passed over is worse for the person than an answer to words that were not for Chief. So words are the room's only where
 * something in them says so and nothing speaks for Chief; what may be either is unsure, and the model has it.
 */
import { ANYBODYS, GOT, STANDBY } from '../standby.js'
import type { ChiefAgent, Decision } from '../types.js'
import { isShaky, saysThere, stopsShort, afterYes, asksBackground, asksBeside, asksDecided, asksOptions, asksPicture, asksStatus, asksView, content, doubts, hadEnough, isBare, isOrder, isForChief, isGlad, isHum, isNoise, isQuestion, isYesOrNo, leavesIt, onlyAnswers, plain, readsAsAnswer, saysBye, saysThanks, shares, shortOf, understood, wantsMore } from './heard.js'
import { EXACT, mentioned, NAMED, SURE } from './names.js'
import { pick, type Waits } from './picking.js'
import { isWait, OF_ITSELF_SAID } from './opening.js'
import { whomTold } from './other.js'
import { ORDERS, sentences } from './speech.js'

/** What the talk stands on, as far as it tells whom words are for. */
export interface Stood {
  agents: ChiefAgent[]
  /** What waits for them. */
  waits: readonly Waits[]
  /** What they were just asked. */
  asked?: Pick<Decision, 'options' | 'spoken' | 'question'>
  /** Chief's last words, while they may be answered. */
  before?: string
  /** An agent works on something that they speak of (brief.ts `near`). */
  isNear?: boolean
}
export interface Whom { to: 'chief' | 'room' | 'unsure'; why: string; /** Lunch, the door, the weather: something in it is the room's, whatever else is in it. */ isOfRoom?: true; /** It speaks of something of theirs. */ isTheirs?: boolean; /** It reads as an answer to Chief and says more, or sounds like a name: a colleague may say the same. Of the room's: nothing
 *  but its first word says so, which may be no name. */ isLoose?: true }

const has = (words: string): RegExp => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u')
const whole = (words: string): RegExp => new RegExp(`^(?:${words})$`, 'u')

const N = '(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mười một|mười hai)'
const CLOCK = whole(`(?:(?:it s|it is|at|about|around|by|exactly|almost|nearly|already|now) )*(?:(?:half|quarter|a quarter|${N}) (?:past|to) )?${N}(?: (?:\\d\\d|thirty|fifteen|forty five|o clock|oclock|sharp|am|pm|a m|p m|in the (?:morning|afternoon|evening)))*|(?:(?:bây giờ|mới|đã|gần|khoảng|lúc|là) )*${N} giờ(?: (?:rưỡi|kém|phút|sáng|trưa|chiều|tối|rồi|đúng|${N}))*`)
const IN_THE_ROOM = has('right here|over (?:here|there)|on (?:your|his|her) (?:desk|table|chair|shelf|left|right)|behind (?:you|me)|next to (?:you|me|him|her|the)|(?:up|down)stairs|next door|đằng (?:kia|này|đó)|ở (?:kia|kìa|đây nè)|trên (?:bàn|kệ|lầu)|dưới (?:nhà|bàn|đất|lầu)|ngoài (?:cửa|sân|đường)|trong (?:tủ|bếp|phòng|túi)|trước cửa|bên cạnh|kìa')
const PLACE = has('in the (?:\\p{L}+ )?(?:kitchen|room|hallway|drawer|fridge|car|garage|bag|box|cupboard|office|corner|back)|at the (?:\\p{L}+ )?(?:door|gate|front|back|reception|entrance|corner)|on the (?:\\p{L}+ )?(?:desk|table|chair|shelf|floor|counter|wall|left|right|door)|under the|outside|inside|tầng|chỗ (?:này|kia|đó)|ở đây|ở trên|ở dưới')
/** Signs of a person's own day: what they were asked may be answered with one, "at lunch", "my wife says no". A first word before a
 *  comma is one of a name, and may be of nothing: "Frankly, I don't know". It is an answer where all after it is one. */
const FOOD = 'speaks of food', DAY_OF = 'is about their day, or somebody\'s', TIME = 'is a time and nothing more', BY_NAME = 'is said to somebody by name'
const THEIR_DAY = new Set([FOOD, DAY_OF, TIME])
/** What people in a room, a phone or a device speak of. 2: that alone says so. */
const AGAINST: Array<[weight: 1 | 2, sign: RegExp, is: string]> = [
  [2, has('weather|forecast|rain|rains|raining|rainy|sunny|cloudy|snow|snowing|humid|humidity|windy|storms?|thunderstorms?|celsius|fahrenheit|umbrella|(?:it s |so |too )?(?:hot|cold|freezing) (?:today|outside|in here)|trời|mưa|nắng|bão|giông|thời tiết|nhiệt độ|độ ẩm'), 'speaks of the weather'],
  [2, has('lunch|dinner|breakfast|coffee|tea|pizza|noodles?|rice|sandwich|sandwiches|burgers?|salad|soup|hungry|thirsty|eat|eating|ate|snacks?|milk|sugar|beer|wine|restaurant|delicious|leftovers|fridge|ăn|uống|cơm|phở|bún|bánh|cà phê|trà|trà sữa|bia|đói|khát|nhậu|quán'), FOOD],
  [2, has('i ll call (?:you|him|her|them)(?: back)?|call (?:you|me) back|who(?: s| is) (?:calling|speaking)|this is \\p{L}+(?: \\p{L}+)? (?:speaking|calling|from)|\\p{L}+ speaking|wrong number|leave a message|you re breaking up|put (?:me|you|him|her) through|voicemail|on the other line|gọi lại(?: sau)?|nghe máy|cúp máy|mất sóng|số điện thoại|ai đầu dây|alo (?:dạ|anh|chị|em|ai)'), 'is said on a phone'],
  [2, has('hey siri|siri|alexa|(?:ok|okay|hey) google|now playing|playing (?:your|the|music)|(?:turn|keep|bear) (?:left|right)|in \\p{L}+(?: \\p{L}+)? (?:meters|metres|feet|kilometers|kilometres|miles)|you have arrived|your destination|battery (?:is )?low|bluetooth|breaking news|subscribe|rẽ (?:trái|phải)|đi thẳng'), 'is what a device says'],
  [2, has('guys|dude|bro|mate|honey|babe|sweetie|mom|mum|dad|mommy|daddy|sir|madam|(?:mẹ|ba|bố|má|con|chị|cô|chú|bác|dì|cậu|ông|bà|anh em|mọi người|mấy đứa) (?:ơi|à)|(?:con|bác|dì|cậu) (?:về|đi) (?:rồi|nha|đây)'), 'is said to somebody else'],
  [2, has('(?:close|open|lock|shut) the (?:window|door|gate|blinds|curtains?)|(?:turn|switch) (?:on|off|up|down) the (?:light|lights|heating|heater|fan|aircon|air con|ac|tv)|(?<!giờ )(?:đóng|mở|khoá|khóa) (?:cửa|cổng|rèm)|(?:bật|tắt) (?:đèn|quạt|máy lạnh|điều hoà|tivi)|lock(?:ed)? the (?:door|car|gate)|máy lạnh|điều hoà|điều hòa|aircon|air con'), 'is about the room itself'],
  [2, has('(?:my|your|his|her|our) (?:wife|husband|kids?|son|daughter|mother|father|boss|girlfriend|boyfriend|car|bike|keys|desk|jacket|shoes|hair|wallet|glasses)|the (?:kids|baby|dog|cat|toilet|bathroom|elevator|lift)|birthday|weekend|gym|doctor|dentist|hospital|traffic|parking|the (?:football |last )?(?:game|match) (?:last night|tonight|yesterday)|watch(?:ed)? the (?:game|match|movie)|football|kẹt xe|sinh nhật|cuối tuần|đá banh|bóng đá|vợ|chồng|bác sĩ|bệnh viện|đón con|có khách|(?:the|a|my|your) (?:taxi|bus|train|flight|elevator|parcel|package|movie|film|jacket|coat|shirt)|that movie|haircut|coi phim|xem phim|cắt tóc|giao hàng|nhận hàng|để xe|giữ xe'), DAY_OF],
  [2, whole('(?:excuse me|bless you|after you|well done|congratulations|nice (?:shirt|shoes|hair|car|to (?:see|meet) you)|you look (?:\\p{L}+ )?\\p{L}+|thanks for the (?:lift|coffee|help|ride)|see you(?: \\p{L}+){0,5}|have a (?:nice|good|great) (?:day|weekend|evening|trip)|good luck|welcome back)'), 'is a courtesy'],
  [2, IN_THE_ROOM, 'points at something in the room'],
  [1, PLACE, 'names a place'],
  [1, has('keys|key|umbrella|charger|scissors|stapler|chìa khoá|chìa khóa|cục sạc'), 'names a thing that lies about'],
  [1, has('he|she|him|her|his|hers|cô ấy|anh ấy|chị ấy|ông ấy|thằng đó|con nhỏ'), 'speaks of a he or a she'],
  [1, /(?:^| )(?:the|a|an|and|but|of|with|for|to|because|when|is|are|was|so|like|then|và|với|của|thì|mà|là|để|nhưng|vì)$/u, 'breaks off'],
]
/** Their work, as an office has it too: it may be for a colleague, and may be for Chief. */
const WORK = has('agents?|builds?|tests?|branch|merge|deploy|release|ship|launch|beta|pages?|app|versions?|bugs?|fix|code|repo|commit|pull request|design|draft|firmware|server|database|errors?|logs?|tasks?|reports?|project|decisions?|pro|harness|model|tokens?|limits?|accounts?|script|website|prototype|bản (?:thử|mới|cũ|nháp)|trang|lỗi|chạy thử|kiểm thử|phát hành|ra mắt|dự án|duyệt|quyết định|báo cáo|giao diện')
const LOUD = has('louder|quieter|volume|to lên|nhỏ (?:lại|xuống)|âm lượng')
/** Something is to be done, whatever is told beside it: "I'm hungry, make it quick". */
const TO_DO = has('(?:do|make|keep|stop|start|read|finish|hold|send|show|tell|skip|leave|drop|use|take|change|move|put|give|let) (?:it|them|the rest|everything|going|all of it)|(?:read|show|tell|give|send|let|remind) me|go on|carry on|(?:làm|chạy|dừng|gửi|nói|bỏ|xong) (?:tiếp|lại|luôn|hết|nó|cái đó)|đọc cho|kể cho')
/** "Hey Chief", "what is new, Chief", "chief ơi". "The chief of" is another's. */
const NAMES_CHIEF = /^(?:(?:hey|hi|hello|yo|ok|okay|oh|so|and|no|yes|yeah|thanks|alo|này|ê) )*chief(?= |$)(?! (?:of|said|says|is|was|has))|(?<!the)(?<!our)(?<!your) chief$/u
const DAY = has('tomorrow|tonight|today|later|(?:on |until |till |next |this )(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week|month)|để (?:mai|sau)|mai|tuần sau|thứ (?:hai|ba|tư|năm|sáu|bảy)|lát nữa')
/** What a question of Chief's asks for, and what answers that. */
const ASKS_FOR: Array<[RegExp, RegExp]> = [
  [has('where|which side|ở đâu|chỗ nào|bên nào'), new RegExp(`${IN_THE_ROOM.source}|${PLACE.source}`, 'u')], [has('when|what time|khi nào|mấy giờ|lúc nào|bao giờ'), new RegExp(`${CLOCK.source}|${DAY.source}`, 'u')], [has('how (?:many|much|long|big|high)|bao nhiêu|mấy|bao lâu'), has(`${N}|\\d+|none|all|half|vài|không`)],
]
/** One of those they were told of. */
const NTH = has('(?:the )?(?:first|second|third|last|other|former|latter|left|right)(?: (?:one|option|way))|(?:cái|phương án|lựa chọn|số) (?:đầu(?: tiên)?|thứ \\p{L}+|cuối|kia|một|hai|ba)')
/** So few words, twice at most, are an answer; more tell something. */
const SHORT = 4

/** Somebody is spoken to by a name that is no agent's: "anh Tuấn ơi", "chị Lan, …". A first word before a comma only may be a name: "Peter, did you …"
 *  is one, "Đúng, mở đi." and "Obviously, …" are not, and no list has them all. */
export function namesSomebody(heard: string, agents: ChiefAgent[]): 'surely' | 'perhaps' | undefined {
  const said = heard.normalize('NFC').trim(), first = /^(?:(?:hey|hi|yo|ok|okay|oh|no|yes|yeah|thanks|sorry|hello),? )?(\p{Lu}\p{Ll}+),/iu.exec(said)?.[1]
  const found = first ?? /(?:^|\s)(?:anh|chị|em|cô|chú|bác|ông|bà|bạn) (\p{Lu}\p{Ll}+)(?= ơi| à|,|$)/u.exec(said)?.[1]
  if (found === undefined || !/^\p{Lu}/u.test(found) || NO_PERSON.has(found.toLowerCase()) || [isBare, isYesOrNo, isGlad, isHum, isNoise].some((says) => says(found))) return undefined
  if (mentioned(agents, `tell ${found}`).some(({ score }) => score >= SURE)) return undefined
  return first ? 'perhaps' : 'surely'
}
/** Somebody is called in the middle or at the end of it, as no answer to Chief does: "Yes, each one, Daniel, one of each.", "Minh ơi, người ta đợi kìa." */
export function callsSomebody(heard: string, agents: ChiefAgent[]): boolean {
  const said = heard.normalize('NFC').trim()
  const names = [...said.matchAll(/,\s*(\p{Lu}\p{Ll}+)(?=[,.!?]|$)/gu), ...said.matchAll(/(?:^|[\s,])(\p{Lu}\p{Ll}+)(?= ơi(?:[\s,.!?]|$))/gu)].map((one) => one[1]!)
  return CALLED.test(said) || names.some((name) => personNamed(name, agents))
}

function personNamed(name: string, agents: ChiefAgent[]): boolean {
  return !NO_PERSON.has(name.toLowerCase()) && name !== 'Chief' && !isYesOrNo(name) && !mentioned(agents, `tell ${name}`).some(({ score }) => score >= SURE)
}

/** What they want told to an agent, and words to somebody else, in one breath: the first alone. The ear often writes no commas.
 *  It stays as spoken, with a name *inside* it ("ask Docs to call Mia"). Whose words these are is told here, and not whom an order is for. */
export function orderBeside(heard: string, agents: ChiefAgent[]): string | undefined {
  const said = heard.normalize('NFC').trim(), isTold = (own: string): boolean => whomTold(own.replace(/^chief[ ,]+/iu, ''), agents).length > 0
  // A fresh address to Chief is a boundary even when the first name sounds like an agent's.
  const before = /^(?:[Hh]ey )?(\p{Lu}\p{Ll}+)[ ,]+.+?\s+(?:and |then |còn |rồi )?([Cc]hief[ ,]+.+)$/u.exec(said)
  if (before && before[1] !== 'Chief' && !ORDERS.test(before[1]!) && isTold(before[2]!)) return before[2]
  for (const match of said.matchAll(/(?:^|[,.!?;]\s*| )(?:(and|then|but|còn|rồi|và)\s+)?(\p{Lu}\p{Ll}+)(?=,|\s)/giu)) {
    const name = match[2]!
    if (!match.index || !/^\p{Lu}/u.test(name) || ORDERS.test(name) || !personNamed(name, agents)) continue
    const after = said.slice(match.index + match[0].length), rest = plain(after)
    // Sentence case is no evidence of a name. At a new clause require an address
    // of its own ("Peter, …", "Lan ơi") or a join to a second speaker.
    if (!match[1] && /[,.!?;]/u.test(match[0]) && !after.startsWith(',') && !/^ơi(?= |$)/u.test(rest)) continue
    const called = /^(?:you|(?:can|could|would|will) you|ơi|anh|chị|em|bạn)(?: |$)/u.test(rest)
    if (!called && !(match[1] || /[,.!?;]/u.test(match[0]))) continue
    if (!called && !ORDERS.test(rest) && !/^(?:come|pass|bring|get|grab|look|listen|đi|đưa|cầm|lấy|ra|về|mở|đóng)(?= |$)/u.test(rest)) continue
    const own = said.slice(0, match.index).trimEnd()
    if (isTold(own)) return own
  }
  return undefined
}
/** An order behind a word to somebody who wants them just now: "Greta, one second. Tell Pixel to make the button round." The order alone. All of it was dropped with that word (2026-12-31). */
export function orderBehind(heard: string, agents: ChiefAgent[]): string | undefined {
  const said = heard.normalize('NFC').trim()
  for (const { index, 0: mark } of said.matchAll(/[,.!?;…]+\s+/gu)) {
    const word = said.slice(0, index), rest = said.slice(index + mark.length), name = [...word.matchAll(/\p{Lu}\p{Ll}+/gu)].map(([one]) => one).find((one) => personNamed(one, agents) && isWait(word.replace(one, ' ').replace(/^[\s,]*(?:sorry|xin lỗi)(?= |,)/iu, ' ').replace(/[\s,]+/g, ' ').trim()))
    if (name) return whomTold(rest, agents).length ? rest : undefined
  }
  return undefined
}
/** As people at home and at work call each other, between commas or at an end: "I deleted it, Mum, the photo's gone". */
const CALLED = /(?:^|,\s*)(?:mum|mom|mummy|mommy|dad|daddy|grandad|grandpa|grandma|granny|darling|love|honey|sweetheart|dear|mate|guys)(?=[,.!?]|$)|(?:^|[\s,])(?:mẹ|má|ba|bố|con|cưng|anh|chị|em|cô|chú|bác) ơi(?=[\s,.!?]|$)/iu
const NO_PERSON = new Set('everybody everyone folks guys personally both whatever ugh sorry actually hello today tomorrow wait listen look honestly basically later again next stop anyway because monday tuesday wednesday thursday friday saturday sunday khoan chờ đợi khỏi đừng'
  // What only begins a sentence is nobody's name: "Tell Docs to wait. Well, tell Shop to wait too."
  .concat(' well oh ah hey hi so and but then now next also plus besides meanwhile finally lastly first second third right alright okay ok yes yeah no good great fine perfect cool nice sure please thanks instead rather otherwise maybe perhaps à ờ ừ ơ dạ vâng rồi xong thôi còn với nữa mà được đúng tiện sẵn ngoài thêm').split(' '))

/** What goes on with the word before its comma, as nobody begins who has just called somebody: "White, with a thin border.", "Yellow, if you have it." To a question it may be their answer, and had got no word at all. */
const GOES_ON = /^(?:with|without|if|like|as|and|or|but|not|in|for|unless|nhưng|nếu|với|và)(?= )/u
/** Whom [heard] is for, and by what. */
export function forWhom(heard: string, { agents, waits, asked, before = '', isNear = false }: Stood): Whom {
  const said = plain(heard), words = said.split(' ').filter(Boolean)
  const chief = (why: string): Whom => ({ to: 'chief', why }), answers = (why: string): Whom => ({ ...chief(why), ...(!onlyAnswers(heard, asked ? `${asked.question} ${asked.spoken} ${asked.options.join(' ')}` : before) && { isLoose: true }) })
  const signs = AGAINST.filter(([, sign]) => sign.test(said)).map(([weight, , is]) => ({ weight: weight as number, is }))
  if (CLOCK.test(said)) signs.push({ weight: 2, is: TIME })
  const isToSomebody = namesSomebody(heard, agents)
  if (isToSomebody) signs.push({ weight: 2, is: BY_NAME })
  const against = signs.reduce((sum, { weight }) => sum + weight, 0)

  if (NAMES_CHIEF.test(said)) return chief('it names Chief')
  // What they were just asked is answered: by a yes or a no, by a choice, in a few words, or with what it asked for.
  if (before.trim().endsWith('?')) {
    if (isYesOrNo(heard) || isHum(heard)) return chief('it answers what they were just asked')
    if (ASKS_FOR.some(([asks, gives]) => asks.test(plain(before)) && gives.test(said) && words.length <= 2 * SHORT)) return chief('it says where, when or how many, as they were asked')
    if (against < 2 && (understood({ options: [], ...asked, spoken: asked?.spoken ?? before }, heard) || doubts(heard) || leavesIt(heard) || asksOptions(heard) || shortOf(heard) || NTH.test(said) || (DAY.test(said) && words.length <= 2 * SHORT))) return answers('it answers what they were just asked')
    // As an answer or an order begins, or a question about it.
    if (against === 0 && (words.length <= SHORT ? readsAsAnswer(heard, '') === 'plain' || /(?:^| )(?:đi|nhé|nha|thôi|đã)$/u.test(said) : false)) return answers('it reads as an answer to what they were just asked')
    if (against === 0 && isQuestion(heard) && words.length <= 2 * SHORT && has('it|that|this|they|them|one|nó|cái (?:đó|này)').test(said)) return answers('it asks about what they were just asked')
    if (against < 2 && asked && content(heard).filter((word) => content(`${asked.question} ${asked.spoken} ${asked.options.join(' ')}`).includes(word)).length >= 2) return chief('it speaks of what they were just asked')
  }
  const picked = pick(heard, waits, { queue: [] }, 0), named = mentioned(agents, heard).filter(({ score }) => score >= NAMED)
  // "The kettle" may be a kettle.
  const isNamed = named.some(({ heard: name, score }) => score >= SURE && (name.includes(' ') || !new RegExp(`(?:^| )(?:the|a|my|your|our) ${name}(?= |$)`, 'u').test(said)))
  if (against < 2 && picked) return chief('it is about what waits for them')
  if (against < 2 && isNamed) return { ...chief('it names an agent of theirs'), ...(!named.some(({ score }) => score >= EXACT) && { isLoose: true }) }

  const isOurs = picked !== null || named.length > 0 || isNear || waits.some(({ topic }) => shares(heard, topic)) || (asked !== undefined && shares(heard, `${asked.question} ${isToSomebody ? '' : asked.spoken} ${asked.options.join(' ')}`))
    || WORK.test(said) || LOUD.test(said) || TO_DO.test(said) || isForChief(heard) || [asksPicture, asksStatus, asksView, wantsMore, asksBackground, asksDecided, saysBye, hadEnough, saysThanks].some((asks) => asks(heard)) || shortOf(heard) !== undefined || (asksBeside(heard) && !isToSomebody)
  const isAnswer = (words: string): boolean => words !== heard && !isQuestion(words) && (doubts(words) || leavesIt(words) || understood({ options: [], ...asked, spoken: asked?.spoken ?? before }, words) !== undefined)
  const mayAnswer = before.trim().endsWith('?') && signs.every(({ weight, is }) => weight < 2 || THEIR_DAY.has(is) || (is === BY_NAME && ((isToSomebody === 'perhaps' && GOES_ON.test(plain(heard.replace(/^[^,]*,\s*/u, '')))) || isAnswer(heard.replace(/^[^,]*,\s*/u, '')))))
  const isNameOnly = isToSomebody === 'perhaps' && signs.length === 1, ofRoom = against >= 2 && !isNameOnly && { isOfRoom: true as const }
  if (against >= 2 && !isOurs && !mayAnswer) return { to: 'room', why: `it ${signs.map(({ is }) => is).join(' and ')}, and names nothing of theirs`, ...ofRoom, ...(isNameOnly && { isLoose: true }) }
  return { to: 'unsure', isTheirs: isOurs, ...ofRoom, why: against && isOurs ? `it ${signs[0].is}, and may be about something of theirs` : isOurs ? 'it may be about something of theirs' : 'nothing in it tells' }
}

/** What a Chief says word for word (standby.ts), and of itself (opening.ts) a sentence at a time, as one of them may be misheard. And when that tells
 *  of one: always, or beside one that was heard before, as a person may say the same ("Loud and clear."). A word or two never does. */
const CHIEFS = new Map([...[...STANDBY.en, ...STANDBY.vi].map((one) => one.replace(/\[\w+\] ?/g, '')), ...OF_ITSELF_SAID.flatMap(sentences)].map((one) => {
  const words = plain(one).split(' ').length
  return [plain(one), words < 3 ? 'never' : words < 4 || ANYBODYS.includes(one) || saysThere(one) ? 'beside one' : 'always'] as const
}))
const MOST_WORDS = Math.max(24, ...[...CHIEFS.keys()].map((one) => one.split(' ').length))
/** What it says as their word goes, which nobody else says: what came of it follows in the same breath. */
const GOES = new Set([...GOT.en, ...GOT.vi].map((one) => plain(one.replace(/\[\w+\] ?/g, ''))))
/** What it says of whoever took their word, or would (speech.ts WENT_TO, answerSaid), to its full stop: with none to be heard, what follows may be theirs. */
const TOOK = [/^(?:Told|Asked) ([^:]+): .+\.$/iu, /^Đã (?:nhắn|hỏi) ([^:]+): .+\.$/iu, /^(?:Sent to|Done, it is with) (.+)[.!]$/iu, /^Gửi cho (.+) rồi nhé[.!]$/iu, /^[^,]+(?:,[^,]+)*, sent to ([^,]+?)(?:, with .+)?\.$/iu, /^[^,]+(?:,[^,]+)*, gửi cho ([^,]+) rồi(?:, kèm .+)?\.$/iu, /^It is with (.+) now[.!]$/iu, /^(.+) (?:nhận được rồi|có rồi nhé)[.!]$/iu]
/** "Sent to me", "sent to the printer": with nothing of Chief's before it, that is a person's. */
const NO_NAME = /^(?:the|a|an|my|your|our|his|their|me|you|us|him|her|them|it|this|that|these|those|everyone|cái|con|anh|em|chị|tôi|mình|nó|họ|mọi người)(?: |$)/iu
/** [alone]: with nothing of Chief's before it a person may say most of them. */
function saysTook(text: string, alone: boolean): boolean {
  const names = (alone ? TOOK.slice(0, 6) : TOOK).map((form) => form.exec(text)?.[1]).find(Boolean)?.split(/, | and | và /iu)
  return names?.every((name) => /^\S+(?: \S+){0,7}$/u.test(name) && !/[,!?]|\.\s/u.test(name) && !(alone && NO_NAME.test(name)) && !isYesOrNo(name) && afterYes(name) === name) === true
}
/** It says who it is. "I'm chief of staff here" and "Chief đây à?" are a person's. */
const I_AM = /(?:^|[\s,.!])(?:I(?:['’]| a)m Chief|Chief đây)(?=[.,!]|$)/iu
/** What is left of [heard] without what another Chief said beside this one, before it or after it: '' where that is all there is. Undefined
 *  where nothing tells of one: what a person may say as well does so only next to a second such sentence, or with [hasOne], where another Chief
 *  was heard before. */
export function withoutChiefs(heard: string, hasOne = false): string | undefined {
  if (I_AM.test(heard)) return ''
  const words = heard.trim().split(/\s+/), said = words.map(plain), found: Array<'always' | 'beside one' | 'never'> = []
  const isOne = (from: number, to: number): boolean => {
    const text = words.slice(from, to).join(' '), [, first, rest] = /^(.+?[.!]) (.+)$/u.exec(text) ?? []
    // "I'm passing that on. Sent to Shop!" is one clip of its.
    const tells = CHIEFS.get(said.slice(from, to).filter(Boolean).join(' ')) ?? (first && GOES.has(plain(first)) && saysTook(rest!, false) ? 'always' : hasOne && saysTook(text, true) ? 'beside one' : undefined)
    if (tells) found.push(tells)
    return tells !== undefined
  }
  let first = 0, last = words.length
  for (let end = Math.min(last, first + MOST_WORDS); end > first;) {
    if (isOne(first, end)) end = Math.min(last, (first = end) + MOST_WORDS)
    else end--
  }
  for (let start = Math.max(first, last - MOST_WORDS); start < last;) {
    if (isOne(start, last)) start = Math.max(first, (last = start) - MOST_WORDS)
    else start++
  }
  return found.length > 1 || found.includes('always') || (hasOne && found.includes('beside one')) ? words.slice(first, last).join(' ') : undefined
}
export const recognizerDoubts = (unsure: readonly string[]): string => `the recognizer doubts "${unsure.join('", "')}"`
/** Which of [left], what [withoutChiefs] left of [heard], is doubted, and why. Whose a "Yes." beside another Chief is nobody can be sure of, nor what a rest that does not stand alone had
 *  before it. An order to an agent of theirs that stands whole is theirs, and as sure as the recognizer is of it: "Tell Docs to draft an invitation." was said back for what another
 *  Chief had said before it (2026-12-31). Cut within a sentence, the word there is doubted as well. */
export function doubtedBeside(heard: string, left: string, unsure: readonly string[] | undefined, agents: ChiefAgent[]): { unsure?: string[]; why?: string } {
  const words = left.split(/\s+/), names = mentioned(agents, left).filter(({ score }) => score >= EXACT).map((one) => one.heard)
  if (!names.length || !isOrder(left) || stopsShort(left, names)) return { unsure: words, why: 'another Chief spoke beside it, and what is left is no whole order to an agent of theirs: every word of it is doubted' }
  const all = heard.trim().split(/\s+/).join(' '), kept = words.join(' '), at = all.indexOf(kept), isWhole = (text: string): boolean => text === '' || /[.!?…]$/u.test(text)
  const seams = [...(isWhole(all.slice(0, at).trimEnd()) ? [] : [words[0]!]), ...(at + kept.length === all.length || isWhole(kept) ? [] : [words.at(-1)!])]
  // "Tell Docs to draft a lunch", and there the other one's words began: more of theirs may have stood behind it.
  if (isShaky(kept, seams)) return { unsure: words, why: `another Chief spoke beside it, in the same sentence: cut at "${seams.join('" and "')}", so every word of it is doubted` }
  const doubted = [...seams, ...(unsure ?? []).filter((one) => plain(kept).split(' ').includes(plain(one)))]
  return doubted.length ? { unsure: doubted, why: seams.length ? `another Chief spoke beside it, in the same sentence: doubted where it was cut, at "${seams.join('" and "')}"` : recognizerDoubts(doubted) } : {}
}
/** All of it is another Chief's. */
export const isChiefs = (heard: string, hasOne = false): boolean => withoutChiefs(heard, hasOne) === ''

/** What a lamp, a speaker or a phone says that took a voice here for its own person's and has no answer. No person says these to Chief or to an agent. */
const MACHINE = new RegExp(`^(?:(?:oh|hello|hi|hey|sorry|xin lỗi) )*(?:${[
  'i (?:couldn t|could not) answer that(?: could you ask me again)?$', 'here s what i found(?: on the (?:web|internet))?$', 'how can i help(?: you)?(?: today)?$', 'i m not sure how to help(?: you)? with that$',
].join('|')})`, 'u')
/** And these only as an apology: "I can't reach the internet on this laptop" is a person's. */
const SORRY_MACHINE = new RegExp(`^(?:sorry|xin lỗi) (?:${[
  'i (?:can t|couldn t) (?:reach|connect to) the (?:internet|network|server)(?: right)?(?: now)?$', 'i m having trouble (?:thinking|connecting|answering|understanding)(?: (?:right|just))?(?: now)?$',
  'i m (?:(?:going to be|running|thinking|a (?:bit|little)) )+slow(?:er|ly)?(?: (?:right|just))?(?: now)?$', '(?:giờ )?mình (?:không kết nối được internet|đang (?:nghĩ )?hơi chậm|vừa gặp trục trặc)',
].join('|')})`, 'u')
/** So it goes on, and so may a person who was not heard: only behind one of those it is the machine. */
const MACHINE_GOES_ON = /^(?:(?:please )?(?:(?:could|can) you )?(?:ask me|try)(?: that)? again|give me a (?:moment|minute|second)$|i ll be back soon$|(?:mình )?sẽ quay lại sớm|đợi mình một chút|bạn hỏi lại mình|lát nữa hỏi lại mình)/u
const SORRY = /^(?:(?:oh|i m) )?(?:sorry|xin lỗi)$/u, HELLO = /^(?:hello|hi|hey)(?: there)?$/u
/** [heard] without that, before it or after it: '' where that is all there is. */
export function withoutMachines(heard: string): string {
  const all = sentences(heard), said = all.map(plain), its = said.map((one, i) => {
    const whole = i && SORRY.test(said[i - 1]!) ? `sorry ${one}` : one
    return MACHINE.test(whole) || SORRY_MACHINE.test(whole)
  })
  if (!its.includes(true)) return heard
  // "Sorry." or "Hello!" in front of it, and what stands behind it, to a word that was cut off.
  said.forEach((one, i) => {
    if (its[i - 1] && (MACHINE_GOES_ON.test(one) || (i === all.length - 1 && !/[.!?…]$/u.test(all[i]!) && one.split(' ').length <= 2))) its[i] = true
  })
  return all.filter((_, i) => !its[i] && !(its[i + 1] && (SORRY.test(said[i]!) || HELLO.test(said[i]!)))).join(' ')
}

/** So many words, in another language than they talk to Chief in, and none about anything of theirs, are a call beside the Pro. One word of a
 *  call is in what one of a hundred agents wrote last: that is no sign. */
const CALL = 16
export function isCall(heard: string, { agents, waits, asked, isNear }: Stood): boolean {
  const said = plain(heard)
  return said.split(' ').length >= CALL && !isNear && !NAMES_CHIEF.test(said) && !mentioned(agents, heard).some(({ score }) => score >= NAMED) && !waits.some(({ topic }) => shares(heard, topic))
    && !(asked && shares(heard, `${asked.question} ${asked.spoken} ${asked.options.join(' ')}`))
}

/** What stands behind their yes tells somebody in the room something, and is no part of the order: "Yes, the coffee is in the kitchen." had been read back
 *  in it (2026-12-30). What narrows it, adds to it or names a part of it is theirs: "yes, but only the breakfast menu", "yes, the ones for breakfast". */
export function besideYes(rest: string, agents: ChiefAgent[], before: string): boolean {
  const said = plain(rest)
  return TELLS.test(said) && !JOINS_IT.test(said) && !ORDERS.test(said) && !isOrder(rest) && !content(rest).some((word) => content(before).includes(word)) && forWhom(rest, { agents, waits: [] }).to === 'room'
}
const TELLS = has("is|are|s|re|was|were|ll|has|got|i|we|you|he|she|they|anh|chị|em|mình|ở|tới|gặp|để|kìa")
const JOINS_IT = /^(?:but|only|just|except|unless|until|when|once|if|as long as|and|then|also|with|without|nhưng|mà|chỉ|trừ|miễn|khi|nếu|và|rồi|kèm|đừng|không|bỏ|don t|not|no)(?= )/u
