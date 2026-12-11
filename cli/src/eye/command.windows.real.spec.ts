// `harness eye` over the devices' real named pipe on Windows: the command finds the listener by its record, proves the
// token and reaches the Eye's module, whose dock a FakeEye feeds. Each run proves its pane as Windows does
// (windowsRunningPane over a process table), and the module asks whose agent that pane is, held to the parents that
// crossed the pipe. The unit specs give runEye a stand-in ask and stream (command.spec.ts) and give the module a
// stand-in listener (cable/eye/eye.spec.ts); this is the one run of the whole path on the pipe. Windows only.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { createEye } from '../cable/eye/eye.js'
import { EYE_WHY } from '../cable/eye/eyeWire.js'
import { EYE_INTERFACE, EYE_PRODUCT_ID, EYE_VENDOR_ID } from '../cable/serial.js'
import { streamDevices } from '../devices/listenerClient.js'
import { UNPROVEN, windowsRunningPane } from '../lib/callerPane.js'
import type { ProcessRow } from '../lib/processTable.js'
import { newPipePath } from '../lib/windows/pipeAuth.js'
import { openDevicesListener } from '../services/devicesListener.js'
import { FakeEye } from '../testing/fakeEye.js'
import { runEye } from './command.js'

const cleanup: Array<() => unknown> = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

const JPEG = Buffer.from([0xff, 0xd8, ...Buffer.from('MARK-JPEG-PIPE'), 0xff, 0xd9])
/** Six agents, each in its pty-host pane: the line holds one ask per agent, and five at most. */
const AGENTS = Array.from({ length: 6 }, (_, i) => ({ agentId: `agent-0${i + 1}`, pane: `p1:%${i + 1}`, name: `Builder0${i + 1}` }))

const row = (pid: number, parentPid: number, startMarker: string, executable: string): ProcessRow =>
  ({ pid, parentPid, startMarker, executable, args: '' })
/** This process under a parent that started before it (`w:<FILETIME>`), as the PTY host's table gives them. */
const ROWS = [row(process.pid, process.ppid, 'w:20', 'node.exe'), row(process.ppid, 1, 'w:10', 'claude.exe')]
/** The same, with the PTY host as the parent: a command in a pane that names none. */
const ROWS_UNDER_PTY_HOST = [row(process.pid, process.ppid, 'w:20', 'node.exe'), row(process.ppid, 1, 'w:10', 'harness-pty.exe')]

describe.runIf(process.platform === 'win32')('harness eye over a real pipe on Windows', () => {
  it('the command reaches eyeAsk and eyeShow over the devices pipe', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'eye-pipe-'))
    cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }))
    const logs: string[] = []
    const eye = createEye({
      dataDir,
      agents: () => AGENTS.map(({ agentId }) => ({ agentId, engine: 'claude' }) as AgentView),
      displayName: (agent) => AGENTS.find(({ agentId }) => agentId === agent.agentId)!.name,
      // As the core's agents.ofPane: the pane's agent only when its parents, sent over the pipe, hold this process.
      ofPane: async (pane, ancestors) => {
        const agent = AGENTS.find((own) => own.pane === pane)
        return agent && ancestors.includes(process.pid) ? { agentId: agent.agentId, guest: false } : null
      },
      log: (line) => void logs.push(line),
      changed: () => {},
    })
    const listener = await openDevicesListener({ path: null, pipe: { path: newPipePath(), dataDir }, handlers: { ...eye.handlers }, log: () => {} })
    cleanup.push(() => listener!.close())
    // As the devices process stops: the Eye's asks end while their streams are open, then the listener closes.
    cleanup.push(() => eye.stop())

    const fake = new FakeEye()
    eye.dock.seen([{ path: 'COM7', vendorId: EYE_VENDOR_ID, productId: EYE_PRODUCT_ID, serialNumber: '5a7b', session: '1', iface: EYE_INTERFACE }],
      (port, onData, onClosed) => fake.open(port, onData, onClosed))
    await vi.waitFor(() => expect(fake.opened).toBe(1))
    fake.hello()
    await vi.waitFor(() => expect(eye.status()?.state.on).toBe(true))

    /** One `harness eye` run in [pane], its stdout and stderr lines; [opened]: its stream reached the module. */
    const runFrom = (pane: () => ReturnType<typeof windowsRunningPane>, args: string[]) => {
      const out: string[] = []
      const err: string[] = []
      const opened: boolean[] = []
      const code = runEye(args, {
        dataDir,
        env: {},
        pane,
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        stream: async (...call) => {
          const was = await streamDevices(...call)
          opened.push(was)
          return was
        },
      })
      return { code, out, err, opened }
    }
    /** One run by agent [n] (1-6), in its own pane. */
    const run = (n: number, args: string[]) => runFrom(() => windowsRunningPane(AGENTS[n - 1]!.pane, async () => ROWS), args)
    const looks = () => fake.received.filter((message) => message.t === 'eye.look')

    // A command under the PTY host that names no pane can't prove one, and a person's terminal is no agent: each exits
    // 5 and opens no stream.
    const unproven = runFrom(() => windowsRunningPane(undefined, async () => ROWS_UNDER_PTY_HOST), ['look'])
    expect(await unproven.code).toBe(5)
    expect(unproven.out).toEqual([UNPROVEN])
    expect(unproven.opened).toEqual([])
    const person = runFrom(() => windowsRunningPane(undefined, async () => ROWS), ['look'])
    expect(await person.code).toBe(5)
    expect(person.out).toEqual([EYE_WHY.notAgent])
    expect(person.opened).toEqual([])

    // look: the path once the fake sends the image for its eye.look.
    const look = run(1, ['look'])
    await vi.waitFor(() => expect(looks()).toHaveLength(1))
    await vi.waitFor(() => expect(look.err).toEqual(['looking…']))
    fake.image(fake.lastAsk()!, JPEG)
    expect(await look.code).toBe(0)
    expect(look.err).toEqual(['looking…', EYE_WHY.deleted])
    expect(look.out).toHaveLength(1)
    expect(readFileSync(look.out[0]!)).toEqual(JPEG)

    // show, with no look running.
    const shown = run(1, ['show', 'flashing'])
    expect(await shown.code).toBe(0)
    expect(shown.out).toEqual(['shown'])
    expect(fake.received.filter((message) => message.t === 'eye.show')).toEqual([{ t: 'eye.show', agent: 'Builder01', text: 'flashing' }])

    // Five asks live, each waited into its place: one looking, four in line.
    const live = [run(1, ['look'])]
    await vi.waitFor(() => expect(live[0]!.err).toEqual(['looking…']))
    for (let n = 2; n <= 5; n++) {
      live.push(run(n, ['look']))
      await vi.waitFor(() => expect(live[n - 1]!.err).toEqual([`${n}${n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'} in line · Builder01 is looking`]))
    }
    // The sixth: its stream opened, under the listener's keyed limit of 6, and the module answered it busy.
    const sixth = run(6, ['look'])
    expect(await sixth.code).toBe(6)
    expect(sixth.out).toEqual([EYE_WHY.lineFull])
    expect(sixth.opened).toEqual([true])
    expect(logs).toContain('[eye] ask · look · busy · line 5')
    expect(looks()).toHaveLength(2)

    // The devices stop: every live ask ends with exit 5.
    await eye.stop()
    expect(await Promise.all(live.map(({ code }) => code))).toEqual([5, 5, 5, 5, 5])
  }, 60_000)
})
