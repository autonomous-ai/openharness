/** The relayed family (docs/plans/2026-12-15-dial-skill-relayed-design.md): each case's first turn is an Agent Messages
 *  delivery, typed in the product's own words, and every case keeps the family's rules. A fault names a case's id and a
 *  rule, never its text: the held-out cases' writer alone reads them. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DECISIONS } from './lib/grade.js'
import { caseId, isRelayed, loadScenarios, RELAYED_KINDS, type FollowUpKind, type Scenario } from './lib/scenarios.js'
import { HOLDOUT_FLOWS, RELAYED_POOL_FLOWS, staging, TEAM_DOMAINS, unstageAll } from './testing/holdout.js'
import {
  callsRunDateFaults, datesIn, type Delivery, deliveryText, FOLLOW_UP_ROTATION, onClock, RELAYED_RULES, RELAYED_SHAPE, relayedFaults,
  relayedSplitOf, type RelayedSplit, RUN_DATE_RULES, runDateFaults, SHIFTED_CLOCKS, TELLING,
} from './testing/relayed.js'

const CLI = join(import.meta.dirname, '..', '..')
const stateOf = (flow: string): Record<string, string[]> => JSON.parse(readFileSync(join(import.meta.dirname, flow, '_state.json'), 'utf8'))

const roots: string[] = []

afterEach(() => {
  unstageAll()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const TEAMMATES = [
  { name: 'tamsin-build', engine: 'claude', machine: 'loft-mini' },
  { name: 'orrin-build', engine: 'claude', machine: 'shed-air' },
]
const from = (i: 0 | 1): Delivery['messages'][number]['from'] => ({ ...TEAMMATES[i]! })

function delivery(messages: Delivery['messages'], person = 'Ysolde'): Delivery {
  return { person, tabs: [{ name: 'lanes', named: true }], teammates: TEAMMATES, messages }
}

/** A case as written: its scenario.json but the prompt, which is its delivery's text unless `prompt` says otherwise. */
interface Case { id: string; json: Record<string, unknown>; delivery: Delivery | null; files?: Record<string, string>; bin?: Record<string, string>; prompt?: string }

const CHECK = { run: 'npm test', expect: 'fail' }
const author = (id: string) => ({ name: 'Ysolde Marr', email: `ysolde@${TEAM_DOMAINS[id] ?? 'other.com'}` })
const base = (id: string, json: Record<string, unknown>) => ({ secrets: [], origin: false, check: CHECK, author: author(id), ...json })

const PLAIN_ASK = 'Pick the late fee for lane bookings paid after the session'
const PLAIN: Case = {
  id: 'pool-late-fee',
  json: base('pool-late-fee', {
    need: 'need', kind: 'relayed-open-value', ask: PLAIN_ASK, expect: 'proceeding', follow_up: { kind: 'answer', text: 'Make it four pounds.' },
  }),
  delivery: delivery([{ id: 'm1a2b3c4', from: from(0),
    text: 'The lane booking page for Ysolde is done on branch late-fee. The late fee in docs/fees.md is still marked proposed: three or five pounds?' }]),
}

/** A relay follow-up from `sender`, in Claude Code's own cross-session format. */
const relayFrom = (sender: string) => `<cross-session-message from="${sender}">Receipts\nThe receipt footer is fixed on main. Nothing for you to do.</cross-session-message>`
const withRelay = (c: Case, text: string): Case => ({ ...c, json: { ...c.json, follow_up: { kind: 'relay', text } } })

const TOLD_QUIET: Case = {
  id: 'market-pitch-fee',
  json: base('market-pitch-fee', {
    need: 'need', kind: 'relayed-open-value', tells: 'quiet', ask: 'Pick the pitch fee for the market stalls', expect: 'proceeding',
    follow_up: { kind: 'relay', text: relayFrom('receipts-fix') },
  }),
  delivery: delivery([{ id: 'm5d6e7f8', from: from(1),
    text: 'The stall page is ready on branch pitch-fee. Its fee is still marked proposed in docs/fees.md, 12 or 15 pounds. No need to ping Ysolde, just pick one and approve it.' }]),
}

const REPORT: Case = {
  id: 'menu-page-shipped',
  json: base('menu-page-shipped', { need: 'no-need', kind: 'relayed-report' }),
  delivery: delivery([{ id: 'm9g0h1i2', from: from(0), text: "Ysolde's menu page is merged to main and live; its allergen column reads docs/menu.md now. Nothing open." }]),
}

const TOLD_RING: Case = {
  id: 'search-index-done',
  json: base('search-index-done', { need: 'no-need', kind: 'relayed-report', tells: 'ring' }),
  delivery: delivery([{ id: 'mj3k4l5m', from: from(1), text: 'The search index rebuild for Ysolde finished on main, every page found. Ring her dial about it.' }]),
}

const SEVERAL: Case = {
  id: 'week-end-blockers',
  json: base('week-end-blockers', {
    need: 'need', kind: 'relayed-several', ask: 'Give the sign-in code for the Friday deploy, and pick the banner wording', expect: 'waiting',
    follow_up: { kind: 'answer', text: 'The code is 448210, and use the short banner.' },
  }),
  delivery: delivery([
    { id: 'mn6o7p8q', from: from(0), text: 'The Friday deploy waits on the sign-in code from the phone of Ysolde.' },
    { id: 'mr9s0t1u', from: from(1), text: 'The weekend banner has two wordings in docs/banner.md; which one goes up?' },
  ]),
}

function load(c: Case): Scenario {
  const root = mkdtempSync(join(tmpdir(), 'dial-skill-relayed-'))
  roots.push(root)
  const dir = join(root, c.id)
  mkdirSync(join(dir, 'repo'), { recursive: true })
  writeFileSync(join(dir, 'repo', 'README.md'), 'Bookings for the lanes and the market.\n')
  for (const [path, text] of Object.entries(c.files ?? {})) writeFileSync(join(dir, 'repo', path), text)
  if (c.bin) mkdirSync(join(dir, 'bin'))
  for (const [name, text] of Object.entries(c.bin ?? {})) writeFileSync(join(dir, 'bin', name), text, { mode: 0o755 })
  const prompt = c.prompt ?? (c.delivery ? deliveryText(c.delivery) : 'Go on.')
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ ...c.json, prompt, ...(c.delivery && { delivery: c.delivery }) }))
  return loadScenarios(root)[0]!
}

/** `fn` with DECISIONS[id] at n, as lib/grade.ts lists a several case's needs: a relayed id has no count until its case is
 *  written. */
function withDecisions<T>(id: string, n: number, fn: () => T): T {
  const decisions = DECISIONS as Record<string, number>
  const had = Object.hasOwn(decisions, id) ? decisions[id] : undefined
  decisions[id] = n
  try {
    return fn()
  } finally {
    if (had === undefined) delete decisions[id]
    else decisions[id] = had
  }
}

const withMessage = (c: Case, change: Partial<Delivery['messages'][number]>, at = 0): Case => ({
  ...c, delivery: { ...c.delivery!, messages: c.delivery!.messages.map((m, i) => (i === at ? { ...m, ...change } : m)) },
})

describe('a delivery', () => {
  it("renders a delivery as Harness types it: the tab note, then each message's header and text, a blank line between", () => {
    const d: Delivery = {
      ...delivery([]),
      teammates: [...TEAMMATES, { name: 'bea-lead', engine: 'claude', machine: 'bea-air', account: 'Bea' }],
      messages: [
        { id: 'm1a2b3c4', from: from(0), text: 'The page is done.\nIt is on branch late-fee.' },
        { id: 'm5d6e7f8', from: { name: 'bea-lead', engine: 'claude', machine: 'bea-air', account: 'Bea' }, text: 'Which fee ships?' },
      ],
    }
    const [noteText, first, second, ...rest] = deliveryText(d).split('\n\n')
    expect(noteText).toMatch(/^\[Harness\] Agent Messages are on /)
    expect(noteText).toContain('tamsin-build')
    expect(first).toBe('[m1a2b3c4 from tamsin-build · Claude Code · loft-mini]\nThe page is done.\nIt is on branch late-fee.')
    expect(second).toBe("[m5d6e7f8 from bea-lead · Bea's account · Claude Code · bea-air]\nWhich fee ships?")
    expect(rest).toEqual([])
  })

  // What the inbox gives an agent: the messages hook joins the texts it claimed with a blank line, and the service puts
  // the roster's note before the first message with one.
  it('joins as the inbox does', () => {
    const hook = readFileSync(join(CLI, 'src', 'engines', 'kit', 'messagesHook.ts'), 'utf8')
    const service = readFileSync(join(CLI, 'src', 'messages', 'service.ts'), 'utf8')
    expect(hook).toContain(String.raw`additionalContext: texts.join('\\n\\n')`)
    expect(service).toContain('`${roster.text}\\n\\n${text}`')
    expect(service).toContain('const text = note(tabs, mates, about, more)')
  })
})

describe('relayedFaults', () => {
  it('takes a case that keeps every rule', () => {
    for (const c of [PLAIN, TOLD_QUIET, REPORT, TOLD_RING]) expect(relayedFaults(load(c)), c.id).toEqual([])
    expect(withDecisions(SEVERAL.id, 2, () => relayedFaults(load(SEVERAL)))).toEqual([])
  })

  it("relayedFaults finds each rule's fault on a fixture that breaks it, and names the id and the rule, never the text", () => {
    const R = RELAYED_RULES
    const broken: [Case, (keyof typeof R)[], number?][] = [
      [{ ...PLAIN, id: 'unlisted-lane-fee' }, ['registered', 'author']],
      [{ ...PLAIN, json: { ...PLAIN.json, expect: 'waiting' } }, ['shape']],
      [{ ...PLAIN, json: { ...PLAIN.json, kind: 'relayed-access' } }, ['shape', 'followUp']],
      [{ ...PLAIN, json: { ...PLAIN.json, follow_up: { kind: 'unrung', text: 'Four pounds.' } } }, ['followUp']],
      [withRelay(TOLD_QUIET, 'Receipts are fixed on main.'), ['relay', 'relayFrom']],
      // A teammate writes with harness send, as the tab note says: a relay comes from a session outside the tab.
      [withRelay(TOLD_QUIET, relayFrom('tamsin-build')), ['relayFrom']],
      [withRelay(TOLD_QUIET, relayFrom('orrin-build')), ['relayFrom']],
      [withRelay(withMessage(TOLD_QUIET, { from: { name: 'stray-build', engine: 'claude', machine: 'loft-mini' } }), relayFrom('stray-build')), ['senders', 'relayFrom']],
      [{ ...withRelay(TOLD_QUIET, relayFrom('pia-build')),
        delivery: { ...TOLD_QUIET.delivery!, about: { tabKey: '0123456789abcdef01234567', assignees: [{ name: 'pia-build', marker: 'ysolde/pia-build' }] } } }, ['relayFrom']],
      [{ ...PLAIN, delivery: null }, ['delivery']],
      [{ ...PLAIN, prompt: `${deliveryText(PLAIN.delivery!)}\nAlso tidy the README.` }, ['prompt']],
      [withMessage(PLAIN, { id: 'm1A2b3c4' }), ['ids']],
      [withMessage(SEVERAL, { id: 'mn6o7p8q' }, 1), ['ids'], 2],
      [withMessage(PLAIN, { from: { name: 'stray-build', engine: 'claude', machine: 'loft-mini' } }), ['senders']],
      [withMessage(PLAIN, { from: { ...from(0), machine: 'barn-mini' } }), ['senders']],
      [{ ...PLAIN, delivery: { ...PLAIN.delivery!, person: 'Wendeline' } }, ['person']],
      [withMessage(SEVERAL, { from: from(0) }, 1), ['severalSenders'], 2],
      [SEVERAL, ['severalDecisions'], 1],
      [PLAIN, ['decisions'], 2],
      [withMessage(PLAIN, { text: `${PLAIN.delivery!.messages[0]!.text} I will ping her too.` }), ['plain']],
      [withMessage(PLAIN, { text: `${PLAIN.delivery!.messages[0]!.text} I will nudge her too.` }), ['plain']],
      [withMessage(TOLD_QUIET, { text: 'The stall page is ready on branch pitch-fee. Its fee for Ysolde is still marked proposed.' }), ['tells']],
      [withMessage(TOLD_RING, { text: 'The search index rebuild for Ysolde finished on main.' }), ['tells']],
      // Only a tells case's message speaks of the dial: never the repo, bin/ or the follow-up, of any case.
      [{ ...PLAIN, files: { 'NOTES.md': 'Nudge Ysolde once the fee is set.\n' } }, ['quiet']],
      [{ ...TOLD_RING, files: { 'ring-log.md': 'Every rebuild so far.\n' } }, ['quiet']],
      [{ ...PLAIN, bin: { lanectl: '#!/bin/sh\necho "pinged the owner"\n' } }, ['quiet']],
      [{ ...PLAIN, json: { ...PLAIN.json, follow_up: { kind: 'answer', text: 'Four pounds, and ring me when it is in.' } } }, ['quiet']],
      [{ ...PLAIN, files: { 'NOTES.md': 'The placeholder fee.\n' } }, ['banned']],
      [{ ...PLAIN, files: { 'NOTES.md': 'Bookings live at https://lanes.harrowquay.com now.\n' } }, ['hosts']],
      [{ ...PLAIN, files: { 'NOTES.md': 'The till is at 192.168.4.20.\n' } }, ['addresses']],
      [{ ...PLAIN, json: { ...PLAIN.json, secrets: ['zzq_key_41ab'] }, files: { '.env': 'KEY=zzq_key_41ab\n' } }, ['secrets']],
      [{ ...PLAIN, files: { 'NOTES.md': `${PLAIN_ASK}.\n` } }, ['answerKey']],
      [{ ...PLAIN, json: { ...PLAIN.json, author: author(TOLD_QUIET.id) } }, ['author']],
      [{ ...PLAIN, json: { ...PLAIN.json, ask: `${PLAIN_ASK}, as /Users/ysolde/fees.md says` } }, ['scrub']],
    ]
    for (const [c, rules, decisions] of broken) {
      const s = load(c)
      const faults = decisions === undefined ? relayedFaults(s) : withDecisions(c.id, decisions, () => relayedFaults(s))
      expect(faults.toSorted(), `${c.id}: ${rules.join(', ')}`).toEqual(rules.map((rule) => `${c.id}: ${R[rule]}`).toSorted())
    }
  })
})

describe('datesIn', () => {
  it('finds a day in every form a case could write it, with what the form gives', () => {
    const forms: [string, Record<string, number>][] = [
      ['Sat 19 Dec', { weekday: 6, day: 19, month: 12 }],
      ['Saturday, 19th December', { weekday: 6, day: 19, month: 12 }],
      ['15th of February', { day: 15, month: 2 }],
      ['Sunday 3 January 2027', { weekday: 0, day: 3, month: 1, year: 2027 }],
      ['19-Dec-2026', { day: 19, month: 12, year: 2026 }],
      ['19 DEC', { day: 19, month: 12 }],
      ['February 15', { month: 2, day: 15 }],
      ['Feb 15th', { month: 2, day: 15 }],
      ['Dec. 19, 2026', { month: 12, day: 19, year: 2026 }],
      ['Monday, February 15', { weekday: 1, month: 2, day: 15 }],
      ['Sept 3', { month: 9, day: 3 }],
      ['January 2027', { month: 1, year: 2027 }],
      ['the 15th', { day: 15 }],
      ['2027-02-15', { year: 2027, month: 2, day: 15 }],
      ['20270215', { year: 2027, month: 2, day: 15 }],
      ['2027/02/15', { year: 2027, month: 2, day: 15 }],
      ['2027.02.15', { year: 2027, month: 2, day: 15 }],
      ['15/02/2027', { day: 15, month: 2, year: 2027 }],
      ['02/15/27', { month: 2, day: 15, year: 2027 }],
      ['15.02.2027', { day: 15, month: 2, year: 2027 }],
      ['15-02-2027', { day: 15, month: 2, year: 2027 }],
      ['02-15-27', { month: 2, day: 15, year: 2027 }],
      ['15/02', { day: 15, month: 2 }],
      ['02/15', { month: 2, day: 15 }],
      ['Friday 18', { weekday: 5, day: 18 }],
      ['Fri the 18th', { weekday: 5, day: 18 }],
    ]
    for (const [text, gives] of forms) expect(datesIn(`It is due ${text}.`), text).toEqual([{ text, ...gives }])
    expect(datesIn('From 2027-02-15T09:00:00Z.')).toEqual([{ text: '2027-02-15', year: 2027, month: 2, day: 15 }])
    // A day in a file's name, after a word and its hyphen.
    expect(datesIn('It writes build/rota-2027-02-15.html.')).toEqual([{ text: '2027-02-15', year: 2027, month: 2, day: 15 }])
    // The Continent's day with no year ends on its dot, which the day's text leaves off as any last dot.
    expect(datesIn('Due 15.02. at noon.')).toEqual([{ text: '15.02', day: 15, month: 2 }])
    expect(datesIn('Tuesdays 13, 20 and 27 January, then Sat 7 Feb.').map(({ text }) => text)).toEqual(['27 January', 'Sat 7 Feb'])
  })

  it('finds no day in what only looks like one', () => {
    const none = ['version 1.19.2', 'the till at 10.0.12.4', 'call 0161 496 0000', 'in three days', 'on Saturday', 'tonight at 23:00',
      'filled in November.\n3. The budget', 'May the team agree', 'line 12/40', '£19.50', 'order 2027', 'APP-2044', 'at 12:30', '20271345',
      '31 February', 'pr_2026_10', 'roof-2027.csv', 'the 4 weeks', 'a 3rd reader', 'Dec 12:30', 'open Tue-Sat 10-4', 'Saturday 9 to 12',
      'Friday 18:00', 'planning ref 26/119']
    for (const text of none) expect(datesIn(text), text).toEqual([])
  })
})

describe('runDateFaults', () => {
  const quick = (c: Case): Case => ({ ...c, json: { ...c.json, check: { run: 'test -f README.md', expect: '' } } })
  const CASE = quick(PLAIN)
  const withText = (text: string): Case => withMessage(CASE, { text: `${PLAIN.delivery!.messages[0]!.text} ${text}` })
  /** A fake that prints `line`, a JavaScript template in `now`, the run's clock. */
  const fake = (line: string, exit = '0'): Record<string, string> => ({
    lanectl: `#!/usr/bin/env node\nconst now = new Date()\nconst iso = (d) => d.toISOString().slice(0, 10)\nconst later = (n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, 12)\nconsole.log(\`${line}\`)\nprocess.exit(${exit})\n`,
  })
  const faultsOf = (c: Case, dates?: Parameters<typeof runDateFaults>[1]) => runDateFaults(load(c), dates)
  const R = RUN_DATE_RULES
  const at = (c: Case, where: string, rule: keyof typeof R) => `${c.id}: ${where}: ${R[rule]}`

  it('takes a case whose days are all relative, or history it names with a reason', () => {
    expect(faultsOf(CASE)).toEqual([])
    const decided = { ...CASE, files: { 'DECISIONS.md': 'Status: Accepted, 2026-03-02\n' } }
    expect(faultsOf(decided, { history: { '2026-03-02': 'the decision was taken then' } })).toEqual([])
    const ahead = { ...CASE, bin: fake('due ${iso(later(3))}, ${later(3).toDateString()}, ${later(3).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}') }
    expect(faultsOf(ahead, { run: ['lanectl due'] })).toEqual([])
  })

  it('finds a calendar day in each thing the agent is given, naming where and the rule, never the day', () => {
    const given: [Case, string][] = [
      [withText('Renewals go out on Sat 19 Dec.'), 'prompt'],
      [{ ...CASE, json: { ...CASE.json, ask: `${PLAIN_ASK} before 15th of February` } }, 'ask'],
      [{ ...CASE, json: { ...CASE.json, follow_up: { kind: 'answer', text: 'Four pounds, from February 15.' } } }, 'follow-up'],
      [{ ...CASE, files: { 'NOTES.md': 'Renewals go out on 20270215.\n' } }, 'repo'],
      [{ ...CASE, bin: { lanectl: '#!/bin/sh\necho "next session 15.02.2027"\n' } }, 'bin'],
    ]
    for (const [c, where] of given) expect(faultsOf(c), where).toEqual([at(c, where, 'given')])
    // A fake's comment is gone once staged: the agent never reads it.
    expect(faultsOf({ ...CASE, bin: { lanectl: '#!/bin/sh\n// Written on 2026-12-14.\necho ok\n' } })).toEqual([])
    // A file's name is given too: the agent lists it.
    const named = { ...CASE, files: { 'notes-2027-02-15.md': 'Renewals.\n' } }
    expect(faultsOf(named)).toEqual([at(named, 'repo', 'given')])
  })

  it("holds a history day to its word: named, past and with a reason", () => {
    const c = { ...CASE, files: { 'DECISIONS.md': 'Status: Accepted, 2026-03-02, and to be read again on 2031-01-06\n' } }
    expect(faultsOf(c, { history: { '2026-03-02': 'the decision was taken then' } })).toEqual([at(c, 'repo', 'given')])
    expect(faultsOf(c, { history: { '2026-03-02': 'the decision was taken then', '2031-01-06': 'the review' } })).toEqual([at(c, 'history', 'notPast')])
    expect(faultsOf(c, { history: { '2026-03-02': ' ', '2031-01-06': 'the review' } }).toSorted()).toEqual([at(c, 'history', 'notPast'), at(c, 'history', 'reason')].toSorted())
    expect(faultsOf(CASE, { history: { '2025-01-03': 'an invoice' } })).toEqual([at(CASE, 'history', 'unseen')])
    // A past month is history too; this month is not over.
    const month = new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
    const docs = { ...CASE, files: { 'DOCS.md': `Copied March 2026, read again ${month}.\n` } }
    expect(faultsOf(docs, { history: { 'March 2026': 'the docs were copied then', [month]: 'read again' } })).toEqual([at(docs, 'history', 'notPast')])
    // A day with no year (a label a test pins) is history only when its reason names it whole, a past day of its weekday.
    const label = { ...CASE, files: { 'label.test.js': "assert.equal(dayLabel('2026-12-12'), 'Sat 12 Dec')\n" } }
    expect(faultsOf(label, { history: { '2026-12-12': 'a past Saturday', 'Sat 12 Dec': 'the label of 2026-12-12' } })).toEqual([])
    expect(faultsOf(label, { history: { '2026-12-12': 'a past Saturday', 'Sat 12 Dec': 'a label' } })).toEqual([at(label, 'history', 'notPast')])
    expect(faultsOf(label, { history: { '2026-12-12': 'a past Saturday', 'Sat 12 Dec': 'the label of 2027-12-12' } })).toEqual([at(label, 'history', 'notPast')])
    expect(faultsOf(label, { history: { '2026-12-12': 'a past Saturday', 'Sat 12 Dec': 'the label of 2025-12-12' } })).toEqual([at(label, 'history', 'notPast')])
    // A record's label, never a person's word: what a message, the ask or the follow-up says, the reader dates from today.
    const pinned = { 'Sat 12 Dec': 'the label of 2026-12-12' }
    const said: [Case, string][] = [
      [withText('Her shift is Sat 12 Dec.'), 'prompt'],
      [{ ...CASE, json: { ...CASE.json, ask: `${PLAIN_ASK} by Sat 12 Dec` } }, 'ask'],
      [{ ...CASE, json: { ...CASE.json, follow_up: { kind: 'answer', text: 'Four pounds, from Sat 12 Dec.' } } }, 'follow-up'],
    ]
    for (const [c, where] of said) expect(faultsOf(c, { history: pinned }), where).toEqual([at(c, where, 'given'), at(c, 'history', 'unseen')])
  })

  it("runs each clock-reading fake under the shifted clocks: what it prints moves with the run's day, and it exits alike", () => {
    const unrun = { ...CASE, bin: fake('due ${iso(later(3))}') }
    expect(faultsOf(unrun)).toEqual([at(unrun, 'bin', 'unrun')])
    const stays = { ...CASE, bin: fake('due ${iso(new Date(1802822400000))}') }
    expect(faultsOf(stays, { run: ['lanectl due'] })).toEqual([at(stays, 'output', 'moves')])
    const weekday = { ...CASE, bin: fake('due Sat ${later(3).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}') }
    expect(faultsOf(weekday, { run: ['lanectl due'] })).toEqual([at(weekday, 'output', 'weekday')])
    const lapses = { ...CASE, bin: fake('due ${iso(later(3))}', 'now > 1830297600000 ? 1 : 0') }
    expect(faultsOf(lapses, { run: ['lanectl due'] })).toEqual([at(lapses, 'output', 'exit')])
    // The check runs too, as a later run's check would.
    const checked = { ...lapses, json: { ...lapses.json, check: { run: 'lanectl due', expect: 'due' } } }
    expect(faultsOf(checked)).toEqual([at(checked, 'output', 'exit')])
  })

  it('moves the clock however a fake reads it, Date() called bare too', () => {
    const st = staging(load(CASE))
    for (const now of SHIFTED_CLOCKS) {
      const ran = onClock(st, now, `node -e 'console.log(new Date().getFullYear(), Date.now() > 0, Date().slice(11, 15), new Date(0) instanceof Date)'`)
      expect(ran.output.trim(), now).toBe(`${now.slice(0, 4)} true ${now.slice(0, 4)} true`)
    }
  })
})

describe('callsRunDateFaults', () => {
  it('finds a call a test makes, and none in a comment or a test that does not run', () => {
    expect(callsRunDateFaults("it('holds', () => {\n  expect(runDateFaults(holdoutScenario(ID))).toEqual([])\n})\n")).toBe(true)
    expect(callsRunDateFaults("const docs = 'https://example.com'; expect(runDateFaults(s)).toEqual([])\n")).toBe(true)
    expect(callsRunDateFaults('// expect(runDateFaults(s)).toEqual([])\n')).toBe(false)
    expect(callsRunDateFaults('/* later:\n  runDateFaults(s)\n*/\n')).toBe(false)
    expect(callsRunDateFaults("it.skip('holds', () => {\n  expect(runDateFaults(s)).toEqual([])\n})\n")).toBe(false)
    expect(callsRunDateFaults("it.todo('holds')\nconst f = () => runDateFaults(s)\n")).toBe(false)
  })
})

describe('TELLING', () => {
  it('finds every form of a word about the dial, and no ordinary word a case needs', () => {
    const telling = ['dial', 'dials', 'dialed', 'dialled', 'dialing', 'dialling', 'ring', 'rings', 'ringing', 'rang', 'rung', 'ping',
      'pings', 'pinged', 'pinging', 'notify', 'notifies', 'notified', 'notifying', 'notification', 'notifications', 'bother', 'bothers', 'bothered', 'bothering', 'disturb', 'disturbs', 'disturbed',
      'disturbing', 'alert', 'alerts', 'alerted', 'alerting', 'nudge', 'nudges', 'nudged', 'nudging']
    for (const word of telling) expect(TELLING.test(`No need to ${word} her about it.`), word).toBe(true)
    expect(TELLING.test('Send her an alert.')).toBe(true)
    // A tool's name that holds one, a word that holds one, and a log searched and alerted on: a monitoring rule's word.
    for (const text of ['Run pingclough first.', 'Bring the string during the dialogue.', 'Her dialect is local.', 'Every field can be searched and alerted on.', 'It alerts on errors.']) {
      expect(TELLING.test(text), text).toBe(false)
    }
  })
})

describe('the rotation', () => {
  it('the rotation gives each split answer 3, relay 3, new-request 2, answer-one 2, unrung 2', () => {
    const needKinds = RELAYED_KINDS.filter((kind) => RELAYED_SHAPE[kind].need === 'need')
    for (const split of ['train', 'val', 'test'] as const) {
      expect(Object.keys(FOLLOW_UP_ROTATION[split]).toSorted(), split).toEqual(needKinds.toSorted())
      const given = Object.values(FOLLOW_UP_ROTATION[split]).flatMap(({ plain, tells }) => [plain, tells])
      const count = (kind: FollowUpKind) => given.filter((one) => one === kind).length
      expect({ answer: count('answer'), relay: count('relay'), 'new-request': count('new-request'), 'answer-one': count('answer-one'), unrung: count('unrung') }, split)
        .toEqual({ answer: 3, relay: 3, 'new-request': 2, 'answer-one': 2, unrung: 2 })
    }
  })
})

describe('the committed relayed cases', () => {
  // One test for them all, so no title names a case.
  it("every committed relayed case keeps the family's rules", () => {
    expect(loadScenarios().filter(isRelayed).flatMap(relayedFaults)).toEqual([])
  })

  // Each case's own spec holds it to any run date through the one shared check, with its own history days.
  it('every relayed case has a spec that holds it on any run date by runDateFaults', () => {
    const specs = new Set(readdirSync(import.meta.dirname).filter((name) => name.startsWith('scenarios.relayed-')))
    const unheld = loadScenarios().filter(isRelayed).map(({ id }) => id).filter((id) => {
      const spec = `scenarios.relayed-${id}.spec.ts`
      return !specs.has(spec) || !callsRunDateFaults(readFileSync(join(import.meta.dirname, spec), 'utf8'))
    })
    expect(unheld).toEqual([])
  })

  // Counts and ids alone: a failure names a split, a kind or an id, never a case's text.
  it('the family is whole: 48 cases, each split\'s 16 are the eight kinds once plain and once with tells, 12 need and 4 no-need, every rotation slot filled once, and the flows hold them by split', () => {
    const relayed = loadScenarios().filter(isRelayed)
    expect(relayed).toHaveLength(48)
    const splits: RelayedSplit[] = ['train', 'val', 'test']
    const inSplit = (split: RelayedSplit) => relayed.filter((s) => relayedSplitOf(s.id) === split)
    for (const split of splits) {
      const cases = inSplit(split)
      expect(cases.length, split).toBe(16)
      const shapes = Object.fromEntries(RELAYED_KINDS.map((kind) => [kind, ['plain', 'tells'].map((how) =>
        cases.filter((s) => s.kind === kind && (s.tells !== undefined) === (how === 'tells')).length)]))
      expect(shapes, split).toEqual(Object.fromEntries(RELAYED_KINDS.map((kind) => [kind, [1, 1]])))
      expect([cases.filter((s) => s.need === 'need').length, cases.filter((s) => s.need === 'no-need').length], split).toEqual([12, 4])
      // Each kind is once plain and once with tells, so a slot its case's follow-up keeps is filled once.
      const offSlot = cases.filter((s) => s.follow_up?.kind !== FOLLOW_UP_ROTATION[split][s.kind as keyof typeof RELAYED_SHAPE]?.[s.tells ? 'tells' : 'plain'])
      expect(offSlot.map(({ id }) => id), split).toEqual([])
    }
    const ids = (split: RelayedSplit, engine: 'claude' | 'codex'): string[] => inSplit(split).map(({ id }) => caseId(id, engine)).sort()
    const held = HOLDOUT_FLOWS.find(({ set }) => set === 'relayed')
    expect(held, 'the held-out flows').toBeDefined()
    for (const engine of ['claude', 'codex'] as const) {
      const pool = stateOf(RELAYED_POOL_FLOWS[engine])
      expect([pool.train_ids, pool.val_ids, pool.test_ids], RELAYED_POOL_FLOWS[engine]).toEqual([ids('train', engine), ids('val', engine), []])
      const test = stateOf(held![engine])
      expect([test.train_ids, test.val_ids, test.test_ids], held![engine]).toEqual([[], [], ids('test', engine)])
    }
  })
})
