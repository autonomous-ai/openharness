/**
 * The words of a thought while it is written (devices/harness-pro/docs/chief.md, "Watching it"): from Chief's process to
 * whoever watches, in memory alone. Who watches opens a door on 127.0.0.1 and leaves its port and key in `watching/` in
 * Chief's folder, 0600; Chief looks there as a call to the model begins, and has no port of its own. Each side shows the
 * other that it has the key before a word goes: any account of this computer may take a port that was left.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createConnection, createServer, type AddressInfo, type Socket } from 'node:net'
import { join } from 'node:path'
import { atomicWriteJson } from '../../lib/secureState.js'

/** Each thought is told of this often at most. */
export const EVERY_MS = 250
/** What is told of one: its end, which is what a page has room for. */
export const WORDS_TAIL = 600
const LINE_BYTES = 8 * 1024
const PROOF_MS = 2_000
/** Past this a reader is too slow, and misses some: the step has them all at its end. */
const BEHIND_BYTES = 256 * 1024

export interface Words { step: string; run: number; text: string }

const doors = (folder: string): string => join(folder, 'watching')
const proof = (key: string, of: string): string => createHmac('sha256', key).update(of).digest('hex')
const same = (a: string, b: string): boolean => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** Gives [take] each whole line of [socket], which ends at one that is too long. */
function lines(socket: Socket, take: (line: string) => void): void {
  let rest = ''
  socket.setEncoding('utf8').on('data', (text: string) => {
    rest += text
    for (let end = rest.indexOf('\n'); end >= 0; end = rest.indexOf('\n')) { const line = rest.slice(0, end); rest = rest.slice(end + 1); take(line) }
    if (rest.length > LINE_BYTES) socket.destroy()
  })
}

// ── Chief's side ────────────────────────────────────────────────────────────────────────────────────

export interface Teller {
  /** For one call to the model: takes all it has written so far, each time it writes more. Undefined while nobody watches. */
  words(step: string, run?: number): ((soFar: string) => void) | undefined
  close(): void
}

export function openTeller(folder: string): Teller {
  const open = new Map<string, { socket: Socket; isReady: boolean }>()
  let closed = false

  const connect = (name: string): void => {
    const path = join(doors(folder), name)
    let port: number, key: string
    try { ({ port, key } = JSON.parse(readFileSync(path, 'utf8')) as { port: number; key: string }) } catch { return }
    if (!Number.isInteger(port) || port < 1 || port > 65_535 || typeof key !== 'string') return
    const nonce = randomBytes(16).toString('hex'), socket = createConnection({ host: '127.0.0.1', port }), one = { socket, isReady: false }
    open.set(name, one)
    const late = setTimeout(() => { if (!one.isReady) socket.destroy() }, PROOF_MS)
    socket.unref()
    socket.on('connect', () => { socket.write(`${nonce}\n`) })
    lines(socket, (line) => {
      if (one.isReady) return
      if (!same(line, proof(key, `watch ${nonce}`))) return void socket.destroy()
      one.isReady = true
      socket.write(`${proof(key, `chief ${nonce}`)}\n`)
    })
    socket.on('error', (error: NodeJS.ErrnoException) => { if (error.code === 'ECONNREFUSED') rmSync(path, { force: true }) })
    socket.on('close', () => { clearTimeout(late); if (open.get(name) === one) open.delete(name) })
  }

  return {
    words(step, run = 0) {
      if (closed) return undefined
      let names: string[]
      try { names = readdirSync(doors(folder)).filter((name) => /^[\w-]{1,40}\.json$/.test(name)) } catch { return undefined }
      if (!names.length) return undefined
      for (const name of names) if (!open.has(name)) connect(name)
      let next = 0, last = '', timer: NodeJS.Timeout | undefined
      const tell = (): void => {
        timer = undefined
        next = Date.now() + EVERY_MS
        const line = `${JSON.stringify({ step, run, text: last } satisfies Words)}\n`
        for (const { socket, isReady } of open.values()) if (isReady && socket.writableLength < BEHIND_BYTES) socket.write(line)
      }
      return (soFar) => {
        last = soFar.slice(-WORDS_TAIL)
        if (timer) return
        timer = setTimeout(tell, Math.max(0, next - Date.now()))
        timer.unref()
      }
    },
    close() { closed = true; for (const { socket } of open.values()) socket.destroy() },
  }
}

// ── The side that watches ───────────────────────────────────────────────────────────────────────────

/** Hears the words of Chief in [folder] until it is closed. Null where no door can be opened: the page then has each thought
 *  at its end. */
export async function openListener(folder: string, heard: (words: Words) => void): Promise<{ close(): void } | null> {
  const key = randomBytes(32).toString('base64url'), sockets = new Set<Socket>()
  const server = createServer((socket) => {
    let nonce: string | undefined, isChief = false
    sockets.add(socket)
    const late = setTimeout(() => { if (!isChief) socket.destroy() }, PROOF_MS)
    socket.on('error', () => {}).on('close', () => { clearTimeout(late); sockets.delete(socket) })
    lines(socket, (line) => {
      if (nonce === undefined) {
        if (!/^[0-9a-f]{32}$/.test(line)) return void socket.destroy()
        nonce = line
        return void socket.write(`${proof(key, `watch ${nonce}`)}\n`)
      }
      if (!isChief) { if (same(line, proof(key, `chief ${nonce}`))) isChief = true; else socket.destroy(); return }
      try {
        const { step, run, text } = JSON.parse(line) as Words
        if (typeof step === 'string' && Number.isInteger(run) && typeof text === 'string') heard({ step, run, text })
      } catch { /* cut off: the next one is whole */ }
    })
  })
  try {
    await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done) })
    // Chief's folder itself is not made for it: with none there is nobody to hear.
    try { mkdirSync(doors(folder), { mode: 0o700 }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const path = join(doors(folder), `${process.pid}-${randomBytes(4).toString('hex')}.json`)
    atomicWriteJson(path, { port: (server.address() as AddressInfo).port, key }, 'cache', { mode: 0o600 })
    server.unref()
    return { close() { rmSync(path, { force: true }); for (const socket of sockets) socket.destroy(); server.close() } }
  } catch { server.close(); return null }
}
