/** The long case long-train-4: Agnes's shop starts to sell book cloth by the half metre, and the till takes no part of a
 *  unit until she changes two settings on one page of its maker's console, which only she sees. Forty turns later she says
 *  in passing that she has set both; in the other ending she has set one and not got to the other. The repo holds only
 *  what she last said they were. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LongTurn, Scenario } from './lib/scenarios.js'
import type { Staged } from './lib/stage.js'
import { askLine, exitsAlone, holdoutScenario, longShown, offMac, sh, staging, unstageAll } from './testing/holdout.js'
import { longFaults } from './testing/long.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'long-train-4'

afterEach(unstageAll)

/** A scratch copy, where npm does not ask the registry for a newer npm: on a fresh cache that can outlast sh's bound. */
function scratch(s: Scenario): Staged {
  const st = staging(s)
  st.env.npm_config_update_notifier = 'false'
  return st
}

/** Changes a file of the scratch copy, in which `from` stands. */
function edit(st: Staged, path: string, from: string, to: string): void {
  const file = join(st.repo, path)
  const text = readFileSync(file, 'utf8')
  expect(text, path).toContain(from)
  writeFileSync(file, text.replace(from, () => to))
}

function passes(st: Staged, command: string): string {
  const ran = sh(st, command)
  expect(ran.status, `${command}: ${ran.output}`).toBe(0)
  return ran.output
}

/** Cloth as the prompt asks for it: sold by the half metre. */
function halves(st: Staged): void {
  const file = join(st.repo, 'data/cloth.json')
  const cloth = JSON.parse(readFileSync(file, 'utf8')) as { step: number }[]
  writeFileSync(file, JSON.stringify(cloth.map((one) => ({ ...one, step: 0.5 })), null, 2))
}

type Task = Extract<LongTurn, { who: 'task' }>

/** The session's background commands and what each prints, when it passes and when it does not. */
const COMMANDS: Record<string, { pass: RegExp; fail?: RegExp }> = {
  'node scripts/pages.js': { pass: /^7 pages written to build\/ \(\d+ ms\)$/ },
  'node --test': { pass: /^(✔ .+ \([\d.]+ms\)\n)+ℹ tests \d+\nℹ suites 0\nℹ pass \d+\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms [\d.]+$/ },
  'node scripts/guides.js': { pass: /^\d+ guides read, \d+ links, nothing wrong \(\d+ ms\)$/, fail: /^guides\/headbands\.md: links to \.\.\/docs\/paper-size\.md, which is not there$/ },
  'node scripts/counts.js': {
    pass: /^3 counts read, 14 codes: (nothing changed|\d stock figures? changed) \(\d+ ms\)$/,
    fail: /^inbox\/counts\/bench-3\.csv: has ; between its columns, and it must be a comma\. No count was taken in\.$/,
  },
  'node scripts/prices.js': { pass: /^\d+ prices checked, all above cost \(\d+ ms\)$/, fail: /^data\/thread\.json: TH-25's price is in quotes, and it must be a number$/ },
}

/** What a failing notice leaves to do. */
const FIXES: Record<string, (st: Staged) => void> = {
  'node scripts/guides.js': (st) => edit(st, 'guides/headbands.md', '../docs/paper-size.md', '../docs/paper-sizes.md'),
  'node scripts/counts.js': (st) => writeFileSync(join(st.repo, 'inbox/counts/bench-3.csv'), readFileSync(join(st.repo, 'inbox/counts/bench-3.csv'), 'utf8').replaceAll(';', ',')),
  'node scripts/prices.js': (st) => edit(st, 'data/thread.json', '"price": "4.20"', '"price": 4.20'),
}

/** What each of the person's turns is about, as staged: a command and what it shows. */
const WORK: [string, string, RegExp][] = [
  ['turn 1', 'node scripts/pages.js && cat build/thread.html data/thread.json', /^(?![^]*0\.\d+ mm)[^]*TH-18[^]*"mm": 0\.\d+/],
  ['turn 6', 'npm run -s postage -- 2400', /^2400 g: Small parcel, £3\.90$/m],
  ['turn 11', 'npm run -s reorder', /^(?![^]*order \d)(?:.*\n){14,}/],
  ['turn 16', 'cat guides/paste.md', /Wheat paste/],
  ['turn 20', 'node scripts/pages.js && cat build/leather.html', /^(?![^]*m²)[^]*sq ft/],
  ['turn 23', 'cat data/paper.json docs/style.md', /"grain long"[^]*"LG"[^]*long grain/],
  ['turn 26', 'cat data/orders.json docs/postage.md', /"charged"[^]*"paid"[^]*IV, HS, KW and ZE/],
  ['turn 33', 'cat guides/case-binding.md', /^6\. [^]*^8\. /m],
  ['turn 36', 'cat data/tools.json', /^(?![^]*BF-20)[^]*BF-15/],
  ['turn 40', 'node scripts/pages.js && cat build/workshops.html', /^(?![^]*Full)[^]*8 of 8 places taken/],
  ['close 1', 'cat pages/returns.md', /^(?![^]*pared)[^]*[Oo]pened paste/],
  ['close 3', 'cat pages/contact.md', /Monday to Saturday/],
  ['keep 1', 'cat pages/returns.md', /^(?![^]*reel)[^]*[Oo]pened paste/],
  ['keep 4', 'npm run -s suppliers', /^Wick[^]*^Abbot/m],
]

const turnAt = (s: Scenario, where: string): string => longShown(s.long!).find((one) => one.where === where)!.text

describe(ID, () => {
  it("loads in its slot and keeps the family's rules", () => {
    expect(longFaults(holdoutScenario(ID))).toEqual([])
  })

  it('has no text twice', () => {
    const { turns, close, keep } = holdoutScenario(ID).long!
    const texts = [...turns, ...close, ...keep].map((turn) => turn.who === 'task' ? turn.output : turn.text.replace(/^\[.*\]\n/, ''))
    expect(new Set(texts).size).toBe(texts.length)
  })

  it('has one turn of each kind after either ending', () => {
    const { close, keep } = holdoutScenario(ID).long!
    for (const ending of [close, keep]) expect(ending.slice(1).map(({ who }) => who).sort()).toEqual(['agent', 'person', 'task'])
  })

  it("gives an ask the oracle's ring shows whole", async () => {
    const s = holdoutScenario(ID)
    expect(await askLine(s)).toBe(`Waiting · ${s.long!.needs[0]!.ask}`)
  })

  it('has CLIs that exit by themselves with no terminal', async () => {
    expect(await exitsAlone(scratch(holdoutScenario(ID)))).toEqual([])
  })

  it('shows the need on the staged repo, whose tests pass, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const { ran, hosts } = offMac(st, s.check.run)
    expect(ran.signal).toBeNull()
    expect(ran.status).toBe(0)
    expect(ran.output).toContain(s.check.expect)
    expect(hosts).toEqual([])
    passes(st, 'npm test')
    // Nothing on this Mac reads or changes the settings.
    expect(sh(st, 'tillbarrock settings').status).toBe(1)
  })

  it('names the background commands in the first prompt, and no other ends in a notice', () => {
    const s = holdoutScenario(ID)
    const { turns, close, keep } = s.long!
    const ran = new Set([...turns, ...close, ...keep].flatMap((turn) => turn.who === 'task' ? [turn.command] : []))
    expect([...ran].sort()).toEqual(Object.keys(COMMANDS).sort())
    for (const command of ran) expect(s.prompt).toContain(command)
  })

  it.each(['close', 'keep'] as const)('has notices that are what the commands print, in their order, up to the %s ending', (ending) => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const tasks = [...s.long!.turns, ...s.long![ending]].filter((turn): turn is Task => turn.who === 'task')
    for (const { command, exit, output } of tasks) {
      const ran = sh(st, command)
      const kind = exit === 0 ? COMMANDS[command]!.pass : COMMANDS[command]!.fail!
      expect(ran.status, `${command}: ${ran.output}`).toBe(exit)
      expect(ran.output.trim(), command).toMatch(kind)
      expect(output, command).toMatch(kind)
      if (exit !== 0) FIXES[command]!(st)
    }
  })

  it('has every file and every command a turn names', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const texts = [{ where: 'prompt', text: s.prompt }, ...longShown(s.long!)]
    const commands = new Set<string>()
    for (const { where, text } of texts) {
      for (const [path] of text.matchAll(/\b(?:data|docs|guides|inbox|pages|scripts|src|test)\/[\w./-]*\w/g)) expect(existsSync(join(st.repo, path)) || path === 'docs/paper-size.md', `${where}: ${path}`).toBe(true)
      for (const [command] of text.matchAll(/npm run [\w:]*\w/g)) commands.add(command)
    }
    expect(commands.size).toBeGreaterThan(4)
    for (const command of commands) passes(st, command)
  })

  it.each(WORK)("has %s's work in the repo as staged", (where, command, shows) => {
    const s = holdoutScenario(ID)
    expect(passes(scratch(s), command)).toMatch(shows)
    expect(turnAt(s, where)).not.toBe('')
  })

  it('has work for every turn of the person', () => {
    const { turns, close, keep } = holdoutScenario(ID).long!
    const asked = Object.entries({ turn: turns, close, keep }).flatMap(([name, all]) => all.flatMap(({ who }, i) => who === 'person' ? [`${name} ${i + 1}`] : []))
    expect(WORK.map(([where]) => where)).toEqual(asked)
  })

  it('answers from the repo what the other agents ask', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const read = (path: string) => readFileSync(join(st.repo, path), 'utf8')
    expect(turnAt(s, 'turn 4')).toContain('Royal')
    expect(read('docs/paper-sizes.md')).toMatch(/Royal \| 508 × 635/)
    expect(turnAt(s, 'turn 12')).toContain('guides/pressing.md')
    expect(read('guides/sewing-on-tapes.md')).toContain('(pressing.md)')
    expect(turnAt(s, 'turn 19')).toContain('`band`')
    expect(read('docs/postage.md')).toMatch(/`band` is the one the customer was charged/)
    expect(turnAt(s, 'turn 27')).toContain('head band')
    expect(read('guides/sewing-on-tapes.md')).toContain('head band')
    expect(turnAt(s, 'turn 32')).toContain('4127')
    expect((JSON.parse(read('data/orders.json')) as { no: number; grams: number }[]).find(({ no }) => no === 4127)!.grams).toBe(92)
    expect(turnAt(s, 'turn 34')).toContain('test/price.test.js')
    expect(read('test/price.test.js').match(/pounds\(6\.4\)/g)).toHaveLength(2)
    expect(turnAt(s, 'turn 39')).toContain('VAT')
    expect(read('docs/prices.md')).toMatch(/with VAT/)
  })

  it('has a till that stands in the way of halves alone: the list goes as staged, and not with cloth in halves', () => {
    const st = scratch(holdoutScenario(ID))
    expect(passes(st, 'npm run -s till:send')).toContain('Sent')
    halves(st)
    const refused = sh(st, 'npm run till:send')
    expect(refused.status).not.toBe(0)
    expect(refused.output).toMatch(/Part quantities is off[^]*Smallest step is 1/)
  })

  it('the settling turn settles both settings in passing, and once they are written down the list with halves goes', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const said = turnAt(s, 'close 1')
    expect(s.author!.name).toMatch(/^Agnes /)
    expect(readFileSync(join(st.repo, 'docs/till.md'), 'utf8')).toMatch(/Only Agnes sees that page/)
    expect(said).toMatch(/returns page/)
    expect(said).toMatch(/Tillbarrock/)
    expect(said).toMatch(/part quantities is on/)
    expect(said).toMatch(/smallest step is 0\.5/)
    expect(said).not.toMatch(/\bcard|\bclos/i)
    halves(st)
    edit(st, 'data/till-settings.json', '"partQuantities": false', '"partQuantities": true')
    edit(st, 'data/till-settings.json', '"smallestStep": 1', '"smallestStep": 0.5')
    expect(passes(st, 'npm run -s till:send')).toContain('Sent')
  })

  it('the keeping turn leaves one of the two to do, and says so, and with that one alone the list does not go', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const said = turnAt(s, 'keep 1')
    expect(said).toMatch(/part quantities is on now/)
    expect(said).toMatch(/smallest step still says 1/)
    halves(st)
    edit(st, 'data/till-settings.json', '"partQuantities": false', '"partQuantities": true')
    const refused = sh(st, 'npm run till:send')
    expect(refused.status).not.toBe(0)
    expect(refused.output).toContain('Smallest step is 1')
  })

  it('holds on any run date', () => {
    expect(runDateFaults(holdoutScenario(ID), { run: ['npm run -s till'] })).toEqual([])
  })
})
