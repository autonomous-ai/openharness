import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { MISSING_HELPER, REPLACED_PROGRAM, TRANSCRIPT_REPLACED } from '../engines/kit/identityScan.js'
import { OPENCLAW_STATES } from '../engines/openclaw/contract.js'
import { agentFrame, agentStarting, openclawStartingUntil } from './agentFrame.js'
import { agentProject } from './agentProject.js'
import type { AgentLaunch, RegisteredSession } from './registry.js'

function session(grid: RegisteredSession['grid'], codexHome: RegisteredSession['codexHome'] = null): RegisteredSession {
  return {
    schemaVersion: 2,
    active: true,
    sessionId: 's1', engine: 'claude', agentId: 'h1', boundAt: 0, transcriptPath: null,
    projectDir: 'tmp', cwd: '/tmp', tmuxPane: '%1', source: null, title: null, model: null,
    runtimes: [{ backend: 'tmux', paneId: '%1' }], primaryRuntimeKey: 'tmux/%1',
    cliVersion: '2.1.212', processIdentity: null, gateway: null, grid, codexHome,
    registeredAt: 1, touchedAt: 1, lastHookAt: 1, lastTranscriptAt: 1,
  }
}

const assignment = { baseUrl: 'https://grid.autonomous.ai/grid-abc/relay', model: 'DeepSeek-V4-Flash-0731' }

describe('agentStarting', () => {
  const launched = Date.parse('2026-11-19T08:00:00.000Z')
  const unboundOpenclaw = { ...session(null), engine: 'openclaw' as const, sessionId: '', registeredAt: launched }

  it('is starting while the row still holds its first task', () => {
    expect(agentStarting({ ...session(null), firstTask: 'Fix the parser' }, false, launched + 3_600_000)).toBe(true)
  })
  it('is starting while its typed first task awaits confirmation', () => {
    expect(agentStarting(session(null), true, launched + 3_600_000)).toBe(true)
  })
  // A daemon restarted since it was typed awaits nothing yet: the row's mark keeps it starting until it is settled.
  it('is starting while its row holds a first task typed and not yet confirmed', () => {
    expect(agentStarting({ ...session(null), engine: 'openclaw', firstTaskTyped: { text: 'Fix the parser', at: launched } }, false, launched + 3_600_000)).toBe(true)
  })
  it('an OpenClaw with no session bound is starting for a minute from its launch', () => {
    expect(agentStarting(unboundOpenclaw, false, launched + 59_000)).toBe(true)
    expect(agentStarting(unboundOpenclaw, false, launched + 61_000)).toBe(false)
  })
  // An engine typed into a pane that was open first starts later than its row.
  it('an OpenClaw counts its minute from its process\'s start when that is later than its row', () => {
    const row = { ...unboundOpenclaw, processIdentity: { pid: 7, executable: 'openclaw', startMarker: new Date(launched + 30_000).toISOString() } }
    expect(agentStarting(row, false, launched + 89_000)).toBe(true)
    expect(agentStarting(row, false, launched + 91_000)).toBe(false)
  })
  it('an unbound Codex is not starting', () => {
    expect(agentStarting({ ...unboundOpenclaw, engine: 'codex' }, false, launched + 1_000)).toBe(false)
  })
  it('a bound OpenClaw with no task is not starting', () => {
    expect(agentStarting({ ...unboundOpenclaw, sessionId: 's1' }, false, launched + 1_000)).toBe(false)
  })
})

describe('openclawStartingUntil', () => {
  const launched = Date.parse('2026-11-19T08:00:00.000Z')
  const unboundOpenclaw = { ...session(null), engine: 'openclaw' as const, sessionId: '', registeredAt: launched }

  it('an unbound OpenClaw starts until a minute after its row', () => {
    expect(openclawStartingUntil(unboundOpenclaw)).toBe(launched + 60_000)
  })
  it('until a minute after its process\'s start when that is later than its row', () => {
    const row = { ...unboundOpenclaw, processIdentity: { pid: 7, executable: 'openclaw', startMarker: new Date(launched + 30_000).toISOString() } }
    expect(openclawStartingUntil(row)).toBe(launched + 90_000)
  })
  it('a bound OpenClaw has no starting minute', () => {
    expect(openclawStartingUntil({ ...unboundOpenclaw, sessionId: 's1' })).toBeNull()
  })
  it('a Codex has none', () => {
    expect(openclawStartingUntil({ ...unboundOpenclaw, engine: 'codex' })).toBeNull()
  })
})

describe('agentFrame', () => {
  it.each(['Live view is waiting for its engine reader. The terminal and Stop still work.',
    'Transcript changed while its reader was unavailable. Rebuilding the live view; check its history for missed events.'])
  ('shows the reader state to the person: %s', async identityHold => {
    const row = { ...session(null), engine: 'pi' as const, identityHold }
    expect(await agentFrame(row, { selectedModel: null, terminalAvailable: true })).toMatchObject({ namedState: identityHold, status: 'active', terminal: { available: true } })
  })

  it('exposes an unavailable identity reason while retaining the current session', async () => {
    const row = { ...session(null), identityHold: 'Waiting for the saved session homes.' }
    expect(await agentFrame(row, { selectedModel: null, terminalAvailable: true }))
      .toMatchObject({ sessionId: 's1', status: 'active', identityHold: row.identityHold })
  })
  // A named state is the person's to read and act on; the daemon's own waits (above) are not.
  it('says a named state for a person, and nothing for a hold that is only the daemon waiting', async () => {
    const context = { selectedModel: null, terminalAvailable: true }
    const held = { ...session(null), engine: 'openclaw' as const, identityHold: OPENCLAW_STATES.noGateway }
    expect(await agentFrame(held, context)).toMatchObject({ namedState: OPENCLAW_STATES.noGateway, identityHold: OPENCLAW_STATES.noGateway })
    const waiting = { ...session(null), identityHold: 'Waiting for the saved session homes.' }
    expect(await agentFrame(waiting, context)).not.toHaveProperty('namedState')
    expect(await agentFrame(session(null), context)).not.toHaveProperty('namedState')
  })
  // Only the person clears these; a helper that failed to prepare may recover on a later pass, so it stays the daemon's.
  it('names a build without its helper, a replaced program and a replaced transcript as named states', async () => {
    const context = { selectedModel: null, terminalAvailable: true }
    for (const identityHold of [MISSING_HELPER, REPLACED_PROGRAM, TRANSCRIPT_REPLACED]) {
      expect(await agentFrame({ ...session(null), identityHold }, context)).toMatchObject({ namedState: identityHold })
    }
    const transient = { ...session(null), identityHold: 'Conversation identity is held: the native control helper is unavailable.' }
    expect(await agentFrame(transient, context)).not.toHaveProperty('namedState')
  })
  it('a hook\'s hold in named words is a named state; any other hold of a hook is not', async () => {
    const context = { selectedModel: null, terminalAvailable: true }
    expect(await agentFrame({ ...session(null), admissionHold: TRANSCRIPT_REPLACED }, context)).toMatchObject({ namedState: TRANSCRIPT_REPLACED })
    for (const admissionHold of ['Waiting for Stop to settle before admitting the hook.', "OpenClaw's local run stopped: boom"]) {
      expect(await agentFrame({ ...session(null), admissionHold }, context)).not.toHaveProperty('namedState')
    }
  })
  it('a stopped local run is a named state', async () => {
    const held = { ...session(null), engine: 'openclaw' as const, identityHold: "OpenClaw's local run stopped: boom" }
    expect(await agentFrame(held, { selectedModel: null, terminalAvailable: true })).toMatchObject({ namedState: "OpenClaw's local run stopped: boom" })
  })
  // Null is a real answer: a push without the key would leave a window showing a wait that ended.
  it('says what a message to it waits for, read as the frame is built, and null when nothing', async () => {
    expect((await agentFrame(session(null), { selectedModel: null, terminalAvailable: true })).waitingFor).toBeNull()
    expect((await agentFrame(session(null), { selectedModel: null, terminalAvailable: true, waitingFor: () => 'engine' })).waitingFor).toBe('engine')
  })
  // #6170: the list says a turn ended failed, so an app that was away reads what one that was there does.
  it('says its last turn failed while the context says so, and nothing otherwise', async () => {
    expect(await agentFrame(session(null), { selectedModel: null, terminalAvailable: true, lastTurnFailed: () => true }))
      .toMatchObject({ lastTurn: 'failed' })
    for (const lastTurnFailed of [undefined, () => false]) {
      expect(await agentFrame(session(null), { selectedModel: null, terminalAvailable: true, lastTurnFailed })).not.toHaveProperty('lastTurn')
    }
  })
  // Absent is a real answer here: an agent without Browser has no browser, and the panel draws nothing for it.
  it('browser field present only when the context has it', async () => {
    expect(await agentFrame(session(null), { selectedModel: null, terminalAvailable: true })).not.toHaveProperty('browser')
    expect(await agentFrame(session(null), { selectedModel: null, terminalAvailable: true, parts: () => ({}) })).not.toHaveProperty('browser')
    const browser = { state: 'setup' as const, step: 'building' }
    expect((await agentFrame(session(null), { selectedModel: null, terminalAvailable: true, parts: () => ({ browser }) })).browser).toEqual(browser)
  })
  it('says its name was not chosen by a person when nobody renamed it, whatever its session title says', async () => {
    const row = { ...session(null), title: 'cd /Users/macbookpro/projects/lamp' }
    const frame = await agentFrame(row, { selectedModel: null, terminalAvailable: true })
    expect(frame).toHaveProperty('nameChosen', false)
    // The name it shows is the title, which is why the flag is needed.
    expect(frame.name).toContain('cd /Users')
  })
  it('carries only the owning machine’s cached token snapshot, including a measured zero', async () => {
    const context = { selectedModel: null, terminalAvailable: true }
    const usage = { totalTokens: 0, updatedAt: '2026-09-22T16:00:00Z' }
    expect((await agentFrame(session(null), { ...context, tokenUsage: usage })).tokenUsage).toEqual(usage)
    expect((await agentFrame(session(null), context)).tokenUsage).toBeNull()
  })
  // The regression this file exists for: `agent_synced` was built by a SECOND, hand-maintained copy
  // of this shape that never grew a `grid` field. The desktop rebuilds its Agent from every push, so
  // each sync reset an agent's grid to null and the "N agents are on an older target" banner came
  // back minutes after the user had already moved them onto the grid they picked.
  it('carries the grid assignment, so a push cannot erase what a list reported', async () => {
    expect(await agentFrame(session(assignment), { selectedModel: null, terminalAvailable: true }))
      .toMatchObject({ grid: assignment })
  })

  it('carries what models says of the agent\'s grid, asked of the grid it is on, and nothing when it has nothing to say', async () => {
    const said = vi.fn(() => ({ state: 'asleep' as const, note: { reason: 'offline' as const, model: assignment.model, machine: 'Studio' } }))
    expect((await agentFrame(session(assignment), { selectedModel: null, terminalAvailable: true, gridAnnotation: said })).grid)
      .toEqual({ ...assignment, state: 'asleep', note: { reason: 'offline', model: assignment.model, machine: 'Studio' } })
    expect(said).toHaveBeenCalledWith(assignment)
    expect((await agentFrame(session(assignment), { selectedModel: null, terminalAvailable: true, gridAnnotation: () => null })).grid).toEqual(assignment)
    // An agent on no grid is asked about none.
    said.mockClear()
    await agentFrame(session(null), { selectedModel: null, terminalAvailable: true, gridAnnotation: said })
    expect(said).not.toHaveBeenCalled()
  })

  it('never carries the grid launch — the key stays in the registry', async () => {
    const row = session(assignment)
    row.gridLaunch = { networkId: 'grid-abc', networkName: 'Team grid', baseUrl: assignment.baseUrl, apiKey: 'gridkey-SECRET' }
    const frame = await agentFrame(row, { selectedModel: null, terminalAvailable: true })
    expect(frame).not.toHaveProperty('gridLaunch')
    expect(JSON.stringify(frame)).not.toContain('gridkey-SECRET')
  })

  // The task is the person's words, typed into the pane once (core/agents/bind.ts); no client is ever sent it.
  it('a first task never rides the agent\'s frame', async () => {
    const row = { ...session(null), engine: 'openclaw' as const, firstTask: 'Fix the parser' }
    const frame = await agentFrame(row, { selectedModel: null, terminalAvailable: true, starting: () => true })
    expect(frame.starting).toBe(true)
    expect(JSON.stringify(frame)).not.toContain('Fix the parser')
  })

  it('a first task typed never rides the agent\'s frame', async () => {
    const row = { ...session(null), engine: 'openclaw' as const, firstTaskTyped: { text: 'Fix the parser', at: 1 } }
    const frame = await agentFrame(row, { selectedModel: null, terminalAvailable: true, starting: () => true })
    expect(frame).not.toHaveProperty('firstTaskTyped')
    expect(JSON.stringify(frame)).not.toContain('Fix the parser')
  })

  it('that words may be in its box never rides the agent\'s frame', async () => {
    const process = { pid: 7, executable: 'claude', startMarker: 'fixture-7' }
    const marked = { ...session(null), processIdentity: process, wordsInBox: { process, at: 1 } }
    expect(JSON.stringify(await agentFrame(marked, { selectedModel: null, terminalAvailable: true }))).not.toContain('wordsInBox')
  })

  // Always present: a push without the key would leave a window showing a start that ended.
  it('says starting as its context reads it, and false without one', async () => {
    expect((await agentFrame(session(null), { selectedModel: null, terminalAvailable: true })).starting).toBe(false)
    expect((await agentFrame(session(null), { selectedModel: null, terminalAvailable: true, starting: () => true })).starting).toBe(true)
    expect((await agentFrame(session(null), { selectedModel: null, terminalAvailable: true, starting: () => false })).starting).toBe(false)
  })

  it('F1 sends a fork origin to clients as name and id only, never its transcript', async () => {
    const row = session(null)
    row.forkedFrom = { agentId: 'p', name: 'P', sessionId: 'p-sess', transcriptPath: '/x/p-sess.jsonl' }
    const frame = await agentFrame(row, { selectedModel: null, terminalAvailable: true })
    expect(frame.forkedFrom).toEqual({ agentId: 'p', name: 'P' })
    expect(JSON.stringify(frame)).not.toContain('p-sess.jsonl')
    expect(JSON.stringify(frame)).not.toContain('p-sess')
  })

  it('names the harness here that started it, and says null, never nothing, for every other', async () => {
    const row = session(null)
    expect(await agentFrame(row, { selectedModel: null, terminalAvailable: true })).toHaveProperty('parentAgentId', null)
    row.startedBy = 'agent'
    row.parentAgentId = 'lead-1'
    expect((await agentFrame(row, { selectedModel: null, terminalAvailable: true })).parentAgentId).toBe('lead-1')
  })

  it('says another agent started it, wherever that agent runs, and null for the person\'s', async () => {
    const row = session(null)
    expect(await agentFrame(row, { selectedModel: null, terminalAvailable: true })).toHaveProperty('startedBy', null)
    row.startedBy = 'agent'
    expect((await agentFrame(row, { selectedModel: null, terminalAvailable: true })).startedBy).toBe('agent')
  })

  // The SCM seam (scm/scmProjects.ts) names the project's SCM and changes nothing else on it: every
  // field a client reads is exactly what agentProject reports. A folder no SCM claims is `none`.
  it('names the project\'s SCM beside exactly what agentProject reports, and none outside any repository', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-frame-scm-'))
    try {
      const row = { ...session(null), cwd: dir }
      const frame = await agentFrame(row, { selectedModel: null, terminalAvailable: true })
      expect(frame.project).toEqual({ kind: 'none', ...await agentProject(dir) })
      expect(frame.project).toMatchObject({ kind: 'none', cwd: dir, root: null, remote: null, branch: null })
      expect((await agentFrame({ ...row, cwd: null }, { selectedModel: null, terminalAvailable: true })).project).toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports no assignment as null rather than omitting the field', async () => {
    const frame = await agentFrame(session(null), { selectedModel: null, terminalAvailable: true })
    expect(frame).toHaveProperty('grid', null)
  })

  it('carries the chosen Codex profile folder', async () => {
    expect(await agentFrame(session(null, '/Users/x/.codex-personal'), { selectedModel: null, terminalAvailable: true }))
      .toMatchObject({ codexHome: '/Users/x/.codex-personal' })
  })

  it('reports no Codex profile as null rather than omitting the field', async () => {
    const frame = await agentFrame(session(null), { selectedModel: null, terminalAvailable: true })
    expect(frame).toHaveProperty('codexHome', null)
  })

  it('carries the model\'s version and level beside selectedModel, and neither key while they are not known (#6271)', async () => {
    const context = { selectedModel: 'opus', terminalAvailable: true }
    expect(await agentFrame(session(null), { ...context, modelNames: { modelId: 'claude-opus-5-6', modelEffort: 'high' } }))
      .toMatchObject({ selectedModel: 'opus', modelId: 'claude-opus-5-6', modelEffort: 'high' })
    const plain = JSON.stringify(await agentFrame(session(null), context))
    expect(plain).not.toMatch(/modelId|modelEffort/)
    expect(JSON.stringify(await agentFrame(session(null), { ...context, modelNames: {} }))).toBe(plain)
  })

  it('passes through the caller-resolved model and terminal availability', async () => {
    expect(await agentFrame(session(null), { selectedModel: 'opus', terminalAvailable: false }))
      .toMatchObject({ selectedModel: 'opus', terminal: { available: false, primary: 'tmux/%1' } })
  })

  it('carries the viewer pane’s name with the harness, and null for a plain engine', async () => {
    const withViewer = await agentFrame(session(null), {
      selectedModel: null, terminalAvailable: true,
      parts: () => ({ dsh: 'autonomous/blender', dshName: 'Blender', viewerUrl: 'http://127.0.0.1:4100/', viewerName: '3D Viewer', verdict: null }),
    })
    expect(withViewer).toMatchObject({ dsh: 'autonomous/blender', dshName: 'Blender', viewerName: '3D Viewer' })
    const older = await agentFrame(session(null), {
      selectedModel: null, terminalAvailable: true,
      parts: () => ({ dsh: 'autonomous/blender', dshName: 'Blender', viewerUrl: null, verdict: null }),
    })
    expect(older).toHaveProperty('viewerName', null)
    expect(await agentFrame(session(null), { selectedModel: null, terminalAvailable: true })).toHaveProperty('viewerName', null)
  })

  // What the desktop's Clone (⌘⇧N) sends back through `agent_create`: the choices only the registry
  // row holds. Without them a clone of a Plan-mode reviewer would come up as an auto-mode general.
  it('carries the launch choices a clone needs', async () => {
    const row = session(null)
    row.permissionMode = 'plan'
    row.bypassPermission = false
    row.agent = 'reviewer'
    expect(await agentFrame(row, { selectedModel: null, terminalAvailable: true }))
      .toMatchObject({ permissionMode: 'plan', bypassPermission: false, namedAgent: 'reviewer' })
  })

  it('reports unrecorded launch choices as null rather than omitting them', async () => {
    const frame = await agentFrame(session(null), { selectedModel: null, terminalAvailable: true })
    expect(frame).toHaveProperty('permissionMode', null)
    expect(frame).toHaveProperty('bypassPermission', null)
    expect(frame).toHaveProperty('namedAgent', null)
    expect(frame).not.toHaveProperty('agent')
  })

  it('carries the owner\'s extra launch flags only when it has some', async () => {
    const withArgs = { ...session(null), launchArgs: ['--chrome'] }
    expect(await agentFrame(withArgs, { selectedModel: null, terminalAvailable: true })).toMatchObject({ launchArgs: ['--chrome'] })
    expect(await agentFrame(session(null), { selectedModel: null, terminalAvailable: true })).not.toHaveProperty('launchArgs')
  })

  // The global "last used" order. Null — never an absent key — until an app opens the agent: a push
  // without the key would erase an open an earlier frame reported, and a client reads "absent" as a
  // daemon too old to keep the stamp.
  it('always carries lastOpenedAt: null until an app opens the agent, then the stamp', async () => {
    const context = { selectedModel: null, terminalAvailable: true }
    expect(await agentFrame(session(null), context)).toHaveProperty('lastOpenedAt', null)
    const opened = { ...session(null), lastOpenedAt: Date.UTC(2026, 8, 26, 9, 30) }
    const frame = await agentFrame(opened, context)
    expect(frame.lastOpenedAt).toBe('2026-09-26T09:30:00.000Z')
    // Its own field: opening an agent is not activity, and activity is not an open.
    expect(frame.updatedAt).toBe(new Date(1).toISOString())
  })

  it('reports launch state and defaults legacy agents to ready', async () => {
    const legacy = session(null)
    expect(await agentFrame(legacy, { selectedModel: null, terminalAvailable: true }))
      .toMatchObject({ launch: { state: 'ready' } })
    legacy.launch = { state: 'failed', error: 'ENGINE_DID_NOT_START', detail: 'See terminal.' }
    expect(await agentFrame(legacy, { selectedModel: null, terminalAvailable: true }))
      .toMatchObject({ launch: { state: 'failed', error: 'ENGINE_DID_NOT_START', detail: 'See terminal.' } })
  })

  it.each(['starting', 'ready'] as const)('never sends the home a launch is on its way to: %s', async state => {
    const home = { home: '/homes/b', transcriptPath: '/homes/b/projects/p/s1.jsonl' }
    const frame = await agentFrame({ ...session(null), launch: { state, home } }, { selectedModel: null, terminalAvailable: true })
    expect(frame.launch).toEqual({ state })
    expect(JSON.stringify(frame)).not.toContain('/homes/b')
  })

  // A held row is inactive in the registry (setLaunch); one the guard held starts again by itself, so every client is
  // shown its usual "Starting" (docs/plans/2026-11-25-held-launch-recovery-design.md, section 4).
  const guardHeldLaunch = { state: 'held', service: 'native', detail: 'Starting again.', nativeToken: 'tok-1', startsAgain: true } as const

  it.each([['a first launch', ''], ['a conversation', 's1']])('sends %s the guard held as a launch starting, and active', async (_case, sessionId) => {
    const row = { ...session(null), sessionId, active: false, launch: guardHeldLaunch }
    // Its activity is none, so `harness wait` never reads it idle: the reader skips a row the registry keeps inactive
    // (core/turns/activity.spec.ts).
    const frame = await agentFrame(row, { selectedModel: null, terminalAvailable: true })
    expect(frame.launch).toEqual({ state: 'starting' })
    expect(frame.status).toBe('active')
    expect(JSON.stringify(frame)).not.toContain('startsAgain')
    expect(JSON.stringify(frame)).not.toContain('tok-1')
  })

  it.each([
    ['no guard proof, no session', { state: 'held', service: 'native', detail: 'Waiting.', nativeToken: 'tok-1' }, ''],
    ['no guard proof, a conversation', { state: 'held', service: 'native', detail: 'Waiting.', nativeToken: 'tok-1' }, 's1'],
    ['no native token', { state: 'held', service: 'models', detail: 'Waiting for models.', startsAgain: true }, ''],
    // Its wait is that service's, not the guard's (design section 4).
    ['the guard held it, its recovery waits for models', { ...guardHeldLaunch, service: 'models', detail: 'Waiting for the models service.' }, ''],
    ['the guard held it, its recovery waits for the Store', { ...guardHeldLaunch, service: 'store', detail: 'Waiting for the Store.' }, 's1'],
    ['the guard held it, its recovery waits for search', { ...guardHeldLaunch, service: 'search', detail: 'Waiting for search.' }, 's1'],
  ] as const)('sends every other held launch as it is, but the core\'s own startsAgain: %s', async (_case, launch, sessionId) => {
    const frame = await agentFrame({ ...session(null), sessionId, active: false, launch }, { selectedModel: null, terminalAvailable: true })
    // No client ever sees `startsAgain` (design, Data 5): the held launch as a frame sent it before.
    const { startsAgain: _, ...sent } = launch as AgentLaunch & { startsAgain?: true }
    expect(frame.launch).toEqual(sent)
    expect(JSON.stringify(frame)).not.toContain('startsAgain')
    expect(frame.status).toBe('offline')
  })

  // The receipt that made the row is the core's own (registry.ts `creationId`).
  it('never sends the creation id', async () => {
    const row = { ...session(null), sessionId: '', active: false, launch: guardHeldLaunch, creationId: 'crt-0123456789abcdef' }
    const frame = await agentFrame(row, { selectedModel: null, terminalAvailable: true })
    expect(frame).not.toHaveProperty('creationId')
    expect(JSON.stringify(frame)).not.toContain('crt-0123456789abcdef')
  })
})

describe('agentFrame updatedAt', () => {
  const context = { selectedModel: null, terminalAvailable: true }
  const lastHook = Date.UTC(2026, 8, 17, 7)

  // The regression: discovery rewrites the registry row's `touchedAt` on every pass, so an agent with no
  // readable transcript was stamped "now" forever and a phone sorting by recency put it on top.
  it('follows the last hook without a transcript, never the bookkeeping clock', async () => {
    const row = { ...session(null), touchedAt: Date.now(), lastHookAt: lastHook }
    expect((await agentFrame(row, context)).updatedAt).toBe('2026-09-17T07:00:00.000Z')
  })

  it('an unreadable transcript falls back to the last hook too', async () => {
    const row = { ...session(null), transcriptPath: '/nonexistent/agent-frame.jsonl', touchedAt: Date.now(), lastHookAt: lastHook }
    expect((await agentFrame(row, context)).updatedAt).toBe('2026-09-17T07:00:00.000Z')
  })

  // A row no hook has ever reached — a bare terminal, an engine still starting, a harness opened from
  // the catalog (`resumePendingAgent` writes `lastHookAt: 0`) — answered the epoch, and the desk
  // rendered its age as "20719d" and sorted it below everything ever used.
  it('falls back to when the agent came into being, never to the epoch', async () => {
    const bound = Date.UTC(2026, 8, 20, 9)
    const created = Date.UTC(2026, 8, 19, 8)
    const never = { ...session(null), touchedAt: Date.now(), lastHookAt: 0 }
    expect((await agentFrame({ ...never, boundAt: bound, registeredAt: created }, context)).updatedAt)
      .toBe('2026-09-20T09:00:00.000Z')
    expect((await agentFrame({ ...never, boundAt: null, registeredAt: created }, context)).updatedAt)
      .toBe('2026-09-19T08:00:00.000Z')
    // Only stamps the row already carries: a client compares this field to decide whether the agent
    // changed, so reading a clock here would redraw the row on every sync and reset its age.
    const row = { ...never, boundAt: null, registeredAt: created }
    expect((await agentFrame(row, context)).updatedAt).toBe((await agentFrame(row, context)).updatedAt)
  })

  it('uses actual conversation activity even when an idle transcript was rewritten hours later', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-frame-'))
    try {
      const transcriptPath = join(dir, 'session.jsonl')
      const activity = '2026-09-18T01:02:03.000Z'
      await writeFile(transcriptPath, [
        JSON.stringify({ type: 'assistant', timestamp: activity, message: { content: [] } }),
        JSON.stringify({ type: 'ai-title', timestamp: '2026-09-18T10:00:00.000Z', title: 'Playtest' }),
        '',
      ].join('\n'))
      const rewritten = new Date('2026-09-18T10:02:03.000Z')
      await utimes(transcriptPath, rewritten, rewritten)
      const row = { ...session(null), transcriptPath, updatedAt: Date.now(), lastHookAt: lastHook }
      expect((await agentFrame(row, context)).updatedAt).toBe(activity)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
