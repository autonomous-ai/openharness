// Claude Code's waiting screens (#5625): each screen Harness names, the CHANGELOG and binary sources it maps (#5640),
// and its outcome.
// Only the check's spec (claude.spec.ts) and the lister import it. A new screen's entry comes with its capture and reader, or its
// reason, as docs/engines.md says ("Verifying a new Claude Code or Codex version"). Capture paths are under cli/src;
// each capture's version is stated from its file name, its README or the banner it shows.
import type { Capture, Screen } from './ledger.js'

const ENG = 'engines/claude/__fixtures__'
const capture = (file: string, version: string): Capture => ({ file, version })
const sizes = (name: string, version: string, shapes: readonly string[]) =>
  shapes.map((shape) => capture(`${ENG}/${name}-${version}-${shape}.txt`, version))
// #5622's screens: each `since` is the first CHANGELOG version #5622 gives, else the baseline (2.1.351). A from-source
// fixture is drawn from the 2.1.351 binary's strings where no fake account reaches the screen; the fixture README names
// each string's byte offset.
const FROM_SOURCE = "the Claude Code 2.1.351 binary's strings (#5622)"
const fromSource = (name: string): Capture => capture(`${ENG}/${name}-2.1.351-from-source.txt`, '2.1.351')
// #5640's from-source fixtures, built the same way.
const FROM_SOURCE_5640 = "the Claude Code 2.1.351 binary's strings (#5640)"
// #5648's, the same way from the linux-x64 package's binary.
const FROM_SOURCE_5648 = "the Claude Code 2.1.351 linux-x64 binary's strings (#5648)"
const SHAPES = ['100x30', '80x24', '60x20']

export const CLAUDE_SCREENS: readonly Screen[] = [
  {
    id: 'tool-permission',
    since: '2.1.232',
    // 2.1.351's `A hook run for this remote session requires confirmation` (#5648) is only the notice of a permission ask
    // a remote session sends its client, which draws this prompt; no title, rows or footer of its own (linux-x64
    // 103550211, 103550270, 109221281).
    sources: ['need:51e8d999'],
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
  {
    id: 'trust',
    since: '2.1.347',
    sources: [],
    words: ['Yes, I trust this folder'],
    outcome: { read: 'trust', captures: [...sizes('trust', '2.1.347', ['100x30', '80x24', '60x20']),
      ...['trust', 'trust-repository', 'trust-worktree', 'trust-home-repository'].flatMap((name) => sizes(name, '2.1.358', ['220x50', '80x24', '28x60'])),
      ...['trust-home', 'trust-permissions', 'trust-worktree-permissions'].flatMap((name) => sizes(name, '2.1.358', ['80x24']))] },
  },
  {
    id: 'added-folder-trust',
    since: '2.1.358',
    sources: [],
    words: ['Yes, add it'],
    outcome: { read: 'trust', captures: [...sizes('add-dir', '2.1.358', ['220x50', '80x24', '28x60']), ...sizes('add-dir-typed', '2.1.358', ['80x24'])] },
  },
  {
    id: 'sign-in',
    since: '2.1.347',
    sources: [],
    words: ['Select login method:'],
    outcome: { read: 'sign_in', captures: sizes('sign-in', '2.1.347', ['100x30', '80x24', '60x20']) },
  },
  {
    id: 'first-run-theme',
    since: '2.1.358',
    sources: [],
    words: ['Choose the text style that looks best with your terminal'],
    outcome: { read: 'sign_in', captures: sizes('first-run-theme', '2.1.358', ['220x50', '80x24', '28x60']) },
  },
  {
    id: 'account',
    since: '2.1.339',
    sources: ['2.1.339:83e979b7'],
    outcome: {
      read: 'account',
      fromSource: `transcribed from a screenshot of Claude Code 2.1.347 (#5479), and ${FROM_SOURCE}`,
      captures: [
        { file: 'lib/__fixtures__/takeoverScreens.ts', export: 'CLAUDE_ACCOUNT_PROMPT', version: '2.1.347' },
        fromSource('account'),
      ],
    },
  },
  {
    id: 'usage-limit-menu',
    since: '2.1.346',
    sources: [],
    outcome: { read: 'question', captures: sizes('usage-limit-menu', '2.1.346', ['100x30', '80x24', '60x20']) },
  },
  // The dangerous `rm` prompt that blocks the command by itself after 2 minutes (#5599), not auto mode's blocked-action
  // prompt below. #5622 captured it again on 2.1.351, in bypass mode.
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
        ...sizes('autoblock', '2.1.351', ['100x30', '80x24', '60x30', '60x20']),
        capture(`${ENG}/autoblock-ticked-2.1.351-100x30.txt`, '2.1.351'),
      ],
    },
  },
  {
    id: 'managed-settings-approval',
    since: '2.1.232',
    sources: [],
    words: ['Managed settings require approval'],
    outcome: { read: 'org_settings', fromSource: FROM_SOURCE, captures: [fromSource('org-settings')] },
  },
  // One server and the pick of several.
  {
    id: 'mcp-json-approval',
    since: '2.1.246',
    sources: [],
    words: ['Continue without using this MCP server'],
    outcome: {
      read: 'trust',
      captures: [...sizes('mcp-approve-one', '2.1.351', SHAPES), ...sizes('mcp-approve-several', '2.1.351', SHAPES)],
    },
  },
  {
    id: 'external-imports-approval',
    since: '2.1.284',
    sources: [],
    words: ['Allow external CLAUDE.md file imports?'],
    outcome: { read: 'trust', captures: sizes('claudemd-external-imports', '2.1.351', SHAPES) },
  },
  {
    id: 'api-key-approval',
    since: '2.1.304',
    sources: [],
    words: ['Detected a custom API key in your environment'],
    outcome: { read: 'api_key', captures: sizes('apikey-approve', '2.1.351', SHAPES) },
  },
  {
    id: 'bypass-permissions-warning',
    since: '2.1.351',
    sources: [],
    words: ['WARNING: Claude Code running in Bypass Permissions mode'],
    outcome: { read: 'bypass', captures: sizes('bypass-warning', '2.1.351', SHAPES) },
  },
  {
    id: 'costly-resume-warning',
    since: '2.1.304',
    sources: [],
    // The second is 2.1.358's, read as a question: the next entry.
    words: ['Continue this conversation?', 'Resume this conversation?'],
    outcome: { read: 'resume', fromSource: FROM_SOURCE, captures: [fromSource('resume')] },
  },
  {
    id: 'resume-idle-conversation',
    since: '2.1.358',
    sources: [],
    words: ['Resume this conversation?'],
    outcome: { read: 'question', captures: sizes('idle-resume', '2.1.358', ['220x50', '80x24', '80x5', '28x60']) },
  },
  // The model-consent dialog. The trial-ended menu, its sibling in the same strings, reads as a question: trial-ended.
  {
    id: 'usage-credits-and-model-consent',
    since: '2.1.208',
    sources: [],
    words: ['now runs on usage credits. Switch models?'],
    outcome: { read: 'credits', fromSource: FROM_SOURCE, captures: [fromSource('credits')] },
  },
  {
    id: 'trial-ended',
    since: '2.1.351',
    sources: [],
    outcome: { read: 'question', fromSource: FROM_SOURCE, captures: [fromSource('trial-ended')] },
  },
  {
    id: 'usage-reset-after-sleep',
    since: '2.1.351',
    sources: [],
    outcome: {
      notAWait:
        'in a pane, `Your usage limit has reset` is one status line over a ready prompt, with no second line of ' +
        'its own, and sending a prompt answers it as at any ready prompt; outside a pane the hook\'s ' +
        '`quota_auto_resume_stale` rings it',
    },
  },
  // Auto mode's own prompt after Claude stops without a blocked action (2.1.347:08c425a4). #5622's autoblock captures
  // are the dangerous `rm` prompt in bypass mode (dangerous-rm-prompt above), not this one.
  {
    id: 'auto-mode-blocked-action',
    since: '2.1.347',
    sources: ['2.1.347:08c425a4'],
    outcome: {
      notAWait:
        'drawn after the turn has stopped, over a ready prompt: the same `ctrl+x y` / `ctrl+x o` notice as the ' +
        'sandbox host (2.1.347 CHANGELOG; sandbox-network-blocked-notice-2.1.351-100x30.txt); the stop already ' +
        'rings and the person can type',
    },
  },
  {
    id: 'mcp-elicitation',
    since: '2.1.76',
    sources: [],
    words: ['requests your input'],
    outcome: {
      read: 'mcp_input',
      captures: [...sizes('mcp-elicitation-form', '2.1.351', SHAPES), ...sizes('mcp-elicitation-url', '2.1.351', SHAPES),
        // Each step of a form, and the URL's wait for the server after its Accept (#6154).
        ...['form-text', 'form-choice', 'form-choice-expanded', 'url', 'url-waiting'].flatMap((name) =>
          sizes(`mcp-elicitation-${name}`, '2.1.358', ['80x24', '40x24'])),
        ...['form-text-typed', 'form-text-required', 'form-text-on-accept', 'form-text-on-decline', 'form-choice-picked']
          .flatMap((name) => sizes(`mcp-elicitation-${name}`, '2.1.358', ['80x24']))],
    },
  },
  // Asked as an AskUserQuestion.
  {
    id: 'mcp-sign-in',
    since: '2.1.288',
    sources: ['2.1.349:23c08138'],
    outcome: { read: 'question', captures: sizes('mcp-signin-midcall', '2.1.351', SHAPES) },
  },
  {
    id: 'sandbox-network-host',
    since: '2.1.351',
    sources: [],
    outcome: {
      notAWait:
        'the host is refused and a notice is left (`Blocked <host> · … ctrl+x y to always allow`) while the ' +
        'turn goes on (sandbox-network-blocked-notice-2.1.351-100x30.txt)',
    },
  },
  {
    id: 'cross-session-message-held',
    since: '2.1.224',
    // The binary's wait line for this screen (#5648), read as `held_message`: it rings with its kind's fixed line and
    // carries no sender name or text.
    sources: ['need:dbcbac90'],
    words: ['Held message from another session'],
    outcome: { read: 'held_message', captures: sizes('cross-session-held', '2.1.351', SHAPES) },
  },
  // A teammate's prompt in its lead's pane.
  {
    id: 'teammate-and-background-prompts',
    since: '2.1.248',
    sources: [],
    outcome: { read: 'permission', captures: sizes('teammate-permission', '2.1.351', ['100x30', '120x34', '60x20']) },
  },
  {
    id: 'auto-mode-cant-check',
    since: '2.1.351',
    sources: [],
    words: ['You can stay in auto mode and approve each action'],
    outcome: { read: 'auto_mode', captures: [capture(`${ENG}/auto-mode-cant-check-2.1.351-100x30.txt`, '2.1.351')] },
  },
  {
    id: 'fullscreen-offer',
    since: '2.1.351',
    sources: [],
    words: ['Try the new fullscreen renderer?'],
    outcome: { read: 'renderer', captures: sizes('fullscreen-offer', '2.1.351', SHAPES) },
  },
  // Its view scrolled up over its permission or question, which waits below the edge (#6144).
  {
    id: 'scrolled-away',
    since: '2.1.358',
    sources: [],
    outcome: { read: 'scrolled', captures: ['permission-up-2.1.358-80x24', 'permission-up-2.1.358-100x30', 'permission-up-2.1.358-43x40',
      'permission-pageup-2.1.358-100x30', 'permission-pageup-2.1.358-43x40', 'permission-pageup-first-2.1.358-80x24',
      'question-up-2.1.358-80x24', 'question-up-2.1.358-100x30', 'question-pageup-2.1.358-80x24']
      .map((name) => capture(`${ENG}/scrolled-${name}.txt`, '2.1.358')) },
  },
  // Its permission or question over a draft in its box, which keys go into (#6173): its footer's words are in each binary
  // from 2.1.339 on, by #6173's look through the versions; captured on 2.1.358.
  {
    id: 'over-draft',
    since: '2.1.339',
    sources: [],
    words: ['Send or clear your message to answer'],
    outcome: { read: 'draft', captures: ['permission-2.1.358-160x50', 'permission-2.1.358-100x30', 'permission-2.1.358-80x24',
      'permission-2.1.358-40x24', 'question-2.1.358-160x50', 'question-2.1.358-80x24', 'question-2.1.358-40x24',
      // With a notice on the row over the box (#6218).
      'permission-effort-2.1.358-80x24', 'permission-effort-2.1.358-50x24', 'permission-effort-2.1.358-40x24', 'permission-effort-2.1.358-30x24',
      'permission-effort-2.1.358-28x24', 'permission-effort-2.1.358-24x24',
      'question-effort-2.1.358-80x24', 'question-effort-2.1.358-40x24', 'permission-ultracode-2.1.358-80x24', 'permission-ultracode-2.1.358-40x24',
      'permission-notice-2.1.358-80x24', 'permission-notice-2.1.358-40x24', 'permission-tall-2.1.358-80x24',
      'permission-notebook-2.1.358-80x24', 'permission-edit-2.1.358-80x13', 'permission-mcp-2.1.358-80x24', 'question-tabs-2.1.358-80x24',
      // An MCP server's form or URL, whose sentence ends on `esc to decline` (#6222).
      'form-2.1.358-80x24', 'form-effort-2.1.358-80x24', 'form-effort-2.1.358-64x24', 'form-effort-2.1.358-40x24', 'form-effort-2.1.358-28x24',
      'url-effort-2.1.358-80x24', 'url-effort-2.1.358-40x24',
      // A plan it does not draw until the box is empty (#6222).
      'plan-2.1.358-80x24', 'plan-effort-2.1.358-160x50', 'plan-effort-2.1.358-80x24', 'plan-effort-2.1.358-40x24', 'plan-effort-2.1.358-28x24',
      'plan-effort-2.1.358-24x24', 'plan-two-rows-2.1.358-80x24', 'plan-queued-2.1.358-80x24', 'plan-long-2.1.358-80x24',
      'plan-band-2.1.358-80x24', 'plan-band-tall-2.1.358-80x24', 'plan-band-tall-2.1.358-40x24']
      .map((name) => capture(`${ENG}/draft-${name}.txt`, '2.1.358')) },
  },
  // A question and a permission in a pane too low for their answers (#6258), told with none of them. Claude Code puts the
  // words of its `+2 more options` together as it draws them, so its binary holds none to look for, and a permission says
  // nothing at all: each new version is captured (docs/engines.md).
  {
    id: 'question-answers-hidden',
    since: '2.1.339',
    sources: [],
    outcome: { read: 'question', captures: [capture(`${ENG}/question-2opt-2.1.339-60x13.txt`, '2.1.339'),
      ...sizes('low-question', '2.1.358', ['80x12', '80x10', '80x6', '42x9']), ...sizes('low-question-long', '2.1.358', ['42x39']),
      ...sizes('low-ticks', '2.1.358', ['80x12', '80x10', '42x12'])] },
  },
  {
    id: 'permission-answers-hidden',
    since: '2.1.357',
    sources: [],
    outcome: { read: 'permission', captures: [...sizes('permission-rows-cut', '2.1.357', ['80x10']),
      ...sizes('low-permission', '2.1.358', ['80x10', '80x8', '80x6', '42x9'])] },
  },
  // The iTerm2-or-tmux choice (`needs_it2_setup`), first a warning on the `it2` CLI.
  {
    id: 'teammate-setup',
    since: '2.1.186',
    sources: ['2.1.186:4b7ecf68', 'need:214286fc', 'need:89b3a104'],
    outcome: { read: 'question', captures: sizes('teammate-setup', '2.1.351', SHAPES) },
  },
  {
    id: 'session-goal-proposal',
    since: '2.1.351',
    sources: ['need:00091cac'],
    outcome: { read: 'question', fromSource: FROM_SOURCE_5640, captures: [fromSource('session-goal-proposal')] },
  },
  // Each computer-use action's allow or deny. 2.1.243 is the first listed bullet that names its dialog. The binary's
  // `Claude wants to use these apps` (need:d422aa8f) is not mapped: it sits among the computer-use module's literals,
  // apart from the dialog's own strings (the 88131xxx cluster), and where it is drawn is unknown, so it stays a baseline
  // source (#5640).
  {
    id: 'computer-use-approval',
    since: '2.1.243',
    sources: ['2.1.243:c5b8f8e9', '2.1.335:5d7d227e', '2.1.345:5e954ec7', 'need:66e479fa', 'need:86fc7742'],
    outcome: { read: 'question', fromSource: FROM_SOURCE_5640, captures: [fromSource('computer-use-approval')] },
  },
  // A teammate in a pane of its own, held until its lead allows a sandboxed host.
  {
    id: 'teammate-network-host',
    since: '2.1.351',
    sources: ['need:bc5985b1'],
    outcome: {
      notAWait:
        'the teammate\'s composer stays ready under its `Waiting for team lead approval` box, its turn going on ' +
        '(teammate-network-host-2.1.351-100x30.txt); the approval is answered in the lead\'s pane, which already ' +
        'rings as an approval with its own title and rows (teammate-network-host-lead-2.1.351-100x30.txt)',
    },
  },
  // Asked in the local pane at `claude --cloud`'s launch, before the cloud session starts; the hooks question is the one
  // whose strings sit together in full.
  {
    id: 'cloud-launch-question',
    since: '2.1.351',
    sources: ['need:23ea736e'],
    outcome: { read: 'question', fromSource: FROM_SOURCE_5640, captures: [fromSource('cloud-launch-question')] },
  },
  // The setup scan's proposal, ready or with flagged rules: one screen.
  {
    id: 'auto-mode-setup-review',
    since: '2.1.351',
    sources: ['need:8f5c567e', 'need:0c74d64a'],
    outcome: {
      read: 'question',
      captures: [...sizes('auto-mode-setup-review', '2.1.351', SHAPES), ...sizes('auto-mode-setup-review-flagged', '2.1.351', SHAPES)],
    },
  },
  // Drawn at the launch; its footer turns to `Not answered yet` once a paste is dropped, captured at 100x30.
  {
    id: 'auto-mode-default-offer',
    since: '2.1.351',
    sources: ['need:5890aa6b'],
    outcome: {
      read: 'question',
      captures: [...sizes('auto-mode-default-offer', '2.1.351', SHAPES), capture(`${ENG}/auto-mode-default-offer-paste-2.1.351-100x30.txt`, '2.1.351')],
    },
  },
  // Waits for the answer since 2.1.341, by a Fixed bullet the lister does not list. Read as `credits`: continuing turns on
  // usage credits, which `Stay in auto mode?` would not say.
  {
    id: 'auto-mode-billing-notice',
    since: '2.1.341',
    sources: ['need:5be4ad3a'],
    words: ['Auto mode switched to its built-in safety check'],
    outcome: { read: 'credits', fromSource: FROM_SOURCE_5640, captures: [fromSource('auto-mode-billing-notice')] },
  },
  // Turning computer use on or off, drawn in this session's pane when it is enabled from `/mcp` or a mod asks for it. At
  // a short pane, its notice (103556053), read whole.
  {
    id: 'computer-use-toggle',
    since: '2.1.351',
    sources: ['need:f9c91ac0'],
    outcome: { read: 'question', fromSource: FROM_SOURCE_5648,
      captures: [fromSource('computer-use-toggle'), fromSource('computer-use-toggle-too-small')] },
  },
  // Ultraplan's choice to run in the cloud, drawn in this session's pane as a prompt runs `/ultraplan`. Read by its title
  // alone (106323881): its rows are unknown, as `/ultraplan` is held back by a server-side gate and no string names them.
  {
    id: 'ultraplan-cloud-choice',
    since: '2.1.351',
    sources: ['need:4b74f6bf'],
    outcome: { read: 'question', fromSource: FROM_SOURCE_5648, captures: [fromSource('ultraplan-cloud-choice')] },
  },
  // Remote Control's offer when `/send-to-project` finds it off, drawn in this session's pane. Its siblings `confirm:
  // turning Remote Control on to send`, `choose: the project this session is sent to` and `confirm: the message sent to
  // the project` (103550169, 103553669, 103553458) are grandfathered with the rest.
  {
    id: 'remote-control-send-choice',
    since: '2.1.351',
    sources: ['need:1bb8fc0e'],
    outcome: { read: 'question', fromSource: FROM_SOURCE_5648, captures: [fromSource('remote-control-send-choice')] },
  },
]
