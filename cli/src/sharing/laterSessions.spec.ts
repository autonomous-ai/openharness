import { describe, expect, it } from 'vitest'
import type { RegisteredSession } from '../lib/registry.js'
import { laterSessionShown } from './laterSessions.js'

// An agent's row as Share reads it (core/experimentQueries.ts `shownAgents`), on its current session. Each case below
// is the shape a path that changes the session leaves on it: the session's own `source` when a SessionStart hook bound
// it (or the source the row kept from before, when a hook with none did: lib/registry.ts `register`), the sessions it
// moved off, and what it was made from.
const row = (fields: Partial<RegisteredSession>): RegisteredSession => ({
  schemaVersion: 2,
  active: true,
  agentId: 'agent-1',
  sessionId: 's2',
  boundAt: 1_766_000_000_000,
  engine: 'claude',
  transcriptPath: '/home/example/.claude/projects/-home-example-project/s2.jsonl',
  projectDir: '-home-example-project',
  cwd: '/home/example/project',
  runtimes: [{ backend: 'tmux', paneId: '%1' }],
  primaryRuntimeKey: 'tmux:default:%1',
  tmuxPane: '%1',
  source: null,
  title: null,
  model: null,
  cliVersion: null,
  processIdentity: { pid: 4242, executable: '/usr/local/bin/claude', startMarker: 'Thu Dec 18 09:00:00 2026' },
  registeredAt: 1_765_990_000_000,
  touchedAt: 1_766_000_000_000,
  lastHookAt: 1_766_000_000_000,
  lastTranscriptAt: 1_766_000_000_000,
  ...fields,
})

const claude = (fields: Partial<RegisteredSession>) => row({ engine: 'claude', ...fields })
const codex = (fields: Partial<RegisteredSession>) => row({
  engine: 'codex', sessionId: 't2',
  transcriptPath: '/home/example/.codex/sessions/2026/12/18/rollout-2026-12-18T09-00-00-t2.jsonl',
  processIdentity: { pid: 4343, executable: '/usr/local/bin/codex', startMarker: 'Thu Dec 18 09:00:00 2026' },
  ...fields,
})

describe('laterSessionShown: every later session is live-only', () => {
  it.each([
    // A session that began empty is live-only too: the row cannot tell it from a resume whose SessionStart was lost.
    ['Claude Code /clear: SessionStart `clear` binds a new, empty session', claude({ source: 'clear', earlierSessionIds: ['s1'] })],
    // A /resume into an older conversation whose SessionStart never landed keeps the `clear` of the session before it.
    ['Claude Code on a session the row never had, still saying the `clear` of the session it moved off', claude({ sessionId: 's0', source: 'clear', earlierSessionIds: ['s1', 's2'] })],
    ["Codex: a fresh agent's first thread, bound by its SessionStart `startup`", codex({ sessionId: 't1', source: 'startup' })],
    ['Codex /clear on a thread the agent never bound: SessionStart `clear`, no session before it', codex({ source: 'clear' })],
    // The same session reopened (restart, restore after a reboot, a move to another terminal host, a stopped agent
    // resumed) says `resume` too: what that session began as is no longer on the row.
    ['Claude Code /resume, --resume or --continue, or a restart, restore, move or resume of the same session', claude({ source: 'resume', earlierSessionIds: ['s1'] })],
    ['Claude Code compaction: SessionStart `compact` carries a summary of the earlier turns', claude({ source: 'compact', earlierSessionIds: ['s1'] })],
    ['Claude Code rolling a long conversation over to a new file, bound by discovery', claude({ source: 'claude-continuation', earlierSessionIds: ['s1'] })],
    // Claude's own contract names only /clear as a conversation with no history (engines/claude/hookContract.ts).
    ['Claude Code `startup`: a new process, which a restart starts when its resume failed', claude({ source: 'startup', earlierSessionIds: ['s1'] })],
    ["Claude Code `startup` as an agent's first session", claude({ sessionId: 's1', source: 'startup' })],
    // A resume whose SessionStart never landed is bound by its next UserPromptSubmit, which says no source: the row keeps
    // the `clear` of the session it moved off.
    ['Claude Code back on a session it moved off, the row still saying `clear`', claude({ sessionId: 's1', source: 'clear', earlierSessionIds: ['s2', 's1'] })],
    ['Codex /resume: SessionStart `resume`', codex({ source: 'resume', earlierSessionIds: ['t1'] })],
    ['Codex compaction: SessionStart `compact`', codex({ source: 'compact', earlierSessionIds: ['t1'] })],
    // Harness's Codex SessionStart matcher is `startup|resume|clear|compact` (engines/codex/hookContract.ts): a fork's
    // `fork` runs no hook, so a fork is bound by its first UserPromptSubmit and keeps the source of the thread before it.
    // /new and /clear leave the same row, so every Codex move off a thread is live-only.
    ['Codex fork (the grid move between a grid and its own login, `codex fork`), keeping the `startup` of the thread before it', codex({ source: 'startup', earlierSessionIds: ['t1'] })],
    ['Codex /new: SessionStart `startup` on a move off another thread', codex({ source: 'startup', earlierSessionIds: ['t1'] })],
    ['Codex /clear: SessionStart `clear` on a move off another thread', codex({ source: 'clear', earlierSessionIds: ['t1'] })],
    ['Codex fork bound by its first UserPromptSubmit on a new row: no source', codex({ sessionId: 'f1', source: null, forkedFrom: { agentId: 'agent-0', name: 'Example', sessionId: 't0' } })],
    ['a fork (agent_fork): its first session is its source\'s history, whatever source the engine gives it', codex({ sessionId: 'f1', source: 'startup', forkedFrom: { agentId: 'agent-0', name: 'Example', sessionId: 't0' } })],
    ["a fork's later /clear, as the agent began from another agent's turns", claude({ sessionId: 'f2', source: 'clear', earlierSessionIds: ['f1'], forkedFrom: { agentId: 'agent-0', name: 'Example', sessionId: 's0' } })],
    ['an existing conversation opened (agent_create resumeSessionId, Change agent), whatever source the engine gives it', codex({
      sessionId: 'x1', source: 'startup',
      externalResume: { token: '00000000-0000-4000-8000-000000000001', request: { sessionId: 'x1', engine: 'codex' }, takeOver: null, phase: 'admitted' },
    })],
    ['a resume on the engine\'s command line, bound by discovery', codex({ source: 'terminal-resume' })],
    ['a session found by the process repair', claude({ source: 'process-repair' })],
    ['no source at all (a session bound by a hook that said none)', claude({ source: null })],
    ['an engine this was not traced for', row({ engine: 'opencode', source: 'clear' })],
  ])('%s', (_path, agent) => {
    expect(laterSessionShown(agent)).toBe(false)
  })
})
