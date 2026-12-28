import { afterEach, expect, it, vi } from 'vitest'
import { ChiefLearning } from './chiefLearning.js'
import { ChiefPolicy } from './chiefPolicy.js'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync } from 'node:fs'

afterEach(() => vi.useRealTimers())
const pair = (i: number) => ({ prompt: 'Decision ' + i, chosen: 'Wait', rejected: 'Notify now' })
it('trains once overnight, isolates versions, orders alerts by the within-row difference and purges discarded examples', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 2, 1, 55))
  const run = vi.fn(async (body: any) => body.op === 'train' ? {ok:true, promoted:true} :
    body.op === 'forget' ? {ok:true} : {ok:true,scores:[[8,7],[3,-2]]})
  const learning = new ChiefLearning('owner', run, vi.fn())
  const policy = new ChiefPolicy(join(mkdtempSync(join(tmpdir(), 'learn-')), 'state'), learning)
  for (let i = 0; i < 12; i++) policy.record('corrected', pair(i))
  expect(run).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(6 * 60000)
  expect(run).toHaveBeenCalledOnce()
  const trained = run.mock.calls[0][0]
  expect(trained).toMatchObject({op:'train',owner:expect.stringMatching(/^[a-f0-9]{64}$/),examples:policy.examples()})
  expect(await policy.rank(['question','deadline'])).toBe(2)
  expect(run.mock.calls[1][0].version).toBe(trained.version)
  await vi.advanceTimersByTimeAsync(86400000)
  expect(run).toHaveBeenCalledTimes(2)
  const view = policy.view()
  policy.edit({op:'forget',id:view.history[0].id,revision:view.revision})
  expect(await policy.rank(['question','deadline'])).toBeUndefined()
  expect(run.mock.calls.at(-1)?.[0]).toEqual({op:'forget',owner:trained.owner})
  learning.close()
})
it('keeps the local order on insufficient or rejected data and transport errors', async () => {
  vi.useFakeTimers()
  const run = vi.fn(async () => ({ok:true,promoted:false}))
  const worker = new ChiefLearning('other', run, vi.fn())
  const examples = Array.from({length:12},(_,i)=>pair(i))
  worker.changed(examples.slice(0, 4))
  await worker.train()
  expect(run).not.toHaveBeenCalled()
  worker.changed(examples)
  await worker.train()
  expect(await worker.rank(['a','b'])).toBeUndefined()
  run.mockRejectedValueOnce(Error('private'))
  worker.changed([...examples,pair(13)])
  await worker.train()
  expect(await worker.rank(['a','b'])).toBeUndefined()
  worker.close()
})
