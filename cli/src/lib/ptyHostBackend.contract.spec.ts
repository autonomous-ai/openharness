// The terminal contract and the host-connection lifecycle against the real Harness PTY host. Build it first, then:
//   cd pty && cargo +stable build
//   cd cli && HARNESS_PTY_BIN=$(pwd)/../pty/target/debug/harness-pty npm run test:terminal-contract
import { accessSync, constants, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PtyHostBackend } from './ptyHostBackend.js'
import { PTY_HOST_INSTANCE, PTY_HOST_INSTANCE_SOURCE } from './ptyHost/instance.js'
import { listDiscoveries } from './ptyHost/launch.js'
import { PTY_PROTOCOL } from './ptyHost/protocol.js'
import { TerminalAgentReconciler } from './terminalAgentReconciler.js'
import { removeTree, runTerminalBackendContract, SHELL } from './terminalBackend.contract.js'
import { terminalRouteKey } from './terminalRuntime.js'
import type { TerminalInventoryResult } from './terminalTypes.js'

const enabled = process.env.RUN_TERMINAL_CONTRACT === '1'
// A run that asks for the contract and has no host to run it on fails: skipped, it would pass on the tmux half alone.
if (enabled && !isProgram(process.env.HARNESS_PTY_BIN)) {
  throw new Error('RUN_TERMINAL_CONTRACT=1 needs HARNESS_PTY_BIN to name a built harness-pty (cargo build --locked --manifest-path pty/Cargo.toml)')
}
const CASE_TIMEOUT_MS = process.platform === 'win32' ? 40_000 : 15_000

function isProgram(path: string | undefined): boolean {
  if (!path || !statSync(path, { throwIfNoEntry: false })?.isFile()) return false
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** A fresh `--home`: a host of its own, never the user's. */
const freshHome = (prefix: string) => mkdtempSync(join(tmpdir(), prefix))

/** Stop the host serving [home] (its panes go with it) and remove the home. */
async function stopHost(home: string): Promise<void> {
  const pid = listDiscoveries(home).findLast((found) => found.protocol === PTY_PROTOCOL)?.pid
  if (pid) {
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
  }
  await removeTree(home)
}

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = process.platform === 'win32' ? 20_000 : 10_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (ok(value) || Date.now() > end) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** A backend on a host of its own in [home], ready; one that is not fails saying why, and leaves no host. */
async function readyBackend(home: string): Promise<PtyHostBackend> {
  const backend = new PtyHostBackend({ home })
  const prepared = await backend.prepare({ ownedPanes: new Map() }).catch(async (error: unknown) => {
    backend.dispose()
    await stopHost(home)
    throw new Error(`ptyhost contract: prepare threw: ${error instanceof Error ? error.message : String(error)}`)
  })
  if (prepared.state !== 'ready') {
    backend.dispose()
    await stopHost(home)
    throw new Error(`ptyhost contract: the host is unavailable (${prepared.code}): ${prepared.reason}`)
  }
  return backend
}

;(enabled ? runTerminalBackendContract : () => describe.skip('ptyhost contract', () => {}))('ptyhost', async () => {
  const home = freshHome('pty-contract-')
  const backend = await readyBackend(home)
  return { backend, cleanup: async () => { backend.dispose(); await stopHost(home) } }
})

;(enabled ? describe : describe.skip)('ptyhost lifecycle', () => {
  it('host death makes the backend unavailable, then a reconnect reaches a new host without the old panes', async () => {
    const home = freshHome('pty-death-')
    const backend = await readyBackend(home)
    try {
      const replaced: number[] = []
      backend.onHostReplaced = () => replaced.push(Date.now())
      const created = await backend.create({ command: SHELL })
      if (created.state !== 'succeeded') throw new Error(`create failed: ${JSON.stringify(created)}`)
      const before = listDiscoveries(home).findLast((found) => found.protocol === PTY_PROTOCOL)!
      process.kill(before.pid, 'SIGKILL')
      await new Promise((resolve) => setTimeout(resolve, 300))
      // Disconnected: unavailable, never an empty listing (which would read as every pane gone).
      expect((await backend.inventory()).state).toBe('unavailable')
      // The reconnect, 1 s after the loss, starts a new host: it has no panes.
      const inventory = await until<TerminalInventoryResult>(() => backend.inventory(), (inv) => inv.state === 'available')
      expect(inventory).toEqual({ state: 'available', roots: [] })
      const after = listDiscoveries(home).findLast((found) => found.protocol === PTY_PROTOCOL)!
      expect(after.pid).not.toBe(before.pid)
      // A Windows host draws a new pipe name each start; the reconnect followed the discovery file to it.
      if (process.platform === 'win32') {
        expect(after.endpoint).not.toBe(before.endpoint)
        // `harness-pty-<16 hex of the user and home>-<16 random hex>-<instance>` (pty/src/transport/windows.rs): the
        // instance is the host's own, `p<protocol>-<version>`, dashes and all.
        expect(after.instance).toMatch(PTY_HOST_INSTANCE)
        expect(after.endpoint).toMatch(new RegExp(String.raw`^\\\\\.\\pipe\\harness-pty-[0-9a-f]{16}-[0-9a-f]{16}-${PTY_HOST_INSTANCE_SOURCE}$`))
        expect(after.endpoint.endsWith(`-${after.instance}`)).toBe(true)
      }
      expect(replaced).toHaveLength(1)
      expect(await backend.paneState(created.runtime)).toBe('gone')
      // The new host never hands out an id the dead one used: the old runtime cannot name a new pane.
      const fresh = await backend.create({ command: SHELL })
      if (fresh.state !== 'succeeded') throw new Error(`create failed: ${JSON.stringify(fresh)}`)
      expect(fresh.runtime.paneId).not.toBe(created.runtime.paneId)
      expect(Number(fresh.runtime.paneId.slice(1))).toBeGreaterThan(Number(created.runtime.paneId.slice(1)))
      expect(await backend.paneState(created.runtime)).toBe('gone')
      expect((await backend.kill(fresh.runtime)).state).toBe('succeeded')
    } finally {
      backend.dispose()
      await stopHost(home)
    }
  }, CASE_TIMEOUT_MS)

  it('a restarted daemon reattaches to the host and finds its pane', async () => {
    const home = freshHome('pty-reattach-')
    const first = await readyBackend(home)
    let second: PtyHostBackend | null = null
    try {
      const created = await first.create({ command: SHELL })
      if (created.state !== 'succeeded') throw new Error(`create failed: ${JSON.stringify(created)}`)
      first.dispose() // the daemon exiting: the host and its pane stay
      second = await readyBackend(home) // the restarted daemon
      const inventory = await second.inventory()
      expect(inventory.state === 'available' && inventory.roots.some((root) => root.runtime.paneId === created.runtime.paneId)).toBe(true)
      expect(await second.paneState(created.runtime)).toMatchObject({ dead: false })
      expect((await second.kill(created.runtime)).state).toBe('succeeded')
    } finally {
      first.dispose()
      second?.dispose()
      await stopHost(home)
    }
  }, CASE_TIMEOUT_MS)

  // A Windows guest's own host (windows/guestHostBackend.ts) is one of these, never discovered: a pass reads its panes'
  // titles alone (#5674).
  it('a discovery pass tells a title that changed on a host it does not discover, and finds no agent there', async () => {
    const home = freshHome('pty-titles-')
    const backend = await readyBackend(home)
    const told = new Map<string, string>()
    const found: unknown[] = []
    const reconciler = new TerminalAgentReconciler({
      current: () => [], backends: [], backendOrder: ['ptyhost'], titleHosts: () => [backend],
      probe: async () => ({ processTableAvailable: true, targets: [], agents: [], ambiguousPlacements: new Set() }),
      onDiscovered: (agent) => { found.push(agent) }, onObserved: () => {}, onDormant: () => {}, onRemoved: () => {},
      onTitles: (titles, changed) => { for (const route of changed) told.set(route, titles.get(route)?.title ?? '') },
    })
    try {
      // Each line it reads becomes its title, as an engine sets one (OSC 0).
      const script = String.raw`process.stdin.on('data', (line) => process.stdout.write('\x1b]0;' + String(line).trim() + '\x07')); process.stdout.write('\x1b]0;Plan the release\x07')`
      const created = await backend.create({ command: [process.execPath, '-e', script] })
      if (created.state !== 'succeeded') throw new Error(`create failed: ${JSON.stringify(created)}`)
      const title = async () => { await reconciler.trigger(); return told.get(terminalRouteKey(created.runtime)) }
      expect(await until(title, (value) => value === 'Plan the release')).toBe('Plan the release')
      expect((await backend.typeLiteral(created.runtime, 'Ship the release')).state).toBe('succeeded')
      expect((await backend.sendKey(created.runtime, 'enter')).state).toBe('succeeded')
      expect(await until(title, (value) => value === 'Ship the release')).toBe('Ship the release')
      expect(found).toEqual([])
      expect((await backend.kill(created.runtime)).state).toBe('succeeded')
    } finally {
      reconciler.stop()
      backend.dispose()
      await stopHost(home)
    }
  }, CASE_TIMEOUT_MS)
})
