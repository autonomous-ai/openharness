/**
 * A tester's install of Chief, and the way back (devices/harness-pro/scripts/chief-try.sh, chief-leave.sh), as they run
 * them on their own Mac, in a home of its own: a release is installed and running with an agent in it and a Harness Pro
 * on the cable; the script builds this checkout's CLI in its place and has it update the Pro; then the release is put
 * back. The agent is the same process throughout, on the same conversation, and answers after each step.
 *
 * The release is this checkout at a made-up version, or the one `CHIEF_FROM` names (a released cli.js with its notify.mjs
 * beside it), which is what a tester has. macOS alone, as the scripts are: they build the CLI with Apple's tools.
 *
 * What writes a Pro with no Harness, chief-leave.sh's esptool, is checked with no board in
 * devices/harness-pro/scripts/test_chief_install.sh.
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { resolveBinaryOnPath } from '../src/lib/binaryOnPath.js'
import { ChiefPro } from './harness/chiefPro.js'
import { KEY } from './harness/chiefRelay.js'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, until, type IsolatedDaemon } from './harness/daemon.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import { signedInDaemon } from './harness/fleet.js'
import { atVersion, sha } from './harness/release.js'

const SCRIPTS = resolve(CLI_ROOT, '../devices/harness-pro/scripts')
const MACHINE: FakeMachine = { machineId: 'a1'.repeat(16), computerId: 'e2e-computer-0000-0000-00000000000a', name: 'tester', token: 'e2e-token-tester' }
const RELEASED_FW = '0.1.63'
const TEST_FW = '0.1.6401'

/** An app image esptool takes for one: an ESP32-P4's of revision 3.0 and up, one segment that says the product and the
 *  version, and whether it has Chief, then its checksum and its hash. */
function app(version: string, chief: boolean): Buffer {
  const [header, segment, data] = [Buffer.alloc(24), Buffer.alloc(8), Buffer.alloc(200_000)]
  Buffer.from([0xe9, 1, 2, 0x4f]).copy(header)
  header[12] = 18
  header[14] = 3
  header.writeUInt16LE(300, 15)
  header.writeUInt16LE(399, 17)
  header[23] = 1
  segment.writeUInt32LE(0x40000020, 0)
  segment.writeUInt32LE(data.length, 4)
  Buffer.from('3254cdab', 'hex').copy(data)
  data.write(version, 0x10, 'latin1')
  data.write('harness_pro', 0x30, 'latin1')
  if (chief) data.write('chief.say', 0x1000, 'latin1')
  const body = Buffer.concat([header, segment, data])
  const end = Buffer.alloc(16 - body.length % 16)
  end[end.length - 1] = data.reduce((sum, byte) => sum ^ byte, 0xef)
  const whole = Buffer.concat([body, end])
  return Buffer.concat([whole, createHash('sha256').update(whole).digest()])
}

describe.skipIf(process.platform !== 'darwin')('a tester installs Chief, and goes back', () => {
  let scratch = '', version = ''
  let server: Server
  let backend: FakeBackend
  let daemon: IsolatedDaemon
  let pro: ChiefPro
  /** What was asked of the two published lists, in order. */
  const asked: string[] = []
  const release = () => join(scratch, 'release')
  const cliDir = () => join(daemon.root, 'cli')
  const harness = (...args: string[]) => execFileSync(join(daemon.root, 'local', 'harness'), args, { env: daemon.env, encoding: 'utf8', timeout: 60_000 })
  const log = () => { try { return readFileSync(join(daemon.dataDir, 'harness.log'), 'utf8') } catch { return '' } }
  const run = (script: string, ...args: string[]) => new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn('/bin/bash', [join(SCRIPTS, script), ...args], { env: daemon.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { out += chunk })
    child.on('close', (code) => done({ code, out }))
  })

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'chief-install-'))
    mkdirSync(release())
    if (process.env.CHIEF_FROM) for (const file of ['cli.js', 'notify.mjs']) copyFileSync(join(dirname(process.env.CHIEF_FROM), file), join(release(), file))
    else {
      const out = join(scratch, 'build')
      execFileSync(process.execPath, ['build-bundle.mjs'], { cwd: CLI_ROOT, env: { ...process.env, ADAPTER_VERSION: '41.0.1', BUNDLE_OUT_DIR: out }, stdio: 'pipe' })
      writeFileSync(join(release(), 'cli.js'), atVersion(readFileSync(join(out, 'cli.js'), 'utf8'), '41.0.1', '41.0.2'))
      copyFileSync(join(out, 'notify.mjs'), join(release(), 'notify.mjs'))
    }
    version = execFileSync(process.execPath, [join(release(), 'cli.js'), 'version'], { encoding: 'utf8' }).trim()

    // The published CLI and firmware lists, on this computer.
    server = createServer((request, response) => {
      const url = (request.url ?? '').split('?')[0]
      asked.push(url)
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
      const entry = (path: string, bytes: Buffer) => ({ url: `${origin}/${path}`, sha256: sha(bytes), size: bytes.length })
      const file = (name: string) => readFileSync(join(release(), name))
      if (url === '/harness/cli/metadata.json') response.end(JSON.stringify({ cli: { version, cli: entry('cli.js', file('cli.js')), notify: entry('notify.mjs', file('notify.mjs')) } }))
      else if (url === '/cli.js' || url === '/notify.mjs') response.end(file(url.slice(1)))
      else if (url === '/firmware.json') response.end(JSON.stringify({ 'harness-pro': { version: RELEASED_FW, ...entry('app.bin', app(RELEASED_FW, false)) } }))
      else if (url === '/app.bin') response.end(app(RELEASED_FW, false))
      else { response.statusCode = 404; response.end() }
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const local = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    backend = await FakeBackend.start()
    backend.addMachine(MACHINE)
    daemon = await signedInDaemon(backend, MACHINE)
    // A Mac as a tester's: what is installed under its home, npm on its PATH, and nothing published but the two lists.
    const home = daemon.env.HOME!
    Object.assign(daemon.env, {
      CABLE_DISABLE: 'false', CABLE_FW_DISABLE: 'false', CABLE_FW_MANIFEST_URL: `${local}/firmware.json`,
      ADAPTER_UPDATE_URL: `${local}/harness/cli/metadata.json`, HARNESS_TUI_MANIFEST_URL: `${local}/tui.json`, GCS_PUBLIC_BASE_URL: local,
      ADAPTER_CLI_DIR: cliDir(), HARNESS_BIN_DIR: join(daemon.root, 'local'), HARNESS_FLASHER_CACHE: join(daemon.root, 'flasher'),
      HARNESS_RUNTIME_NODE: join(daemon.root, 'no-managed-node'), HARNESSD_TEST_DIAL_PORT: join(daemon.root, 'dials.json'),
    })
    symlinkSync(resolveBinaryOnPath('npm', process.env)!, join(daemon.binDir, 'npm'))
    // The one wait in the scripts is the minute a Pro takes to trust its image.
    writeFileSync(join(daemon.binDir, 'sleep'), '#!/bin/sh\n[ "$1" = 75 ] && exec /bin/sleep 3\nexec /bin/sleep "$@"\n', { mode: 0o755 })
    // esptool, to read an image alone: the flasher takes it from its cache, its archive held to the pin.
    const cached = process.env.CHIEF_ESPTOOL_CACHE
    if (cached) cpSync(cached, daemon.env.HARNESS_FLASHER_CACHE!, { recursive: true })
    mkdirSync(join(home, '.config', 'harness'), { recursive: true, mode: 0o700 })
    writeFileSync(join(home, '.config', 'harness', 'pro-relay.key'), JSON.stringify({ key: KEY, url: 'https://127.0.0.1:9' }), { mode: 0o600 })
    mkdirSync(cliDir())
    for (const file of ['cli.js', 'notify.mjs']) copyFileSync(join(release(), file), join(cliDir(), file))
    writeFileSync(join(cliDir(), 'package.json'), '{"type":"module"}\n')
    mkdirSync(join(daemon.root, 'local'))
    writeFileSync(join(daemon.root, 'local', 'harness'), `#!/bin/sh\nexec '${process.env.E2E_NODE_PATH}' '${cliDir()}/cli.js' "$@"\n`)
    chmodSync(join(daemon.root, 'local', 'harness'), 0o755)

    pro = await ChiefPro.open({ chief: null, fw: RELEASED_FW })
    writeFileSync(join(daemon.root, 'dials.json'), JSON.stringify([{ serial: 'E2E-PRO', path: pro.path }]))
    harness('start')
    pro.dial.keepGreeting()
  }, 300_000)

  afterAll(async () => {
    try { harness('stop') } catch { /* a start that failed left none */ }
    await pro?.close()
    await daemon?.close()
    await backend?.close()
    await new Promise<void>((done) => server ? server.close(() => done()) : done())
    rmSync(scratch, { recursive: true, force: true })
  })

  it('has Chief on the Mac and the Pro after one command, the release after another, and its agent all along', async () => {
    onTestFailed(() => { console.log(`---- harness.log\n${log().split('\n').slice(-120).join('\n')}`) })
    const connect = () => until('a window to connect', () => LocalClient.connect(daemon, { machineId: MACHINE.machineId }).catch(() => null), 60_000, 500)
    let window = await connect()
    const cwd = join(daemon.projectsDir, 'work')
    mkdirSync(cwd, { recursive: true })
    const { agent } = await window.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    const row = async () => ((await window.request<{ agents: Array<Record<string, any>> }>('agents_list', {}, 30_000)).agents).find(({ id }) => id === agent.id)
    const before = await until('the agent to have its conversation', async () => { const seen = await row(); return seen?.sessionId && seen.status === 'active' ? seen : null }, 60_000, 500)
    const panes = () => daemon.tmux.run('list-panes', '-a', '-F', '#{pane_pid}')
    const pids = await panes()
    await window.turn(agent.id, 'before')
    const same = async (word: string) => {
      window.close()
      window = await connect()
      expect(await panes()).toBe(pids)
      expect((await until('the agent to be back', async () => { const seen = await row(); return seen?.status === 'active' ? seen : null }, 60_000, 500)).sessionId).toBe(before.sessionId)
      await window.turn(agent.id, word)
    }
    await pro.dial.next((m) => m.t === 'welcome', 60_000, 'a welcome')

    const image = join(scratch, 'harness_pro.bin')
    writeFileSync(image, app(TEST_FW, true))
    const since = asked.length
    const tried = await run('chief-try.sh', '--firmware', image)
    expect(tried, tried.out).toMatchObject({ code: 0 })
    expect(tried.out).toContain(`your Pro goes from ${RELEASED_FW} to ${TEST_FW}`)
    expect(harness('version')).toMatch(/-dev\./)
    expect(pro.updates).toEqual([TEST_FW])
    expect(pro.refusedUpdates).toEqual([])
    await same('after the install')
    expect(existsSync(join(daemon.env.HARNESS_FLASHER_CACHE!, 'flashing'))).toBe(false)
    // The daemon left running reads the published list, not the script's: only it asked for that one since.
    await until('the published firmware list to be read again', () => asked.slice(since).includes('/firmware.json') || null, 60_000)
    expect(pro.updates).toEqual([TEST_FW])

    const left = await run('chief-leave.sh', '--cli-only')
    expect(left, left.out).toMatchObject({ code: 0 })
    expect(harness('version').trim()).toBe(version)
    await same('after going back')
    window.close()
  }, 300_000)
})
