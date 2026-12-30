/**
 * Who hands it to somebody has answered: "I'll leave it up to Mia", "that's Mia's call", "ask Mia". Their words go to the agent that
 * asks, and it settles the rest: whom they name need be no agent, and Chief itself can write to nobody else. It was asked back five
 * times instead, "hold it until you have talked to her?" among them, by one who had just got rid of it (2026-12-29).
 */
import { content, doubts, isOrder, isQuestion, isYesOrNo, understood, type Tongue } from './heard.js'
import { asksEither } from './speech.js'
import type { Decision } from '../types.js'

/** What may stand before it. "I'll ask Mia" and "let me ask Mia" are no such thing: they do that themselves, and want time for it. */
const LEAD = "(?:(?:no|yes|yeah|ok|okay|well|so|then|and|but|oh|actually|just|please|better|rather|simply|why not|i think|i guess|i'd say|i'd rather|you should|you can|you could|go and|go|i want you to|i need you to)[,\\s]+)*"
const IT = '(?:it|that|this|them|that one|this one|the whole thing|all of (?:it|that|this)|(?:the|this|that) [\\p{L}-]+(?: [\\p{L}-]+)?)'
/** After each of these comes who. */
const TO: RegExp[] = [
  `${LEAD}(?:(?:i'll|i will|i|let's|we'll|we|i'd) )?(?:leave|hand) ${IT}(?: all| entirely| completely| over)?(?: up)? (?:to|with)`,
  `${LEAD}(?:it's|that's|this is|it is|that is|that should be|it should be)?(?: really| totally| all| entirely)?\\s*(?:up to|for)`,
  `${LEAD}(?:ask|consult|check (?:it |that |this )?with|talk (?:it |that |this )?(?:over )?(?:to|with)|speak (?:to|with)|chat (?:to|with)|work with|coordinate (?:it )?with|align with|confirm (?:it |that )?with|clear (?:it|that|this) with|(?:sort|settle|figure|work|decide) (?:(?:it|that|this) )?(?:out )?with|take (?:it|that|this) up with|listen to)`,
  `${LEAD}run (?:it|that|this) (?:by|past)`,
  `${LEAD}(?:do |go with |it's |that's )?(?:whatever|what|as)`,
  `${LEAD}(?:(?:i'll |we'll )?let|have|get|i want|i'd like|i would like|i need)`,
].map((one) => new RegExp(`^\\s*${one}\\s+(?=\\p{L})`, 'iu'))
const [LEAVES, IS_FOR, ASKS, RUNS, AS_THEY, LETS] = TO as [RegExp, RegExp, RegExp, RegExp, RegExp, RegExp]
/** To write to somebody may be about anything: only where it says that it is about this. */
const WRITES = new RegExp(`^\\s*${LEAD}(?:message|text|e-?mail|mail|call|ping|write(?: to)?|dm)\\s+(?=\\p{L})`, 'iu'), ABOUT_IT = /^(?:directly|about (?:it|that|this|the)|on (?:it|that|this|the)|first|instead|for (?:it|that|this))\b/iu
const THEIRS = new RegExp(`^\\s*${LEAD}(?:it's|that's|this is|it is|that is|that should be|it should be|it's really|that's really)\\s+(?=\\p{L})`, 'iu'), CALL = "(?:call|decision|job|choice|thing|area|business|responsibility|department)"
/** Where a name is over. */
const ENDS = /^(?:about|on|first|for|before|directly|please|then|now|today|tonight|tomorrow|and|to|again|instead|with|if|whether|when|since|because|is|has|will|can|should|would|right|okay|ok|though|too|as|at|in|from|by|says?|wants?|thinks?|likes?|prefers?|decides?|decide|choose|pick|settle|handle|sort|look|check|review|approve|sign|deal|take|do|see|say|read|test|judge|knows?|owns?|gets?|takes?|handles?|needs?|would|might)$/iu
/** "The kitchen team" may be asked, and "the plan" may not. */
const PEOPLE = /(?:team|people|guys|folks|office|department|group|crew|staff|boss|family|kitchen|bank|agency|school|clients?|customers?|(?:own|manag|design|develop|engine|build|paint|print|writ|teach|lawy|partn|suppli|produc|lead)e?rs?|(?:direct|edit|doct|contract)ors?|accountants?|assistants?)$/iu
const THEMSELVES = /^(?:me|us|i|we|my|our|myself|ourselves|you|your|yours|mine|yourself|chief)$/iu, NO_ONE = /^(?:if|when|as|whatever|whichever|once|unless|until|since|because|while|so|but|and|or|then|maybe|perhaps|only|just|it|that|this|these|those|there|what|who|how|why|where|a|an|some|any|no|not|every|all|both|one|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/iu
const SOMEBODY = /^(?:him|her|them|he|she|they|his|their|hers|theirs|somebody|someone|whoever|whomever)$/iu, OF_THEIRS = /^(?:my|our|the|his|her|their)$/iu
const DECIDES = new RegExp(`^(?:(?:will|can|should|gets? to|has to|may) )?(?:decides?|choose|chooses|pick|picks|settles?|judges?|(?:needs|has) to (?:decide|approve|see|check|look|sign|agree)|says? (?:so|what)|handles? (?:it|that|this)|takes? care of (?:it|that|this)|owns? (?:it|that|this)|has the (?:last|final) (?:word|say)|is (?:in charge|responsible|the owner))\\b`, 'iu')
/** Of somebody they do not name, only this is no word for anything: "let them do what they want to" may be said of anyone in the room. */
const SETTLES = /^(?:to )?(?:decide|choose|pick|settle|handle|sort|approve)\b/iu
const DOES = /^(?:to )?(?:decide|choose|pick|settle|handle|sort|look|check|review|approve|sign|deal|take|do|see|say|judge|read|test)\b/iu, SAYS = /^(?:says?|wants?|thinks?|likes?|prefers?|decides?|chooses?|picks?)\b/iu

/** Who comes next in [rest], and what after that. No [name]: somebody they give no name of. */
function whoIn(rest: string): { name?: string; after: string } | undefined {
  const words = rest.trim().split(/\s+/), first = words[0] ?? ''
  if (!/\p{L}/u.test(first) || THEMSELVES.test(first.replace(/'s$/i, '')) || NO_ONE.test(first)) {
    // "My sister", and not "my call".
    if (!/^(?:my|our)$/iu.test(first) || !words[1] || new RegExp(`^${CALL}$`, 'iu').test(words[1])) return undefined
  }
  if (SOMEBODY.test(first) && !(OF_THEIRS.test(first) && words[1] && !ENDS.test(words[1]) && !new RegExp(`^${CALL}$`, 'iu').test(words[1]))) return { after: words.slice(1).join(' ') }
  // "Leave it to cool", "talk to mum": a name has a capital.
  if (!OF_THEIRS.test(first) && !/^\p{Lu}/u.test(first)) return undefined
  const least = OF_THEIRS.test(first) ? 2 : 1
  let n = least
  while (n < least + 2 && words[n] && !ENDS.test(words[n]!) && !/'s$/i.test(words[n - 1]!)) n++
  // More than a few words is no name.
  if (words[n] && !ENDS.test(words[n]!) && !/'s$/i.test(words[n - 1]!)) return undefined
  if (words.length < least || (/^the$/iu.test(first) && !PEOPLE.test(words[n - 1]!))) return undefined
  return { name: words.slice(0, n).join(' '), after: words.slice(n).join(' ') }
}
/** One clause that hands it over, and to whom. */
function handsIn(clause: string): { name?: string } | undefined {
  const after = (pattern: RegExp): ReturnType<typeof whoIn> => { const at = pattern.exec(clause); return at ? whoIn(clause.slice(at[0].length)) : undefined }
  const leaves = after(LEAVES) ?? after(RUNS)
  if (leaves) return leaves
  const isFor = after(IS_FOR)
  if (isFor && (/up to\s*$/iu.test(IS_FOR.exec(clause)![0]) || DOES.test(isFor.after))) return isFor
  const asks = after(ASKS)
  // "Ask Mia how her day was" asks for something else.
  if (asks && (asks.after === '' || /^(?:about|on|first|for (?:it|that|this|her|his|their|the)|before|directly|please|then|now|today|tonight|tomorrow|and|to|again|instead|if|whether|right|okay|ok|though|too)\b/iu.test(asks.after))) return asks
  const writes = after(WRITES)
  if (writes && ABOUT_IT.test(writes.after)) return writes
  const says = after(AS_THEY)
  if (says?.name && SAYS.test(says.after)) return says
  const lets = after(LETS)
  if (lets && (lets.name ? DOES : SETTLES).test(lets.after)) return lets
  const theirs = THEIRS.exec(clause), call = theirs && new RegExp(`^(.{1,40}?)(?:'s|s')?\\s+${CALL}\\b`, 'iu').exec(clause.slice(theirs[0].length))
  if (call && !THEMSELVES.test(call[1]!) && !/^(?:my|our|your|not|the|a|an|no)\b/iu.test(call[1]!)) return SOMEBODY.test(call[1]!) ? {} : { name: call[1] }
  // "Mia decides that."
  const subject = whoIn(clause.replace(new RegExp(`^\\s*${LEAD}`, 'iu'), ''))
  return subject && DECIDES.test(subject.after) ? subject : undefined
}

const WHO_VI = '((?:(?:anh|chị|em|cô|chú|bác|ông|bà|bạn|team|bên|đội) )?(?!(?:anh|chị|em|tôi|mình|nó|bạn|chief|tao|mày|cho|cái|việc|để|lại|đã|sau|đi)(?=[\\s,.!?]|$))\\p{L}[\\p{L}-]*(?: \\p{Lu}[\\p{L}-]*)?)', LEAD_VI = '(?:(?:ừ|không|thôi|cứ|à|ờ|được|rồi|ok|vậy|thì|cái đó|cái này|việc đó|việc này|vụ đó|vụ này|chuyện đó|chuyện này)[, ]+)*'
const AFTER_VI = /(?:\s+(?:đi|nhé|nha|trước|xem|về|cho|rồi|luôn|là|nghen|ấy|thôi|quyết|mà|đó))+$/iu
const VI = [
  `${LEAD_VI}(?:để|giao|đưa)(?: (?:cho|nó|cái đó|cái này|việc đó|việc này))* ${WHO_VI} (?:lo|quyết|tính|xử|làm|xem|chọn|duyệt|chốt)`,
  `${LEAD_VI}(?:hỏi|bàn với|làm với|làm việc với|nói chuyện với|trao đổi với|chốt với|kiểm tra với|hỏi ý) ${WHO_VI}(?: (?:đi|nhé|nha|trước|xem|về|cho|rồi|luôn|là|nghen|ấy))*[\\s.!]*$`,
  `${LEAD_VI}(?:tuỳ|tùy|theo)(?: ý)? ${WHO_VI}(?: (?:đi|nhé|nha|thôi|quyết))*[\\s.!]*$`,
  `${LEAD_VI}(?:là )?(?:việc|quyết định) của ${WHO_VI}(?: (?:mà|đó|nhé|nha))*[\\s.!]*$`,
].map((one) => new RegExp(`^\\s*${one}`, 'iu'))

/** What a clause that hands it over says beside who, and what of. */
const HANDS = /(?<!\p{L})(?:leave|hand|ask|consult|check|talk|speak|chat|work|coordinate|align|confirm|clear|sort|settle|figure|decide|choose|pick|handle|look|review|approve|sign|deal|take|judge|read|test|run|listen|message|text|e-?mail|mail|call|ping|write|dm|says?|wants?|thinks?|likes?|prefers?|needs?|own|owner|care|charge|responsible|last|final|word|decision|job|choice|thing|area|business|responsibility|department|better|rather|simply|directly|instead|whatever|what|as|để|giao|đưa|hỏi|bàn|nói|chuyện|trao|đổi|kiểm|tra|lo|quyết|định|tính|xử|làm|xem|chọn|duyệt|chốt|tuỳ|tùy|theo|ý|việc|vụ|trước|về|luôn|nghen|ấy)(?:s|es|ed|ing)?(?!\p{L})/giu
/** Beside who it is, [clause] names nothing that the question does not know: "ask Tom for the keys" went to the agent as its answer, and
 *  so did "have Lisa check the door" (2026-12-29). */
const isOfIt = (clause: string, name: string | undefined, known: ReadonlySet<string>): boolean => content((name ? clause.replace(name, ' ') : clause).replace(HANDS, ' ')).every((word) => known.has(word))

const ASKS_VI = /(?:^|\s)(?:hỏi|bàn với|nói chuyện với|trao đổi với|kiểm tra với)(?=\s)/iu
/** With an agent's name it may be whom they want to speak to themselves. */
const SPEAKS = /(?<!\p{L})(?:talk|speak|chat|ask|nói chuyện|trao đổi|hỏi)(?!\p{L})/iu
/** Whom they hand [d] to. Undefined: they do not. [isOf]: whether that is the name of the agent that asks. */
export function handsTo(words: string, d: Pick<Decision, 'question' | 'options' | 'spoken' | 'topic' | 'facts' | 'why' | 'yes' | 'no'>, isOf: (name: string) => 'asker' | 'other' | undefined): { name?: string; isAsker?: boolean } | undefined {
  // Not clauses(): for that "talk to Mia" is about the talk.
  const all = words.normalize('NFC').replace(/[’`]/g, '\'').split(/[.!?;…]+(?=\s|$)|,\s+|\s[–-]\s/u).map((one) => one.trim()).filter((one) => /\p{L}/u.test(one))
  // "By region, or by city": they think aloud, and hand it to nobody.
  if (!all.length || isQuestion(words) || doubts(words) || asksEither(words) || /\b(?:maybe|perhaps|might|don't|do not|not|never|didn't)\b|(?:^|\s)(?:đừng|không phải|có lẽ|chắc là|chưa)(?=\s)/iu.test(words)) return undefined
  const found = all.map((one) => handsIn(one) ?? VI.map((pattern) => pattern.exec(one)).flatMap((at) => (at ? [{ name: at[1]!.trim().replace(AFTER_VI, '') }] : []))[0])
  // One of them at least is of this. Another that names the same one may say more of it: "work with Mia on the release".
  const known = new Set(content(`${d.spoken} ${d.question} ${d.options.join(' ')} ${d.topic ?? ''} ${d.facts.join(' ')} ${d.why}`)), first = found.find((one, at) => one && isOfIt(all[at]!, one.name, known))
  if (!first || found.some((one, at) => one && one.name !== first.name && !isOfIt(all[at]!, one.name, known))) return undefined
  // Beside it they may say why. An order, or what they choose of it, is more than code can tell.
  if (all.some((one, at) => !found[at] && (isOrder(one) || (!isYesOrNo(one) && typeof understood(d, one) === 'object')))) return undefined
  const names = found.flatMap((one) => (one?.name ? [one.name] : [])), whose = names.map(isOf)
  // "Ask Bakery", to what Bakery had asked, wants more of it, and answers nothing.
  if (whose.includes('asker') && all.some((one, at) => found[at] && [ASKS, RUNS, WRITES].some((pattern) => pattern.test(one)) || ASKS_VI.test(one))) return undefined
  // "Ask Garden to water the roses" is for Garden.
  if (whose.includes('other') && all.some((one) => isOrder(one) || SPEAKS.test(one))) return undefined
  return { ...(names[0] && { name: names[0] }), ...(whose[0] === 'asker' && { isAsker: true }) }
}

/** What they are told of that. */
export function handedSaid(asker: string, { name, isAsker }: { name?: string; isAsker?: boolean }, tongue: Tongue): string {
  const who = name?.replace(/'s$/i, '').replace(/^my\b/i, 'your').replace(/^our\b/i, 'your')
  if (isAsker) return tongue === 'vi' ? `${asker} tự quyết nhé.` : `It's up to ${asker} now.`
  if (!who || who.length > 30) return tongue === 'vi' ? `${asker} lo tiếp nhé.` : `${asker} takes it from here.`
  return tongue === 'vi' ? `${asker} sẽ chốt với ${who} nhé.` : `${asker} settles it with ${who}.`
}
