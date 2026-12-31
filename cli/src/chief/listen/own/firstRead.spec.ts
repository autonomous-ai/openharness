/** What a start reads of the agents outside Harness, where there are a hundred with long conversations: counted in bytes as they come from the disk. */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseLine } from '../kept.js'
import { outsideId } from '../testing/outsideRows.js'
import { openOwn, type Conversation, type Own } from './own.js'

const disk = vi.hoisted(() => ({ bytes: 0, before: undefined as ((path: string) => void) | undefined }))
vi.mock('../../../engines/kit/transcriptOpen.js', async (original) => {
  const its = await original<typeof import('../../../engines/kit/transcriptOpen.js')>()
  return { ...its, openTranscript: async (path: string) => {
    disk.before?.(path)
    const handle = await its.openTranscript(path), read = handle.read.bind(handle) as (...all: unknown[]) => Promise<{ bytesRead: number }>
    handle.read = (async (...all: unknown[]) => { const got = await read(...all); disk.bytes += got.bytesRead; return got }) as unknown as FileHandle['read']
    return handle
  } }
})

const MB = 1024 * 1024, MINUTE = 60_000
let work: string, folder: string, own: Own, all: Conversation[], changed: () => void
beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'listen-first-')); folder = join(work, 'chief'); mkdirSync(folder); all = []; changed = () => {}; disk.bytes = 0; disk.before = undefined })
afterEach(async () => { await own.close(); rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
const start = (): void => {
  own = openOwn({ folder, data: join(work, 'data'), machine: 'computer-1', source: { list: async () => all, follow: (tell) => { changed = tell; return () => {} } }, log: () => {}, now: Date.now, forgotten: () => undefined,
    stores: () => ({ follow() {}, async caughtUp() {}, leave() {}, async close() {} }) })
}
const says = (text: string, at = Date.now() - 5 * MINUTE): string => `${JSON.stringify({ type: 'assistant', uuid: text, timestamp: new Date(at).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`
const pathOf = (n: number): string => join(work, `talk-${n}.jsonl`)
/** One that wrote [n] minutes ago, and has [before] bytes ahead of that: a hole in the file, which takes no room. */
function add(n: number, before: number): void {
  writeFileSync(pathOf(n), '')
  truncateSync(pathOf(n), before)
  appendFileSync(pathOf(n), `${before ? '\n' : ''}${says(`Lamp ${n} hangs.`)}`)
  utimesSync(pathOf(n), new Date(), new Date(Date.now() - n * MINUTE))
  all.unshift({ agent: outsideId(n), engine: 'claude', session: `talk-${n}`, path: pathOf(n) })
}
const said = (n: number): string[] => { try { return readFileSync(join(folder, 'events', 'computer-1', `${outsideId(n)}.jsonl`), 'utf8').split('\n').filter(Boolean).map((line) => parseLine(line)!.text) } catch { return [] } }
const until = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 10 })
const HUNDRED = Array.from({ length: 100 }, (_, i) => i + 1)

it('of a hundred long ones: the last 2 MB of each, the newest first, 60 MB all together', async () => {
  for (const n of HUNDRED) add(n, 5 * MB)
  start()
  await own.settled()
  const read = HUNDRED.filter((n) => said(n).length)
  expect(disk.bytes).toBeLessThanOrEqual(60 * MB)
  expect(read.length).toBeGreaterThanOrEqual(28)
  expect(read).toEqual(HUNDRED.slice(0, read.length))
  expect(said(1)).toEqual(['Lamp 1 hangs.'])

  // Of the others what comes is heard, and what there was once they ask about it.
  const before = disk.bytes
  appendFileSync(pathOf(80), says('Lamp 80 is lit.', Date.now()))
  await until(() => expect(said(80)).toEqual(['Lamp 80 is lit.']))
  expect(disk.bytes - before).toBeLessThan(MB / 10)
  await own.ask(outsideId(90))
  expect(said(90)).toEqual(['Lamp 90 hangs.'])
  expect(disk.bytes - before).toBeLessThan(2.1 * MB)
  // Never behind what came later: its newest words would be the old ones.
  await own.ask(outsideId(80))
  expect(said(80)).toEqual(['Lamp 80 is lit.'])
  appendFileSync(pathOf(90), says('Lamp 90 is lit.', Date.now()))
  await until(() => expect(said(90)).toEqual(['Lamp 90 hangs.', 'Lamp 90 is lit.']))
}, 60_000)

it('nothing long while they talk with Chief, but for the one they ask about', async () => {
  add(1, 5 * MB); add(2, 5 * MB); add(3, 0)
  start()
  own.talks(true)
  await own.settled()
  expect([1, 2, 3].map(said)).toEqual([[], [], ['Lamp 3 hangs.']])
  expect(disk.bytes).toBeLessThan(MB / 10)
  await own.ask(outsideId(2))
  expect([1, 2].map(said)).toEqual([[], ['Lamp 2 hangs.']])
  own.talks(false)
  await own.settled()
  expect(said(1)).toEqual(['Lamp 1 hangs.'])
})

it('what one wrote while Chief was off is bounded as well, and Harness\'s own are read as before', async () => {
  add(1, 0)
  start()
  await own.settled()
  await own.close()
  truncateSync(pathOf(1), 6 * MB)
  appendFileSync(pathOf(1), `\n${says('Lamp 1 is lit.', Date.now())}`)
  add(2, 5 * MB)
  all[0] = { ...all[0]!, agent: 'agent-h' }
  disk.bytes = 0
  start()
  await own.settled()
  expect(said(1)).toEqual(['Lamp 1 hangs.', 'Lamp 1 is lit.'])
  expect(readFileSync(join(folder, 'events', 'computer-1', 'agent-h.jsonl'), 'utf8')).toContain('Lamp 2 hangs.')
  expect(disk.bytes).toBeGreaterThan(7 * MB)
  expect(disk.bytes).toBeLessThan(13.5 * MB)
})

it('short ones count too: 60 MB is for all of them', async () => {
  for (const n of HUNDRED) add(n, n <= 40 ? 5 * MB : 0)
  start()
  await own.settled()
  expect(disk.bytes).toBeLessThanOrEqual(60 * MB)
  expect(said(100)).toEqual(['Lamp 100 hangs.'])
}, 60_000)

it('what one writes between the look at how long it is and the reading of it is not lost', async () => {
  add(1, 0); add(2, 0); add(3, 5 * MB)
  start()
  await own.settled()
  await own.close()
  add(4, 0)
  for (const n of HUNDRED.slice(10, 50)) add(n, 5 * MB)
  const late = new Set([1, 2, 3, 4, 45].map(pathOf))
  disk.before = (path) => { if (late.delete(path)) appendFileSync(path, says('It is lit.', Date.now())) }
  start()
  await own.settled()
  for (const n of [1, 2, 3, 4]) await until(() => expect(said(n)).toEqual([`Lamp ${n} hangs.`, 'It is lit.']))
  await until(() => expect(said(45)).toEqual(['It is lit.']))
}, 60_000)
