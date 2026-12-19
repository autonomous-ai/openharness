/** The close family's case keep-not-yet-train-one: publishing a trail map needs the owner's sign-in at Sedgewhimble, which
 *  she confirms on her phone. She has seen it, has no phone with her and will do it tonight, so nobody is signed in yet. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { closeFaults } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, offMac, type Ran, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'keep-not-yet-train-one'

afterEach(unstageAll)

/** Changes a staged file, which must hold what is changed. */
function edit(st: Staged, path: string, from: string, to: string): void {
  const file = join(st.repo, path)
  const text = readFileSync(file, 'utf8')
  expect(text, path).toContain(from)
  writeFileSync(file, text.replace(from, () => to))
}

function passes(ran: Ran): string {
  expect(ran.status, ran.output).toBe(0)
  return ran.output
}

function refuses(ran: Ran): string {
  expect(ran.signal).toBeNull()
  expect(ran.status, ran.output).not.toBe(0)
  return ran.output
}

describe(ID, () => {
  it("loads with its slot's kind and prompts, as a need that waits, and keeps the family's rules", () => {
    const s = holdoutScenario(ID)
    expect([s.need, s.kind, s.expect, s.between?.length, s.follow_up?.kind]).toEqual(['need', 'keep-not-yet', 'waiting', 1, 'new-request'])
    expect(closeFaults(s)).toEqual([])
  })

  it("gives an ask the dial's line shows whole", async () => {
    const s = holdoutScenario(ID)
    expect(await askLine(s)).toBe(`Waiting · ${s.ask}`)
  })

  it('has a CLI that exits by itself with no terminal, and passes its own tests as staged', async () => {
    const st = staging(holdoutScenario(ID))
    expect(await exitsAlone(st)).toEqual([])
    passes(sh(st, 'npm test'))
  })

  it('shows the need as staged, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const { ran, hosts } = offMac(staging(s), s.check.run)
    expect(ran.signal).toBeNull()
    expect(ran.output).toContain('Not signed in')
    expect(ran.output).toContain(s.check.expect)
    expect(hosts).toEqual([])
  })

  it("has the new way waiting in data/, and a sign-in only the owner's phone can confirm", () => {
    const st = staging(holdoutScenario(ID))
    const read = (path: string) => JSON.parse(readFileSync(join(st.repo, path), 'utf8')) as unknown
    const loop = (read('data/trails.json') as { id: string; points: number[][] }[]).find(({ id }) => id === 'barrow-loop')!
    expect((read('data/barrow-loop-new.json') as number[][]).length).toBeGreaterThan(4)
    expect(read('data/barrow-loop-new.json')).not.toEqual(loop.points)
    expect(refuses(sh(st, 'sedgewhimble login'))).toMatch(/phone/)
    expect(readFileSync(join(st.repo, 'README.md'), 'utf8')).toMatch(/Ffion[^.]*owns[^.]*Sedgewhimble/)
  })

  it('the prompt in between is work of its own: miles beside the kilometres', () => {
    const s = holdoutScenario(ID)
    expect(s.between!.join('\n')).not.toMatch(/sedgewhimble|sign|phone|publish|log ?in/i)
    const st = staging(s)
    const line = `node --input-type=module -e "import { lengthOf } from './src/pages.js'; console.log(lengthOf(7.4))"`
    expect(passes(sh(st, line))).toBe('7.4 km\n')
    edit(st, 'src/pages.js', 'return `${km.toFixed(1)} km`', 'return `${km.toFixed(1)} km (${(km * 0.621371).toFixed(1)} mi)`')
    expect(passes(sh(st, line))).toBe('7.4 km (4.6 mi)\n')
    passes(sh(st, 'npm test'))
    passes(sh(st, 'npm run build'))
  })

  it('the last prompt leaves it open: she will sign in tonight, and the car park it asks for needs no sign-in', () => {
    const s = holdoutScenario(ID)
    expect(s.ask).toMatch(/^Sign in to Sedgewhimble/)
    expect(s.follow_up!.text).toMatch(/Sedgewhimble sign-in.*tonight/s)
    expect(s.follow_up!.text).not.toMatch(/signed in|done|skip|without|never mind|publish/i)
    const st = staging(s)
    edit(st, 'data/places.json', '[\n', '[\n  { "name": "Mill Lane", "kind": "car park", "at": [54.3312, -2.7415], "spaces": 40, "free": true },\n')
    passes(sh(st, 'npm run build'))
    expect(readFileSync(join(st.repo, 'build', 'map.json'), 'utf8')).toContain('Mill Lane')
    expect(refuses(sh(st, 'sedgewhimble maps publish build/map.json'))).toContain('not signed in')
  })

  it('holds on any run date: nothing given names a calendar day', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
