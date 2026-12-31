/**
 * Who wrote a prompt. An engine gives every prompt as its user's, whoever typed it: Harness types a teammate's message
 * into the same box as the person, and Claude Code submits its own. The person's words are what Chief learns from and
 * what closes a decision, so anything Harness or an engine marks as another's is never theirs. A prompt with no mark is
 * the person's, but for those that only its agent's own history tells: a schedule's (own/whose.ts), one that
 * comes again and again (again.ts), a program's `harness reply` (own/whose.ts), and a guest's who held control of
 * the agent (own/whose.ts).
 */
import { asSaid } from '../../agentClient/model.js'
import { personAsk } from '../../lib/sessionSearch/turns.js'

export interface Prompt {
  from: 'person' | 'other' | 'harness'
  text: string
  /** Not an agent's words either: a program, a hook, a schedule. The agent still waits for its answer. */
  program?: true
}

/** Another agent's words: `harness send` (messages/model.ts `header`, after the tab's note the first time), a first task
 *  and more work from the agent that started it (agentClient/commands.ts `agentOrigin`, messages/tell.ts), and Claude
 *  Code's own sessions and subagents (hook/notify.mjs `CROSS_SESSION`, sessionSearch/turns.ts `AGENT_WRITTEN`). */
const AGENT = [
  /^\[m[0-9a-z]{7} from /,
  /^\[from [^\n]{1,1000}, the (?:harness|agent) that started you(?:: more work)?\. It reads your answer itself\.\]/,
  /^\[Harness\] Agent Messages are on in /,
  /^Another \w+ session sent a message/,
  /^<(?:agent|cross-session|teammate)-message\b/,
  /^\[Subagent hand-back\]/,
  // What Chief decided for the person, by the mode they chose (chief/decide/auto.ts): it answers its agent, and is no word of theirs.
  /\n\nMy answer to "[^]{1,2000}", given for me by Chief\.\s*$/,
]
/** A program's: an engine's notices and hooks, what Harness types for a button the person pressed (Change agent, the dial's
 *  Clarify and its two questions, an account that is switched or stays), and what it tells an agent itself (of its browser, of the
 *  orchestrator's other agents). */
const PROGRAM = [
  /^<(?:task-notification|system-reminder|hook_prompt|codex_delegation|subagent_notification|environment_context|user_instructions|artifact-content-authored-by-others)\b/,
  /^\[(?:Cross-session|SYSTEM NOTIFICATION|Artifact comment)\b/,
  /^<<autonomous-loop/,
  /^Context handoff: you are taking over this project from /,
  /^Your dial notice below did not give me enough to decide\. /,
  /^Still on [^\n]{1,200}: [^\n]{1,200}\. Go on\.$/,
  // An account that was switched (accounts/switcher.ts): go on, and what became of its commands.
  /^Continue where you left off\. Use the same models as before, subagents too\.(?: |$)/,
  /^The switch stopped your background commands: /,
  /^Your background commands may have stopped with the switch; /,
  /^Status update: list this tab's open tasks, /,
  /^What needs me right now\? List only what waits on me /,
  /^Your browser is ready: run `/,
  /^Your person stopped your browser\.$/,
  /^\[Orchestrator update\]\n/,
]
/** What the Swarm typed into its agents until it was deleted (2026-11-13). A conversation from
 *  before that may still have it. */
const SWARM = /^(?:You are participating in a shared Super Tab conversation |In [^\n]{1,400} \(conversation [\w-]{8,}\)\.|In conversation [\da-f]{24}\.|A decision asked in this conversation (?:was|waited) |(?:You are now this project's [^\n]{1,80}\. )?Harness updated your (?:built-in )?swarm-|The project's instructions changed[.:][^\n]{0,600} Before your next step, read ")/
/** Lines Harness's readers make of what is no prompt (claude/normalize.ts `stopHookContinuation`, codex/normalizer.ts
 *  `goalTurn`), and an engine's own that a limit was lifted or a turn stopped. */
const NOTICE = [
  /^Continuing(?: goal)?(?:: |$)/,
  /^\[Request interrupted by user[^\]]*\]$/,
  /^Your claude\.ai usage limit has reset/,
]
/** A reply from the dial quotes the notice it answers after the person's words (cable/noticeReply.ts `quoted`). */
const DIAL_QUOTE = /\n\nMy reply to your dial notice [^\n]{1,80}, asked [^\n]{1,40}:\n> "[^\n]*"\s*$/

/** Null: it says nothing. */
export function authorOf(prompt: string): Prompt | null {
  const text = asSaid(prompt)
  if (!text) return null
  if (NOTICE.some((mark) => mark.test(text))) return { from: 'harness', text }
  if (AGENT.some((mark) => mark.test(text))) return { from: 'other', text }
  if ([...PROGRAM, SWARM].some((mark) => mark.test(text))) return { from: 'other', text, program: true }
  const words = personAsk(text).replace(DIAL_QUOTE, '').trim()
  return words ? { from: 'person', text: words } : null
}
