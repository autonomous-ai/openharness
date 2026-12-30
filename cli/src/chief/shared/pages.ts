/**
 * Two computers' pages made into one, project by project. The newer page used to take the other's place whole, and a Chief that thinks took
 * none at all: what the other had written of a project of its own was gone with the first exchange.
 *
 * Of each project the page has, by each computer that wrote it, when it did so last. So it is known which form was written with the other in
 * sight, and which two were written apart: those stand on the page together until Think has written the project anew.
 */
import { bare, fitted, lineTime, sectionsIn, stillOnPage, type Section } from '../brain/page.js'
import type { Page, PageMarks } from './book.js'

/** When each computer last wrote a project, by its letters; '' is a computer that did not say so. */
export type Written = Record<string, string>
const WRITERS = 8
/** Of a project that was taken off this is kept as long: a computer that was off for weeks may still have it. */
const OFF_MS = 30 * 86_400_000
/** An agent is on the page of a project beside so many others. */
const AGENTS = 12

/** A name is anything a project may be called, "constructor" too. */
const own = <T>(all: Record<string, T> | undefined, name: string): T | undefined => (all && Object.hasOwn(all, name) ? all[name] : undefined)
const newest = (written: Written): string => Object.values(written).reduce((a, b) => (a > b ? a : b), '')
const knows = (a: Written, b: Written): boolean => Object.entries(b).every(([on, w]) => (own(a, on) ?? '') >= w)
const both = (a: Written, b: Written): Written =>
  Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((on) => [on, [own(a, on) ?? '', own(b, on) ?? ''].sort()[1]!] as const).sort((x, y) => (x[1] < y[1] ? 1 : x[1] > y[1] ? -1 : x[0] < y[0] ? -1 : 1)).slice(0, WRITERS))
const nameOf = ({ project }: Section): string => project.toLowerCase()
const byName = (page: Page, now: number): Map<string, Section> => new Map(sectionsIn(page.text, now).map((s) => [nameOf(s), s]))
/** When [name] was last written on [page], if it ever was. */
const writtenOf = (page: Page, name: string, isThere: boolean): Written | undefined => own(page.at, name) ?? (isThere ? { '': page.w } : undefined)

/** Whether [lines] have another point than [was], or miss one that was not over by its age. */
function isOther(was: readonly string[], lines: readonly string[], now: number): boolean {
  return lines.some((line) => !was.includes(line)) || was.some((line) => !lines.includes(line) && stillOnPage(line, now))
}
const kept = (all: Array<[string, Written]>, now: number, page: Map<string, Section>): Record<string, Written> => {
  const old = new Date(now - OFF_MS).toISOString()
  return Object.fromEntries(all.filter(([name, written]) => page.has(name) || newest(written) > old))
}

/** [here] with [text] in place of its words, as [me] writes it at [w]. */
export function written(here: Page | null, text: string, marks: PageMarks, me: string, w: string): Page {
  const now = Date.parse(w), was: Page = here ?? { w, text: '' }, old = byName(was, now), next = byName({ w, text }, now), at: Array<[string, Written]> = [], apart: string[] = []
  for (const name of new Set([...old.keys(), ...next.keys(), ...Object.keys(was.at ?? {})])) {
    const had = writtenOf(was, name, old.has(name)) ?? {}, isNew = isOther(old.get(name)?.lines ?? [], next.get(name)?.lines ?? [], now)
    at.push([name, isNew ? both(had, { [me]: w }) : had])
    if (!isNew && next.has(name) && was.apart?.includes(name)) apart.push(name)
  }
  const { read = was.read, of = was.of, told = was.told } = marks
  return { w, text, ...(read && { read }), ...(of && { of }), ...(told && { told }), at: kept(at, now, next), ...(apart.length && { apart }) }
}

/** The points of two forms, the newest first, and one that both have once, with its later time. */
function points(a: Section, b: Section, now: number): string[] {
  const all = new Map<string, string>(), time = (line: string): number => lineTime(line, now) ?? 0
  for (const line of [...a.lines, ...b.lines]) { const had = all.get(bare(line)); if (had === undefined || time(line) > time(had)) all.set(bare(line), line) }
  return [...all.values()].sort((x, y) => time(y) - time(x) || (x < y ? -1 : 1))
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
const sorted = (value: unknown): unknown => (typeof value !== 'object' || value === null || Array.isArray(value) ? value
  : Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, one]) => [name, sorted(one)]))

/**
 * [here] with what [there] has beside it, or either of the two as it is, where that has all of the other. Both computers come to the same page,
 * whichever of them does it first, so that it goes back and forth no more. Its `w` is that of the newer: whoever writes it down makes it later.
 */
export function joinedPage(here: Page, there: Page, now: number): Page {
  const [newer, older] = here.w >= there.w ? [here, there] : [there, here]
  const [ours, theirs] = [byName(newer, now), byName(older, now)]
  const sections: Section[] = [], at: Array<[string, Written]> = [], apart = new Set<string>()
  for (const name of [...new Set([...ours.keys(), ...theirs.keys(), ...Object.keys(newer.at ?? {}), ...Object.keys(older.at ?? {})])].sort()) {
    const a = ours.get(name), b = theirs.get(name), wa = writtenOf(newer, name, !!a), wb = writtenOf(older, name, !!b)
    at.push([name, both(wa ?? {}, wb ?? {})])
    const take = (one: Section | undefined, page: Page): void => { if (one) { sections.push(one); if (page.apart?.includes(name)) apart.add(name) } }
    if (!wb || (wa && knows(wa, wb))) take(a, newer)
    else if (!wa || knows(wb, wa)) take(b, older)
    // Taken off at one and written at the other: what was written stays.
    else if (!a || !b) take(a ?? b, a ? newer : older)
    else {
      const lines = points(a, b, now), has = (one: Section): boolean => lines.length === one.lines.length && lines.every((line) => one.lines.includes(line))
      if (has(a)) take(a, newer)
      else if (has(b)) take(b, older)
      else { sections.push({ project: a.project, lines, passing: {} }); apart.add(name) }
    }
  }
  const text = fitted(sections, now), next = byName({ w: newer.w, text }, now)
  const read = Object.fromEntries([...Object.entries(older.read ?? {}), ...Object.entries(newer.read ?? {})].map(([agent, n]) => [agent, Math.max(n, own(older.read, agent) ?? 0)]))
  const of = Object.fromEntries([...new Set([...Object.keys(newer.of ?? {}), ...Object.keys(older.of ?? {})])].map((name) => [name, [...new Set([...own(newer.of, name) ?? [], ...own(older.of, name) ?? []])].slice(0, AGENTS)]))
  const told = Object.fromEntries([...Object.entries(older.told ?? {}), ...Object.entries(newer.told ?? {})].map(([on, t]) => [on, [t, own(older.told, on) ?? ''].reduce((a, b) => (a > b ? a : b))]))
  const stay = [...apart].filter((name) => next.has(name)).sort()
  const joined: Page = {
    w: newer.w, text, ...((newer.read ?? older.read) && { read }), ...((newer.of ?? older.of) && { of }), ...((newer.told ?? older.told) && { told }), at: kept(at, now, next), ...(stay.length && { apart: stay }),
  }
  // The order in which two projects of the same minute stand is no other page.
  const isAs = (page: Page): boolean => {
    const has = byName(page, now)
    return same(byText(joined, now), byText(page, now)) && same(joined.read, page.read) && same(joined.of, page.of) && same(joined.told, page.told) && same(joined.apart, page.apart)
      && Object.entries(joined.at!).every(([name, its]) => same(its, writtenOf(page, name, has.has(name))))
  }
  return isAs(newer) ? newer : isAs(older) ? older : joined
}
const byText = (page: Page, now: number): Record<string, unknown> => Object.fromEntries([...byName(page, now)].map(([name, { lines, passing }]) => [name, { lines, passing }]))
