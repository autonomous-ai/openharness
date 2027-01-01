/**
 * The day's allowance is used up, of the model or of the voice (devices/harness-pro/docs/chief.md, "Behind the sign-in"): Chief says so at once, and from when it can answer,
 * and asks for nothing until then. On 2026-12-31 it asked every ten seconds, and they heard that it had no connection. The allowance is new at midnight UTC, which is one hour of
 * the day on this computer: that is why the sentence can be kept as a sound (cable/chiefKept.ts), as the voice may be used up as well. This file loads nothing.
 */
type Tongue = 'en' | 'vi'
const DAY_MS = 86_400_000, NEAR_MS = 5 * 60_000
/** A shorter wait is a busy moment, which is tried again. */
const LEAST_MS = 10 * 60_000

/** Until when an answer of that status with that `retry-after` (seconds, or a date) says that all is used up: a day ahead at most. Undefined: it does not. */
export function usedUntil(status: number, retryAfter: string | null | undefined, now = Date.now()): number | undefined {
  if (status !== 429 || !retryAfter?.trim()) return undefined
  const seconds = Number(retryAfter), ms = Number.isNaN(seconds) ? Date.parse(retryAfter) - now : seconds * 1_000
  return ms >= LEAST_MS ? now + Math.min(ms, DAY_MS) : undefined
}

/** What a refusal for now says of itself: of a minute's limit, of the day's, or that the credit is gone. [waitMs]: the wait it names. [until]: all is used up till then. */
export interface Limit { kind?: 'minute' | 'day' | 'credit'; waitMs?: number; until?: number }
const OF_MINUTE = /per[ _-]?min|\b[tr]pm\b/i, OF_DAY = /per[ _-]?day|daily|\b[tr]pd\b/i
const OF_CREDIT = /insufficient[ _-](?:quota|funds|balance|credits?)|(?:no|not enough|out of) credits?\b|used all (?:available |your )?credits?\b|credits? (?:balance |limit )?(?:is )?(?:too low|exhausted|exceeded|used up)|exceeded your current quota|payment required/i
const WAIT = /(?:try again|retry) (?:in|after) (?=\d)(?:(\d+(?:\.\d+)?) ?h(?:ours?|rs?)?(?![a-z]))? ?(?:(\d+(?:\.\d+)?) ?m(?:in(?:ute)?s?)?(?![a-z]))? ?(?:(\d+(?:\.\d+)?) ?s(?:ec(?:ond)?s?)?(?![a-z]))?/i

/** What the refusal [status] with these words means, undefined where it is none for now. A day with no wait named is over at midnight UTC. */
export function limitIn(status: number, retryAfter: string | null | undefined, words: string, now = Date.now()): Limit | undefined {
  if (status === 402) return { kind: 'credit' }
  if (status !== 429) return undefined
  const seconds = Number(retryAfter?.trim() || NaN), [, h = 0, m = 0, s = 0] = WAIT.exec(words) ?? [], inWords = (Number(h) * 3_600 + Number(m) * 60 + Number(s)) * 1_000
  const waitMs = [seconds * 1_000, Date.parse(retryAfter ?? '') - now, inWords].find((ms) => ms > 0)
  // A limit tells where more can be bought as well, and one that says when to come back is no credit that is gone. Of two limits it may be the shorter.
  const kind = OF_MINUTE.test(words) ? 'minute' : OF_DAY.test(words) ? 'day' : waitMs === undefined && OF_CREDIT.test(words) ? 'credit' : undefined
  const until = waitMs !== undefined ? usedUntil(status, String(waitMs / 1_000), now) : kind === 'day' ? Math.ceil(now / DAY_MS) * DAY_MS : undefined
  return { ...(kind && { kind }), ...(waitMs !== undefined && { waitMs }), ...(until !== undefined && { until }) }
}
/** For a log: no word of the server's, which may name whose key it is. */
export const kindSaid = ({ kind, waitMs }: Limit): string => `${kind === 'credit' ? 'the credit' : kind ? `the limit of a ${kind}` : 'no kind named'}, ${waitMs === undefined ? 'no wait named' : `${Math.ceil(waitMs / 1_000)} s to wait`}`

/** The room that a server names, and so little as no model has: that one has none at all now, and refuses whatever it is asked ("this model's limit of 1 tokens", 2027-01-01). Any other 400
 *  is of what was asked, and says nothing of the next question. */
const ROOM = /(?:limit|maximum|length) (?:of|is) (\d[\d,]*) tokens?\b/i, LEAST_ROOM = 1_000
const isServers = (status: number, words: string): boolean => status === 400 && Number(ROOM.exec(words)?.[1]!.replaceAll(',', '') ?? LEAST_ROOM) < LEAST_ROOM
/** How a call was refused, in one word for a log: none of the server's. */
export const refusedAs = (status: number, { limit, isDown }: { limit?: Limit; isDown?: true }): string => `${status}${limit?.kind ? `:${limit.kind}` : isDown ? ':server' : status === 400 || status === 413 ? ':asked' : ''}`

const WORDS_BYTES = 8_192, WORDS_MS = 300
/** The same of [answer], whose words are read for it, as far as they are there at once; and that answer, to be given on. [isDown]: it refuses whatever it is asked (`isServers`). */
export async function limitOf(answer: Response, now = Date.now()): Promise<{ response: Response; limit?: Limit; isDown?: true }> {
  if (answer.status !== 429 && answer.status !== 402 && answer.status !== 400) return { response: answer }
  const parts: Uint8Array[] = [], reader = answer.body?.getReader(), late = setTimeout(() => { void reader?.cancel().catch(() => {}) }, WORDS_MS)
  try {
    for (let size = 0; reader && size < WORDS_BYTES;) {
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
      size += value.length
    }
  } catch { /* what came is enough */ } finally { clearTimeout(late); void reader?.cancel().catch(() => {}) }
  const words = Buffer.concat(parts), its = words.toString('utf8')
  return { response: new Response(words, { status: answer.status, headers: answer.headers }), limit: limitIn(answer.status, answer.headers.get('retry-after'), its, now), ...(isServers(answer.status, its) && { isDown: true }) }
}

/** That it is used up. [until]: from when it can answer, said where that is midnight UTC: no other hour has a sound that is kept. [isUnsent]: they gave an order. */
export function usedUpSaid(tongue: Tongue, { until, isUnsent = false }: { until?: number; isUnsent?: boolean } = {}): string {
  const at = midnightSaid(until, tongue)
  return tongue === 'vi'
    ? `[sorry] ${isUnsent ? 'Chưa gửi được. [concerned] ' : ''}Hôm nay Chief dùng hết hạn mức rồi. ${at ? `Tới ${at} mới trả lời tiếp được.` : 'Có lại là báo ngay nhé.'}`
    : `[sorry] ${isUnsent ? 'That is not sent. ' : ''}I've used up my limit for today. ${at ? `I can answer again at ${at}.` : "I'll tell you when I'm back."}`
}

/** That Chief cannot hear them for the rest of the day: their day of listening is used up, and the microphone opens for nothing until then. */
export function listenedOutSaid(tongue: Tongue, until?: number): string {
  const at = midnightSaid(until, tongue)
  return tongue === 'vi' ? `[sorry] Hôm nay Chief dùng hết giờ nghe rồi.${at ? ` Tới ${at} mới nghe tiếp được.` : ''}` : `[sorry] I've used up my listening time for today.${at ? ` I can hear you again at ${at}.` : ''}`
}

/** All that it may say of that on this computer, as `usedUpTexts`. */
export const listenedOutTexts = (tongue: Tongue, now = Date.now()): string[] => [Math.ceil(now / DAY_MS) * DAY_MS, undefined].map((until) => listenedOutSaid(tongue, until))

/** All that it may say on this computer. The next midnight, and no other: a place has had other hours. */
export const usedUpTexts = (tongue: Tongue, now = Date.now()): string[] => [Math.ceil(now / DAY_MS) * DAY_MS, undefined].flatMap((until) => [false, true].map((isUnsent) => usedUpSaid(tongue, { until, isUnsent })))

/** The hour of [until] where that is midnight UTC. */
function midnightSaid(until: number | undefined, tongue: Tongue): string | undefined {
  const midnight = until === undefined ? undefined : Math.round(until / DAY_MS) * DAY_MS
  return midnight !== undefined && Math.abs(until! - midnight) <= NEAR_MS ? hourSaid(new Date(midnight), tongue) : undefined
}

/** "7 in the morning": as true before midnight as after it, so with no "tomorrow". */
function hourSaid(at: Date, tongue: Tongue): string {
  const hour = at.getHours(), minutes = at.getMinutes(), past = minutes ? String(minutes).padStart(2, '0') : ''
  if (hour === 0 && !past) return tongue === 'vi' ? 'nửa đêm' : 'midnight'
  if (hour === 12 && !past) return tongue === 'vi' ? '12 giờ trưa' : 'noon'
  const its = hour % 12 || 12
  return tongue === 'vi' ? `${its} giờ${past && ` ${past}`} ${hour < 11 ? 'sáng' : hour < 13 ? 'trưa' : hour < 18 ? 'chiều' : 'tối'}` : `${its}${past && `:${past}`} in the ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}`
}
