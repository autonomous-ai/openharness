/**
 * `harness reply` to a harness in a pane (#1628; shape A of its design, #1873): more work for
 * an idle harness of the person's, from a program acting for them. The lamp hands a spoken request to Claude Code on
 * the person's computer, checks its answer, and when the check fails says so to the same conversation, as a person
 * would type it, instead of closing it and starting again with everything.
 *
 * A program is not an agent: `outsideCaller` (agentClient/model.ts) does not recognise it, and Harness reads it as the
 * person, as `harness reply` to a cloud harness already does. So this is the person's own reach, with three bounds of
 * its own: the person's switch (`programs-reply`, off by default; `agents-tell-agents` is about agents), only an idle
 * harness (one that waits on a question or a permission is the person's to answer, or any harness of the account's
 * with `harness keys`), and the mailbox (mailbox.ts), which types the words once the composer is free and never over a
 * person's draft. The bounds are `tell`'s: its length, its rate and its queue.
 *
 * Its messages are kept under the pseudo-tab `replied`, as `tell`'s are under `told`: no tab carries them.
 */
import { lineOf } from '../lib/knownLine.js'
import { MESSAGE_LINES } from './messageLines.js'
import { LIMITS } from './model.js'
import type { CodeLines } from './rpc.js'

/** The tab id a replied message is kept under. No desk tab has it: ids there are the backend's. */
export const REPLIED_TAB = 'replied'

/** Who a replied message is from, in the ledger's `Told` lines and the message's sender: the person, not a harness. */
export const PERSON_AGENT_ID = 'person'

/** Said when the person has not allowed it: the program asks them, and starts a new harness if they say no. */
export const REPLY_OFF_TEXT = lineOf(MESSAGE_LINES, 'REPLY_OFF')

/** A reply's refusal from another of the owner's computers, which sends its code alone: each code a reply's own line
 *  stands for, in that line (rpc.ts `lineByCode`), as `TELL_BY_CODE` is a tell's (#5378). */
export const REPLY_BY_CODE: CodeLines = {
  RATE_LIMITED: { kind: 'reply_rate_limited', count: LIMITS.perSender },
  TOO_LONG: { kind: 'too_long', count: LIMITS.text },
}

/** A refusal by its code, which a program reads, and its line's kind in `MESSAGE_LINES` (#5378). */
export interface ReplyRefusal { code: 'REPLY_OFF' | 'NOT_RUNNING' | 'NOT_IDLE'; kind: 'REPLY_OFF' | 'NOT_RUNNING' | 'not_idle_working' | 'NOT_IDLE' }

export interface ReplyCheck {
  /** The switch, as this machine keeps the account's experiments. */
  on: boolean
  /** Whether [agentId] is a live harness here. */
  live: boolean
  /** What it is doing, as this machine reads it (`core.agents.activity`). */
  activity: 'working' | 'idle' | 'unknown'
}

/** Why a program may not reply to a harness on this machine, or null. */
export function replyRefusal(check: ReplyCheck): ReplyRefusal | null {
  if (!check.on) return { code: 'REPLY_OFF', kind: 'REPLY_OFF' }
  if (!check.live) return { code: 'NOT_RUNNING', kind: 'NOT_RUNNING' }
  // Working, it would get the words at its next tool call, inside work the person did not ask to change. Unknown, it
  // may wait on a question or a permission, which the person answers, or any harness of the account with harness keys.
  if (check.activity !== 'idle') {
    return { code: 'NOT_IDLE', kind: check.activity === 'working' ? 'not_idle_working' : 'NOT_IDLE' }
  }
  return null
}
