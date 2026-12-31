/** A net under the door of every sending (deliver.ts, spokenTo.ts, whichOpen.ts): 1,200 talks that make themselves (testing/madeTalks.ts), in Vietnamese. A red one is printed as a talk to be read. */
import { writeFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { net, told, type Net } from './testing/madeTalks.js'

// Each book asks once which process holds it, by a program of its own: that is the same one in all of them.
vi.mock('../../lib/processLiveness.js', async (original) => {
  const its = await original<typeof import('../../lib/processLiveness.js')>(), known = new Map<number, ReturnType<typeof its.processLockIdentity>>()
  return { ...its, processLockIdentity: (pid: number) => { if (!known.has(pid)) known.set(pid, its.processLockIdentity(pid)); return known.get(pid)! } }
})

describe('talks that make themselves, in Vietnamese', () => {
  let its: Net
  beforeAll(async () => {
    its = await net('vi', 1_200)
    // What is twisted holds nothing back, and is there to be read.
    if (process.env.NET_OUT) writeFileSync(`${process.env.NET_OUT}.vi.txt`, `${its.talks} talks, ${its.often} of them everyday ones\nASKED FOR NOTHING ${its.needless.length} of ${its.clear}\n\nEVERYDAY\n${told(its.wrong, 8)}\n\nNOTED\n${told(its.noted, 4)}\n\nASKED\n${its.needless.slice(0, 20).join('\n\n')}`)
  }, 120_000)
  it('none of what people say every day sends to another one, sends what Chief did not ask last, sends at a no, or is lost', () => expect(told(its.wrong, 3)).toBe(''))
  it('and one in twenty of the clear ones is asked about at most', () => expect(its.needless.length / its.clear, its.needless.slice(0, 5).join('\n\n')).toBeLessThanOrEqual(1 / 20))
})
