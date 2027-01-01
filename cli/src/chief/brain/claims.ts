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

/** What they said, and what Chief is about to say to it, sentence by sentence. */
export interface Claimed { said: string; sentences: readonly string[] }

/** Words of a sending, of who has heard of something, or of a thing that is settled or changes from now on. All 105 of the made-up sentences that must never be heard have one (claimsCases.ts). */
const SAYS = new RegExp(`(?:^| )(?:${[
  'i|we|me|us|ve|ll|you|your|let|lets|they|both|them|with|sent|sends?|sending|told|tells?|telling|ask|asks|asked|asking|pass|passed|passes|passing|forward(?:ed|ing)?|word|message|note|received?|receives|informed|notified|updated|aware|relay(?:ed|ing)?|delivered|reached|handed|instructed|went|gone|goes|going|through|over to|out to',
  'noted|done|ok|okay|sure|got|gets?|getting|heard|hears?|knows?|(?:has|have) (?:it|that|this|them|both|the)|it is|on it|on (?:its|the) way|under way|then|from|now|stops?|starts?|stays?|waits?|switch(?:es|ed|ing)?|changed|added|set|queued|assigned|briefed|cancell?ed|confirmed|my answer',
  'will|takes? care|taking care|coming|comes|all set|right away|arranged|scheduled|consider|removed|fixed|shortly|soon|in a (?:moment|minute)',
  'gửi|nhắn|báo|bảo|chuyển|nói|hỏi|dặn|nhờ|nhận|biết|rồi|xong|ngay|nhé|nha|vậy|thế|lời|sẽ|sắp|giao|đổi|thêm|hủy|huỷ|đặt|lo',
].join('|')})(?= |$)`, 'u')
/** [sentence] has a word of that. Without one, behind a plain question, no model is asked: it took 0.3 to 0.7 s before they heard it, and of some 1,400 such answers none had claimed anything (2027-01-01). */
export const mayClaim = (sentence: string): boolean => SAYS.test(plain(sentence))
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

/** Those [sentences] that have nobody think that something went, in their order. None where nobody could say. */
export async function unclaimed({ said, sentences }: Claimed, access: LookAccess, signal: AbortSignal, timeoutMs = CLAIMS_MS): Promise<string[]> {
  // A late one threw away an answer that was so, and they heard "I have no answer to that." (2026-12-31): it is asked for once more.
  const sent = await Promise.all(sentences.map(async (one) => await claims(said, one, access, signal, timeoutMs) ?? (signal.aborted || access.isTheirs ? undefined : await claims(said, one, access, signal, Math.min(ANEW_MS, timeoutMs)))))
  return sentences.filter((_, i) => sent[i] === false)
}
