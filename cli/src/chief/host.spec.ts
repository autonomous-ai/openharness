import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOSE_MS, FIRST_WAIT_MS, LONGEST_WAIT_MS, SETTLED_MS, startChiefProcess, type ChiefChild } from './host.js'

class Child extends EventEmitter {
  stdin = Object.assign(new EventEmitter(), { end: vi.fn() })
  kill = vi.fn(() => true)
}

describe('the process Chief runs in', () => {
  let children: Child[]
  let lines: string[]
  const start = (): ChiefChild => { const child = new Child(); children.push(child); return child as unknown as ChiefChild }
  const host = () => startChiefProcess({ log: (line) => lines.push(line), start })
  beforeEach(() => { vi.useFakeTimers(); children = []; lines = [] })
  afterEach(() => { vi.useRealTimers() })

  it('changes from Listen alone to Chief after the first process has exited', () => {
    const launch = vi.fn((_alone: boolean) => start())
    const chief = startChiefProcess({ log: () => {}, start: launch, alone: true })
    expect(launch).toHaveBeenCalledWith(true)
    chief.mode(false)
    expect(children[0]!.stdin.end).toHaveBeenCalledOnce()
    expect(children).toHaveLength(1)
    children[0]!.emit('exit', 0, null)
    expect(launch.mock.calls).toEqual([[true], [false]])
    chief.mode(false)
    expect(children).toHaveLength(2)
    chief.stop()
  })

  it('starts one, and another when it ends, each wait twice the last and never over a minute', () => {
    host()
    expect(children).toHaveLength(1)
    let wait = FIRST_WAIT_MS
    for (let ends = 1; ends < 9; ends++) {
      children.at(-1)!.emit('exit', 1, null)
      vi.advanceTimersByTime(wait - 1)
      expect(children).toHaveLength(ends)
      vi.advanceTimersByTime(1)
      expect(children).toHaveLength(ends + 1)
      wait = Math.min(wait * 2, LONGEST_WAIT_MS)
    }
    expect(lines[0]).toBe('[chief] ended (exit 1); starts again in 1 s')
    expect(lines.at(-1)).toBe('[chief] ended (exit 1); starts again in 60 s')
  })

  it('waits as at first again after one that ran for a minute', () => {
    host()
    for (let ends = 0; ends < 4; ends++) { children.at(-1)!.emit('exit', 1, null); vi.advanceTimersByTime(LONGEST_WAIT_MS) }
    vi.advanceTimersByTime(SETTLED_MS)
    children.at(-1)!.emit('exit', null, 'SIGKILL')
    expect(lines.at(-1)).toBe('[chief] ended (SIGKILL); starts again in 1 s')
  })

  it('counts a child that errors and then exits once', () => {
    host()
    children[0]!.emit('error', Object.assign(new Error('no such file'), { code: 'ENOENT' }))
    children[0]!.emit('exit', 1, null)
    vi.advanceTimersByTime(LONGEST_WAIT_MS)
    expect(children).toHaveLength(2)
    expect(lines).toEqual(['[chief] ended (ENOENT); starts again in 1 s'])
  })

  it('tries again when the start itself throws', () => {
    let tries = 0
    startChiefProcess({ log: (line) => lines.push(line), start: () => { if (tries++ === 0) throw Object.assign(new Error('busy'), { code: 'EAGAIN' }); return start() } })
    vi.advanceTimersByTime(FIRST_WAIT_MS)
    expect(children).toHaveLength(1)
  })

  it('stops by closing its stdin, kills one that does not end, and starts no other', () => {
    const chief = host()
    chief.stop()
    chief.stop()
    expect(children[0]!.stdin.end).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(CLOSE_MS)
    expect(children[0]!.kill).toHaveBeenCalledWith('SIGKILL')
    children[0]!.emit('exit', null, 'SIGKILL')
    vi.advanceTimersByTime(LONGEST_WAIT_MS)
    expect(children).toHaveLength(1)
  })

  it('leaves alone one that ended in time, and starts none that was waiting to', () => {
    const quick = host()
    quick.stop()
    children[0]!.emit('exit', 0, null)
    vi.advanceTimersByTime(CLOSE_MS)
    expect(children[0]!.kill).not.toHaveBeenCalled()

    const waiting = host()
    children[1]!.emit('exit', 1, null)
    waiting.stop()
    vi.advanceTimersByTime(LONGEST_WAIT_MS)
    expect(children).toHaveLength(2)
  })
})
