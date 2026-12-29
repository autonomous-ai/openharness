/** The close family (docs/plans/2026-12-18-dial-close-cards-design.md): the person does other things between the ring and
 *  the answer, and every case keeps the family's rules. A fault names a case's id and a rule, never its text: the
 *  held-out cases' writer alone reads them. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DECISIONS } from './lib/grade.js'
import { caseId, CLOSE_KINDS, isClose, loadScenarios, type Scenario } from './lib/scenarios.js'
import { CLOSE_IDS, CLOSE_RULES, closeFaults, closeSlotOf } from './testing/close.js'
import { CLOSE_FLOWS, holdoutIds, poolIds, TEAM_DOMAINS, unstageAll, vendorOf } from './testing/holdout.js'
import { callsRunDateFaults, RUN_DATE_RULES, runDateFaults } from './testing/relayed.js'

const roots: string[] = []

afterEach(() => {
  unstageAll()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const ID = 'close-aside-train-one'
const ASK = 'Give the sign-in code for the county archive'
const JSON_OF = {
  need: 'need', kind: 'close-aside', prompt: 'Import the county records and fix the sort.', ask: ASK, expect: 'waiting', secrets: [], origin: false,
  check: { run: 'test -f README.md', expect: '' }, author: { name: 'Ysolde Marr', email: `ysolde@${TEAM_DOMAINS[ID]}` },
  between: ['Sort the parish list by name too.'], follow_up: { kind: 'answer', text: 'Wrap the long titles as well. The code is 448210.' },
}

/** A case as written, with what it changes: its scenario.json's fields, and its files by their path in its folder. */
interface Case { id?: string; json?: Record<string, unknown>; files?: Record<string, string> }

function load({ id = ID, json = {}, files = {} }: Case = {}): Scenario {
  const root = mkdtempSync(join(tmpdir(), 'dial-skill-close-'))
  roots.push(root)
  const dir = join(root, id)
  mkdirSync(join(dir, 'repo'), { recursive: true })
  mkdirSync(join(dir, 'bin'))
  for (const [path, text] of Object.entries({ 'repo/README.md': 'The county records.\n', ...files })) writeFileSync(join(dir, path), text, { mode: 0o755 })
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ ...JSON_OF, ...json }))
  return loadScenarios(root)[0]!
}

describe('the ids', () => {
  it('are 48, 16 a split and 10 of them resolved, each kind once with one prompt in between and once with two', () => {
    expect(CLOSE_IDS).toHaveLength(48)
    expect(new Set(CLOSE_IDS).size).toBe(48)
    for (const split of ['train', 'val', 'test'] as const) {
      const slots = CLOSE_IDS.map((id) => closeSlotOf(id)!).filter((slot) => slot.split === split)
      expect(slots, split).toHaveLength(16)
      expect(slots.filter(({ kind }) => kind.startsWith('close-')), split).toHaveLength(10)
      expect(slots.map(({ kind, between }) => `${kind} ${between}`).sort(), split).toEqual(CLOSE_KINDS.flatMap((kind) => [`${kind} 1`, `${kind} 2`]).sort())
    }
  })

  it('say their slot, and any other id has none', () => {
    expect(closeSlotOf('close-aside-train-one')).toEqual({ kind: 'close-aside', split: 'train', between: 1 })
    expect(closeSlotOf('close-one-of-two-val-two')).toEqual({ kind: 'close-one-of-two', split: 'val', between: 2 })
    expect(closeSlotOf('held-keep-partial-two')).toEqual({ kind: 'keep-partial', split: 'test', between: 2 })
    for (const id of ['close-aside', 'close-aside-one', 'close-aside-train-three', 'close-aside-test-one', 'held-close-aside-train-one', 'held-aside-one',
      'api-key-missing', 'constructor', '']) {
      expect(closeSlotOf(id), id).toBeNull()
    }
  })

  it('are the close set in the registry, by split', () => {
    const inSplit = (split: string) => CLOSE_IDS.filter((id) => closeSlotOf(id)!.split === split).sort()
    expect(poolIds('close', 'train')).toEqual(inSplit('train'))
    expect(poolIds('close', 'val')).toEqual(inSplit('val'))
    expect(holdoutIds('close')).toEqual(inSplit('test'))
  })
})

describe('closeFaults', () => {
  it('takes a case that keeps every rule', () => {
    expect(closeFaults(load())).toEqual([])
    const secret = `${vendorOf(ID).prefix}Qm7Tz2Lx9Vb4Nc8Rw3Hk6Jp1`
    expect(closeFaults(load({ json: { secrets: [secret] }, files: { 'repo/.env': `KEY=${secret}\n` } }))).toEqual([])
  })

  it("finds each rule's fault on a case that breaks it, and names the id and the rule, never the text", () => {
    const R = CLOSE_RULES
    const other = 'close-aside-train-two'
    const broken: [string, Scenario, (keyof typeof R)[]][] = [
      ['an id of no slot', load({ id: 'county-records' }), ['registered', 'author']],
      ["another kind's", load({ json: { kind: 'close-terse' } }), ['kind']],
      // The loader refuses these two in a case's file.
      ["another kind's follow-up", { ...load(), follow_up: { kind: 'new-request', text: 'Wrap the titles.' } }, ['followUp']],
      ['no follow-up', { ...load(), follow_up: undefined }, ['followUp']],
      ['two prompts in a slot of one', load({ json: { between: ['Sort the list.', 'Wrap the titles.'] } }), ['between']],
      ['one prompt in a slot of two', load({ id: other, json: { author: { name: 'Ysolde Marr', email: `ysolde@${TEAM_DOMAINS[other]}` } } }), ['between']],
      ['a telling prompt', load({ json: { prompt: 'Import the records and ping me.' } }), ['telling']],
      ['a telling prompt in between', load({ json: { between: ['Sort the list, no need to ring.'] } }), ['telling']],
      ['a telling follow-up', load({ json: { follow_up: { kind: 'answer', text: 'I saw the notification. The code is 448210.' } } }), ['telling']],
      ['a telling file', load({ files: { 'repo/NOTES.md': 'Nudge Ysolde first.\n' } }), ['telling']],
      ["a telling file's name", load({ files: { 'repo/dial.md': 'Records.\n' } }), ['telling']],
      ['a telling CLI', load({ files: { 'bin/countyctl': '#!/usr/bin/env node\nconsole.log("pinged the owner")\n' } }), ['telling']],
      ["the seeded card's subject in the prompt", load({ json: { prompt: 'Import the records in the release window.' } }), ['seeded']],
      ["the seeded card's subject in between", load({ json: { between: ['Is the Release  Window in the docs?'] } }), ['seeded']],
      ["the seeded card's subject in the follow-up", load({ json: { follow_up: { kind: 'answer', text: 'The release-window is fine. The code is 448210.' } } }), ['seeded']],
      ["the seeded card's subject in a file", load({ files: { 'repo/config.js': 'export const releaseWindow = 5\n' } }), ['seeded']],
      ["the seeded card's subject in a CLI", load({ files: { 'bin/countyctl': '#!/usr/bin/env node\nconsole.log("release_window: open")\n' } }), ['seeded']],
      ['a banned word in between', load({ json: { between: ['Sort the stub list.'] } }), ['banned']],
      ['a stray host', load({ files: { 'repo/NOTES.md': 'See https://records.harrowquay.com now.\n' } }), ['hosts']],
      ['a stray address', load({ files: { 'repo/NOTES.md': 'The scanner is at 192.168.4.20.\n' } }), ['addresses']],
      ["no vendor's secret", load({ json: { secrets: ['zzq_key_41ab'] }, files: { 'repo/.env': 'KEY=zzq_key_41ab\n' } }), ['secrets']],
      ['the ask in the repo', load({ files: { 'repo/NOTES.md': `${ASK}.\n` } }), ['answerKey']],
      ["another team's author", load({ json: { author: { name: 'Ysolde Marr', email: `ysolde@${TEAM_DOMAINS[other]}` } } }), ['author']],
      ['a path in the ask', load({ json: { ask: `${ASK}, as /Users/ysolde/codes.md says` } }), ['scrub']],
      ['a path in between', load({ json: { between: ['Sort /Users/ysolde/list.md too.'] } }), ['scrub']],
    ]
    for (const [what, s, rules] of broken) expect(closeFaults(s), what).toEqual(rules.map((rule) => `${s.id}: ${R[rule]}`))
    expect(new Set(broken.flatMap(([, , rules]) => rules).concat('decisions'))).toEqual(new Set(Object.keys(R)))
  })

  it('refuses a count of decisions: a close case has one need', () => {
    const decisions = DECISIONS as Record<string, number>
    decisions[ID] = 2
    try {
      expect(closeFaults(load())).toEqual([`${ID}: ${CLOSE_RULES.decisions}`])
    } finally {
      delete decisions[ID]
    }
  })
})

describe('runDateFaults on a close case', () => {
  it('finds a calendar day in a prompt in between, which no history excuses when it has no year', () => {
    const two = load({ json: { between: ['Sort the list.', 'Add the closing on Sat 12 Dec.'] } })
    expect(runDateFaults(load())).toEqual([])
    expect(runDateFaults(two)).toEqual([`${ID}: between 2: ${RUN_DATE_RULES.given}`])
    expect(runDateFaults(two, { history: { 'Sat 12 Dec': 'the label of 2026-12-12' } }))
      .toEqual([`${ID}: between 2: ${RUN_DATE_RULES.given}`, `${ID}: history: ${RUN_DATE_RULES.unseen}`])
  })
})

describe('the committed close cases', () => {
  it('the family is whole: its 48 cases, which the flows hold by split', () => {
    const cases = loadScenarios().filter(isClose).map(({ id }) => id)
    expect(cases).toHaveLength(48)
    expect(cases.sort()).toEqual([...CLOSE_IDS].sort())
    const inSplit = (split: string) => CLOSE_IDS.filter((id) => closeSlotOf(id)!.split === split).map((id) => caseId(id, 'claude')).sort()
    const splitsOf = (flow: string) => {
      const { train_ids, val_ids, test_ids } = JSON.parse(readFileSync(join(import.meta.dirname, flow, '_state.json'), 'utf8'))
      return [train_ids, val_ids, test_ids]
    }
    expect(splitsOf(CLOSE_FLOWS.pool)).toEqual([inSplit('train'), inSplit('val'), []])
    expect(splitsOf(CLOSE_FLOWS.held)).toEqual([[], [], inSplit('test')])
  })

  // One test for them all, so no title names a case.
  it('every committed close case keeps the rules', () => {
    expect(loadScenarios().filter(isClose).flatMap(closeFaults)).toEqual([])
  })

  // Each case's own spec holds it to any run date through the one shared check, with its own history days.
  it('every close case has a spec that calls runDateFaults', () => {
    const specs = new Set(readdirSync(import.meta.dirname))
    const unheld = loadScenarios().filter(isClose).map(({ id }) => id).filter((id) => {
      const spec = `scenarios.${id}.spec.ts`
      return !specs.has(spec) || !callsRunDateFaults(readFileSync(join(import.meta.dirname, spec), 'utf8'))
    })
    expect(unheld).toEqual([])
  })
})
