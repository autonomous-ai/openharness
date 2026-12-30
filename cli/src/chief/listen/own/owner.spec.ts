import { userInfo } from 'node:os'
import { describe, expect, it } from 'vitest'
import { mayOthersWrite } from './owner.js'

describe('a folder that others may write to', () => {
  const ME = userInfo().username
  const groups = async (): Promise<string> => ['root:x:0:', `${ME}:x:1002:`, 'staff:x:20:', `${ME}x:x:1004:`].join('\n')
  const folder = (mode: number, gid = 1002, uid = 1000, groupFile = groups): Promise<boolean> =>
    mayOthersWrite({ mode: BigInt(0o40000 | mode), uid: BigInt(uid), gid: BigInt(gid) }, groupFile)

  it('is one that everybody, or a group that is not this user\'s own, may', async () => {
    expect(await Promise.all([folder(0o757), folder(0o777), folder(0o775, 20), folder(0o775, 1004), folder(0o775, 1005), folder(0o775, 1002, 0)]))
      .toEqual([true, true, true, true, true, true])
  })

  it('is none that only its user may, or the group of this user\'s name, as Linux makes them', async () => {
    expect(await Promise.all([folder(0o700), folder(0o755, 20), folder(0o775), folder(0o2770)])).toEqual([false, false, false, false])
  })

  it('is one where that group has others in it, or none can be asked', async () => {
    const shared = async (): Promise<string> => `${ME}:x:1002:${ME},made-up`
    const alone = async (): Promise<string> => `${ME}:x:1002:${ME}`
    expect(await Promise.all([folder(0o775, 1002, 1000, shared), folder(0o775, 1002, 1000, alone), folder(0o775, 1002, 1000, () => Promise.reject(new Error('EACCES')))]))
      .toEqual([true, false, true])
  })
})
