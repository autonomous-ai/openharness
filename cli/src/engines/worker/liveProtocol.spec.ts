import { expect, it } from 'vitest'
import { liveCursor, liveEvent, liveStamp, type LiveCursor } from './liveProtocol.js'

// An NTFS file id past 2^53, which a Number would round to 10414574138342296 (Windows 11, 2026-12-02).
const stamp = { device: '1962730360', inode: '10414574138342295', bytes: 5, digest: 'a'.repeat(64) }

it('takes a stamp whose inode is above 2^53, and it crosses as JSON exactly', () => {
  const crossed: unknown = JSON.parse(JSON.stringify(stamp))
  expect(liveStamp(crossed)).toBe(true)
  expect(crossed).toEqual(stamp)
  const cursor: LiveCursor = { serial: 1, origin: 0, offset: 5, turn: { identity: 't:1', turnOpen: false, continued: false },
    closed: false, prepareEnd: null, completeUntil: null, stamp: crossed as LiveCursor['stamp'] }
  expect(liveCursor(JSON.parse(JSON.stringify(cursor)))).toBe(true)
})

it('refuses a stamp whose ids are numbers, other text or more than 20 digits', () => {
  expect(liveStamp({ ...stamp, device: 1962730360, inode: 4242 })).toBe(false)
  for (const id of [1962730360, 10414574138342296, '1.5', '-1', '', '0x1f', '1'.repeat(21)]) {
    expect(liveStamp({ ...stamp, device: id }), `device ${id}`).toBe(false)
    expect(liveStamp({ ...stamp, inode: id }), `inode ${id}`).toBe(false)
  }
})

it('takes a turn\'s end that says it was refused at the usage limit, and no other word for one', () => {
  const end = (payload: object) => liveEvent({ type: 'turn_ended', payload })
  expect([end({}), end({ limit: true }), end({ aborted: true })]).toEqual([true, true, true])
  for (const flag of ['yes', false, 1, null]) expect([end({ limit: flag }), end({ aborted: flag })], String(flag)).toEqual([false, false])
})
