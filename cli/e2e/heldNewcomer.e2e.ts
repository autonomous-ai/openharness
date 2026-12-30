/**
 * A held row is told to whoever comes later: a window that connects, a phone that opens a session, and the windows
 * again when the daemon reconnects to its backend. Each gets the words the row is held in, from what it asks
 * (`agents_list`) or from the reconnect's reconcile, not from the row's recovery retrying.
 *
 * A signed-in daemon on the fake backend (harness/fakeBackend.ts) with a phone paired through the fake relay, and a
 * stand-in Command Code: nothing reaches beyond this machine.
 */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, onTestFailed } from 'vitest'
import { commandcodeProjectSlug } from '../src/engines/commandcode/contract.js'
import { LocalClient, payloadOf, type Frame } from './harness/client.js'
import { until } from './harness/daemon.js'
import { startPhoneMachine, type PhoneMachine } from './harness/fleet.js'
import { RelayPhone } from './harness/relayPhone.js'

type Row = Record<string, any>
const SESSION = 'aaaaaaaa-1111-4222-8333-444444444444'
const HELD = /^Waiting for transcript interpretation:/

const rowIn = (agents: Row[], agentId: string): Row | undefined => agents.find((agent) => agent.id === agentId)
const deskRow = async (c: LocalClient, agentId: string): Promise<Row | undefined> =>
  rowIn((await c.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents, agentId)
const userLine = (text: string): string => `${JSON.stringify({ type: 'message', id: text, timestamp: new Date().toISOString(),
  message: { role: 'user', content: [{ type: 'text', text }], meta: { source: 'user' } } })}\n`

let world: PhoneMachine | undefined
let desk: LocalClient | undefined
let later: LocalClient | undefined
let phone: RelayPhone | undefined
let scratch: string | undefined
afterEach(async () => {
  phone?.close(); later?.close(); desk?.close()
  await world?.close()
  if (scratch) rmSync(scratch, { recursive: true, force: true })
  world = undefined; desk = undefined; later = undefined; phone = undefined; scratch = undefined
})

it('a held row: a window that connects, a phone that opens a session and a backend reconnect each get its words', async () => {
  const own = scratch = realpathSync(mkdtempSync(join(tmpdir(), 'held-newcomer-')))
  const home = join(own, 'commandcode'), bin = join(own, 'commandcode-bin'), pidFile = join(own, 'engine.pid')
  writeFileSync(bin, `#!${process.execPath}
if (process.argv.includes('--version') || process.argv.includes('--help')) { console.log('1.0.0 --force'); process.exit(0) }
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on('SIGINT', () => {}); if (process.stdin.isTTY) process.stdin.setRawMode(true); process.stdin.resume();
console.log('fixture-ready'); setInterval(() => {}, 1000);
`, { mode: 0o755 })
  const w = world = await startPhoneMachine({ env: { COMMANDCODE_HOME: home, COMMANDCODE_PATH: bin } })
  const { backend, machine } = w, d = machine.daemon
  onTestFailed(() => {
    console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`)
    console.log(`---- fake backend saw\n${backend.seen.slice(-40).join('\n')}`)
  })
  await until('the machine to be connected to the backend', () => backend.nodeUp(machine.machineId) || null, 30_000)
  const c = desk = await LocalClient.connect(d, { machineId: machine.machineId })

  const cwd = join(d.projectsDir, 'held')
  mkdirSync(cwd)
  const file = join(home, 'projects', commandcodeProjectSlug(cwd), `${SESSION}.jsonl`)
  mkdirSync(dirname(file), { recursive: true })
  const made = await c.request('agent_create', { engine: 'commandcode', cwd, bypassPermission: true }, 60_000)
  expect(made.error, JSON.stringify(made)).toBeUndefined()
  const agentId = String(made.agent.id)
  const pane = String(made.agent.terminal?.runtimes?.[0]?.paneId ?? made.agent.tmuxPane)
  await until('the stand-in to start', async () => (await d.capture(pane)).includes('fixture-ready') || null, 20_000, 100)
  const callerPid = Number(readFileSync(pidFile, 'utf8'))
  const sessionStart = async (): Promise<void> => {
    const answer = await fetch(`http://127.0.0.1:${d.port}/api/hook/session-start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-harness-hook-token': d.hookCredential() },
      body: JSON.stringify({ engine: 'commandcode', sessionId: SESSION, cwd, tmuxPane: pane, callerPid, hookEvent: 'SessionStart', transcriptPath: file }),
    })
    expect(answer.status).toBe(200)
  }

  writeFileSync(file, userLine('hello'))
  await sessionStart()
  await until('the row to bind', async () => (await deskRow(c, agentId))?.sessionId === SESSION || null, 30_000, 200)
  await until('the transcript to be read', () => / attached · engine=/.test(d.log()) || null, 20_000, 100)
  const live = c.next((f: Frame) => f.type === 'turn_started' && f.agentId === agentId && f.payload?.userMessage === 'one' && !f.replay, 20_000, 'a live line')
  appendFileSync(file, userLine('one'))
  await live
  // The engine is halfway through writing its next record when the person cancels: where the Cancel falls cannot be
  // read, and the row is held until a new reading.
  appendFileSync(file, '{"type":"message"')
  c.send('cancel', { agentId })
  // Nothing answers a Cancel; a request sent after it on the same socket is answered once it is taken.
  await deskRow(c, agentId)
  // The words the row keeps are its recovery's, said once when they are first taken.
  await until('the hold to be taken by its recovery', () => /\[transcripts\] commandcode row held: /.test(d.log()) || null, 30_000, 100)
  const words: string = await until('the row to be held', async () => {
    const held = (await deskRow(c, agentId))?.identityHold
    return typeof held === 'string' && HELD.test(held) ? held : null
  }, 30_000, 200)

  // A window that connects asks for the rows.
  later = await LocalClient.connect(d, { machineId: machine.machineId })
  expect((await deskRow(later, agentId))?.identityHold).toBe(words)

  // A phone that opens a session asks for them over the relay.
  const p = phone = new RelayPhone({ backend, machineId: machine.machineId, identity: w.phone.identity, machinePub: machine.identity.pub, token: w.phone.token })
  await p.open()
  expect(rowIn((await p.request('agents_list', {}, 30_000)).agents, agentId)?.identityHold).toBe(words)

  // The backend restarts: the daemon's reconcile on reconnect tells the windows the row again.
  const from = c.frames.length
  await backend.restart(3_000)
  await until('the machine to be back on the relay', () => backend.nodeUp(machine.machineId) || null, 60_000, 200)
  const told = await c.waitFor((f: Frame) => f.type === 'agent_synced' && f.payload?.agent?.id === agentId, 30_000, 'the row told after the reconnect', from)
  expect(payloadOf(told).agent.identityHold).toBe(words)
  await until('the phone to open a new session', async () => { await p.open(10_000); return true }, 60_000, 500)
  expect(rowIn((await p.request('agents_list', {}, 30_000)).agents, agentId)?.identityHold).toBe(words)
})
