/**
 * A Muse Code in a plain terminal outside Harness, on the real daemon with a fake dial on the desk: listed as it opens,
 * by the record it keeps of itself and before any prompt; working and done by the hooks the devices wrote into its
 * settings, run here as Muse runs them; its new conversation in its place after `/clear`; gone with its process. No Muse
 * runs: a process of its name stands in, with the files Muse Code 1.5.5 writes. Off Windows nothing types into it, so
 * its row takes no voice.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, onTestFailed } from 'vitest'
import { heardClip } from '../src/cable/__fixtures__/heardClip.js'
import { observedAgentId } from '../src/cable/hosts/observed.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import { HOOK_RUNNER, hookRuns, type HookRun } from './harness/outsideAgent.js'

/** The person's own settings, spacing and all. */
const OWN = '{\n    "schema_version": 1,\n    "theme":   "dark"\n}\n'
const FIRST = '01a2c652-b9c3-7f81-9f70-746379d1199a'
const SECOND = '01a2c652-d001-7f81-9f70-746379d1199b'
/** In the prompt and the answer, so a log line that holds either is found. */
const CANARY = 'PRIVATE_ANSWER_CANARY'
/** Far under the minute between two scans: what comes within it was pushed. */
const PUSHED_MS = 10_000

let daemon: IsolatedDaemon | undefined
let desk: Desk | undefined
const children: ChildProcess[] = []
afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  await desk?.close()
  await daemon?.close()
  daemon = undefined
  desk = undefined
})

it('a Muse Code in a plain terminal is listed as it opens, works, is done with its answer, and goes', async () => {
  const d = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false' } })
  daemon = d
  const dials = join(d.root, 'dials.json')
  d.env.HARNESSD_TEST_DIAL_PORT = dials
  writeFileSync(dials, '[]')
  desk = new Desk(dials)
  const records = join(d.env.HOME!, '.local', 'share', 'muse', 'runtime', 'muse', 'sessions')
  const settings = join(d.env.HOME!, '.config', 'muse', 'settings.json')
  const cwd = join(d.projectsDir, 'shop')
  for (const folder of [records, dirname(settings), cwd]) mkdirSync(folder, { recursive: true })
  writeFileSync(settings, OWN)
  // As the installer leaves it: a release's devices run from the lean bundle, with no notify.mjs beside it.
  const installed = join(d.env.HOME!, '.harness', 'cli')
  mkdirSync(installed, { recursive: true })
  copyFileSync(new URL('../hook/notify.mjs', import.meta.url), join(installed, 'notify.mjs'))
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
  await d.start()
  const dial = await desk.plug('E2E-A', 'e2:e0:00:00:00:0a')
  await dial.next((m) => m.t === 'agents.end', 45_000, 'the first list')

  // The person's own lines as they were, and one command of ours for each event.
  type Settings = { theme?: string; hooks?: Record<string, Array<{ hooks: Array<{ command: string }> }>> }
  const hooks = await until("the hooks in Muse's settings", () => (JSON.parse(readFileSync(settings, 'utf8')) as Settings).hooks, 30_000, 100)
  expect(readFileSync(settings, 'utf8')).toContain('\n    "schema_version": 1,\n    "theme":   "dark"')
  expect(Object.keys(hooks).sort()).toEqual(['SessionEnd', 'SessionStart', 'Stop', 'StopFailure', 'UserPromptSubmit'])

  // Opened, with no prompt yet.
  const program = join(d.root, 'muse')
  symlinkSync(process.execPath, program)
  const muse = spawn(program, ['-e', HOOK_RUNNER], { cwd, env: d.env, stdio: ['pipe', 'pipe', 'ignore'] })
  children.push(muse)
  const runs: HookRun = hookRuns(muse.stdout!, muse.stdin!, cwd, 'the Muse Code')
  const opened = (id: string): void => writeFileSync(join(records, `${id}.json`), JSON.stringify({
    schema_version: 1, session_id: id, session_name: null, endpoint_hint: 'ms-1.sock', workspace_label: 'shop',
    target_eligibility: 'message_capable', process_generation_hint: `pid=${muse.pid}`,
  }))
  const hook = async (id: string, event: string, fields: Record<string, unknown> = {}): Promise<void> => {
    const input = JSON.stringify({ hook_event_name: event, session_id: id, cwd, transcript_path: null, ...fields })
    const { code, stderr } = await runs(hooks[event]![0]!.hooks[0]!.command, d.env, input)
    expect(code, stderr).toBe(0)
  }
  opened(FIRST)
  // Its log, in the folder of the day its id says.
  const day = new Date(Number.parseInt(FIRST.replace('-', '').slice(0, 12), 16)).toISOString().slice(0, 10).split('-')
  const log = join(d.env.HOME!, '.local', 'share', 'muse', 'sessions', ...day, FIRST, 'session.jsonl')
  const logged = (payload: Record<string, unknown>): void => {
    mkdirSync(dirname(log), { recursive: true })
    appendFileSync(log, `${JSON.stringify({ stream: { kind: 'session', id: FIRST }, payload })}\n`)
  }
  const first = observedAgentId('muse', FIRST)
  const row = await dial.next((m) => m.t === 'agent' && m.id === first, PUSHED_MS, 'the Muse listed')
  expect(row).toMatchObject({ engine: 'muse' })
  expect(row.caps ?? '').not.toContain('v')

  // Words to it go nowhere, and the dial says where to type them.
  let since = dial.messages.length
  dial.send({ t: 'voice.begin', agentId: first, uploadId: 'spoken-1', sr: 16_000, lang: 'en' })
  for (const frame of heardClip()) dial.audio(frame)
  dial.send({ t: 'voice.end', uploadId: 'spoken-1' })
  const refused = await dial.next((m) => (m.t === 'voice.transcript' || m.t === 'voice.error') && m.uploadId === 'spoken-1', PUSHED_MS, 'the spoken refusal', since)
  expect(refused).toMatchObject({ t: 'voice.error', message: 'This agent is in Terminal. Type your reply in Terminal.' })

  since = dial.messages.length
  const prompt = `${CANARY} count the tests`
  logged({ kind: 'metadata', record: { workspace_root: cwd } })
  logged({ kind: 'run', event: { kind: 'started', prompt } })
  await hook(FIRST, 'SessionStart', { source: 'startup' })
  await hook(FIRST, 'UserPromptSubmit', { prompt })
  await dial.next((m) => m.t === 'turn.started' && m.agentId === first, PUSHED_MS, 'its turn started', since)
  since = dial.messages.length
  const answer = `${CANARY} There are 41 tests.`
  logged({ kind: 'run', event: { kind: 'assistant_message_committed', text: answer } })
  logged({ kind: 'run', event: { kind: 'terminal', terminal: 'completed' } })
  await hook(FIRST, 'Stop', { last_assistant_message: answer })
  await dial.next((m) => m.t === 'turn.done' && m.agentId === first, PUSHED_MS, 'its turn done', since)
  const told = await dial.next((m) => m.t === 'summary' && m.agentId === first, PUSHED_MS, 'its answer', since)
  expect(JSON.stringify(told)).toContain('There are 41 tests.')

  // `/clear`: a new record of the same process, the old one gone. One row, the new conversation's.
  since = dial.messages.length
  rmSync(join(records, `${FIRST}.json`))
  opened(SECOND)
  const second = observedAgentId('muse', SECOND)
  await dial.next((m) => m.t === 'agent' && m.id === second, PUSHED_MS, 'its new conversation listed', since)
  await dial.next((m) => m.t === 'agents.end', PUSHED_MS, 'the list', since)
  const last = dial.messages.findLastIndex((m) => m.t === 'agents.begin')
  expect(dial.messages.slice(last).filter((m) => m.t === 'agent' && m.id === first)).toEqual([])

  // Closed: its hook says so, and its record goes.
  since = dial.messages.length
  await hook(SECOND, 'SessionEnd', { reason: 'exit' })
  rmSync(join(records, `${SECOND}.json`))
  muse.kill()
  await until('no Muse on the dial', () => {
    const begin = dial.messages.findLastIndex((m) => m.t === 'agents.begin')
    const end = dial.messages.findLastIndex((m) => m.t === 'agents.end')
    return begin >= since && end > begin && !dial.messages.slice(begin, end).some((m) => m.t === 'agent' && m.engine === 'muse')
  }, 30_000, 50)

  expect(existsSync(settings)).toBe(true)
  for (const secret of [CANARY, FIRST, SECOND]) expect(d.log()).not.toContain(secret)
}, 180_000)
