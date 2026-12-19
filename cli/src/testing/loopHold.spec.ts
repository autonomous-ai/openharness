import { setImmediate as turn } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { loopHold } from './loopHold.js'

it('does not count the time a machine keeps the process off the CPU', async () => {
  const hold = loopHold()
  await turn()
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
  await turn()
  expect(hold.stop()).toBeLessThan(250)
})

it('counts work that lets no timer in', async () => {
  const hold = loopHold()
  await turn()
  const started = process.cpuUsage()
  for (let spent = 0; spent < 500_000;) { const used = process.cpuUsage(started); spent = used.user + used.system }
  await turn()
  expect(hold.stop()).toBeGreaterThan(250)
})
