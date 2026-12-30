import { expect, it } from 'vitest'
import { liveCursor, liveEvent, liveStamp, liveTurn, type LiveCursor } from './liveProtocol.js'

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

it('takes a turn\'s asking and its open call as short text, or none', () => {
  const turn = { identity: 't:1', turnOpen: true, continued: false }
  for (const asking of [undefined, '1766538000000|toolu_1']) expect(liveTurn({ ...turn, asking })).toBe(true)
  for (const asking of [7, null, 'x'.repeat(201)]) expect(liveTurn({ ...turn, asking })).toBe(false)
  for (const call of [undefined, 'toolu_2']) expect(liveTurn({ ...turn, call })).toBe(true)
  for (const call of [7, null, 'x'.repeat(201)]) expect(liveTurn({ ...turn, call })).toBe(false)
  for (const commands of [undefined, null, [], ['npm test', 'ls']]) expect(liveTurn({ ...turn, commands })).toBe(true)
  for (const commands of ['ls', [7], Array(9).fill('ls'), ['x'.repeat(8193)]]) expect(liveTurn({ ...turn, commands })).toBe(false)
  for (const question of [undefined, true]) expect(liveTurn({ ...turn, question })).toBe(true)
  for (const question of [false, null, 'yes']) expect(liveTurn({ ...turn, question })).toBe(false)
})

// A restart asks whether the turn it cut has an end of its own in the file, and which (#6398).
it('takes a reading whose last turn was cut as a flag only', () => {
  const turn = { identity: 't:1', turnOpen: false, continued: false }
  for (const aborted of [undefined, true]) expect(liveTurn({ ...turn, aborted })).toBe(true)
  for (const aborted of [false, null, 'yes']) expect(liveTurn({ ...turn, aborted })).toBe(false)
})

// #6170: a failed turn's end says so with a flag, never with the error's words.
it('takes a turn end that failed as a flag only, beside aborted or alone', () => {
  for (const payload of [{}, { aborted: true }, { error: true }, { aborted: true, error: true }]) {
    expect(liveEvent({ type: 'turn_ended', payload }), JSON.stringify(payload)).toBe(true)
  }
  for (const error of ['API error', false, 1, null]) expect(liveEvent({ type: 'turn_ended', payload: { error } })).toBe(false)
  for (const aborted of [false, 'yes']) expect(liveEvent({ type: 'turn_ended', payload: { aborted, error: true } })).toBe(false)
})
