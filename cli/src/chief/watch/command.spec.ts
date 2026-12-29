import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { keptAddress, openAt } from './address.js'
import { runWatch, type WatchDeps } from './command.js'
import { serve, type Served } from './serve.js'
import { makeSteps, type Made } from './testing/madeSteps.js'
import { openWatcher } from './watcher.js'

let made: Made
let said: string[], wrong: string[]
let over: AbortController
const run = (args: string[], more: Partial<WatchDeps> = {}) => runWatch(args, { folder: () => made.folder, out: (line) => said.push(line), err: (line) => wrong.push(line), open: () => true, signal: over.signal, found: { computers: async () => [], open: async () => { throw new Error('none') } }, ...more })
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

it('prints each step whole as it comes, one under way once it landed', async () => {
  const running = run(['--json'])
  const file = join(made.folder, 'steps', `${new Date().toISOString().slice(0, 10)}.jsonl`)
  // It prints what comes after it is there: written again until it is.
  await vi.waitFor(() => {
    appendFileSync(file, `${JSON.stringify({ id: 'under way', at: new Date().toISOString(), kind: 'look', title: 'Looking' })}\n${JSON.stringify({ id: 'said', at: new Date().toISOString(), kind: 'said', title: 'Said: hello', in: 'hello' })}\n`)
    expect(said.length).toBeGreaterThan(0)
  }, { timeout: 8_000, interval: 400 })
  expect(said.map((line) => (JSON.parse(line) as { id: string }).id)).not.toContain('under way')
  expect(JSON.parse(said[0]!)).toMatchObject({ id: 'said', in: 'hello' })
  over.abort()
  expect(await running).toBe(0)
})

it('prints what was marked and ends, and refuses what it does not know', async () => {
  const watcher = openWatcher(made.folder)
  await watcher.ready
  await watcher.ask({ mark: { step: made.steps.find((step) => step.kind === 'look')!.id, right: true } })
  watcher.close()
  expect(await run(['--cases'])).toBe(0)
  expect(said.map((line) => JSON.parse(line) as object)).toMatchObject([{ kind: 'look', right: true }])
  // Chief runs elsewhere, and that computer stops answering.
  const away = { computers: async () => [{ id: 'b', name: 'Studio' }], open: async () => ({ close() {}, ask: async (payload: Record<string, unknown>) => { if (!JSON.stringify(payload).includes('find')) throw new Error('gone'); return { ok: true, runs: true, wrote: 9e15 } } }) }
  expect(await run(['--cases'], { found: away })).toBe(1)
  expect(wrong.at(-1)).toBe('Studio does not answer.')
  expect([await run(['--all']), await run(['--json', '--cases'])]).toEqual([2, 2])
  expect(await run([], { folder: () => null })).toBe(1)
  expect(wrong.at(-1)).toContain('harness login')
})
