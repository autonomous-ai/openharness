/**
 * An installed managed Node follows the published pin, on the real daemon (lib/runtimeInstall.ts `ensureNodeFollowsPin`):
 * the runtime manifest pins a newer Node than the one the install runs on, and the next CLI update moves the daemon to
 * it, through the one path a CLI update takes. The updater lays the new Node down beside the old one, checked against
 * the manifest's sha256 and size, the build's canary runs on it, and the master re-executes onto it in the gap between
 * cores. A Node the core does not come up on is rolled back on probation with the build, and an agent mid-turn comes
 * through either way.
 *
 * An installed copy here: a bundle built from this checkout in the CLI's folder, run on a copy of this Node laid out as
 * `runtime/node-v<this Node's version>-<key>/bin/node`. The pin, one patch above, is another copy of the same Node in a
 * `.tar.gz`, served
 * with the CLI build from a local https server: the runtime manifest takes no other scheme, so its certificate is made
 * here by a throwaway CA, which the daemon is given in NODE_EXTRA_CA_CERTS (lib/startEnvironment.ts keeps it).
 *
 * Not on Windows: the archive there is a zip, the master hands over through harness-launch.exe rather than re-execute,
 * which a daemon under test here does not ship, and the processes are read with `ps`; nor on a Node whose copy cannot
 * run (harness/nodeCopy.ts).
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { MINIMUM_NODE_MAJOR } from '../src/lib/nodeRuntime.js'
import { LocalClient, type Frame } from './harness/client.js'
import { CLI_ROOT, IsolatedDaemon, until } from './harness/daemon.js'
import { copyNode, nodeCopyRuns } from './harness/nodeCopy.js'
import { atVersion } from './harness/release.js'

const FIRST = '41.1.1'
const NEXT = '41.1.2'
// Named as what they run: a core says the version of the Node it runs on (process.versions.node), and a core on the pin
// clears the record (lib/nodeMigration.ts `settleNodeMigration`). Fixed names broke once CI's Node reached the pin
// they named (#5422): the copy named 24.22.2 ran 24.22.3, and its core cleared the rollback the test reads.
const OLD_NODE = `v${process.versions.node}`
const PINNED = `v${process.versions.node.replace(/\d+$/, (patch) => String(Number(patch) + 1))}`
const KEY = `${process.platform}-${process.arch}`
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
type Row = Record<string, any>
const copies = nodeCopyRuns()

// The pin is one patch above this Node, and the updater takes no pin below MINIMUM_NODE_MAJOR: on an older Node there is
// nothing to move to.
const onMinimum = Number(process.versions.node.split('.')[0]) >= MINIMUM_NODE_MAJOR
describe.skipIf(!copies || !onMinimum)('an installed Node follows the published pin', { timeout: 600_000 }, () => {
  let scratch = ''
  const builds = new Map<string, Buffer>()
  let notify = Buffer.alloc(0)
  /** The throwaway CA, and the server certificate it signed for 127.0.0.1. */
  const tls = { ca: '', key: Buffer.alloc(0), cert: Buffer.alloc(0) }

  beforeAll(() => {
    // Its real path: a daemon's Node is named by its real path, and macOS's temporary folder is behind a link.
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'harnessd-node-pin-')))
    const out = join(scratch, 'build')
    execFileSync(process.execPath, ['build-bundle.mjs'], { cwd: CLI_ROOT, env: { ...process.env, ADAPTER_VERSION: FIRST, BUNDLE_OUT_DIR: out }, stdio: 'pipe' })
    const first = readFileSync(join(out, 'cli.js'), 'utf8')
    notify = readFileSync(join(out, 'notify.mjs'))
    builds.set(FIRST, Buffer.from(first))
    builds.set(NEXT, Buffer.from(atVersion(first, FIRST, NEXT)))

    const ssl = join(scratch, 'tls')
    mkdirSync(ssl)
    const config = join(ssl, 'openssl.cnf')
    writeFileSync(config, [
      '[req]', 'distinguished_name = dn', '[dn]',
      '[ca]', 'basicConstraints = critical, CA:true', 'keyUsage = critical, keyCertSign, cRLSign',
      '[server]', 'basicConstraints = CA:false', 'keyUsage = critical, digitalSignature, keyEncipherment',
      'extendedKeyUsage = serverAuth', 'subjectAltName = IP:127.0.0.1', '',
    ].join('\n'))
    const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: ssl, stdio: 'pipe' })
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '1',
      '-subj', '/CN=harness-e2e-ca', '-config', config, '-extensions', 'ca')
    openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=127.0.0.1', '-config', config)
    openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem', '-days', '1',
      '-extfile', config, '-extensions', 'server')
    tls.ca = join(ssl, 'ca.pem')
    tls.key = readFileSync(join(ssl, 'server.key'))
    tls.cert = readFileSync(join(ssl, 'server.pem'))
  }, 300_000)
  afterAll(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }) })

  /** One install: its runtime, CLI folder, server and daemon. */
  type Install = {
    root: string; runtime: string; cli: string; daemon: IsolatedDaemon; server: Server; asked: string[]
    offer(version: string): void
  }
  let install: Install | undefined
  afterEach(async () => {
    await install?.daemon.close()
    await new Promise<void>((done) => install ? install.server.close(() => done()) : done())
    install = undefined
  })

  /**
   * An installed copy on the old Node, and a server that offers [FIRST] until `offer` and the pinned Node all along.
   * [layout] lays the pinned Node's archive root down in the folder it is given, as nodejs.org's archive holds it.
   */
  const installed = async (name: string, layout: (root: string, runtime: string) => void): Promise<Install> => {
    const root = join(scratch, name)
    const runtime = join(root, 'runtime')
    const cli = join(root, 'cli')
    const old = join(runtime, `node-${OLD_NODE}-${KEY}`, 'bin', 'node')
    mkdirSync(join(old, '..'), { recursive: true })
    mkdirSync(cli, { recursive: true })
    copyNode(old)
    writeFileSync(join(runtime, 'current-node'), `${old}\n`)
    writeFileSync(join(cli, 'cli.js'), builds.get(FIRST)!)
    writeFileSync(join(cli, 'notify.mjs'), notify)
    writeFileSync(join(cli, 'package.json'), '{"type":"module"}\n')

    // The pinned Node's archive, as nodejs.org lays it out: one root folder named for the version and the platform.
    const archiveRoot = `node-${PINNED}-${KEY}`
    const source = join(root, 'archive')
    mkdirSync(join(source, archiveRoot, 'bin'), { recursive: true })
    layout(join(source, archiveRoot), runtime)
    const archive = join(root, 'node.tar.gz')
    execFileSync('/usr/bin/tar', ['-czf', archive, '-C', source, archiveRoot])
    const node = readFileSync(archive)
    rmSync(source, { recursive: true, force: true })

    let offered = FIRST
    const asked: string[] = []
    const server = createServer({ key: tls.key, cert: tls.cert }, (request, response) => {
      const url = request.url ?? ''
      asked.push(url)
      const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`
      if (url === '/metadata.json') {
        const build = builds.get(offered)!
        response.end(JSON.stringify({ cli: {
          version: offered,
          cli: { url: `${origin}/cli-${offered}.js`, sha256: sha(build), size: build.length },
          notify: { url: `${origin}/notify.mjs`, sha256: sha(notify), size: notify.length },
        } }))
        return
      }
      if (url === '/runtime/metadata.json') {
        response.end(JSON.stringify({ node: { [KEY]: { version: PINNED, url: `${origin}/runtime/node.tar.gz`, sha256: sha(node), size: node.length, archiveRoot } } }))
        return
      }
      if (url === '/runtime/node.tar.gz') { response.end(node); return }
      const build = /^\/cli-(.+)\.js$/.exec(url)?.[1]
      if (build && builds.has(build)) { response.end(builds.get(build)); return }
      if (url === '/notify.mjs') { response.end(notify); return }
      response.statusCode = 404
      response.end()
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const local = `https://127.0.0.1:${(server.address() as { port: number }).port}`

    const daemon = await IsolatedDaemon.create({
      scriptPath: join(cli, 'cli.js'),
      node: old,
      env: {
        ADAPTER_CLI_DIR: cli,
        ADAPTER_RUNTIME_DIR: runtime,
        HARNESS_BIN_DIR: join(root, 'bin'),
        // The throwaway CA the local server's certificate is signed by: the updater's process must trust it.
        NODE_EXTRA_CA_CERTS: tls.ca,
        ADAPTER_UPDATE_DISABLE: 'false',
        ADAPTER_UPDATE_URL: `${local}/metadata.json`,
        ADAPTER_UPDATE_CHECK_MS: '1000',
        ADAPTER_UPDATE_SLOT_SEC: '-1',
        HARNESSD_UPDATE_PROBATION_MS: '6000',
        HARNESSD_INITIAL_BACKOFF_MS: '100',
        HARNESS_TUI_MANIFEST_URL: `${local}/tui/metadata.json`,
        ADAPTER_RUNTIME_METADATA_URL: `${local}/runtime/metadata.json`,
        ADAPTER_GRID_RUNTIME_METADATA_URL: `${local}/grid/metadata.json`,
      },
    })
    install = { root, runtime, cli, daemon, server, asked, offer: (version) => { offered = version } }
    onTestFailed(() => { console.log(`---- daemon log\n${daemon.log().split('\n').slice(-200).join('\n')}`) })
    await daemon.start()
    return install
  }

  const running = async (d: IsolatedDaemon): Promise<string | null> => {
    const health = await fetch(`http://127.0.0.1:${d.port}/api/health`).then((response) => response.json()).catch(() => null)
    return (health as { version?: string } | null)?.version ?? null
  }
  const nodeIn = (runtime: string, version: string) => join(runtime, `node-${version}-${KEY}`, 'bin', 'node')
  const currentNode = (runtime: string) => readFileSync(join(runtime, 'current-node'), 'utf8').trim()
  const command = (pid: number) => execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  const record = (cli: string) => JSON.parse(readFileSync(join(cli, 'node-migration.json'), 'utf8')) as Row
  const rows = async (client: LocalClient): Promise<Row[]> =>
    (await client.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents
  const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId

  /** A Claude Code agent on [FIRST], mid-turn: its turn holds until the test writes `switch.release` (fakeEngine.mjs). */
  const agentMidTurn = async (d: IsolatedDaemon): Promise<Row> => {
    const client = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, 'node-pin')
    mkdirSync(cwd, { recursive: true })
    const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agent = await until('the agent to bind', async () => {
      const row = (await rows(client)).find((one) => one.id === created.agent.id)
      return row?.sessionId && row.status === 'active' ? row : null
    }, 90_000, 500)
    const started = client.next(isTurn('turn_started', agent.id), 60_000, 'the turn across the switch')
    client.send('message', { agentId: agent.id, content: '!until switch' })
    await started
    client.close()
    return agent
  }

  /** The turn that ran across the switch ends with the answer written now, and the next one is answered. */
  const turnCameThrough = async (d: IsolatedDaemon, agent: Row): Promise<void> => {
    writeFileSync(join(d.root, 'switch.release'), 'answered after the switch')
    const client = await LocalClient.connect(d)
    try {
      await until('the agent back on its conversation', async () => {
        const row = (await rows(client)).find((one) => one.id === agent.id)
        return row?.status === 'active' && row.sessionId === agent.sessionId ? row : null
      }, 90_000, 500)
      await until('the turn across the switch to end with its answer', async () => {
        const row = (await rows(client)).find((one) => one.id === agent.id)
        const page = await client.request<{ events: unknown[] }>('session_get', { sessionId: agent.sessionId, limit: 50 }, 30_000)
        return row?.activity?.state !== 'working' && JSON.stringify(page.events).includes('answered after the switch') ? true : null
      }, 90_000, 1_000)
      const started = client.next(isTurn('turn_started', agent.id), 60_000, 'the next turn')
      const ended = client.next(isTurn('turn_ended', agent.id), 60_000, 'the next turn to end')
      client.send('message', { agentId: agent.id, content: 'after the switch' })
      expect((await started).payload?.userMessage).toBe('after the switch')
      await ended
    } finally { client.close() }
  }

  it('moves the daemon to the pinned Node with the next CLI update, an agent mid-turn coming through', async () => {
    const started = Date.now()
    const { runtime, cli, daemon: d, asked, offer } = await installed('moves', (root) => {
      copyNode(join(root, 'bin', 'node'))
    })
    const master = d.pid!
    expect(await running(d)).toBe(FIRST)
    expect(command(master)).toContain(`node-${OLD_NODE}-${KEY}`)
    const agent = await agentMidTurn(d)

    offer(NEXT)
    await until(`the core to run ${NEXT}`, async () => (await running(d)) === NEXT || null, 180_000, 250)
    await until('the master to keep it', () => d.log().includes('the update stayed up — keeping it') || null, 60_000, 250)
    const moved = Date.now()

    // Over https, through the CA the daemon was given: the updater fetched the pin and its archive.
    expect(asked).toContain('/runtime/metadata.json')
    expect(asked.filter((url) => url === '/runtime/node.tar.gz')).toHaveLength(1)
    expect(currentNode(runtime)).toBe(nodeIn(runtime, PINNED))
    // Beside the old one, which stays.
    expect(existsSync(nodeIn(runtime, OLD_NODE))).toBe(true)
    // The same master, re-executed onto the new Node, and its core on it.
    expect(d.pid).toBe(master)
    expect(command(master)).toContain(`node-${PINNED}-${KEY}`)
    expect(command(d.corePid()!)).toContain(`node-${PINNED}-${KEY}`)
    expect(record(cli)).toMatchObject({ pin: PINNED })
    expect(record(cli).reason).toBeUndefined()

    await turnCameThrough(d, agent)
    console.log(`[node-follows-pin] moved in ${((moved - started) / 1000).toFixed(1)} s from the start; the turn came through by ${((Date.now() - started) / 1000).toFixed(1)} s`)
  })

  it('rolls a Node the core does not come up on back, with the build, the agent mid-turn coming through', async () => {
    const started = Date.now()
    // A Node that answers its `--version`, the canary and the master's probe, and fails only as a core (`__run`). The
    // real binary sits under `libexec/harnessd/`, as the master's name links do: a process on it takes the Node in
    // `bin/` as its own (harnessd/baseNode.ts), so the core the master starts is started through this script, by the
    // link the master makes of it.
    const { runtime, cli, daemon: d, offer } = await installed('rolls-back', (root, runtimeDir) => {
      const real = join(root, 'libexec', 'harnessd', 'node-real')
      mkdirSync(join(real, '..'), { recursive: true })
      copyNode(real)
      const unpacked = join(runtimeDir, `node-${PINNED}-${KEY}`, 'libexec', 'harnessd', 'node-real')
      writeFileSync(join(root, 'bin', 'node'), `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = "__run" ] && exit 3; done\nexec '${unpacked}' "$@"\n`, { mode: 0o755 })
    })
    const master = d.pid!
    expect(await running(d)).toBe(FIRST)
    const agent = await agentMidTurn(d)

    offer(NEXT)
    await until('the master to roll the update back', () => d.log().includes('the updated core failed (code 3) — rolled back') || null, 180_000, 250)
    await until(`the core to run ${FIRST} again`, async () => (await running(d)) === FIRST || null, 120_000, 250)
    const back = Date.now()

    // By its hash: toEqual walks the 15 MB a byte at a time, which held this process past the turn's minute on CI.
    expect(sha(readFileSync(join(cli, 'cli.js')))).toBe(sha(builds.get(FIRST)!))
    expect(currentNode(runtime)).toBe(nodeIn(runtime, OLD_NODE))
    expect(d.pid).toBe(master)
    expect(command(d.corePid()!)).toContain(`node-${OLD_NODE}-${KEY}`)
    expect(record(cli)).toMatchObject({ reason: 'rolled-back', node: nodeIn(runtime, PINNED), pin: PINNED })
    // One line says it, with its code.
    expect(d.log().split('\n').filter((line) => line.includes('rolled-back'))).toEqual([expect.stringContaining('[update] ✗ Node back on the one before: rolled-back')])

    await turnCameThrough(d, agent)
    console.log(`[node-follows-pin] rolled back in ${((back - started) / 1000).toFixed(1)} s from the start; the turn came through by ${((Date.now() - started) / 1000).toFixed(1)} s`)
  })
})
