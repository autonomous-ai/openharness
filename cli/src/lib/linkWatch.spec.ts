/** What is, and is not, a far end gone silent (linkWatch.ts). How soon each link is back: linkBack.spec.ts. */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { AFTER_LATE_MS, ANSWER_OVERDUE_MS, GIVEN_UP_WITHIN_MS, watchAnswers } from './linkWatch.js'

const PING_OVERDUE_MS = 6_000

/** A socket that says nothing unless the test does. */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1
  readyState = 0
  net = { bytesWritten: 0, bytesRead: 0 }
  ping = vi.fn()
  terminate = vi.fn(() => { this.readyState = 3; this.emit('close', 1006) })
  open(): void { this.emit('upgrade', { socket: this.net }); this.readyState = 1; this.emit('open') }
}

let ws: FakeSocket
/** What the watch said when it gave the link up: when it was last heard. */
let silent: number[]
const watch = () => watchAnswers(ws as unknown as WebSocket, PING_OVERDUE_MS, (heardAt) => { silent.push(heardAt) })
/** Lets time pass, and what was due look (it looks a turn after its timer). */
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await new Promise((resolve) => setImmediate(resolve))
}
/** Nothing is heard: how long until the link is given up. */
const goneAfter = async (answers: ReturnType<typeof watch>): Promise<number> => {
  answers.asked()
  let ms = 0
  while (!ws.terminate.mock.calls.length && ms < 120_000) { await pass(500); ms += 500 }
  return ms
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  // Given up as soon as may be, unless the test says otherwise.
  vi.spyOn(Math, 'random').mockReturnValue(0)
  ws = new FakeSocket()
  silent = []
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('an answer that is overdue', () => {
  it('is asked for once more, and the link is given up when that brings nothing', async () => {
    const answers = watch()
    ws.open()
    answers.asked()
    await pass(ANSWER_OVERDUE_MS - 1)
    expect(ws.ping).not.toHaveBeenCalled()
    await pass(1)
    expect(ws.ping).toHaveBeenCalledTimes(1)
    await pass(PING_OVERDUE_MS - 1)
    expect(ws.terminate).not.toHaveBeenCalled()
    await pass(1)
    expect(ws.terminate).toHaveBeenCalledTimes(1)
    expect(silent).toEqual([Date.now() - ANSWER_OVERDUE_MS - PING_OVERDUE_MS])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not given up by all links at the same moment', async () => {
    const answers = watch()
    ws.open()
    vi.mocked(Math.random).mockReturnValue(0.5)
    expect(await goneAfter(answers)).toBe(ANSWER_OVERDUE_MS + PING_OVERDUE_MS + GIVEN_UP_WITHIN_MS / 2)
  })

  it.each(['message', 'ping', 'pong'])('a %s is an answer, before the ping or after it', async (frame) => {
    const answers = watch()
    ws.open()
    answers.asked()
    await pass(1_000)
    ws.emit(frame, Buffer.alloc(0))
    await pass(60_000)
    expect(ws.ping).not.toHaveBeenCalled()
    answers.asked()
    await pass(ANSWER_OVERDUE_MS + 1_000)
    ws.emit(frame, Buffer.alloc(0))
    await pass(60_000)
    expect(ws.ping).toHaveBeenCalledTimes(1)
    expect(ws.terminate).not.toHaveBeenCalled()
  })

  it('a second question while one waits does not start the wait over', async () => {
    const answers = watch()
    ws.open()
    answers.asked()
    await pass(2_000)
    answers.asked()
    await pass(1_000)
    expect(ws.ping).toHaveBeenCalledTimes(1)
  })

  it('nothing is waited for on a socket not open, closed or stopped', async () => {
    const answers = watch()
    answers.asked()
    expect(vi.getTimerCount()).toBe(0)
    ws.open()
    answers.asked()
    answers.stop()
    expect(vi.getTimerCount()).toBe(0)
    answers.asked()
    ws.emit('close', 1000)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('what says nothing of the far end', () => {
  /** This process slept or was held for `ms`: the time went on and no timer ran. */
  const held = (ms: number): void => {
    vi.setSystemTime(Date.now() + ms)
  }

  it.each([['the ping', 0], ['the verdict', 1]])('%s that comes late: nothing is judged until the network had time to be back', async (_what, waits) => {
    const answers = watch()
    ws.open()
    answers.asked()
    for (let nth = 0; nth < waits; nth++) await pass(ANSWER_OVERDUE_MS)
    held(60_000)
    await pass(PING_OVERDUE_MS)
    expect(ws.terminate).not.toHaveBeenCalled()
    expect(ws.ping).toHaveBeenCalledTimes(waits)
    answers.asked()
    expect(vi.getTimerCount()).toBe(0)
    await pass(AFTER_LATE_MS)
    answers.asked()
    await pass(ANSWER_OVERDUE_MS)
    await pass(PING_OVERDUE_MS)
    expect(ws.terminate).toHaveBeenCalledTimes(1)
  })

  it('the owner\'s timer that comes late: its question is not judged, the next one is', async () => {
    const answers = watch()
    ws.open()
    await pass(20_000)
    held(30_000)
    await pass(20_000)
    answers.ticked(20_000)
    expect(vi.getTimerCount()).toBe(0)
    await pass(20_000)
    answers.ticked(20_000)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('a question asked before the late timer is noticed', async () => {
    const answers = watch()
    ws.open()
    held(30_000)
    answers.asked()
    answers.ticked(20_000)
    await pass(ANSWER_OVERDUE_MS)
    await pass(PING_OVERDUE_MS)
    expect(ws.terminate).not.toHaveBeenCalled()
  })

  it('a sleep counts in when the link was last heard, where the clock of the timers stood still', async () => {
    const answers = watch()
    ws.open()
    const heardAt = Date.now()
    answers.ticked(20_000)
    held(600_000)
    answers.ticked(20_000)
    await pass(AFTER_LATE_MS)
    await goneAfter(answers)
    expect(silent).toEqual([heardAt])
  })

  it('the sleep is not taken for a slow answer', async () => {
    const answers = watch()
    ws.open()
    answers.asked()
    held(30_000)
    const real = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => real() + 30_000)
    answers.ticked(20_000)
    ws.emit('pong', Buffer.alloc(0))
    await pass(AFTER_LATE_MS)
    answers.asked()
    await pass(ANSWER_OVERDUE_MS)
    expect(ws.ping).toHaveBeenCalledTimes(1)
  })

  it('an answer that is here and not read yet, as the timer runs before it', async () => {
    const answers = watch()
    ws.open()
    answers.asked()
    await pass(ANSWER_OVERDUE_MS)
    vi.advanceTimersByTime(PING_OVERDUE_MS)
    ws.emit('pong', Buffer.alloc(0))
    await pass(0)
    expect(ws.terminate).not.toHaveBeenCalled()
  })
})

describe('a link that is slow and well', () => {
  /** Asks, and hears the answer [took] later. */
  const answeredAfter = async (answers: ReturnType<typeof watch>, took: number): Promise<void> => {
    answers.asked()
    for (let left = took; left > 0; left -= 500) await pass(Math.min(left, 500))
    ws.emit('pong', Buffer.alloc(0))
  }

  it('is kept as its answers come later and later', async () => {
    const answers = watch()
    ws.open()
    for (const took of [500, 2_000, 5_000, 9_000, 16_000, 25_000]) await answeredAfter(answers, took)
    expect(ws.terminate).not.toHaveBeenCalled()
  })

  it('is sent no ping more once its time is known', async () => {
    const answers = watch()
    ws.open()
    for (let ask = 0; ask < 10; ask++) await answeredAfter(answers, 5_000)
    expect(ws.ping).toHaveBeenCalledTimes(1)
  })

  it('is known by the ping it was asked with, where the question itself has no answer', async () => {
    const answers = watch()
    ws.open()
    // Each ping is answered: after 5 s, and later 9.
    let pongAfter = 5_000
    ws.ping.mockImplementation((data: string) => { setTimeout(() => ws.emit('pong', Buffer.from(data)), pongAfter) })
    answers.asked()
    for (let second = 0; second < 30; second++) await pass(1_000)
    pongAfter = 9_000
    answers.asked()
    for (let second = 0; second < 30; second++) await pass(1_000)
    expect(ws.ping).toHaveBeenCalledTimes(2)
    expect(ws.terminate).not.toHaveBeenCalled()
  })

  it('is known by a ping\'s answer that comes after other frames', async () => {
    const answers = watch()
    ws.open()
    for (let round = 0; round < 2; round++) {
      answers.ticked(20_000)
      await pass(1_000)
      ws.emit('message')
      await pass(9_000)
      ws.emit('pong', Buffer.alloc(0))
      await pass(10_000)
    }
    answers.ticked(20_000)
    for (let second = 0; second < 10; second++) await pass(1_000)
    expect(ws.ping).not.toHaveBeenCalled()
  })

  it('once, and then well for an hour, is soon seen gone', async () => {
    const answers = watch()
    ws.open()
    answers.asked()
    await pass(ANSWER_OVERDUE_MS)
    for (let second = 0; second < 8; second++) { await pass(1_000); ws.emit('message') }
    ws.emit('pong', Buffer.from('again'))
    for (let minute = 0; minute < 60; minute++) { await pass(60_000); ws.emit('ping') }
    ws.ping.mockClear()
    answers.asked()
    await pass(ANSWER_OVERDUE_MS)
    expect(ws.ping).toHaveBeenCalledTimes(1)
    // And is kept, as slow as it was.
    await pass(8_000)
    ws.emit('pong', Buffer.from('again'))
    await pass(30_000)
    expect(ws.terminate).not.toHaveBeenCalled()
  })

  it('is known by its dial', async () => {
    const answers = watch()
    await pass(12_000)
    ws.open()
    answers.asked()
    await pass(11_999)
    expect(ws.ping).not.toHaveBeenCalled()
    await pass(1)
    expect(ws.ping).toHaveBeenCalledTimes(1)
  })

  it('that is quick again is soon seen gone again', async () => {
    const answers = watch()
    ws.open()
    await answeredAfter(answers, 5_000)
    for (let minute = 0; minute < 11; minute++) {
      await answeredAfter(answers, 100)
      await pass(60_000)
    }
    expect(await goneAfter(answers)).toBe(ANSWER_OVERDUE_MS + PING_OVERDUE_MS)
  })

  it('now and then is kept: a quick answer does not make the next slow one a silence', async () => {
    const answers = watch()
    ws.open()
    await answeredAfter(answers, 8_000)
    await pass(60_000)
    await answeredAfter(answers, 100)
    await pass(60_000)
    await answeredAfter(answers, 12_000)
    expect(ws.terminate).not.toHaveBeenCalled()
  })
})

describe('a link with much on its way', () => {
  it('out: has the time what it just sent needs', async () => {
    const answers = watch()
    ws.open()
    ws.net.bytesWritten = 320_000
    expect(await goneAfter(answers)).toBe(ANSWER_OVERDUE_MS + PING_OVERDUE_MS + 10_000)
  })

  it('out: a great deal, sent a minute ago, may still be on its way', async () => {
    const answers = watch()
    ws.open()
    await pass(20_000)
    ws.net.bytesWritten = 5_400_000
    for (let tick = 0; tick < 3; tick++) {
      answers.ticked(20_000)
      await pass(1_000)
      ws.emit('ping')
      await pass(19_000)
    }
    // The backend's own ping comes every 25 s whatever goes out: a link that is well is heard within this.
    expect(await goneAfter(answers)).toBeGreaterThan(30_000)
  })

  it('out: however much it is, a dead link is not waited for longer than one that is well is ever silent', async () => {
    const answers = watch()
    ws.open()
    ws.net.bytesWritten = 100_000_000
    expect(await goneAfter(answers)).toBe(ANSWER_OVERDUE_MS + PING_OVERDUE_MS + 30_000)
  })

  it('out: what it sent over an hour of answers that all came is no longer on its way', async () => {
    const answers = watch()
    ws.open()
    for (let tick = 0; tick < 180; tick++) {
      ws.net.bytesWritten += 50_000
      answers.ticked(20_000)
      ws.emit('pong', Buffer.alloc(0))
      await pass(20_000)
    }
    expect(await goneAfter(answers)).toBeLessThanOrEqual(ANSWER_OVERDUE_MS + PING_OVERDUE_MS + 2_000)
  })

  it('out: a busy hour is over some minutes after it', async () => {
    const answers = watch()
    ws.open()
    for (let tick = 0; tick < 180; tick++) {
      ws.net.bytesWritten += 20_000_000
      answers.ticked(20_000)
      ws.emit('pong', Buffer.alloc(0))
      await pass(20_000)
    }
    for (let tick = 0; tick < 12; tick++) {
      answers.ticked(20_000)
      ws.emit('pong', Buffer.alloc(0))
      await pass(20_000)
    }
    expect(await goneAfter(answers)).toBe(ANSWER_OVERDUE_MS + PING_OVERDUE_MS)
  })

  it('in: a long frame whose bytes still come is life, and one that stops is not', async () => {
    const answers = watch()
    ws.open()
    answers.asked()
    for (let second = 0; second < 40; second++) {
      ws.net.bytesRead += 30_000
      await pass(1_000)
    }
    expect(ws.terminate).not.toHaveBeenCalled()
    expect(ws.ping).not.toHaveBeenCalled()
    expect(await goneAfter(answers)).toBeLessThanOrEqual(2 * ANSWER_OVERDUE_MS + PING_OVERDUE_MS + 1_000)
  })
})
