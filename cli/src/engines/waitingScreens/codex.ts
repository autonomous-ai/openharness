// Codex's waiting screens ledger (#5625). Only the check's spec (codex.spec.ts) imports it. A new screen's entry comes
// with its capture and reader, or its reason, as docs/engines.md "Verifying a new Claude Code or Codex version" says.
import type { Capture, Screen } from './ledger.js'

const ENG = 'engines/codex/__fixtures__'
// codex-rs protocol/src/error.rs strings, "as in Codex 0.172's binary" (the module's doc).
const quotaRow = (key: string): Capture => ({ file: 'cable/__fixtures__/quotaStops.ts', export: 'QUOTA_CASES', key, version: '0.172.0' })
// #5623 captures and reads these on its pinned Codex; open is allowed only at or before the baseline.
const open = (id: string, sources: readonly string[]): Screen => ({ id, since: '0.174.0', sources, outcome: { open: '#5623' } })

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
      ],
    },
  },
  // Its only capture, lib/__fixtures__/question-codex.txt, states no Codex version (Leader01, 2026-12-17).
  open('request-user-input', ['view:RequestUserInputOverlay']),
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
  open('update-prompt', ['loop:update_prompt.rs']),
  open('model-migration', ['loop:model_migration.rs']),
  open('sign-in', ['loop:onboarding/auth.rs']),
  open('daemon-mismatch', ['loop:daemon_recovery.rs']),
  open('windows-sandbox-setup', ['select:chatwidget/windows_sandbox_prompts.rs']),
  open('rate-limit-nudge', ['select:chatwidget/rate_limits.rs']),
  open('permissions-request', []),
  open('user-verification', ['view:UserVerificationView']),
  open('network-terminal-and-patch-approvals', ['view:ApprovalOverlay']),
  open('mcp-approval-and-elicitation', ['view:McpServerElicitationOverlay']),
  open('resume-and-fork', ['loop:resume_picker.rs', 'loop:cwd_prompt.rs', 'loop:unarchive_prompt.rs']),
  open('setup-imports', ['loop:external_agent_config_migration/mod.rs', 'loop:external_agent_config_migration/source.rs']),
]
