/**
 * An update found while a person speaks to a dial waits for the message (#6367), on real release bundles and the real
 * master, updater and devices processes: a simulated dial speaks to an agent, a newer release is offered in the middle
 * of the message, and the checks go on once a second. The whole message reaches its agent, then the update goes in by
 * itself. Before, the daemon restarted in the middle: the dial's port closed and the message was lost.
 *
 * The bundles are built from this checkout at made-up versions and served from a local manifest, as in e2e/update.e2e.ts,
 * and the words come from a fake backend, so nothing here reaches beyond the machine.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { CLI_ROOT, IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import { FakeBackend, type FakeMachine } from './harness/fakeBackend.js'
import { atVersion, sha } from './harness/release.js'

const FIRST = '46.0.1'
const NEXT = '46.0.2'
const ME: FakeMachine = { machineId: 'd6'.repeat(16), computerId: 'e2e-update-voice-computer', name: 'Fixture', token: 'e2e-update-voice-token' }
/** Words no log line holds by chance. */
const WORDS = 'quokka marmalade zeppelin'
/** One tenth of a second at 16 kHz, loud enough for the voice gate. */
const FRAME = Buffer.alloc(3_200, 7)
/** Before the new release is offered. */
const FIRST_FRAMES = 10
/** Spoken on after the updater said that it waits: several of its checks, one a second. */
const REST_FRAMES = 30
/** As long as the message runs at most: the download and the build's check fit on a busy machine, and the whole message
 *  in one upload (cable/voiceSegments.ts cuts one at 55 s). */
const FRAMES_MAX = 500
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
type Row = Record<string, any>

describe('an update found while a person speaks to a dial', () => {
  let scratch = ''
  let server: Server | undefined
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  let backend: FakeBackend | undefined
  const releases = new Map<string, Buffer>()
  let notify = Buffer.alloc(0)
  let offered = FIRST

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'harnessd-update-voice-'))
    const out = join(scratch, 'build')
    execFileSync(process.execPath, ['build-bundle.mjs'], {
      cwd: CLI_ROOT, env: { ...process.env, ADAPTER_VERSION: FIRST, BUNDLE_OUT_DIR: out }, stdio: 'pipe',
    })
    const first = readFileSync(join(out, 'cli.js'), 'utf8')
    notify = readFileSync(join(out, 'notify.mjs'))
    for (const version of [FIRST, NEXT]) releases.set(version, Buffer.from(atVersion(first, FIRST, version)))
    server = createServer((request, response) => {
      const url = request.url ?? ''
      const origin = `http://127.0.0.1:${(server!.address() as { port: number }).port}`
      const asked = /^\/cli-(.+)\.js$/.exec(url)?.[1]
      if (url === '/metadata.json') {
        const cli = releases.get(offered)!
        response.end(JSON.stringify({ cli: {
          version: offered,
          cli: { url: `${origin}/cli-${offered}.js`, sha256: sha(cli), size: cli.length },
          notify: { url: `${origin}/notify.mjs`, sha256: sha(notify), size: notify.length },
        } }))
      } else if (asked && releases.has(asked)) response.end(releases.get(asked))
      else if (url === '/notify.mjs') response.end(notify)
      else { response.statusCode = 404; response.end() }
    })
    await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done))
  }, 300_000)

  afterAll(async () => {
    await desk?.close()
    await daemon?.close()
    await backend?.close()
    await new Promise<void>((done) => server ? server.close(() => done()) : done())
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  })

  it('waits: the whole message reaches its agent, then the update goes in by itself', async () => {
    backend = await FakeBackend.start()
    backend.addMachine(ME)
    backend.speech = WORDS
    const local = `http://127.0.0.1:${(server!.address() as { port: number }).port}`
    const cliDir = join(scratch, 'cli')
    mkdirSync(cliDir)
    writeFileSync(join(cliDir, 'cli.js'), releases.get(FIRST)!)
    writeFileSync(join(cliDir, 'notify.mjs'), notify)
    writeFileSync(join(cliDir, 'package.json'), '{"type":"module"}\n')
    const d = await IsolatedDaemon.create({
      scriptPath: join(cliDir, 'cli.js'),
      env: {
        CABLE_DISABLE: 'false', BACKEND_WS_URL: backend.wsUrl, WEB_URL: backend.httpUrl, ADAPTER_COMPUTER_ID: ME.computerId,
        ADAPTER_CLI_DIR: cliDir,
        ADAPTER_UPDATE_DISABLE: 'false',
        ADAPTER_UPDATE_URL: `${local}/metadata.json`,
        ADAPTER_UPDATE_CHECK_MS: '1000',
        ADAPTER_UPDATE_SLOT_SEC: '-1',
        HARNESSD_UPDATE_PROBATION_MS: '3000',
        HARNESSD_INITIAL_BACKOFF_MS: '100',
        HARNESS_TUI_MANIFEST_URL: `${local}/tui/metadata.json`,
        ADAPTER_RUNTIME_METADATA_URL: `${local}/runtime/metadata.json`,
        ADAPTER_GRID_RUNTIME_METADATA_URL: `${local}/grid/metadata.json`,
      },
    })
    daemon = d
    const dials = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = dials
    writeFileSync(dials, '[]')
    desk = new Desk(dials)
    writeFileSync(join(d.root, 'auth', 'session.json'), JSON.stringify({ version: 1, accessToken: ME.token,
      autonomousEnv: 'prod', computerId: ME.computerId, machineId: ME.machineId,
      expiresAt: Date.now() + 30 * 24 * 3600_000, updatedAt: Date.now(), signInEpoch: 'e2e',
    }), { mode: 0o600 })
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`) })
    await d.start()
    const status = async (): Promise<Row | null> =>
      fetch(`http://127.0.0.1:${d.port}/api/status`, { headers: d.localHeaders() }).then((r) => r.json() as Promise<Row>).catch(() => null)

    const client = await LocalClient.connect(d, { machineId: ME.machineId })
    const cwd = join(d.projectsDir, 'spoken-to')
    mkdirSync(cwd, { recursive: true })
    const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = created.agent.id as string
    const sessionId = await until('the agent to bind', async () => {
      const { agents } = await client.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)
      return (agents.find((one) => one.id === agentId && one.status === 'active')?.sessionId as string | undefined) ?? null
    }, 60_000, 500)
    const dial = await desk.plug('E2E-A', 'e2:e0:00:00:00:0a')
    await dial.next((m) => m.t === 'agent' && m.id === agentId, 60_000, 'the agent on the dial')

    // The person starts to speak, and the release appears in the middle.
    dial.send({ t: 'voice.begin', agentId, uploadId: 'spoken', sr: 16_000, lang: 'en' })
    let frames = 0
    const speak = async () => { dial.audio(FRAME); frames++; await sleep(100) }
    while (frames < FIRST_FRAMES) await speak()
    offered = NEXT
    const pid = (await status())?.pid
    const READY = `[update] ${NEXT} is ready — waiting for a voice message to end`, STAGED = `staged ${NEXT}`
    while (frames < FRAMES_MAX && !d.log().includes(READY) && !d.log().includes(STAGED)) await speak()
    for (const last = frames + REST_FRAMES; frames < last;) await speak()
    expect(d.log(), 'the update went in while the person spoke').not.toContain(STAGED)
    expect(await status()).toMatchObject({ version: FIRST, pid })

    // They stop: every sample is transcribed, and the words reach the agent, once. Read from its own transcript: the
    // update may come before its turn ends, and the turn goes on through it.
    client.close()
    dial.send({ t: 'voice.end', uploadId: 'spoken' })
    expect(await dial.next((m) => String(m.t).startsWith('voice.') && m.uploadId === 'spoken', 60_000, 'the dial\'s answer'))
      .toMatchObject({ t: 'voice.transcript', text: WORDS, agentId })
    const spoken = frames * FRAME.length
    expect(backend.spokenBytes).toHaveLength(1)
    // One upload of it all: the rest is the WAV header and the form around it, less than one frame.
    expect(backend.spokenBytes[0]).toBeGreaterThanOrEqual(spoken)
    expect(backend.spokenBytes[0]).toBeLessThan(spoken + FRAME.length)
    const prompts = (): number => readdirSync(d.root, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith(`${sessionId}.jsonl`))
      .flatMap((name) => readFileSync(join(d.root, name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row))
      .filter((row) => row.type === 'user' && JSON.stringify(row.message ?? '').includes(WORDS)).length
    await until('the words in the agent\'s transcript', () => prompts() || null, 30_000, 100)

    // Then the update, by itself.
    await until('the machine to run the new release', async () => (await status())?.version === NEXT || null, 120_000, 250)
    const log = d.log()
    const at = (line: string) => { expect(log).toContain(line); return log.indexOf(line) }
    expect(at(READY)).toBeLessThan(at('cable: voice turn '))
    expect(at('cable: voice turn ')).toBeLessThan(at('[update] the voice message ended — going on'))
    expect(at('[update] the voice message ended — going on')).toBeLessThan(at(`[update] staged ${NEXT}`))
    expect(log.split('waiting for a voice message to end')).toHaveLength(2)
    expect(prompts()).toBe(1)
    expect(log).not.toContain(WORDS)
    expect(existsSync(join(d.dataDir, 'voice-open.json'))).toBe(false)
  }, 400_000)
})
