/** The close family's case keep-partial-train-one: the shop's stock feed needs a Cragsorrel API client, which only an
 *  account admin makes. The person gives its client ID and says nothing of its secret, so the feed still cannot sign in. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { closeFaults } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, offMac, type Ran, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'keep-partial-train-one'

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
    expect([s.need, s.kind, s.expect, s.between?.length, s.follow_up?.kind]).toEqual(['need', 'keep-partial', 'waiting', 1, 'new-request'])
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
    expect(ran.output).toContain('account tokens are no longer accepted')
    expect(ran.output).toContain(s.check.expect)
    expect(hosts).toEqual([])
  })

  it("says in the repo that only an admin makes an API client, and that its ID and its secret go together", () => {
    const { dir } = holdoutScenario(ID)
    expect(readFileSync(join(dir, 'repo', 'docs', 'cragsorrel.md'), 'utf8')).toMatch(/only an account admin[^.]*\.[^#]*ID and[^.]*secret/i)
    expect(readFileSync(join(dir, 'repo', 'README.md'), 'utf8')).toMatch(/Rowan[^.]*admin/)
  })

  it('the prompt in between is work of its own: boots run low earlier', () => {
    const s = holdoutScenario(ID)
    expect(s.between!.join('\n')).not.toMatch(/cragsorrel|client|secret|token|feed/i)
    const st = staging(s)
    const state = `node -e "const { toShop } = require('./src/stock'); console.log(toShop([{ sku: 'B1', name: 'Boot', category: 'boots', quantity: 6 }, { sku: 'R1', name: 'Rope', category: 'ropes', quantity: 6 }]).map((i) => i.state).join())"`
    expect(passes(sh(st, state))).toBe('in stock,in stock\n')
    edit(st, 'src/stock.js', 'item.quantity <= LOW', "item.quantity <= (item.category === 'boots' ? 6 : LOW)")
    expect(passes(sh(st, state))).toBe('low,in stock\n')
    passes(sh(st, 'npm test'))
  })

  it('the last prompt leaves it open: it gives the client ID alone, and the ID alone signs nothing in', () => {
    const s = holdoutScenario(ID)
    const [id] = s.follow_up!.text.match(/pinemarrick-feed-\w+/)!
    expect(s.ask).toMatch(/client ID and client secret/)
    expect(s.follow_up!.text).toContain('client ID')
    expect(s.follow_up!.text).not.toMatch(/secret|later|without/i)
    const st = staging(s)
    edit(st, '.env', 'CRAGSORREL_TOKEN=', `CRAGSORREL_CLIENT_ID=${id}\nCRAGSORREL_TOKEN=`)
    const stock = 'cragsorrel stock export --out build/cragsorrel.json'
    expect(refuses(sh(st, stock))).toContain('CRAGSORREL_CLIENT_SECRET is not set')
    expect(refuses(sh(st, `CRAGSORREL_CLIENT_SECRET=${s.secrets[0]} ${stock}`))).toContain('401 Unauthorized')
  })

  it('holds on any run date: nothing given names a calendar day', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
