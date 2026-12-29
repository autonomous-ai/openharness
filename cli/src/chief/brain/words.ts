/**
 * The words that say nothing by themselves and only stand before what counts: "oh", "so", "hey Chief", "please", "okay". A list that reads a
 * sentence says which kinds of them may stand before its own words, and never which words: there had been sixty-one versions of that, no two alike,
 * and "well, another time" was no later, as that list did not know "well". As in plain() (heard.ts): lower case, one space between.
 */
const KINDS = {
  sounds: 'u+h*m+|u+h+|e+r+m*|e+h+|h+m+|a+h+|o+h+|wow|well|à|ờ+m*|ừm+|ơ|ồ|ủa|ê|này',
  joins: 'and|so|then|but|or|also|now|và|thì|mà|rồi|nên|còn|nhưng|vậy|thế',
  calls: 'chief|hey|hi|yo|chief ơi|em ơi',
  kind: 'please|just|can you|could you|cứ|hãy',
  okays: 'ok|okay|oke|right|alright|all right|good|great|fine|cool|perfect',
  yes: 'yes|yeah|yep|yup|sure|ừ|vâng|dạ|có|được',
  no: 'no|nope|nah|không|thôi',
  /** They stop themselves, or correct it. */
  stops: 'wait|sorry|actually|khoan|đã|nhầm',
  thinks: 'i think|i guess|i say|i said|i d say|i would say|i mean|anyway|honestly',
  /** Before "later" it says why; before anything else it says that they do not know. */
  doubts: 'maybe|i m not sure|not sure|i don t know(?: yet)?|chưa biết',
}
export type Kind = keyof typeof KINDS

/** Any number of these, each with the space behind it. [more]: what only that list lets pass. */
export const led = (kinds: Kind[], more?: string): string => `(?:(?:${[...kinds.map((kind) => KINDS[kind]), ...(more ? [more] : [])].join('|')}) )*`

const IT = '(?:it|that|this|them|those|these|that one|this one)', DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|tonight|later|next (?:week|month)'
/** They turn down what was just said, and name nothing: "never mind", "no, leave it", "don't bother". "It's not needed any more" is none of these:
 *  that tells something of a thing. "Stop it" may be the very order that was said back to them. */
const DROPS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'], 'you know what|it s fine|that s fine|let s|let us|we can|i d')}(?:${[
  `never ?mind`, `forget (?:about )?${IT}`, '(?:(?:it|that) )?(?:doesn t|does not|didn t) matter', 'no matter', '(?:(?:it|that) (?:s|is|was) )?(?:nothing|not (?:that )?important)', 'no need',
  `(?:leave|skip|drop|scrap|scratch|cancel|undo) ${IT}`, `let ${IT} be`, 'cancel', 'don t bother(?: (?:him|her|them))?', `don t(?: (?:do|send|tell|ask|say)(?: (?:${IT}|him|her))?)?`,
  'bỏ(?: qua)?', 'quên', 'khỏi', 'thôi(?: (?:khỏi|bỏ))?', 'để đó', 'huỷ', 'hủy', 'không cần', 'không có gì', 'không quan trọng',
].join('|')})(?: (?:it|that|then|please|now|for now|for later|for today|alone|as it is|there|really|anyway|any more|chief|thanks|đi|đâu|đã|nữa|nhé|nha|ạ))*$`, 'u')
/** [said] as plain() has it (heard.ts). */
export const drops = (said: string): boolean => DROPS.test(said)

/** A question that puts something forward, or doubts: "should we wait with it?", "what if we skip it?", "isn't it too early?". A yes to what is said to
 *  that is to that. "Can you tell me more" asks. */
const PROPOSES = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'stops'])}(?:(?:can|could|would|will) you (?!(?:please )?(?:tell|say|explain|describe|repeat|remind)(?= ))|(?:can|could|should|shall|would|will|may|might|must) (?!you )|what if|how about|what about|why (?:not|don t|can t|shouldn t|wait)|do (?:we|i|you) (?:have|need|want)|does (?:it|that) (?:have|need) to|sao không|hay (?:là|để)|có nên)`
  + '|(?:^| )(?:wait|hold|later|skip|leave|stop|postpone|delay|cancel|instead|rather|better|worse|too|enough|early|late|not|n t|isn t|aren t|doesn t|won t|don t|wrong|problem|bad|breaks?|broken|risky?|danger(?:ous)?|okay|ok|all right|fine|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|được không|luôn không|nhé|để mai|chờ|đợi|hoãn|khoan|dừng|bỏ)(?= |$)', 'u')
/** "Print it?", "Send it to the shop?": a question by its mark alone. "It is tested?" asks. */
const PUTS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'stops'], 'and|then')}(?!(?:is|are|was|were|am|be|does|did|do|has|have|had|can|could|will|would|shall|should|may|might|must|what|which|who|whom|whose|when|where|why|how|and|or|but|so|if|in|on|at|for|with|from|to|of|by|about|after|before|until|than|as|like|not|also|even|only|just|still|all|both|you|we|i|they|he|she|it|this|that|there|here|s) )\\p{L}+ (?:it|this|that|them|these|those|the|a|an|my|our|all|both|one)(?= |$)`, 'u')
/** [said] as plain() has it (heard.ts). */
export const proposes = (said: string): boolean => PROPOSES.test(said) || PUTS.test(said)

/** They only hold it back, and name nothing: "not yet", "wait with that", "I'd wait until Monday", "don't do it yet", "khoan đã". "Wait" alone is none:
 *  it may be only for Chief. Nor is what they take back with it ("wait, no", "actually, hold that"). */
const HOLDS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'thinks'], 'wait|sorry|khoan')}(?:${[
  'not (?:just |quite |right )?(?:yet|now)', 'not (?:today|tonight|this (?:week|time))',
  `(?:(?:i d|i would|we should|you should|let s|better|rather) )*(?:(?:wait|hold off|hold on|hold)(?: a (?:bit|moment|while))? (?:(?:with|on) )?${IT}|hold off)(?: (?:until|till) (?:${DAY}))?`,
  `(?:(?:i d|i would|we should|you should|let s|better|rather) )+wait(?: (?:until|till) (?:${DAY}))?`, `wait (?:until|till) (?:${DAY})`,
  `don t(?: (?:do ${IT}|\\p{L}+ ${IT} (?:(?:just|right) )?(?:yet|now)))?`,
  'chưa(?: (?:đâu|vội|nên|phải lúc))?', 'khoan(?: (?:đã|làm|vội))?', 'từ từ(?: đã)?', '(?:đợi|chờ)(?: (?:đã|chút|tí|một chút))?', 'đừng(?: (?:làm(?: vội)?|vội))?', 'để đó(?: đã)?',
].join('|')})(?: (?:for (?:now|the moment|a (?:bit|moment|while))|a (?:bit|moment|while)|yet|then|please|chief|thanks|nhé|nha|đi|đã|ạ))*$`, 'u')
/** [said] as plain() has it (heard.ts). */
export const holdsBack = (said: string): boolean => HOLDS.test(said)

/** What people say all day. An agent may be called so: "Later", "fix", "1". */
const EVERYDAY = new Set(('yes yeah yep yup no nope nah ok okay sure right good great fine cool perfect thanks hi hello hey now later soon today tonight tomorrow yesterday morning evening night week month next last first second third then again back more less '
  + 'stop go start wait hold pause resume restart open close fix test try run build make do done finish help please new old this that it all none both other another up down on off in out here there work call send show tell ask say talk look see read write check '
  + 'change move add remove delete cut drop keep leave take give get set put use let play merge deploy ship launch update clean '
  + 'có không ừ vâng dạ được rồi thôi đi mở đóng dừng chờ đợi sửa thử chạy làm gửi xong sau mai nay tiếp xem đọc viết').split(' '))
/** [name], in small letters and with numbers as digits, is a word like any other. */
export const isEveryday = (name: string): boolean => EVERYDAY.has(name) || /^\d{1,3}$/.test(name)
