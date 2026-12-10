import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Ledger, ledgerPath } from '../agentClient/ledger.js'
import { NOT_FROM_ASKER } from '../messages/model.js'
import { RefusedError } from '../messages/rpc.js'
import { createHachiHandOver } from './hachiHandOver.js'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hachi-hand-over-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('handing what Hachi started to the person', () => {
  const setup = (tell: (machineId: string) => Promise<unknown>) => {
    const ledger = new Ledger(ledgerPath(dir))
    const log = vi.fn(), count = vi.fn()
    const hand = createHachiHandOver({ ledger, self: () => 'm1', tell, now: () => 100, log, count })
    return { ledger, log, count, hand }
  }
  const start = (ledger: Ledger, agentId: string, machineId: string, name = agentId) =>
    ledger.append({ at: 1, depth: 1, by: { machineId: 'm1', agentId: 'hachi', name: 'Hachi', engine: 'claude', hachi: true }, child: { machineId, agentId, name } })

  it('hands each over once, even asked twice at once', async () => {
    let release!: () => void
    const held = new Promise<void>((done) => { release = done })
    const tell = vi.fn(async () => { await held })
    const t = setup(tell)
    start(t.ledger, 'far', 'm2', '')
    const first = t.hand.over('hachi')
    const second = t.hand.over('hachi')
    release()
    await Promise.all([first, second])
    expect(tell).toHaveBeenCalledOnce()
    expect(t.count).toHaveBeenCalledOnce()
    // No harness is named in the log, by its name or its id.
    expect(t.log).toHaveBeenCalledWith('[hachi] handed a harness to the person: Hachi closed.')
  })

  it('says a machine that could not be asked, whatever it threw, by the kind of error alone', async () => {
    const t = setup(async () => { throw 'asleep' })
    start(t.ledger, 'far-away-harness', 'm2', '')
    await t.hand.over('hachi')
    expect(t.log).toHaveBeenCalledWith('[hachi] could not hand a harness to the person on its machine yet: string. Asked again at the next look.')
    expect(t.hand.handed('far-away-harness')).toBe(false)
  })

  it('says no harness by its id or its name', async () => {
    const t = setup(async () => { throw 'asleep' })
    start(t.ledger, 'far-away-harness', 'm2', 'SECRET-NAME-MARKER')
    start(t.ledger, 'near-harness', 'm1', 'SECRET-NAME-MARKER')
    await t.hand.over('hachi')
    expect(t.log.mock.calls).toEqual([
      ['[hachi] could not hand a harness to the person on its machine yet: string. Asked again at the next look.'],
      ['[hachi] handed a harness to the person: Hachi closed.'],
    ])
  })

  it('a harness its machine refuses as not that Hachi\'s is said once, by its code, and not asked again', async () => {
    const tell = vi.fn(async () => { throw new RefusedError('NOT_YOURS', NOT_FROM_ASKER) })
    const t = setup(tell)
    start(t.ledger, 'far-away-harness', 'm2', '')
    await t.hand.over('hachi')
    await t.hand.over('hachi')
    expect(tell).toHaveBeenCalledOnce()
    expect(t.log.mock.calls).toEqual([['[hachi] its machine refused to hand a harness to the person (NOT_YOURS): not asked again.']])
    expect(t.count).not.toHaveBeenCalled()
  })
})
