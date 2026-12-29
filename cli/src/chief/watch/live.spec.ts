import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createConnection, createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openListener, openTeller, WORDS_TAIL, type Teller, type Words } from './live.js'

let folder: string, teller: Teller
const open: Array<{ close(): void } | null> = []
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'chief-live-')); teller = openTeller(folder) })
afterEach(() => { teller.close(); for (const one of open.splice(0)) one?.close(); rmSync(folder, { recursive: true, force: true }) })
const listen = async () => { const heard: Words[] = []; const ear = await openListener(folder, (words) => heard.push(words)); open.push(ear); return { heard, ear } }

it('tells nobody while nobody watches, and costs a look at one folder', async () => {
  expect(teller.words('s1')).toBeUndefined()
  const { ear } = await listen()
  if (process.platform !== 'win32') expect(statSync(join(folder, 'watching', readdirSync(join(folder, 'watching'))[0]!)).mode & 0o777).toBe(0o600)
  expect(teller.words('s1')).toBeTypeOf('function')
  ear!.close()
  expect(teller.words('s1')).toBeUndefined()
})

it('tells each who watches the end of what is thought so far, four times a second at most', async () => {
  const [a, b] = [await listen(), await listen()], tell = teller.words('s1', 2)!
  const began = Date.now()
  let soFar = ''
  await vi.waitFor(() => { soFar += 'word '; tell(soFar); expect(a.heard.length >= 3 && b.heard.length >= 3).toBe(true) }, { timeout: 5_000, interval: 5 })
  expect(a.heard.length).toBeLessThanOrEqual(Math.ceil((Date.now() - began) / 250) + 1)
  expect(a.heard[0]).toMatchObject({ step: 's1', run: 2, text: expect.stringMatching(/^word /) })
  tell('x'.repeat(5_000) + 'end')
  await vi.waitFor(() => expect(a.heard.at(-1)!.text.endsWith('end')).toBe(true))
  expect(a.heard.at(-1)!.text).toHaveLength(WORDS_TAIL)
})

it('says no word to another program that has the port, and takes none from one without the key', async () => {
  const told: string[] = []
  const other = createServer((socket) => { socket.on('data', (bytes) => { told.push(bytes.toString()); socket.write(`${'0'.repeat(64)}\n`) }).on('error', () => {}) })
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
  mkdirSync(join(folder, 'watching'))
  writeFileSync(join(folder, 'watching', 'left.json'), JSON.stringify({ port: (other.address() as AddressInfo).port, key: 'k' }))
  teller.words('s1')!('private words')
  await vi.waitFor(() => expect(told).toHaveLength(1))
  await new Promise((done) => setTimeout(done, 400))
  expect(told.join()).toMatch(/^[0-9a-f]{32}\n$/)
  await new Promise((done) => other.close(done))
  // Whoever left it is gone: so is what it left.
  await vi.waitFor(() => { teller.words('s2'); expect(existsSync(join(folder, 'watching', 'left.json'))).toBe(false) })

  const { heard } = await listen()
  const { port } = JSON.parse(readFileSync(join(folder, 'watching', readdirSync(join(folder, 'watching'))[0]!), 'utf8')) as { port: number }
  const { createConnection } = await import('node:net')
  const socket = createConnection({ host: '127.0.0.1', port }), over = new Promise((done) => socket.on('close', done))
  socket.resume().on('error', () => {}).write(`${'a'.repeat(32)}\n${'0'.repeat(64)}\n${JSON.stringify({ step: 'x', run: 0, text: 'made up' })}\n`)
  await over
  expect(heard).toEqual([])
})

it('makes no folder where Chief has none', async () => {
  rmSync(folder, { recursive: true })
  expect(await openListener(folder, () => {})).toBeNull()
  expect(existsSync(folder)).toBe(false)
})

it('is not ended by another program that answers in letters of more than a byte, at either end', async () => {
  const thrown: unknown[] = [], kept = process.listeners('uncaughtException'), caught = (error: unknown): void => { thrown.push(error) }
  process.removeAllListeners('uncaughtException').on('uncaughtException', caught)
  try {
    await listen()
    const { port } = JSON.parse(readFileSync(join(folder, 'watching', readdirSync(join(folder, 'watching'))[0]!), 'utf8')) as { port: number }
    const wrong = `${'é'.repeat(64)}\n`
    const asks = createConnection({ host: '127.0.0.1', port }).on('error', () => {})
    const gone = new Promise((done) => asks.once('close', done))
    asks.resume().write(`${'a'.repeat(32)}\n${wrong}`)
    let answered = (): void => {}
    const left = new Promise<void>((done) => { answered = done })
    const other = createServer((socket) => { socket.on('error', () => {}).once('close', () => answered()).resume().write(wrong) })
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done))
    writeFileSync(join(folder, 'watching', 'left.json'), JSON.stringify({ port: (other.address() as AddressInfo).port, key: 'k' }))
    teller.words('s1')
    await Promise.all([gone, left].map((one) => Promise.race([one, new Promise((done) => setTimeout(done, 1_500))])))
    other.close()
    expect(thrown.map(String)).toEqual([])
  } finally {
    process.removeListener('uncaughtException', caught)
    for (const one of kept) process.on('uncaughtException', one)
  }
})
