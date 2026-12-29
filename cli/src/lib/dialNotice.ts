// An agent's notice to the dial: the one line it may show, and the limits on how often it may ring. Shared by the
// `harness device notify` command, which composes and fits the line before sending, and the devices process, which
// cleans it again (the line is data from outside) and counts it. The command's words are parsed here, with no imports,
// so the dial skill eval reads an agent's flags exactly as the command does.

export const NOTICE_MAX_CHARS = 120
/** The bytes of a line the dial keeps whole: its drawer row cuts at 239, and a question of 256 or more reads "This
 *  question needs the desktop" (firmware ui_habitat.c). 120 letters can be 480 bytes. */
export const NOTICE_LINE_MAX_BYTES = 239
/** The whole text a dial asks for when the line was cut: 480 letters, within the dial's 960-byte slot. */
export const NOTICE_FULL_MAX_CHARS = 480
export const NOTICE_FULL_MAX_BYTES = 956
export const NOTICE_SUGGEST_MAX = 40
/** The whole text's suggestion: twice the line's, so a dial that shows the whole text reads it whole (#5498). */
export const NOTICE_FULL_SUGGEST_MAX = 80
export const NOTICE_FOLDER_MAX = 64
export const NOTICE_SESSION = /^[A-Za-z0-9._-]{1,128}$/

// White space (which takes in U+2028 and U+2029) and control characters alike become one space, so a pasted command
// output is one line the dial draws as text.
const BREAKS = /[\p{Cc}\s]+/gu

const clean = (text: string): string[] => [...text.replace(BREAKS, ' ').trim()]

/** One line a dial can show: each run of control characters (\p{Cc}), U+2028 and U+2029 is one space, runs of
 *  white space are one space, trimmed; past [max] code points, the first max - 1 and `…`. */
export function noticeLine(text: string, max = NOTICE_MAX_CHARS): string {
  const chars = clean(text)
  // Cut by code points, never inside a surrogate pair.
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

export type NoticeState = 'waiting' | 'proceeding'
export type NoticeKind = NoticeState | 'plain'

// The state opens the line because the round dial cuts near 90 letters and the Pro shows two rows: whether the agent
// waits is what the person must see first.
const ROWS: Record<NoticeKind, { opening: string; label: string }> = {
  waiting: { opening: 'Waiting · ', label: ' · Suggest: ' },
  proceeding: { opening: 'Proceeding · ', label: ' · Doing: ' },
  plain: { opening: '', label: ' · Suggest: ' },
}

export interface NoticeSize { chars: number; bytes: number; suggest: number }
export const NOTICE_LINE: NoticeSize = { chars: NOTICE_MAX_CHARS, bytes: NOTICE_LINE_MAX_BYTES, suggest: NOTICE_SUGGEST_MAX }
export const NOTICE_FULL: NoticeSize = { chars: NOTICE_FULL_MAX_CHARS, bytes: NOTICE_FULL_MAX_BYTES, suggest: NOTICE_FULL_SUGGEST_MAX }

/** The text of a question, its suggestion and the agent's state: each part cleaned as noticeLine cleans, the
 *  suggestion [size]'s letters at most (the line's 40, the whole text's 80), then the question cut so the text is
 *  [size]'s letters and bytes at most, the line's by default. '' when the question is empty. */
export function composeNotice(question: string, suggest?: string, state?: NoticeState, size: NoticeSize = NOTICE_LINE): string {
  const q = clean(question)
  if (q.length === 0) return ''
  const row = ROWS[state ?? 'plain']
  const s = clean(suggest ?? '')
  const tail = s.length === 0 ? ''
    : `${row.label}${s.length > size.suggest ? `${s.slice(0, size.suggest - 1).join('').trimEnd()}…` : s.join('')}`
  const fixed = row.opening + tail
  const room = size.chars - [...fixed].length
  const bytes = size.bytes - Buffer.byteLength(fixed)
  return `${row.opening}${fitQuestion(q, room, bytes)}${tail}`
}

export interface NoticeWords {
  question: string; suggest?: string; state?: NoticeState; json: boolean; list: boolean; done?: string
}

/** [words]: what follows `harness device notify`. `--suggest` takes the next word whatever it is, so an agent's slip
 *  (`--suggest --proceeding`) is still a ring; the last one decides. `--waiting` wins over `--proceeding`, the safer
 *  word. `--list` asks for the caller's cards and `--done` closes the one its next word names (`''` when none, the last
 *  one deciding); with either the question is none, so a consumer that composes a line from it rings nothing. Every
 *  other word, `-x` and `--suggest=x` too, is the question, joined by one space and not yet cleaned; a
 *  question that is only `--help` or `-h` is none, so asking for the usage never rings the dial. */
export function parseNotice(words: readonly string[]): NoticeWords {
  const question: string[] = []
  let suggest: string | undefined
  let state: NoticeState | undefined
  let json = false
  let list = false
  let done: string | undefined
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (word === '--suggest') suggest = words[++i]
    // The next word whatever it is, as `--suggest`: an agent's slip (`--done --list`) is then read the same way by the
    // command and the dial skill eval.
    else if (word === '--done') done = words[++i] ?? ''
    else if (word === '--list') list = true
    else if (word === '--waiting') state = 'waiting'
    else if (word === '--proceeding') state ??= 'proceeding'
    else if (word === '--json') json = true
    else question.push(word)
  }
  const text = question.join(' ')
  const none = list || done !== undefined || text === '--help' || text === '-h'
  return { question: none ? '' : text, suggest, state, json, list, done }
}

/** A card's id, as `--done` names it. */
export const NOTICE_CARD_ID = /^[0-9a-f]{8}$/
/** The bytes of a `noticeList` answer: an agent rings eleven cards (ten waiting and plain, one proceeding), but a look
 *  can move a session's cards onto it, up to the devices' forty (cable/notices.ts NOTICES_PENDING_MAX), and forty of
 *  239-byte lines, JSON-escaped, are about 22 KB. */
export const NOTICE_LIST_ANSWER_MAX = 24 * 1024

export interface NoticeCard { id: string; ageS: number; kind: NoticeKind; line: string }

const KINDS: readonly unknown[] = ['waiting', 'proceeding', 'plain'] satisfies NoticeKind[]

/** A card as `--list` prints it: the devices' answer is data from another process, checked before it is printed. */
export function isNoticeCard(value: unknown): value is NoticeCard {
  if (typeof value !== 'object' || value === null) return false
  const { id, ageS, kind, line } = value as Record<string, unknown>
  return typeof id === 'string' && NOTICE_CARD_ID.test(id)
    && typeof ageS === 'number' && Number.isSafeInteger(ageS) && ageS >= 0
    && KINDS.includes(kind)
    && typeof line === 'string' && line.length > 0 && Buffer.byteLength(line) <= NOTICE_LINE_MAX_BYTES
}

// The CLI fits the whole line, so the devices' byte cut never takes the suggestion off its end. A cut leaves no space
// before its `…`, so the dial never shows `word …`.
function fitQuestion(q: string[], room: number, bytes: number): string {
  if (q.length <= room && Buffer.byteLength(q.join('')) <= bytes) return q.join('')
  let k = 0
  let used = Buffer.byteLength('…')
  // By code points, so never inside a surrogate pair.
  while (k + 1 < room && used + Buffer.byteLength(q[k]) <= bytes) used += Buffer.byteLength(q[k++])
  return `${q.slice(0, k).join('').trimEnd()}…`
}

/** The state a line was composed with, read from its opening. */
export function noticeKind(line: string): NoticeKind {
  if (line.startsWith(ROWS.waiting.opening)) return 'waiting'
  return line.startsWith(ROWS.proceeding.opening) ? 'proceeding' : 'plain'
}

/** A folder's name for a card: through noticeLine's cleaning, 64 code points at most, no `…`; '' when nothing is left. */
export function noticeFolder(name: string): string {
  // Trimmed after the cut too: the listener refuses a folder that cleaning again would change, as a last space would.
  return clean(name).slice(0, NOTICE_FOLDER_MAX).join('').trimEnd()
}

export interface NoticeAsk { text: string; full?: string; engine?: 'claude' | 'codex'; sessionId?: string; folder?: string }

const RESULTS = ['shown', 'no dial', 'limited', 'not needed'] as const
export type NoticeResult = typeof RESULTS[number]
export const isNoticeResult = (value: unknown): value is NoticeResult => (RESULTS as readonly unknown[]).includes(value)

export const NOTICE_AGENT_MS = 60_000
export const NOTICE_SAME_MS = 600_000
export const NOTICE_HOUR_MS = 3_600_000
export const NOTICE_HOUR_MAX = 20

interface Counted { agent: string; line: string; at: number }

/** Whether a card sounds, never whether it shows (docs/plans/2026-12-08-dial-needs-list-design.md): an agent's cards
 *  within its minute, its same line within 10 minutes and a twenty-first in the hour are shown quiet, so a burst sounds
 *  once and no need is lost to it. */
export class NoticeLimits {
  // What sounded in the last hour, the longest any check reads it, oldest first: never more than NOTICE_HOUR_MAX, as a
  // twenty-first is quiet, and a quiet card is not counted.
  private counted: Counted[] = []

  constructor(private readonly now: () => number) {}

  /** True when [agent]'s [line] may sound now; it is then counted. A quiet one counts nothing. */
  take(agent: string, line: string): boolean {
    const at = this.now()
    this.counted = this.counted.filter((c) => at - c.at < NOTICE_HOUR_MS)
    if (this.counted.length >= NOTICE_HOUR_MAX) return false
    const refused = this.counted.some((c) => c.agent === agent
      && (at - c.at < NOTICE_AGENT_MS || (c.line === line && at - c.at < NOTICE_SAME_MS)))
    if (refused) return false
    this.counted.push({ agent, line, at })
    return true
  }

  /** The newest sound counted for [agent]'s [line] is forgotten: its card was withdrawn, unheard. */
  untake(agent: string, line: string): void {
    const i = this.counted.findLastIndex((c) => c.agent === agent && c.line === line)
    if (i >= 0) this.counted.splice(i, 1)
  }
}
