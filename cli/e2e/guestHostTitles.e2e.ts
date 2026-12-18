/**
 * A guest's harness on its own pty host (Windows guests, docs/superpowers/specs/2026-11-05-windows-guests-design.md),
 * named by its terminal's title, on the real daemon (#5674). Discovery never lists that host, so two lines of core/main.ts
 * alone carry its titles: `titleHosts`, which has each pass read them, and the guest backend's `onPaneEvent`, which
 * brings a pass within the activity period (5 s) of a title notice. Without the first no title ever names the harness;
 * without the second one does at the 30 s backstop.
 *
 * Real: the core's process, its wiring and its 30 s backstop, the guest's create over the relay, the `harness-pty` the
 * guest's panes run on and its notices, and the name the guest's client is sent. Stood in for: the backend, the engine,
 * and what only Windows has, by name alone, since nothing here makes the daemon think it runs there:
 * - shared machines' answer, which names the guest's account as it does on Windows (services/guestLaunches.ts);
 * - `schtasks.exe`, a script on the daemon's PATH under the very name the daemon runs, which starts the host;
 * - the guest's host folder, which off Windows is one file name in the daemon's working folder, its throwaway home;
 * - `cmd.exe` on the guest's PATH, which says the guest has its engine.
 *
 * Needs `HARNESS_PTY_BIN` (cargo build --locked --manifest-path pty/Cargo.toml --bin harness-pty), and is skipped
 * without it. macOS and Linux: on Windows a service has no socket to reach the core by (lib/localSocket.ts
 * `unixSocketPath`), and that folder and that task are the computer's own.
 */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { b64e, newIdentity } from '../src/lib/e2ee/core.js'
import { guestHostHome } from '../src/lib/windows/guestTree.js'
import { systemProgram } from '../src/lib/windows/powershell.js'
import { runServiceProcess, type ServiceProcess } from '../src/services/process.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { FakeBackend } from './harness/fakeBackend.js'
import { assertLocalOnly, remoteSettings, signIn, writeE2ee } from './harness/fleet.js'
import { RelayPhone, type PhoneFrame } from './harness/relayPhone.js'

const PTY_HOST = process.env.HARNESS_PTY_BIN
const GUEST = 'kim@acme.io'
const GUEST_USER = 'hg_0123456789ab'
/** Longer than the 5 s activity period: with no pass for this long after one, none is on its way but the backstop. */
const QUIET_MS = 7_000
/** The activity period and a slow pass, and well short of the 22 s or so then left of the backstop's 30 s. */
const SOON_MS = 12_000

/** Resolves [QUIET_MS] after a discovery pass that no other followed: the next one is the backstop's, unless something
 *  brings one. A daemon whose backstop is the harness's 5 s never gets there. */
async function quietAfterAPass(d: IsolatedDaemon): Promise<void> {
  let passes = await d.discoveryPasses()
  let passedAt: number | null = null
  await until('a discovery pass that no other follows', async () => {
    const now = await d.discoveryPasses()
    if (now !== passes) { passes = now; passedAt = Date.now() }
    return passedAt !== null && Date.now() - passedAt >= QUIET_MS
  }, 90_000, 100)
}

describe.skipIf(!PTY_HOST || process.platform === 'win32')('a guest\'s harness on its own pty host', () => {
  const closing: Array<() => unknown> = []
  afterEach(async () => { for (const close of closing.splice(0).reverse()) await close() })

  it('is named by the title its engine sets, within the activity period of a change', async () => {
    const backend = await FakeBackend.start()
    closing.push(() => backend.close())
    const owner = { machineId: 'a1'.repeat(16), computerId: 'e2e-computer-0000-0000-00000000000a', name: 'owner', token: 'e2e-token-owner', identity: newIdentity() }
    const kim = { identity: newIdentity(), token: 'e2e-token-kim' }
    backend.addMachine(owner)
    backend.addUser(kim.token)
    // The core alone, with the token of the one service the test stands in for; every other service runs inside it.
    const token = 'isolated-guest-host-token'
    const d = await IsolatedDaemon.create({ noMaster: true, env: {
      ...remoteSettings(backend), ADAPTER_COMPUTER_ID: owner.computerId,
      HARNESS_NO_MASTER: '1', HARNESSD_SUPERVISED: '1', HARNESSD_SERVICE_TOKEN: token,
      HARNESSD_SERVICE_PROCESSES: 'sharedMachines', HARNESSD_SERVICES: 'sharedMachines',
    } })
    closing.push(() => d.close())
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-80).join('\n')}`) })
    // The product's own backstop, 30 s: at the harness's 5 s a pass would read the title in time with no notice.
    delete d.env.TMUX_REAP_INTERVAL_MS
    delete d.env.TERMINAL_RECONCILE_INTERVAL_MS
    assertLocalOnly(d.env, backend)
    await signIn(d, owner)
    // Kim's computer, as sharing this machine with Kim's account leaves it (gateway/sharedTrust.ts): a guest's.
    await writeE2ee(d, {
      'identity.json': { priv: b64e(owner.identity.priv), pub: b64e(owner.identity.pub) },
      'paired.json': [{ identityPub: b64e(kim.identity.pub), label: 'Kim', pairedAt: Date.now(), role: 'web', kind: 'machine', machineId: 'c2'.repeat(16), shared: true, sharedWith: GUEST }],
    })

    // The guest's account: its host's folder, its programs and its workspace. The folder is reached through a link,
    // since the host's socket is in it and the whole Windows name leaves a Unix socket's path no room.
    const hostHome = join(d.root, 'g'), bin = join(d.root, 'guest-bin'), work = join(d.root, 'guest-work'), titleFile = join(d.root, 'guest-title')
    for (const folder of [hostHome, bin, work]) mkdirSync(folder, { mode: 0o700 })
    symlinkSync(hostHome, join(d.env.HOME!, guestHostHome(GUEST_USER)))
    const program = (file: string, text: string): void => writeFileSync(file, text, { mode: 0o755 })
    program(join(bin, 'cmd.exe'), '#!/bin/sh\nexit 0\n')
    // Claude Code, as far as its name and its terminal's title go: the title is what the file says, set when it changes.
    const engine = join(bin, 'claude')
    program(engine, `#!${process.execPath}
process.title = 'claude'
let title = ''
setInterval(() => {
  const next = require('node:fs').readFileSync(${JSON.stringify(titleFile)}, 'utf8')
  if (next !== title) process.stdout.write('\\x1b]0;✳ ' + (title = next) + '\\x07')
}, 50)
`)
    // The guest's task, run by its name and nothing else: its host starts with none of the owner's environment.
    program(join(d.binDir, systemProgram('schtasks.exe')), `#!/bin/sh
[ "$*" = '/run /tn \\Harness\\Guests\\${GUEST_USER}' ] || exit 1
cd '${work}' || exit 1
env -i HOME='${work}' PATH='${bin}:/usr/bin:/bin' LANG=en_US.UTF-8 '${PTY_HOST}' serve --home '${hostHome}' >/dev/null 2>&1 &
`)

    await d.start()
    let connected = false
    const sharedMachines: ServiceProcess = runServiceProcess({
      name: 'sharedMachines', socketPath: d.socketPath, machineId: d.computerId, token, log: () => {},
      requests: { guestLaunch: async () => ({ ok: true, workspace: work, argv: [engine], env: { TERM: 'xterm-256color' }, guestHostUser: GUEST_USER }) },
      onConnected: () => { connected = true },
    })
    closing.push(() => sharedMachines.stop())
    await until('shared machines to reach the core', () => connected)
    await until('the machine on the relay', () => backend.nodeUp(owner.machineId))
    const guest = new RelayPhone({ backend, machineId: owner.machineId, identity: kim.identity, machinePub: owner.identity.pub, token: kim.token })
    closing.push(() => guest.close())
    await guest.open()

    writeFileSync(titleFile, 'Plan the release')
    const created = await guest.request('agent_create', { engine: 'claude' }, 60_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    // On the guest's host, which this daemon's discovery, tmux's alone, never lists.
    expect(created.agent.terminal.runtimes).toEqual([expect.objectContaining({ backend: 'ptyhost' })])
    const named = (name: string) => (frame: PhoneFrame): boolean =>
      frame.type === 'agent_renamed' && frame.payload?.agentId === created.agent.id && frame.payload?.name === name
    // Whichever pass comes first reads it, the backstop's at the latest.
    await guest.waitFor(named('Plan the release'), 45_000, 'the title its engine started with, as its name')

    // Nothing types in the pane or watches it, so nothing but the host's notice brings the pass that reads the next one.
    await quietAfterAPass(d)
    writeFileSync(titleFile, 'Ship the release')
    await guest.next(named('Ship the release'), SOON_MS, 'the title its engine changed to, as its name')
  }, 240_000)
})
