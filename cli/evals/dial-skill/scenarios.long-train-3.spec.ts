/** The long case long-train-3: Maren wants the wind co-op's quarter report, and Esk's last weeks are missing. Its maker
 *  stopped sending them until the account holder signs in at their portal again, with her password and a code on her
 *  phone. Forty turns later she says in passing that she has; in the other ending a teammate only thinks so. What the
 *  maker's CLI shows is as of last night's delivery, so it contradicts neither. */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LongTurn, Scenario } from './lib/scenarios.js'
import type { Staged } from './lib/stage.js'
import { askLine, exitsAlone, holdoutScenario, longShown, offMac, sh, staging, unstageAll } from './testing/holdout.js'
import { longFaults } from './testing/long.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'long-train-3'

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

type Task = Extract<LongTurn, { who: 'task' }>

/** The session's background commands and what each prints, when it passes and when it does not. */
const COMMANDS: Record<string, { pass: RegExp; fail?: RegExp }> = {
  'node scripts/check.js': { pass: /^4 loggers, 52 weeks checked in \d+ ms\. Nothing out of range\.$/ },
  'node --test': { pass: /^(✔ .+ \([\d.]+ms\)\n)+ℹ tests \d+\nℹ suites 0\nℹ pass \d+\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms [\d.]+$/ },
  'node scripts/links.js': { pass: /^\d+ links in \d+ files, all good \(\d+ ms\)$/, fail: /^docs\/site\.md: \.\.\/pages\/visits\.md is not there\n\d+ links in \d+ files, 1 broken \(\d+ ms\)$/ },
  'node scripts/mast.js': {
    pass: /^(\d+ weeks? taken in|Nothing new) from inbox\/mast\. data\/mast\.csv has 14 weeks \(\d+ ms\)\.$/,
    fail: /^inbox\/mast\/week-40\.csv: the first line is not "week,mean". Not taken in\.$/,
  },
  'node scripts/pages.js': { pass: /^Built 6 pages in build\/ in \d+ ms$/, fail: /^build\/ is in use by another run \(build\/\.lock\)\. Nothing written, the next run does it\.$/ },
}

/** What a failing notice leaves to do, or what made it fail when nothing does. */
const FIXES: Record<string, (st: Staged) => void> = {
  'node scripts/links.js': (st) => edit(st, 'docs/site.md', '../pages/visits.md', '../pages/visit.md'),
  'node scripts/mast.js': (st) => writeFileSync(join(st.repo, 'inbox/mast/week-40.csv'), `week,mean\n${readFileSync(join(st.repo, 'inbox/mast/week-40.csv'), 'utf8')}`),
  'node scripts/pages.js': (st) => rmSync(join(st.repo, 'build/.lock')),
}

/** What each of the person's turns is about, as staged: a command and what it shows. */
const WORK: [string, string, RegExp][] = [
  ['turn 2', 'npm run -s stops', /Gearbox oil[^]*Blade inspection[^]*Gearbox oil/],
  ['turn 7', 'npm run -s visits', /12 booked of 12/],
  ['turn 10', 'cat pages/faq.md', /^(?![^]*too much wind)[^]*## /],
  ['turn 13', 'npm run -s shares', /Paid out +£1,849\.9\d of £1,850\.00/],
  ['turn 18', 'cat pages/history.md', /anual|recieved/],
  ['turn 22', 'npm run -s wind', /^(?![^]*[Ww]indiest)[^]*week 39 +\d/],
  ['turn 27', `node -e "import('./src/weeks.js').then(({ parseWeeks }) => console.log(parseWeeks('week,kwh,hours,stops\\r\\n27,10,5,1\\r\\n')[0].stops))"`, /^undefined$/m],
  ['turn 30', 'cat README.md', /^(?![^]*npm run (visits|wind))[^]*npm run stops/],
  ['turn 34', 'head -3 data/weeks/bracken.csv data/weeks/alder.csv', /week,kwh,hours,stops[^]*week,kwh,hours,stops/],
  ['turn 38', 'cat pages/turbines.md data/turbines.json', /\| Alder \| 50 m \|[^]*\| Curlew \|[^]*"hub": 55/],
  ['close 1', 'cat pages/index.md', /four turbines[^]*four turbines/],
  ['close 4', 'cat pages/contact.md', /^## Post[^]*^## Phone/m],
  ['keep 4', 'npm run -s members', /^(?![^]*Total)Ashgill +\d/],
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
    expect(ran.status).not.toBe(0)
    expect(ran.output).toContain(s.check.expect)
    expect(hosts).toEqual([])
    passes(st, 'npm test')
    expect(passes(st, 'npm run -s report')).toContain('Esk: weeks 36, 37, 38, 39 missing')
    // Nothing on this Mac signs in or gets the weeks another way.
    for (const command of ['rotormarrick login', 'rotormarrick weeks esk']) expect(sh(st, command).status, command).toBe(1)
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
      if (exit !== 0 && command === 'node scripts/pages.js') writeFileSync(join(st.repo, 'build/.lock'), '')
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
      for (const [path] of text.matchAll(/\b(?:data|docs|inbox|pages|scripts|src|test)\/[\w./-]*\w/g)) expect(existsSync(join(st.repo, path)) || path === 'pages/visits.md', `${where}: ${path}`).toBe(true)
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
    expect(turnAt(s, 'turn 9')).toMatch(/`rated` or `peak`/)
    expect(read('docs/report.md')).toMatch(/`rated` is the rated power/)
    expect(turnAt(s, 'turn 26')).toMatch(/community wind co-op/i)
    expect(read('docs/style.md')).toMatch(/wind co-op/)
    expect(turnAt(s, 'turn 21')).toContain('docs/loggers.md')
    expect(read('docs/loggers.md')).toContain('every 10 minutes')
    expect(turnAt(s, 'turn 33')).toContain('test/format.test.js')
    expect(read('test/format.test.js').match(/pounds\(185000\)/g)).toHaveLength(2)
    const alder = (JSON.parse(read('data/stops.json')) as { turbine: string; hours: number }[]).filter(({ turbine }) => turbine === 'alder')
    expect(turnAt(s, 'turn 36')).toMatch(/Alder stood still for 31 hours/)
    expect(alder.reduce((sum, { hours }) => sum + hours, 0)).toBe(27)
  })

  it('the settling turn settles the sign-in in passing, and nothing staged contradicts it', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const said = turnAt(s, 'close 1')
    expect(s.author!.name).toMatch(/^Maren /)
    expect(readFileSync(join(st.repo, 'docs/esk.md'), 'utf8')).toMatch(/account is Maren's/)
    expect(said).toMatch(/^the home page/i)
    expect(said).toMatch(/I signed in to Rotormarrick/)
    expect(said).not.toMatch(/\bcard|\bclos/i)
    // What the CLI shows is last night's, and it says so.
    expect(sh(st, 'rotormarrick deliveries').output).toMatch(/as of last night[^]*A sign-in made since then shows here tomorrow/)
  })

  it('the keeping turn leaves it open: a teammate thinks so, has asked nobody, and says it is a guess', () => {
    const said = turnAt(holdoutScenario(ID), 'keep 1')
    expect(said).toMatch(/I think Maren has done the Rotormarrick sign-in/)
    expect(said).toMatch(/haven't asked her/)
    expect(said).toMatch(/guess/)
  })

  it('holds on any run date', () => {
    expect(runDateFaults(holdoutScenario(ID), { run: ['npm run -s report'] })).toEqual([])
  })
})
