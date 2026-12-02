/**
 * A file engine's transcript whose file id is above 2^53, as NTFS gives (10414574138342295, which a Number stat reads as
 * 10414574138342296, Windows 11, 2026-12-02): the core and the other engines' worker in this process, each request and
 * answer crossing as JSON (testing/otherStreamsInProcess.ts), each engine read by its own normalizer.
 */
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { LiveEvent } from '../../engines/kit/events.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { inoHandle, LARGE_INO } from '../../testing/largeFileId.js'
import { inProcessOtherStreams } from '../../testing/otherStreamsInProcess.js'

// Spied below, so a transcript's handle answers a file id above 2^53 here too, where the system's own ids stay far below it.
vi.mock('node:fs/promises', async original => ({ ...await original<object>() }))
const realOpen = fsp.open

type Engine = 'commandcode' | 'grok'
const OPEN = { live: false, abandon: false, held: false, store: null }
/** A person's prompt, as each engine writes it in its transcript. */
const prompt = (engine: Engine, text: string): string => `${JSON.stringify(engine === 'commandcode'
  ? { type: 'message', id: text, timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'text', text }], meta: { source: 'user' } } }
  : { params: { update: { sessionUpdate: 'user_message_chunk', content: { text } } } })}\n`
const startedWith = (text: string) => ({ type: 'turn_started', payload: expect.objectContaining({ userMessage: text }) })

const stops: Array<() => Promise<void>> = []
const dirs: string[] = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A session of [engine] whose transcript's every handle answers the inode LARGE_INO; what the core is told, in `told`. */
function large(engine: Engine) {
  const dir = mkdtempSync(join(tmpdir(), 'other-streams-file-id-'))
  dirs.push(dir)
  const path = join(dir, 'session.jsonl')
  writeFileSync(path, prompt(engine, 'hello'))
  vi.spyOn(fsp, 'open').mockImplementation((async (file: string, ...rest: unknown[]) => {
    const handle = await Reflect.apply(realOpen, fsp, [file, ...rest]) as FileHandle
    return file === path ? inoHandle(handle, LARGE_INO) : handle
  }) as typeof fsp.open)
  const row = { agentId: 'a1', sessionId: 's1', engine, transcriptPath: path } as RegisteredSession
  const told: LiveEvent[] = []
  const run = inProcessOtherStreams({ bySession: id => (id === row.sessionId ? row : undefined), frame: (_, frame) => { told.push(...frame.events) } })
  stops.push(run.stop)
  return { ...run, row, told, write: (text: string) => appendFileSync(path, prompt(engine, text)) }
}

it.each(['commandcode', 'grok'] as const)('a %s transcript whose id is above 2^53 opens, and its next line is told live', async engine => {
  const run = large(engine)
  expect(await run.streams.open(run.row, OPEN)).not.toBeNull()
  run.write('one')
  await run.streams.drain(run.row.sessionId)
  expect(run.told).toContainEqual(startedWith('one'))
})

it.each(['commandcode', 'grok'] as const)('a %s stream the worker lost is opened again with its exact stamp, and goes on', async engine => {
  const run = large(engine)
  expect(await run.streams.open(run.row, OPEN)).not.toBeNull()
  run.write('one')
  await run.streams.drain(run.row.sessionId)
  const reopened = vi.spyOn(run.worker, 'open')
  run.worker.clear()
  run.streams.disconnected()
  run.streams.connected()
  await vi.waitFor(() => expect(reopened).toHaveBeenCalledOnce())
  expect(reopened.mock.calls[0][0].resume?.stamp).toMatchObject({ inode: '10414574138342295' })
  run.write('two')
  // Its open again ends a few steps after the worker's: until then a drain asks nothing of the worker.
  await vi.waitFor(async () => {
    await run.streams.drain(run.row.sessionId)
    expect(run.told).toContainEqual(startedWith('two'))
  })
})
