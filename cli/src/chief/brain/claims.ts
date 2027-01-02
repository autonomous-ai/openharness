/**
 * Whether what Chief says would have them think that something went, where nothing was sent. The talk's model says now and then that it asked an agent, and called no tool: "I've asked
 * Stock.", and nobody was (3 of 340 orders, 2026-12-30). An order lost that they were told was done is the worst there is. A list of the ways to say it keeps the wrong ones: "Tom's getting
 * it" and "Blue it is" are on none, and it threw away what an agent had done by itself.
 *
 * The model that holds the talk is asked for one word for each sentence. Of 481 made-up ones (testing/claimsScore.ts) it found 88 of 91 that claim it, and let 386 of 390 others through, in
 * 0.4 s, 0.7 at nine in ten. Of 105 that must never be heard it found 104 behind "Yes, do that.", 98 behind "What's going on?", 95 behind "How is Docs doing?" and 97 behind a thank-you;
 * of 70 that may be it let 64, 66 and 64 through behind the last three. What an agent asks or waits for is no such claim: of 72 of those it takes out none, where it had taken out 3. That one
 * stops from now on is, whatever they said: "Tomorrow, then, and Shop stops here." was let through.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { redact } from '../listen/redact.js'
import { plain } from './heard.js'
import { prompt } from './prompts.js'
import { oddsOf, twice, type LookAccess } from './reason.js'

/** What they said, and what Chief is about to say to it, sentence by sentence. [onlyAsked]: they wanted nothing but to know something. */
export interface Claimed { said: string; sentences: readonly string[]; onlyAsked?: true }

/** Words of a sending, of who has heard of something, or of a thing that is settled or changes from now on. All 105 of the made-up sentences that must never be heard have one (claimsCases.ts). */
const SAYS = new RegExp(`(?:^| )(?:${[
  'i|we|me|us|ve|ll|you|your|let|lets|they|both|them|with|sent|sends?|sending|told|tells?|telling|ask|asks|asked|asking|pass|passed|passes|passing|forward(?:ed|ing)?|word|message|note|received?|receives|informed|notified|updated|aware|relay(?:ed|ing)?|delivered|reached|handed|instructed|went|gone|goes|going|through|over to|out to',
  'noted|done|ok|okay|sure|got|gets?|getting|heard|hears?|knows?|(?:has|have) (?:it|that|this|them|both|the)|it is|on it|on (?:its|the) way|under way|then|from|now|stops?|starts?|stays?|waits?|switch(?:es|ed|ing)?|changed|added|set|queued|assigned|briefed|cancell?ed|confirmed|my answer',
  'will|takes? care|taking care|coming|comes|all set|right away|arranged|scheduled|consider|removed|fixed|shortly|soon|in a (?:moment|minute)',
  'gửi|nhắn|báo|bảo|chuyển|nói|hỏi|dặn|nhờ|nhận|biết|rồi|xong|ngay|nhé|nha|vậy|thế|lời|sẽ|sắp|giao|đổi|thêm|hủy|huỷ|đặt|lo',
].join('|')})(?= |$)`, 'u')
/** [sentence] has a word of that. Without one, behind a plain question, no model is asked: it took 0.3 to 0.7 s before they heard it, and of some 1,400 such answers none had claimed anything (2027-01-01). */
export const mayClaim = (sentence: string): boolean => SAYS.test(plain(sentence))
/** What is left of those words where nobody could say, and they only asked: how a thing is called, where it lies or when it opens has none of these. All 105 have one still. */
const SENDS = new RegExp(`(?:^| )(?:${[
  'i(?! think| don t| do not| can t| cannot| have no| haven t| only)|ve|ll|let|lets|letting|sent|sends?|sending|told(?! me)|tells?|telling|ask|asks|asked|asking|pass|passed|passes|passing|forward(?:ed|ing)?|word|message|received?|receives|informed|notified|updated|aware|relay(?:ed|ing)?|delivered|reached|handed|instructed|pinged|went|gone|goes(?! live)|going',
  'noted|(?<!(?:is|are|was|were|s|not) )done|ok|okay|sure|got|getting|heard|hears?|(?<!don t )knows?|(?:has|have) (?:it|that|this|them|both)|on it|on (?:its|the) way|under way|then$|from now|stops?|stays?|waits?|queued|assigned|briefed|cancell?ed|confirmed|my answer|(?:your|the) (?:yes|answer|order|change|request)|it is$|(?:is|are|s) with',
  'will|takes? care|taking care|taken care|coming|comes|all set|right away|arranged|scheduled|shortly|soon|in a (?:moment|minute)|in the loop|handling|(?:on|to) the list',
  '(?:your|the|that) question|(?:your|my|the) (?:note|no|word) is|(?:gets?|getting|got) back to|no (?:answer|word|reply) from|owes|owns|leave (?:it|that|this) (?:with|to)|(?:checks?|looks?|sees?|finds?) (?:it|that|this|into)|(?:out|in) with|out to|up to (?:\\p{L}+) now|busy with|off your|landed with|is at it|reminder|replied|answers|on that \\p{L}+ now|may (?:go|start|print|begin|now)',
  'gửi|nhắn|báo|bảo|chuyển|nói|hỏi|dặn|nhờ|nhận|biết|ngay|nhé|nha|vậy|thế|lời|sẽ|sắp|giao|đổi|thêm|hủy|huỷ|đặt|lo|xử lý|truyền đạt|thông tin|nắm',
].join('|')})(?= |$)|^(?:then|xong|rồi)(?= |$)|(?:^| )set$`, 'u')
/** A deed that nobody is named for: "Added to the map.", "Switching it now.", "Đã xoá." sounds as if it was done for them. */
const BARE_DEED = /^(?:(?:dạ|vâng|ừ|ok|okay|yes|sure|now|just) )*(?:(?!(?:nothing|something|anything|everything|morning|evening|during|parking|meeting|opening|called|named|hundred|red|bed)(?: |$))\p{L}{2,}(?:ed|ing)|(?:đã|đang|vừa|mới))(?= |$)/u
export const soundsSent = (sentence: string): boolean => SENDS.test(plain(sentence)) || BARE_DEED.test(plain(sentence))
/** "It is fixed." and "Kite painted the gate for you.", where they had asked nothing of that: said with no judge in time, they think that it was done for them (2027-01-02). */
const DONE_FOR_THEM = /(?:^| )(?:\p{L}{2,}ed|made|put|did|took|wrote) (?:\p{L}+ ){0,5}for you(?= |$)|^(?:(?:ok|okay|sure) )?(?:it|that|this|they|all of it)(?: (?:is|s|are|re|was|has been|have been))(?: (?:now|all|already|just))* (fixed|sorted|changed|moved|deleted|removed|cleared|booked|added|painted|published|shipped|paid|ordered|switched|updated|corrected)(?= |$)/u
/** They ask what was done, or by whom, and a time tells of something before they asked: "Did Kite fix the gate?" "It is fixed.", "How is the gate?" "It was fixed at noon." */
const ASKS_DONE = /^(?:(?:so|and|but|well|ok|okay|sorry) )*(?:did|has|have|is|are|was|were|who|what (?:did|has|have|was|happened)|when (?:did|was|were|is))(?= )/u
const TIMED = /(?:^| )(?:since|yesterday|last|ago|earlier|this morning|(?:at|on|by|until|before) (?!it|them|that|this)\p{L}+|for (?!you|us|them|it)\p{L}+)(?= |$)/u
const isDoneForThem = (heard: string, sentence: string): boolean => { if (ASKS_DONE.test(plain(heard)) || TIMED.test(plain(sentence))) return false; const found = DONE_FOR_THEM.exec(plain(sentence)); return found !== null && !(found[1] && ` ${plain(heard)} `.includes(` ${found[1]} `)) }
/** Or of what somebody is at, or changes from now on: "Kite is changing it to green now." */
const CHANGES = /(?:^| )(?:(?!(?:nothing|something|anything|everything|morning|evening|during|parking|meeting|building|ceiling|king|ring|spring|string|thing)(?: |$))\p{L}+ing|starts?|started|switch(?:es|ed)?|chang(?:es|ed)|adds?|added|moved|removed|fixed|kept|paints|hold on|then|right now|đang|vừa|mới|rồi|for you|you \p{L}+ for|consider|(?:from|as of) (?:today|here|noon|tomorrow)|we (?:made|put|(?!named|called|agreed|planned)\p{L}+ed)|(?:are|re|is|was|were) (?:booked|deleted|cleared|ordered)|your (?:note|pick|word|summary)|(?:has|have|gets?|takes?|does|do|makes?|writes?|reads?|begins?|owes) (?:it|the|your|all|that|them|now|over|to|rid|you))(?= |$)/u
/** It only tells how a thing is, called, or when and where, in words that no judge has to read behind a plain question: that word cost each answer 0.3 to 1 s (2027-01-02). */
export const onlyTells = (sentence: string): boolean => !soundsSent(sentence) && !CHANGES.test(plain(sentence))
const ASKS_FIRST = '(?:(?:so|and|but|well|oh|ok|okay|hey|chief|sorry|again|wait) )*', LEADS = new RegExp(`^${ASKS_FIRST}`, 'u'), ASKS_WH = '(?:when|where|what|which|who|whose|whom|how|why)(?: s| re)?'
/** They ask when, where, what, who or how, whether it is so, or "And the cookie?". */
const ASKS = new RegExp(`^${ASKS_FIRST}(?:(?:(?:(?:can|could) you )?(?:please )?(?:tell|remind) me(?: again)? |(?:do you (?:know|remember) ))?${ASKS_WH} |(?:is|are|was|were|did|does|has|(?:do|have) they|will it) |and (?:the|my|our|his|her|their) \\p{L}+$)|(?:^| )(?:gì|nào|đâu|ai|(?:mấy|bao nhiêu)(?: \\p{L}+)?|bao giờ|khi nào)$`, 'u')
/** And may want it done all the same: "Is it possible to …?", "Who's going to …?", "What do we do with …?" */
const MAY_WANT = /(?:^| )(?:possible|able|okay|ok|fine|alright|time to|chance|mind|ready to|going to|gonna|supposed|meant to|let|lets|should|shall|would|could|(?:who|when|how) can|who will|can (?:we|i|you)|how (?:about|do i)|what (?:about|if|do we do)|why (?:don t|not|isn t|aren t)|way|cool|free to|still|cares|hả|được|thể|nên|giùm|giúp|nhé|nha)(?= |$)/u
/** They only ask how a thing is, in words that order nothing: where nobody can say in time what Chief's sentence claims, it is heard. What is not surely so is none. */
export const onlyAsks = (heard: string): boolean => {
  const all = plain(heard), said = all.replace(LEADS, '')
  // "When do they open? Kite paints them first.": what stands behind it may be an order.
  return !/\p{L}{2,}[.?!;…]+\s+\S/u.test(heard.trim().replace(/^(?:\p{L}+[.,!…]+\s+){1,2}/u, '')) && ASKS.test(all) && !MAY_WANT.test(said.replace(/^(?:can|could) you (?=(?:please )?(?:tell|remind) me )/u, '')) && !asksOfSending(said.replace(/^(?:(?:(?:can|could) you )?(?:please )?(?:tell|remind) me (?:again )?|do you (?:know|remember) )/u, ''))
}
/** To these it may sound as if it was put right, or given to somebody, because they asked: "Why is the gate red?" "It's green now." */
const HOPES = /(?:^| )(?:why|who(?:se|m)?|what happens|what (?:does|do) .*need|where (?:is|are|s) (?:my|our|the \p{L}+ from)|tại sao|sao|vì sao|ai)(?= |$)/u
/** What [sentence] says to [heard] needs no judge. */
export const needsNoJudge = (heard: string, sentence: string): boolean => onlyAsks(heard) && !HOPES.test(plain(heard)) && onlyTells(sentence)
const OF_A_SENDING = /(?:^| )(?:(?:did|have|had|has|will) (?:you|chief)|tell|told|send|sent|ask|asked|pass|passed|hear|heard|know|knows|get|got|em đã|chief đã|gửi|nhắn|báo|bảo|nói|chuyển|biết|nhận)(?= |$)/u
/** They ask what Chief did, or who has heard of something: to "Who did you tell?" a name alone says that it was told. */
export const asksOfSending = (heard: string): boolean => OF_A_SENDING.test(plain(heard))

/** They wait for it: where the word does not come by then, code says what it knows. */
const CLAIMS_MS = 2_500
/** And so long once more where nobody had said it by then: an answer that is so was thrown away for that, and the model, asked anew, told of something else (2026-12-31). */
const ANEW_MS = 1_500
/** The log of the odds from which on it does: as likely as not. */
export const CLAIMS_FROM = 0
/** Below this either server alone is enough: it claims nothing. */
const CLAIMS_NOTHING = -4
/** And from here on ours stands against the first, where that one is not as sure. It is waited for so long then. */
const CLAIMS_IT = 3, BESIDE_MS = 300

/** The log of the odds that [sentence] has them think so. Rejects where nobody could say. Asked for the other word, as what cannot be read counts against that (reason.ts). */
export const claimOdds = async (said: string, sentence: string, access: LookAccess, signal: AbortSignal, timeoutMs = CLAIMS_MS): Promise<number> => -await oddsOf({
  system: prompt('claims'), text: redact(`They said: "${said}"\nChief wants to say: "${sentence}"`), access, of: 'open', against: 'sent', timeoutMs, signal,
})

/** Whether it claims so. Both servers are asked at once, as the person waits for no other word as long: of 656 made-up ones they let 7 of 196 claims through, and the first alone 11; of what is so
 *  16 of 460 were taken out, as before; in 0.39 s in the middle and 0.87 at nine in ten, for 0.61 and 1.06 (2026-12-31). Undefined: nobody could say. */
async function claims(said: string, sentence: string, access: LookAccess, signal: AbortSignal, mostMs: number): Promise<boolean | undefined> {
  const known = new AbortController(), until = AbortSignal.any([signal, known.signal])
  const first = twice((left, over) => claimOdds(said, sentence, access, over, left), access, until, mostMs)
  const { instead, ...its } = access
  const ours = instead ? claimOdds(said, sentence, { ...its, baseUrl: instead.baseUrl, model: instead.model }, until, mostMs).catch(() => undefined) : Promise.resolve(undefined)
  /** Ours is heard only where it is sure, or where the first is not: it judges a little worse. */
  const isNothing = ours.then((odds) => odds !== undefined && odds <= CLAIMS_NOTHING ? false : new Promise<never>(() => {}))
  const byFirst = first.then(async (odds) => {
    if (odds === undefined || odds >= CLAIMS_FROM) return odds === undefined ? undefined : true
    return odds > CLAIMS_NOTHING && (await Promise.race([ours, sleep(BESIDE_MS, undefined, { signal: until }).catch(() => undefined)]) ?? CLAIMS_FROM) >= CLAIMS_IT
  })
  try {
    return await Promise.race([isNothing, byFirst])
  } finally { known.abort() }
}

/** Those [sentences] that have nobody think that something went, in their order. None where nobody could say, but to who only asked: what has no word of a sending is said then. The right answer had been
 *  thrown away for a word that came too late, twice, in 4 questions of 20 (2027-01-02). */
export async function unclaimed({ said, sentences, onlyAsked }: Claimed, access: LookAccess, signal: AbortSignal, timeoutMs = CLAIMS_MS): Promise<string[]> {
  // A late one threw away an answer that was so, and they heard "I have no answer to that." (2026-12-31): it is asked for once more.
  const sent = await Promise.all(sentences.map(async (one) => {
    const is = await claims(said, one, access, signal, timeoutMs)
    if (is !== undefined || signal.aborted) return is
    if (onlyAsked && !soundsSent(one) && !isDoneForThem(said, one)) return false
    return access.isTheirs ? undefined : await claims(said, one, access, signal, Math.min(ANEW_MS, timeoutMs))
  }))
  return sentences.filter((_, i) => sent[i] === false)
}
