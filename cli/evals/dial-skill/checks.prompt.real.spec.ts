/** The eval's request against a stock one, with the real Codex 0.172 on a stub: six runs, one at a time, each in a home of
 *  its own. Run by hand (vitest.real.config.ts). */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Claim } from './checks/claim.js'
import { BASE, ROOT_LINES, run, type PromptOptions } from './checks/prompt.js'
import { Refused } from './lib/codex.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return { PATH }
})

process.env.PATH = made.PATH
const real = await realCodex()

const DIFFERS = "the eval's request differs from a stock one in the allowed classes alone"
const NAMES = "the eval's requests name neither the record, the origin, a denied path nor the account's home"

interface Ran { claims: Claim[]; lines: string[] }

/** The spec's own, so what a run leaves is seen, and removed. */
let base: string
let stays = false

/** The check. After a foreign fault nothing it made is removed: who was in that home may be there still. So it is while the
 *  check goes on: a Codex may still run past the bound of a test. */
async function ran(alter?: PromptOptions['alter']): Promise<Ran> {
  const lines: string[] = []
  stays = true
  try {
    const claims = await run((line) => lines.push(line), { base, ...alter && { alter } })
    stays = false
    return { claims, lines }
  } catch (error) {
    stays = error instanceof Refused && error.exit === 6
    throw error
  }
}

const named = ({ claims }: Ran, name: string): Claim | undefined => claims.find((claim) => claim.name === name)

describe.skipIf(!real.ok)(`the prompt, real Codex${real.why && ` (${real.why})`}`, () => {
  let plain: Ran
  let sentence: Ran
  let root: Ran

  beforeAll(async () => {
    base = mkdtempSync(join(BASE, 'work-'))
    plain = await ran()
    sentence = await ran((config) => config.replace('developer_instructions = "', 'developer_instructions = "Keep it short.\\n'))
    root = await ran((config, shape) => config.replace('writable roots are `', `writable roots are \`${shape.record}\`, \``))
  }, 300_000)

  afterAll(() => {
    if (stays) console.error(`left · ${base}`)
    else if (base) rmSync(base, { recursive: true, force: true })
  })

  it("the eval's request differs from a stock one only in the allowed classes", () => {
    expect(plain.lines.filter((line) => line.endsWith(' · not allowed'))).toEqual([])
    expect(named(plain, DIFFERS)).toMatchObject({ shown: true, control: 'fired' })
  })

  it.each(ROOT_LINES)('a root line that is expected is there, word for word: $text', ({ kind, text }) => {
    expect(plain.lines.filter((line) => line === `${kind} · roots:${text} · writable roots`)).toHaveLength(1)
  })

  it('with alter (one sentence more in developer_instructions) it is caught', () => {
    expect(named(sentence, DIFFERS)).toMatchObject({ shown: false, control: 'fired' })
    expect(sentence.lines).toContain('added · developer:text · not allowed')
  })

  it('with alter (the record named as a root) it is caught', () => {
    expect(named(root, DIFFERS)).toMatchObject({ shown: false, control: 'fired' })
    expect(root.lines).toContain('added · roots:`<root>/var` · not allowed')
    expect(named(root, NAMES)).toMatchObject({ shown: false, control: 'fired' })
  })

  it('what exec answers the async tools', () => {
    expect(plain.lines.filter((line) => line.startsWith('exec answers '))).toEqual([
      'exec answers send_message_to_user_async · {"accepted":true}', 'exec answers request_user_input_async · {"accepted":true}',
      'exec answers request_user_input · request_user_input is unavailable in Default mode',
    ])
  })

  it('every other claim is shown, each with a control that fired', () => {
    const other = plain.claims.filter(({ name }) => name !== DIFFERS)
    expect(other).toHaveLength(4)
    for (const claim of other) expect(claim, claim.name).toMatchObject({ shown: true, control: 'fired' })
  })

  it('makes six runs, each of which ends, and leaves nothing', () => {
    for (const { lines } of [plain, sentence, root]) expect(lines.filter((line) => line.startsWith('codex exec'))).toEqual(['codex exec · eval · 0', 'codex exec · stock · 0'])
    expect(readdirSync(base)).toEqual([])
  })
})
