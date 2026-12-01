/** The `login` check with the real Codex 0.172, on a stub and logins of nobody's: whole, and once more with the control of (e)
 *  taken away. Run by hand (vitest.real.config.ts). */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Claim } from './checks/claim.js'
import { run } from './checks/login.js'
import { BASE, inFolder, STOPS } from './checks/stops.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return { PATH }
})

process.env.PATH = made.PATH
const real = await realCodex()

const CLEANUP = ['e · clear leaves the login', 'e · unlinkAuth takes the link alone', 'e · a whole pass takes the link alone']
const CLAIMS = [
  'a · a refresh writes through the link, whole',
  'a · a signal in its window leaves the link and a whole file: the new login, or the old one, which the server takes no more',
  "a · each request has the token of the login's file",
  'b · two links, each way',
  'b · a link and the owner, each way',
  'b · codex exec and codex app-server, each way',
  'd · a refused refresh leaves the same bytes in the same file',
  ...CLEANUP,
  ...STOPS.map((name) => `stop · ${name}`),
]
/** The most the whole takes, and the part that is asked again: what does not fit is not begun. With the version above they make
 *  1 + 73 + 4 starts of Codex at most. */
const WHOLE_MS = 235_000
const AGAIN_MS = 50_000

/** Where this spec's own folder lies, and a preflight's beside it: one that is cut leaves them. */
const folders = (): string[] => [BASE, '/private/tmp'].flatMap((at) => readdirSync(at).filter((name) => name.startsWith('work-')).map((name) => join(at, name)))
const before = folders()
const left = (): string[] => folders().filter((path) => !before.includes(path))

describe.skipIf(!real.ok)(`login, real Codex${real.why && ` (${real.why})`}`, () => {
  let whole: Claim[] = []
  let again: Claim[] = []
  let inside: string[] | undefined
  const lines: string[] = []

  async function all(base: string): Promise<void> {
    whole = await run((line) => lines.push(line), { base, ms: WHOLE_MS })
    again = await run(() => {}, { base, ms: AGAIN_MS, only: 'e', follow: () => {} })
    inside = readdirSync(base)
  }

  // The folder goes once all of it has ended, and stays where that was not seen: past the hook's own bound a Codex may run in it.
  beforeAll(() => inFolder(BASE, all), 300_000)

  afterAll(() => {
    for (const path of left()) console.error(`left · ${path}`)
  })

  it('makes each claim once, and no other', () => {
    expect(whole.map(({ name }) => name).sort()).toEqual([...CLAIMS].sort())
  })

  it.each(CLAIMS)('every claim is shown with a control that fired: %s', (name) => {
    expect(whole.find((claim) => claim.name === name)).toMatchObject({ shown: true, control: 'fired' })
  })

  it('says that two run at a time, and how long at most', () => {
    expect(lines).toContain("b · two Codex at a time, both of this check, on a login of nobody's and a stub: at most 40 s each")
  })

  it('says of each pair that it is clean, in order', () => {
    expect(lines.filter((line) => line.includes('pair'))).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `b · pair ${n} of 7 · clean`))
  })

  it.each(CLEANUP)('a claim with its control taken away is not shown: %s', (name) => {
    expect(again.find((claim) => claim.name === name)).toMatchObject({ shown: false, control: 'not fired' })
  })

  it('leaves nothing', () => {
    expect([inside, left()]).toEqual([[], []])
  })
})
