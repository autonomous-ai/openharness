import type { NativeHookOptions } from '../kit/nativeLocations.js'
import type { Env } from '../../config/env.js'
import type { LiveEvent } from '../kit/events.js'
import type { LiveTurn } from './live.js'
import type { HookRunner } from '../kit/notifyHooks.js'
import type { RunningList } from '../kit/runningSubagents.js'

/** Only the session facts a hook needs; transport authentication and process binding stay in core. */
export interface HookSession {
  sessionId?: string | null
  transcriptPath?: string | null
}

export interface HookStop {
  sessionId: string
  status?: string
  /** A StopFailure's kind, as its engine's hook names it: Claude Code's `error`. */
  reason?: string
  firedAt?: number
  /** When the Stop reached the daemon, on its own clock (`Date.now()`). */
  arrivedAt?: number
  /** The identity of its session's turn open in its engine's stream as it reached the daemon; absent with none open, or
   *  none known. */
  arrivedTurn?: string
  /** The subagents and workflows that run as it stops; absent from a version that does not say. */
  running?: RunningList
}

/** Core supplies immutable observations and owns the event funnel. The kit's Stop rule decides what a Stop means. */
export interface HookTurnContext {
  turnState(sessionId: string): LiveTurn | undefined
  /** Atomically close only this observed turn; a rejected stale proposal emits nothing. */
  closeTurn(sessionId: string, identity: string): boolean
  latestPromptAt(sessionId: string): number | undefined
  drain(sessionId: string): Promise<void>
  noteEngineStopped(sessionId: string): void
  emit(sessionId: string, events: LiveEvent[]): void
  graceMs: number
  /** The turn whose end the transcript has read and core holds for its Stop. */
  heldEnd(sessionId: string): { identity?: string; openedAt?: number } | undefined
  /** A Stop came before its turn's end: the end of this open turn (its identity), or, when no turn of it was read yet,
   *  of the turn opened by the time the Stop ran (its `firedAt`), goes on as it is read, not held. A failed turn's
   *  ([failure]: its card's words) goes on aborted, after that card. */
  awaitEnd(sessionId: string, turn: string | number, failure?: string): void
  /** The held end goes to the funnel; a failed turn's ([failure]) aborted, after its card. False when none is held. */
  deliverHeldEnd(sessionId: string, failure?: string): boolean
  /** A failed turn the Stop closes itself: its card, which rings as failed (core/turns/funnel.ts), before its end. */
  announceTurnAborted(sessionId: string, message: string): void
  /** Subagents of the session run: a Stop leaves its turn open. */
  subagentsRun(sessionId: string): boolean
  /** The held end was read before an earlier hook of its turn: what the lead wrote since lands after this Stop. Or a
   *  subagent ended that the lead is yet to be told of: the prompt that wakes it does. */
  heldBeforeHook: boolean
}

export type HookAdmission = { accepted: true } | { accepted: false; reason: string }

/** A daemon setting that names a folder, such as `CODEX_HOME`. */
export type FolderSetting = { [K in keyof Env]: Env[K] extends string ? K : never }[keyof Env]

/**
 * Where an engine reads its hooks, and how Harness keeps its own block there. Declared data, applied by the
 * one kit installer (kit/hookSettings.ts) before spawn. Core authors the command
 * every block runs; unavailable configuration remains unchanged and holds launch.
 */
export interface HookSettings {
  /** The engine's home when core names none: a folder in the person's home, or a daemon setting. */
  home: { inHome: string } | { setting: FolderSetting }
  /** The settings file's name, in that home. */
  fileName: string
  /** One block of ours per event, in this order, with a matcher only where the engine honours one. */
  events: ReadonlyArray<{ event: string; matcher?: string; /** Seconds, where this event's own differs from `timeout`. */ timeout?: number }>
  /** Seconds the engine gives the hook. */
  timeout: number
  /**
   * Agent Messages' own block (kit/messagesHook.ts), apart from notify.mjs's: at this event the waiting messages
   * of the agent's pane become the model's context. One block, for every tool, in the person's settings beside
   * the others; absent for an engine with no such event.
   */
  inbox?: { event: string }
  /** Harness's agent commands and MCP tools, allowed in the engine's own permission rules (HarnessAllowance). */
  allow?: HarnessAllowance
  /** The command names this home as the engine's (`--codex-home`): a profile's sessions are in its own store. */
  commandNamesHome: boolean
  /**
   * What runs this engine's hooks on Windows (kit/notifyHooks.ts `HookRunner`), as its own source or docs say. Absent:
   * Harness installs no hooks for it there. Off Windows every engine's hooks run in a POSIX shell.
   */
  win32Runner?: HookRunner
  /**
   * When the block of ours already there needs no write. It is the only block of ours, and its command is
   * the current one: the command of its first notify.mjs hook (`first-ours`) or of its first hook (`first`).
   * Where `matcher` is set, its matcher is the declared one too.
   */
  upToDate: { command: 'first-ours' | 'first'; matcher: boolean }
  /**
   * The daemon's log lines, with {port} filled in, and {file} and {script} by their paths' hashes (lib/log.ts
   * `hashOf`): a path names the person's home. {file} also says when the file is outside the home (lib/log.ts `fileTag`),
   * which the end-to-end harness fails (e2e/harness/daemon.ts `hooksOutside`).
   */
  messages: {
    /** Nothing to write. */
    current: string
    /** After a write; `updated` instead when a block of ours ran another command. */
    installed: string
    updated?: string
    /** After either. */
    after: string
    /** Logged with the error when the write fails. */
    failed: string
    /** The lines for an unreadable file that is kept. */
    malformed?: readonly string[]
  }
  /**
   * Where the engine asks a person to review a hook before it first runs, Harness's own blocks recorded as
   * reviewed, the way the engine records the answer itself (kit/hookReview.ts).
   */
  reviewed?: HookReviewRecord
}

/**
 * The commands an agent runs to hand work to other agents and read it back (agentClient/commands.ts), each with the
 * MCP tool `harness mcp` runs it as (agentClient/mcp.ts TOOLS). Each needs Harness's daemon, so in Codex each one
 * asked to leave the sandbox: four questions for one hand-off (new, wait, show, close), or, in auto mode, a failed
 * sandboxed try first. `harness settings` is not one of them: it changes what agents may do, so it still asks.
 */
export const HARNESS_AGENT_TOOLS = {
  whoami: 'harness_whoami', ps: 'harness_list', search: 'harness_search', machines: 'harness_machines', show: 'harness_read', wait: 'harness_wait', new: 'harness_start', close: 'harness_close', send: 'harness_send',
  tell: 'harness_tell', accounts: 'harness_accounts', switch: 'harness_switch',
} as const
/** Agent commands that are a shell command only, never an MCP tool: `browser` drives the agent's own browser, and
 *  nothing of it is MCP (docs/superpowers/specs/2026-11-11-browser-from-chat-design.md). The agent starts and stops its
 *  own, but never one its person's Stop holds, and a command reaches only the browser of the pane it runs in: Harness
 *  decides, as for the other verbs.
 *  `keys` lets one harness unstick another's pane; an engine in a sandbox (Codex) cannot reach the daemon without it,
 *  and what it may press, and who may, is Harness's to decide: any harness of the account into another, checked by
 *  the target computer, from the key list (never C-c), and never into another account's. */
export const HARNESS_SHELL_VERBS = ['browser', 'keys'] as const
export type HarnessAgentVerb = keyof typeof HARNESS_AGENT_TOOLS | (typeof HARNESS_SHELL_VERBS)[number]
export const HARNESS_AGENT_VERBS: HarnessAgentVerb[] =
  [...(Object.keys(HARNESS_AGENT_TOOLS) as HarnessAgentVerb[]), ...HARNESS_SHELL_VERBS]
/** Agent commands of more than one word, each allowed as exactly its words and never its first word alone. An agent
 *  that needs the person rings the dial with `harness device notify`; `harness device claude enable` and the rest of
 *  `device` change what the person's engines load, so they still ask (docs/plans/2026-11-16-dial-agent-notify-design.md). */
export const HARNESS_AGENT_COMMANDS = [['device', 'notify']] as const

/**
 * Harness's agent commands (HARNESS_AGENT_VERBS) and its MCP tools allowed in the engine's own permission rules, so
 * an agent hands work to another without a permission question and without a sandboxed attempt that cannot reach
 * the daemon. What each may do is Harness's to decide, and it does: the person's switch for agents starting agents,
 * the rule that an agent gives work to and closes only what it started, the spawn limits, and Agent Messages per tab
 * (the owner, 2026-10-12: "no asking. just do. the best ux."). It began with `harness send` alone: three agents on
 * two machines, 2026-10-11, one's replies to the lead sat in a local file for hours because Claude Code's permission
 * check refused the command that would have carried them.
 *
 * Either rules added to a list in the settings file (`list`, the person's other rules kept), or a rules file of the
 * engine's that Harness owns whole (`fileName`, in the settings' home). In a list, a verb's or a command's rules of one kind (`Bash`, `mcp`)
 * are added together or not at all: not where the person's own lists named in `unless` (deny, ask) hold a rule for the
 * same command in any spelling, or a broader one (`Bash(harness:*)`). A deny for `harness close` was otherwise met by
 * an allow for `~/.local/bin/harness close`, which the engine does not count as the same (the review of #1232). A
 * rule the person deletes from the list comes back at the next start; a deny or ask rule keeps it out.
 *
 * A rule may name `{launcher}` (the `harness` in `~/.local/bin`, on Windows `harness.exe` in
 * `%USERPROFILE%\.harness\bin`), `{node}` and `{cli}` (the managed Node and the CLI's bundle), filled in with this
 * computer's paths as it is installed: an agent runs `harness` by its full path too, where a rule for the bare name
 * does not apply. A Codex lead sent that way, so each send asked to leave the sandbox (2026-10-12). `{verb}` and
 * `{tool}` make the rule once for each agent verb, naming it or its MCP tool (a rule naming `{tool}` only for a verb
 * that has one); `{verbs}` names every verb as one list. `{command}` and `{words}` make the rule once for each of
 * HARNESS_AGENT_COMMANDS, naming its words as one command or as the items of a list.
 */
export type HarnessAllowance =
  | { list: readonly [string, string]; unless?: readonly string[]; rules: readonly string[] }
  | { fileName: string; rules: readonly string[] }

/**
 * An engine's record of hooks a person reviewed: in its config file in the same home, a table per hook keyed
 * `<path of the settings file>:<event>:<block>:<hook>`, holding the hash the engine computes of that hook
 * (Codex 0.162 `hooks.state`, `trusted_hash`). A hook whose hash differs from the recorded one is asked about again.
 */
export interface HookReviewRecord {
  /** The engine's config file's name, in the settings' home. */
  fileName: string
  /** The engine's own home, in the person's. A home a setting names is keyed by its real path; this one, with none set, as
   *  it is spelled, links and all (codex-rs utils/home-dir `find_codex_home`; #6488). */
  defaultHome: string
  /** The TOML table the records are sub-tables of. */
  table: string
  /** The field of a record that holds the hash. */
  key: string
  /** The engine's name for each declared event, in keys and in the hash. */
  events: Readonly<Record<string, string>>
  /** The events whose matcher is part of the hash; the engine ignores the others'. */
  matcherEvents: readonly string[]
  /** The timeout, in seconds, the engine assumes for a hook that names none. */
  defaultTimeout: number
  /** The daemon's log lines, with {config} filled in. */
  messages: { recorded: string; skipped: string }
}

/** A session another session delegated to, told apart by its transcript's first record. */
export interface HookChildRule {
  /** The first record's `type`. */
  type: string
  /** The field, from that record, whose presence (anything but null) marks a child. Every step before it is an object. */
  child: readonly string[]
  /** Why its hooks are refused, in the hook server's answer and log. */
  reason: string
}

/** Where an engine's subagents write, under the folder named for their session's transcript: `<folder>/<prefix><id>.jsonl`,
 *  and a workflow's agents in `<folder>/<runs>/<run>/`. */
export interface SubagentFiles { folder: string; runs: string; prefix: string }

/** An engine's hooks, declared. Core evaluates every part of it in line: hooks bind sessions and close turns. */
export interface HookContract {
  settings: HookSettings
  /** Refuse a delegated session's hooks before any of them is credited to the pane it runs in. */
  children?: HookChildRule
  /** A session's transcript is named `<sessionId><suffix>` (kit/hookRules.ts `knownTranscript`). */
  sessionFile?: { suffix: string }
  /** The engine's Stop and StopFailure hooks close its turns (kit/stopHook.ts). */
  stopClosesTurns?: boolean
  /** Its subagent hooks name subagents with transcripts of their own (kit/runningSubagents.ts). */
  subagentFiles?: SubagentFiles
  /**
   * The hook, and its `source`, the engine sends for a conversation that starts with no history. A rebind on it replays
   * the new transcript's first turn live (lib/firstTurnReplay.ts); any other rebind (a resume, a fork) carries history.
   */
  newConversation?: { event: string; sources: readonly string[] }
}

/** What core calls, composed from an engine's contract and the kit's mechanics (engines/hooks.ts). */
export interface EngineHooks {
  install(port: number, options?: NativeHookOptions): Promise<boolean>
  installIn(port: number, home: string, options?: NativeHookOptions): Promise<boolean>
  transcriptFor?(body: HookSession, agent: HookSession | undefined): string | undefined
  admit?(body: HookSession): HookAdmission
  onStop?(context: HookTurnContext, body: HookStop): void | Promise<void>
  /** When any of these subagents of the session last wrote to its transcript. */
  subagentsWroteAt?(transcriptPath: string, ids: string[]): Promise<number | undefined>
}
