/**
 * The fourteen engines besides Claude Code and Codex, and the one worker their code runs in
 * (docs/design/2026-11-12-core-audit.md, section 3): plain data, which the core reads to route a session's reads
 * and which loads none of their code.
 */
import type { ProcessEngine } from './types.js'
import { AGY_WAIT_WATCH } from './agy/contract.js'

export const OTHER_ENGINES = ['opencode', 'cursor', 'kilo', 'devin', 'hermes', 'amp', 'agy', 'grok', 'copilot', 'commandcode', 'muse', 'pi', 'omp', 'openclaw'] as const satisfies readonly ProcessEngine[]
export type OtherEngine = (typeof OTHER_ENGINES)[number]
export function isOtherEngine(engine: string): engine is OtherEngine { return (OTHER_ENGINES as readonly string[]).includes(engine) }

/** Their worker: one process for all fourteen, on demand (harnessd/services.ts `SERVICE_HOSTS`). */
export const OTHER_ENGINES_SERVICE = 'engine-others'
/** These optional-reader failures are named states, shown by every existing agent view. */
export const OTHER_ENGINE_STATES = {
  unavailable: 'Live view is waiting for its engine reader. The terminal and Stop still work.',
  lost: 'Live view fell behind. Rebuilding from history; check its history for missed events.',
  rewritten: 'Transcript changed while its reader was unavailable. Rebuilding the live view; check its history for missed events.',
} as const

/** The engines that keep a conversation in a database rather than a transcript file: their history is read from it. */
export const STORE_ENGINES = ['opencode', 'kilo', 'hermes', 'devin', 'openclaw'] as const satisfies readonly OtherEngine[]
export function keepsStore(engine: string): boolean { return (STORE_ENGINES as readonly string[]).includes(engine) }

/**
 * How long a read of one of their conversations may take, in their worker and in the core waiting for it. Amp's history
 * is Amp's own export, a network call of about 1.5 s that its command gives up on at 20 s (engines/amp/threadExport.ts).
 * Every other read is of up to 64 MB of a transcript, or a whole conversation in a store, which may first wait 5 s for
 * the store's lock (lib/sqliteRead.ts), and then replayed: the core waited as long as one took while it read them
 * itself, so theirs get three times the five seconds Claude Code's and Codex's paged reads do.
 */
export function readWaitMs(engine: string, history: boolean): number { return engine === 'amp' && history ? 25_000 : 15_000 }

/** How much of a session's pane the core reads as it attaches, for the chips only its footer names: OpenCode's,
 *  Devin's and OpenClaw's model and effort exist nowhere else, and a fresh agent showed empty chips until the five-minute
 *  reconcile came round. */
export const PANE_AT_ATTACH: Partial<Record<OtherEngine, number>> = { cursor: 100, opencode: 100, grok: 60, agy: 60, devin: 60, openclaw: 60 }

/**
 * How an engine's Stop hook closes the turn its transcript alone would leave open, as data the core applies
 * (core/turns/turnHooks.ts) with what the engine's worker does to its parser (engines/others/streams.ts). Each drains
 * what is unread first, waits a grace for what the engine commits last, and closes only what is still open; or, for an
 * error, says why. The worker's close returns what the parser emits closing; when the worker does not answer, the core
 * closes the turn itself, so a Stop never leaves one open.
 */
export interface OtherStopRule {
  /** One identity for a turn: the engine's stream keeps one turn identity for the whole of a turn, so a read that shows
   *  another turn open in place of the one a Stop arrived with is a later turn, which that Stop leaves open
   *  (core/turns/turnHooks.ts, #6395). Each engine proves its answer against its own normalizer in
   *  engines/<engine>/turnIdentity.spec.ts. */
  oneTurnIdentity: boolean
  /** Read what the transcript has that the stream has not delivered yet, first and again after the grace. */
  drain?: true
  /** Wait the grace while the turn is still open, and look again: its last records land late. */
  grace?: true
  /** Close whether or not a turn is open: Cursor's close also ends its sub-agents, Grok's StopFailure its turn. */
  always?: true
  /** Only a Stop that reports an error closes anything (Grok's StopFailure). */
  onlyError?: true
  /** What an error says, before its close, which then aborts the turn. */
  error?: string
  /** What an error says when its close showed nothing at all. */
  errorIfSilent?: string
  /** The close says a plain turn end, not what the parser emits closing. */
  plainEnd?: true
  /** A Stop that says the engine still waits closes nothing and watches the pane instead (core/turns/waitBackstop.ts). */
  backstop?: WaitWatch
}

/**
 * How the core watches a turn whose engine said it still waits, for a final Stop that never comes, as the engine
 * declares it: the pane read every `everyMs`, every `slowEveryMs` once `slowAfterMs` went by. The turn stays open while
 * `runs` reads the pane, closes when `idle` reads it with nothing running, and closes when it reads neither for `limitMs`.
 */
export interface WaitWatch {
  idle: (capture: string) => boolean
  runs: (capture: string) => boolean
  /** How many rows of the pane's history to read with it. */
  lines: number
  everyMs: number
  slowAfterMs: number
  slowEveryMs: number
  limitMs: number
}

export const STOP_RULES: Partial<Record<OtherEngine, OtherStopRule>> = {
  // Cursor's Tasks are queued behind a drain (its worker waits for them first) and its sub-agents end with the turn. It
  // can fail a turn BEFORE it writes anything to the transcript: observed as a Stop hook with status=error 2.4s after
  // beforeSubmitPrompt, with no transcript file discovered and no rows to read. Its close then shows nothing, so nothing
  // reached the device and the tile sat on the previous recap forever: that is when the error is said.
  cursor: { oneTurnIdentity: true, drain: true, always: true, errorIfSilent: 'Cursor ended the turn with an error before producing any output' },
  // Command Code has no UserPromptSubmit and commits records per turn, so Stop is its authoritative close: drain the
  // transcript first (the natural close usually wins), then force-close what's left. Its turn is opened before its
  // transcript has it (PreToolUse, a paste), and the prompt line written at the end opens it again: another identity.
  commandcode: { oneTurnIdentity: false, drain: true, grace: true, plainEnd: true },
  // Devin: the same, except the un-read history is in SQLite, which its reader polls itself. Its rows only land once the
  // model round-trip commits, so the grace matters.
  devin: { oneTurnIdentity: true, grace: true, plainEnd: true },
  // Copilot's agentStop hook is the turn boundary: its own `assistant.turn_end` records mark model round-trips, several
  // per exchange.
  copilot: { oneTurnIdentity: true, drain: true, grace: true, error: 'Copilot ended the turn early' },
  // agy's Stop hook is the ONLY turn boundary it has. Nothing in the transcript says a turn ended: a backgrounded step is
  // written `status: RUNNING` and, the file being append-only, stays that way forever.
  agy: { oneTurnIdentity: true, drain: true, grace: true, error: 'agy ended the turn early', backstop: AGY_WAIT_WATCH },
  grok: { oneTurnIdentity: true, drain: true, always: true, onlyError: true, error: 'Grok ended the turn with an error' },
}
