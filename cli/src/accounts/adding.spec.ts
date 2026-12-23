import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { signInOver } from '../lib/addingAccount.js'
import type { SignInStands } from '../lib/engineSignIn.js'
import { AGAIN_MS, createAdding } from './adding.js'
import type { Account } from './types.js'

/** How each account's last sign-in stands, by id; an error: it can't be told. */
let stands: Record<string, SignInStands | Error>
let taken: string[], kept: string[], logged: string[]
/** One that is not taken away when it is asked for. */
let held: Set<string>
let adding: ReturnType<typeof createAdding>

beforeEach(() => {
  vi.useFakeTimers()
  stands = {}; taken = []; kept = []; logged = []; held = new Set()
  adding = createAdding({
    accounts: () => Object.keys(stands).map((id) => ({ id }) as Account),
    door: { signInStands: async (id) => { const how = stands[id]!; if (how instanceof Error) throw how; return how } },
    take: async (id) => { taken.push(id); if (!held.has(id)) delete stands[id] },
    keep: async (id) => { kept.push(id); delete stands[id] },
    log: (line) => { logged.push(line) },
  })
})
afterEach(() => { vi.useRealTimers() })

const later = (ms: number) => vi.advanceTimersByTimeAsync(ms)

it('one whose sign-in runs stays, and goes as that ends with nobody at it any more', async () => {
  stands.a = 'running'
  await adding.look()
  await later(3 * AGAIN_MS)
  expect(taken).toEqual([])
  stands.a = 'left'
  signInOver('/accounts/a', false, 'claude')
  await later(0)
  expect(taken).toEqual(['a'])
  expect(vi.getTimerCount()).toBe(0)
})

it('one whose sign-in failed waits for another try, and goes 5 minutes after the last one', async () => {
  stands.a = 'ended'
  signInOver('/accounts/a', false, 'claude')
  await later(AGAIN_MS - 1_000)
  stands.a = 'running'
  await adding.look()
  await later(AGAIN_MS)
  stands.a = 'ended'
  signInOver('/accounts/a', false, 'claude')
  await later(AGAIN_MS - 1)
  expect(taken).toEqual([])
  await later(1)
  expect(taken).toEqual(['a'])
})

it('one with no sign-in, as after a restart, goes 5 minutes after it was first seen', async () => {
  stands.a = 'none'
  await adding.look()
  await later(AGAIN_MS - 1)
  expect(taken).toEqual([])
  await later(1)
  expect(taken).toEqual(['a'])
})

it('one that is asked for again has its 5 minutes anew', async () => {
  stands.a = 'none'
  await adding.look()
  await later(AGAIN_MS - 1)
  await adding.look('a')
  await later(AGAIN_MS - 1)
  expect(taken).toEqual([])
  await later(1)
  expect(taken).toEqual(['a'])
})

it('one that somebody signed in to is kept', async () => {
  stands.a = 'done'
  await adding.look()
  expect([taken, kept]).toEqual([[], ['a']])
  expect(vi.getTimerCount()).toBe(0)
})

it('one that could not go, or be looked at, is asked for again every 5 minutes, and holds up no other', async () => {
  Object.assign(stands, { a: new Error('late'), b: 'left', c: 'left' })
  held.add('b')
  await adding.look()
  expect(taken).toEqual(['b', 'c'])
  expect(logged).toHaveLength(1)
  held.clear()
  stands.a = 'left'
  await later(AGAIN_MS)
  expect(taken).toEqual(['b', 'c', 'a', 'b'])
  expect(vi.getTimerCount()).toBe(0)
})

it('with none being added, no timer is left', async () => {
  await adding.look()
  expect(vi.getTimerCount()).toBe(0)
})
