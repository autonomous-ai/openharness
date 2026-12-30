import { describe, expect, it } from 'vitest'
import { mayOthersWrite } from './owner.js'

describe('a folder that others may write to', () => {
  const folder = (mode: number, uid = 1000, gid = 1000): boolean => mayOthersWrite({ mode: BigInt(0o40000 | mode), uid: BigInt(uid), gid: BigInt(gid) })

  it('is one that everybody, or a group with others in it, may', () => {
    expect([folder(0o757), folder(0o777), folder(0o775, 501, 20), folder(0o775, 0, 0)]).toEqual([true, true, true, true])
  })

  it('is none that only its user may, or the group that this user alone is in, as Linux makes them', () => {
    expect([folder(0o700), folder(0o755, 501, 20), folder(0o775), folder(0o2770)]).toEqual([false, false, false, false])
  })
})
