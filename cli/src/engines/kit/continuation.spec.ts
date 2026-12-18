import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inChild } from '../../testing/inChild.js'
import { notAFile } from '../../testing/notAFile.js'
import { continuationOf } from '../sessionFiles.js'

// The real stat, with a case that watches what it is asked.
const asked = vi.hoisted(() => [] as string[])
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, stat: (...args: Parameters<typeof actual.stat>) => { asked.push(String(args[0])); return actual.stat(...args) } }
})

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'continuation-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it.skipIf(process.platform === 'win32')('a transcript that is not a regular file continues nowhere', () => {
  notAFile(join(dir, 'other.jsonl'))
  notAFile(join(dir, 'next.jsonl'))
  writeFileSync(join(dir, 'one.jsonl'), JSON.stringify({ type: 'continued-in', continuedInSessionId: 'next' }) + '\n')
  const run = inChild(`const { continuationOf } = await src('engines/sessionFiles.ts'), { headBytes } = await src('engines/kit/continuation.ts')
    say({ other: await within(() => continuationOf('claude', args[0] + '/other.jsonl')), one: await within(() => continuationOf('claude', args[0] + '/one.jsonl')),
      head: await within(() => headBytes(args[0] + '/next.jsonl', 10)) })`, [dir])
  expect(run).toMatchObject({ ended: true, said: { other: { value: null }, one: { value: null }, head: { code: 'ENGINE_TRANSCRIPT_REFUSED' } } })
})

it.skipIf(process.platform === 'win32')('on Windows a continuation that is a stream by its name is not looked up', async () => {
  const host = Object.getOwnPropertyDescriptor(process, 'platform')!, from = join(dir, 'one.jsonl')
  const continued = async (next: string, platform: NodeJS.Platform) => {
    writeFileSync(from, JSON.stringify({ type: 'continued-in', continuedInSessionId: next }) + '\n')
    writeFileSync(join(dir, `${next}.jsonl`), JSON.stringify({ type: 'user' }) + '\n')
    asked.length = 0
    Object.defineProperty(process, 'platform', { ...host, value: platform })
    try { return { found: !!(await continuationOf('claude', from)), asked: asked.includes(join(dir, `${next}.jsonl`)) } }
    finally { Object.defineProperty(process, 'platform', host) }
  }
  expect(await continued('of:stream', 'linux')).toEqual({ found: true, asked: true })
  expect(await continued('next', 'win32')).toEqual({ found: true, asked: true })
  expect(await continued('of:stream', 'win32')).toEqual({ found: false, asked: false })
})

// A marker whose file holds no turn yet is no continuation, and the transcript that ends in it no longer grows: the bind
// reads it again on each pass though it has not moved, until that file holds a turn (core/agents/bind.ts `due`, #5674).
it('tells the caller of a marker whose file holds no turn yet, and of none else', async () => {
  const from = join(dir, 'one.jsonl'), next = join(dir, 'next.jsonl')
  const waiting = vi.fn()
  writeFileSync(from, JSON.stringify({ type: 'continued-in', continuedInSessionId: 'next' }) + '\n')
  expect(await continuationOf('claude', from, waiting)).toBeNull()
  writeFileSync(next, JSON.stringify({ type: 'ai-title' }) + '\n')
  expect(await continuationOf('claude', from, waiting)).toBeNull()
  expect(waiting).toHaveBeenCalledTimes(2)
  writeFileSync(next, JSON.stringify({ type: 'user' }) + '\n')
  expect(await continuationOf('claude', from, waiting)).toEqual({ sessionId: 'next', transcriptPath: next })
  writeFileSync(from, JSON.stringify({ type: 'user' }) + '\n')
  expect(await continuationOf('claude', from, waiting)).toBeNull()
  expect(await continuationOf('claude', join(dir, 'missing.jsonl'), waiting)).toBeNull()
  expect(waiting).toHaveBeenCalledTimes(2)
})
