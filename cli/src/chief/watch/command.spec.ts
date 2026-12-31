import { appendFileSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { keptAddress, openAt } from './address.js'
import { runWatch, type WatchDeps } from './command.js'
import { serve, type Served } from './serve.js'
import { makeSteps, type Made } from './testing/madeSteps.js'
import { openWatcher } from './watcher.js'

let made: Made
let said: string[], wrong: string[]
let over: AbortController
const run = (args: string[], more: Partial<WatchDeps> = {}) => runWatch(args, { tell: async () => true, folder: () => made.folder, out: (line) => said.push(line), err: (line) => wrong.push(line), open: () => true, signal: over.signal, found: { computers: async () => [], open: async () => { throw new Error('none') } }, ...more })
beforeEach(() => { made = makeSteps({ count: 30, folder: mkdtempSync(join(tmpdir(), 'chief-command-')) }); said = []; wrong = []; over = new AbortController() })
afterEach(() => { over.abort(); rmSync(made.folder, { recursive: true, force: true }) })

it('serves the page until it is ended, and no longer', async () => {
  let url = ''
  let door = ''
  const running = run([], { open: (at) => { door = at; return false } })
  await vi.waitFor(() => expect(said[0]).toMatch(/http:\S+/))
  url = /http:\S+/.exec(said[0]!)![0]
  // What the browser is started with has no secret, and leads there.
  expect(door).not.toContain(new URL(url).pathname)
  expect((await fetch(door)).url).toBe(url)
  expect((await fetch(url)).status).toBe(200)
  over.abort()
  expect(await running).toBe(0)
  await expect(fetch(url)).rejects.toThrow()
})

it('has one address, also after it ended, and a second one opens the page of the first', async () => {
  const opened: string[] = []
  const more = { open: (at: string) => { opened.push(at); return true } }
  const running = run([], more)
  await vi.waitFor(() => expect(opened).toHaveLength(1))
  if (process.platform !== 'win32') expect(statSync(join(made.folder, 'watch.json')).mode & 0o777).toBe(0o600)
  expect(await run([], more)).toBe(0)
  expect(said.at(-1)).toContain('runs already')
  over.abort()
  await running
  over = new AbortController()
  const next = run([], more)
  await vi.waitFor(() => expect(opened).toHaveLength(3))
  expect(new Set(said.flatMap((line) => /http:\S+/.exec(line)?.[0] ?? [])).size).toBe(1)
  over.abort()
  await next
})

it('waits for its port, and takes another address whole when it stays another program\'s', async () => {
  const other = createServer((_, response) => response.writeHead(200).end('not Chief'))
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
  const { port } = other.address() as AddressInfo, secret = 's'.repeat(32)
  writeFileSync(join(made.folder, 'watch.json'), JSON.stringify({ port, secret }))
  const watcher = openWatcher(made.folder)
  try {
    const moved = await openAt(made.folder, (at) => serve(watcher, at), { waitMs: 300 }) as Served
    expect(moved.port).not.toBe(port)
    expect(moved.secret).not.toBe(secret)
    expect(keptAddress(made.folder)).toEqual({ port: moved.port, secret: moved.secret })
    await moved.close()
    // One that ends in time gives the port back.
    writeFileSync(join(made.folder, 'watch.json'), JSON.stringify({ port, secret }))
    const waits = openAt(made.folder, (at) => serve(watcher, at), { waitMs: 5_000 })
    other.closeAllConnections()
    await new Promise((done) => { other.close(done) })
    const same = await waits as Served
    expect([same.port, same.secret]).toEqual([port, secret])
    await same.close()
  } finally { watcher.close(); other.close() }
})

it('keeps no address it cannot use', () => {
  for (const text of ['', '{}', '{"port":"1","secret":"x"}', `{"port":70000,"secret":"${'s'.repeat(32)}"}`, `{"port":80,"secret":"../${'s'.repeat(29)}"}`]) {
    writeFileSync(join(made.folder, 'watch.json'), text)
    expect(keptAddress(made.folder)).toBeNull()
  }
})

it('opens the log by looking, and cannot turn it off by command', async () => {
  const steps = join(made.folder, 'steps'), kept = () => { const all: unknown[] = []; new Book(made.folder).news('settings', (line) => all.push(line.steps)); return all }
  const tell = vi.fn(async () => true)
  rmSync(steps, { recursive: true })
  const running = run([], { tell })
  await vi.waitFor(() => expect(said[0]).toMatch(/http:\S+/))
  expect([existsSync(steps), kept(), tell.mock.calls.length]).toEqual([true, [true], 1])
  over.abort()
  await running
  expect(await run(['off'], { tell })).toBe(2)
  expect([existsSync(steps), kept(), tell.mock.calls.length]).toEqual([true, [true], 1])
  expect(said.at(-1)).not.toContain('watch off')
})

it('renews the last look on the existing heartbeat of an open page', async () => {
  const tell = vi.fn(async () => true)
  const running = run([], { tell, open: () => false })
  await vi.waitFor(() => expect(said[0]).toMatch(/http:\S+/))
  const url = /http:\S+/.exec(said[0]!)![0]
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const page = await fetch(url + 'events')
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 86_400_000)
  try {
    // The server already has a heartbeat. Advance its clock without waking a second timer.
    await vi.advanceTimersByTimeAsync(25_000)
    expect(tell).toHaveBeenCalledTimes(2)
  } finally {
    clock.mockRestore()
    vi.useRealTimers()
    over.abort()
    await page.body?.cancel()
    await running
  }
})

it('refuses what it does not know', async () => {
  expect([await run(['--all']), await run(['--json']), await run(['off', 'now'])]).toEqual([2, 2, 2])
  expect(await run([], { folder: () => null })).toBe(1)
  expect(wrong.at(-1)).toContain('harness login')
})
