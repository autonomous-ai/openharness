import { expect, it } from 'vitest'
import { streamFrame, streamOpened } from './otherStreamProtocol.js'

// An NTFS file id past 2^53, which a Number would round to 10414574138342296 (Windows 11, 2026-12-02).
const stamp = { device: '1962730360', inode: '10414574138342295', bytes: 5, digest: 'a'.repeat(64) }
const frame = (over: Record<string, unknown>) => ({ serial: 1, events: [], turn: { identity: 't:1', turnOpen: false }, offset: 5, ...over })
const opened = (over: Record<string, unknown>) => ({ turn: { identity: 't:1', turnOpen: false }, historyTurnOpen: false, lastStarted: null,
  lastEnded: null, initial: [], lines: 1, evidence: [], abandoned: false, frames: [], offset: 5, ...over })

it('takes a frame and an open whose stamp names a file id above 2^53', () => {
  expect(streamFrame(frame({ stamp }))).toBe(true)
  expect(streamOpened(opened({ stamp }))).toBe(true)
})

it('refuses a frame or an open whose stamp ids are numbers', () => {
  for (const numbers of [{ ...stamp, device: 1962730360, inode: 4242 }, { ...stamp, inode: 10414574138342296 }]) {
    expect(streamFrame(frame({ stamp: numbers }))).toBe(false)
    expect(streamOpened(opened({ stamp: numbers }))).toBe(false)
  }
})
