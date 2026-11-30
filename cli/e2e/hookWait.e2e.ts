/**
 * Hooks that arrive before their session's transcript exists, on the real daemon. Claude Code announces SessionStart
 * before it writes the file (2-3 s before on Windows, measured on CLI 0.6.89), and a prompt the person typed meanwhile
 * sends its Stop, a background subagent its SubagentStart. The same three scenarios under each of the two admissions:
 *
 * - Bound at once: the absent file has the shape the core derives under Claude Code's own roots, so SessionStart binds
 *   the session without it (lib/registry.ts, engines/transcriptBindings.ts) and the hooks after it run bound.
 * - Held: the project's folder is a link, which is followed only once the file exists. The hooks wait behind the
 *   admission and run once the session is bound (core/engines/sessionHookWait.ts, hookServer.ts).
 *
 * Under both, no hook is refused as unbound, the late transcript's turn ends and is recapped, and a lead reads working
 * until its subagent ends. The fake engine's `lateTranscript` keeps the transcript back until the test releases it
 * (fakeEngine.mjs).
 */
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient, type Frame } from './harness/client.js'
import { fakeEngineShim, IsolatedDaemon, until } from './harness/daemon.js'
import { sid } from '../src/lib/log.js'

const rows = async (client: LocalClient) =>
  (await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents
const row = async (client: LocalClient, agentId: string) => (await rows(client)).find((agent) => agent.id === agentId)
const isTurn = (type: string, agentId: string) => (frame: Frame) => frame.type === type && frame.agentId === agentId
const users = async (client: LocalClient, sessionId: string): Promise<string[]> => {
  const page = await client.request<{ events?: Array<{ type: string; payload: Record<string, any> }>; error?: string }>('session_get', { sessionId, limit: 200 }, 30_000)
  expect(page.error, JSON.stringify(page)).toBeUndefined()
  return (page.events ?? []).filter((event) => event.type === 'user_message').map((event) => String(event.payload.content))
}

describe.each([['bound at once', false], ['held', true]] as const)('hooks before the transcript, the admission %s', (_admission, held) => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  /** An agent in a new project, its Claude Code creating each new conversation's transcript only once the test releases it. */
  const open = async (project: string) => {
    const d = daemon = await IsolatedDaemon.create()
    onTestFailed(() => {
      console.log(`---- daemon log\n${d.log().split('\n').slice(-150).join('\n')}`)
      console.log(`---- hook log\n${d.hookLog().split('\n').slice(-40).join('\n')}`)
    })
    const wrapper = join(d.root, 'bin', 'claude')
    writeFileSync(`${wrapper}.new`, fakeEngineShim('claude', { ...d.engineConfig, lateTranscript: true }), { mode: 0o755 })
    renameSync(`${wrapper}.new`, wrapper)
    await d.start()
    const client = await LocalClient.connect(d)
    const cwd = join(d.projectsDir, project)
    mkdirSync(cwd, { recursive: true })
    // The project's folder of transcripts, as Claude Code names it from the working directory it sees.
    const folder = join(d.engineConfig.claudeProjectsDir, realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-'))
    if (held) {
      mkdirSync(`${folder}-real`)
      symlinkSync(`${folder}-real`, folder)
    }
    const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    return { d, client, agentId: created.agent.id as string, written: (sessionId: string) => existsSync(join(folder, `${sessionId}.jsonl`)) }
  }
  type Opened = Awaited<ReturnType<typeof open>>
  const release = (d: IsolatedDaemon, sessionId: string) => writeFileSync(join(d.root, `transcript.${sessionId}.release`), '')
  /** The session whose transcript the engine keeps back, once it is one other than [other]. */
  const waitingSession = (d: IsolatedDaemon, other?: string) => until('the engine to hold its new transcript back', () =>
    readdirSync(d.root).map((name) => /^transcript\.(.+)\.waiting$/.exec(name)?.[1]).find((named) => named && named !== other) ?? null,
  30_000, 50)
  const paneOf = async ({ client, agentId }: Opened) =>
    (await until('the agent\'s pane', async () => (await row(client, agentId))?.tmuxPane || null, 30_000, 100)) as string
  const bound = ({ client, agentId }: Opened, sessionId: string) => until('the agent to bind the session the engine named', async () => {
    const now = await row(client, agentId)
    return now?.status === 'active' && now.sessionId === sessionId ? now : null
  }, 30_000, 250)
  /** The daemon's lines about [sessionId] that say [what]. */
  const said = (d: IsolatedDaemon, sessionId: string, what: RegExp) => d.log().split('\n').filter((line) => line.includes(`${sid(sessionId)} `) && what.test(line))
  // A Stop's own line, said as it runs bound, whether it waited before or not.
  const STOP_RAN = / turn-stop(?: · .*)?$/

  /**
   * [prompt] typed into the pane while [sessionId]'s transcript is kept back, its hooks at the daemon before the
   * transcript is, then the release. Bound at once: SessionStart alone binds the session, and the Stop runs, which
   * [ran] says. Held: the hooks wait behind the admission, [waits] naming the first and how many ran after it.
   */
  async function promptBeforeTheTranscript(opened: Opened, pane: string, sessionId: string, prompt: string, ran: RegExp, waits: { first: string; count: number }): Promise<void> {
    const { d, written } = opened
    if (!held) await bound(opened, sessionId)
    await d.tmux.run('send-keys', '-t', pane, '-l', prompt)
    await d.tmux.run('send-keys', '-t', pane, 'Enter')
    if (held) {
      // The daemon's own word that it holds the hook: the engine notes its hook ran even when notify.mjs gave up after
      // its 500 ms, and that hook could then reach the daemon after the bind. The daemon says only the first hook it
      // holds of an admission: the others are known held by the count that ran.
      await until(`the ${waits.first} to wait for the admission`, () =>
        d.log().includes(`[hooks] ${sid(sessionId)} ${waits.first} waits for its session's admission`) || null, 30_000, 50)
      await until('the engine to run its Stop', () => d.hookLog().includes(` Stop session=${sessionId} ran`) || null, 30_000, 50)
    } else {
      await until('the Stop to run bound', () => said(d, sessionId, ran).length > 0, 30_000, 50)
    }
    expect(written(sessionId), 'the transcript before its release').toBe(false)
    release(d, sessionId)
    if (held) await until('the waiting hooks to run', () => d.log().includes(`[hooks] ${sid(sessionId)} waiting hooks ran · ${waits.count}`) || null, 30_000, 50)
  }

  /** Once the turn is over: the Stop ran bound, no hook was refused, and none waited but behind a held admission. */
  function expectHooksBound({ d, written }: Opened, sessionId: string): void {
    expect(written(sessionId), 'the transcript after its release').toBe(true)
    expect(said(d, sessionId, STOP_RAN)).not.toEqual([])
    expect(said(d, sessionId, /refused · unbound/)).toEqual([])
    if (!held) expect(said(d, sessionId, /\[hooks\] .*(?:held ·|waits for|waiting hooks ran)/)).toEqual([])
  }

  /**
   * A prompt before the transcript is there: the agent is bound to that session, idle, with the prompt and its recap,
   * the turn ended once.
   */
  async function turnBeforeTheTranscript(opened: Opened, pane: string, sessionId: string, word: string): Promise<void> {
    const { client, agentId } = opened
    const prompt = `tell me about the ${word}`
    const since = client.frames.length
    await promptBeforeTheTranscript(opened, pane, sessionId, prompt, STOP_RAN, { first: 'turn-stop', count: 1 })
    // The recap a device restoring its tile is answered with.
    await until(`the recap of ${word}`, async () => {
      const recent = await client.request('agent_recent', { agentId }, 10_000)
      return JSON.stringify(recent.events ?? []).includes(word) || null
    }, 30_000, 200)
    expect((await bound(opened, sessionId)).activity?.state).not.toBe('working')
    expect(await users(client, sessionId)).toEqual([prompt])
    await client.waitFor(isTurn('turn_ended', agentId), 30_000, `turn_ended (${word})`, since)
    const recap = await client.waitFor((frame) => isTurn('turn_summary', agentId)(frame) && JSON.stringify(frame.payload).includes(word), 30_000, `the recap of ${word}`, since)
    expect(recap.payload?.restored, 'a recap of a turn seen ending, not caught up').not.toBe(true)
    expect(client.frames.slice(since).filter(isTurn('turn_ended', agentId))).toHaveLength(1)
    expectHooksBound(opened, sessionId)
  }

  it('Claude Code: a new session, then a prompt and a Stop: the turn ends, and a recap is made', async () => {
    const opened = await open('hook-wait-start')
    const sessionId = await waitingSession(opened.d)
    await turnBeforeTheTranscript(opened, await paneOf(opened), sessionId, 'axolotl')
    opened.client.close()
  })

  it('Claude Code: a /clear whose new transcript comes late, then a prompt and a Stop', async () => {
    const opened = await open('hook-wait-clear')
    const { d, client, agentId } = opened
    // The first conversation's transcript released at once, and one turn on it.
    release(d, await waitingSession(d))
    const first = await until('the agent to bind its first conversation', async () => {
      const now = await row(client, agentId)
      return now?.sessionId && now.status === 'active' && now.tmuxPane ? now : null
    }, 60_000, 250)
    const ended = client.next(isTurn('turn_ended', agentId), 45_000, 'turn_ended (first)')
    client.send('message', { agentId, content: 'in the first conversation' })
    await ended

    await d.tmux.run('send-keys', '-t', first.tmuxPane, '!clear', 'Enter')
    const sessionId = await waitingSession(d, first.sessionId)
    await turnBeforeTheTranscript(opened, first.tmuxPane, sessionId, 'quokka')
    expect(client.frames.filter((frame) => frame.type === 'session_reset').map((frame) => frame.payload?.staleSessionId)).toEqual([first.sessionId])
    client.close()
  })

  it('Claude Code: a background subagent started before the transcript keeps its lead working until it ends', async () => {
    const opened = await open('hook-wait-subagent')
    const { d, client, agentId } = opened
    const sessionId = await waitingSession(d)
    // The subagent's start comes first, then the lead's own Stop, which its engine ran with the subagent still running.
    const leftOpen = /\[turn\] .*Stop left its turn open · subagents run$/
    await promptBeforeTheTranscript(opened, await paneOf(opened), sessionId, '!spawn otter', leftOpen, { first: 'subagent', count: 2 })
    expect(said(d, sessionId, leftOpen)).not.toEqual([])
    // The lead's turn, read once the transcript is there, ends only at its Stop after the subagent's.
    await client.waitFor(isTurn('turn_started', agentId), 30_000, 'the lead\'s turn to be read')
    await until('the lead, bound, to read working', async () => {
      const now = await row(client, agentId)
      return now?.sessionId === sessionId && now.activity?.state === 'working' ? now : null
    }, 30_000, 250)
    // A round trip after the Stop ran and the turn was read: the turn has not ended since.
    expect((await row(client, agentId))?.activity?.state, 'the lead reads as working while its subagent runs').toBe('working')
    expect(client.frames.filter(isTurn('turn_ended', agentId)), 'no turn_ended while the subagent runs').toEqual([])
    const ended = client.next(isTurn('turn_ended', agentId), 60_000, 'turn_ended after the subagent stops')
    const recap = client.next((frame) => isTurn('turn_summary', agentId)(frame) && JSON.stringify(frame.payload).includes('otter found 3 files'), 60_000, 'the wrap-up\'s recap')
    writeFileSync(join(d.root, 'otter.release'), '')
    await ended
    expect((await recap).payload?.restored, 'a recap of a turn seen ending, not caught up').not.toBe(true)
    await until('the lead to read idle', async () => (await row(client, agentId))?.activity?.state !== 'working' || null, 30_000, 250)
    expect(client.frames.filter(isTurn('turn_ended', agentId))).toHaveLength(1)
    expect(await users(client, sessionId)).toEqual(['!spawn otter'])
    expectHooksBound(opened, sessionId)
    client.close()
  })
})
