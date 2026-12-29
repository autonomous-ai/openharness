import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { admitHook, engineHooks, hookContracts, hooksFor, startsNewConversation } from './hooks.js'
import { engineFor } from './registry.js'
import { liveFor } from './live.js'

afterEach(() => vi.restoreAllMocks())

/** The Notification types that wait for the person (hook/notify.mjs NEEDS_INPUT): auto mode's choice too (#5622). */
const CLAUDE_WAITS = 'permission_prompt|elicitation_dialog|elicitation_url_dialog|quota_auto_resume_stale|agent_needs_input'

it('declares each engine\'s hooks once, for the full engine interface and the hook-only lookup', () => {
  for (const name of ['claude', 'codex'] as const) {
    expect(engineFor(name)!.hooks).toBe(hookContracts[name])
    expect(hooksFor(name)).toBe(engineHooks[name])
  }
  for (const name of [null, undefined, '', 'future', 'constructor', '__proto__']) expect(hooksFor(name)).toBeUndefined()
  expect(admitHook('future', {})).toEqual({ accepted: true })
  expect(admitHook('claude', {})).toEqual({ accepted: true })
})

// A Codex Stop closes nothing: Codex waits for it before it writes the turn's end (core/turns/turnHooks.ts).
it('composes only what a contract declares: Claude Code corrects transcripts and its Stop closes turns, Codex admits', () => {
  expect(Object.keys(engineHooks.claude).sort()).toEqual(['install', 'installIn', 'onStop', 'subagentsWroteAt', 'transcriptFor'])
  expect(Object.keys(engineHooks.codex).sort()).toEqual(['admit', 'install', 'installIn'])
})

it('reads when Claude Code\'s subagents last wrote where it keeps their transcripts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'subagent-writes-'))
  try {
    mkdirSync(join(dir, 's1', 'subagents'), { recursive: true })
    const file = join(dir, 's1', 'subagents', 'agent-a1.jsonl')
    writeFileSync(file, '{}\n')
    utimesSync(file, 100, 100)
    expect(await engineHooks.claude.subagentsWroteAt!(join(dir, 's1.jsonl'), ['a1'])).toBe(100_000)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// The turn's end, its interrupt and its waits on the person (facts-codex §2). No SubagentStart or SubagentStop: Codex's
// SubagentStop fires per child turn and never for an interrupted or failed one, so a count of them is not exact.
it('declares Codex\'s events, and no subagent event', () => {
  expect(hookContracts.codex.settings.events).toEqual([
    { event: 'SessionStart', matcher: 'startup|resume|clear|compact' }, { event: 'UserPromptSubmit' }, { event: 'Stop' },
    { event: 'PermissionRequest' }, { event: 'PreToolUse', matcher: 'request_user_input' },
    { event: 'PostToolUse', matcher: 'request_user_input_async' }, { event: 'Interrupt', timeout: 3 }])
})

// Only the engine's own word for a conversation that starts with no history replays its first turn after a rebind
// (lib/firstTurnReplay.ts): a resume, a compaction or a fork carries history, and a hook with no source says nothing.
it('names a new conversation only by the engine\'s own SessionStart source', () => {
  for (const [engine, source] of [['claude', 'clear'], ['codex', 'startup'], ['codex', 'clear']]) {
    expect(startsNewConversation(engine, 'SessionStart', source)).toBe(true)
  }
  expect(startsNewConversation('claude', 'SessionStart', 'startup')).toBe(false)
  for (const engine of ['claude', 'codex']) {
    for (const source of ['resume', 'compact', 'fork', undefined, null]) expect(startsNewConversation(engine, 'SessionStart', source)).toBe(false)
    expect(startsNewConversation(engine, 'UserPromptSubmit', 'clear')).toBe(false)
    expect(startsNewConversation(engine, undefined, 'clear')).toBe(false)
  }
  for (const engine of ['hermes', 'copilot', 'opencode', 'future', '__proto__']) {
    expect(startsNewConversation(engine, 'SessionStart', 'clear')).toBe(false)
  }
})

it('keeps every contract plain data: nothing in it runs', () => {
  const functions = (value: unknown): number => typeof value === 'function' ? 1
    : value && typeof value === 'object' ? Object.values(value).reduce<number>((sum, inner) => sum + functions(inner), 0) : 0
  expect(functions(hookContracts)).toBe(0)
  expect(JSON.parse(JSON.stringify(hookContracts))).toEqual(hookContracts)
})

it('installs Claude hooks into the requested home through its facet', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-hook-facet-'))
  try {
    await engineHooks.claude.installIn(19473, home)
    const file = join(home, 'settings.json')
    const first = readFileSync(file, 'utf8')
    const settings = JSON.parse(first)
    expect(Object.keys(settings.hooks)).toEqual(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification',
      'PreToolUse', 'PermissionRequest', 'Elicitation', 'SubagentStart', 'SubagentStop', 'PostToolUse'])
    // Only the notices that wait for the person run the hook (hook/notify.mjs NEEDS_INPUT), not the idle one after each turn.
    expect(settings.hooks.Notification[0].matcher).toBe(CLAUDE_WAITS)
    const command = settings.hooks.Stop[0].hooks[0].command as string
    expect(command).toContain('--port 19473')
    expect(command).toContain(fileURLToPath(new URL('../../hook/notify.mjs', import.meta.url)))
    expect(command).not.toContain('--engine')
    await engineHooks.claude.installIn(19473, home)
    expect(readFileSync(file, 'utf8')).toBe(first)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

// Variant P (facts-claude §1): PermissionRequest and Elicitation say a dialog waits as it opens, and PreToolUse only for
// AskUserQuestion, so no hook runs for any other tool. SubagentStart and SubagentStop count a lead's open subagents.
it('installs Claude Code\'s wait and subagent hooks beside the person\'s own', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-hook-waits-'))
  const own = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-guard' }] }
  try {
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [own] } }))
    await engineHooks.claude.installIn(19473, home)
    const settings = JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))
    expect(Object.keys(settings.hooks)).toEqual(['PreToolUse', 'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'StopFailure',
      'Notification', 'PermissionRequest', 'Elicitation', 'SubagentStart', 'SubagentStop', 'PostToolUse'])
    expect(settings.hooks.PreToolUse).toHaveLength(2)
    expect(settings.hooks.PreToolUse[0]).toEqual(own)
    expect(settings.hooks.PreToolUse.at(-1)).toMatchObject({ matcher: 'AskUserQuestion' })
    for (const event of ['PermissionRequest', 'Elicitation', 'SubagentStart', 'SubagentStop']) {
      expect(settings.hooks[event]).toHaveLength(1)
      expect(settings.hooks[event][0].matcher).toBeUndefined()
      expect(settings.hooks[event][0].hooks[0].command).toContain('--port 19473')
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
})

// The hook's command names a path no update changes, so a block whose matcher an earlier release wrote is current by its
// command alone: without its matcher read too, auto mode's agent_needs_input would never reach an existing install.
it('rewrites an installed Notification block an earlier release wrote, once, and keeps the person\'s own (#5622)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'claude-hook-matcher-'))
  const file = join(home, 'settings.json')
  const guard = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-guard' }] }
  const chime = { matcher: 'idle_prompt', hooks: [{ type: 'command', command: 'my-chime' }] }
  try {
    await engineHooks.claude.installIn(19473, home)
    const earlier = JSON.parse(readFileSync(file, 'utf8'))
    earlier.hooks.Notification[0].matcher = 'permission_prompt|elicitation_dialog|elicitation_url_dialog|quota_auto_resume_stale'
    earlier.hooks.Notification.push(chime)
    earlier.hooks.PreToolUse.unshift(guard)
    writeFileSync(file, JSON.stringify(earlier, null, 2) + '\n')
    const expected = structuredClone(earlier)
    expected.hooks.Notification[0].matcher = CLAUDE_WAITS
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const said = () => log.mock.calls.map(([line]) => String(line))

    await engineHooks.claude.installIn(19473, home)
    const rewritten = readFileSync(file, 'utf8')
    expect(rewritten).toBe(JSON.stringify(expected, null, 2) + '\n')
    expect(said().some((line) => line.startsWith('[hooks] installed Claude Code'))).toBe(true)

    log.mockClear()
    await engineHooks.claude.installIn(19473, home)
    expect(readFileSync(file, 'utf8')).toBe(rewritten)
    expect(said()).toContain('[hooks] Claude Code session, turn, wait and subagent hooks already installed')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

it('rejects Codex delegated rollouts without rejecting a main session or an unwritten transcript', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-hook-admission-'))
  const transcriptPath = join(root, 'rollout.jsonl')
  try {
    expect(admitHook('codex', {})).toEqual({ accepted: true })
    expect(admitHook('codex', { transcriptPath })).toEqual({ accepted: true })
    writeFileSync(transcriptPath, JSON.stringify({ type: 'session_meta', payload: { id: 'child', source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } } } }) + '\n')
    expect(admitHook('codex', { transcriptPath })).toEqual({ accepted: false, reason: 'codex_subagent' })
    writeFileSync(transcriptPath, JSON.stringify({ type: 'session_meta', payload: { id: 'parent', source: 'cli' } }) + '\n')
    expect(admitHook('codex', { transcriptPath })).toEqual({ accepted: true })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('rejects a hook when its engine admission check throws, and leaves other engines available', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(engineHooks.codex, 'admit')
    .mockImplementationOnce(() => { throw new Error('could not read /Users/dee/.codex/sessions/rollout-1.jsonl') })
    .mockImplementationOnce(() => { throw 'reader failed on /Users/dee/.codex' })
  expect(admitHook('codex', {})).toEqual({ accepted: false, reason: 'engine_hook_failed' })
  expect(admitHook('codex', {})).toEqual({ accepted: false, reason: 'engine_hook_failed' })
  expect(admitHook('claude', {})).toEqual({ accepted: true })
  expect(warn.mock.calls).toEqual([['[hooks] codex admission failed:', 'Error'], ['[hooks] codex admission failed:', 'string']])
  expect(JSON.stringify(warn.mock.calls)).not.toContain('/Users/dee')
})

it('does not emit an end when core rejects a stale closure proposal', async () => {
  const parser = liveFor('claude')!.create({ engine: 'claude' })
  parser.ingest(JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } }))
  const emit = vi.fn()
  const closeTurn = vi.fn(() => false)
  await engineHooks.claude.onStop!({
    turnState: () => parser.snapshot(), closeTurn, latestPromptAt: () => undefined,
    drain: async () => {}, noteEngineStopped: () => {}, emit, graceMs: 0,
    heldEnd: () => undefined, awaitEnd: () => {}, deliverHeldEnd: () => false, subagentsRun: () => false, heldBeforeHook: false,
    announceTurnAborted: () => {},
  }, { sessionId: 'session' })
  expect(closeTurn).toHaveBeenCalledWith('session', parser.snapshot().identity)
  expect(emit).not.toHaveBeenCalled()
  expect(parser.turnOpen).toBe(true)
})
