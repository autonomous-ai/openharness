/**
 * An agent restarted in its own pane, by a Restart or by a switch to another account, while its terminal is open in a
 * window on this computer and on a phone over the relay (#5842). tmux's `respawn-pane` clears the pane and tells a
 * control client nothing of it, only the new engine's output: both views kept the old screen, and the new engine drew
 * over it. Each now gets a keyframe of the new screen.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { expect, it, onTestFailed } from 'vitest'
import { TerminalBinaryKind, type TerminalBinaryClear } from '../src/lib/terminalBinary.js'
import { AccountAgent, AccountsDaemon } from './harness/accounts.js'
import { LocalClient, type Frame } from './harness/client.js'
import { until } from './harness/daemon.js'
import { startPhoneMachine, type PhoneMachine } from './harness/fleet.js'
import { P2pPhone } from './harness/p2pPhone.js'

const OLD_WORDS = 'words drawn before the respawn'
const WELCOME = 'Welcome to Claude Code (fake)'

const text = (frame: TerminalBinaryClear): string => Buffer.from(frame.compressed ? inflateSync(frame.bytes) : frame.bytes).toString('utf8')

/** What a view draws on its screen from [frames]: its last keyframe's rows, which come after the keyframe's last clear
 *  (the history it seeds comes before it, tmuxStream.ts), and the output after that keyframe. Null with no keyframe. */
const drawn = (frames: readonly TerminalBinaryClear[]): string | null => {
  const at = frames.findLastIndex((frame) => frame.kind === TerminalBinaryKind.keyframe)
  if (at < 0) return null
  const keyframe = text(frames[at])
  return keyframe.slice(keyframe.lastIndexOf('\u001b[H\u001b[2J'))
    + frames.slice(at + 1).filter((frame) => frame.kind === TerminalBinaryKind.output).map(text).join('')
}

/**
 * [agentId]'s terminal opened in the window [desk] holds and on a phone over the relay alone, which watches it; [say]
 * then has the engine draw [oldWords] on both, and [change] restarts the engine in its pane. Each view must end on the new
 * engine's screen, from a keyframe after the change, with none of [oldWords] on it.
 */
async function bothViewsRedraw(world: PhoneMachine, desk: LocalClient, agentId: string, oldWords: string,
  say: () => Promise<unknown>, change: () => Promise<void>): Promise<void> {
  let phone: P2pPhone | undefined
  let alive: NodeJS.Timeout | undefined
  try {
    const windowOpen = randomUUID()
    desk.send('terminal_open', { requestId: windowOpen, protocolVersion: 3, agentId, cols: 100, rows: 30 })
    const windowStream = (await desk.waitFor((frame: Frame) => frame.type === 'terminal_ready' && frame.payload?.requestId === windowOpen,
      30_000, 'the window\'s terminal_ready')).payload!.streamId as string
    phone = await P2pPhone.open(world)
    const phoneOpen = randomUUID()
    phone.send('terminal_open', { requestId: phoneOpen, protocolVersion: 3, agentId, cols: 100, rows: 30, takeover: false, compression: ['zlib'] }, 'relay')
    const phoneStream = (await until('the phone\'s terminal_ready', () => phone!.frames.find(({ frame }) =>
      frame.type === 'terminal_ready' && frame.payload?.requestId === phoneOpen), 30_000)).frame.payload!.streamId as string
    alive = setInterval(() => {
      desk.send('terminal_alive', { streamId: windowStream })
      phone!.send('terminal_alive', { streamId: phoneStream }, 'relay')
    }, 5_000)
    const windowFrames = () => desk.binaries.filter((frame) => frame.streamId === windowStream)
    const phoneFrames = () => phone!.binaries.filter(({ frame, transport }) => transport === 'relay' && frame.streamId === phoneStream)
      .map(({ frame }) => frame)
    await say()
    for (const frames of [windowFrames, phoneFrames]) {
      await until('the old words on the view', () => drawn(frames())?.includes(oldWords), 20_000)
    }

    const marks = { window: windowFrames().length, phone: phoneFrames().length }
    await change()
    // From a keyframe taken after the change: without one, the view's screen is still the old one, drawn over.
    for (const [view, frames, mark] of [['window', windowFrames, marks.window], ['phone', phoneFrames, marks.phone]] as const) {
      const screen = await until(`the new engine on the ${view}, from a keyframe after the change`, () => {
        const now = drawn(frames().slice(mark))
        return now?.includes(WELCOME) ? now : null
      }, 30_000)
      expect(screen, view).not.toContain(oldWords)
    }
    expect(phone.errors).toEqual([])
  } finally {
    if (alive) clearInterval(alive)
    await phone?.close().catch(() => {})
  }
}

it('a restart in place: the window and the phone over the relay each get a keyframe of the new screen alone', async () => {
  const world = await startPhoneMachine()
  const daemon = world.machine.daemon
  let desk: LocalClient | undefined
  onTestFailed(() => { console.log(`---- daemon log\n${daemon.log().split('\n').slice(-160).join('\n')}`) })
  try {
    desk = await LocalClient.connect(daemon, { machineId: world.machine.machineId })
    const cwd = join(daemon.projectsDir, 'restarted')
    mkdirSync(cwd)
    const created = await desk.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = created.agent.id as string
    await until('the agent to bind its conversation', async () =>
      ((await desk!.request('agents_list', { includeStopped: true })).agents as Array<Record<string, any>>)
        .find((agent) => agent.id === agentId && agent.sessionId && agent.status === 'active') ?? null, 60_000, 500)
    await bothViewsRedraw(world, desk, agentId, OLD_WORDS, () => desk!.turn(agentId, OLD_WORDS), async () => {
      const restarted = await desk!.request('agent_restart', { agentId }, 90_000)
      expect(restarted.error, JSON.stringify(restarted)).toBeUndefined()
    })
  } finally {
    desk?.close()
    await world.close()
  }
})

it('a switch to another account, in the same pane: the window and the phone over the relay each get a keyframe of the new screen alone', async () => {
  const world = await startPhoneMachine()
  const daemon = world.machine.daemon
  let on: AccountsDaemon | undefined
  onTestFailed(() => { console.log(`---- daemon log\n${daemon.log().split('\n').slice(-160).join('\n')}`) })
  try {
    on = await AccountsDaemon.over(daemon, world.machine.machineId)
    const a = await on.account('claude'), b = await on.account('claude')
    const agent = await AccountAgent.begin(on, a)
    const before = await agent.row()
    await bothViewsRedraw(world, on.client, agent.id, OLD_WORDS, () => agent.turn(OLD_WORDS), async () => {
      const { answer, mark } = await agent.tap({ to: b.id })
      expect(answer).toEqual({ state: 'moving' })
      expect(await agent.shows(/moved|refused|none/, mark)).toMatchObject({ show: 'moved', to: b.id })
      expect(await agent.row()).toMatchObject({ tmuxPane: before.tmuxPane, claudeHome: b.home })
    })
  } finally {
    on?.client.close()
    await world.close()
  }
})
