import type { QuotaStop } from '../quotaStop.js'

/**
 * The texts an agent ends its turn with when its account's quota stops it, and the texts that look like one and are
 * not, each with the stop it reads as and the dial's line for it (#5343). This spec, the devices' (Task 7) and #5326's
 * menu card read the same table, so a text is pinned once.
 *
 * Sources, never a real account's quota:
 * - #5343's case table (`row` names its row) and the Claude Code docs it cites: code.claude.com/docs/en/errors
 *   ("Usage limits": the session, weekly and model limits, the monthly and other spend limits, the team's shared budget, the
 *   unanswered usage-credits prompt) and docs/en/interactive-mode ("Keep working briefly past a usage limit").
 * - #5324's real capture: engines/claude/__fixtures__/usage-limit-menu-2.1.346-80x24.txt.
 * - Claude Code 2.1.346's own strings (`You've hit your limit`, `You've hit your fast limit`,
 *   `Fable 5 requires usage credits`), and the `claude -p` limit result the dial-skill evals replay
 *   (cli/evals/dial-skill/parse.spec.ts).
 * - What Claude Code 2.1.351 wrote in a Linux container for a made-up account (#5661): the rows at E. On macOS the same
 *   version writes `Dec 23 at 2:55am`.
 * - codex-rs protocol/src/error.rs format strings, as in Codex 0.172's binary and cli/evals/dial-skill/
 *   loginPass.real.spec.ts; the core spec's real rollout (core/cardText.spec.ts); openai/codex#12299.
 * The model name in the Codex model row is put into codex-rs's `usage limit for {}` format string here, not copied
 * from a real account's text.
 *
 * Times: every row is on a computer at UTC+7 (`offsetMin` 420). A is 2026-12-14T08:00Z (Mon 15:00 there),
 * B 2026-12-04T01:00Z, C 2026-12-14T03:00Z (Mon 10:00), D 2026-08-05T01:00Z, E 2026-12-18T03:00Z (Fri 10:00).
 */
export interface QuotaCase {
  engine: 'claude' | 'codex'
  /** The issue's row, or the leader's added text, that this case stands for. */
  row: string
  text: string
  now: number
  offsetMin: number
  stop: QuotaStop | null
  /** The dial's line for `stop`, on a 24-hour computer. */
  line?: string
}

export const AT_A = 1797235200000
export const AT_B = 1796346000000
export const AT_C = 1797217200000
export const AT_D = 1785891600000
export const AT_E = 1797562800000

/** The rows of #5343's case table, word for word as the fixtures name them. */
export const ISSUE_ROWS = [
  'Claude session limit',
  'Claude weekly limit',
  "Claude a model's own limit",
  'Claude out of usage credits',
  'Claude usage limit reached, wrapping up',
  'Claude StopFailure rate_limit without quota text',
  'Codex try again at a date',
  'Codex try again at a time',
  'Codex no time',
  'Codex usage limit for a model',
  'Codex selected model at capacity',
] as const

/** The texts the leader added to the table on 2026-12-14: any quota stop that leaves the agent waiting counts. */
export const ADDED_ROWS = [
  'Claude limit, no name',
  'Claude requires usage credits',
  'Claude model limit reached',
  'Claude monthly limit',
  'Claude spend limit',
  'Claude team budget',
  'Codex workspace out of credits',
  'Codex spend cap',
] as const

/** The row of a text that looks like a stop and is none, beyond the table's own "no" rows. */
export const NOT_A_STOP = 'Not a stop'

const claude = (row: string, text: string, stop: QuotaStop | null, line?: string, now = AT_A): QuotaCase =>
  ({ engine: 'claude', row, text, now, offsetMin: 420, stop, ...(line === undefined ? {} : { line }) })
const codex = (row: string, text: string, stop: QuotaStop | null, line?: string, now = AT_A): QuotaCase =>
  ({ engine: 'codex', row, text, now, offsetMin: 420, stop, ...(line === undefined ? {} : { line }) })

export const QUOTA_CASES: readonly QuotaCase[] = [
  // #5343's table and the docs' "You've hit your session limit".
  claude('Claude session limit', "You've hit your session limit · resets 3:45pm",
    { kind: 'session', resets: 1797237900000 }, 'Usage limit reached · Resets 15:45'),
  // Since Claude Code 2.1.312 the 5-hour window is named so (#5343's table).
  claude('Claude session limit', "You've hit your 5-hour limit · resets 3:45pm",
    { kind: 'session', resets: 1797237900000 }, 'Usage limit reached · Resets 15:45'),
  claude('Claude weekly limit', "You've hit your weekly limit · resets Mon 12:00am",
    { kind: 'weekly', resets: 1797786000000 }, 'Usage limit reached · Resets Mon 00:00'),
  // #5324's real capture.
  claude('Claude weekly limit', "You've hit your weekly limit · resets Dec 17 at 3:50pm (UTC)",
    { kind: 'weekly', resets: 1797522600000 }, 'Usage limit reached · Resets Thu 22:50'),
  // #5661: on Linux the date has a comma where macOS has `at`; some texts go on after the time.
  claude('Claude weekly limit', "You've hit your weekly limit · resets Dec 23, 2:56am (UTC)",
    { kind: 'weekly', resets: 1797994560000 }, 'Usage limit reached · Resets Wed 09:56', AT_E),
  claude("Claude a model's own limit", "You've hit your Opus limit · resets Dec 24, 2:57am (UTC)",
    { kind: 'model', limit: 'Opus', resets: 1798081020000 }, 'Opus limit reached · Resets Thu 09:57', AT_E),
  claude("Claude a model's own limit", "You've hit your Fable limit · resets Dec 23, 2:55am (UTC). Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.",
    { kind: 'model', limit: 'Fable', resets: 1797994500000 }, 'Fable limit reached · Resets Wed 09:55', AT_E),
  claude('Claude session limit', "You've hit your 5-hour limit · resets 5:01am (UTC) (error type rate_limit, HTTP 429, request id req_made_up, model sent to the API: claude-opus-5-5)",
    { kind: 'session', resets: 1797570060000 }, 'Usage limit reached · Resets 12:01', AT_E),
  claude('Claude monthly limit', "You've hit your monthly spend limit · raise it at https://claude.ai/settings/usage?from=cc_cli_limit_message · your 5-hour limit resets 4:58am (UTC)",
    { kind: 'monthly', resets: 1797569880000 }, 'Monthly limit reached · Resets 11:58', AT_E),
  claude('Claude session limit', "You've hit your session limit · resets 3pm (Europe/Paris)",
    { kind: 'session', resets: 1797256800000 }, 'Usage limit reached · Resets 21:00'),
  claude("Claude a model's own limit", "You've hit your Opus limit · resets 3:45pm",
    { kind: 'model', limit: 'Opus', resets: 1797237900000 }, 'Opus limit reached · Resets 15:45'),
  claude("Claude a model's own limit", "You've hit your Sonnet limit · resets 3:45pm",
    { kind: 'model', limit: 'Sonnet', resets: 1797237900000 }, 'Sonnet limit reached · Resets 15:45'),
  claude('Claude out of usage credits', "You're out of usage credits", { kind: 'credits' }, 'Out of credits'),
  // Claude Code 2.1.346's own string, with the curly apostrophe some texts carry.
  claude('Claude out of usage credits', 'You’re out of usage credits. /model to switch models.', { kind: 'credits' }, 'Out of credits'),
  // Not stuck yet: Claude finishes the step on the wrap-up allowance, and the stop that follows rings.
  claude('Claude usage limit reached, wrapping up', 'Usage limit reached · wrapping up', null),
  // Every 429, high load, and a helper request at an idle prompt (anthropics/claude-code#91419).
  claude('Claude StopFailure rate_limit without quota text', 'API Error: Rate limit reached', null),
  // A warning before the cap (the docs' "You've used 85% of your session limit").
  claude(NOT_A_STOP, "You've used 85% of your session limit · resets 3:45pm", null),
  // An agent's answer that quotes the sentence, as one working on this very feature would.
  claude(NOT_A_STOP, "As the dial says: You've hit your session limit · resets 3:45pm", null),

  // The plain limit: Claude Code 2.1.346's `You've hit your limit`, as `claude -p` ends with it (the dial-skill evals).
  claude('Claude limit, no name', "You've hit your limit · resets 6pm",
    { kind: 'usage', resets: 1797246000000 }, 'Usage limit reached · Resets 18:00'),
  // Fast mode's own limit falls back to standard speed (docs/en/fast-mode): the agent goes on, nothing to ring.
  claude(NOT_A_STOP, "You've hit your fast limit", null),
  // The docs' "The prompt to confirm went unanswered": the turn ends until the person answers or switches models.
  claude('Claude model limit reached',
    'Fable limit reached · continuing on Fable 5.1 uses usage credits, and the prompt to confirm went unanswered · nothing was sent · answer it where this session is running, or /model to change',
    { kind: 'model', limit: 'Fable' }, 'Fable limit reached'),
  claude('Claude requires usage credits',
    'Fable 5.1 now uses usage credits · the prompt to confirm went unanswered · nothing was sent · answer it where this session is running, or /model to change',
    { kind: 'credits' }, 'Out of credits'),
  claude('Claude requires usage credits', 'Claude stopped here because Fable 5.1 now requires usage credits.',
    { kind: 'credits' }, 'Out of credits'),
  // Claude Code 2.1.346's own string.
  claude('Claude requires usage credits', 'Fable 5 requires usage credits', { kind: 'credits' }, 'Out of credits'),
  // A context window, not a quota (the docs' "Prompt is too long").
  claude(NOT_A_STOP, 'Context limit reached · /compact or /clear to continue', null),
  // The line under the prompt while Claude Code waits for the reset (docs/en/interactive-mode): the stop before it rang.
  claude(NOT_A_STOP, 'Usage limit reached · limit resets 3:45pm', null),
  // The docs' "You've hit your monthly spend limit", each form it shows. The line says "monthly" only when the text
  // does: a limit that names no month is a spend limit.
  claude('Claude monthly limit', "You've hit your monthly spend limit · raise it at https://claude.ai/settings/usage?from=cc_cli_limit_message",
    { kind: 'monthly' }, 'Monthly limit reached'),
  claude('Claude spend limit', "You've hit your individual spend limit · ask your admin for a higher limit",
    { kind: 'spend-limit' }, 'Spend limit reached'),
  claude('Claude monthly limit', "You've hit your org's monthly spend limit · visit https://claude.ai/admin-settings/usage to raise it",
    { kind: 'monthly' }, 'Monthly limit reached'),
  claude('Claude monthly limit', "You've hit your channel's monthly spend limit · an org owner or channel manager can raise it in the channel's Claude settings",
    { kind: 'monthly' }, 'Monthly limit reached'),
  claude('Claude spend limit', "You've hit your individual usage limit", { kind: 'spend-limit' }, 'Spend limit reached'),
  claude('Claude team budget', "You've hit your team's shared budget · ask your admin to raise it at https://claude.ai/admin-settings/usage",
    { kind: 'team' }, 'Team budget reached'),

  // #5343's table; codex-rs error.rs.
  codex('Codex try again at a date', 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 4th, 2026 11:31 AM.',
    { kind: 'usage', resets: 1796358660000 }, 'Usage limit reached · Resets 11:31', AT_B),
  // The core spec's real rollout, with the straight apostrophe of an older Codex.
  codex('Codex try again at a date', "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Aug 5th, 2026 11:09 AM.",
    { kind: 'usage', resets: 1785902940000 }, 'Usage limit reached · Resets 11:09', AT_D),
  codex('Codex try again at a time', 'You’ve hit your usage limit. Try again at 1:36 PM.',
    { kind: 'usage', resets: 1797230160000 }, 'Usage limit reached · Resets 13:36', AT_C),
  codex('Codex no time', 'You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again later.',
    { kind: 'usage' }, 'Usage limit reached'),
  codex('Codex no time', 'You’ve hit your usage limit. To get more access now, send a request to your admin or try again later.',
    { kind: 'usage' }, 'Usage limit reached'),
  codex('Codex usage limit for a model', 'You’ve hit your usage limit for GPT-5.3-Codex-Spark. Switch to another model now, or try again at 1:36 PM.',
    { kind: 'model', limit: 'GPT-5.3-Codex-Spark', resets: 1797230160000 }, 'GPT-5.3-Codex-Spark limit reached · Resets 13:36', AT_C),
  codex('Codex selected model at capacity', 'Selected model is at capacity. Please try a different model.', null),
  // codex-rs error.rs, as in Codex 0.172's binary: a workspace's credits and its spend cap.
  codex('Codex workspace out of credits', 'Your workspace is out of credits. Add credits to continue.', { kind: 'credits' }, 'Out of credits'),
  codex('Codex workspace out of credits', 'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.',
    { kind: 'credits' }, 'Out of credits'),
  codex('Codex spend cap', 'You hit your spend cap set in your workspace. Increase your spend cap to continue.',
    { kind: 'spend' }, 'Spend cap reached'),
  codex('Codex spend cap', 'You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.',
    { kind: 'spend' }, 'Spend cap reached'),
]
