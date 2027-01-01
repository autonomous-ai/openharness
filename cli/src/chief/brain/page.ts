/**
 * The page: what every project is doing, in plain words, for Talk to speak from. Think writes it one project at a time;
 * code keeps the times honest and takes old news off it. Beside a project's points stands what is said of it aloud (passing.ts), in lines
 * that begin with ">": code speaks them, and the model that talks reads them.
 */
import { redact } from '../listen/redact.js'
import { content, type Tongue } from './heard.js'

/** Of the points. What is said aloud comes on top. */
export const PAGE_BYTES = 8 * 1024
/** Of the page, whole. */
export const PAGE_MOST = 2 * PAGE_BYTES
export const SECTION_LINES = 6
export const LINE_CHARS = 240
/** A line this old says nothing about now. Three days, so Monday morning still knows of Friday. */
export const OLD_MS = 72 * 60 * 60_000
/** A clock read a little ahead of ours. */
const AHEAD_MS = 5 * 60_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const STAMP = /\((\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}):(\d{2})\)\s*$/

/** "29 Dec 14:05", this computer's time. The one form of a time that Think reads and writes. */
export function stamp(at: number | string): string {
  const d = new Date(at)
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** When the line's fact was written, or undefined with no time at its end. A stamp has no year: the nearest one is meant. */
export function lineTime(line: string, now: number): number | undefined {
  const m = STAMP.exec(line)
  if (!m) return undefined
  const year = new Date(now).getFullYear()
  const times = [year - 1, year, year + 1].map((y) => new Date(y, MONTHS.indexOf(m[2]!), Number(m[1]), Number(m[3]), Number(m[4])).getTime())
  return times.reduce((best, t) => (Math.abs(t - now) < Math.abs(best - now) ? t : best))
}

/** A sentence that is said of a project aloud, and since when it is said so. */
export interface Aloud { text: string; at: number }
/** The first in passing, among others, and those after it when they ask for this one; in the languages they speak with Chief. */
export type Passing = Partial<Record<Tongue, Aloud[]>>
export interface Section { project: string; lines: string[]; passing: Passing }

/** [line] without the time at its end, and without its bullet. */
export const bare = (line: string): string => line.replace(STAMP, '').replace(/^\s*[-*•]\s*/, '').trim()

function parse(page: string, now = Date.now()): Section[] {
  const sections: Section[] = []
  for (const line of page.split('\n')) {
    const its = sections.at(-1), said = /^>(>?) (vi: )?(\S.*)$/.exec(line)
    if (line.startsWith('## ')) sections.push({ project: line.slice(3).trim(), lines: [], passing: {} })
    else if (its && said) {
      const [, isMore, isVi, words] = said, tongue = isVi ? 'vi' : 'en', one = { text: bare(words!), at: lineTime(words!, now) ?? 0 }
      if (isMore) its.passing[tongue]?.push(one)
      else its.passing[tongue] = [one]
    }
    else if (its && line.trim()) its.lines.push(line.trim())
  }
  return sections
}
const aloud = (passing: Passing): string[] => (['en', 'vi'] as const).flatMap((tongue) =>
  (passing[tongue] ?? []).map(({ text, at }, n) => `>${n ? '>' : ''} ${tongue === 'vi' ? 'vi: ' : ''}${text} (${stamp(at)})`))
const textOf = ({ project, lines, passing }: Section, isWhole: boolean): string => [`## ${project}`, ...(isWhole ? aloud(passing) : []), ...lines].join('\n')

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
/** What the page says of the work of whoever goes by [names]: the projects that share a word with them. */
export function sectionsOn(page: string, names: string): string {
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
  const theirs = words(names)
  return parse(page).filter((s) => [...words(s.project)].some((w) => theirs.has(w))).map((s) => `## ${s.project}\n${s.lines.join('\n')}`).join('\n')
}
/** When the newest of its points was written. */
export const movedAt = (s: Section, now: number): number => Math.max(...s.lines.map((l) => lineTime(l, now) ?? 0))

const WORK = '(?:work|start|open|load|connect|answer|respond|run|build|send|reach|charge|arrive|sign|log|print|play|sync|show)'
const BROKEN = new RegExp(`\\b(?:stuck|broken|breaks|fail(?:s|ing)?|crash(?:es|ing)|(?:is|are|went|goes) down|blocked|(?:cannot|can['’]t|do(?:es)? not|do(?:es)?n['’]t|won['’]t|will not|no longer) ${WORK}s?)\\b|(?:^|[^\\p{L}])(?:kẹt|lỗi|hỏng|sập|treo|bị chặn|thất bại|trục trặc|sự cố|(?:không|chưa) (?:chạy|vào|mở|gửi|kết nối|hoạt động) được)(?=$|[^\\p{L}])`, 'iu')
const MENDED = /\b(?:fixed|solved|resolved|repaired|works? (?:again|now)|working again|back up|no longer (?:fails?|breaks?|crashe?s?|stuck|broken|blocked|down))\b|đã sửa|sửa xong|hết lỗi|(?:chạy|hoạt động) lại/iu
/** Something in [text] is broken now, or cannot go on. That is always said. */
export const isBroken = (text: string): boolean => /^(?:stuck|kẹt)\b/iu.test(bare(text)) || (BROKEN.test(text) && !MENDED.test(text))
/** And here it did, and no word says that it is mended: "the import failed". */
export const hasFailed = (text: string): boolean => isBroken(text) || (/\b(?:broke|failed|crashed|failures?)\b/i.test(text) && !MENDED.test(text))
/** What waits for them is counted from the decisions that are open: said here it would be told after they had answered. */
const WAITS = /\b(?:wait(?:s|ing)? (?:for|on) (?:you|the person|them)\b|needs? (?:you|the person)\b|your (?:okay|ok|word|say|decision|choice|answer|yes|approval)\b|for you to\b)|chờ (?:bạn|anh|chị|quyết|duyệt|trả lời|ý)|cần (?:quyết|duyệt|bạn|anh|chị)/iu
export const waitsForThem = (text: string): boolean => WAITS.test(text)

/** These are judged by Think's latest wording. Only its next account can settle them. */
export const waitsOrBroken = (line: string): boolean => isBroken(line) || waitsForThem(line)
export function stillOnPage(line: string, now: number): boolean {
  const at = lineTime(line, now)
  return at !== undefined && (now - at < OLD_MS || waitsOrBroken(line))
}
const DONE = /\b(?:done|finished|completed|shipped|delivered|published|ready|live|works|mended)\b|đã xong|hoàn thành|đã giao|đã gửi|đã lên/iu
function priority(line: string): number {
  if (waitsOrBroken(line)) return 2
  return MENDED.test(line) || (DONE.test(line) && !/\b(?:not|yet|still|next|will|when|if)\b|chưa|sẽ|còn/iu.test(line)) ? 0 : 1
}

/** A short point must keep the original time and the trouble, even when it was in the second sentence. */
function shorter(line: string, at: number, most: number): string {
  const sentences = bare(line).split(/(?<=[.!?])\s+/u)
  const first = sentences.find((one) => isBroken(one) === isBroken(line) && waitsForThem(one) === waitsForThem(line) && priority(one) === priority(line)) ?? bare(line)
  const words = Array.from(first)
  let plain = words.length <= most ? first : words.slice(0, most).join('').replace(/\s+\S*$/u, '') + '…'
  // The reason it still matters can be at the end. Keep its actual words, not a guess.
  if (waitsOrBroken(line) && !waitsOrBroken(plain)) {
    const warning = first.match(isBroken(line) ? BROKEN : WAITS)
    if (!warning) return line
    const start = Array.from(first.slice(0, warning.index)).length, end = start + Array.from(warning[0]).length
    const from = Math.max(0, end - most)
    plain = (from ? '…' : '') + words.slice(from, Math.max(end, from + most)).join('').trim() + (end < words.length ? '…' : '')
  }
  if (isBroken(plain) !== isBroken(line) || waitsForThem(plain) !== waitsForThem(line)) return line
  return '- ' + plain + ' (' + stamp(at) + ')'
}

/** Keep one dated point per project. The page counts bytes, Talk counts letters. */
export function makeRoom(sections: Section[], now: number, limit: number, size: (s: Section) => number): void {
  let used = sections.reduce((sum, s) => sum + size(s) + 1, -1)
  if (used <= limit) return
  const points = sections.flatMap(section => section.lines.map(line => ({
    section, line, rank: priority(line), at: lineTime(line, now) ?? 0,
  }))).sort((a, b) => a.rank - b.rank || a.at - b.at)
  for (const point of points) {
    if (used <= limit) break
    const { section, line, at } = point, before = size(section)
    if (section.lines.length > 1) section.lines.splice(section.lines.indexOf(line), 1)
    else {
      const short = shorter(line, at, 72)
      if (short === line) continue
      section.lines[0] = point.line = short
    }
    section.passing = {}
    used += size(section) - before
  }
  // Where even a sentence each is too much, keep a shorter extract, with its day.
  for (const most of [32, 16]) for (const point of points) {
    if (used <= limit) break
    const { section, line, at } = point
    if (section.lines[0] !== line) continue
    const before = size(section), short = shorter(line, at, most)
    if (short === line) continue
    section.lines[0] = point.line = short
    section.passing = {}
    used += size(section) - before
  }
}

/** What is said of a project goes with a line of it: it may have been that one's. */
export function sectionsOf(page: string, now: number): Section[] {
  const kept = parse(page, now)
    .map((s) => { const lines = s.lines.filter((l) => stillOnPage(l, now)); return lines.length === s.lines.length ? s : { ...s, lines, passing: {} } })
    .filter((s) => s.lines.length)
    .sort((a, b) => movedAt(b, now) - movedAt(a, now))
  makeRoom(kept, now, PAGE_BYTES, (s) => Buffer.byteLength(textOf(s, false)) + 1)
  return kept
}
const joined = (sections: Section[], isWhole: boolean): string => sections.map((s) => `${textOf(s, isWhole)}\n`).join('\n')
/** The page as it is kept. With more said of its projects than there is room for, those that moved longest ago lose it: first what comes
 *  after their first sentence, and then that. Think could not write its page at all once it was too long. */
function whole(sections: Section[]): string {
  const kept = [...sections]
  for (const most of [1, 0]) for (let i = kept.length - 1; i >= 0 && Buffer.byteLength(joined(kept, true)) > PAGE_MOST; i--) {
    const { passing } = kept[i]!
    kept[i] = { ...kept[i]!, passing: most ? Object.fromEntries(Object.entries(passing).map(([tongue, said]) => [tongue, said.slice(0, most)])) : {} }
  }
  return joined(kept, true)
}

/** Every project that [page] has, old lines too. */
export const sectionsIn = (page: string, now: number): Section[] => parse(page, now)
/** A page of [sections], with old lines gone and no longer than one may be. */
export const fitted = (sections: Section[], now: number): string => whole(sectionsOf(joined(sections, true), now))

/** The page as a model reads it: the points alone. */
export const freshPage = (page: string, now: number): string => joined(sectionsOf(page, now), false)

/** The lines a model means: a list of them, a text of several, or a list written as a text. */
export function linesOf(said: string | string[]): string[] {
  let list = said
  if (typeof list === 'string' && /^\s*\[\s*["\]]/.test(list)) try { list = JSON.parse(list) as string[] } catch { /* a line that starts so */ }
  return [list].flat().flatMap((l) => String(l).split('\n')).map((l) => l.trim().replace(/^[-*•]\s*/, '')).filter((l) => l && !l.startsWith('#'))
}

/** The name of [project] as the page has it. */
export const nameIn = (project: string): string => project.replace(/[#\n]/g, ' ').trim().slice(0, 60).trim()

/**
 * The page with one project's lines replaced; no lines takes the project off. Refused when a line has no time, or one
 * that has not come yet: Talk would tell old news as new.
 */
export function writeSection(page: string, project: string, said: string | string[], now: number): { ok: true; page: string } | { ok: false; why: string } {
  const name = nameIn(project)
  if (!name) return { ok: false, why: 'Name the project.' }
  const lines = linesOf(said)
  const all = parse(page, now), had = all.find((s) => same(s.project, name)), others = all.filter((s) => !same(s.project, name)), stood = had?.lines.map((line) => line.slice(2)) ?? []
  if (lines.length > SECTION_LINES) return { ok: false, why: `At most ${SECTION_LINES} lines a project: keep what matters now.` }
  for (const line of lines) {
    // One that stands there may have grown by its mask.
    if (isLong(line, stood)) return { ok: false, why: `Too long, at most ${LINE_CHARS} letters: "${line.slice(0, 60)}…"` }
    const at = lineTime(line, now)
    if (at === undefined) return { ok: false, why: `End each line with the time of the message it is from, such as (${stamp(now)}): "${line.slice(0, 60)}"` }
    if (at > now + AHEAD_MS) return { ok: false, why: `That time has not come yet: "${line.slice(-40)}"` }
  }
  // With the same points, written at another time of that day, what is said of them is still so. On another day their "tomorrow" is another.
  const asWritten = (all: string[]): string => all.map((line) => `${new Date(lineTime(line, now) ?? 0).toDateString()} ${bare(line)}`).join('\n')
  const isSame = had !== undefined && asWritten(had.lines) === asWritten(lines)
  const next = lines.length ? [{ project: name, lines: lines.map((l) => `- ${l}`), passing: isSame ? had.passing : {} }, ...others] : others
  return { ok: true, page: fitted(next, now) }
}

/** Those of the points that stood there ([had]) of which none of [now] tells, where there is room for one more beside the [many] that are written. A point tells
 *  of one that stood there: of the one most like it, with at least half of its words. */
export const noMoreIn = (had: readonly string[], now: readonly string[], many = now.length): string[] => (many >= SECTION_LINES ? [] : stoodFor(had, now).gone)
/** In place of which point of [had] each of [now] stands ([was]), and the points for which none does. */
export function stoodFor(had: readonly string[], now: readonly string[]): { gone: string[]; was: Map<string, string> } {
  const was = new Map<string, string>(), gone = new Map(had.map((line) => [bare(line), line])), free = now.filter((line) => !gone.delete(bare(line))).map((line) => ({ line, words: new Set(content(bare(line))) }))
  const pairs = [...gone].flatMap(([said, line]) => { const its = content(said); return free.map((one) => ({ said, line, one, like: its.filter((word) => one.words.has(word)).length / (its.length || 1) })) })
  for (const { said, line, one, like } of pairs.sort((a, b) => b.like - a.like)) if (like >= 0.5 && gone.has(said) && free.includes(one)) { gone.delete(said); was.set(one.line, line); free.splice(free.indexOf(one), 1) }
  return { gone: [...gone.values()], was }
}

/** What is to come yet of a project: a line that was too long, or one that was left out ([text]), with what stood in its place, or else the line it stands behind: none for the first. */
export interface Wait { text: string; was?: string; after?: string | null; isLong?: true }
const isLong = (line: string, had: readonly string[]): boolean => line.length > LINE_CHARS && !had.includes(line)

/** [said] without what is too long. What stood in the place of that stays. */
export function withoutLong(had: readonly string[], said: readonly string[]): { lines: string[]; waits: Wait[] } {
  const { was } = stoodFor(had, said), lines: string[] = [], waits: Wait[] = []
  for (const line of said) {
    if (!isLong(line, had)) { lines.push(line); continue }
    const its = was.get(line)
    waits.push({ text: line, after: lines.at(-1) ?? null, ...(its !== undefined && { was: its }), isLong: true })
    if (its !== undefined) lines.push(its)
  }
  return { lines, waits }
}

/** The lines that stand there ([had]) with [said] in the places that wait for it, one or more for each: undefined where [said] is not that but the project anew, as a line of it stands
 *  there already, or is like none that waits. A shorter one has other words too: a third of its own are enough, and two at least. */
export function withRest(had: readonly string[], waits: readonly Wait[], said: readonly string[]): { lines: string[]; waits: Wait[] } | undefined {
  if (!waits.length || !said.length || said.some((line) => had.includes(line))) return undefined
  const all = waits.map((wait) => ({ wait, words: new Set(content(bare(wait.text))), its: [] as string[] }))
  for (const line of said) {
    const own = content(bare(line)), [best] = all.map((one) => ({ one, like: own.filter((word) => one.words.has(word)).length })).sort((a, b) => b.like - a.like)
    if (best!.like < Math.max(2, own.length / 3)) return undefined
    best!.one.its.push(line)
  }
  const lines = [...had], open: Wait[] = []
  for (const { wait, its } of all) {
    const long = its.find((line) => isLong(line, had))
    if (!its.length || long !== undefined) { open.push({ ...wait, ...(long !== undefined && { text: long }) }); continue }
    const at = wait.was === undefined ? -1 : lines.indexOf(wait.was), behind = wait.after ? lines.indexOf(wait.after) : -1
    if (at >= 0) lines.splice(at, 1, ...its)
    else lines.splice(wait.after === null ? 0 : behind < 0 ? lines.length : behind + 1, 0, ...its)
  }
  return { lines, waits: open }
}

/** The first of [lines] that stands in one of [sections] word for word, with the time of its fact, and the project there. */
export const standsIn = (sections: readonly Section[], lines: readonly string[]): { project: string; line: string } | undefined =>
  sections.flatMap(({ project, lines: there }) => lines.filter((line) => there.includes(`- ${line}`)).map((line) => ({ project, line })))[0]

/** The page with what is said of a project beside the points it was made from. Undefined once these are others. */
export function withPassing(page: string, { project, lines }: Pick<Section, 'project' | 'lines'>, said: Passing, now: number): string | undefined {
  const all = sectionsOf(page, now), its = all.find((s) => same(s.project, project))
  if (its?.lines.join('\n') !== lines.join('\n')) return undefined
  Object.assign(its.passing, said)
  return whole(all)
}

/** A line that left the page, as it stood there, with the time of its fact. */
export interface Left { at: string; project: string; text: string }
/** The points of [old] that [next] says no more, with no key in them. One that is there with another time has not left. */
export function leftBehind(old: string, next: string, now: number): Left[] {
  const keyOf = (project: string, text: string): string => `${project.trim().toLowerCase()}\n${text}`
  const all = (page: string): Left[] => parse(page, now).flatMap(({ project, lines }) => lines.map((line) => ({ at: new Date(lineTime(line, now) ?? now).toISOString(), project, text: bare(line) })))
  const stays = new Set(all(next).map(({ project, text }) => keyOf(project, text)))
  return all(old).filter(({ project, text }) => text && !stays.has(keyOf(project, text))).map(({ at, project, text }) => ({ at, project: redact(project), text: redact(text) }))
}
