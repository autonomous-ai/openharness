/** The dial's usage counts: fixed names only, never an id, serial, account, title, path or text
 * (docs/plans/2026-11-23-dial-usage-counts-design.md). No import, so the backend's copy is the same bytes;
 * the core's process never loads it. */

/** ENGINES of engines/types.ts, then `other`. */
export const DIAL_USAGE_ENGINES = ['claude', 'codex', 'cursor', 'opencode', 'pi', 'omp', 'hermes',
  'commandcode', 'devin', 'muse', 'amp', 'kilo', 'grok', 'agy', 'copilot', 'openclaw', 'terminal', 'other'] as const
/** The dial's hosts (APP_IDS of cable/hosts/hostDetect.ts): `-` read as `_`, the unknown app (`terminal`) as `other`. */
export const DIAL_USAGE_HOSTS = ['harness', 'orca', 'herdr', 'rex', 'zellij', 'tmux', 'kitty', 'wezterm', 'iterm',
  'terminal_app', 'ghostty', 'cmux', 'cterm', 'vscode', 'cursor', 'warp', 'claude', 'codex', 'opencode', 'other'] as const
/** What is behind the Other page, by fixed name only: a product, or how the agent was started where no app is known. A raw
 *  bundle id or TERM_PROGRAM stops at `unlisted`. vscode_fork: an editor's extension tab, the editor on no list. program:
 *  another program ran the agent. codex_no_client: Codex's daemon ran it, its terminal not found. background: it has no
 *  terminal. terminal_unnamed: a terminal that names no app. */
export const DIAL_OTHER_APPS = ['zed', 'alacritty', 'hyper', 'tabby', 'jetbrains', 'rio', 'wave', 'nova', 'windsurf',
  'windows_terminal', 'vscode_fork', 'program', 'ssh', 'codex_no_client', 'background', 'terminal_unnamed',
  'unlisted', 'unknown'] as const
/** How the dial shows a hooked agent, best first. */
export const DIAL_RECOGNITION = ['placed', 'held', 'other', 'not_shown'] as const
/** queued: sent to an agent at work or waiting on the person, whose turn did not start within 10 s; it holds or steers
 * the words in. */
export const DIAL_VOICE_OUTCOMES = ['delivered', 'queued', 'failed', 'held', 'cancelled'] as const
/** The empty voice by cause: no_audio (none came), too_long (past the cap), too_short (under a second, with no speech in
 * it), silent (a second or longer, with no speech in it), speech_no_words (it held speech, and there were still no words
 * after the second try, where one is made). A CLI that does not send those three (#6372) sends the older check's two, by
 * the dial's own voice gate: no_speech (it heard none) and no_words (it heard speech the transcript has no word of). The
 * checks differ, so old and new are never added up as one cause. */
export const DIAL_VOICE_FAILURES = ['no_speech', 'no_audio', 'too_long', 'no_words', 'too_short', 'silent',
  'speech_no_words', 'transcribe_failed', 'route_failed', 'no_agent', 'window_busy', 'refused', 'send_failed', 'no_turn',
  'unlisted'] as const
export const DIAL_OPEN_FAILURES = ['not_opened', 'desktop_not_started', 'desktop_no_window', 'unknown_agent',
  'unlisted'] as const
export const DIAL_FIRST_AGENT_BUCKETS = ['under_1m', '1m_to_3m', '3m_to_10m', 'over_10m', 'none_1h'] as const
export const DIAL_WAIT_BUCKETS = ['under_30s', '30s_to_2m', '2m_to_10m', 'over_10m'] as const
/** What a computer got from the dial, not only its use (cable/dialUsage.ts): a ring answered within 2 or 10 min, anywhere;
 * the same with the agent's app not in front at the ring; a turn end the dial announced with its app not in front, then
 * the person's next prompt within 10 min. Cumulative: within 2 min counts in 10 min too. */
export const DIAL_VALUE_COUNTS = ['ring_answered_2m', 'ring_answered_10m', 'ring_away_answered_2m', 'ring_away_answered_10m',
  'done_away_prompted_10m'] as const
/** The engines whose skills folders can hold Harness's dial skill (docs/plans/2026-11-26-dial-skill-usage-design.md). */
export const DIAL_SKILL_ENGINES = ['claude', 'codex'] as const
/** A notice's engine as its command named it; none named is `other`. */
export const DIAL_NOTICE_ENGINES = ['claude', 'codex', 'other'] as const
/** The devices' answers to a notice (NoticeResult of lib/dialNotice.ts), ` ` read as `_`. */
export const DIAL_NOTICE_RESULTS = ['shown', 'no_dial', 'limited'] as const
/** A notice's kind (NoticeKind of lib/dialNotice.ts). */
export const DIAL_NOTICE_KINDS = ['proceeding', 'waiting', 'plain'] as const
/** How many waiting and plain cards an agent held open at once: 1, 2 to 3, 4 and up (an agent's limit is 10, which
 *  a move of restored cards can pass). Counted once a day in each bucket an agent reaches, so its day's peak is the
 *  highest it counted in (docs/plans/2026-12-08-dial-needs-list-design.md). */
export const DIAL_NOTICE_OPEN_BUCKETS = ['1', '2_3', '4_10'] as const
/** The kinds of agent a waiting card is counted by (docs/plans/2026-12-01-waiting-answered-counts-design.md): those whose
 * person's prompt the devices hear, then those in a Harness pane, where Harness cannot tell who wrote a prompt, and a
 * caller that names no engine or session. */
export const DIAL_WAITING_HEARD = ['claude', 'codex'] as const
export const DIAL_WAITING_UNHEARD = ['claude_pane', 'codex_pane', 'other'] as const
export const DIAL_WAITING_AGENTS = [...DIAL_WAITING_HEARD, ...DIAL_WAITING_UNHEARD] as const
/** Those whose waiting card Clarify can end with no answer: Clarify is Claude Code's alone
 * (docs/plans/2026-12-02-notice-long-design.md, D3). */
export const DIAL_WAITING_CLARIFIED = ['claude'] as const
/** From a waiting card's showing to its agent's close. */
export const DIAL_WAITING_TIMES = ['under_30s', '30s_to_2m', '2m_to_10m', '10m_to_1h', 'over_1h'] as const
/** Counted by older CLIs alone: the backend's report route takes them; this CLI sends none, no review reads one. */
export const DIAL_RETIRED_METRICS = ['dial_notice_answered_10m', 'dial_notice_present_answered_10m',
  'dial_stop_claude_no_nudge_present', 'dial_stop_codex_no_nudge_present', 'dial_notice_present',
  'dial_notice_present_roused'] as const
/** What a setup pass left a served Codex home's plugin in (docs/plans/2026-12-07-codex-plugin-daemon-design.md). */
export const DIAL_CODEX_PLUGIN_STATES = ['on_trusted', 'too_old', 'no_codex', 'own_marketplace', 'update_waiting',
  'not_trusted', 'absent', 'failed'] as const
/** Codex's version as a setup pass last read it, against the CLI's MIN_CODEX and NEWEST_VERIFIED_CODEX
 *  (devices/codexPlugin.ts, docs/plans/2026-12-07-codex-0174-hook-trust-design.md): no name moves with them. */
export const DIAL_CODEX_VERSIONS = ['below_min', 'known', 'newer', 'unknown'] as const
/** Why an ask the devices answered no got no nudge: the first that held, in the answer's own order (services/devices.ts
 *  nudged). */
export const DIAL_NO_NUDGE_REASONS = ['no_dial', 'rang', 'clarify', 'cooldown'] as const
/** The rows of a dial's Needs you list (NeedRow of cable/needs.ts): `card` an agent's notice, `wait` an outside agent's
 *  prompt waiting on the person, `pane` a question in a Harness pane (docs/plans/2026-12-11-pro-needs-ignore-design.md). */
export const DIAL_NEEDS_ROW_KINDS = ['card', 'wait', 'pane'] as const
/** The dialogs an engine waits on the person in (PersonDialog of engines/facets/screen.ts), counted when a dial row
 *  rings for one, by its kind alone (#5479, docs/plans/2026-12-15-dialog-needs-you-design.md; Claude Code's own screens
 *  from bypass on, #5622, docs/plans/2026-12-17-claude-waiting-screens-design.md). */
export const DIAL_NEEDS_DIALOG_KINDS = ['account', 'trust', 'sign_in', 'update', 'model', 'bypass', 'api_key',
  'org_settings', 'held_message', 'mcp_input', 'resume', 'credits', 'auto_mode', 'renderer', 'scrolled', 'cut', 'draft',
  // Codex's own screens that wait on the person (#5623).
  'daemon', 'sandbox', 'verify',
  // Codex's safety stops (#5653).
  'safety',
  // Codex's refusals of the conversation it was asked to open (#5900).
  'open_elsewhere', 'other_account'] as const
/** What ended an outside agent's wait on a prompt its own hook told of, in the devices' 3 s check: its approved shell
 *  command's process started, or its transcript grew past the prompt
 *  (docs/plans/2026-12-16-card-closes-on-terminal-answer-design.md). */
export const DIAL_WAIT_CLEARED = ['process', 'transcript'] as const
/** Where an engine stopped mid-turn with no end: in a Harness pane, or outside one
 *  (docs/plans/2026-12-16-turn-without-end-design.md). */
export const DIAL_STOPPED_WHERE = ['pane', 'outside'] as const
export type DialStoppedWhere = typeof DIAL_STOPPED_WHERE[number]
/** The questions an agent asks the person in its pane that ring a dial row of their own, counted by kind alone: `queued`
 *  a question an agent queued while it works (#5520, docs/plans/2026-12-16-codex-queued-question-design.md). A list, so
 *  a later kind is one entry. */
export const DIAL_NEEDS_QUESTION_KINDS = ['queued'] as const
export type DialCodexPluginState = typeof DIAL_CODEX_PLUGIN_STATES[number]
export type DialCodexVersion = typeof DIAL_CODEX_VERSIONS[number]
export type DialNoNudge = typeof DIAL_NO_NUDGE_REASONS[number]
export type DialNeedsRowKind = typeof DIAL_NEEDS_ROW_KINDS[number]
export type DialNeedsDialogKind = typeof DIAL_NEEDS_DIALOG_KINDS[number]
/** Where a wait or a failed turn the devices rang came from, and a failed turn's cause
 *  (docs/plans/2026-12-16-passing-states-capacity-design.md): a wait rings from these three alone. `rollout`, an outside
 *  Codex's failed turn its rollout told, is Part 2's. */
export const DIAL_RING_WAIT_SOURCES = ['harness', 'hook', 'remote'] as const
export const DIAL_RING_FAILED_SOURCES = ['harness', 'hook', 'herdr_core', 'listing', 'remote', 'rollout'] as const
export const DIAL_RING_FAILED_KINDS = ['quota', 'capacity', 'other'] as const
export type DialRingWaitSource = typeof DIAL_RING_WAIT_SOURCES[number]
export type DialRingFailedSource = typeof DIAL_RING_FAILED_SOURCES[number]
export type DialRingFailedKind = typeof DIAL_RING_FAILED_KINDS[number]
export type DialWaitCleared = typeof DIAL_WAIT_CLEARED[number]
export type DialNeedsQuestionKind = typeof DIAL_NEEDS_QUESTION_KINDS[number]
/** The kinds of a linked computer's own Needs you rows as they cross to the account's dial host, counted by kind alone
 *  (#5683, docs/plans/2026-12-18-remote-needs-rows-design.md). */
export const DIAL_REMOTE_ROW_KINDS = ['wait', 'question', 'dialog', 'menu', 'quota', 'stopped'] as const
export type DialRemoteRowKind = typeof DIAL_REMOTE_ROW_KINDS[number]

/** A dial's day kept by account (#6375): one row for an account, a computer and a UTC day, in names of its own, beside the
 *  totals above, which stay. Same rules: fixed names and numbers, never an address, serial, title, path or text. */
export const ACCOUNT_DIAL_BOARDS = ['round', 'pro', 'max', 'other'] as const
/** 1 or absent, never a sum. */
export const ACCOUNT_DIAL_FLAGS = ['connected', 'used'] as const
/** A voice message's length: under 5 s, 5 to 20 s, longer. */
export const ACCOUNT_VOICE_LENGTHS = ['short', 'middle', 'long'] as const
/** The language set on the dial for the messages it delivered, never one heard in the words: VOICE_LANGS of lib/deepgram.ts, any
 *  other code, and none told. */
export const ACCOUNT_VOICE_LANGS = ['en', 'vi', 'es', 'fr', 'ja', 'it', 'de', 'other', 'unknown'] as const
/** Why a dial disconnected (#6454), known once it is back: it crashed, the computer slept, it lost power, it restarted for another
 *  reason, or it kept running and the link was lost. At most one for each of `disconnects`: what is left of those has no cause
 *  known, and every disconnect an older CLI counted is among them. */
export const ACCOUNT_DISCONNECT_CAUSES = ['crash', 'sleep', 'power', 'restart', 'link'] as const
export const ACCOUNT_DIAL_BUTTONS = ['reply', 'clarify', 'dismiss', 'allow', 'deny'] as const
/** What is counted for each dial. Each number only grows within its day. */
export const ACCOUNT_DIAL_COUNTS = [
  ...ACCOUNT_DIAL_FLAGS, 'disconnects',
  ...ACCOUNT_DISCONNECT_CAUSES.map(c => `disconnected_${c}` as const),
  ...DIAL_VOICE_OUTCOMES.map(o => `voice_${o}` as const),
  ...DIAL_VOICE_FAILURES.map(f => `voice_failed_${f}` as const),
  ...ACCOUNT_VOICE_LENGTHS.map(l => `voice_${l}` as const),
  ...ACCOUNT_VOICE_LANGS.map(l => `voice_lang_${l}` as const),
  'rings',
  ...DIAL_WAIT_BUCKETS.map(b => `answered_dial_${b}` as const),
  ...DIAL_WAIT_BUCKETS.map(b => `answered_elsewhere_${b}` as const),
  'answered_none',
  ...ACCOUNT_DIAL_BUTTONS.map(b => `press_${b}` as const),
  'open_ok', 'open_failed',
] as const
/** The computer's turns that day as a range, sent and kept as its place in this list: 0, 1 to 9, 10 to 49, 50 or more. */
export const ACCOUNT_TURN_RANGES = ['none', '1_9', '10_49', '50_up'] as const
export const ACCOUNT_USAGE_DIALS_MAX = 4
/** Pairs of an engine and an app a row keeps. */
export const ACCOUNT_USAGE_PAIRS_MAX = 40
/** A day is taken until it is this old, so a computer that was away loses nothing. */
export const ACCOUNT_USAGE_DAYS = 14
export type AccountVoiceLang = typeof ACCOUNT_VOICE_LANGS[number]
export type AccountDialBoard = typeof ACCOUNT_DIAL_BOARDS[number]
export type AccountDialCount = typeof ACCOUNT_DIAL_COUNTS[number]
/** One dial's part of a day, under an id the computer made up for this account, 16 hex digits. */
export interface AccountDialDay {
  board: AccountDialBoard
  firmware: string
  /** The computer had this dial before the account's start day, so its first day here is not its first ever. */
  earlier?: true
  counts: Partial<Record<AccountDialCount, number>>
}
export interface AccountUsageDay {
  day: string
  system: 'macos' | 'linux' | 'windows' | 'other'
  cli: string
  turns: number
  dials: Record<string, AccountDialDay>
  /** How many agents of each engine ran in each app: the agents by engine, and by app, are its sums. */
  agents: Partial<Record<DialUsageEngine, Partial<Record<DialUsageHost, number>>>>
  /** What is behind the agents in `other`, of every engine. None from a CLI older than it. */
  others?: Partial<Record<DialOtherApp, number>>
}

/** Written by the devices, read by the gateway: each account's days, under this computer's record id for that account. */
export const ACCOUNT_USAGE_FILE = 'account-usage.json'
export const ACCOUNT_USAGE_FILE_VERSION = 1
export const ACCOUNT_USAGE_FILE_MAX_BYTES = 512 * 1024
export const ACCOUNT_USAGE_ACCOUNTS_MAX = 3
/** `{ version, machineId, startDay }`, written by the gateway while the backend takes days by account, and deleted before
 *  the counts are: without it, for another record or before its day, the devices count nothing by account. */
export const ACCOUNT_USAGE_CHOICE_FILE = 'account-usage-choice.json'
/** In the file `turns` is a number, held at the last range's start: the gateway sends its place in the ranges. */
export const ACCOUNT_TURNS_MAX = 50

export const DIAL_USAGE_FILE = 'dial-usage.json'
export const DIAL_USAGE_FILE_VERSION = 1
export const DIAL_USAGE_DAYS = 35
export const DIAL_USAGE_FILE_MAX_BYTES = 128 * 1024
export const DIAL_USAGE_MAX_COUNT = 100_000
export const DIAL_USAGE_AGENTS_MAX = 16
/** Decision 4: only the devices' upload sends it, so the backend counts the dial's voice apart. One fixed value, never
 * an id; anything else is the rest. */
export const DIAL_VOICE_SURFACE_HEADER = 'x-harness-voice-surface'
export const DIAL_VOICE_SURFACE = 'dial'

export type DialUsageEngine = typeof DIAL_USAGE_ENGINES[number]
export type DialUsageHost = typeof DIAL_USAGE_HOSTS[number]
export type DialOtherApp = typeof DIAL_OTHER_APPS[number]
export type DialRecognition = typeof DIAL_RECOGNITION[number]
export type DialVoiceFailure = typeof DIAL_VOICE_FAILURES[number]
export type DialOpenFailure = typeof DIAL_OPEN_FAILURES[number]
export type DialValueCount = typeof DIAL_VALUE_COUNTS[number]
export type DialSkillEngine = typeof DIAL_SKILL_ENGINES[number]
export type DialWaitingAgent = typeof DIAL_WAITING_AGENTS[number]
export type DialWaitingTime = typeof DIAL_WAITING_TIMES[number]
export type DialRetiredMetric = typeof DIAL_RETIRED_METRICS[number]

/** What the devices count; the gateway sends them as they come. */
export const DIAL_DEVICE_METRICS = [
  'dial_connected_installation_days', 'dial_used_installation_days', 'dial_first_use_installations',
  ...DIAL_FIRST_AGENT_BUCKETS.flatMap(b => [`dial_first_agent_first_${b}_installations`,
    `dial_first_agent_day_${b}_installations`] as const),
  ...DIAL_USAGE_ENGINES.flatMap(e => [`dial_engine_${e}_installation_days`, `dial_engine_${e}_agents`] as const),
  ...DIAL_USAGE_HOSTS.flatMap(h => [`dial_host_${h}_installation_days`, `dial_host_${h}_agents`] as const),
  ...DIAL_USAGE_ENGINES.flatMap(e => [`dial_hooked_${e}_installation_days`,
    ...DIAL_RECOGNITION.map(r => `dial_hooked_${e}_${r}` as const)] as const),
  ...DIAL_OTHER_APPS.flatMap(a => [`dial_other_app_${a}_installation_days`, `dial_other_app_${a}_agents`] as const),
  'dial_voice_installation_days',
  ...DIAL_VOICE_OUTCOMES.map(o => `dial_voice_${o}` as const),
  ...DIAL_VOICE_FAILURES.map(f => `dial_voice_failed_${f}` as const),
  ...DIAL_USAGE_HOSTS.flatMap(h => [`dial_voice_host_${h}_installation_days`,
    ...DIAL_VOICE_OUTCOMES.map(o => `dial_voice_host_${h}_${o}` as const)] as const),
  'dial_voice_redirected_30s', 'dial_voice_interrupted_10s',
  ...DIAL_USAGE_HOSTS.flatMap(h => [`dial_voice_host_${h}_redirected_30s`,
    `dial_voice_host_${h}_interrupted_10s`] as const),
  'dial_open_installation_days', 'dial_open_ok', 'dial_open_failed',
  // A tap on a card of an agent no list holds, which nothing opens and is no failed open (#6459).
  'dial_open_unlisted',
  ...DIAL_OPEN_FAILURES.map(f => `dial_open_failed_${f}` as const),
  ...DIAL_USAGE_HOSTS.flatMap(h => [`dial_open_host_${h}_installation_days`, `dial_open_host_${h}_ok`,
    `dial_open_host_${h}_failed`] as const),
  'dial_value_installation_days',
  ...DIAL_VALUE_COUNTS.flatMap(v => [`dial_value_${v}_installation_days`, `dial_value_${v}`] as const),
  ...DIAL_SKILL_ENGINES.map(e => `dial_skill_${e}_installation_days` as const),
  'dial_notice_installation_days',
  ...DIAL_NOTICE_ENGINES.map(e => `dial_notice_${e}` as const),
  ...DIAL_NOTICE_ENGINES.map(e => `dial_notice_${e}_installation_days` as const),
  ...DIAL_NOTICE_RESULTS.map(r => `dial_notice_${r}` as const),
  ...DIAL_NOTICE_KINDS.map(k => `dial_notice_${k}` as const),
  // The open cards an agent keeps (docs/plans/2026-12-08-dial-needs-list-design.md, "Measures"): the reminders of them
  // at its stops, the cards it closed and rang in the turn after one, each agent once a day in each open bucket it
  // reached, and the cards refused at a full limit.
  'dial_notice_reminded', 'dial_notice_reminder_closed', 'dial_notice_reminder_rang',
  ...DIAL_NOTICE_OPEN_BUCKETS.map(b => `dial_notice_open_max_${b}` as const),
  'dial_notice_limited_full',
  // Each waiting card by its kind of agent: shown on its day, and on the day it ended what it became.
  ...DIAL_WAITING_AGENTS.flatMap(a => [`dial_notice_waiting_${a}_installation_days`, `dial_notice_waiting_${a}_shown`,
    ...DIAL_WAITING_TIMES.map(t => `dial_notice_waiting_${a}_answered_${t}` as const)] as const),
  ...DIAL_WAITING_HEARD.flatMap(a => [`dial_notice_waiting_${a}_unprompted`, `dial_notice_waiting_${a}_maybe`,
    `dial_notice_waiting_${a}_none`] as const),
  ...DIAL_WAITING_UNHEARD.map(a => `dial_notice_waiting_${a}_unknown` as const),
  ...DIAL_WAITING_CLARIFIED.map(a => `dial_notice_waiting_${a}_clarified` as const),
  // Each Needs you row a dial's ✕ cleared, by its kind alone (docs/plans/2026-12-11-pro-needs-ignore-design.md, "Measures").
  ...DIAL_NEEDS_ROW_KINDS.map(k => `dial_needs_ignored_${k}` as const),
  // Each Needs you row for a dialog that rang a dial, by the dialog's kind alone
  // (docs/plans/2026-12-15-dialog-needs-you-design.md, "Measure").
  ...DIAL_NEEDS_DIALOG_KINDS.map(k => `dial_needs_dialog_${k}` as const),
  // A linked computer's rows (docs/plans/2026-12-18-remote-needs-rows-design.md, "Measures and logs"): on the dial host,
  // each row shown, rung and closed, by its kind; on the agent's computer, each new or changed row card in a post by its
  // kind, and each post no host took.
  ...DIAL_REMOTE_ROW_KINDS.flatMap(k => [`dial_remote_row_${k}_shown`, `dial_remote_row_${k}_rang`,
    `dial_remote_row_${k}_closed`] as const),
  ...DIAL_REMOTE_ROW_KINDS.map(k => `dial_row_post_${k}` as const), 'dial_row_post_failed',
  // Each outside wait the devices' 3 s check ended, by what ended it alone
  // (docs/plans/2026-12-16-card-closes-on-terminal-answer-design.md, "Measures").
  ...DIAL_WAIT_CLEARED.map(k => `dial_wait_cleared_${k}` as const),
  // Each stop mid-turn with no end a dial was told of, by its engine and place
  // (docs/plans/2026-12-16-turn-without-end-design.md).
  ...DIAL_SKILL_ENGINES.flatMap(e => DIAL_STOPPED_WHERE.map(w => `dial_stopped_${e}_${w}` as const)),
  // Each Needs you row for a queued question that rang a dial, by its kind alone
  // (docs/plans/2026-12-16-codex-queued-question-design.md, "The measure").
  ...DIAL_NEEDS_QUESTION_KINDS.map(k => `dial_needs_question_${k}` as const),
  // The second look (docs/plans/2026-11-26-needs-you-right-design.md, Part 5): `dial_nudge_<e>` a stop the devices said
  // yes to, `dial_nudge_<e>_rang` a notice of that agent rung while that stop was held after the yes, at most once a yes.
  ...DIAL_SKILL_ENGINES.flatMap(e => [`dial_nudge_${e}`, `dial_nudge_${e}_rang`] as const),
  // The plugin's Stop reports (docs/plans/2026-12-01-dial-stop-counts-design.md): each stop the devices were told of,
  // those that end on a question, and those of them whose agent rang in that turn.
  ...DIAL_SKILL_ENGINES.flatMap(e => [`dial_stop_${e}_installation_days`, `dial_stop_${e}`, `dial_stop_${e}_ask`,
    `dial_stop_${e}_ask_rang`] as const),
  // Why an ask got no nudge (docs/plans/2026-12-07-codex-plugin-daemon-design.md): with dial_nudge_<e>, dial_stop_<e>_ask.
  ...DIAL_SKILL_ENGINES.flatMap(e => DIAL_NO_NUDGE_REASONS.map(w => `dial_stop_${e}_no_nudge_${w}` as const)),
  // The state a setup pass left a served Codex home's plugin in (docs/plans/2026-12-07-codex-plugin-daemon-design.md).
  ...DIAL_CODEX_PLUGIN_STATES.map(s => `dial_codex_plugin_${s}_installation_days` as const),
  // Codex's version as that pass last read it (docs/plans/2026-12-07-codex-0174-hook-trust-design.md).
  ...DIAL_CODEX_VERSIONS.map(v => `dial_codex_version_${v}_installation_days` as const),
  // Each wait and failed turn the devices rang, by source, and those that cleared on their own within 5 s; each failed
  // turn by its kind; a computer that rang either (docs/plans/2026-12-16-passing-states-capacity-design.md; Part 2 adds
  // the `rollout` source's two last, after the other failed sources').
  ...DIAL_RING_WAIT_SOURCES.flatMap(s => [`dial_ring_wait_${s}`, `dial_ring_wait_${s}_cleared_5s`] as const),
  ...DIAL_RING_FAILED_SOURCES.flatMap(s => [`dial_ring_failed_${s}`, `dial_ring_failed_${s}_cleared_5s`] as const),
  ...DIAL_RING_FAILED_KINDS.map(k => `dial_ring_failed_kind_${k}` as const),
  'dial_ring_installation_days',
  // The active funnel's day flags: active, and its own connected base (docs/plans/2026-12-17-dial-active-funnel-design.md).
  'dial_active_installation_days', 'dial_funnel_connected_installation_days',
  // A computer's first plug-in ever, the funnel's new dial (docs/plans/2026-12-17-dial-active-funnel-design.md, Decided 5).
  'dial_first_attach_installations',
] as const

/** In the file only, never sent: the gateway turns them into the used-day and unused-day waits as a day closes. */
export const DIAL_WAIT_RAW_METRICS = [
  ...DIAL_WAIT_BUCKETS.map(b => `dial_wait_dial_${b}` as const),
  ...DIAL_WAIT_BUCKETS.map(b => `dial_wait_elsewhere_${b}` as const),
  'dial_wait_none',
] as const

const RETURN_DAYS = [1, 7, 28] as const
/** The day flags with a gap: a dial active, a dial plugged in. */
export const DIAL_GAP_KINDS = ['active', 'connected'] as const
/** Days since the computer's day before this one with the same flag; `7plus` is 7 or more, or none before. */
export const DIAL_GAPS = ['1', '2', '3', '4', '5', '6', '7plus'] as const

/** What only the gateway knows, added as a day closes, never in the file. The period flags count distinct computers
 * over 7 and 28 days (Decision 3); first use needs none, as it fires once ever per computer. */
export const DIAL_DERIVED_METRICS = [
  'dial_connected_outside_app_installation_days', 'dial_used_outside_app_installation_days',
  'dial_first_use_outside_app_installations',
  ...RETURN_DAYS.flatMap(d => [`dial_d${d}_returning_installations`,
    `dial_d${d}_returning_outside_app_installations`] as const),
  'dial_used_week_installations', 'dial_used_28d_installations',
  'dial_used_outside_app_week_installations', 'dial_used_outside_app_28d_installations',
  'dial_value_week_installations', 'dial_value_28d_installations',
  'dial_wait_used_day_installation_days',
  ...DIAL_WAIT_BUCKETS.map(b => `dial_wait_used_day_dial_${b}` as const),
  ...DIAL_WAIT_BUCKETS.map(b => `dial_wait_used_day_elsewhere_${b}` as const),
  'dial_wait_used_day_none',
  'dial_wait_unused_day_installation_days',
  ...DIAL_WAIT_BUCKETS.map(b => `dial_wait_unused_day_elsewhere_${b}` as const),
  'dial_wait_unused_day_none',
  'dial_file_unreadable_installation_days',
  // Each send of the days by account (#6375) that failed.
  'dial_account_send_failed',
  // The active funnel's returns and new dials (docs/plans/2026-12-17-dial-active-funnel-design.md).
  ...RETURN_DAYS.map(d => `dial_active_d${d}_returning_installations` as const),
  'dial_new_installations', 'dial_new_active_installations',
  ...RETURN_DAYS.map(d => `dial_new_d${d}_returning_installations` as const),
  // One for each day with the flag: what makes any 7 days' computers distinct (docs/product-measurement.md).
  ...DIAL_GAP_KINDS.flatMap(k => DIAL_GAPS.map(g => `dial_${k}_gap_${g}_installation_days` as const)),
] as const

export const DIAL_FILE_METRICS = [...DIAL_DEVICE_METRICS, ...DIAL_WAIT_RAW_METRICS] as const
/** What the backend takes. */
export const DIAL_USAGE_METRICS = [...DIAL_DEVICE_METRICS, ...DIAL_DERIVED_METRICS] as const
export type DialFileMetric = typeof DIAL_FILE_METRICS[number]
export type DialUsageMetric = typeof DIAL_USAGE_METRICS[number]

/** A flag is a computer count: at most 1 a computer a day, told by its name. */
export const DIAL_FLAG_METRICS: readonly (DialFileMetric | DialUsageMetric)[] =
  [...new Set([...DIAL_FILE_METRICS, ...DIAL_USAGE_METRICS])].filter(m => /_installation(s|_days)$/.test(m))
/** The flags that get the release and platform margins. */
export const DIAL_USAGE_MARGIN_METRICS = ['dial_connected_installation_days', 'dial_used_installation_days',
  'dial_used_outside_app_installation_days'] as const satisfies readonly DialUsageMetric[]

export interface DialUsageSink {
  /** Adds [n] (1) to [metric] on today's UTC day: a flag stays at 1, a count stops at DIAL_USAGE_MAX_COUNT. True when that
   * changed it: a flag set today already, by this run or an earlier one, answers false. */
  add(metric: DialFileMetric, n?: number): boolean
  /** True the first time this computer ever reaches [mark]; kept in the file past its 35 days. */
  firstEver(mark: 'connected' | 'used' | 'attached'): boolean
  /** What firstEver would answer now, spending nothing. */
  unreached(mark: 'connected' | 'used' | 'attached'): boolean
}
export type DialVoiceEnd =
  // since: when the send began, wall-clock ms: the words can start the agent's turn before the send returns.
  // spoken: when the recording ended, wall-clock ms: the send begins only after transcription, and a wait opened meanwhile
  // is not one the words answer.
  // late: Codex's queue took them, whose turn can start a while after.
  | { outcome: 'sent'; agentId: string; since: number; spoken: number; late?: true }
  | { outcome: 'failed'; code: DialVoiceFailure; agentId?: string }
  | { outcome: 'cancelled'; agentId?: string }
  | { outcome: 'other' } // a draft, a form field, a search: use, not voice to an agent
  // A reviewed draft the person sent: its words answer a wait, with no voice outcome of their own. since: as above,
  // at the person's press of Send.
  | { outcome: 'draft_sent'; agentId: string; since: number; late?: true }
export type DialOpenEnd = { outcome: 'ok' } | { outcome: 'failed'; code: DialOpenFailure }
