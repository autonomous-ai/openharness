/**
 * A pane respawned in place under an open stream (#5842). tmux's `respawn-pane -k` clears the pane, homes the cursor,
 * leaves the alternate screen and resets its modes, and a control client is sent no byte of it: only the new
 * process's output. A view that kept the old screen drew the new agent over it, old rows and old line tails and all.
 *
 * A real, private tmux (testing/isolatedTmux.ts), the daemon's own backend, coordinator and stream manager. What a view
 * holds is replayed into a second pane of the same size, so tmux itself draws it, and compared with the live pane.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveBinaryOnPath } from './binaryOnPath.js'
import { paneServers, TMUX_SERVER_FORMAT } from './paneServers.js'
import type { RegisteredSession } from './registry.js'
import { TerminalBackendCoordinator } from './terminalBackendCoordinator.js'
import { TerminalBinaryKind, type TerminalBinaryClear } from './terminalBinary.js'
import { terminalRouteKey } from './terminalRuntime.js'
import { TerminalStreamManager } from './terminalStreamManager.js'
import type { TmuxRuntimeRef } from './terminalTypes.js'
import { TmuxBackend } from './tmuxBackend.js'
import { isolatedTmux, type IsolatedTmux } from '../testing/isolatedTmux.js'

const COLS = 60
const ROWS = 12
/** Full-width rows and a cursor left mid-screen: what a view keeps is plain to see. */
const OLD = `i=1; while [ $i -le 30 ]; do printf 'OLD-ROW-%02d-%s\\n' $i '${'='.repeat(COLS - 12)}'; i=$((i+1)); done; printf 'OLD-TAIL'; exec sleep 600`
/** Prints at once, shorter than every old row, then waits. */
const NEW = ['/bin/sh', '-c', "printf 'NEW-1\\nNEW-2\\n'; exec sleep 600"]

const bytesOf = (frame: TerminalBinaryClear): Buffer =>
  frame.compressed ? inflateSync(frame.bytes) : Buffer.from(frame.bytes)

describe.skipIf(!resolveBinaryOnPath('tmux'))('a pane respawned in place under an open stream (#5842)', () => {
  let tmux: IsolatedTmux
  let replays = 0

  beforeEach(async () => {
    tmux = await isolatedTmux({ TERM: 'xterm-256color' })
    // The backend and its control clients run a bare `tmux`: on this server, never the developer's.
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('TMUX_PANE', undefined)
    vi.stubEnv('TMUX_TMPDIR', tmux.root)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await tmux.close()
  })

  /** The screen and cursor a view holds: its last keyframe and the output after it, drawn by tmux in a pane of its own. */
  async function drawn(frames: readonly TerminalBinaryClear[]): Promise<string> {
    const name = `view-${++replays}`
    const from = frames.findLastIndex((frame) => frame.kind === TerminalBinaryKind.keyframe)
    const view = Buffer.concat(frames.slice(from).filter((frame) => frame.kind !== TerminalBinaryKind.sync).map(bytesOf))
    const file = join(tmux.root, `${name}.bin`)
    await writeFile(file, view)
    // Raw output: the bytes reach tmux as the view's emulator got them, no newline turned into a CRLF.
    const pane = await tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', name, '-x', String(COLS), '-y', String(ROWS),
      '/bin/sh', '-c', `stty -opost -echo; cat '${file}'; exec sleep 600`)
    await vi.waitFor(async () => expect(await tmux.run('display-message', '-p', '-t', pane, '#{pane_current_command}')).toBe('sleep'))
    const screen = await tmux.run('capture-pane', '-p', '-t', pane)
    const cursor = await tmux.run('display-message', '-p', '-t', pane, '#{cursor_x},#{cursor_y}')
    await tmux.run('kill-session', '-t', name)
    return `${screen}\n@${cursor}`
  }

  async function live(paneId: string): Promise<string> {
    const screen = await tmux.run('capture-pane', '-p', '-t', paneId)
    return `${screen}\n@${await tmux.run('display-message', '-p', '-t', paneId, '#{cursor_x},#{cursor_y}')}`
  }

  for (const view of [
    { name: 'a window on this computer', connId: 'local:window', loopback: true, compression: ['none'] },
    { name: 'a remote view (zlib)', connId: 'remote:view', loopback: false, compression: ['zlib'] },
  ]) {
    it(`gives ${view.name} one keyframe of the new screen, and what follows it draws exactly tmux's`, async () => {
      const paneId = await tmux.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', 'agent', '-x', String(COLS), '-y', String(ROWS),
        '/bin/sh', '-c', OLD)
      await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', paneId)).toContain('OLD-TAIL'))
      const runtime: TmuxRuntimeRef = { backend: 'tmux', paneId }
      const backend = new TmuxBackend()
      const session = {
        agentId: 'agent-respawned', sessionId: 'session-respawned', engine: 'claude', active: true,
        registeredAt: Date.now(), touchedAt: Date.now(), runtimes: [runtime], primaryRuntimeKey: terminalRouteKey(runtime),
      } as unknown as RegisteredSession
      paneServers.made(session.agentId, runtime, await tmux.run('display-message', '-p', TMUX_SERVER_FORMAT))
      const frames: TerminalBinaryClear[] = []
      const events: Array<{ event: string; fields: Record<string, unknown> }> = []
      const manager = new TerminalStreamManager({
        terminals: new TerminalBackendCoordinator([backend], ['tmux']),
        resolveAgent: (agentId) => agentId === session.agentId ? session : undefined,
        sendTarget: () => true,
        sendBinaryTarget: (_connId, frame) => { frames.push(frame); return true },
        isLoopback: () => view.loopback,
        streamingAvailable: true,
        diagnostic: (event, fields) => events.push({ event, fields }),
      })
      try {
        await manager.handleFrame(view.connId, 'terminal_open', {
          requestId: 'open', protocolVersion: 3, agentId: session.agentId, cols: COLS, rows: ROWS, compression: view.compression,
        })
        expect(frames.filter((frame) => frame.kind === TerminalBinaryKind.keyframe)).toHaveLength(1)
        expect(await drawn(frames)).toBe(await live(paneId))

        const respawnedAt = frames.length
        expect(await backend.respawn(runtime, { command: NEW, server: paneServers.of(session.agentId, runtime) })).toMatchObject({ state: 'succeeded' })
        await vi.waitFor(async () => expect(await tmux.run('capture-pane', '-p', '-t', paneId)).toContain('NEW-2'))
        await vi.waitFor(() => expect(frames.slice(respawnedAt).some((frame) => frame.kind === TerminalBinaryKind.keyframe)).toBe(true),
          { timeout: 3_000 })
        await vi.waitFor(async () => expect(await drawn(frames)).toBe(await live(paneId)), { timeout: 3_000 })
        expect(await drawn(frames)).not.toContain('OLD-')
        expect(frames.slice(respawnedAt).filter((frame) => frame.kind === TerminalBinaryKind.keyframe)).toHaveLength(1)
        expect(events.filter(({ event }) => event === 'keyframe_sent').map(({ fields }) => fields.reason)).toEqual(['open', 'respawn'])
      } finally {
        await manager.stop()
      }
    })
  }
})
