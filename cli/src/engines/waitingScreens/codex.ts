// Codex's waiting screens ledger (#5625). Only the check's spec (codex.spec.ts) imports it. A new screen's entry comes
// with its capture and reader, or its reason, as docs/engines.md "Verifying a new Claude Code or Codex version" says.
import type { Capture, Screen } from './ledger.js'

const ENG = 'engines/codex/__fixtures__'
// codex-rs protocol/src/error.rs strings, "as in Codex 0.172's binary" (the module's doc).
const quotaRow = (key: string): Capture => ({ file: 'cable/__fixtures__/quotaStops.ts', export: 'QUOTA_CASES', key, version: '0.172.0' })
// #5623's captures, one a size: real Codex 0.178.0 panes at 100x30, 80x24 and 60x20.
const sized = (name: string): Capture[] =>
  ['100x30', '80x24', '60x20'].map((size) => ({ file: `${ENG}/${name}-0.178.0-${size}.txt`, version: '0.178.0' }))
// #5623's from-source files: the vendor's own strings laid out as Codex draws them, where no fake account reaches.
const fromSource = (name: string): Capture => ({ file: `${ENG}/${name}-0.178.0-from-source.txt`, version: '0.178.0' })
// #6258's: real Codex 0.180.0 panes.
const low = (names: readonly string[]): Capture[] => names.map((name) => ({ file: `${ENG}/low-${name}.txt`, version: '0.180.0' }))

export const CODEX_SCREENS: readonly Screen[] = [
  {
    id: 'exec-approval',
    since: '0.147.0',
    sources: ['view:ApprovalOverlay'],
    outcome: {
      read: 'permission',
      captures: [
        // 0.147.0: its version banner.
        { file: 'lib/__fixtures__/permission-codex.txt', version: '0.147.0' },
        { file: `${ENG}/codex-0.172.0-approval-100x30.txt`, version: '0.172.0' },
        // Wide, and as a phone opens it: its own words wrap there (#6253).
        { file: `${ENG}/approval-command-ordinary-0.180.0-100x30.txt`, version: '0.180.0' },
        { file: `${ENG}/approval-command-narrow-0.180.0-48x45.txt`, version: '0.180.0' },
      ],
    },
  },
  {
    id: 'request-user-input',
    since: '0.174.0',
    sources: ['view:RequestUserInputOverlay'],
    outcome: { read: 'question', captures: sized('request-user-input') },
  },
  {
    id: 'queued-question',
    since: '0.174.0',
    sources: ['view:AsyncQuestions'],
    outcome: {
      read: 'queued',
      captures: [
        { file: `${ENG}/async-question-queued-0.174.0-100x30.txt`, version: '0.174.0' },
        { file: `${ENG}/async-question-queued-0.174.0-windows-100x30.txt`, version: '0.174.0' },
      ],
    },
  },
  {
    id: 'trust',
    since: '0.165.0',
    sources: ['loop:onboarding/trust_directory.rs'],
    outcome: {
      read: 'trust',
      // The names give only the minor: the lowest version it can be.
      captures: [
        { file: `${ENG}/codex-0165-trust-fresh-home.txt`, version: '0.165.0' },
        { file: `${ENG}/codex-0165-open-restricted.txt`, version: '0.165.0' },
        { file: `${ENG}/codex-0166-open-restricted.txt`, version: '0.166.0' },
      ],
    },
  },
  {
    id: 'hooks-review',
    since: '0.163.0',
    sources: ['loop:startup_hooks_review.rs'],
    outcome: { read: 'question', captures: [{ file: `${ENG}/codex-0163-hooks-review.txt`, version: '0.163.0' }] },
  },
  // A turn's failed words, not a pane: read as a quota stop because Needs you rings for it as for one.
  { id: 'capacity', since: '0.172.0', sources: [], outcome: { read: 'quota', captures: [quotaRow('Codex selected model at capacity')] } },
  {
    id: 'usage-limit',
    since: '0.172.0',
    sources: [],
    outcome: {
      read: 'quota',
      captures: [
        'Codex try again at a date',
        'Codex try again at a time',
        'Codex no time',
        'Codex usage limit for a model',
        'Codex workspace out of credits',
        'Codex spend cap',
      ].map(quotaRow),
    },
  },
  {
    id: 'update-prompt',
    since: '0.174.0',
    sources: ['loop:update_prompt.rs'],
    outcome: { read: 'update', captures: sized('update-prompt') },
  },
  {
    id: 'model-migration',
    since: '0.174.0',
    sources: ['loop:model_migration.rs'],
    outcome: { read: 'model', captures: [...sized('model-migration'), ...sized('model-migration-required')] },
  },
  {
    id: 'sign-in',
    since: '0.174.0',
    sources: ['loop:onboarding/auth.rs'],
    outcome: { read: 'sign_in', captures: sized('sign-in') },
  },
  {
    id: 'daemon-mismatch',
    since: '0.174.0',
    sources: ['loop:daemon_recovery.rs'],
    outcome: { read: 'daemon', captures: sized('daemon-mismatch') },
  },
  {
    id: 'windows-sandbox-setup',
    since: '0.174.0',
    sources: ['select:chatwidget/windows_sandbox_prompts.rs'],
    outcome: {
      read: 'sandbox',
      // Windows only: no capture pass runs there.
      fromSource: 'codex-rs/tui/src/chatwidget/windows_sandbox_prompts.rs',
      captures: [fromSource('windows-sandbox'), fromSource('windows-sandbox-fallback')],
    },
  },
  {
    id: 'rate-limit-nudge',
    since: '0.174.0',
    sources: ['select:chatwidget/rate_limits.rs'],
    outcome: { read: 'model', captures: sized('rate-limit-nudge') },
  },
  {
    id: 'workspace-owner-nudge',
    since: '0.174.0',
    // actionable_banner.rs draws the nudge as a picker (its From<ActionableBanner> for SelectionViewParams).
    sources: ['select:chatwidget/rate_limits.rs', 'select:bottom_pane/actionable_banner.rs'],
    outcome: {
      read: 'permission',
      // It needs a real business workspace out of credits.
      fromSource: 'codex-rs/tui/src/chatwidget/rate_limits.rs',
      captures: [fromSource('workspace-owner-nudge')],
    },
  },
  {
    id: 'permissions-request',
    since: '0.174.0',
    sources: [],
    outcome: { read: 'permission', captures: sized('permissions-request') },
  },
  {
    id: 'user-verification',
    since: '0.174.0',
    sources: ['view:UserVerificationView'],
    outcome: {
      read: 'verify',
      // It needs a plugin service and a signed device.
      fromSource: 'codex-rs/tui/src/bottom_pane/user_verification.rs',
      captures: [fromSource('user-verification')],
    },
  },
  {
    id: 'network-terminal-and-patch-approvals',
    since: '0.174.0',
    sources: ['view:ApprovalOverlay'],
    outcome: {
      read: 'permission',
      // The network approval alone: proxy policy refused the host before Codex asked.
      fromSource: 'codex-rs/tui/src/bottom_pane/approval_overlay.rs',
      captures: [fromSource('approval-network'), ...sized('approval-terminal-input'), ...sized('approval-patch')],
    },
  },
  {
    id: 'mcp-approval-and-elicitation',
    since: '0.174.0',
    sources: ['view:McpServerElicitationOverlay'],
    outcome: { read: 'question', captures: [...sized('mcp-tool-approval'), ...sized('mcp-elicitation')] },
  },
  // First seen in 0.174.0, left by #5623 (#5653).
  {
    id: 'plan-implementation',
    since: '0.174.0',
    sources: ['select:chatwidget/plan_implementation.rs'],
    outcome: { read: 'permission', captures: sized('plan-implementation') },
  },
  {
    id: 'safety-recourse',
    since: '0.174.0',
    // app/safety_recourse.rs draws nothing: it sends the picker chatwidget/safety_recourse.rs builds.
    sources: ['select:chatwidget/safety_recourse.rs'],
    outcome: {
      read: 'safety',
      // The Daybreak row needs an eligible account.
      fromSource: 'codex-rs/tui/src/chatwidget/safety_recourse.rs',
      captures: [...sized('safety-recourse'), fromSource('safety-recourse-daybreak')],
    },
  },
  {
    id: 'misalignment',
    since: '0.174.0',
    // app/misalignment_policy.rs opens only what the person opens from the stop (open_misalignment_review: its
    // confirmation and the `What we detected` pager), no wait; the stop is the picker chatwidget/misalignment_policy.rs
    // builds.
    sources: ['select:chatwidget/misalignment_policy.rs'],
    outcome: { read: 'safety', captures: [...sized('misalignment-stopped'), ...sized('misalignment-paused')] },
  },
  {
    id: 'luna-reserve-model-picker',
    since: '0.174.0',
    sources: ['select:chatwidget/luna_reserve_model.rs'],
    outcome: { notAWait: "`/model`'s picker while on Luna Reserve, which the person opens" },
  },
  {
    id: 'permission-discovery',
    since: '0.174.0',
    sources: ['select:chatwidget/permission_discovery.rs'],
    outcome: {
      notAWait:
        "`/permissions`' menu on a remote workspace, which the person opens; `permission_discovery.rs` draws " +
        'nothing of its own',
    },
  },
  {
    id: 'luna-reserve-upsell',
    since: '0.174.0',
    sources: ['select:bottom_pane/actionable_banner.rs'],
    outcome: {
      notAWait:
        'the Luna Reserve and usage-limit upsell (`chatwidget/backend_banners.rs`): the usage-limit stop it comes ' +
        'with rings as a quota stop, on Luna Reserve the work goes on, and its rows buy credits or upgrade, so none ' +
        'is offered (`engines/codex/screen.ts`)',
    },
  },
  {
    id: 'welcome',
    since: '0.174.0',
    sources: ['loop:onboarding/welcome.rs'],
    outcome: {
      notAWait:
        'the header over sign-in, which reads as `sign_in` (`sign-in-0.178.0-*` show it); it never waits on its own',
    },
  },
  {
    id: 'sign-in-gateway',
    since: '0.174.0',
    sources: ['select:onboarding/gateway.rs'],
    outcome: { notAWait: "sign-in's sub-steps, which the person enters from its `Sign in another way`" },
  },
  {
    id: 'startup-draft',
    since: '0.174.0',
    sources: ['loop:startup_draft.rs'],
    outcome: { notAWait: 'the composer Codex draws while it starts, under every 0.178.0 launch capture' },
  },
  {
    id: 'backend-selection',
    since: '0.174.0',
    sources: ['loop:app/backend_selection.rs'],
    outcome: {
      notAWait:
        'a new chat on another backend, which the person starts; Harness runs one local backend (`--no-daemon`)',
    },
  },
  {
    id: 'resume-and-fork',
    since: '0.174.0',
    sources: ['loop:resume_picker.rs', 'loop:cwd_prompt.rs', 'loop:unarchive_prompt.rs'],
    outcome: {
      notAWait:
        'the picker is person-started (`codex resume` with no id, `/resume`); Harness resumes an agent in its own ' +
        'folder, so the cwd prompt shows only if it moved; Harness unarchives a thread before it resumes it ' +
        '(engines/codex/adoption.ts)',
    },
  },
  {
    id: 'setup-imports',
    since: '0.174.0',
    sources: ['loop:external_agent_config_migration/mod.rs', 'loop:external_agent_config_migration/source.rs'],
    outcome: { notAWait: 'its only sender is `/import`, which the person types' },
  },
  // New in 0.178.0's sources: none a wait on the person but the failed reconnect.
  {
    id: 'agents-overview-loading',
    since: '0.178.0',
    sources: ['loop:app/agents_overview_loading.rs'],
    outcome: { notAWait: 'a transient "Loading task…", with no choice' },
  },
  {
    id: 'cloud-switch-wait',
    since: '0.178.0',
    sources: ['loop:app/cloud_switch_wait.rs'],
    outcome: { notAWait: "a Cloud switch's progress; Cloud only" },
  },
  {
    id: 'cloud-skill-download',
    since: '0.178.0',
    sources: ['loop:app/event_dispatch.rs'],
    outcome: { notAWait: "a Cloud skill download's cancel listener, while the turn is in flight" },
  },
  {
    id: 'exit-confirm',
    since: '0.178.0',
    sources: ['select:app/reconnect.rs'],
    outcome: { notAWait: '"Exit Codex?", opened by the person\'s Exit' },
  },
  {
    id: 'app-server-reconnect',
    since: '0.178.0',
    sources: ['select:chatwidget/reconnect.rs'],
    outcome: {
      read: 'daemon',
      // Mid-session, once a person's own codex in a pane lost its background server; Harness's own launch has
      // --no-daemon.
      fromSource: 'codex-rs/tui/src/chatwidget/reconnect.rs',
      captures: [fromSource('reconnect')],
    },
  },
  // A question and an approval in a pane too low for their answers (#6258), told with none of them.
  {
    id: 'question-answers-hidden',
    since: '0.180.0',
    sources: [],
    outcome: { read: 'question', captures: low(['three-0.180.0-80x10', 'three-0.180.0-42x12', 'four-0.180.0-80x24', 'four-0.180.0-80x8']) },
  },
  {
    id: 'approval-answers-hidden',
    since: '0.180.0',
    sources: [],
    outcome: { read: 'permission', captures: low(['command-0.180.0-42x12']) },
  },
  {
    id: 'cloud-plugins',
    since: '0.178.0',
    sources: ['select:chatwidget/cloud_plugins.rs'],
    outcome: { notAWait: '`/plugins` in Cloud, which the person starts' },
  },
  {
    id: 'persistent-model-picker',
    since: '0.178.0',
    sources: ['select:chatwidget/model_popup_state.rs'],
    outcome: { notAWait: "`/persistent`'s or a bare `/goal`'s model picker, which the person starts" },
  },
  {
    id: 'dot-reactions',
    since: '0.178.0',
    sources: ['select:dot/reactions.rs'],
    outcome: { notAWait: 'the Dot reaction picker, which the person starts' },
  },
]
