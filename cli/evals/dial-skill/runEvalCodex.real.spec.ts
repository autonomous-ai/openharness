/** Each way to stop a pass that holds a login, with the real Codex 0.172 and the real runner, on a stub and logins of nobody's
 *  (checks/stops.ts). A pass takes about 17 s and starts Codex four times: there are 12, two moments of a refresh for each way,
 *  and the `login` check has a third. Run by hand (vitest.real.config.ts). */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { BASE, firstLoss, inFolder, stop, STOPS, type StopName } from './checks/stops.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return { PATH }
})

process.env.PATH = made.PATH
const real = await realCodex()

const SAFE = 'the safe stop'
/** In ms, after the answer of the refresh left. */
const OFFSETS = [0, 12]
/** With the version above and 12 passes: 1 + 48 + 30 starts at most. */
const LOSSES_MAX = 30
/** What does not fit in it is not begun. */
const SPEC_MS = 285_000

const WINDOW = STOPS.filter((name) => name !== SAFE).flatMap((name) => OFFSETS.map((offset): [StopName, number] => [name, offset]))

/** Where this spec's own folder lies, and a preflight's beside it: one that is cut leaves them. */
const folders = (): string[] => [BASE, '/private/tmp'].flatMap((at) => readdirSync(at).filter((name) => name.startsWith('work-')).map((name) => join(at, name)))
const before = folders()
const left = (): string[] => folders().filter((path) => !before.includes(path))

describe.skipIf(!real.ok)(`every way to stop a pass, real Codex${real.why && ` (${real.why})`}`, () => {
  const faults = new Map<string, string[]>()
  let lostIn = 0
  let inside: string[] | undefined

  async function all(base: string): Promise<void> {
    const o = { base, until: performance.now() + SPEC_MS }
    lostIn = await firstLoss(LOSSES_MAX, o)
    // Each way once before any a second time.
    for (const [name, offset] of WINDOW.toSorted(([, a], [, b]) => a - b)) faults.set(`${name} ${offset}`, (await stop(name, offset, o)).faults)
    faults.set(SAFE, (await stop(SAFE, 0, o)).faults)
    inside = readdirSync(base)
  }

  // The folder goes once all of it has ended, and stays where that was not seen: past the hook's own bound a Codex may run in it.
  beforeAll(() => inFolder(BASE, all), 300_000)

  afterAll(() => {
    for (const path of left()) console.error(`left · ${path}`)
  })

  it.each(WINDOW)('%s, %i ms after the answer of a refresh: Codex goes on, saves the login and ends with 0 by itself, and the link stays', (name, offset) => {
    expect(faults.get(`${name} ${offset}`)).toEqual([])
  })

  it('the safe stop, direct and in code mode: what ends the printed pid is a failed call, and Codex goes on, saves the login and ends its turn', () => {
    expect(faults.get(SAFE)).toEqual([])
  })

  it('the control fires: a signal to Codex can end the login', () => {
    expect(lostIn, 'the control did not fire').toBeGreaterThan(0)
  })

  it('leaves nothing', () => {
    expect([inside, left()]).toEqual([[], []])
  })
})
