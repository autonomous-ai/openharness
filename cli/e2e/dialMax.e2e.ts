/**
 * A Harness Max on the real daemon (docs/plans/2026-12-07-harness-max-m1-design.md, section 1). The Max runs the Pro's
 * cable on the same ESP32-P4 USB-Serial-JTAG, whose losses host to device are silent, so the daemon must treat it as the
 * Pro there. A fake dial (harness/fakeDial.ts) greets with the Max's hello: the Pro's keys, `board: 'max'` and
 * `ota: 'v1'`, with `clock`, as the Pro's.
 * - The welcome names `resync`, and the daemon logs the greeting with `board max`.
 * - Every frame from the welcome on carries `seq`, 0 at each welcome and one more for each frame after it.
 * - The Max's `agent.open` reaches the window as `dial_open` for that agent.
 * - A Max saying `ota: 'v1'` has an image channel (the `harness-max` key): the daemon never logs that it has none. The
 *   suite offers no dial an image at all (`CABLE_FW_DISABLE`), so a missing `fw.offer` would prove nothing.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { FakeDial } from './harness/fakeDial.js'

/** What the Harness Max says in its greeting: the Pro's hello keys, with `clock`, as the Pro's. */
const MAX = {
  hw: 'harness-max', board: 'max', swarms: 'members-v1', recap: 'long-v1', activity: 'steps-v1', stats: 'turn-v1',
  player: 'library-v1', ota: 'v1', appFilter: 'v1', questionTier: 'v1', appCards: 'v1', needs: 'v1', clock: 'v1',
}

describe('a Harness Max on the cable', () => {
  it('is welcomed with resync, numbers every frame, and its agent.open reaches the window', async () => {
    const dial = await FakeDial.open({ capabilities: MAX })
    const daemon = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dial.path } })
    onTestFailed(() => { console.log(`---- daemon log\n${daemon.log().split('\n').slice(-120).join('\n')}\n---- the Max heard\n${dial.messages.map((m) => m.t).join(' ')}`) })
    // Resolves once the daemon's process has exited and its output pipes have ended: the whole log is in by then.
    let drained: Promise<void> | undefined
    try {
      await daemon.start()
      const child = daemon.child!
      drained = new Promise((done) => child.once('close', () => done()))
      const window = await LocalClient.connect(daemon)
      const cwd = join(daemon.projectsDir, 'dial-max')
      mkdirSync(cwd, { recursive: true })
      const created = await window.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 60_000)
      const agentId: string = created.agent.id
      await until('the agent to bind', async () => ((await window.request('agents_list', {})).agents as Array<Record<string, unknown>>)
        .find((agent) => agent.id === agentId)?.sessionId || null, 45_000, 500)
      window.send('app_swarms', { active: 't1', swarms: [{ id: 't1', name: 'Tab', agentIds: [agentId], panes: 1 }], tiles: [] })
      window.send('app_panes', { agentIds: [agentId], foreground: true })

      // The first list may be the empty desk the Max was plugged into; waiting for the agent's row reads on past it.
      await dial.greet()
      const row = await dial.next((m) => m.t === 'agent' && m.id === agentId, 60_000, 'the agent row')
      await dial.next((m) => m.t === 'agents.end', 30_000, 'the list\'s end', dial.messages.indexOf(row))

      const first = dial.messages.findIndex((m) => m.t === 'welcome')
      expect(dial.messages[first].features).toContain('resync')
      // The daemon's output reaches this test on a pipe of its own, beside the dial's frames: waited for, not read once.
      await until('the greeting logged with board max', () => daemon.log().includes(' board max') || null, 15_000)
      // Each welcome restarts the count; a hello the pseudo-terminal held until the port opened is welcomed too.
      let seq = 0
      for (const message of dial.messages.slice(first)) {
        if (message.t === 'welcome') seq = 0
        expect(message.seq, message.t).toBe(seq++)
      }

      const since = window.frames.length
      dial.send({ t: 'agent.open', agentId })
      const opened = await window.waitFor((f) => f.type === 'dial_open', 15_000, 'dial_open', since)
      expect(opened.payload?.agentId).toBe(agentId)
      window.close()
    } finally {
      await daemon.close()
      await dial.close()
    }

    // Decided after the greeting's push, from the hello's board and ota alone (fwPush.ts otaKeyFor): a Max with `ota`
    // is keyed `harness-max`, so the line a Max without one would get is never logged. Checked only once the daemon has
    // stopped and its pipes have ended (close() waits for its exit, not for the pipes to drain): read while it ran, the
    // line could still be on its way and the check pass for that alone. Reached only when the test body passed.
    await drained
    expect(daemon.log()).not.toContain('has no image channel')
  })
})
