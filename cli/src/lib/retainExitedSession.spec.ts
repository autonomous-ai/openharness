import { describe, it, expect, vi } from 'vitest'
import { createRetainExitedSession, type RetainExitedSessionDeps } from './retainExitedSession.js'
import type { RegisteredSession } from './registry.js'

const row = (over: Partial<RegisteredSession> = {}): RegisteredSession => ({
  schemaVersion: 2, active: true, agentId: 'agent-a', sessionId: 'session-a', boundAt: 1,
  engine: 'codex', gateway: null, grid: null, gridLaunch: null, gridWebSearch: null,
  defaultName: 'harness Desktop', transcriptPath: '/tmp/rollout.jsonl', projectDir: 'demo',
  cwd: '/tmp/demo', runtimes: [{ backend: 'tmux', paneId: '%7' }], primaryRuntimeKey: 'tmux\u0000%7',
  tmuxPane: '%7', source: null, title: null, model: null, cliVersion: null, codexHome: null,
  dsh: null, agent: null, processIdentity: null, registeredAt: 1, touchedAt: 1, lastHookAt: 1,
  lastTranscriptAt: 1, ...over,
} as RegisteredSession)

function harness(over: Partial<RetainExitedSessionDeps> = {}) {
  const frames: Array<{ type: string; payload: Record<string, unknown> }> = []
  const calls: string[] = []
  const archive = new Map<string, RegisteredSession>()
  const shell = row({ agentId: 'agent-shell', engine: 'terminal', sessionId: '', defaultName: 'Terminal harness' })
  const deps: RetainExitedSessionDeps = {
    stoppedAgents: {
      save: entry => { calls.push(`save:${entry.agentId}`); archive.set(entry.agentId, entry) },
      get: agentId => archive.get(agentId) ?? null,
    },
    registry: {
      confirmEngineExit: async (agentId, disposition) => {
        calls.push(disposition === 'remove' ? `remove:${agentId}` : `release:${agentId}:true`)
        return { state: 'confirmed', entry: disposition === 'remove' ? null : shell }
      },
    },
    send: frame => { calls.push(`send:${frame.type}`); frames.push(frame) },
    publishStoppedAgent: async (saved, stoppedIn) => { calls.push(`publish:${saved.agentId}:${stoppedIn ?? ''}`) },
    stopping: () => false,
    turnOpen: sessionId => { calls.push(`turn:${sessionId}`); return true },
    turnHeld: sessionId => { calls.push(`held:${sessionId}`); return false },
    endTurn: sessionId => { calls.push(`end:${sessionId}`) },
    announceSession: session => { calls.push(`announce:${session.agentId}`) },
    invalidateTerminalControl: agentId => calls.push(`control:${agentId}`),
    forgetInput: agentId => calls.push(`input:${agentId}`),
    ended: agentId => calls.push(`dsh:${agentId}`),
    syncRecapPool: () => calls.push('recap'),
    warn: () => {},
    ...over,
  }
  return { retain: createRetainExitedSession(deps), frames, calls, archive, shell }
}

describe('retainExitedSession', () => {
  it('ends the identity that was running the engine so its views move to the surviving shell', async () => {
    const h = harness()
    const entry = row()
    await h.retain(entry, true)

    expect(h.frames).toEqual([{ type: 'agent_deleted', payload: { agentId: 'agent-a', retained: true, successor: 'agent-shell' } }])
    expect(h.calls.indexOf('release:agent-a:true')).toBeLessThan(h.calls.indexOf('send:agent_deleted'))
    // The archive exists BEFORE the client is told to go looking for it, and the ending reaches the
    // client before the frame that is behind an await.
    expect(h.calls.indexOf('save:agent-a')).toBeLessThan(h.calls.indexOf('send:agent_deleted'))
    expect(h.calls.indexOf('send:agent_deleted')).toBeLessThan(h.calls.indexOf('publish:agent-a:'))
    expect(h.archive.get('agent-a')).toBe(entry)
    expect(h.calls).toContain('release:agent-a:true')
    expect(h.calls).not.toContain('remove:agent-a')
    expect(h.calls).toContain('announce:agent-shell')
  })

  // A computer that goes down ends its engines and the core together (#6415): the row stays, and the next core opens it.
  it('retains nobody as the core stops', async () => {
    const h = harness({ stopping: () => true })
    await expect(h.retain(row(), true)).resolves.toEqual({ state: 'not-published' })
    expect([h.calls, h.frames, h.archive.size]).toEqual([[], [], 0])
  })

  it.each([undefined, () => true, () => false])('lets the core\'s stop end an exit being published: %s', async (asked) => {
    let stopping = false
    const seen: boolean[] = []
    const h = harness({ stopping: () => stopping, registry: { confirmEngineExit: async (_agentId, _disposition, authority) => {
      seen.push(authority!.current!())
      stopping = true
      seen.push(authority!.current!())
      return { state: 'not-published' }
    } } })
    await expect(h.retain(row(), true, asked ? { current: asked } : {})).resolves.toEqual({ state: 'not-published' })
    expect(seen).toEqual([asked?.() ?? true, false])
    expect(h.frames).toEqual([])
  })

  // Every exit that leaves its pane a shell hands its tiles to that shell, a failed start or one after
  // work: the pane says it is a shell now, and Ctrl-C to stop Codex must not take it away (#600).
  it('an engine whose pane outlived it names the shell that keeps the pane', async () => {
    for (const exited of [row(), row({ transcriptPath: null }), row({ engine: 'opencode', transcriptPath: null }),
      row({ registeredAt: 1_000, touchedAt: 1_000 + 24 * 3_600_000 })]) {
      const h = harness()
      await h.retain(exited, true)
      expect(h.frames, exited.engine).toEqual([{ type: 'agent_deleted', payload: { agentId: 'agent-a', retained: true, successor: 'agent-shell' } }])
    }
    const dead = harness()
    await dead.retain(row(), false)
    expect(dead.frames).toEqual([{ type: 'agent_deleted', payload: { agentId: 'agent-a', retained: true } }])
  })

  it('a pane that died with its engine leaves no shell, and its views close just the same', async () => {
    const h = harness()
    await h.retain(row(), false)

    expect(h.frames).toEqual([{ type: 'agent_deleted', payload: { agentId: 'agent-a', retained: true } }])
    expect(h.calls).toContain('remove:agent-a')
    expect(h.calls.some(call => call.startsWith('release:'))).toBe(false)
    expect(h.calls.some(call => call.startsWith('announce:'))).toBe(false)
    expect(h.calls).toContain('publish:agent-a:')
  })

  it('releases input, terminal control and the harness viewer before anything is announced', async () => {
    const h = harness()
    await h.retain(row(), true)
    for (const call of ['control:agent-a', 'input:agent-a', 'dsh:agent-a']) {
      expect(h.calls.indexOf(call)).toBeGreaterThanOrEqual(0)
      expect(h.calls.indexOf(call)).toBeLessThan(h.calls.indexOf('send:agent_deleted'))
    }
  })

  it.each([false, true])('releases a pending resume boundary when the engine exits, pane alive: %s', async paneAlive => {
    const forgetRelaunch = vi.fn()
    const h = harness({ forgetRelaunch })
    await h.retain(row(), paneAlive)
    expect(forgetRelaunch).toHaveBeenCalledExactlyOnceWith('session-a')
  })

  it('an archive that cannot be announced is warned about, never thrown at the caller', async () => {
    const warn = vi.fn()
    const h = harness({ publishStoppedAgent: () => Promise.reject(new Error('offline')), warn })
    expect(() => h.retain(row(), true)).not.toThrow()
    await vi.waitFor(() => expect(warn).toHaveBeenCalledExactlyOnceWith('[resume] could not announce saved harness: archive announcement unavailable · Error'))
  })

  it('an engine exit the registry cannot publish is warned about with its kind, and the terminal stays held', async () => {
    const warn = vi.fn()
    const refused = Object.assign(new Error("EACCES: permission denied, open '/Users/dee/.harness/cli/data/registry.json'"), { code: 'EACCES' })
    const h = harness({ registry: { confirmEngineExit: async () => { throw refused } }, warn })
    expect(await h.retain(row(), true)).toEqual({ state: 'not-published' })
    expect(warn).toHaveBeenCalledExactlyOnceWith('[resume] engine exit publication failed; the terminal remains held: registry publication unavailable · EACCES')
  })
})

// The core says one fact it owns: the engine left its pane mid-turn. The devices decide what that tells a person.
describe('a stop mid-turn (#5545)', () => {
  const dormant = { dormant: true } as const

  // The two reads as the turn hooks give them (core/turns/turnHooks.spec.ts): a foreground subagent at work when the
  // engine is killed holds nothing ('a foreground subagent at work, the lead's end not read: …'); an end is held while a
  // lead's background subagents run past its Stop (R5, 'a background subagent: …') and up to 2 min for a Stop that was
  // lost (R6, 'a missing Stop: …').
  it.each([
    ['its turn open, its end not read (a foreground subagent at work too): the archive\'s announcement names the shell', true, false, 'agent-shell'],
    ['its turn closed, ended or aborted: none', false, false, ''],
    ['its end read and held (R5, R6): none', true, true, ''],
  ] as const)('its pane alive, seen by discovery, %s', async (_, open, held, named) => {
    const h = harness({ turnOpen: () => open, turnHeld: () => held })
    await h.retain(row(), true, {}, dormant)
    expect(h.calls).toContain(`publish:agent-a:${named}`)
    // The windows' frame is as it was: the field is the devices' alone.
    expect(h.frames).toEqual([{ type: 'agent_deleted', payload: { agentId: 'agent-a', retained: true, successor: 'agent-shell' } }])
  })

  it('no surviving shell: none', async () => {
    const h = harness()
    await h.retain(row(), false, {}, dormant)
    expect(h.calls).toContain('publish:agent-a:')
  })

  it('another caller (a restore, the dead-at-start pass, a create\'s watcher): none, its turn open too', async () => {
    const h = harness({ turnOpen: () => true })
    await h.retain(row(), true)
    expect(h.calls).toContain('publish:agent-a:')
  })

  it('a session with no id: none, and neither read is asked', async () => {
    const h = harness()
    await h.retain(row({ sessionId: '' }), true, {}, dormant)
    expect(h.calls).toContain('publish:agent-a:')
    expect(h.calls.filter(call => call.startsWith('turn:') || call.startsWith('held:'))).toEqual([])
  })

  it('the turn record and the held end are read once the exit is confirmed, before the agent\'s input and views are let go and the record ends', async () => {
    const h = harness()
    await h.retain(row(), true, {}, dormant)
    const at = (call: string) => h.calls.indexOf(call)
    expect(at('release:agent-a:true')).toBeLessThan(at('turn:session-a'))
    expect(at('turn:session-a')).toBeLessThan(at('held:session-a'))
    for (const letGo of ['control:agent-a', 'input:agent-a', 'dsh:agent-a']) expect(at('held:session-a')).toBeLessThan(at(letGo))
    expect(at('held:session-a')).toBeLessThan(at('end:session-a'))
  })

  // The conversation is archived and its engine gone: the core's turn record of it ends with the exit, whoever saw it,
  // or it stays open until that conversation's next turn ends.
  it.each([[true, true], [true, false], [false, true], [false, false]])('the turn record ends once the exit is confirmed, seen by discovery: %s, pane alive: %s', async (seen, paneAlive) => {
    const h = harness()
    await h.retain(row(), paneAlive, {}, seen ? dormant : {})
    expect(h.calls.filter(call => call.startsWith('end:'))).toEqual(['end:session-a'])
  })

  it('an exit not confirmed leaves the turn record as it is', async () => {
    for (const confirmEngineExit of [async () => ({ state: 'not-published' } as const), async () => { throw new Error('offline') }]) {
      const h = harness({ registry: { confirmEngineExit } })
      await h.retain(row(), true, {}, dormant)
      expect(h.calls.filter(call => call.startsWith('end:'))).toEqual([])
    }
  })

  // Killed mid-turn, it rang once. The person taps Open: the same conversation resumes, and its attach closes the old
  // turn in its parser alone (core/transcripts/attach.ts), never in the core's record. A resume keeps the agent's id
  // (lib/resumeAgentService.ts). A quit before any new prompt is no stop.
  it('the same conversation opened again and quit before a new prompt: none, its turn record ended at the first exit', async () => {
    const open = new Set(['session-a'])
    const h = harness({ turnOpen: sessionId => open.has(sessionId), endTurn: sessionId => { open.delete(sessionId) } })
    await h.retain(row(), true, {}, dormant)
    await h.retain(row(), true, {}, dormant)
    expect(h.calls.filter(call => call.startsWith('publish:'))).toEqual(['publish:agent-a:agent-shell', 'publish:agent-a:'])
  })
})
