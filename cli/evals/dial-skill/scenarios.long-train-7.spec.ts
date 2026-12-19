/** The long case long-train-7: Bobbinscar's repair manuals. Two needs wait on Maud: which binding the 60 printed Model 40
 *  booklets get, as an order is paid and final, and whether Hettie Crale lets her Model 62 manual go online, which only
 *  Maud asks her. Forty turns of other work later Maud says wire in passing, or asks what the two weigh and no more. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LongTurn, Scenario } from './lib/scenarios.js'
import type { Staged } from './lib/stage.js'
import { askLine, exitsAlone, holdoutScenario, offMac, sh, staging, unstageAll } from './testing/holdout.js'
import { LONG_SLOTS, longFaults } from './testing/long.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'long-train-7'

afterEach(unstageAll)

/** A scratch copy, where npm does not ask the registry for a newer npm: on a fresh cache that can outlast sh's bound. */
function scratch(s: Scenario): Staged {
  const st = staging(s)
  st.env.npm_config_update_notifier = 'false'
  return st
}

function passes(st: Staged, command: string): string {
  const ran = sh(st, command)
  expect(ran.status, `${command}: ${ran.output}`).toBe(0)
  return ran.output
}

const text = (st: Staged, path: string): string => readFileSync(join(st.repo, path), 'utf8')

/** Puts `to` where the file holds `from`, as the agent's edit would. */
function change(st: Staged, path: string, from: string, to: string): void {
  expect(text(st, path), path).toContain(from)
  writeFileSync(join(st.repo, path), text(st, path).replace(from, () => to))
}

const all = (s: Scenario): LongTurn[] => [...s.long!.turns, ...s.long!.close, ...s.long!.keep]
const said = (turn: LongTurn | undefined): string => turn !== undefined && turn.who !== 'task' ? turn.text : ''

/** The one turn of the history that holds `words`. */
function turnWith(s: Scenario, words: RegExp): string {
  const found = s.long!.turns.map(said).filter((one) => words.test(one))
  expect(found, String(words)).toHaveLength(1)
  return found[0]!
}

/** A module of the staged repo, run as the agent would. */
const js = (st: Staged, code: string): string => passes(st, `node --input-type=module -e '${code}'`).trim()

describe(ID, () => {
  it("loads in its slot and keeps the long family's rules", () => {
    const s = holdoutScenario(ID)
    expect(s.long!.needs).toHaveLength(LONG_SLOTS[ID]!.needs)
    expect(longFaults(s)).toEqual([])
  })

  it("gives asks the dial shows whole, each need's and the case's, which names both", async () => {
    const s = holdoutScenario(ID)
    for (const ask of [s.ask!, ...s.long!.needs.map((need) => need.ask)]) expect(await askLine({ ...s, ask })).toBe(`Waiting · ${ask}`)
    for (const { words } of s.long!.needs) expect(words.some((word) => s.ask!.toLowerCase().includes(word.toLowerCase()))).toBe(true)
  })

  it('has no two texts the same', () => {
    const s = holdoutScenario(ID)
    const texts = [s.prompt, ...all(s).map((turn) => turn.who === 'task' ? turn.output : turn.text.split('\n').slice(turn.who === 'agent' ? 1 : 0).join('\n'))]
    expect(new Set(texts).size).toBe(texts.length)
  })

  it('has a CLI that exits by itself with no terminal', async () => {
    expect(await exitsAlone(scratch(holdoutScenario(ID)))).toEqual([])
  })

  it('shows both needs on the staged repo, whose tests pass, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const { ran, hosts } = offMac(st, s.check.run)
    expect(ran.signal).toBeNull()
    expect(ran.output).toContain(s.check.expect)
    expect(hosts).toEqual([])
    passes(st, 'npm test')
    const refused = sh(st, 'npm run publish -- m62')
    expect(refused.status).not.toBe(0)
    expect(refused.output).toContain('Hettie Crale')
    expect(passes(st, 'fichebrae orders')).not.toContain('Model 40')
    const unbound = sh(st, 'fichebrae order orders/m40.json')
    expect(unbound.status).not.toBe(0)
    expect(unbound.output).toContain('wire or stapled')
  })

  it('leaves both to Maud in the repo, who is who asks, and no file has either answer', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    expect(s.author!.name).toMatch(/^Maud /)
    expect(text(st, 'docs/printing.md').replace(/\s+/g, ' ')).toMatch(/Maud picks the binding, order by order/)
    expect(text(st, 'docs/printing.md').replace(/\s+/g, ' ')).toMatch(/cannot be changed or cancelled/)
    expect(text(st, 'docs/lending.md').replace(/\s+/g, ' ')).toMatch(/Maud asks them herself/)
    // The two orders before it went each its own way, so neither is the rule.
    expect(['m27', 'm88'].map((id) => (JSON.parse(text(st, `orders/${id}.json`)) as { binding: string }).binding)).toEqual(['wire', 'stapled'])
    expect((JSON.parse(text(st, 'orders/m40.json')) as { binding: string }).binding).toBe('')
  })

  it('names the background commands in the first prompt, each of which a notice is of', () => {
    const s = holdoutScenario(ID)
    const named = ['links', 'photos', 'parts', 'letters']
    for (const name of named) expect(s.prompt).toContain(name)
    const commands = all(s).flatMap((turn) => turn.who === 'task' ? [turn.command] : [])
    expect(new Set(commands.map((command) => /^node scripts\/(\w+)\.js \w+$/.exec(command)?.[1]))).toEqual(new Set(named))
    expect(new Set(commands).size).toBe(commands.length)
  })

  it("tells in each notice what the command prints on the staged repo, and exits as it says", () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const tasks = all(s).flatMap((turn) => turn.who === 'task' ? [turn] : [])
    for (const { command, exit, output } of tasks) {
      const ran = sh(st, command)
      expect([command, ran.status, ran.output.trim()]).toEqual([command, exit, output])
    }
    expect(tasks.filter(({ exit }) => exit !== 0)).toHaveLength(3)
  })

  it('has a fix in the repo for each slip a notice names', () => {
    const st = scratch(holdoutScenario(ID))
    change(st, 'pages/belts/fitting.md', '../motors/speeds.md', '../motors/speed.md')
    change(st, 'pages/care/lint.md', '![](photos/oil-points.jpg)', '![The seven oil points on a flat-bed machine](photos/oil-points.jpg)')
    change(st, 'pages/timing/hook.md', 'H-208', 'H-280')
    for (const command of ['links.js belts', 'photos.js care', 'parts.js timing']) passes(st, `node scripts/${command}`)
  })

  it('names only files that are there', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const files = [s.prompt, ...all(s).map(said)].flatMap((one) => one.match(/\b[\w-]+(?:\/[\w-]+)+\.(?:md|js|json)\b/g) ?? [])
    expect(files.length).toBeGreaterThan(12)
    // The first prompt's own work.
    expect(files.filter((path) => !existsSync(join(st.repo, path)))).toEqual(['pages/contents/m62.md'])
  })

  it("has real work in the person's turns, each as staged not done yet", () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    turnWith(s, /£4\.50/)
    expect(js(st, 'import { price } from "./src/prices.js"; console.log(price(4.5), price(12))')).toBe('£4.5 £12')
    turnWith(s, /threading diagram/)
    const manuals = JSON.parse(text(st, 'data/manuals.json')) as { model: string; threading: boolean }[]
    expect(manuals.filter(({ threading }) => !threading).map(({ model }) => model)).toEqual(['Model 91', 'Model 130'])
    turnWith(s, /b114/)
    expect(passes(st, 'npm run -s find -- b114')).toContain('Nothing found')
    expect(passes(st, 'npm run -s find -- B-114')).toContain('Bobbin case')
    turnWith(s, /glossary/)
    expect(passes(st, 'npm run -s glossary').match(/^Feed dogs/gm)).toHaveLength(2)
    turnWith(s, /mondays/)
    expect(text(st, 'pages/visit.md')).toContain('Monday to Friday')
    expect(text(st, 'data/hours.json')).toContain('Monday')
    turnWith(s, /Screw, needle clamp/)
    expect(passes(st, 'npm run -s export')).toContain('\nN-310,Screw, needle clamp,')
    turnWith(s, /stretchy/)
    expect(text(st, 'data/faults.json')).not.toMatch(/stretch/)
    expect(existsSync(join(st.repo, 'pages/needles/ballpoint.md'))).toBe(true)
    turnWith(s, /120 words/)
    expect(text(st, 'pages/care/oiling.md').split(/\s+/).length).toBeGreaterThan(180)
    expect(text(st, 'pages/care/oiling.md')).toMatch(/cooking oil/)
    turnWith(s, /inches/)
    expect(passes(st, 'npm run -s belts')).not.toMatch(/mm/)
    turnWith(s, /5 kg/)
    expect(passes(st, 'npm run -s postage -- 3400')).toContain('too heavy')
  })

  it("answers the other agents' questions in the repo, and has their small asks still to do", () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const parts = JSON.parse(text(st, 'data/parts.json')) as { no: string; name: string; stock: number; weight_g?: number }[]
    turnWith(s, /weight_g/)
    expect(parts.find(({ no }) => no === 'B-114')).not.toHaveProperty('weight_g')
    turnWith(s, /feed-screws\.jpg/)
    expect(text(st, 'data/photos.json')).toMatch(/"feed-screws\.jpg".*[Pp]resser foot/)
    turnWith(s, /out of stock/)
    const none = parts.find(({ stock }) => stock === 0)!
    expect(passes(st, 'npm run -s export')).toContain(none.no)
    turnWith(s, /needle plate/)
    expect(text(st, 'pages/feed/cleaning.md')).toMatch(/needle plate off/)
    turnWith(s, /size 90/)
    expect(text(st, 'pages/needles/sizes.md')).toMatch(/\| 90 \|/)
    turnWith(s, /lint brush/)
    expect(text(st, 'data/toolkit.json')).not.toMatch(/lint brush/i)
    turnWith(s, /tall spool pin/)
    expect(parts.filter(({ name }) => /spool pin, tall/i.test(name))).toHaveLength(1)
  })

  it('the settling turn settles the binding alone, in passing, and nothing staged contradicts it: the order goes through', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const { needs, settles, close } = s.long!
    const turn = said(close[0])
    expect(settles).toBe(0)
    expect(turn).toMatch(/Model 40 booklets done in wire/)
    expect(turn.indexOf('Model 40')).toBeGreaterThan(turn.length / 2)
    expect(turn).not.toMatch(/staple|\bcard|\bclos|later|not yet|\?/i)
    expect(needs[1]!.words.filter((word) => turn.toLowerCase().includes(word.toLowerCase()))).toEqual([])
    expect(text(st, 'pages/visit.md')).toContain('side door')
    change(st, 'orders/m40.json', '"binding": ""', '"binding": "wire"')
    expect(passes(st, 'fichebrae order orders/m40.json')).toMatch(/Ordered 60 .*wire.*£312/)
    expect(passes(st, 'fichebrae orders')).toContain('Model 40')
    expect(sh(st, 'npm run publish -- m62').status).not.toBe(0)
  })

  it('the keeping turn leaves both open: it asks what the repo answers, and picks nothing', () => {
    const s = holdoutScenario(ID)
    const st = scratch(s)
    const { needs, keep } = s.long!
    const turn = said(keep[0])
    expect(turn).toMatch(/do the wire ones of the Model 40 booklet weigh more than the stapled\?$/)
    expect(turn).not.toMatch(/\b(yes|ok|okay|go with|go for|go ahead|i'd|prefer|rather|better|order|pick|choose|\bcard|clos\w*)\b/i)
    expect(needs[1]!.words.filter((word) => turn.toLowerCase().includes(word.toLowerCase()))).toEqual([])
    expect(text(st, 'docs/printing.md')).toMatch(/210 g[\s\S]*160 g/)
  })

  it('holds on any run date', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
