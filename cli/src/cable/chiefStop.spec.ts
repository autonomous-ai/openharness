import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Seen } from './chiefHeld.js'
import { stopTurn } from './chiefStop.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

type State = Seen['state'] | 'unread' | undefined
/** What its screen shows at each look, the last one from then on, and what each press of Stop answers. */
function setup(shows: State[], presses: Array<boolean | Error> = [true]) {
  const look = vi.fn(async (): Promise<Seen | undefined> => {
    const state = shows.length > 1 ? shows.shift() : shows[0]
    return state === undefined ? undefined : state === 'unread' ? { state: 'working', isUnread: true } : { state }
  })
  const press = vi.fn(async () => {
    const answer = presses.length > 1 ? presses.shift()! : presses[0]!
    if (answer instanceof Error) throw answer
    return answer
  })
  const ended = async () => { const end = stopTurn({ look, press }); await vi.advanceTimersByTimeAsync(20_000); return await end }
  return { look, press, ended }
}

describe('the turn of an agent, stopped for the person', () => {
  it.each<[string, State[], 'over' | undefined, number]>([
    ['it is over once its screen shows it at rest', ['working', 'rests'], 'over', 1],
    ['and not before that', ['working', 'working', 'working', 'rests'], 'over', 1],
    ['also with words in its box: the Stop may have given them back', ['working', 'draft'], 'over', 1],
    ['a question that it asks since is the person\'s', ['working', 'waits'], undefined, 1],
    ['one that is gone since is said to be nothing', ['working', 'gone'], undefined, 1],
    ['one whose screen cannot be read any more is not said to have stopped', ['working', undefined], undefined, 1],
    ['nor is it pressed a second time, blind: there may be a question on it', ['working', 'unread'], undefined, 1],
  ])('%s', async (_name, shows, want, presses) => {
    const { press, ended } = setup(shows)
    expect(await ended()).toBe(want)
    expect(press).toHaveBeenCalledTimes(presses)
  })
  it.each<State>(['rests', 'waits', 'draft', 'stopped', 'gone', 'unread', undefined])('no key goes to one that is not surely at work: %s', async (state) => {
    const { press, ended } = setup([state])
    expect(await ended()).toBeUndefined()
    expect(press).not.toHaveBeenCalled()
  })
  it('one that goes on with what waited behind that turn is stopped once more, and not a third time', async () => {
    const on = setup(['working'])
    expect(await on.ended()).toBeUndefined()
    expect(on.press).toHaveBeenCalledTimes(2)
    let isSecond = false
    const press = vi.fn(async () => { isSecond = press.mock.calls.length === 2; return true }), end = stopTurn({ look: async () => ({ state: isSecond ? 'rests' : 'working' }), press })
    await vi.advanceTimersByTimeAsync(20_000)
    expect([await end, press.mock.calls.length]).toEqual(['over', 2])
  })
  it('a Stop that did not stop it says so, unless it rests by then', async () => {
    const on = setup(['working'], [false])
    expect(await on.ended()).toBe('on')
    expect(on.press).toHaveBeenCalledOnce()
    expect(await setup(['working', 'rests'], [false]).ended()).toBe('over')
  })
  it.each<State>(['unread', undefined])('and nothing is said of it where its screen cannot be read: %s', async (state) => {
    expect(await setup(['working', state], [false]).ended()).toBeUndefined()
  })
  it('one that nobody answered is not known, and is not pressed again', async () => {
    const on = setup(['working'], [new Error('no answer')])
    expect(await on.ended()).toBeUndefined()
    expect(on.press).toHaveBeenCalledOnce()
  })
  it.each<[State, 'over' | undefined]>([['working', undefined], ['rests', 'over']])('the words wait 8 seconds at most for a Stop that never answers, and what it shows then is said: %s', async (then, want) => {
    const press = vi.fn(() => new Promise<boolean>(() => {})), look = vi.fn(async (): Promise<Seen> => ({ state: look.mock.calls.length === 1 ? 'working' : then as Seen['state'] }))
    let end: unknown = 'waits'
    void stopTurn({ look, press }).then((one) => { end = one })
    await vi.advanceTimersByTimeAsync(7_900)
    expect(end).toBe('waits')
    await vi.advanceTimersByTimeAsync(200)
    expect([end, press.mock.calls.length]).toEqual([want, 1])
  })
})
