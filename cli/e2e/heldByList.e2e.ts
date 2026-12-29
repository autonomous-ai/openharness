/**
 * Two computers of one account that take an update together reach each other as soon as both are back (#6094): two real
 * daemons over the fake relay (harness/fleet.ts), each pinning and trusting the other. A computer the account's machine
 * list shows offline is not dialled (lib/remoteRelay.ts `heldByList`): its selects are answered MACHINE_OFFLINE from the
 * list. The first one back reads that list while the other is still away, so what it read must not outlast the other's
 * return: a window on either computer reaches the other within 40 s of its node being up. Where the late one has the
 * account's dial it is reached within 10 s: the other opens a lane for that dial, which says it is back.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import WebSocket from 'ws'
import { until } from './harness/daemon.js'
import type { FakeBackend } from './harness/fakeBackend.js'
import { startFleet, type Fleet, type FleetMachine, type FleetOptions } from './harness/fleet.js'

/** How soon a computer back on the backend is reached. */
const REACHED_MS = 40_000
/** The same where it has the account's dial, as the other opens a lane for it (services/fleet.ts laneForSend). */
const REACHED_BY_LANE_MS = 10_000
/** How often a window asks for a computer it cannot reach, and how long one ask may take. */
const ASK_EVERY_MS = 2_000
const ASK_MS = 5_000

const ANSWERED = 'answered'
const HELD = 'refused 1013 MACHINE_OFFLINE'

/** A window on [from] opens [to]: `ANSWERED` once [to]'s own daemon answers a request, sealed over the relay, else what
 *  the window was told. */
async function ask(from: FleetMachine, to: FleetMachine): Promise<string> {
  const ws = new WebSocket(`ws+unix://${from.daemon.socketPath}:/api/local-ws`)
  const requestId = randomUUID()
  let connected = false
  let timer: NodeJS.Timeout | undefined
  try {
    return await new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(`${connected ? 'connected, but no answer' : 'nothing'} in ${ASK_MS} ms`), ASK_MS)
      ws.on('open', () => ws.send(JSON.stringify({ type: 'machine_select', payload: { machineId: to.machineId, localProtocolVersion: 1 } })))
      ws.on('message', (raw, binary) => {
        if (binary) return
        const frame = JSON.parse(raw.toString()) as { type?: string; payload?: { requestId?: unknown } }
        if (frame.type === 'connected') {
          connected = true
          ws.send(JSON.stringify({ type: 'agents_list', payload: { requestId } }))
        } else if (frame.type === 'agents_list_result' && frame.payload?.requestId === requestId) resolve(ANSWERED)
      })
      ws.on('close', (code, reason) => resolve(`refused ${code} ${reason.toString()}`))
      ws.on('error', (error) => resolve(`no socket: ${error.message}`))
    })
  } finally {
    clearTimeout(timer)
    ws.terminate()
  }
}

/** Asks until [to] answers, at most [withinMs] from [upAt], when its node came up: how long that took, ms. */
async function reached(from: FleetMachine, to: FleetMachine, upAt: number, withinMs: number): Promise<number> {
  const what = `${from.name} to reach ${to.name} within ${withinMs} ms of its node being up`
  await until(what, async () => {
    const answer = await ask(from, to)
    if (answer !== ANSWERED) throw new Error(answer)
    return true
  }, upAt + withinMs - Date.now(), ASK_EVERY_MS)
  const ms = Date.now() - upAt
  expect(ms, what).toBeLessThanOrEqual(withinMs)
  return ms
}

/** What an account's list says of [machine], read from [url]: the backend's own, or a daemon's, as its Desktop reads it. */
async function listed(url: string, headers: Record<string, string>, machine: FleetMachine): Promise<string | undefined> {
  const answer = await fetch(`${url}/api/machines`, { headers, signal: AbortSignal.timeout(30_000) })
  expect(answer.status).toBe(200)
  const { data } = await answer.json() as { data: { machines: Array<{ machineId: string; status: string }> } }
  return data.machines.find((row) => row.machineId === machine.machineId)?.status
}
const listedBy = ({ daemon }: FleetMachine, machine: FleetMachine) => listed(`http://127.0.0.1:${daemon.port}`, daemon.localHeaders(), machine)

/** The relay sockets the backend was asked for: with one computer up, its dials of the other. */
const relayDials = (backend: FakeBackend): number => backend.seen.filter((line) => line === 'WS /api/web-ws').length

const lanes = (backend: FakeBackend, machine: FleetMachine): string =>
  backend.lanes(machine.machineId).map(({ sendOnly }) => sendOnly ? 'send-only' : 'full').join(', ') || 'none'

describe('two computers that take an update together', () => {
  let fleet: Fleet | undefined
  afterEach(async () => { await fleet?.close(); fleet = undefined })

  /** Two computers that reach each other, both ways, each having listed the account's machines as its Desktop does when it
   *  opens. */
  async function linked(options: FleetOptions = {}): Promise<Fleet> {
    const f = await startFleet({ mutual: true, ...options })
    fleet = f
    onTestFailed(() => {
      for (const { name, daemon } of [f.a, f.b]) console.log(`---- ${name}'s daemon log\n${daemon.log().split('\n').slice(-150).join('\n')}`)
      console.log(`---- fake backend saw\n${f.backend.seen.slice(-60).join('\n')}`)
    })
    await until('both on the backend', () => f.backend.nodeUp(f.a.machineId) && f.backend.nodeUp(f.b.machineId), 30_000)
    expect(await Promise.all([listedBy(f.a, f.b), listedBy(f.b, f.a)])).toEqual(['running', 'running'])
    await Promise.all([reached(f.a, f.b, Date.now(), 30_000), reached(f.b, f.a, Date.now(), 30_000)])
    return f
  }

  /** Both stop together. [first] is back while the backend still shows [late] offline, and a window there is told so from
   *  the list, with no dial. Then [late] is back too, and each must reach the other: [first] within [withinMs]. */
  async function update(what: string, { backend }: Fleet, first: FleetMachine, late: FleetMachine, withinMs: number, lateBack: () => Promise<unknown> = async () => {}): Promise<void> {
    await Promise.all([first.daemon.stop(), late.daemon.stop()])
    backend.setOnline(late.machineId, false)
    backend.letBack(late.machineId)
    const dialled = relayDials(backend)
    await first.daemon.start()
    await until(`${first.name} on the backend`, () => backend.nodeUp(first.machineId), 30_000)
    expect(await listedBy(first, late)).toBe('offline')
    expect(await ask(first, late)).toBe(HELD)
    expect(relayDials(backend) - dialled, `relay dials of ${late.name} while the list shows it offline`).toBe(0)

    const back = async (): Promise<PromiseSettledResult<number>[]> => {
      await until(`${late.name} on the backend`, () => backend.nodeUp(late.machineId), 60_000, 20)
      const upAt = Date.now()
      const held = lanes(backend, first)
      expect(await listed(backend.httpUrl, { authorization: `Bearer ${first.token}` }, late)).toBe('running')
      const both = await Promise.allSettled([reached(first, late, upAt, withinMs), reached(late, first, upAt, REACHED_MS)])
      const [there, here] = both.map((each) => each.status === 'fulfilled' ? `in ${each.value} ms` : 'not in time')
      console.log(`${what}: from the late one's node up, it was reached ${there} and reached the first ${here}; the first's lane then: ${held}, now: ${lanes(backend, first)}`)
      return both
    }
    const [both] = await Promise.all([back(), late.daemon.start(), lateBack()])
    for (const each of both) if (each.status === 'rejected') throw each.reason
  }

  it('reach each other within 40 s of the late one being back, with no dial on the account', async () => {
    const f = await linked()
    await update('no dial', f, f.a, f.b, REACHED_MS)
  }, 300_000)

  it('reach each other, the late one within 10 s of being back, when it has the account\'s dial', async () => {
    // Plugged in once both listed the machines: a dial's attach tells only the computers its own has listed.
    const f = await linked({ dialOnA: true, plugLater: true })
    const dial = f.dial!
    await f.plug()
    await dial.greet()
    await until('B to hold its send-only lane for A\'s dial', () => f.backend.lanes(f.b.machineId).some((lane) => lane.sendOnly), 60_000)
    const since = dial.messages.length
    await update('a dial on the late one', f, f.b, f.a, REACHED_BY_LANE_MS, () => dial.greet(60_000, since))
  }, 300_000)
})
