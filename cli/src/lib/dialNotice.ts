// An agent's notice to the dial: the one line it may show, and the limits on how often it may ring. Shared by the
// `harness device notify` command, which composes and fits the line before sending, and the devices process, which
// cleans it again (the line is data from outside) and counts it. The command's words are parsed here, with no imports,
// so the dial skill eval reads an agent's flags exactly as the command does.

export const NOTICE_MAX_CHARS = 120
/** The bytes of a line the dial keeps whole: its drawer row cuts at 239, and a question of 256 or more reads "This
 *  question needs the desktop" (firmware ui_habitat.c). 120 letters can be 480 bytes. */
export const NOTICE_LINE_MAX_BYTES = 239
export const NOTICE_SUGGEST_MAX = 40
export const NOTICE_FOLDER_MAX = 64
export const NOTICE_SESSION = /^[A-Za-z0-9._-]{1,128}$/

// White space (which takes in U+2028 and U+2029) and control characters alike become one space, so a pasted command
// output is one line the dial draws as text.
const BREAKS = /[\p{Cc}\s]+/gu

const clean = (text: string): string[] => [...text.replace(BREAKS, ' ').trim()]

/** One line a dial can show: each run of control characters (\p{Cc}), U+2028 and U+2029 is one space, runs of
 *  white space are one space, trimmed; past 120 code points, the first 119 and `…`. */
export function noticeLine(text: string): string {
  const chars = clean(text)
  // Cut by code points, never inside a surrogate pair.
  return chars.length > NOTICE_MAX_CHARS ? `${chars.slice(0, NOTICE_MAX_CHARS - 1).join('')}…` : chars.join('')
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

/** The line of a question, its suggestion and the agent's state: each part cleaned as noticeLine cleans, the
 *  suggestion 40 letters at most, then the question cut so the line is 120 letters and NOTICE_LINE_MAX_BYTES bytes at
 *  most. '' when the question is empty. */
export function composeNotice(question: string, suggest?: string, state?: NoticeState): string {
  const q = clean(question)
  if (q.length === 0) return ''
  const row = ROWS[state ?? 'plain']
  const s = clean(suggest ?? '')
  const tail = s.length === 0 ? ''
    : `${row.label}${s.length > NOTICE_SUGGEST_MAX ? `${s.slice(0, NOTICE_SUGGEST_MAX - 1).join('').trimEnd()}…` : s.join('')}`
  const fixed = row.opening + tail
  const room = NOTICE_MAX_CHARS - [...fixed].length
  const bytes = NOTICE_LINE_MAX_BYTES - Buffer.byteLength(fixed)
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
/** The bytes of a `noticeList` answer: 6 cards of 239-byte lines, JSON-escaped. */
export const NOTICE_LIST_ANSWER_MAX = 8192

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

export interface NoticeAsk { text: string; engine?: 'claude' | 'codex'; sessionId?: string; folder?: string }

const RESULTS = ['shown', 'no dial', 'limited'] as const
export type NoticeResult = typeof RESULTS[number]
export const isNoticeResult = (value: unknown): value is NoticeResult => (RESULTS as readonly unknown[]).includes(value)

export const NOTICE_AGENT_MS = 60_000
export const NOTICE_SAME_MS = 600_000
export const NOTICE_HOUR_MS = 3_600_000
export const NOTICE_HOUR_MAX = 20

/** No [agent]: a rouse's entry or an excused one, counted for the hour alone. */
interface Counted { agent?: string; line?: string; at: number; hour: boolean }

export class NoticeLimits {
  // What was counted, oldest first: an hour's entries for the last hour, never more than NOTICE_HOUR_MAX as a
  // twenty-first is refused; any other for NOTICE_SAME_MS, the longest its agent's own checks read it. Those are a card
  // that rings nothing, its agent present or the card queued behind its agent's waiting card, and an excused agent's ring
  // (Notices.excuse). An agent takes one a minute, and an excuse drops what it took before, so ten an agent at most; the
  // agents with a waiting card are at most the twenty cards pending, and the person is with a few, so about twenty agents'
  // ten.
  private counted: Counted[] = []

  constructor(private readonly now: () => number) {}

  /** True when [agent]'s [line] may show now; it is then counted. A refusal counts nothing. [hour] false is a card that
   *  takes no part of the hour's twenty: one that rings nothing, quiet or queued behind its agent's waiting card, as they
   *  bound beeps and it makes none, or an excused agent's ring, which Clarify asked for. The agent's own limits bound a
   *  loop and still apply. */
  take(agent: string, line: string, hour = true): boolean {
    const at = this.now()
    if (!this.hourLeft(at) && hour) return false
    const refused = this.counted.some((c) => c.agent === agent
      && (at - c.at < NOTICE_AGENT_MS || (c.line === line && at - c.at < NOTICE_SAME_MS)))
    if (refused) return false
    this.counted.push({ agent, line, at, hour })
    return true
  }

  /** One of the hour's NOTICE_HOUR_MAX for a quiet card asked at its turn's end (Notices.rouse): true when one is left,
   *  and it is then counted for the hour alone, read by no agent's own checks, as its agent's were taken when it was
   *  shown. A refusal counts nothing. */
  takeHour(): boolean {
    const at = this.now()
    if (!this.hourLeft(at)) return false
    this.counted.push({ at, hour: true })
    return true
  }

  /** [agent]'s entries no longer refuse it: Clarify asked it to ring again (Diego, 2026-11-30), so its minute and its
   *  repeated line must not. What the hour counts it still does, and any other entry has no other use. */
  excuse(agent: string): void {
    this.counted = this.counted
      .filter((c) => c.hour || c.agent !== agent)
      .map((c) => (c.agent === agent ? { at: c.at, hour: c.hour } : c))
  }

  /** Drops what no check reads any more; whether the hour has one left. */
  private hourLeft(at: number): boolean {
    this.counted = this.counted.filter((c) => at - c.at < (c.hour ? NOTICE_HOUR_MS : NOTICE_SAME_MS))
    return this.counted.filter((c) => c.hour).length < NOTICE_HOUR_MAX
  }
}
