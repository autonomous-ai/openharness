/**
 * A program's copy request (OSC 52) in a pane on another computer reaches the client whole, plain and wrapped for tmux,
 * and the first screen of an attach carries none: the Desktop copies from live output alone (#6036).
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { afterEach, expect, it } from 'vitest'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { LocalClient } from './harness/client.js'
import { until } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'

const base64 = (text: string) => Buffer.from(text).toString('base64')
const COPY = /\x1bPtmux;(?:\x1b\x1b|[^\x1b])*\x1b\\|\x1b\]52;[^\x07\x1b]*(?:\x07|\x1b\\)/g

async function attach(client: LocalClient, agentId: string) {
  const requestId = randomUUID()
  const from = client.binaries.length
  const answered = client.next((f) => ['terminal_ready', 'terminal_error'].includes(f.type) && f.payload?.requestId === requestId)
  client.send('terminal_open', { requestId, protocolVersion: 3, agentId, cols: 100, rows: 30 })
  const ready = await answered
  expect(ready.type, JSON.stringify(ready)).toBe('terminal_ready')
  const streamId = ready.payload!.streamId as string
  await client.waitForBinary((f) => f.streamId === streamId && f.kind === TerminalBinaryKind.keyframe, 20_000, 'keyframe', from)
  let acked = -1
  const text = (kind: TerminalBinaryKind) => {
    const frames = client.binaries.slice(from).filter((f) => f.streamId === streamId)
    // The pane's output waits for these once enough of it is on its way.
    const last = frames.at(-1)?.seq ?? -1
    if (last > acked) client.send('terminal_ack', { streamId, lastSeq: acked = last })
    return Buffer.concat(frames.filter((f) => f.kind === kind)
      .map((f) => f.compressed ? inflateSync(f.bytes) : Buffer.from(f.bytes))).toString('utf8')
  }
  return {
    output: () => text(TerminalBinaryKind.output),
    firstScreen: () => text(TerminalBinaryKind.keyframe),
    type: (line: string) => client.sendBinary({ kind: TerminalBinaryKind.input, streamId, seq: 0, compressed: false, bytes: Buffer.from(line) }),
  }
}

let fleet: Fleet | undefined
const clients: LocalClient[] = []
afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  await fleet?.close()
  fleet = undefined
})

it('a copy request in a pane on another computer reaches the client whole, and an attach repeats none', async () => {
  fleet = await startFleet({ mutual: true })
  const { a, b, backend } = fleet
  // A request for a computer that is not on the relay yet is never answered.
  await until('both machines connected to the backend', () => backend.nodeUp(a.machineId) && backend.nodeUp(b.machineId), 30_000)
  const connect = async () => {
    const client = await LocalClient.connect(a.daemon, { machineId: b.machineId })
    clients.push(client)
    return client
  }
  const client = await connect()
  const cwd = join(b.daemon.projectsDir, 'copy')
  mkdirSync(cwd, { recursive: true })
  const created = await client.request('shell_open', { creationId: randomUUID(), cwd, argv: ['/bin/sh', '-i'] }, 60_000)
  expect(created.error, JSON.stringify(created)).toBeUndefined()
  const pane = await attach(client, created.agent.id as string)

  const plain = `\x1b]52;c;${base64('plain')}\x07`
  const wrapped = `\x1bPtmux;\x1b\x1b]52;c;${base64('wrapped')}\x07\x1b\\`
  const long = `\x1b]52;c;${base64('x'.repeat(100_000))}\x07`
  writeFileSync(join(cwd, 'requests'), `${plain}${wrapped}${long}all-sent`)
  pane.type('cat requests\r')
  await until('the requests', () => pane.output().includes('all-sent') || null, 30_000, 50)
  expect(pane.output().match(COPY)).toEqual([plain, wrapped, long])

  const again = await attach(await connect(), created.agent.id as string)
  expect(again.firstScreen()).toContain('all-sent')
  expect(again.firstScreen().match(COPY)).toBeNull()
}, 180_000)
