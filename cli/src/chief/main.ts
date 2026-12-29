/**
 * Chief's own process (`harness __chief`, chief/host.ts): Listen, the brain and the devices' stream, joined
 * (devices/harness-pro/docs/chief.md). It reads one account's agents into that account's folder, so it starts over when
 * another account signs in here.
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { env } from '../config/env.js'
import { readAuthSession } from '../lib/authSession.js'
import { ensureUtf8Locale } from '../lib/childLocale.js'
import { exitOnFatal, ignoreLogWriteErrors, installTimestampedConsole } from '../lib/log.js'
import type { ChiefAgent, ChiefLine, Devices, Log, ModelAccess, OpenBrain, OpenReader, Reader } from './types.js'
import { openTrace, tellRunning } from './watch/store.js'

/** How often it looks for what it waits on: a sign-in, the model's key, another account here. A small file's read each. */
export const LOOK_MS = 60_000

/** The folder of the account signed in here, or null with nobody signed in. A hash: a folder's name is no place for an id. */
export function chiefFolder(machineId = readAuthSession()?.machineId, dataDir = env.ADAPTER_DATA_DIR): string | null {
  return machineId ? join(dataDir, 'chief', createHash('sha256').update(machineId).digest('hex').slice(0, 16)) : null
}

export interface ChiefParts {
  folder: () => string | null
  modelAccess: (log: Log) => Promise<ModelAccess | null>
  openReader: OpenReader
  openBrain: OpenBrain
  devices: Devices
  openChief: (line: (line: ChiefLine) => void) => { close(): void }
  /** Live's order on the Pro. */
  keys: (ids: string[]) => Promise<void>
}

/** The agents the person wrote to, the one they wrote to last first. */
export function liveOrder(agents: ChiefAgent[]): string[] {
  return agents.filter((agent) => agent.personAt && agent.state !== 'gone').sort((a, b) => b.personAt.localeCompare(a.personAt)).map((agent) => agent.id)
}

/** Tells [keys] the order now and each time it changes, until the returned function is called. */
function followOrder(reader: Reader, keys: ChiefParts['keys']): () => void {
  let told: string | undefined
  const tell = (): void => {
    const order = liveOrder(reader.agents())
    const now = order.join()
    if (now === told) return
    told = now
    void keys(order)
  }
  tell()
  return reader.follow(tell)
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) { done(); return }
    const end = (): void => { clearTimeout(timer); signal.removeEventListener('abort', end); done() }
    const timer = setTimeout(end, ms)
    signal.addEventListener('abort', end)
  })
}

/** Until [signal]. Resolves with everything closed, also when another account signs in or its folder is deleted
 *  (chief/command.ts), for the host to start it over. */
export async function runChief(parts: ChiefParts, signal: AbortSignal, log: Log): Promise<void> {
  let folder = parts.folder()
  while (!folder && !signal.aborted) { await pause(LOOK_MS, signal); folder = parts.folder() }
  if (!folder || signal.aborted) return
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  chmodSync(folder, 0o700)
  const since = new Date().toISOString()
  try { await runIn(folder, since, parts, signal, log) } finally { tellRunning(folder, null) }
}

async function runIn(folder: string, since: string, parts: ChiefParts, signal: AbortSignal, log: Log): Promise<void> {
  let model: ModelAccess | null = null
  while (!model && !signal.aborted) {
    model = await parts.modelAccess(log)
    if (model) break
    tellRunning(folder, { since, doing: 'no-model' })
    await pause(LOOK_MS, signal)
  }
  if (!model || signal.aborted) return
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  tellRunning(folder, { since, doing: 'starting' })

  const reader = await parts.openReader({ folder, log })
  const trace = openTrace(folder, log)
  try {
    const brain = await parts.openBrain({ folder, reader, devices: parts.devices, model, log, trace })
    const stream = parts.openChief((line) => brain.line(line))
    const unfollow = followOrder(reader, parts.keys)
    tellRunning(folder, { since, doing: 'ready' })
    log(`ready · ${reader.agents().length} agents on ${reader.machines().filter((machine) => machine.reachable).length} computers`)
    try {
      while (!signal.aborted && parts.folder() === folder && existsSync(folder)) await pause(LOOK_MS, signal)
    } finally {
      unfollow()
      stream.close()
      await brain.close()
    }
  } finally {
    await trace.close()
    await reader.close()
  }
}

/** The process: its log lines go to the daemon's log, and it ends when the devices process that holds its stdin does. */
export async function startChief(): Promise<void> {
  ignoreLogWriteErrors()
  exitOnFatal('[chief]', 1)
  ensureUtf8Locale()
  installTimestampedConsole()
  const over = new AbortController()
  process.stdin.on('end', () => over.abort()).on('error', () => over.abort()).resume()
  process.once('SIGTERM', () => over.abort())
  const [{ openReader }, { openBrain }, { modelAccess }, client] = await Promise.all([
    import('./listen/reader.js'), import('./brain/brain.js'), import('./model.js'), import('../devices/chiefClient.js'),
  ])
  await runChief({
    folder: () => chiefFolder(), modelAccess, openReader, openBrain, openChief: client.openChief, keys: client.chiefKeys,
    devices: { light: client.chiefLight, say: client.chiefSay, end: client.chiefEnd, send: client.chiefSend },
  }, over.signal, (line) => console.log(line.startsWith('[chief]') ? line : `[chief] ${line}`))
  // All is closed: the devices process's pipe is the last thing that holds this one open.
  process.stdin.destroy()
}
