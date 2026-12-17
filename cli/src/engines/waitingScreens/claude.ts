// Claude Code's waiting screens (#5625): each screen Harness names, the CHANGELOG sources it maps, and its outcome.
// Only the check's spec (claude.spec.ts) imports it. A new screen's entry comes with its capture and reader, or its
// reason, as docs/engines.md says ("Verifying a new Claude Code or Codex version"). Capture paths are under cli/src;
// each capture's version is stated from its file name, its README or the banner it shows.
import type { Capture, Screen } from './ledger.js'

const ENG = 'engines/claude/__fixtures__'
const capture = (file: string, version: string): Capture => ({ file, version })
const sizes = (name: string, version: string, shapes: readonly string[]) =>
  shapes.map((shape) => capture(`${ENG}/${name}-${version}-${shape}.txt`, version))
// #5622 captures and reads these on the pinned Claude Code; each `since` is the first CHANGELOG
// version #5622 gives, else the baseline (2.1.351).
const open = (id: string, since: string, sources: readonly string[] = []): Screen => ({ id, since, sources, outcome: { open: '#5622' } })

export const CLAUDE_SCREENS: readonly Screen[] = [
  {
    id: 'tool-permission',
    since: '2.1.232',
    sources: [],
    outcome: {
      read: 'permission',
      // 2.1.232 by the banner each shows.
      captures: [capture('lib/__fixtures__/permission-claude.txt', '2.1.232'), capture('lib/__fixtures__/permission-claude-edit.txt', '2.1.232')],
    },
  },
  {
    id: 'ask-user-question',
    since: '2.1.339',
    sources: [],
    // The whole (not cut) 2.1.339 captures, as the fixture README marks them.
    outcome: {
      read: 'question',
      captures: [
        capture(`${ENG}/question-2opt-2.1.339-60x13.txt`, '2.1.339'),
        capture(`${ENG}/question-3opt-2.1.339-60x19.txt`, '2.1.339'),
        capture(`${ENG}/question-4opt-2.1.339-60x24.txt`, '2.1.339'),
        capture(`${ENG}/question-multi-2.1.339-60x26.txt`, '2.1.339'),
        capture(`${ENG}/question-tabs-2.1.339-60x24.txt`, '2.1.339'),
      ],
    },
  },
  { id: 'trust', since: '2.1.347', sources: [], outcome: { read: 'trust', captures: sizes('trust', '2.1.347', ['100x30', '80x24', '60x20']) } },
  { id: 'sign-in', since: '2.1.347', sources: [], outcome: { read: 'sign_in', captures: sizes('sign-in', '2.1.347', ['100x30', '80x24', '60x20']) } },
  {
    id: 'account',
    since: '2.1.339',
    sources: ['2.1.339:83e979b7'],
    outcome: {
      read: 'account',
      fromSource: 'transcribed from a screenshot of Claude Code 2.1.347 (#5479)',
      captures: [{ file: 'lib/__fixtures__/takeoverScreens.ts', export: 'CLAUDE_ACCOUNT_PROMPT', version: '2.1.347' }],
    },
  },
  {
    id: 'usage-limit-menu',
    since: '2.1.346',
    sources: [],
    outcome: { read: 'question', captures: sizes('usage-limit-menu', '2.1.346', ['100x30', '80x24', '60x20']) },
  },
  // The dangerous `rm` prompt that blocks the command by itself after 2 minutes (#5599), not auto mode's blocked-action
  // prompt, which #5622 reads.
  {
    id: 'dangerous-rm-prompt',
    since: '2.1.347',
    sources: [],
    outcome: {
      read: 'permission',
      captures: [
        capture(`${ENG}/autoblock-2.1.347-100x30.txt`, '2.1.347'),
        capture(`${ENG}/autoblock-ticked-2.1.347-100x30.txt`, '2.1.347'),
        capture(`${ENG}/autoblock-2.1.347-60x30.txt`, '2.1.347'),
      ],
    },
  },
  open('managed-settings-approval', '2.1.232'),
  open('mcp-json-approval', '2.1.246'),
  open('external-imports-approval', '2.1.284'),
  open('api-key-approval', '2.1.304'),
  open('bypass-permissions-warning', '2.1.351'),
  open('costly-resume-warning', '2.1.304'),
  open('usage-credits-and-model-consent', '2.1.208'),
  open('usage-reset-after-sleep', '2.1.351'),
  open('auto-mode-blocked-action', '2.1.347', ['2.1.347:08c425a4']),
  open('mcp-elicitation', '2.1.76'),
  open('mcp-sign-in', '2.1.288', ['2.1.349:23c08138']),
  open('sandbox-network-host', '2.1.351'),
  open('cross-session-message-held', '2.1.224'),
  open('teammate-and-background-prompts', '2.1.248'),
]
