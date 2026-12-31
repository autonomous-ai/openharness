/**
 * Chief's own process (`harness __chief`, chief/host.ts): Listen, the brain and the devices' stream, joined
 * (devices/harness-pro/docs/chief.md). It reads one account's agents into that account's folder, so it starts over when
 * another account signs in here.
 */
import { env } from '../config/env.js'
import { ensureUtf8Locale } from '../lib/childLocale.js'
import { exitOnFatal, ignoreLogWriteErrors, installTimestampedConsole } from '../lib/log.js'
import { chiefFolder } from './folder.js'
import { Book, holding } from './shared/book.js'
import type { Taken } from './brain/reason.js'
import type { ChiefLine, Devices, Log, ModelAccess, OpenBrain, OpenReader, Reader } from './types.js'
import { openOpened } from './opened.js'
import { openTrace, tellRunning } from './watch/store.js'

/** How often it looks for what it waits on: a sign-in, the model's key, another account here. A small file's read each. */
export const LOOK_MS = 60_000
/** For the one before to end, which has 5 s to close in and is killed then (chief/host.ts). */
const HOLD_MS = 10_000

export interface ChiefParts {
  folder: () => string | null
  modelAccess: (log: Log) => Promise<ModelAccess | null>
  openReader: OpenReader
  openBrain: OpenBrain
  /** Whether the model takes our key. */
  takesKey: (model: ModelAccess) => Promise<Taken>
  /** `modelAccess` gave none, and it was a no: to wait does not help. */
  isRefused: () => boolean
  devices: Devices
  past: Reader['past']
  /** Words were written that the person's other computers lack. */
  wroteWords: () => void
  /** The person was told that Chief reads the agents in other apps too: from now on it does. */
  readsApps: () => void
  /** Only Listen runs: no Pro was at this computer for long, and one is at another of theirs. */
  isAlone?: true
  openChief: (line: (line: ChiefLine) => void) => { close(): void }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) { done(); return }
    const end = (): void => { clearTimeout(timer); signal.removeEventListener('abort', end); done() }
    const timer = setTimeout(end, ms)
    signal.addEventListener('abort', end)
  })
}

/** Until [signal]. Resolves with everything closed, also when another account signs in, for the host to start it over. It
 *  has its folder to itself for as long as it runs, so nothing in it can be deleted, or written by another, meanwhile. */
export async function runChief(parts: ChiefParts, signal: AbortSignal, log: Log): Promise<void> {
  let folder = parts.folder()
  while (!folder && !signal.aborted) { await pause(LOOK_MS, signal); folder = parts.folder() }
  if (!folder || signal.aborted) return
  const mine = folder, since = new Date().toISOString()
  await holding(mine, async () => {
    // Before anything here is read: it finishes a forgetting that broke off.
    const book = new Book(mine)
    try { await runIn(book, since, parts, signal, log) } finally { tellRunning(mine, null) }
  }, HOLD_MS)
}

/** The last goes on. A model that is away may be back in a moment; one that refused is so until somebody does something, and a new sign-in starts Chief anew. */
const TRIES_MS = [5_000, 10_000, 20_000, 30_000, 60_000, 120_000, 300_000, 600_000]
/** Says once that the model answers, asked until it does: a round dial shows Chief from then on (cable/chiefFace.ts). A refusal is said too. */
async function tellAnswers(parts: ChiefParts, model: ModelAccess, signal: AbortSignal): Promise<void> {
  for (let tries = 0; !signal.aborted;) {
    const said = await parts.takesKey(model)
    if (signal.aborted) return
    if (said !== 'none') parts.devices.model(said !== 'took', typeof said === 'object' ? said.until : undefined)
    if (said === 'took') return
    // Its day is used up: it is not asked before that is over. By the clock, as no timer counts the time that this computer slept.
    if (typeof said === 'object') { while (Date.now() < said.until && !signal.aborted) await pause(Math.min(said.until - Date.now(), LOOK_MS), signal); continue }
    if (said === 'refused') tries = TRIES_MS.length - 1
    await pause(TRIES_MS[tries]!, signal)
    tries = Math.min(tries + 1, TRIES_MS.length - 1)
  }
}

/** Until another account signs in here, or [signal]. */
async function untilOver(folder: string, parts: ChiefParts, signal: AbortSignal): Promise<void> {
  while (!signal.aborted && parts.folder() === folder) await pause(LOOK_MS, signal)
}

async function runIn(book: Book, since: string, parts: ChiefParts, signal: AbortSignal, log: Log): Promise<void> {
  const { folder } = book, reads = { folder, log, forgotten: () => book.forgot?.w, wrote: parts.wroteWords, readsApps: parts.readsApps }
  if (parts.isAlone) {
    const reader = await parts.openReader({ ...reads, isAlone: true })
    log(`listens · ${reader.agents().length} agents here`)
    try { await untilOver(folder, parts, signal) } finally { await reader.close() }
    return
  }
  let model: ModelAccess | null = null
  while (!model && !signal.aborted) {
    model = await parts.modelAccess(log)
    if (model) break
    if (parts.isRefused()) parts.devices.model(true)
    tellRunning(folder, { since, doing: 'no-model' })
    await pause(LOOK_MS, signal)
  }
  if (!model || signal.aborted) return
  tellRunning(folder, { since, doing: 'starting' })

  const reader = await parts.openReader({ ...reads, past: parts.past })
  const trace = openTrace(folder, log)
  try {
    const brain = await parts.openBrain({ book, reader, devices: parts.devices, model, log, trace })
    const opened = openOpened({ folder, reader, log })
    const stream = parts.openChief((line) => { reader.line(line); opened.line(line); if (!('opened' in line)) brain.line(line) })
    tellRunning(folder, { since, doing: 'ready' })
    log(`ready · ${reader.agents().length} agents on ${reader.machines().filter((machine) => machine.reachable).length} computers`)
    const closed = new AbortController()
    void tellAnswers(parts, model, closed.signal)
    try {
      await untilOver(folder, parts, signal)
    } finally {
      closed.abort()
      stream.close()
      opened.close()
      await brain.close()
    }
  } finally {
    await trace.close()
    await reader.close()
  }
}

/** The process: its log lines go to the daemon's log, and it ends when the devices process that holds its stdin does. `alone`, as its
 *  argument (host.ts): it only listens. */
export async function startChief(how = process.argv[3]): Promise<void> {
  ignoreLogWriteErrors()
  exitOnFatal('[chief]', 1)
  ensureUtf8Locale()
  installTimestampedConsole()
  const over = new AbortController()
  process.stdin.on('end', () => over.abort()).on('error', () => over.abort()).resume()
  process.once('SIGTERM', () => over.abort())
  const [{ openReader }, { openBrain }, { modelAccess, isModelRefused }, { createChiefClient }, { takesKey }] = await Promise.all([
    import('./listen/reader.js'), import('./brain/brain.js'), import('./model.js'), import('../devices/chiefClient.js'), import('./brain/reason.js'),
  ])
  const devices = createChiefClient(env.ADAPTER_DATA_DIR)
  await runChief({ folder: () => chiefFolder(), modelAccess, isRefused: isModelRefused, takesKey, openReader, openBrain, openChief: devices.openChief, past: devices.past, wroteWords: devices.wroteWords, readsApps: devices.readsApps, ...(how === 'alone' && { isAlone: true as const }), devices }, over.signal, (line) => console.log(line.startsWith('[chief]') ? line : `[chief] ${line}`))
  // All is closed: the devices process's pipe is the last thing that holds this one open.
  process.stdin.destroy()
}
