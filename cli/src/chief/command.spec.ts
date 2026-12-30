import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runChiefCommand, type ChiefCommandDeps } from './command.js'
import { Book } from './shared/book.js'

let root: string
let said: string[]
const run = (args: string[], given: Partial<ChiefCommandDeps> = {}) => runChiefCommand(args, {
  folder: () => join(root, 'chief', 'a'), out: (line) => said.push(line), ask: async () => 'none', wake: async () => false, hasOthers: () => false, ...given,
})
const keep = (...names: string[]) => {
  for (const name of names) {
    mkdirSync(join(root, 'chief', name, 'steps'), { recursive: true, mode: 0o700 })
    writeFileSync(join(root, 'chief', name, 'decisions.jsonl'), '{}\n')
  }
}
const left = (name: string) => readdirSync(join(root, 'chief', name)).filter((file) => file !== 'book.json')
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'chief-forget-')); said = [] })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('sets one history choice by command and tells the devices', async () => {
  const ask = vi.fn<ChiefCommandDeps['ask']>(async () => ({ ok: true }))
  expect(await run(['history', 'on'], { ask })).toBe(0)
  expect(await run(['history', 'off'], { ask })).toBe(0)
  const choices: unknown[] = []
  new Book(join(root, 'chief', 'a')).news('settings', line => choices.push(line.history))
  expect(choices).toEqual([true, false])
  expect(ask.mock.calls).toEqual([['chiefWrote'], ['chiefWrote']])
  expect(await run(['history', 'maybe'])).toBe(2)
})

it('asks the devices, says it once it is done, and names a computer that is told later', async () => {
  keep('a')
  const ask = vi.fn<ChiefCommandDeps['ask']>()
  ask.mockResolvedValueOnce({ ok: true, later: [] }).mockResolvedValueOnce({ ok: true, later: ['Laptop'] }).mockResolvedValueOnce({ ok: true, later: ['Laptop', 'Mac mini'] })
  expect([await run(['forget'], { ask }), await run(['forget'], { ask }), await run(['forget'], { ask })]).toEqual([0, 0, 0])
  expect(said).toEqual([
    'Chief has forgotten everything.',
    'Chief has forgotten everything here. Laptop is told when it is back.',
    'Chief has forgotten everything here. Laptop and Mac mini are told when they are back.',
  ])
  // The devices deleted it, not this.
  expect(left('a')).not.toEqual([])
})

it('never says it is done when it may not be', async () => {
  for (const answer of [{ ok: false }, null, 404, {}]) expect(await run(['forget'], { ask: async () => answer })).toBe(1)
  expect(new Set(said)).toEqual(new Set(['Chief may not have forgotten everything. Run `harness chief forget` again.']))
})

it('starts the devices for the other computers, and waits until they can be asked', async () => {
  const ask = vi.fn<ChiefCommandDeps['ask']>(async () => ({ ok: true, later: [] })), wake = vi.fn(async () => true)
  for (let i = 0; i < 3; i++) ask.mockResolvedValueOnce('none')
  expect(await run(['forget'], { ask, wake, hasOthers: () => true })).toBe(0)
  expect([ask.mock.calls.length, wake.mock.calls.length, said]).toEqual([4, 1, ['Chief has forgotten everything.']])
})

it('with no devices process deletes this account\'s folder itself, and no other\'s', async () => {
  keep('a', 'b')
  writeFileSync(join(root, 'chief-held.json'), '{"held":[]}')
  expect(await run(['forget'])).toBe(0)
  // What was on its way to an agent is kept beside the folder.
  expect(existsSync(join(root, 'chief-held.json'))).toBe(false)
  expect([left('a'), left('b')]).toEqual([[], ['decisions.jsonl', 'steps']])
  expect(said).toEqual(['Chief has forgotten everything.'])
  expect(await run(['forget'])).toBe(0)
})

it('says that the other computers were not told while Harness does not run', async () => {
  keep('a')
  expect(await run(['forget'], { hasOthers: () => true })).toBe(1)
  expect(left('a')).toEqual([])
  expect(said[0]).toMatch(/on this computer\. .*were not told: .*harness start/)
})

it('deletes nothing for a word it does not know, or with nobody signed in', async () => {
  keep('a')
  const codes = []
  for (const args of [[], ['--help'], ['forget', 'all'], ['remember']]) codes.push(await run(args))
  codes.push(await run(['forget'], { folder: () => null }))
  expect(codes).toEqual([0, 0, 2, 2, 1])
  expect(existsSync(join(root, 'chief', 'a', 'decisions.jsonl'))).toBe(true)
  expect(said.at(-1)).toContain('harness login')
})
