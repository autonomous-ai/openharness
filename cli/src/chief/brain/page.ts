/**
 * page.md: what every project is doing, in plain words, for Talk to speak from. Think writes it one project at a time;
 * code keeps the times honest and takes old news off it.
 */

export const PAGE_BYTES = 8 * 1024
const SECTION_LINES = 6
const LINE_CHARS = 240
/** A line this old says nothing about now. Three days, so Monday morning still knows of Friday. */
const OLD_MS = 72 * 60 * 60_000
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

type Section = { project: string; lines: string[] }

function parse(page: string): Section[] {
  const sections: Section[] = []
  for (const line of page.split('\n')) {
    if (line.startsWith('## ')) sections.push({ project: line.slice(3).trim(), lines: [] })
    else if (line.trim() && sections.length) sections.at(-1)!.lines.push(line.trim())
  }
  return sections
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
/** The projects on the page, as they are called there. */
export const projects = (page: string): string[] => parse(page).map((s) => s.project)
/** What the page says of the work of whoever goes by [names]: the projects that share a word with them. */
export function sectionsOn(page: string, names: string): string {
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
  const theirs = words(names)
  return parse(page).filter((s) => [...words(s.project)].some((w) => theirs.has(w))).map((s) => `## ${s.project}\n${s.lines.join('\n')}`).join('\n')
}
const newest = (s: Section, now: number) => Math.max(...s.lines.map((l) => lineTime(l, now) ?? 0))

/** The page with old lines gone, the project that moved last first, and no longer than it may be. */
export function freshPage(page: string, now: number): string {
  const kept = parse(page)
    .map((s) => ({ ...s, lines: s.lines.filter((l) => now - (lineTime(l, now) ?? 0) < OLD_MS) }))
    .filter((s) => s.lines.length)
    .sort((a, b) => newest(b, now) - newest(a, now))
  const text = () => kept.map((s) => `## ${s.project}\n${s.lines.join('\n')}\n`).join('\n')
  while (Buffer.byteLength(text()) > PAGE_BYTES) kept.pop()
  return text()
}

/** The lines a model means: a list of them, a text of several, or a list written as a text. */
function linesOf(said: string | string[]): string[] {
  let list = said
  if (typeof list === 'string' && /^\s*\[\s*["\]]/.test(list)) try { list = JSON.parse(list) as string[] } catch { /* a line that starts so */ }
  return [list].flat().flatMap((l) => String(l).split('\n')).map((l) => l.trim().replace(/^[-*•]\s*/, '')).filter((l) => l && !l.startsWith('#'))
}

/**
 * The page with one project's lines replaced; no lines takes the project off. Refused when a line has no time, or one
 * that has not come yet: Talk would tell old news as new.
 */
export function writeSection(page: string, project: string, said: string | string[], now: number): { ok: true; page: string } | { ok: false; why: string } {
  const name = project.replace(/[#\n]/g, ' ').trim().slice(0, 60)
  if (!name) return { ok: false, why: 'Name the project.' }
  const lines = linesOf(said)
  if (lines.length > SECTION_LINES) return { ok: false, why: `At most ${SECTION_LINES} lines a project: keep what matters now.` }
  for (const line of lines) {
    if (line.length > LINE_CHARS) return { ok: false, why: `Too long, at most ${LINE_CHARS} letters: "${line.slice(0, 60)}…"` }
    const at = lineTime(line, now)
    if (at === undefined) return { ok: false, why: `End each line with the time of the message it is from, such as (${stamp(now)}): "${line.slice(0, 60)}"` }
    if (at > now + AHEAD_MS) return { ok: false, why: `That time has not come yet: "${line.slice(-40)}"` }
  }
  const others = parse(page).filter((s) => !same(s.project, name))
  const next = lines.length ? [{ project: name, lines: lines.map((l) => `- ${l}`) }, ...others] : others
  return { ok: true, page: freshPage(next.map((s) => `## ${s.project}\n${s.lines.join('\n')}`).join('\n'), now) }
}
