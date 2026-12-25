import { HEALTH_FLOWS, PRODUCT_HEALTH_METRICS, type ProductUsageContext } from './productHealthContract.js'
/** Fixed vocabulary only. Keep the CLI copy identical; conformance is tested. */
export const PRODUCT_USAGE_VERSION = 1
export const PRODUCT_USAGE_DAYS = 35
export const PRODUCT_USAGE_MAX_COUNT = 100_000
export const PRODUCT_FEEDBACK_REASONS = ['useful', 'could_not_finish', 'slow', 'confusing', 'missing_feature'] as const
export const PRODUCT_FEEDBACK_OUTCOMES = ['completed', 'partly_completed', 'not_completed'] as const
export const PRODUCT_FEEDBACK = [...PRODUCT_FEEDBACK_REASONS, ...PRODUCT_FEEDBACK_OUTCOMES] as const
export const PRODUCT_USAGE_ACTIONS = ['create', 'resume', 'restart', 'model_change', 'history',
  'fork', 'close', 'delete', 'search', 'history_page', 'store_list', 'store_install', 'store_update', 'store_remove',
  'model_list', 'model_download', 'model_start', 'model_stop', 'browser_open'] as const
/** Reads the apps make on their own (an agent's recent turns after each update, the Store and model
 * lists on connect, picker previews): measured for reliability, never as a feature someone used. */
export const PRODUCT_USAGE_AUTOMATIC_ACTIONS: readonly typeof PRODUCT_USAGE_ACTIONS[number][] = ['history', 'history_page', 'store_list', 'model_list']
export const PRODUCT_USAGE_FEATURE_MEASURES = ['installation_days', 'first_installations', 'repeat_installation_days'] as const
/** Of those, the lists a person also opens (the Store, a model list): the request that opening sends
 * carries `userAction: true`, and only it counts their reach, under its own `_user_` names, because
 * clients released before the split still send the plain names for every automatic read. */
export const PRODUCT_USAGE_USER_OPENED_ACTIONS = ['store_list', 'model_list'] as const satisfies typeof PRODUCT_USAGE_AUTOMATIC_ACTIONS
export const PRODUCT_USAGE_SURFACES = ['desktop', 'phone', 'web'] as const
/** hn counts its flows through its own daemon (`product_observe`), signed in only: it has the UI
 * names but no signed-out setup channel, so it is not one of the setup surfaces above. */
export const PRODUCT_USAGE_UI_SURFACES = [...PRODUCT_USAGE_SURFACES, 'tui'] as const
/** Flows that can finish before an account exists, so a signed-out report may carry them. The
 * sign_in_<method> flows split the phone's welcome screen by the button used; sign_in stays the total. */
export const PRODUCT_USAGE_SETUP_FLOWS = ['setup', 'setup_harness', 'setup_tmux', 'setup_clipboard', 'sign_in',
  'sign_in_scan', 'sign_in_google', 'sign_in_apple', 'sign_in_email'] as const
/** Phone onboarding after sign-in: waiting for a computer, opening its session, the first message
 * sent there and the notification prompt that follows. Counts and duration buckets only. */
export const PRODUCT_USAGE_ONBOARDING_FLOWS = ['computer_wait', 'session_open', 'first_message', 'notify_permission'] as const
/** Onboarding steps that can take hours (setting the computer up, the first message): the flow
 * buckets stop at over_1m, so these also split that bucket. */
export const PRODUCT_USAGE_LONG_FLOWS = ['computer_wait', 'first_message'] as const
export const PRODUCT_USAGE_LONG_MEASURES = ['1m_to_5m', '5m_to_15m', '15m_to_1h', 'over_1h'] as const
/** What happened on the way through a phone onboarding step, at most once per step per sign-in.
 * `resumed`: the step started in an app run that did not sign in (reopened mid-step), so it is not a
 * new person; the rest are the step's own ways out or walls. The sign_in marks are counted with a
 * sign-in that went through: `retried`, an attempt before it in this app run failed or was
 * cancelled; `switched`, it used another button than the first one tried; `new_account`, the account
 * was created by this sign-in (minutes old: its first Harness sign-in anywhere), not one coming back.
 * `computer_wait_joined_after_leaving`: the computer the wait was for turned up after the app had left
 * that screen, which ends the wait in no `ok` of its own (16–19 October 2026: 5 `ok` in 49 fresh waits,
 * while 91% of the phone's people had a computer on the same account those days). */
export const PRODUCT_USAGE_ONBOARDING_MARKS = ['ui_phone_sign_in_retried', 'ui_phone_sign_in_switched',
  'ui_phone_sign_in_new_account',
  // The steps after a sign-in that made its account: started (counted) and ended `ok` there, so the new
  // people's funnel reads apart from everyone signing in again (mobile/lib/measurement/onboarding_measurement.dart).
  'ui_phone_computer_wait_new_account', 'ui_phone_computer_wait_new_account_ok',
  'ui_phone_session_open_new_account', 'ui_phone_session_open_new_account_ok',
  'ui_phone_first_message_new_account', 'ui_phone_first_message_new_account_ok',
  'ui_phone_computer_wait_resumed', 'ui_phone_computer_wait_not_you',
  'ui_phone_computer_wait_link_shared', 'ui_phone_computer_wait_joined_after_leaving',
  'ui_phone_session_open_resumed', 'ui_phone_session_open_blocked_password',
  'ui_phone_session_open_blocked_offline', 'ui_phone_first_message_resumed'] as const
export const PRODUCT_USAGE_ONBOARDING_METRICS = [...PRODUCT_USAGE_ONBOARDING_MARKS,
  ...PRODUCT_USAGE_LONG_FLOWS.flatMap(flow => PRODUCT_USAGE_LONG_MEASURES.map(measure => `ui_phone_${flow}_${measure}` as const)),
] as const
/** Why a phone launch's computers had not answered yet (mobile/lib/measurement/launch_measurement.dart,
 * `LaunchWait`), each at most once per launch beside its `app_start`: the account's list had no computer,
 * could not be read, or said every one was offline; a computer wanted this phone's password; a dial to a
 * computer said to be online failed; or a minute passed on screen with none answering. On 2026-10-19 21 of
 * 44 launches ended in no outcome at all, which said none of this. */
export const PRODUCT_USAGE_PHONE_LAUNCH_MARKS = ['ui_phone_app_start_no_computer', 'ui_phone_app_start_list_failed',
  'ui_phone_app_start_offline', 'ui_phone_app_start_locked', 'ui_phone_app_start_connect_failed',
  'ui_phone_app_start_waited_1m'] as const
/** The phone's two side pages, counted each time one opens and by how: a sideways swipe on the
 * terminal (Find from the left, Computers from the right), or a button (Computers' row in Settings,
 * its link on a long wait at home). Find's key and screen-reader actions are not counted. Which page
 * and which way, nothing else. */
export const PRODUCT_USAGE_PHONE_SCREENS = ['find', 'computers'] as const
export const PRODUCT_USAGE_SCREEN_OPENINGS = ['swipe', 'button'] as const
export const PRODUCT_USAGE_PHONE_SCREEN_METRICS = PRODUCT_USAGE_PHONE_SCREENS.flatMap(screen =>
  PRODUCT_USAGE_SCREEN_OPENINGS.map(opening => `ui_phone_screen_${screen}_${opening}` as const))
/** Desktop's Add Phone card (desktop/lib/widgets/phone_offer_card.dart), offered once per computer: started
 * when it is on screen, ok for its Add Phone, cancelled for its ×, unknown when it goes another way (Add Phone
 * opened from elsewhere, a sign-out). It waits beside the work, so it has no 15-minute observation bound.
 * Vocabulary 3 (`x-harness-usage-vocabulary`, cli/src/lib/appProductUsageReport.ts), like the openings below.
 * `phone_offer_after_work` is the same card offered once to a computer that never showed it (a computer that
 * opened signed in was marked offered without it), after one of its own harnesses finished a turn; vocabulary 4.
 * `phone_offer_away_waited` / `_finished`: the card for a person back after five minutes or more away, to a harness
 * that waited on them or finished meanwhile; vocabulary 4. docs/design/2026-10-20-desktop-phone-conversion.md.
 * `team_account_removal`: how a Team account's removal from the computer ended (anh Dee, 2026-11-10: every Team account
 * goes): ok removed or already gone, failed when the system refused or kept it, cancelled at the admin prompt; vocabulary 8. */
export const PRODUCT_USAGE_DESKTOP_FLOWS = ['phone_offer_returning', 'phone_offer', 'phone_offer_after_work', 'phone_offer_away_waited',
  'phone_offer_away_finished', 'share_invite', 'share_accept', 'agent_import', 'team_account_removal'] as const
/** Each time Add Phone opens on a computer, by its way in: that card (`offer`), the title bar's phone, Harness ▸
 * Add Phone… (`menu`, or a key bound to it on macOS), the account menu, the Machines picker, or the command
 * (`> add phone`, a key bound to it elsewhere). Which way in, nothing else. */
export const PRODUCT_USAGE_ADD_PHONE_OPENINGS = ['offer', 'titlebar', 'menu', 'account', 'machines', 'command'] as const
export const PRODUCT_USAGE_ADD_PHONE_METRICS = PRODUCT_USAGE_ADD_PHONE_OPENINGS.map(opening => `ui_desktop_add_phone_${opening}` as const)
/** Vocabulary 6. Fixed counters only: no account or device identity. */
export const PRODUCT_USAGE_PHONE_OFFER_SKIP_REASONS = ['has_phone', 'no_device_list', 'already_shown', 'stopped',
  'cap_reached', 'not_signed_in', 'viewer', 'card_showing', 'no_storage', 'account_changed', 'read_limit'] as const
export const PRODUCT_USAGE_PHONE_OFFER_SKIP_METRICS = PRODUCT_USAGE_PHONE_OFFER_SKIP_REASONS
  .map(reason => `ui_desktop_phone_offer_skipped_${reason}` as const)
export const PRODUCT_USAGE_ADD_PHONE_PAIRED_METRICS = PRODUCT_USAGE_ADD_PHONE_OPENINGS
  .map(opening => `ui_desktop_add_phone_paired_${opening}` as const)

export const PRODUCT_USAGE_FLOWS = [...PRODUCT_USAGE_SETUP_FLOWS,
  'workspace_connect', 'computer_link', 'remote_connect', 'viewer_open', 'update_check', 'update_stage',
  ...HEALTH_FLOWS, ...PRODUCT_USAGE_ONBOARDING_FLOWS, ...PRODUCT_USAGE_DESKTOP_FLOWS] as const
export const PRODUCT_USAGE_FLOW_MEASURES = ['started', 'ok', 'failed', 'cancelled', 'unknown',
  'under_1s', '1s_to_10s', '10s_to_1m', 'over_1m'] as const
export const PRODUCT_USAGE_UI_METRICS = PRODUCT_USAGE_UI_SURFACES.flatMap(surface =>
  PRODUCT_USAGE_FLOWS.flatMap(flow => PRODUCT_USAGE_FLOW_MEASURES.map(measure => `ui_${surface}_${flow}_${measure}` as const)))
/** Why a Desktop sign-in that did not go through ended, once per sign-in beside its outcome
 * (desktop/lib/measurement/product_measurement.dart `SignInEndReason`): the CLI's own result code from
 * `harness login --json`, lower-cased, or what the app saw instead. `cancelled` is the person (Cancel, the other
 * button, the app closing); `timeout` is a browser page nobody came back from in five minutes, which the person
 * may have left or finished with a callback that never arrived, so the outcome is `unknown`, not `cancelled`;
 * `no_result` is a CLI that ended without a result line; `cli_unavailable` one that could not be started.
 * Until 2026-10-28 Desktop counted every one of these as `failed` (compare releases separately). */
export const PRODUCT_USAGE_SIGN_IN_END_REASONS = ['cancelled', 'timeout', 'expired', 'denied', 'cli_unavailable',
  'cli_too_old', 'no_result', 'callback_error', 'exchange_failed', 'backend_error', 'auth_error', 'daemon_busy',
  'daemon_did_not_stop', 'ticket_invalid', 'unavailable', 'other'] as const
export const PRODUCT_USAGE_SETUP_DOWNLOADS = ['opencode', 'codex', 'claude'] as const
export const PRODUCT_USAGE_SETUP_DOWNLOAD_MEASURES = ['started', 'ok', 'failed', 'under_1m', '1m_to_5m', 'over_5m'] as const
// A signed-out report is explicitly enabled on this app. It cannot carry account/work metrics.
export const PRODUCT_USAGE_SETUP_METRICS = [...PRODUCT_USAGE_SURFACES.flatMap(surface =>
  PRODUCT_USAGE_SETUP_FLOWS.flatMap(flow =>
    PRODUCT_USAGE_FLOW_MEASURES.map(measure => `setup_${surface}_${flow}_${measure}` as const))),
  ...(['funnel_setup_seen', 'funnel_sign_in_seen', 'funnel_workspace_ready', 'funnel_first_work', 'funnel_first_response',
    'first_work_under_1m', 'first_work_1m_to_5m', 'first_work_over_5m',
    'first_response_under_1m', 'first_response_1m_to_5m', 'first_response_over_5m'] as const).map(m => `setup_desktop_${m}` as const),
  // A step's tool was not installed yet when Desktop checked, so setup installed it: once per step per
  // setup, beside the step's own outcome. Signed-out only (a signed-in report passes an older CLI).
  ...(['setup_harness', 'setup_tmux', 'setup_clipboard'] as const).map(flow => `setup_desktop_${flow}_missing` as const),
  // Why a Desktop sign-in did not go through. Signed-out only, like `_missing`: a signed-in report passes an older CLI.
  ...PRODUCT_USAGE_SIGN_IN_END_REASONS.map(reason => `setup_desktop_sign_in_reason_${reason}` as const),
  // The agents a new computer downloads beside setup (desktop/lib/bootstrap/agent_prefetch.dart): whether each
  // download put its agent in place, and how long it took. Engine names only, never a path or log line.
  ...PRODUCT_USAGE_SETUP_DOWNLOADS.flatMap(engine => PRODUCT_USAGE_SETUP_DOWNLOAD_MEASURES
    .map(measure => `setup_desktop_agent_download_${engine}_${measure}` as const)),
  // The phone's first launch after an install, once (a local flag, never sent): the step between a store's
  // download and a sign-in, which nothing else counts. Signed in already at that launch, it is `ui_phone_first_open`.
  'setup_phone_first_open',
] as const
/** A new-harness, create or resume refusal outside the four fixed kinds (setup, auth, unavailable,
 * invalid), by its code: the daemon's own fixed error names, lower-cased. On 2026-10-16 production counted
 * 23 of 25 launch failures, 22 create refusals and 9 resume refusals as `other`, with nothing to say
 * which. `unlisted` is a code not named here, `none` a refusal that named no code; each family adds up to
 * its `_other` total, and the late failures to `launch_late_failed`. A delete or restart refusal is counted
 * by its code whatever its kind, so those two families add up to `delete_failed` and `restart_failed`: on
 * 2026-10-19 the phone's 3 delete refusals were `other` and its 2 restart refusals `setup`, a kind of nine
 * codes (listed below). Codes only, never a message. */
export const LAUNCH_ERROR_CODES = [
  // What a new harness asked for, refused before anything starts (core/agents/launches.ts, lib/engineLaunch.ts).
  'invalid_codex_home', 'invalid_claude_home', 'invalid_prompt', 'prompt_too_long', 'prompt_unsupported', 'invalid_agent', 'invalid_session',
  'invalid_started_by', 'agent_unsupported', 'invalid_runtime_profile', 'grid_engine_unsupported', 'codex_cli_too_old',
  'invalid_launch_model', 'launch_model_unsupported',
  // A new project's folder (lib/projectFolder.ts) and the launch's durable receipt (lib/agentCreationReceipt.ts).
  'project_exists', 'invalid_repository', 'clone_failed', 'clone_timeout', 'git_unavailable', 'project_preparation_failed',
  // A clone's own refusals, from the workspaces' clone registry (lib/projectClones.ts, #5664): cancelled, GitHub not
  // reached, too many clones at once, the disk full.
  'clone_cancelled', 'clone_unreachable', 'clone_busy', 'clone_disk_full',
  'git_project_unavailable', 'branch_exists', 'invalid_branch', 'branch_switch_failed', 'branch_in_use', 'worktree_failed',
  'creation_conflict', 'creation_storage_failed', 'launch_authority_changed', 'internal',
  // The engine itself: preparing it (engines/nativeLaunch.ts) and its start (core/agents/newPane.ts).
  'engine_cannot_run', 'engine_install_failed', 'engine_did_not_start', 'engine_not_installed', 'start_timeout',
  'engine_launch_refused',
  // A local OpenClaw's own folder: refused as no folder, gone, not prepared, or held by another harness
  // (core/agents/launches.ts, create.ts, newPane.ts, lib/launchOverrides.ts).
  'invalid_local_folder', 'openclaw_folder_gone', 'openclaw_local_unprepared', 'openclaw_folder_in_use',
  // An OpenClaw that started with no gateway token (core/agents/newPane.ts, discovery.ts), or did not take its first
  // task (core/agents/bind.ts).
  'openclaw_no_token', 'first_task_not_taken',
  // A Codex launch the owner's subscription relay could not sign in. The relay is gone (#4137) and nothing sends it; kept
  // because the contract is published and only extended.
  'owner_relay_unavailable',
  // A Store harness (core/agents/dshThrough.ts, services/storeLaunch.ts).
  'dsh_not_installed', 'dsh_unavailable', 'dsh_runtime_failed',
  // A conversation Harness did not start, opened in it (core/agents/adopt.ts, externalResume.ts, lib/registry.ts).
  'core_not_ready', 'search_unavailable', 'session_in_harness', 'session_not_found', 'session_archived', 'session_folder_gone',
  'session_open_elsewhere', 'session_busy_in_terminal', 'session_open_in_terminal', 'session_changed', 'resume_session_mismatch',
  // A cloud agent (cloud/).
  'not_connected', 'cloud_failed', 'rate_limited', 'unreachable', 'busy', 'invalid_request', 'connections_unavailable',
  // A harness that exists: resumed, restarted, changed, closed or deleted (lib/resumeAgentService.ts, core/agents/).
  'missing_agent_id', 'delete_in_progress', 'agent_busy', 'agent_not_found', 'agent_changed', 'resume_failed', 'resume_unavailable',
  'resume_preparation_failed', 'grid_credential_required', 'permission_change_requires_stop', 'identity_unavailable',
  'restart_failed', 'restart_unsupported_backend', 'retarget_unsupported_backend', 'fork_on_grid_unsupported',
  'fork_unsupported', 'no_active_process', 'opencode_sqlite_missing', 'unavailable', 'missing_name', 'missing_update',
  'invalid_close_request', 'invalid_delete_request', 'close_failed', 'delete_failed',
  // A restart into another home of its engine (core/agents/restartHome.ts, launches.ts).
  'invalid_home', 'home_unsupported', 'conversation_not_copied', 'session_not_idle',
  // A Stop (`agent_delete`) the machine could not confirm, or whose harness changed while it saved
  // (lib/stopAgentService.ts): 3 of the phone's 4 stops on 2026-10-19 were refused as `other`, the kind it falls under.
  'stop_unconfirmed',
  // A guest on a machine shared with it (core/guestPolicy.ts, core/agents/guestCreate.ts, services/guestLaunches.ts).
  'guest_not_allowed', 'guest_unsupported', 'guest_harness', 'guest_unavailable', 'guest_helper_required',
  'guest_engine_unsupported', 'guest_engine_check_failed', 'guest_engine_install_failed', 'guest_host_unavailable',
  'guest_relay_failed', 'guest_folder_unavailable', 'guest_invalid', 'guest_helper_missing',
  'guest_helper_not_authorized', 'guest_helper_failed',
  // The `setup` kind's own codes, named for a delete or restart refusal (cli/src/lib/productUsageSignals.ts).
  'tmux_unavailable', 'pty_host_unavailable', 'tmux_too_old_for_dsh', 'tmux_too_old_for_grid', 'engine_unavailable', 'native_launch_held',
  'dsh_materialize_failed', 'spawn_failed', 'registration_failed', 'grid_config_failed',
  'unlisted', 'none',
] as const
export type LaunchErrorCode = typeof LAUNCH_ERROR_CODES[number]
/** The families counted by code: a launch's failure, its start failing after it was created, the create
 * and resume requests' `other` refusals, and every delete and restart refusal — from any client, and again,
 * apart, those the phone asked for (`phone_`), which a daemon's report otherwise carries mixed with the
 * Desktop's, the TUI's and tools'. Setup reasons have their own families, adding up to `launch_failed_setup`,
 * `create_error_setup` and `request_phone_create_error_setup`; existing `other` families keep their meaning.
 * `launch_refused_code` names which correct refusal a `launch_refused` was (cli/src/lib/productUsageSignals.ts). */
export const LAUNCH_ERROR_FAMILIES = ['launch_failed_code', 'launch_late_failed_code', 'create_error_code', 'resume_error_code',
  'delete_error_code', 'restart_error_code', 'phone_delete_error_code', 'phone_restart_error_code',
  'launch_failed_setup_code', 'create_error_setup_code', 'phone_create_error_setup_code', 'launch_refused_code'] as const
/** The engine an installation's first launch asked for; any other engine is `other`. */
export const PRODUCT_USAGE_LAUNCH_ENGINES = ['opencode', 'claude', 'codex', 'other'] as const
export type ProductUsageLaunchEngine = typeof PRODUCT_USAGE_LAUNCH_ENGINES[number]
/** Whether that engine had a credential on this computer, by presence only (cli/src/lib/engineAccount.ts). */
export const PRODUCT_USAGE_ENGINE_ACCOUNTS = ['signed_in', 'signed_out', 'unknown'] as const
/** A Store install's or update's refusal by its code (dsh/install.ts, dsh/update.ts, dsh/lock.ts, services/store.ts, and
 * the core's answers for a service, core/serviceLinks.ts): the 11 Windows installs of 2026-10-28 were all `other`, with
 * nothing to say which. Every refusal is counted, so each family adds up to its `_failed`. A list of its own: these
 * never answer a launch, and in the launch list each would have joined all twelve launch families. Codes only. */
export const STORE_ERROR_CODES = ['invalid_dsh', 'dsh_busy', 'setup_failed', 'doctor_failed', 'git_unavailable',
  'shell_unavailable', 'clone_failed', 'invalid_manifest', 'invalid_source', 'source_not_found', 'package_id_mismatch',
  'package_kind_mismatch', 'viewer_unavailable', 'linked_install', 'not_installed', 'update_failed', 'bundled_package',
  'remove_failed', 'internal', 'service_failed', 'service_unavailable', 'owner_required', 'unsupported',
  'unsupported_on_remote', 'unlisted', 'none'] as const
export type StoreErrorCode = typeof STORE_ERROR_CODES[number]
export const STORE_ERROR_FAMILIES = ['store_install_error_code', 'store_update_error_code'] as const
export const PRODUCT_USAGE_LAUNCH_METRICS = [
  ...LAUNCH_ERROR_FAMILIES.flatMap(family => LAUNCH_ERROR_CODES.map(code => `${family}_${code}` as const)),
  ...STORE_ERROR_FAMILIES.flatMap(family => STORE_ERROR_CODES.map(code => `${family}_${code}` as const)),
  ...PRODUCT_USAGE_LAUNCH_ENGINES.map(engine => `first_launch_engine_${engine}` as const),
  ...(['claude', 'codex'] as const).flatMap(engine => PRODUCT_USAGE_ENGINE_ACCOUNTS.map(account => `first_launch_${engine}_${account}` as const)),
] as const
export const PRODUCT_USAGE_ACTION_MEASURES = ['requests', 'ok', 'failed', 'pending', 'unknown',
  'error_setup', 'error_auth', 'error_unavailable', 'error_invalid', 'error_other',
  'under_1s', '1s_to_10s', '10s_to_1m', 'over_1m'] as const
/** The agent browser's failed states (cli/src/services/agentBrowser/browsers.ts) and its stream's close reasons. */
export const AGENT_BROWSER_FAILED_STATES = ['needs_setup', 'podman_install_failed', 'podman_manual', 'podman_old', 'podman_memory',
  'state_unreadable', 'podman_down', 'image_failed', 'browser_stopped', 'profile_unwritable', 'proxy_failed', 'browser_limit',
  'device_failed'] as const
export const AGENT_BROWSER_CLOSE_REASONS = ['closed', 'agent', 'rate', 'backlog', 'route'] as const
/** The agent browser's outcomes, each a counter of its own (`browser_open` already counts a pane opening an address):
 * from the daemon's service and core, and `agent_browser_opened` from the Desktop; `agent_browser_agent_started` and
 * `agent_browser_agent_stopped` the agent's own start and stop (`harness browser`, #5080). Never an id, URL, host or
 * reason. */
export const PRODUCT_USAGE_AGENT_BROWSER_METRICS = ['agent_browser_enabled', 'agent_browser_setup_ok', 'agent_browser_setup_failed',
  'agent_browser_start_ok', 'agent_browser_start_failed', ...AGENT_BROWSER_FAILED_STATES.map(state => `agent_browser_failed_${state}` as const),
  'agent_browser_limit_dropped', 'agent_browser_proxy_set', 'agent_browser_proxy_removed',
  'agent_browser_proxy_test_ok', 'agent_browser_proxy_test_failed', 'agent_browser_stream_opened',
  ...AGENT_BROWSER_CLOSE_REASONS.map(reason => `agent_browser_stream_closed_${reason}` as const), 'agent_browser_opened',
  'agent_browser_started', 'agent_browser_stopped', 'agent_browser_agent_started', 'agent_browser_agent_stopped',
  'agent_browser_command_ok', 'agent_browser_command_failed',
  'agent_browser_notice_failed'] as const
/** `harness keys`' commands (docs/plans/2026-12-08-leader-sends-keys-design.md, section 6): one counter per command that
 * reaches the sending computer's Agent Messages, sent or refused by reason (a command line with no teammate or key is
 * refused before it). Never a key, a name, a tab or an id. `not_leader` and `leads_tab` went with the tab leader
 * (docs/plans/2026-12-11-remove-tab-leader-design.md): an older CLI's report naming them keeps its other counters. */
export const AGENT_KEYS_REFUSALS = ['usage', 'bad_key', 'digits', 'too_many', 'rate', 'not_in_tab', 'not_yours',
  'too_old', 'changed', 'offline', 'unconfirmed', 'not_running', 'not_taken', 'busy', 'off', 'other'] as const
export const PRODUCT_USAGE_AGENT_KEYS_METRICS = ['agent_keys_sent',
  ...AGENT_KEYS_REFUSALS.map(reason => `agent_keys_refused_${reason}` as const)] as const
/** Agent Messages across the whole account (docs/plans/2026-12-10-account-agent-messages-design.md), counted on the
 * computer that asked, once each: a message or a key command to a harness that shares no tab with its sender, a `show`
 * by name, and a refusal by its code (`not_yours` on the computer that refused it). Never a name, a tab or an id. */
export const AGENT_MESSAGES_REFUSALS = ['unknown', 'ambiguous', 'other_account', 'not_yours', 'too_old'] as const
export const PRODUCT_USAGE_AGENT_MESSAGES_METRICS = ['agent_messages_sent_across_tabs', 'agent_messages_show_by_name',
  'agent_keys_sent_across_tabs', ...AGENT_MESSAGES_REFUSALS.map(reason => `agent_messages_refused_${reason}` as const)] as const
/** A repository cloned in its own pane (docs/plans/2026-12-18-clone-pane-design.md, Measures), counted by the workspaces'
 * clone registry (lib/projectClones.ts): each clone's start, end and how long a finished one took, a failure by its kind,
 * the way in that answered, and whether it queued or shared another start's clone. Never a URL, repository, alias, path
 * or git's words. */
export const CLONE_FAILURE_KINDS = ['access', 'host_key', 'unreachable', 'stalled', 'git_missing', 'exists', 'disk_full',
  'busy', 'other'] as const
export const PRODUCT_USAGE_CLONE_METRICS = ['clone_started', 'clone_ok', 'clone_failed', 'clone_cancelled',
  'clone_ok_under_1m', 'clone_ok_1m_to_5m', 'clone_ok_5m_to_15m', 'clone_ok_over_15m',
  ...CLONE_FAILURE_KINDS.map(kind => `clone_failed_${kind}` as const),
  'clone_via_https', 'clone_via_ssh', 'clone_via_alias', 'clone_waited', 'clone_joined'] as const
/** Why a switch did not go over (cli/src/accounts/types.ts `SwitchWhy`): the one list the CLI, the Desktop and the phone
 * read from the daemon (#5993). */
export const ACCOUNT_SWITCH_WHYS = ['draft', 'commands', 'other_copy', 'two_panes', 'signed_out', 'busy', 'asks', 'waited',
  'disk', 'went_back', 'lab_refused', 'unsure', 'stopped', 'no_room', 'history_apart', 'not_ready', 'paused', 'home_unknown',
  'login_expired'] as const
/** Switches between the person's own accounts (#5661), counted by the accounts service: each switch once, by engine, by who
 * asked (the person's tap, an agent, the automatic setting) and by how it ended: `refused` before the agent was restarted,
 * `went_back` after it, `server_refused` by the lab in the new account, `no_account` with none to go to. One its agent's
 * row says was refused is counted once more by why (#5993). And each stop at a limit once: `offered` with another account
 * offered, `all_limited` with every account at its own. A Codex switch that went back once more, by why (#5900):
 * `active_writer` another app writes its conversation, `account_check` another account made it, `launch` its engine ended.
 * `limit_menu_unknown`: a switch met a menu at a limit that no form knows (cli/src/cable/limitMenu.ts), once a stop (#6023).
 * Never an id, a name, an email, a path or a menu's words. */
export const PRODUCT_USAGE_ACCOUNT_METRICS = [
  'account_switch_claude_tap_done', 'account_switch_claude_tap_went_back', 'account_switch_claude_tap_refused',
  'account_switch_claude_tap_server_refused', 'account_switch_claude_tap_no_account',
  'account_switch_claude_agent_done', 'account_switch_claude_agent_went_back', 'account_switch_claude_agent_refused',
  'account_switch_claude_agent_server_refused', 'account_switch_claude_agent_no_account',
  'account_switch_claude_auto_done', 'account_switch_claude_auto_went_back', 'account_switch_claude_auto_refused',
  'account_switch_claude_auto_server_refused', 'account_switch_claude_auto_no_account',
  'account_switch_codex_tap_done', 'account_switch_codex_tap_went_back', 'account_switch_codex_tap_refused',
  'account_switch_codex_tap_server_refused', 'account_switch_codex_tap_no_account',
  'account_switch_codex_agent_done', 'account_switch_codex_agent_went_back', 'account_switch_codex_agent_refused',
  'account_switch_codex_agent_server_refused', 'account_switch_codex_agent_no_account',
  'account_switch_codex_auto_done', 'account_switch_codex_auto_went_back', 'account_switch_codex_auto_refused',
  'account_switch_codex_auto_server_refused', 'account_switch_codex_auto_no_account',
  ...ACCOUNT_SWITCH_WHYS.map((why) => `account_switch_refused_${why}` as const),
  'account_offered_claude', 'account_offered_codex', 'account_all_limited_claude', 'account_all_limited_codex',
  'account_codex_went_back_active_writer', 'account_codex_went_back_account_check', 'account_codex_went_back_launch',
  'account_limit_menu_unknown'] as const
/** Account adds, sign-ins and removals (#5944), counted by the daemon once per attempt as it ends, by engine and by how
 * it ended. Add: `ok` when a new account folder was made, `too_many` at the account limit, `failed` otherwise. Sign-in
 * (an account's or System default's alike): `done` on exit 0, `failed` on a non-zero exit or a redirect not handed
 * back, `refused` when the page was not the engine's own or none came, `expired` at 15 minutes, `cancelled` on a cancel
 * or Try again, `not_started` when the engine could not start. Remove: `ok` when the account is gone, `in_use` when an
 * agent uses it or is switching to it, `failed` when its sign-out failed or on a throw. Never an id, a name, an email
 * or a path. */
export const PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS = [
  'account_add_claude_ok', 'account_add_claude_too_many', 'account_add_claude_failed',
  'account_add_codex_ok', 'account_add_codex_too_many', 'account_add_codex_failed',
  'account_sign_in_claude_done', 'account_sign_in_claude_failed', 'account_sign_in_claude_refused',
  'account_sign_in_claude_expired', 'account_sign_in_claude_cancelled', 'account_sign_in_claude_not_started',
  'account_sign_in_claude_already_added',
  'account_sign_in_codex_done', 'account_sign_in_codex_failed', 'account_sign_in_codex_refused',
  'account_sign_in_codex_expired', 'account_sign_in_codex_cancelled', 'account_sign_in_codex_not_started',
  'account_sign_in_codex_already_added',
  'account_remove_claude_ok', 'account_remove_claude_in_use', 'account_remove_claude_failed',
  'account_remove_codex_ok', 'account_remove_codex_in_use', 'account_remove_codex_failed'] as const
/** A Codex status run Harness ended (#5995): a `codex login status` still running a minute after its answer, counted once
 * as it ends, by the process that ran it. Claude Code's is never ended. Never a pid, an id, a name, an email or a path. */
export const PRODUCT_USAGE_ACCOUNT_STATUS_METRICS = ['account_status_codex_ended_by_harness'] as const
/** How a message with pictures from the phone's chat ended (docs/plans/2026-12-24-phone-chat-pictures-computer-plan.md):
 * one count a message, by engine, and `left_in_box` beside it where something may still stand in the agent's prompt.
 * Never a path, a name, a word or a hash. */
export const MESSAGE_PICTURE_ENDS = ['taken', 'question_open', 'not_taken', 'shown_twice', 'unknown_mark', 'not_ours',
  'too_long', 'left_in_box', 'clipboard_failed', 'stopped', 'words_failed'] as const
/** The Layout palette's choice (docs/plans/2026-12-11-desktop-list-layout-design.md, Design): one count per choice
 * applied, List or a grid shape. Names only: never a pane count, a tab or a shape. */
export const PRODUCT_USAGE_LAYOUT_METRICS = ['ui_desktop_layout_chosen_list', 'ui_desktop_layout_chosen_grid'] as const
export const PRODUCT_USAGE_METRICS = [
  ...PRODUCT_HEALTH_METRICS,
  'active_installation_days', 'working_installation_days', 'first_work_installations',
  'repeat_work_installation_days', 'weekly_working_installations', 'weekly_returning_installations',
  'monthly_working_installations', 'monthly_returning_installations', 'reactivated_after_7d_installations',
  'measurement_v2_installation_days', 'measurement_queue_pruned', 'turn_observation_overflow',
  'turns_started', 'turns_ended', 'turns_interrupted',
  'duration_under_10s', 'duration_10s_to_1m', 'duration_1m_to_5m', 'duration_over_5m',
  'desktop_opens', 'tui_opens',
  'launch_started', 'launch_created', 'launch_failed', 'launch_cancelled', 'launch_unconfirmed', 'launch_unobserved',
  // A created launch whose engine then did not start: one of the launch_created, never also a launch_failed.
  'launch_late_failed',
  // A create turned down because the request was wrong, not because Harness failed (the Oct 26 report counted
  // opening a conversation that is already a harness, and a cloud agent with no task, as failures): never also
  // a launch_failed. The agent twins count the launches an agent started (the create's `startedBy`),
  // so a person's own launches are the total less those.
  'launch_refused', 'launch_agent_started', 'launch_agent_created', 'launch_agent_failed', 'launch_agent_refused',
  'launch_wait_install', 'launch_wait_model', 'launch_wait_native', 'launch_wait_other',
  'launch_failed_setup', 'launch_failed_auth', 'launch_failed_unavailable', 'launch_failed_invalid', 'launch_failed_other',
  'launch_under_10s', 'launch_10s_to_1m', 'launch_1m_to_5m', 'launch_over_5m',
  'turns_with_response', 'turns_with_error', 'turns_ended_without_response', 'turns_waiting_over_1m',
  'response_under_10s', 'response_10s_to_1m', 'response_1m_to_5m', 'response_over_5m',
  'first_launch_installations', 'first_launch_work_24h_installations', 'first_launch_response_24h_installations',
  'first_response_installations', 'd1_returning_work_installations', 'd7_returning_work_installations', 'd28_returning_work_installations',
  ...PRODUCT_USAGE_LAUNCH_METRICS,
  ...PRODUCT_FEEDBACK.map(answer => `feedback_${answer}` as const),
  ...PRODUCT_USAGE_ACTIONS.flatMap(action => PRODUCT_USAGE_ACTION_MEASURES.map(measure => `${action}_${measure}` as const)),
  ...PRODUCT_USAGE_ACTIONS.flatMap(action => PRODUCT_USAGE_FEATURE_MEASURES.map(measure => `${action}_${measure}` as const)),
  ...PRODUCT_USAGE_USER_OPENED_ACTIONS.flatMap(action => (['requests', ...PRODUCT_USAGE_FEATURE_MEASURES] as const)
    .map(measure => `${action}_user_${measure}` as const)),
  ...PRODUCT_USAGE_UI_METRICS,
  ...PRODUCT_USAGE_ONBOARDING_METRICS,
  ...PRODUCT_USAGE_PHONE_LAUNCH_MARKS,
  ...PRODUCT_USAGE_PHONE_SCREEN_METRICS,
  ...PRODUCT_USAGE_ADD_PHONE_METRICS,
  ...PRODUCT_USAGE_PHONE_OFFER_SKIP_METRICS,
  ...PRODUCT_USAGE_ADD_PHONE_PAIRED_METRICS,
  'ui_phone_first_open',
  ...PRODUCT_USAGE_AGENT_BROWSER_METRICS,
  ...PRODUCT_USAGE_AGENT_KEYS_METRICS,
  ...PRODUCT_USAGE_AGENT_MESSAGES_METRICS,
  ...PRODUCT_USAGE_LAYOUT_METRICS,
  ...PRODUCT_USAGE_CLONE_METRICS,
  ...PRODUCT_USAGE_ACCOUNT_METRICS,
  ...PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS,
  ...PRODUCT_USAGE_ACCOUNT_STATUS_METRICS,
  ...(['claude', 'codex'] as const).flatMap(engine => MESSAGE_PICTURE_ENDS.map(end => `message_pictures_${engine}_${end}` as const)),
  // Written by the backend itself: a report that named counters this backend does not know yet, which
  // it kept without them (routes/productUsage.ts). One per report, never the names.
  'health_cli_report_unknown_metric', 'health_desktop_report_unknown_metric', 'health_phone_report_unknown_metric',
] as const
export type ProductUsageMetric = typeof PRODUCT_USAGE_METRICS[number]
export interface ProductUsageReport {
  schemaVersion: 1
  context?: ProductUsageContext
  revision: number
  id: string
  day: string
  counters: Partial<Record<ProductUsageMetric, number>>
}
export interface ProductUsageChoice { enabled: boolean; revision: number }
