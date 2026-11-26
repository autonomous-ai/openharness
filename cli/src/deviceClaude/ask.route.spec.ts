/**
 * `harness device claude ask` and `answered` against the daemon's own route: the hook clients (ask.ts), the route
 * (hookServer.ts /api/hook/question) and the core's forward (core/deviceHookCalls.ts), with only the devices faked. Each
 * side has its own spec; this one holds them to one contract, the way a question travels from Claude Code's stdin to a
 * Max and back (docs/superpowers/specs/2026-11-26-harness-max-notify-reply-design.md).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDeviceHookCalls, type DeviceHookPort, type QuestionHold, type QuestionHoldAnswer } from '../core/deviceHookCalls.js'
import { startHookServer } from '../hookServer.js'
import { unixSocketPath } from '../lib/localSocket.js'
import { daemonAnswered, daemonHold, runAnswered, runAsk } from './ask.js'

/** Names the daemon's socket only: it listens on a socket in a throwaway folder. */
const PORT = 4997

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step()
})

const QUESTIONS = [{
  question: 'Which database for the tests?',
  header: 'Database',
  options: [{ label: 'SQLite', description: 'Fast, in memory' }, { label: 'Postgres', description: 'As in production' }],
  multiSelect: false,
}]

/** Claude Code's hook input for AskUserQuestion, PermissionRequest or PostToolUse, as it writes it to the hook's stdin. */
function hookInput(event: 'PermissionRequest' | 'PostToolUse'): string {
  return JSON.stringify({
    session_id: 'sess-1', transcript_path: '/home/me/.claude/projects/repo/sess-1.jsonl', cwd: '/repo',
    permission_mode: 'default', hook_event_name: event, tool_name: 'AskUserQuestion', tool_input: { questions: QUESTIONS },
  })
}

async function* chunks(text: string): AsyncIterable<string> {
  yield text
}

/** Devices that hold each question until the test answers it, and write down what the core told them. */
function fakeDevices() {
  const holds: QuestionHold[] = []
  const gone: string[] = []
  const answered: Array<{ engine: 'claude'; sessionId: string }> = []
  const pending = new Map<string, (answer: QuestionHoldAnswer) => void>()
  const port: DeviceHookPort = {
    inboxPoll: async () => ({ off: true }),
    inboxGone: () => {},
    questionHold: (hold) => {
      holds.push(hold)
      return new Promise((resolve) => { pending.set(hold.holdId, resolve) })
    },
    questionGone: (holdId) => { gone.push(holdId) },
    questionAnswered: (done) => { answered.push(done) },
  }
  return { port, holds, gone, answered, answer: (holdId: string, answer: QuestionHoldAnswer) => pending.get(holdId)!(answer) }
}

/** The daemon's hook server on its socket, its question route handled by the core's forward to [devices]. */
async function daemon(devices: DeviceHookPort, ready = true): Promise<string> {
  const dataDir = mkdtempSync(join(tmpdir(), 'ar-'))
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }))
  let ids = 0
  const calls = createDeviceHookCalls({ ready: () => ready, devices: () => devices, newId: () => `hold-${++ids}`, log: () => {} })
  const started = await startHookServer(0, { onRegistered: vi.fn(), onSessionEnd: vi.fn(), onQuestion: calls.onQuestion },
    { socketPath: unixSocketPath(dataDir, PORT) })
  cleanup.push(() => new Promise<void>((resolve) => started.server.close(() => resolve())))
  cleanup.push(() => started.localSocket?.close())
  return dataDir
}

/** Polls until [check] holds, for up to 5 s. */
async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 250 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 20))
  expect(check()).toBe(true)
}

describe('ask and answered against the daemon\'s question route', () => {
  it('a question reaches the devices as Claude Code asked it, and the answer on the bar comes back as Claude Code\'s decision', async () => {
    const devices = fakeDevices()
    const dataDir = await daemon(devices.port)
    const printed: string[] = []
    const run = runAsk({ stdin: chunks(hookInput('PermissionRequest')), hold: daemonHold(dataDir, PORT), print: (line) => { printed.push(line) } })
    await until(() => devices.holds.length === 1)
    expect(devices.holds[0]).toEqual({ holdId: 'hold-1', engine: 'claude', sessionId: 'sess-1', cwd: '/repo', questions: QUESTIONS })
    devices.answer('hold-1', { answers: ['Postgres'] })
    expect(await run).toBe(0)
    expect(printed).toEqual([JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: {
      behavior: 'allow', updatedInput: { questions: QUESTIONS, answers: { 'Which database for the tests?': 'Postgres' } } } } })])
    expect(devices.gone).toEqual([])
  })

  it('with no Max to hold it, ask returns at once and prints nothing: the terminal\'s dialog alone answers', async () => {
    const devices = fakeDevices()
    const dataDir = await daemon(devices.port, false)
    const printed: string[] = []
    expect(await runAsk({ stdin: chunks(hookInput('PermissionRequest')), hold: daemonHold(dataDir, PORT), print: (line) => { printed.push(line) } })).toBe(0)
    expect(printed).toEqual([])
    expect(devices.holds).toEqual([])
  })

  it('the devices letting the question go (released, timed out) prints nothing', async () => {
    const devices = fakeDevices()
    const dataDir = await daemon(devices.port)
    const printed: string[] = []
    const run = runAsk({ stdin: chunks(hookInput('PermissionRequest')), hold: daemonHold(dataDir, PORT), print: (line) => { printed.push(line) } })
    await until(() => devices.holds.length === 1)
    devices.answer('hold-1', { off: true })
    expect(await run).toBe(0)
    expect(printed).toEqual([])
  })

  // The core checks what the devices send before it becomes Claude Code's input: a control character is refused.
  it('an answer the core refuses prints nothing', async () => {
    const devices = fakeDevices()
    const dataDir = await daemon(devices.port)
    const printed: string[] = []
    const run = runAsk({ stdin: chunks(hookInput('PermissionRequest')), hold: daemonHold(dataDir, PORT), print: (line) => { printed.push(line) } })
    await until(() => devices.holds.length === 1)
    devices.answer('hold-1', { answers: ['Postgres\u0007'] })
    expect(await run).toBe(0)
    expect(printed).toEqual([])
  })

  // Esc in the terminal ends the hook and its socket: the core tells the devices, which take the question off the bar.
  it('an ask that goes before an answer tells the devices its hold is gone', async () => {
    const devices = fakeDevices()
    const dataDir = await daemon(devices.port)
    const printed: string[] = []
    // Its guard stands in for the hook Claude Code ended: the request is closed the same way.
    const run = runAsk({ stdin: chunks(hookInput('PermissionRequest')), hold: daemonHold(dataDir, PORT, process.platform, 300), print: (line) => { printed.push(line) } })
    await until(() => devices.holds.length === 1)
    expect(await run).toBe(0)
    await until(() => devices.gone.length === 1)
    expect(devices.gone).toEqual(['hold-1'])
    expect(printed).toEqual([])
  })

  it('answered tells the devices the session\'s question was answered in its app', async () => {
    const devices = fakeDevices()
    const dataDir = await daemon(devices.port)
    expect(await runAnswered({ stdin: chunks(hookInput('PostToolUse')), post: daemonAnswered(dataDir, PORT) })).toBe(0)
    await until(() => devices.answered.length === 1)
    expect(devices.answered).toEqual([{ engine: 'claude', sessionId: 'sess-1' }])
  })
})
