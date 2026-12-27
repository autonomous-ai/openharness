import { expect, it } from 'vitest'
import { createLane } from './stampLane.js'

it('runs at most its limit at a time, in order, and a failure gives its place back', async () => {
  const { run: lane, idle } = createLane(2)
  const started: number[] = [], finish: Array<(fail?: boolean) => void> = []
  const jobs = [0, 1, 2, 3].map((n) => lane(() => new Promise<number>((resolve, reject) => {
    started.push(n)
    finish[n] = (fail) => fail ? reject(new Error('no')) : resolve(n)
  })))
  await Promise.resolve()
  expect(started).toEqual([0, 1])
  finish[1]!(true)
  await expect(jobs[1]).rejects.toThrow('no')
  await expect.poll(() => started).toEqual([0, 1, 2])
  finish[0]!()
  await expect.poll(() => started).toEqual([0, 1, 2, 3])
  let quiet = false
  const settled = idle().then(() => { quiet = true })
  finish[2]!()
  await jobs[2]
  expect(quiet).toBe(false)
  finish[3]!()
  await settled
  expect(await Promise.all([jobs[0], jobs[2], jobs[3]])).toEqual([0, 2, 3])
  // Every place is free again.
  let ran = 0
  await Promise.all([lane(async () => { ran++ }), lane(async () => { ran++ })])
  expect(ran).toBe(2)
})
