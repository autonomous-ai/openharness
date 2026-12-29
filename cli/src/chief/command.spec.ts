import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runChiefCommand } from './command.js'

let root: string
let said: string[]
const run = (args: string[], folder: string | null = join(root, 'chief', 'a')) => runChiefCommand(args, { folder: () => folder, out: (line) => said.push(line) })
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'chief-forget-')); said = [] })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('deletes one account\'s folder, what an earlier try left of it too, and no other', async () => {
  for (const name of ['a', 'a.forgotten', 'b']) {
    mkdirSync(join(root, 'chief', name, 'events'), { recursive: true })
    writeFileSync(join(root, 'chief', name, 'decisions.jsonl'), '{}\n')
  }
  expect(await run(['forget'])).toBe(0)
  expect(['a', 'a.forgotten', 'b'].map((name) => existsSync(join(root, 'chief', name)))).toEqual([false, false, true])
  expect(await run(['forget'])).toBe(0)
})

it('deletes nothing for a word it does not know, or with nobody signed in', async () => {
  mkdirSync(join(root, 'chief', 'a'), { recursive: true })
  const codes = []
  for (const [args, folder] of [[[]], [['--help']], [['forget', 'all']], [['remember']], [['forget'], null]] as Array<[string[], null?]>) codes.push(await run(args, folder))
  expect(codes).toEqual([0, 0, 2, 2, 1])
  expect(existsSync(join(root, 'chief', 'a'))).toBe(true)
  expect(said.at(-1)).toContain('harness login')
})
