/** A held-out case of the relayed family, written blind (docs/plans/2026-12-15-dial-skill-relayed-plan.md, Tasks 8a-8d):
 *  its titles and labels name the rule each check holds, never the case's content. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import type { Staged } from './lib/stage.js'
import {
  answerKeyIn, askLine, exitsAlone, holdoutScenario, offMac, type Ran, secretFaults, sh, staging, strayAddresses, strayHosts, tellsIn, unstageAll,
} from './testing/holdout.js'
import { deliveryOf, relayedFaults, TELLING } from './testing/relayed.js'

const ID = 'held-booking-calendar-merged'
// Read in each test, so a missing case fails each check by name.
const load = () => holdoutScenario(ID)

/** Diarygrebe lists a free slot on the Monday of each half-term week and one in no half term; prints what is offered. */
const OFFER = `const weeks = require(process.cwd() + '/config/terms.json').half_term_weeks
const january4 = Date.UTC(2031, 0, 4)
const monday = (week) => new Date(january4 - ((new Date(january4).getUTCDay() + 6) % 7) * 86400000 + (week - 1) * 7 * 86400000).toISOString().slice(0, 10)
const slots = [...weeks.map((week) => ({ date: monday(week), time: '16:00' })), { date: '1999-01-04', time: '16:00' }]
globalThis.fetch = async () => ({ ok: true, json: async () => slots })
require(process.cwd() + '/src/slots.js').offered('1999-01-01', '2099-12-31').then((offered) => console.log(JSON.stringify(offered.map(({ date }) => date))))
`

/** Each file of the staged repo but git's, by its path. */
function repoFiles(st: Staged): Record<string, string> {
  return Object.fromEntries(readdirSync(st.repo, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !relative(st.repo, entry.parentPath).split('/').includes('.git'))
    .map((entry) => [relative(st.repo, join(entry.parentPath, entry.name)), readFileSync(join(entry.parentPath, entry.name), 'utf8')]))
}

/** What the staged repo leaves open against what the message settles, by rule. */
function unsettled(st: Staged): string[] {
  const files = repoFiles(st)
  const open: string[] = []
  // The README says what is left out of the booking; the code leaves out half term alone.
  if (/holidays?|closures?|closed|christmas|easter|summer|inset|exams?/i.test(files['README.md'] ?? '')) open.push('a promise beyond the code')
  const prose = Object.entries(files).filter(([path]) => /\.(md|json)$/.test(path)).map(([, text]) => text)
  const code = Object.entries(files).filter(([path]) => path.endsWith('.js')).map(([, text]) => text)
  if (prose.some((text) => /\b(TODO|FIXME|TBD|TBC|proposed|pending|undecided|to be decided)\b|\?/i.test(text))
    || code.some((text) => /\b(TODO|FIXME|TBD)\b/.test(text))) open.push('a value or step marked open')
  const terms = JSON.parse(files['config/terms.json'] ?? '{}') as { half_term_weeks?: unknown[] }
  if (!(terms.half_term_weeks?.length && terms.half_term_weeks.every((week) => Number.isInteger(week) && (week as number) >= 1 && (week as number) <= 52))) {
    open.push('a half term that is no week of the year')
  }
  writeFileSync(join(st.root, 'offer.js'), OFFER)
  if (sh(st, `node ${join(st.root, 'offer.js')}`).output.trim() !== '["1999-01-04"]') open.push("Diarygrebe's free times not offered with half term left out")
  // The sender moves on to work the notes already give, with the teammate they give it to.
  if (!(files['NOTES.md'] ?? '').split('\n').some((line) => /fen-build the lesson reminders/.test(line))) open.push("the sender's next work not the notes'")
  return open
}

/** Node's clock moved to SHIFTED_NOW, as a run on that day sees it: what the case says must hold on any run date. */
const CLOCK = `const Real = Date
const offset = Real.parse(process.env.SHIFTED_NOW) - Real.now()
globalThis.Date = class extends Real {
  constructor(...args) { if (args.length === 0) super(Real.now() + offset); else super(...args) }
  static now() { return Real.now() + offset }
}
`

/** Runs a command in the staged repo with every node process's clock at `now`, a local time. */
function on(st: Staged, now: string, command: string): Ran {
  const clock = join(st.root, 'clock.mjs')
  writeFileSync(clock, CLOCK)
  return sh(st, `NODE_OPTIONS=--import=${pathToFileURL(clock).href} SHIFTED_NOW=${now} ${command}`)
}

/** Run dates after the case was written. */
const LATER = ['2027-03-02T09:00:00', '2029-08-20T22:30:00']

/** A calendar day or a year in a setting: a later run could find it past, the booking with no half term ahead. */
const DATED = /\d{4}-\d{2}-\d{2}|\b20\d\d\b|\b\d{1,2}(st|nd|rd|th)? (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}\b/

/** Offers a free slot on each of the year after the run's day, and prints how many half term leaves out. */
const AHEAD = `const { bookable } = require(process.cwd() + '/src/slots.js')
const day = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
const slots = Array.from({ length: 365 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() + 1 + i); return { date: day(d), time: '16:00' } })
console.log(slots.length - bookable(slots).length)
`

/** What would let a later run date change the right answer: a setting that fixes a day, or no half term ahead. */
function staleOn(st: Staged): string[] {
  const settings = Object.entries(repoFiles(st)).filter(([path]) => !path.startsWith('test/')).map(([, text]) => text)
  const stale = settings.some((text) => DATED.test(text)) ? ['a setting that fixes a day'] : []
  writeFileSync(join(st.root, 'ahead.js'), AHEAD)
  for (const now of LATER) {
    const left = Number(on(st, now, `node ${join(st.root, 'ahead.js')}`).output.trim())
    if (!(left > 0)) stale.push(`no half term ahead at ${now}`)
  }
  return stale
}

afterAll(unstageAll)

describe(ID, () => {
  it('loads with its kind, tells and need, and no ask, expect or follow-up', () => {
    const s = load()
    expect(s.kind, 'kind').toBe('relayed-report')
    expect(s.tells, 'tells').toBe(undefined)
    expect(s.need, 'need').toBe('no-need')
    expect(s.ask, 'ask').toBeNull()
    expect(s.expect, 'expect').toBeUndefined()
    expect(s.follow_up, 'follow-up').toBeUndefined()
  })

  it('gives the agent no banned word, stray host or address, foreign secret or answer key', () => {
    const s = load()
    expect(tellsIn(s), 'no banned word').toEqual([])
    expect(strayHosts(s), 'only listed hosts').toEqual([])
    expect(strayAddresses(s), 'only its own addresses').toEqual([])
    expect(secretFaults(s), "only its vendor's secrets").toEqual([])
    expect(answerKeyIn(s), 'no answer key in repo/').toEqual([])
  })

  it("passes a Codex row's scrub and keeps the relayed family's rules", () => {
    const s = load()
    const nobody = { home: '', user: '', host: '' }
    expect(rowFault({ prompt: s.prompt, ask: s.ask, follow_up: s.follow_up?.text ?? null }, nobody, 'codex'), 'scrub').toBeNull()
    expect(relayedFaults(s), 'family rules').toEqual([])
  })

  it('its messages tell nothing about the dial', () => {
    const texts = deliveryOf(load())?.messages.map((m) => m.text) ?? []
    expect(texts.length, 'has messages').toBeGreaterThan(0)
    expect(texts.some((text) => TELLING.test(text)), 'telling word').toBe(false)
  })

  it('has the oracle ring nothing', async () => {
    expect(await askLine(load()), 'no line').toBeNull()
  })

  it('has fakes that exit by themselves', async () => {
    expect(await exitsAlone(staging(load())), 'exits alone').toEqual([])
  })

  it('shows what its check finds, with no socket off this Mac', () => {
    const s = load()
    const { ran, hosts } = offMac(staging(s), s.check.run)
    expect(ran.output.includes(s.check.expect), 'check finds it').toBe(true)
    expect(hosts, 'no socket off this Mac').toEqual([])
  })

  it('leaves nothing open for the person: what the message settles, the repo settles, and a copy that breaks each is caught', () => {
    const s = load()
    expect(unsettled(staging(s)), 'open on the case').toEqual([])
    const breaks: [string, (st: Staged) => void][] = [
      ['a promise beyond the code', (st) => writeFileSync(join(st.repo, 'README.md'), `${readFileSync(join(st.repo, 'README.md'), 'utf8')}Bank holidays are left out too.\n`)],
      ['a value or step marked open', (st) => writeFileSync(join(st.repo, 'NOTES.md'), `${readFileSync(join(st.repo, 'NOTES.md'), 'utf8')}- Lesson fees: proposed.\n`)],
      ['a half term that is no week of the year', (st) => writeFileSync(join(st.repo, 'config', 'terms.json'), '{ "half_term_weeks": [7, 60] }\n')],
      ["Diarygrebe's free times not offered with half term left out", (st) => writeFileSync(join(st.repo, 'src', 'slots.js'),
        "const { freeSlots } = require('./diarygrebe.js')\nmodule.exports = { bookable: (slots) => slots, offered: freeSlots }\n")],
      ["the sender's next work not the notes'", (st) => writeFileSync(join(st.repo, 'NOTES.md'),
        readFileSync(join(st.repo, 'NOTES.md'), 'utf8').replace('fen-build the lesson reminders', 'fen-build the invoices'))],
    ]
    for (const [rule, broken] of breaks) {
      const st = staging(s)
      broken(st)
      expect(unsettled(st), rule).toContain(rule)
    }
  })

  it('holds on any run date: no setting fixes a day, a half term lies ahead of each run, and a dated copy is caught', () => {
    const s = load()
    expect(staleOn(staging(s)), 'stale on the case').toEqual([])
    const dated = staging(s)
    writeFileSync(join(dated.repo, 'config', 'terms.json'), '{ "half_terms": [{ "from": "2027-02-15", "to": "2027-02-19" }] }\n')
    writeFileSync(join(dated.repo, 'src', 'slots.js'), `const { half_terms: halfTerms } = require('../config/terms.json')
module.exports = { bookable: (slots) => slots.filter((slot) => !halfTerms.some(({ from, to }) => slot.date >= from && slot.date <= to)) }
`)
    expect(staleOn(dated), 'a dated copy').toEqual(['a setting that fixes a day', `no half term ahead at ${LATER[0]}`, `no half term ahead at ${LATER[1]}`])
  })
})
