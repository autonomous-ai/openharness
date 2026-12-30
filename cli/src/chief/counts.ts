/**
 * harness chief counts day|week [tally.jsonl]
 * harness chief counts sends [all | right <id> | wrong <id>]
 *
 * Today or today and the previous six local dates. Each tally line describes one
 * occasion: {at, agent, needed, told, due?}. ISO instants, agent id, boolean,
 * and the time of the first notice (null if never told). A deadline is optional.
 * Of day and week only fixed labels, numbers and "unknown" leave this process; `sends` prints their words, for them on this computer.
 */
import { constants } from 'node:fs'
import { appendFile, open } from 'node:fs/promises'
import { join } from 'node:path'
import type { Exchange } from './brain/brief.js'
import { outweighs } from './brain/decisions.js'
import { isNew } from './brain/ideas.js'
import { parsed, type Forgot } from './shared/book.js'
import { readOpened, type Opened } from './opened.js'
import { isToLookAt, keptSends, SEND_MARK, sendsSaid, type KeptSend, type TalkRow } from './sends.js'
import type { Decision, Mark, Step } from './types.js'
import type { Brief } from './watch/protocol.js'
import { stepsFile, stepsFiles, stepsFolder } from './watch/store.js'
import { answerOf, tookOf } from './watch/time.js'

const unknown = 'unknown' as const
const MAX_TALLY = 64 * 1024
const MAX_LINE = 16 * 1024 * 1024
const date = (ms: number) => new Date(ms).toDateString()
const time = (value: unknown) => typeof value === 'string' ? Date.parse(value) : NaN
const number = (n: number, known: boolean) => known ? n : unknown
const rate = (n: number, total: number) => total ? Math.round(1000 * n / total) / 10 : unknown

/** Book's constructor can finish a forget. Read a fixed prefix of each file instead.
 * A line being appended by Chief is not a record until the newline arrives. */
async function lines(path: string, take: (line: string) => void, limit?: number): Promise<boolean> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (!limit && error.code === 'ENOENT') return undefined
    throw error
  })
  if (!file) return false
  try {
    const { size } = await file.stat()
    if (limit && size > limit) throw new Error()
    if (!size) return false
    let rest = ''
    for await (const chunk of file.createReadStream({ end: size - 1, autoClose: false, encoding: 'utf8' })) {
      const parts = (rest + chunk).split('\n')
      rest = parts.pop()!
      if (rest.length > MAX_LINE) throw new Error()
      for (const line of parts) if (line.trim()) take(line)
    }
    if (limit && rest.trim()) take(rest)
    return true
  } finally { await file.close() }
}

type Need = { at: number; agent: string; needed: boolean; told: number | null; due?: number }
async function readTally(path: string): Promise<Need[]> {
  const needs: Need[] = []
  await lines(path, (line) => {
    const row = JSON.parse(line)
    if (!row || Object.keys(row).some((key) => !['at', 'agent', 'needed', 'told', 'due'].includes(key))) throw new Error()
    const { agent, needed } = row
    const at = time(row.at), told = row.told === null ? null : time(row.told), due = row.due === undefined ? undefined : time(row.due)
    if (typeof agent !== 'string' || !agent || typeof needed !== 'boolean' || !Number.isFinite(at) ||
      (told !== null && (!Number.isFinite(told) || told < at)) || (due !== undefined && (!Number.isFinite(due) || due < at))) throw new Error()
    needs.push({ at, agent, needed, told, due })
  }, MAX_TALLY)
  return needs.sort((a, b) => a.at - b.at)
}

type Window = { start: number; end: number }
const inWindow = ({ start, end }: Window, at: number) => at >= start && at <= end
type Turn = Pick<Exchange, 'began' | 'stands' | 'sent' | 'landed'> & { at: number; on: string }
type Notice = { at: number; id: string; agent: string; opening?: Turn }

/** A decision may have several versions, and an exchange may have travelled
 * through several computers. The stamp belongs to its author, not its reader. */
async function readBook(folder: string, window: Window, forgot?: Forgot) {
  const decisions = new Map<string, Decision>(), turns = new Map<string, Turn>(), sent = new Map<string, TalkRow>()
  const landed = new Map<string, boolean>(), days = new Set<string>()
  for (const kind of ['decisions', 'talk'] as const) {
    await lines(join(folder, kind + '.jsonl'), (text) => {
      const row = parsed(text)
      if (!row) throw new Error()
      if (forgot && (row.w <= forgot.w || row.n <= (forgot.have[kind]?.[row.on] ?? 0))) return
      if (kind === 'decisions') {
        const d = row as unknown as Decision
        if (!d.id || d.imported) return
        const old = decisions.get(d.id)
        if (!old || outweighs(d, old)) decisions.set(d.id, d)
        return
      }
      const exchange = row as unknown as TalkRow, { t, began, stands, sent: went, landed: receipt, over, heard, said } = exchange
      const at = time(t)
      if (!Number.isFinite(at) || at > window.end) return
      if (receipt) landed.set(receipt.id, receipt.ok)
      if (!inWindow(window, at) || (!said && !heard && !receipt)) return
      days.add(date(at))
      if (!over && !receipt) {
        turns.set(row.on + ':' + row.n, { at, on: row.on, began, stands, sent: went })
        sent.set(row.on + ':' + row.n, exchange)
      }
    })
  }
  return { decisions, turns: [...turns.values()].sort((a, b) => a.at - b.at), days, landed, rows: [...sent.values()] }
}

type BookRows = Awaited<ReturnType<typeof readBook>>
function speech({ turns, decisions, landed, days }: BookRows, window: Window) {
  const calls = { said: 0, typed: 0, auto: 0, later: 0, moved_on: 0 }
  const none = () => ({ raised: 0, yes: 0, no: 0 }), ideas = { ...none(), new: none(), overlooked: none() }
  const idea = (d: Decision, what: 'raised' | 'yes' | 'no') => {
    ideas[what]++
    if (d.tone) ideas[isNew(d) ? 'new' : 'overlooked'][what]++
  }
  const sends = { attempts: 0, taken: 0, failed: 0, lost: 0, pending: 0, unknown: 0 }
  const notices: Notice[] = [], openings: Turn[] = []
  const asked = new Set<string>(), raised = new Set<string>(), aloud = new Set<string>()
  let invitations = 0, questions = 0, repeats = 0, readbacks = 0, confirmations = 0, retryOffers = 0, reminders = 0
  for (const d of decisions.values()) {
    if (!d.how || !inWindow(window, time(d.called))) continue
    if (d.kind !== 'idea') calls[d.how]++
    if (d.kind === 'idea' && d.how === 'said' && d.call != null) {
      if (d.call === d.yes) idea(d, 'yes')
      if (d.call === d.no) idea(d, 'no')
    }
  }
  for (const turn of turns) {
    const { began, stands: s } = turn
    if (began) openings.push(turn)
    if (s?.opens?.length) invitations++
    if (s?.isBack) readbacks++
    if (s?.second) confirmations++
    if (s?.again?.length) retryOffers++
    if (s?.asks && !s.isBack && !s.second && !s.again) {
      questions++
      if (asked.has(s.asks)) repeats++
      asked.add(s.asks)
    }
    // A follow-up to an invitation in the same conversation is not a second opening.
    const ids = new Set([...(s?.opens ?? []), ...(s?.asks && !s.isBack && !s.second && !s.again ? [s.asks] : [])])
    for (const id of ids) {
      const d = decisions.get(id)
      if (!d) continue
      if (d.kind === 'idea') {
        // How many ideas, and not how often they were told of.
        if (!aloud.has(id)) idea(d, 'raised')
        aloud.add(id)
        continue
      }
      if (began && raised.has(id) && d.brought === 'them') reminders++
      if (began) raised.add(id)
      notices.push({ id, agent: d.agent, at: turn.at, ...(began && { opening: turn }) })
    }
    for (const sent of turn.sent ?? []) {
      sends.attempts++
      if ('unknown' in sent && sent.unknown) sends.unknown++
      else if (!sent.ok) sends.failed++
      else if (!sent.held) sends.taken++
      else if (!sent.id) sends.unknown++
      else if (!landed.has(sent.id)) sends.pending++
      else if (landed.get(sent.id)) sends.taken++
      else { sends.failed++; sends.lost++ }
    }
  }
  const seen = days.size > 0, known = decisions.size > 0
  return {
    openings, notices,
    report: {
      openings: number(openings.length, seen), invitations: number(invitations, seen), questions: number(questions, seen),
      repeats: number(repeats, seen), reminders: number(reminders, seen && known), readbacks: number(readbacks, seen),
      confirmations: number(confirmations, seen), retryOffers: number(retryOffers, seen),
      calls: known ? { said: calls.said, typed: calls.typed, auto: calls.auto, later: calls.later, movedOn: calls.moved_on } : unknown,
      ideas: known && seen ? ideas : unknown,
      sends: seen ? sends : unknown,
    },
  }
}

/** The tally is independent of Chief. A timestamp and an agent identify an
 * occasion only if they point to a single decision. Never assign the nearest. */
function compare(needs: Need[], notices: Notice[], openings: Turn[], decisions: Map<string, Decision>, window: Window) {
  const useful = new Set<Turn>(), unnecessary = new Set<Turn>()
  let needed = 0, missed = 0, twice = 0, late = 0, forNothing = 0, matched = 0, uncertain = 0, noDue = 0
  const covered = new Set<string>(), judgedNotices = new Set<Notice>()
  const current = needs.filter((need) => inWindow(window, need.at))
  for (const need of current) {
    if (need.needed) needed++
    const next = current.find((one) => one.agent === need.agent && one.at > need.at)?.at ?? Infinity
    const candidates = notices.filter((one) => one.agent === need.agent && one.at >= need.at && one.at < next)
    if (need.told === null) {
      if (candidates.length) uncertain++
      else if (need.needed) missed++
      continue
    }
    const hits = candidates.filter((one) => one.at === need.told)
    if (hits.length !== 1 || covered.has(hits[0]!.id)) { uncertain++; continue }
    const { id, opening } = hits[0]!
    covered.add(id)
    judgedNotices.add(hits[0]!)
    matched++
    const raised = candidates.filter((one) => one.id === id && one.opening)
    if (raised.length > 1) twice++
    if (need.needed) {
      const due = need.due ?? time(decisions.get(id)?.due)
      if (!Number.isFinite(due)) noDue++
      else if (need.told > due) late++
      if (opening) useful.add(opening)
    } else {
      forNothing++
      if (opening) unnecessary.add(opening)
    }
  }
  const known = needed + forNothing > 0 && !uncertain
  const judged = openings.filter((turn) => notices.some((one) => one.opening === turn))
  const all = known && judged.length > 0 && notices.every((one) => !one.opening || judgedNotices.has(one))
  const wasted = [...unnecessary].filter((turn) => !useful.has(turn)).length
  return {
    useful: number(useful.size, known), forNothing: number(wasted, all), nothingPercent: all ? rate(wasted, judged.length) : unknown,
    tally: {
      needed: number(needed, current.length > 0), matched: number(matched, current.length > 0),
      missed: number(missed, known), twice: number(twice, known), late: number(late, known && !noDue),
      forNothing: number(forNothing, known), missedPercent: known ? rate(missed, needed) : unknown, uncertain,
    },
  }
}

/** Keep only the fields used for timing and counting. A later line can finish
 * a step from another part of the day, without repeating the first line. */
async function readSteps(folder: string, window: Window, days: Set<string>) {
  const dir = stepsFolder(folder), steps = new Map<string, Brief>(), stepDays = new Set<string>()
  const first = new Date(window.start).toISOString().slice(0, 10), last = new Date(window.end).toISOString().slice(0, 10)
  for (const file of await stepsFiles(dir)) {
    const { day } = stepsFile(file)!
    if (day < first || day > last) continue
    await lines(join(dir, file), (text) => {
      const row: Partial<Step> = JSON.parse(text)
      if (!row.id) throw new Error()
      const prior = steps.get(row.id)
      if (!prior && (!row.kind || !inWindow(window, time(row.at)))) return
      const step: Brief = prior ?? { id: row.id, kind: row.kind!, at: row.at!, title: '' }
      for (const key of ['ms', 'spent', 'from', 'began', 'ended', 'early'] as const) {
        if (row[key] !== undefined) Object.assign(step, { [key]: row[key] })
      }
      if (row.kind === 'heard' && row.in) step.words = ''
      if (row.runs) step.runs = row.runs.map(({ ms, first, waited }) => ({ ms, first, waited }))
      steps.set(row.id, step)
      days.add(date(time(step.at)))
      stepDays.add(date(time(step.at)))
    })
  }
  return { steps, stepDays: stepDays.size }
}

function meanSeconds(values: number[]) {
  return values.length ? Math.round(values.reduce((sum, ms) => sum + ms, 0) / values.length) / 1000 : unknown
}

function timing(steps: Map<string, Brief>) {
  const replies = new Map<string, number>(), model: number[] = []
  let playbackStarts = 0, chiefTalks = 0, lostTalks = 0, untimed = 0
  const known = steps.size > 0
  for (const step of steps.values()) {
    if (step.kind === 'conversation') {
      if (step.began === 'chief') chiefTalks++
      if (step.ended === 'lost') lostTalks++
    }
    if (step.kind === 'talk' && step.early !== 'dropped') {
      for (const run of step.runs ?? []) if (run.first !== undefined && Number.isFinite(run.first) && run.first >= 0) model.push(run.first)
    }
    if (step.kind !== 'said') continue
    const { heard, talks } = answerOf(step, (id) => steps.get(id))
    if (!step.spent?.length) { if (heard) untimed++; continue }
    playbackStarts++
    if (!heard) continue
    const took = tookOf(heard, talks, step)
    if (!took || !Number.isFinite(took.ms) || took.ms < 0) { untimed++; continue }
    // A holding phrase and the answer can be in separate clips. The first one wins.
    replies.set(heard.id, Math.min(took.ms, replies.get(heard.id) ?? Infinity))
  }
  return {
    playbackStarts: number(playbackStarts, known), chiefTalks: number(chiefTalks, known), lostTalks: number(lostTalks, known),
    firstSeconds: meanSeconds([...replies.values()]), timedReplies: number(replies.size, known), untimed: number(untimed, known),
    modelFirstSeconds: meanSeconds(model), timedRuns: number(model.length, known),
  }
}

async function verdicts(folder: string, window: Window, steps: Map<string, Brief>) {
  const latest = new Map<string, Pick<Mark, 'right' | 't'> & { cause?: string }>()
  await lines(join(folder, 'marks.jsonl'), (text) => {
    const mark: Mark = JSON.parse(text)
    if (typeof mark.step === 'string' && mark.step.startsWith(SEND_MARK)) return
    const at = time(steps.get(mark.step)?.at ?? mark.of?.at)
    if (!inWindow(window, at) || typeof mark.right !== 'boolean') return
    const prior = latest.get(mark.step)
    if (!prior || mark.t >= prior.t) latest.set(mark.step, { right: mark.right, t: mark.t, cause: mark.cause?.what })
  })
  const causes = { misheard: 0, notTold: 0, thought: 0, code: 0, late: 0, unknown: 0 }
  let right = 0, wrong = 0
  for (const mark of latest.values()) {
    if (mark.right) { right++; continue }
    wrong++
    const why = mark.cause === 'not-told' ? 'notTold' : mark.cause
    if (why && Object.hasOwn(causes, why)) causes[why as keyof typeof causes]++
    else causes.unknown++
  }
  return {
    right: number(right, latest.size > 0), wrong: number(wrong, latest.size > 0), causes: wrong ? causes : unknown,
    unmarked: number([...steps.keys()].filter((id) => !latest.has(id)).length, steps.size > 0),
  }
}

/** Whether a send was right only the person can say: code names those to look at (sends.ts), and one of those that nobody judged leaves the
 * number unknown. Their word is kept on the computer they gave it at. */
function judged(all: KeptSend[], seen: boolean) {
  const unjudged = all.filter(isToLookAt).length, wrong = all.filter((one) => one.right === false).length
  return {
    keptSends: { kept: all.length, doubtful: all.filter((one) => one.doubts.length > 0).length, unjudged, right: all.filter((one) => one.right).length, wrong },
    wrongSends: number(wrong, seen && !unjudged),
  }
}

/** What the person said of each send, the newest word of each. */
async function sendMarks(folder: string): Promise<Map<string, boolean>> {
  const marks = new Map<string, { right: boolean; t: string }>()
  await lines(join(folder, 'marks.jsonl'), (text) => {
    const mark: Partial<Mark> = JSON.parse(text)
    if (typeof mark.step !== 'string' || !mark.step.startsWith(SEND_MARK) || typeof mark.right !== 'boolean' || typeof mark.t !== 'string') return
    const id = mark.step.slice(SEND_MARK.length), prior = marks.get(id)
    if (!prior || mark.t >= prior.t) marks.set(id, { right: mark.right, t: mark.t })
  })
  return new Map([...marks].map(([id, { right }]) => [id, right]))
}

/** An agent they passed on their way to another was not looked at. */
const LOOK_MS = 2_000
/** What Chief gave an agent is read as the person's own a moment later. */
const READ_MS = 30_000
/** An agent opened in a window of Harness, nothing typed, nothing answered on its screen: they had to look for themselves. */
function checks(rows: Opened[], sends: KeptSend[]) {
  const did = { looked: 0, worked: 0, unknown: 0 }
  for (const one of rows) {
    if (!one.agent || (one.ms ?? 0) < LOOK_MS) continue
    const at = time(one.at), isChiefs = one.did === 'typed' && sends.some((sent) => sent.agent === one.agent && time(sent.at) >= at && time(sent.at) <= at + one.ms! + READ_MS)
    did[one.did === 'looked' ? 'looked' : one.did === 'unknown' || isChiefs ? 'unknown' : 'worked']++
  }
  return { checkDays: new Set(rows.map((one) => date(time(one.at)))).size, checks: rows.length ? did : unknown }
}

/** How long agents that asked were kept waiting while the person was there: until Chief told of it, they answered, or it needed no answer any more.
 * Beside how often Chief began (chiefTalks), it says whether two minutes for a pause is the right time (part 13). */
function waits(rows: Opened[], decisions: Map<string, Decision>, turns: Turn[], window: Window) {
  const there = rows.filter((one) => one.there !== undefined).map((one) => ({ at: time(one.at), is: one.there! })).sort((a, b) => a.at - b.at)
  let longest = 0, timed = 0, untimed = 0
  for (const d of decisions.values()) {
    const from = time(d.t)
    if (d.kind === 'idea' || !inWindow(window, from)) continue
    const told = turns.find((turn) => turn.at >= from && (turn.stands?.asks === d.id || turn.stands?.opens?.includes(d.id)))?.at
    const ended = d.how && d.how !== 'later' ? time(d.called) : undefined
    if ((ended !== undefined && !Number.isFinite(ended)) || !there.length || there[0]!.at > from) { untimed++; continue }
    const until = Math.min(told ?? Infinity, ended ?? Infinity, window.end)
    let ms = 0
    for (const [i, { at, is }] of there.entries()) if (is) ms += Math.max(0, Math.min(until, there[i + 1]?.at ?? Infinity) - Math.max(from, at))
    timed++
    longest = Math.max(longest, ms)
  }
  return { longestWaitSeconds: number(Math.round(longest / 1_000), timed > 0 && !untimed), timedWaits: number(timed, timed + untimed > 0), untimedWaits: number(untimed, timed + untimed > 0) }
}

async function counts(folder: string, length: number, needs: Need[]) {
  const end = Date.now(), start = new Date(end)
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - length + 1)
  const window = { start: start.getTime(), end }
  let identity: { isHalf?: boolean; forgot?: Forgot } | undefined
  await lines(join(folder, 'book.json'), (line) => { identity = JSON.parse(line) }, MAX_TALLY).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  const cleared = identity?.isHalf
  const rows = cleared ? { decisions: new Map<string, Decision>(), turns: [], days: new Set<string>(), landed: new Map<string, boolean>(), rows: [] }
    : await readBook(folder, window, identity?.forgot)
  const { openings, notices, report } = speech(rows, window)
  const { steps, stepDays } = cleared ? { steps: new Map<string, Brief>(), stepDays: 0 } : await readSteps(folder, window, rows.days)
  const marks = cleared ? { right: unknown, wrong: unknown } : await verdicts(folder, window, steps)
  const sends = cleared ? [] : keptSends(rows.rows, rows.landed, await sendMarks(folder))
  const watched = cleared ? [] : await readOpened(folder)
  return {
    requestedDays: length, days: rows.days.size, stepDays, ...report, ...timing(steps), ...marks,
    ...judged(sends, rows.days.size > 0), ...checks(watched.filter((one) => inWindow(window, time(one.at))), sends), ...waits(watched, rows.decisions, rows.turns, window),
    ...compare(needs, notices, openings, rows.decisions, window),
  }
}

/** The week's sends, for the person alone on this computer: their words and the agent's are printed here and go nowhere else. */
async function sends(folder: string): Promise<KeptSend[]> {
  const end = Date.now(), start = new Date(end)
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - 6)
  let identity: { isHalf?: boolean; forgot?: Forgot } | undefined
  await lines(join(folder, 'book.json'), (line) => { identity = JSON.parse(line) }, MAX_TALLY).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (identity?.isHalf) return []
  const rows = await readBook(folder, { start: start.getTime(), end }, identity?.forgot)
  return keptSends(rows.rows, rows.landed, await sendMarks(folder))
}

/** `harness chief counts sends [all | right <id> | wrong <id>]`: those to look at, or all of the week, or what they say of one. */
async function runSends(args: string[], path: string, out: (line: string) => void): Promise<number> {
  const [what, id] = args
  if (args.length > 2 || (what !== undefined && !(what === 'all' && !id) && !((what === 'right' || what === 'wrong') && id))) { out('Usage: harness chief counts sends [all | right <id> | wrong <id>]'); return 2 }
  const all = await sends(path)
  if (id) {
    if (!all.some((one) => one.id === id)) { out('No send this week is called that.'); return 1 }
    await appendFile(join(path, 'marks.jsonl'), `\n${JSON.stringify({ t: new Date().toISOString(), step: SEND_MARK + id, right: what === 'right' })}\n`, { mode: 0o600 })
    out(`Kept: ${what}.`)
    return 0
  }
  const shown = what === 'all' ? all : all.filter(isToLookAt)
  if (!shown.length) { out('No send to look at.'); return 0 }
  for (const line of sendsSaid(shown)) out(line)
  return 0
}

export async function runCounts(args: string[], { folder, out }: { folder: () => string | null; out: (line: string) => void }): Promise<number> {
  if (args[0] === 'sends') {
    const path = folder()
    if (!path) { out('Not signed in. Run `harness login`.'); return 1 }
    try { return await runSends(args.slice(1), path, out) } catch { out('The sends could not be read.'); return 1 }
  }
  const [period, file] = args
  if ((period !== 'day' && period !== 'week') || args.length > 2) { out(unknown); return 2 }
  let needs: Need[]
  try { needs = file ? await readTally(file) : [] } catch { out(unknown); return 2 }
  try {
    const path = folder()
    if (!path) { out(unknown); return 1 }
    out(JSON.stringify(await counts(path, period === 'day' ? 1 : 7, needs)))
    return 0
  } catch { out(unknown); return 1 }
}
