/**
 * Claude Code's account screen ("This session belongs to another account") never shows in an agent Harness starts
 * (Ken, 2026-12-18, #5661): the conversation goes on, under its own id, whichever account the home has now. With the
 * fake engine's made-up accounts (`fake-account.json`, harness/fakeEngine.mjs), which draws the screen at a resume as
 * Claude Code 2.1.351 does.
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'

const FIRST = 'first@example.invalid'
const SECOND = 'second@example.invalid'
const SCREEN = 'This session belongs to another account'

type Row = Record<string, any>

describe('a Claude Code conversation of another account', () => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  const row = async (client: LocalClient, agentId: string): Promise<Row | undefined> =>
    (await client.request<{ agents: Row[] }>('agents_list', { includeStopped: true }, 30_000)).agents.find((agent) => agent.id === agentId)
  const turn = async (client: LocalClient, agentId: string, content: string) => {
    const ended = client.next((frame) => frame.type === 'turn_ended' && frame.agentId === agentId, 45_000, `the end of "${content}"`)
    client.send('message', { agentId, content })
    await ended
  }
  const owners = (file: string): string[] => readFileSync(file, 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as Row).filter((record) => record.type === 'fake-owner').map((record) => record.account)

  /** A harness whose conversation began, with one turn, under the first account. */
  const begun = async () => {
    const d = await IsolatedDaemon.create()
    daemon = d
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`) })
    const cwd = join(d.projectsDir, 'account')
    mkdirSync(cwd, { recursive: true })
    const home = join(d.env.HOME!, '.claude')
    mkdirSync(home, { recursive: true })
    /** Who is signed in, in Claude Code's home, for every engine started from now on. */
    const signIn = (email: string) => writeFileSync(join(home, 'fake-account.json'), JSON.stringify({ email }))
    const transcript = (id: string) => join(d.engineConfig.claudeProjectsDir, realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
    signIn(FIRST)
    await d.start()
    const client = await LocalClient.connect(d)
    const created = await client.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
    expect(created.error, JSON.stringify(created)).toBeUndefined()
    const agentId = created.agent.id as string
    const { sessionId } = await until('the harness on its conversation', async () => {
      const now = await row(client, agentId)
      return now?.sessionId && now.status === 'active' ? now : null
    }, 60_000, 250)
    await turn(client, agentId, 'before the account changed')
    expect(owners(transcript(sessionId))).toEqual([FIRST])
    return { d, client, agentId, sessionId: sessionId as string, signIn, transcript }
  }

  /** The engine started again drew its conversation, never the screen, and takes a turn in that same session. */
  const goesOn = async (d: IsolatedDaemon, client: LocalClient, agentId: string, sessionId: string, file: string) => {
    const shown = await until('the engine started again to draw', async () => {
      const at = (await row(client, agentId))?.tmuxPane as string | undefined
      const pane = at ? await d.capture(at) : ''
      return pane.includes(SCREEN) || pane.includes(`session ${sessionId} (resumed)`) ? pane : null
    }, 60_000, 100)
    expect(shown).not.toContain(SCREEN)
    await turn(client, agentId, 'after the account changed')
    expect((await row(client, agentId))!.sessionId).toBe(sessionId)
    expect(readFileSync(file, 'utf8')).toContain('after the account changed')
    expect(owners(file)).toEqual([FIRST])
    client.close()
  }

  // As the apps open a stopped conversation, from the archive or a search hit: `agent_resume`, which makes it a new pane.
  it('opens in a new pane with no account screen, and goes on in the same session', async () => {
    const { d, client, agentId, sessionId, signIn, transcript } = await begun()
    expect((await client.request('agent_delete', { agentId }, 90_000)).error).toBeUndefined()
    await until('the harness to stop', async () => (await row(client, agentId))?.status === 'stopped' || null, 30_000, 100)

    signIn(SECOND)
    const opened = await client.request('agent_resume', { agentId }, 90_000)
    expect(opened.error, JSON.stringify(opened)).toBeUndefined()
    await goesOn(d, client, agentId, sessionId, transcript(sessionId))
  })

  it('restarts with no account screen when its home has another account by then, and goes on in the same session', async () => {
    const { d, client, agentId, sessionId, signIn, transcript } = await begun()
    signIn(SECOND)
    const restarted = await client.request('agent_restart', { agentId }, 90_000)
    expect(restarted.error, JSON.stringify(restarted)).toBeUndefined()
    await goesOn(d, client, agentId, sessionId, transcript(sessionId))
  })
})
