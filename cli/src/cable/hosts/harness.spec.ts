import { describe, expect, it } from 'vitest'
import { HarnessSource } from './harness.js'
import { capsLetters } from './types.js'

const ROWS = [
  { id: 'l1', name: 'api', engine: 'claude', machineId: 'mine', sessionId: 's1' },
  { id: 'r1', name: 'remote', engine: 'claude', machineId: 'other' },
  { id: 'sh', name: 'zsh', engine: 'terminal', machineId: 'mine' },
  { id: 'l2', name: 'web', engine: 'codex', machineId: 'mine' },
]

describe('HarnessSource', () => {
  it("HarnessSource lists only this machine's agents", () => {
    const src = new HarnessSource(() => 1_000)
    src.update(ROWS, 'mine', new Map([['l1', 500], ['r1', 900]]))
    expect(src.list()).toEqual([
      { id: 'l1', name: 'api', engine: 'claude', sessionId: 's1', host: 'harness', app: 'harness', state: 'idle', lastActivityAt: 500, unseenDone: false },
      { id: 'l2', name: 'web', engine: 'codex', host: 'harness', app: 'harness', state: 'idle', lastActivityAt: 0, unseenDone: false },
    ])
    expect(capsLetters(src.capabilities())).toBe('sva')
  })

  it('focus only where Harness Desktop can be started for a tap', () => {
    expect(capsLetters(new HarnessSource(() => 1_000, true).capabilities())).toBe('svfa')
    expect(capsLetters(new HarnessSource(() => 1_000).capabilities())).toBe('sva')
  })

  it("a Harness agent's app is harness", () => {
    const src = new HarnessSource(() => 1_000)
    src.update(ROWS, 'mine', new Map())
    expect(src.list().map((a) => a.app)).toEqual(['harness', 'harness'])
  })

  it('takes each agent\'s state from the cards it is told', () => {
    let now = 1_000
    const src = new HarnessSource(() => now)
    src.update(ROWS, 'mine', new Map())
    const state = (id: string) => src.list().find((a) => a.id === id)
    src.noteCard('l1', 'processing')
    expect(state('l1')).toMatchObject({ state: 'working', lastActivityAt: 1_000 })
    now = 2_000
    src.noteCard('l1', 'processing')
    expect(state('l1')).toMatchObject({ state: 'working', lastActivityAt: 1_000 })
    src.noteCard('l1', 'question')
    expect(state('l1')).toMatchObject({ state: 'needs-you', lastActivityAt: 2_000 })
    src.noteCard('l1', 'question.close')
    expect(state('l1')).toMatchObject({ state: 'working' })
    src.noteCard('l1', 'done')
    expect(state('l1')).toMatchObject({ state: 'done', unseenDone: true })
    src.noteCard('l1', 'processing')
    expect(state('l1')).toMatchObject({ state: 'working', unseenDone: false })
    src.noteCard('l2', 'error')
    expect(state('l2')).toMatchObject({ state: 'error' })
  })

  it('stateOf gives the state its cards noted, whether or not the list was read; nothing for an agent with no card', () => {
    const src = new HarnessSource(() => 1_000)
    src.noteCard('l1', 'done')
    src.noteCard('l2', 'question')
    expect([src.stateOf('l1'), src.stateOf('l2'), src.stateOf('nobody')]).toEqual(['done', 'needs-you', undefined])
  })

  it('keeps the states of at most 256 agents with no list read: a 257th drops the oldest, a known one drops nothing', () => {
    const src = new HarnessSource(() => 1_000)
    for (let i = 1; i <= 256; i++) src.noteCard(`a${i}`, 'done')
    src.noteCard('a1', 'processing')
    expect([src.stateOf('a1'), src.stateOf('a2'), src.stateOf('a256')]).toEqual(['working', 'done', 'done'])
    src.noteCard('a257', 'done')
    expect([src.stateOf('a1'), src.stateOf('a2'), src.stateOf('a257')]).toEqual([undefined, 'done', 'done'])
  })

  it('markSeen clears a done agent\'s unseenDone, and leaves one with no card as it was', () => {
    const src = new HarnessSource(() => 1_000)
    src.update(ROWS, 'mine', new Map())
    src.noteCard('l1', 'done')
    src.markSeen('l1')
    src.markSeen('l1')
    src.markSeen('l2')
    expect(src.list().find((a) => a.id === 'l1')).toMatchObject({ state: 'done', unseenDone: false })
    expect(src.list().find((a) => a.id === 'l2')).toMatchObject({ state: 'idle', unseenDone: false })
  })

  it('forgets the state of an agent that left', () => {
    let now = 1_000
    const src = new HarnessSource(() => now)
    src.update(ROWS, 'mine', new Map())
    src.noteCard('l2', 'done')
    now += 30_001
    src.keepListed(ROWS.filter((r) => r.id !== 'l2'))
    src.keepListed(ROWS)
    expect(src.list().find((a) => a.id === 'l2')).toMatchObject({ state: 'idle', unseenDone: false })
  })

  it('keeps another machine\'s agent\'s state while the fleet lists it, and forgets it once it left', () => {
    let now = 1_000
    const src = new HarnessSource(() => now)
    src.noteCard('r1', 'done')
    src.update(ROWS, 'mine', new Map())
    now += 60_000
    src.keepListed(ROWS)
    expect(src.stateOf('r1')).toBe('done')
    expect(src.list().map((a) => a.id)).toEqual(['l1', 'l2'])
    src.keepListed(ROWS.filter((r) => r.id !== 'r1'))
    expect(src.stateOf('r1')).toBeUndefined()
  })

  it('keeps the state a card left for an agent no list holds yet, as another machine\'s list comes every few seconds', () => {
    let now = 1_000
    const src = new HarnessSource(() => now)
    src.noteCard('new', 'done')
    now += 20_000
    src.keepListed(ROWS)
    src.keepListed([...ROWS, { id: 'new' }])
    expect(src.stateOf('new')).toBe('done')
  })

  it('forgets an agent no list holds once its last card is 30 s old', () => {
    let now = 1_000
    const src = new HarnessSource(() => now)
    src.noteCard('new', 'processing')
    now += 20_000
    src.noteCard('new', 'processing')
    now += 30_000
    src.keepListed(ROWS)
    expect(src.stateOf('new')).toBe('working')
    now += 1
    src.keepListed(ROWS)
    expect(src.stateOf('new')).toBeUndefined()
  })
})
