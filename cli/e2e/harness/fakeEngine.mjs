// A deterministic stand-in for Claude Code and Codex, run inside a real tmux pane by the daemon
// under test. It behaves the way the daemon depends on the real CLIs behaving, and nothing more:
//
//   - answers `--version` / `--help` probes;
//   - as `codex app-server`, reads its stdin, answers nothing and ends when that stdin ends (in a home with an account,
//     its limits: fakeEngineAccounts.mjs);
//   - as a one-shot, `claude --print …` or `codex exec …`, does the same, and Codex's exits 1;
//   - as `codex queue --thread <id> --message=<text>`, notes the call under the test's root, in `codex-queue` or the
//     config's `queueLedger` (the ChatGPT app's own CLI notes apart), when that thread's rollout is in its CODEX_HOME,
//     else exits 1 having noted nothing, as 0.167 does;
//   - as `claude plugin …`, adds Harness's local marketplace folder, and installs, turns on and off, uninstalls and lists
//     the harness-device plugin as 2.1.326 does, noting each call in `claude-plugin-calls` under the test's root
//     (`claudePlugin`);
//   - as `claude -p … --input-format stream-json`, answers the `initialize` control request with its `/model` and `/`
//     lists as 2.1.x does on a subscription, and ends when its stdin ends (`answerClaudeLists`);
//   - runs the hooks its own settings carry, as the real CLIs run them: the commands the daemon
//     installed (lib/hooks.ts), through a shell, from inside the pane, with the event on stdin, killed at
//     their timeout and waited for. So the real `hook/notify.mjs` is what reaches the daemon, with its
//     500 ms deadline and its offline registry writes, and the daemon's pane/process binding is
//     exercised for real. Beyond the session and prompt events, as the facts files beside
//     docs/plans/2026-11-16-hook-driven-agent-status-plan.md say the real ones run them: both run Stop after a
//     finished turn's answer (Codex before its task_complete) and none after an interrupt or an error; Codex runs
//     Interrupt before a stopped turn's turn_aborted; a question runs PreToolUse (AskUserQuestion, request_user_input)
//     before its dialog (Claude Code's call is in its transcript by then: see `askQuestion`); a permission runs PermissionRequest, Codex's before its dialog, Claude Code's beside it (and
//     for AskUserQuestion's dialog too); Claude Code runs Elicitation before an MCP server's input dialog, Notification
//     after a permission or input dialog waited 6 s, and SubagentStart and SubagentStop for its subagents, with what still
//     runs beside its lead in `background_tasks` on each Stop and SubagentStop (see `inBackground`). Codex runs no subagent hook: Harness installs none for it;
//   - draws a composer, turns on bracketed paste, and treats Enter as submit; Codex shades its composer as 0.162 does on
//     a dark pane, or not with `unshadedComposer` in its config, as in a pane that answers no background query;
//   - writes its conversation to a transcript in the engine's real record shapes, so the daemon's
//     normalizers, turn lifecycle, chips and attach read are exercised for real.
//
// A prompt can carry directives that script the turn: `!slow <ms>` holds the answer back, `!until <name>` until the
// test writes `<name>.release` in the root (a minute at most), as an agent's turn goes on while a command it runs works,
// and answers with that file's text when it holds any, so a test can give the turn's exact last answer; while it
// holds, `<name>.permit` asks permission to run that file's command at once, its Notification without the 6 s wait, as
// a dialog the person has left (a scenario's needs-input step), and once it is answered the turn goes on until its
// release file, answering with its text, or as `!permit`'s when it holds none,
// `!tool <command>` runs a tool call first, `!background <command>` (Claude Code) starts the command in the background as
// its Bash tool's `run_in_background` does, as the engine's own direct child, and ends the turn while it runs (Codex: a
// command it goes on without, its child too, counted on its screen until it ends: see `leftRunning`), `!commentary <text>` (Codex) says what it is about to do in a message of its own first,
// `!grow <MiB>` appends that much compaction history
// before answering (the transcripts that crashed the daemon on 2026-10-03), `!hold` leaves the turn
// open until the next prompt, `!holdtool <command>` leaves it open with that tool still running (an
// interrupt then writes the tool's aborted output before the turn's end, as the CLIs do), `!ask` asks the person which drink they would like in the engine's own
// dialog and answers with their choice (Claude Code's "Type something." row takes a typed answer too; `!askmenu`, Claude
// Code: the same in the words of its limit menu;
// `!askmany`, Claude Code: which toppings, a multiSelect question of six; `!askcut`, Claude Code: which region, four
// options, its dialog drawn with its top cut off as in a pane too short for it, and `!askcutother` the same drawing whose
// hook is told another question), `!permit <command>` asks permission to run a command the way
// the engine does and runs it only if allowed, `!flood <KiB>` prints that much to the terminal, in
// numbered lines, the way a build log or a long diff does, `!clear` starts a new conversation in the
// same pane as Claude Code's `/clear` and Codex's `/new` do, `!resume <session id>` leaves it for another conversation of
// its home as both CLIs' `/resume` does (with none by that id it says so and stays), `!compact` compacts the conversation as
// `/compact` does (a real `/compact` (Claude Code) is written exactly as Claude Code writes it, with no turn) (and Claude Code then announces the same session again), `!goalloop <condition>`
// (Claude Code) works on after its first stop because the /goal hook refused it (`!goalpause <condition>`:
// refused, and the goal paused with no further output), `!compactmid` compacts in the
// middle of a turn as an automatic compaction does, `!version` answers with the version this
// process is, `!env <prefix>[,<prefix>…]` with the names of the variables in its environment that start with a
// prefix (never their values), as an agent that reads its own environment can, `!goal` and `!goal done`
// (Codex) start and achieve a goal the way Codex 0.160 shows one under its composer, `!browse` (Codex) leaves Codex browsing its transcript in its default fullscreen
// mode, and `!browse scrollback` in its scrollback mode, `!transcript` (Claude Code) leaves it in its
// transcript view, as ctrl+o does, `!overlay` (Codex) in its transcript overlay, as ctrl+t does in its
// scrollback mode, `!search` searching its prompt history, as ctrl+r does, `!config` (Claude Code) in its
// settings and `!center` (Codex) in its agent command center, screens the daemon has no name for,
// `!permitnext <command>` keeps its turn open and asks permission to run the command the moment a
// message is pasted, before its Enter (a request arriving mid-turn), `!permitpicture <n> <command>` the moment n pictures
// stand in the box, or with 0 at the paste behind them (see `pasteImage`; Claude Code's then stays over the box: see
// `overBox`), `!latestart` (with `submissionGate` in the config) takes the prompt off the composer and holds its turn's
// start, the prompt hook and the record, until the test's release file exists, as a CLI does whose hooks or first record are slow, `!latestop` (Claude
// Code) has its Stop and the next prompt's hook reach the daemon only after that prompt's turn is on disk (see
// `lateStop`), `!heldstop` has the turn's Stop reach the daemon only once the test writes `held-stop.release`, alone or
// before another directive (`!heldstop !permit printf hi`), `!lagwrite` (Claude Code) writes its turn to the transcript
// only once its Stop has returned, each record with the time it was made, as a transcript the daemon reads after the
// Stop came (Claude Code's own docs: the transcript may lag behind; a loaded machine reads it late), `!fail`
// (Codex) ends the turn in an error, with no Stop (`!fail capacity` and `!fail usage` in Codex's words for those,
// `!fail nudge` draws the rate-limit nudge before it writes that turn, once the test writes `nudge.release`), and
// (Claude Code) on an overloaded API, with a StopFailure (`server_error`) and no Stop, `!limit [five_hour|weekly|model|old]
// [upgrade|credits|funds]` ends it at a usage limit in the engine's own record and words (fakeEngineLimits.mjs), with no
// Stop: Claude Code then runs its StopFailure hooks (`rate_limit`) and draws its limit menu (see `limitMenu`) in the form
// named last, `upgrade` by default, but after the 5-hour one it waits by itself under a ready prompt box and draws that menu
// only for `/rate-limit-options`, as 2.1.351 does, `!latelimit [five_hour|weekly|model]` (Codex) is `!limit` with that
// prompt's hooks, a first prompt's SessionStart too, read by the daemon only once the test writes `late-limit.release`, `!elicit`
// (Claude Code) has an MCP tool's server ask for input in its own dialog, `!account` (Claude Code) asks which Claude
// account the session goes on with (see `accountScreen`), `!bypass` (Claude Code) draws the bypass mode warning (see
// `bypassWarning`), `!ratelimit` (Codex) ends its turn, then draws 0.178.0's rate-limit nudge (see `rateLimitNudge`),
// `!safety` (Codex) ends its turn failed on a safety policy, with no Stop, then draws 0.178.0's safety recourse (see
// `safetyRecourse`),
// `!queued` (Codex) queues a question under its working line as
// 0.175.0 does (`request_user_input_async`, #5520) and works on until the test writes `queued.release`, `!queued two` two
// in one call (see `QUEUED`), `!spawn [name,name] [helper|resume|workflow|handback|killed]` (Claude Code) starts background subagents that run past their
// lead's Stop, each until the test writes its `<name>.release` (see the directive), `!spawn <name> asks <command>` (Claude Code)
// one that asks in its lead's pane to run that command each time the test writes its `<name>.ask`, and `!spawn [name]` (Codex) one that ends in its lead's turn;
// `model=<model>`, and in Codex `effort=<effort>`, after the name is what it is asked to run, `!exit` ends the process. A task `harness new` started it with is read for its directive below the line
// it puts before the task (`[from …, the harness that started you. …]`), as an agent acts on its task, not on that line.
// Everything else is echoed as the answer. Codex's `/model` is not a prompt: it opens 0.160's model
// picker over the `models_cache.json` in its CODEX_HOME, and a choice in it is applied to the turns
// that follow, recorded once the thread has had a turn, and the reasoning screen's Enter saves it to
// config.toml (see `openModelPicker`).
//
// Which release is installed is the config's business, so a test can update an engine in place by
// rewriting its wrapper: `version` is what it reports and writes, `without` lists the flags and
// subcommands that release no longer has, `updateAvailable` (Codex) names a newer release it asks to update
// to before it starts, and `startDelayMs` is how long it takes, once started, before
// it draws or announces anything (an engine's first run after an update). `unreadableDescriptorMs` is how long,
// once started, it holds a descriptor the daemon's process reader has no name for, as Codex 0.162.1 did for its
// first seconds in a clean macOS VM (2026-10-12): every read of its process was refused until then ("the native
// control descriptor type is unavailable"). `helpDelayMs` is how long its help (`--help` or `-h`) takes to answer, as
// a fresh Codex's first run held the launch script's help probe open for seconds. `holdsRollout: false` (Codex) keeps
// no rollout open, writing each record by itself, so a test can prove the daemon learned its home from something else
// (enginehomes.e2e.ts).
// `firstHookDelayMs` is how long its first SessionStart takes to reach the daemon once the engine is up: the hook
// command starting on a loaded machine, while the daemon has already found the engine and its conversation.
// `firstHookGate` holds that hook back, a resume's too, until the test writes `<path>.release` (a minute at most), with the
// engine up, its composer drawn and its transcript open; `<path>.waiting` is there from then on, with the engine's pid.
// `lateTranscript` (Claude Code) creates each new conversation's transcript, its startup's, a fork's (not a resume's) and
// a `!clear`'s, only once the test writes `transcript.<session id>.release` in the root (a minute at most): meanwhile
// `transcript.<session id>.waiting` is there, its SessionStart names the path that does not exist yet, turns run and
// their records are kept back; the release creates the file with them and removes both files. Claude Code on Windows
// announces SessionStart before its transcript exists (2-3 s measured, CLI 0.6.89). `lazySessionStart` (Codex) sends
// no SessionStart as it starts: its first prompt runs it (`resume` for a resumed process, else `startup`) before its
// UserPromptSubmit, and a `!clear` sends nothing, its next prompt running SessionStart (`clear`) the same way, as Codex
// queues each new conversation's SessionStart and runs it only inside a turn (codex-rs core/src/hook_runtime.rs). `lostHooks` lists hooks, `<event>` or `<event>:<source>`, it never runs and notes as lost in its hook
// log, as a hook killed at its timeout on a loaded machine never reaches the daemon. Claude Code reads its hook settings
// past a leading BOM (one Windows PowerShell 5 writes); Codex loads no hooks from a hooks.json that starts with one and
// notes so in its hook log, as Codex 0.169 warns and loads none. `root` is the
// test's throwaway root, the only place whose hooks it will run, and `hookLog` where it notes every hook
// it ran. `withoutHooks` lists the hook events this release does not have, which it never runs (Codex 0.144.0:
// `['Interrupt']`). `withoutTaskList` (Claude Code) is a release that sends no `background_tasks` with its hooks.
// `trustPrompt` makes it ask whether to trust a folder its own config has no answer for. Codex
// refuses to resume a conversation it archived, as the real one does.
//
// Files a test writes in a made-up home (CLAUDE_CONFIG_DIR, else ~/.claude; CODEX_HOME) script what it does there,
// each read as the engine starts. `fake-account.json`, `{"email": "…"}`, names who is signed in, for both engines' sign-in
// status, limits, logins and logouts, which fakeEngineAccounts.mjs has with the files that script them. In Claude Code a
// conversation begun there names that account as its owner, a resumed one keeps the owner it has, and a fork names its
// source's. A resume or fork of a conversation another account owns draws the account screen first (see
// `accountScreen`), unless CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG is 1, which changes no owner (2.1.351).
//
// Five more, empty, refuse what is resumed there, and nothing begun there:
//   - `refuse-resume`, both engines: it ends at once.
//   - `refuse-owner`, Codex: it ends at once, in the words 0.175.0 holds for another account's thread.
//   - `refuse-writer`, Codex: another app writes the conversation. It draws 0.175's lock screen and waits there for an R
//     the person presses once that app lets go of it (the file is gone), with no exit.
//   - `refuse-organization`, Claude Code: it resumes, and each turn is refused in 2.1.351's words for an organization whose
//     policy keeps its conversations to itself. How the real one records that has not been seen: here as its other refusals.
//   - `refuse-history`, Codex: it resumes, and each turn ends in the error OpenAI's API gives for another organization's
//     encrypted reasoning. That Codex's server answers a moved conversation so has not been seen.
//
// Where somebody is signed in, or the wrapper keeps accounts, a home is taken at its word: a resume of a conversation it does
// not hold is refused in the engine's own words, what the engine runs comes from that home and the conversation in it
// (fakeEngineModels.mjs), and a resume prints that under its session line, for the agent and for each subagent `!spawn` made:
// `runs <model> · <effort>`, `subagent <name> runs <model> · <effort>`. Elsewhere, as ever, a resume begins what is missing.
//
// Ctrl+Z suspends it, as both CLIs do on Unix (Claude Code 2.1.289: "Claude Code has been suspended.
// Run `fg` to bring Claude Code back."; Codex 0.160: "`ctrl-z` is reserved for suspending the terminal
// on Unix"): it gives the terminal back and stops its whole process group with SIGTSTP. Continued from
// that stop it takes the terminal again; continued from any stop it repaints, and nothing more.
// It notes that stop, and the continue that ends it, in `suspends` under the test's root, each with its
// pid: the proof a test has of a Ctrl+Z, as Codex prints nothing and bash 5.3 keeps its "Stopped" notice
// for a prompt an agent's pane never reaches (#1612, suspend.e2e.ts).
//
// Esc or Ctrl-C ends a running turn in both, as the real CLIs do. Every Ctrl-C its composer takes, and an Esc that ends a turn,
// is noted in `interrupts` under the test's root, with its pid: the proof a test has of how many it took. A Ctrl-C at an
// empty composer with no turn open, within 1 s of the Ctrl-C before it, ends the process, as both CLIs do (Ctrl-C twice:
// the first may be the one that stopped the turn): Claude Code runs SessionEnd (`prompt_input_exit`) first, as `!exit`
// does; Codex runs none.
//
// What was sent while the stopped turn ran then goes on by itself, each a turn of its own, which neither real one does. With
// `realStop` in the config it goes as theirs does (fakeEngineStop.mjs): Claude Code reads it all at once in one turn, as Codex
// does at an Esc, and Codex puts it back in its box at a Ctrl-C. Codex then lists what waits under its working line too, which
// Harness picks its key by. Each request's texts are noted in `read-prompts` under the test's root as its turn begins, a
// JSON array a line: what the model was given, whoever sent it and however often.
//
// Codex runs as npm installs it: a Node wrapper, the command the pane starts, with the engine as its
// child in the same process group and terminal (`codexWrapper`).
import { execFile, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { accountCommand, accountIn, answerClaudeUsage } from './fakeEngineAccounts.mjs'
import { claudeLimit, codexLimit } from './fakeEngineLimits.mjs'
import { claudeDisplay, claudeModelId, claudeReplyModel, definitionOf, keepSubagent, lastRun, runLines, settingsRun, skillOf } from './fakeEngineModels.mjs'
import { codexAtWork, messagesWaiting, STOPPED_LINE, unsentAtStop } from './fakeEngineStop.mjs'

/**
 * The events each CLI fires that the daemon installs hooks for (engines/<engine>/hookContract.ts), or will: Claude
 * Code's session, prompt, turn-end, wait and subagent events, and Codex's session, prompt, turn-end and wait events
 * (no subagent events: Harness installs none for Codex). A hook for any other event in the settings is not run, as the
 * fake has no such moment to run it at. What each sends and when is docs/plans/2026-11-16-hook-driven-agent-status-facts-claude.md
 * and -facts-codex.md.
 */
const HOOK_EVENTS = {
  // PostToolUse: Agent Messages' hook (engines/kit/messagesHook.ts), run after each tool of the `!work` directive.
  // Notification: run once a permission or MCP input dialog has waited on the person for 6 s (`noticeDialog`).
  // PreToolUse: AskUserQuestion's, before its dialog. PermissionRequest: beside a permission or question dialog.
  // Elicitation: before an MCP server's input dialog. SubagentStart, SubagentStop: a subagent's start and end.
  claude: new Set(['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'SessionEnd', 'PostToolUse', 'Notification',
    'PreToolUse', 'PermissionRequest', 'Elicitation', 'SubagentStart', 'SubagentStop']),
  // Stop: before a finished turn's task_complete. Interrupt: before a stopped turn's turn_aborted. PermissionRequest
  // and PreToolUse (request_user_input): before their dialog. Codex waits for each. PostToolUse: after each tool of
  // `!work`, and after the call that queues `!queued`'s questions (#5520), whose PreToolUse runs too.
  codex: new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'Interrupt', 'PermissionRequest', 'PreToolUse']),
}
/** The field of an event's input a block's matcher is tested against, for the events whose matcher means something. */
const MATCHED_FIELD = { SessionStart: 'source', PreToolUse: 'tool_name', PostToolUse: 'tool_name', Notification: 'notification_type' }

/** A Claude Code settings or `.claude.json` file's text without a leading BOM, which Claude Code reads past (Windows PowerShell 5 writes
 *  one). Codex does not: its hooks.json is read as it is. */
const settingsText = (file) => readFileSync(file, 'utf8').replace(/^\uFEFF/, '')

/** Inside `root`, or `root` itself. */
const within = (root, path) => {
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** The screen Claude Code 2.1.347 draws when a session started under one account goes on under another (#5479), in
 *  CLAUDE_ACCOUNT_PROMPT's words (src/lib/__fixtures__/takeoverScreens.ts). */
const accountScreen = (started, loggedIn) => ['─'.repeat(60), ' This session belongs to another account', '',
  ` Started as ${started}`, ` Logged in as ${loggedIn}`, '', ' ❯ Exit Claude Code', '   Change login', `   Copy to ${loggedIn} and continue`,
  `   Continue, and don't ask again for ${started} → ${loggedIn}`, '', ' enter to confirm · esc to exit']

/** The account a conversation's transcript names as its owner, or null. The record is the fake's own, not in the
 *  real one's shape. */
function ownerIn(transcript) {
  let text
  try { text = readFileSync(transcript, 'utf8') } catch { return null }
  const line = text.split('\n').find((row) => row.startsWith('{"type":"fake-owner"'))
  return line ? JSON.parse(line).account : null
}

/**
 * Whether a hook block's matcher takes this value (`MATCHED_FIELD`): SessionStart's source (Codex's block carries
 * `startup|resume|clear|compact`), PreToolUse's and PostToolUse's tool name (`AskUserQuestion`, `request_user_input`,
 * `request_user_input_async`: a list of names matches exactly in both CLIs) and Notification's type. Stop and
 * StopFailure ignore one (lib/hooks.ts). No matcher, an empty one or `*` takes everything.
 */
const matcherTakes = (matcher, value) => {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true
  try { return new RegExp(`^(?:${matcher})$`).test(String(value ?? '')) } catch { return false }
}

/** What the npm wrapper hands its child, the Codex engine itself: this module, run as a script. */
const CODEX_NATIVE = 'HARNESS_FAKE_CODEX_NATIVE'
/** The shade Codex 0.162 draws its composer in on a dark pane (lib/composerScreen.spec.ts). */
const CODEX_SHADE = '\x1b[48;2;51;51;51m'
const heldHookUrl = new URL('./heldHook.mjs', import.meta.url).href
/** Shift+Left and Shift+Right as a terminal sends them: the keys of a question Codex queued while it works (#5520). */
const QUEUED_LEFT = '\x1b[1;2D'
const QUEUED_RIGHT = '\x1b[1;2C'
/** Input as keys: a bracketed paste whole, an escape sequence, a lone Esc, or one character. */
const KEY_TOKENS = /\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g

/** The latest name a Claude Code transcript gives its conversation (a `custom-title` record); undefined when it gives
 *  none or is not there yet. */
function customTitleIn(transcript) {
  let title
  let text = ''
  try { text = readFileSync(transcript, 'utf8') } catch { /* not created yet */ }
  for (const line of text.split('\n')) {
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type === 'custom-title' && typeof record.customTitle === 'string') title = record.customTitle
  }
  return title
}

/**
 * `@openai/codex`'s bin/codex.js (0.160.0): it starts the native binary as its child with the same
 * terminal, process group and arguments, forwards SIGINT, SIGTERM and SIGHUP to it, and ends as the
 * child ended — re-raising a signal the child died of, which ends the wrapper with that signal unless
 * it is one the wrapper listens for (then the wrapper exits 0).
 */
async function codexWrapper(config) {
  const args = process.argv.slice(2)
  const probe = args.length === 1 && ['--help', '-h', '--version', '-V'].includes(args[0])
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
    // Named `codex` from its start, as the native binary npm's launcher runs is: the daemon reads the rollout a
    // launcher's child holds open only from a child of the engine's own name (processTable.ts `engineChildren`).
    // A probe's child keeps Node's name: the real Codex 0.167.0's is `<vendor>/codex --help`, which discovery skips,
    // while `codex <script> --help` was recorded as the engine until it exited, and a close then said a conversation
    // was kept (CLI end to end run 43746252131, shard 4; docs/plans/2026-11-16-codex-help-race-design.md).
    ...(probe ? {} : { argv0: 'codex' }),
    stdio: 'inherit',
    env: { ...process.env, [CODEX_NATIVE]: JSON.stringify(config) },
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { try { child.kill(signal) } catch { /* gone */ } })
  const ended = await new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  if (ended.signal) process.kill(process.pid, ended.signal)
  else process.exit(ended.code ?? 1)
}

/**
 * A descriptor the daemon's process reader cannot classify, held for [ms] (`unreadableDescriptorMs`). Which one the real
 * Codex held is not known; what the daemon met is: a descriptor of a kind its reader refuses. On macOS that is a
 * symbolic link opened as itself (O_SYMLINK: a vnode of a type the reader has no name for, the same refusal); on Linux a
 * network namespace, whose target (`net:[…]`) is no path, socket, pipe or anonymous inode.
 */
function holdUnreadableDescriptor(config, ms) {
  let fd
  if (process.platform === 'darwin') {
    const link = join(config.root, `unreadable-descriptor-${process.pid}`)
    if (!within(config.root, link)) throw new Error('unreadable descriptor outside its throwaway home')
    symlinkSync('nothing', link)
    fd = openSync(link, constants.O_RDONLY | constants.O_SYMLINK)
  } else fd = openSync('/proc/self/ns/net', 'r')
  setTimeout(() => closeSync(fd), ms).unref()
}

const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
/**
 * Claude Code 2.1.x's `/model` rows on a subscription: bare aliases, Haiku with no effort. Opus and Sonnet take the
 * efforts the daemon's alias list offers them, so a test that picks one sees the same choices whether its first ask is
 * answered from the aliases or from this list (the aliases give `default` no effort, and add `fable`).
 */
const CLAUDE_LISTED_MODELS = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus for complex work', supportsEffort: true, supportedEffortLevels: CLAUDE_EFFORTS },
  { value: 'opus', displayName: 'Opus', description: 'For complex work and everyday tasks', supportsEffort: true, supportedEffortLevels: CLAUDE_EFFORTS },
  { value: 'sonnet', displayName: 'Sonnet', description: 'For everyday tasks', supportsEffort: true, supportedEffortLevels: CLAUDE_EFFORTS },
  { value: 'haiku', displayName: 'Haiku', description: 'Fastest for quick answers' },
]
const CLAUDE_LISTED_COMMANDS = [
  { name: 'compact', description: 'Clear history but keep a summary', argumentHint: '[instructions]' },
  { name: 'review', description: 'Review a pull request', argumentHint: '' },
]

/**
 * `claude -p … --input-format stream-json` as engines/claude/lists.ts reads it: each `initialize` control request on
 * stdin is answered with the models and commands; nothing is launched, written or hooked, and it ends with its stdin.
 */
function answerClaudeLists() {
  createInterface({ input: process.stdin }).on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message?.type !== 'control_request' || message.request?.subtype !== 'initialize') return
    process.stdout.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id,
      response: { models: CLAUDE_LISTED_MODELS, commands: CLAUDE_LISTED_COMMANDS } } })}\n`)
  })
  process.stdin.on('end', () => process.exit(0))
}

/** The one marketplace the fake knows, and the plugin in it: what devices/claudePlugin.ts adds and installs. */
const FAKE_MARKETPLACE = 'openharness'
const FAKE_PLUGIN = 'harness-device@openharness'

/**
 * A local marketplace as Claude Code takes one: an absolute path (Windows' `C:\...` there) or one starting `./`, `../` or
 * `~/`, read against the process's own folder, holding `.claude-plugin/marketplace.json` named FAKE_MARKETPLACE. Its
 * absolute path, or Claude Code's failure line. Any other source, such as a GitHub repository, is refused: the product
 * adds none, and the fake fetches nothing.
 */
function localMarketplace(config, source) {
  if (!source || !(isAbsolute(source) || /^(\.\.?|~)[\\/]/.test(source))) {
    return { error: `Failed to add marketplace: ${source} is not a local marketplace path` }
  }
  const path = /^~[\\/]/.test(source) ? join(homedir(), source.slice(2)) : resolve(process.cwd(), source)
  const manifest = join(path, '.claude-plugin', 'marketplace.json')
  if (!existsSync(manifest)) return { error: `Failed to add marketplace: Marketplace file not found at ${manifest}` }
  // Real paths: on macOS the process's folder reads /private/var where the root may say /var.
  if (!within(realpathSync(config.root), realpathSync(path))) throw new Error('fake claude plugin: a marketplace outside its throwaway root')
  let name
  try { name = JSON.parse(readFileSync(manifest, 'utf8')).name } catch { /* not JSON: refused below */ }
  if (name !== FAKE_MARKETPLACE) return { error: `Failed to add marketplace: Invalid marketplace file at ${manifest}` }
  return { path }
}

/**
 * Why Claude Code would not install [id] from a local marketplace: its marketplace.json does not list it, or the folder
 * it names holds no `.claude-plugin/plugin.json`. Undefined when it would.
 */
function notInstallable(marketplace, id) {
  const name = id.split('@')[0]
  let listed = false
  try {
    listed = JSON.parse(readFileSync(join(marketplace.path, '.claude-plugin', 'marketplace.json'), 'utf8')).plugins
      ?.some((plugin) => plugin?.name === name) === true
  } catch { /* unreadable: not listed */ }
  if (!listed) return `Plugin "${name}" not found in marketplace "${FAKE_MARKETPLACE}"`
  const manifest = join(marketplace.path, 'plugins', name, '.claude-plugin', 'plugin.json')
  if (!existsSync(manifest)) return `Plugin manifest not found at ${manifest}`
  return undefined
}

/** A plugin's version as Claude Code reads it in place from a local marketplace: its plugin.json's, else `unknown`. */
function versionIn(marketplace, id) {
  try {
    const manifest = join(marketplace.path, 'plugins', id.split('@')[0], '.claude-plugin', 'plugin.json')
    return JSON.parse(readFileSync(manifest, 'utf8')).version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * `claude plugin …` as Claude Code 2.1.326 answers the words devices/claudePlugin.ts runs: `list --json`, `marketplace
 * list --json`, `marketplace add`, `marketplace update`, `install`, `enable`, `disable`, `uninstall` and `update`. The
 * marketplace is a local folder (localMarketplace), recorded as `{ name, source: 'directory', path }`, its plugins read
 * in place. What is added and installed is kept per Claude Code home, as the real one keeps it, in `plugins/` of
 * CLAUDE_CONFIG_DIR, else of ~/.claude: a plugin installed in one home is not in another, but one whose `plugins` links
 * to another's shares it, as Orca's account homes do. Whether a plugin is on is Claude Code's own record,
 * `enabledPlugins` in that home's user settings, which install, enable, disable and uninstall write: disable leaves the
 * plugin installed and its entry `false`, uninstall removes the entry. Each call is noted in `claude-plugin-calls` under
 * the test's root, one line of its words. A home or a marketplace outside the root throws: it would be the person's own.
 */
function claudePlugin(config, argv) {
  if (!config.root) throw new Error('fake claude plugin: the wrapper names no test root')
  const home = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  if (!within(config.root, home)) throw new Error('fake claude plugin outside its throwaway home')
  const settingsFile = join(home, 'settings.json')
  appendFileSync(join(config.root, 'claude-plugin-calls'), `${argv.join(' ')}\n`)
  const args = argv.slice(1)
  const stateFile = join(home, 'plugins', 'fake-plugin-state.json')
  const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { marketplaces: [], installed: [] }
  const settings = existsSync(settingsFile) ? JSON.parse(settingsText(settingsFile)) : {}
  const saveState = () => {
    mkdirSync(dirname(stateFile), { recursive: true })
    writeFileSync(stateFile, JSON.stringify(state))
  }
  /** [entry]: true or false as enable and disable write it, undefined removes it as uninstall does. */
  const turn = (id, entry) => {
    const enabledPlugins = { ...settings.enabledPlugins }
    if (entry === undefined) delete enabledPlugins[id]
    else enabledPlugins[id] = entry
    mkdirSync(dirname(settingsFile), { recursive: true })
    writeFileSync(settingsFile, `${JSON.stringify({ ...settings, enabledPlugins }, null, 2)}\n`)
  }
  const fail = (line) => {
    process.stderr.write(`✘ ${line}\n`)
    process.exit(1)
  }
  const said = (line) => process.stdout.write(`✔ ${line}\n`)
  const id = args[1]
  const marketplace = state.marketplaces.find((added) => added.name === FAKE_MARKETPLACE)
  const words = args.filter((arg) => !arg.startsWith('-')).slice(0, 2).join(' ')
  switch (words) {
    case 'list':
      process.stdout.write(`${JSON.stringify(state.installed.map((plugin) => ({
        id: plugin, version: versionIn(marketplace, plugin), scope: 'user', enabled: settings.enabledPlugins?.[plugin] === true,
      })), null, 2)}\n`)
      return
    case 'marketplace list':
      process.stdout.write(`${JSON.stringify(state.marketplaces, null, 2)}\n`)
      return
    case 'marketplace add': {
      const local = localMarketplace(config, args[2])
      if (local.error) fail(local.error)
      state.marketplaces = [...state.marketplaces.filter((added) => added.name !== FAKE_MARKETPLACE),
        { name: FAKE_MARKETPLACE, source: 'directory', path: local.path }]
      saveState()
      said(`Successfully added marketplace: ${FAKE_MARKETPLACE}`)
      return
    }
    case 'marketplace update':
      if (!state.marketplaces.some((added) => added.name === args[2])) fail(`Failed to update marketplace: Marketplace '${args[2]}' not found`)
      said(`Successfully updated marketplace: ${args[2]}`)
      return
  }
  const verb = args[0]
  if (!['install', 'enable', 'disable', 'uninstall', 'update'].includes(verb)) fail(`error: unknown command '${verb}'`)
  if (id !== FAKE_PLUGIN || !marketplace) {
    fail(`Failed to ${verb} plugin "${id}": Plugin "${id}" not found in any configured marketplace`)
  }
  const installed = state.installed.includes(id)
  if (verb === 'install') {
    const refused = notInstallable(marketplace, id)
    if (refused) fail(`Failed to install plugin "${id}": ${refused}`)
    if (!installed) state.installed.push(id)
    saveState()
    turn(id, true)
    said(`Successfully installed plugin: ${id} (scope: user)`)
  } else if (!installed) {
    fail(`Failed to ${verb} plugin "${id}": Plugin "${id}" is not installed`)
  } else if (verb === 'enable') {
    turn(id, true)
    said(`Successfully enabled plugin: ${id} (scope: user)`)
  } else if (verb === 'disable') {
    turn(id, false)
    said(`Successfully disabled plugin: ${id} (scope: user)`)
  } else if (verb === 'uninstall') {
    state.installed = state.installed.filter((plugin) => plugin !== id)
    saveState()
    turn(id, undefined)
    said(`Successfully uninstalled plugin: ${id} (scope: user)`)
  } else {
    said(`Plugin "${id}" is already at the latest version (${versionIn(marketplace, id)}).`)
  }
}

export async function run(engine, config = {}, { native = false } = {}) {
  if (engine === 'codex' && !native) return codexWrapper(config)
  const args = process.argv.slice(2)
  if (engine === 'codex' && args[0] === 'app-server' && args[1] === 'proxy') {
    // Found by QA on a quiet machine: moved-home close/activity must reach that home's shared server.
    // Real Codex proxy carries raw WebSocket bytes and fails when the profile has no server; it starts none.
    const home = process.env.CODEX_HOME || config.codexHome
    if (!within(config.root, home)) throw new Error('fake Codex proxy outside its throwaway home')
    const { port } = JSON.parse(readFileSync(join(home, 'app-server-daemon', 'fake-proxy.json'), 'utf8'))
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid fixture server port')
    const { createConnection } = await import('node:net')
    const socket = createConnection({ host: '127.0.0.1', port })
    process.stdin.pipe(socket).pipe(process.stdout)
    socket.on('error', () => process.exit(1))
    socket.on('close', () => process.exit(0))
    return
  }
  const version = config.version ?? (engine === 'claude' ? '2.1.270' : '0.160.0')
  const versionLine = engine === 'claude' ? `${version} (Claude Code)` : `codex-cli ${version}`
  const without = new Set(config.without ?? [])
  if (args.includes('--version') || args.includes('-V')) {
    process.stdout.write(`${versionLine}\n`)
    return
  }
  if (args.includes('--help') || args.includes('-h')) {
    // A slow first run of a fresh Codex held the launch script's help probe open (2.9 s measured,
    // engines/kit/launchStartup.ts `ownedFlagProbe`); a test holds it open the same way, not unref'd so the process stays.
    if (config.helpDelayMs) await new Promise((resolve) => setTimeout(resolve, config.helpDelayMs))
    // The flags the daemon looks for in the real CLIs' help before it launches them, less the ones this
    // release has dropped.
    process.stdout.write((engine === 'codex'
      ? [
          'Usage: codex [OPTIONS] [PROMPT]', '',
          '  -c, --config <key=value>', '  -m, --model <MODEL>', '  -s, --sandbox <SANDBOX_MODE>',
          '  -a, --ask-for-approval <APPROVAL_POLICY>', '      --approve-for-me',
          '      --dangerously-bypass-approvals-and-sandbox', '      --no-daemon',
          'Commands:', '  resume  Resume a previous interactive session', '',
        ]
      : [
          'Usage: claude [options] [command] [prompt]', '', 'Arguments:', '  prompt  Your prompt', '',
          '  --model <model>', '  --effort <level>', '  --permission-mode <mode>  (choices: "acceptEdits", "auto", "bypassPermissions", "default", "plan")',
          '  --dangerously-skip-permissions', '  -r, --resume [value]', '  --fork-session', '  --session-id <uuid>', '',
        ]).filter((line) => !line.split(/[^A-Za-z0-9-]+/).some((word) => without.has(word))).join('\n'))
    return
  }
  // A flag or subcommand this release does not have is refused before anything is drawn, as the real
  // CLIs' parsers refuse one: Commander (Claude Code) exits 1, clap (Codex) exits 2.
  const refused = args.find((arg) => without.has(arg))
  if (refused) {
    process.stderr.write(engine === 'claude'
      ? `error: unknown option '${refused}'\n`
      : `error: unexpected argument '${refused}' found\n\nUsage: codex [OPTIONS] [PROMPT]\n\nFor more information, try '--help'.\n`)
    process.exit(engine === 'claude' ? 1 : 2)
  }
  // Resume checks for a live background job before opening a pane. This is a
  // CLI query, not an agent launch: keep it out of the launch-argv ledger.
  if (engine === 'claude' && args.length === 2 && args[0] === 'agents' && args[1] === '--json') {
    // Who asked, by its pid: Claude Code's engine worker, not the core (#4146).
    if (config.root) appendFileSync(join(config.root, 'background-job-queries'), `${process.ppid}\n`)
    process.stdout.write('[]\n')
    return
  }
  // The home's account, where it has one or the wrapper keeps them (`accounts`): its status, its limits, a login, a logout.
  // Never a home outside the root, which would be the person's own. None is a launch, so none is in the ledger.
  const accountHome = engine === 'claude' ? process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude') : process.env.CODEX_HOME || config.codexHome
  if (config.root && accountHome && within(config.root, accountHome) && await accountCommand(engine, args, accountHome, config.accounts)) return
  // Else both are signed in, and say so and end. A sign-in status is no launch, so it is kept out of the launch-argv ledger,
  // and nothing of Harness's ends it (lib/engineAccount.ts): taken for a launch, it would outlive its daemon.
  if (engine === 'claude' && args.length === 3 && args[0] === 'auth' && args[1] === 'status' && args[2] === '--json') {
    process.stdout.write(`${JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' })}\n`)
    return
  }
  if (engine === 'codex' && args.length === 2 && args[0] === 'login' && args[1] === 'status') {
    process.stderr.write('Logged in using ChatGPT\n')
    return
  }
  // `codex app-server [-c …]`, as a rate-limit read (lib/codexRateLimits.ts) or a provider move starts it. The real
  // server speaks JSON-RPC on stdio and exits when its stdin ends; this one answers nothing, so a read finds no limits,
  // but it ends with its stdin too. It used to draw its TUI instead and outlive its daemon: 14 pairs of the fake were
  // found orphaned on 2026-11-14. A read is no launch, so it is kept out of the launch-argv ledger.
  if (engine === 'codex' && args[0] === 'app-server') {
    process.stdin.resume()
    process.stdin.on('end', () => process.exit(0))
    return
  }
  // A one-shot (lib/oneshot.ts) is no launch either, and nothing of Harness's ends it: taken for one, it would outlive its
  // daemon. It answers nothing, so a voice word goes by name matching: at its budget with Claude Code, at the exit with Codex.
  if (args[0] === (engine === 'claude' ? '--print' : 'exec')) {
    process.stdin.resume()
    process.stdin.on('end', () => process.exit(engine === 'claude' ? 0 : 1))
    return
  }
  // `codex queue` (0.167) puts a message in a thread's queue for its next turn and starts nothing: no session, no hook. A
  // malformed id, or a thread with no rollout in the home, is refused with exit 1 and nothing queued (the spike in
  // docs/specs/2026-11-15-device-codex.md). A queue is no launch, so it is kept out of the launch-argv ledger.
  if (engine === 'codex' && args[0] === 'queue') {
    const home = process.env.CODEX_HOME || config.codexHome
    if (!within(config.root, home)) throw new Error('fake Codex queue outside its throwaway home')
    const thread = args[args.indexOf('--thread') + 1] ?? ''
    const known = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(thread) && (() => {
      try {
        return readdirSync(join(home, 'sessions'), { recursive: true }).map((path) => basename(String(path)))
          .some((name) => name.startsWith('rollout-') && name.endsWith(`-${thread}.jsonl`))
      } catch { return false }
    })()
    if (!known) {
      process.stderr.write(`Error: no thread ${thread} in ${home}\n`)
      process.exit(1)
    }
    appendFileSync(join(config.root, config.queueLedger ?? 'codex-queue'), `${JSON.stringify({ args, codexHome: process.env.CODEX_HOME ?? null })}\n`)
    return
  }
  // `claude plugin …` changes or lists plugins and starts no session: no launch, kept out of the launch-argv ledger.
  if (engine === 'claude' && args[0] === 'plugin') {
    claudePlugin(config, args)
    return
  }
  // Since #4413 the daemon asks Claude Code its `/model` list this way (engines/claude/lists.ts), and Claude Code started
  // so runs no hook and keeps no session. The fake used to take it for a launch (a launch-argv line, a session, hooks)
  // and never answered, so every Claude models_list waited out the engine worker's 5 s deadline.
  if (engine === 'claude' && args[0] === '-p' && args[args.indexOf('--input-format') + 1] === 'stream-json') {
    answerClaudeLists()
    return
  }
  // Since #5807 the usage service asks an account's own Claude Code its limits this way (lib/claudeUsage.ts). It runs no
  // turn, no hook and keeps no session; taken for a launch, it never ended. So it is kept out of the launch-argv ledger.
  if (engine === 'claude' && args[0] === '-p' && args[1] === '/usage') {
    answerClaudeUsage(config.root && accountHome && within(config.root, accountHome) ? accountHome : null, config.accounts)
    return
  }
  // Every launch's argv, for a test to read what an agent was started with.
  if (config.root) appendFileSync(join(config.root, 'launch-argv'), `${JSON.stringify({ engine, args })}\n`)
  // The process table shows it as it shows the real CLI: named `claude` or `codex`, with the command line
  // it was started with, both of which discovery reads (tmux.ts: a resume typed into a pane names its
  // conversation on that command line). The title used to be the name alone, so no argument was ever on
  // the command line discovery read. The name is padded to the 16 columns macOS's `ps` gives a name in a
  // table, so the arguments are not read as part of it; a control character is shown as `ps` shows one.
  // Node's title rewrite makes macOS ps omit the environment. Evidence tests keep the interpreter
  // and its actual engine entrypoint, which discovery also recognizes, so endpoint markers are readable.
  // In a herdr pane its title is its name alone: herdr tells an agent by its argv[0] whole (`pane.process_info`), and
  // the name with arguments after it, `claude --resume <id>`, was no agent of herdr's.
  const shown = process.env.HERDR_PANE_ID ? [engine] : [engine.padEnd(16), ...args]
  if (!config.preserveProcessArgs) process.title = shown.join(' ').replace(/[\x00-\x1f\x7f]/g, '?')
  // Raw at once, as the real CLIs are (Ink and ratatui take the terminal before they draw anything): a
  // terminal still in line mode keeps at most 1 KiB of a line, so a paste that arrived before the
  // engine was ready lost the rest of itself (measured: 1,018 of 2,406 characters).
  process.stdin.setRawMode?.(true)
  if (config.unreadableDescriptorMs) holdUnreadableDescriptor(config, config.unreadableDescriptorMs)
  // Slow to start, as an engine is on its first run after an update: the process is there and holds
  // the terminal, and nothing is drawn, announced or read until it is ready.
  // October 6 sibling-conversation incident: hold startup before this process has a transcript, while
  // another process in the same folder writes its own. Only the disposable fixture can release it.
  if (config.startupGate) {
    if (!within(config.root, config.startupGate)) throw new Error('startup gate outside its throwaway home')
    writeFileSync(`${config.startupGate}.waiting`, String(process.pid))
    const deadline = performance.now() + 60_000
    while (!existsSync(`${config.startupGate}.release`)) {
      if (performance.now() > deadline) throw new Error('startup gate was not released')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  if (config.startDelayMs) await new Promise((resolve) => setTimeout(resolve, config.startDelayMs))
  // A newer release out (`updateAvailable`): Codex 0.160 asks first, before its session starts
  // (update_prompt.rs, snapshot `update_prompt_modal`). It drops a paste; Enter takes the highlighted row,
  // `Update now`, runs the update and asks to be restarted; Esc, 2 or ctrl+c skip it.
  // Only a launch with no task asks: given one on its command line, the real Codex 0.175-0.179 prints a one-line notice
  // and runs it (#6109, seen offline in a container). A resume's or a fork's conversation id is no task.
  const argvTask = firstPromptOf(args)
  const anId = ['resume', 'fork'].some((verb) => args.includes(verb) && args[args.indexOf(verb) + 1] === argvTask)
  if (engine === 'codex' && config.updateAvailable && (!argvTask || anId)) {
    process.stdout.write(`\r\n  \x1b[1mUpdate available\x1b[0m\x1b[2m · \x1b[0m${version} → ${config.updateAvailable}\r\n`
      + '  \x1b[2mRelease notes: \x1b[0mhttps://github.com/openai/codex/releases/latest\r\n\r\n'
      + '\x1b[36m› 1. Update now (runs `npm install -g @openai/codex`)\x1b[39m\r\n  2. Skip\r\n  3. Skip until next version\r\n\r\n'
      + '  enter\x1b[2m continue · \x1b[0mesc\x1b[2m skip\x1b[0m\r\n')
    // Input that came before the prompt was drawn is thrown away, as Codex does
    // (`discard_pending_input_before_interactive_screen`).
    while (process.stdin.read() !== null) { /* discarded */ }
    const updateNow = await new Promise((resolve) => {
      const keys = (chunk) => {
        for (const token of String(chunk).match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g) ?? []) {
          if (token === '\r' || token === '\n' || token === '1') { process.stdin.off('data', keys); resolve(true); return }
          if (token === '\x1b' || token === '2' || token === '3' || token === '\x03') { process.stdin.off('data', keys); resolve(false); return }
        }
      }
      process.stdin.on('data', keys)
    })
    if (updateNow) {
      process.stdout.write('\x1b[H\x1b[2JUpdating Codex via `npm install -g @openai/codex`...\r\n\r\n🎉 Update ran successfully! Please restart Codex.\r\n')
      process.exit(0)
    }
    process.stdout.write('\x1b[H\x1b[2J')
  }

  const resumeAt = engine === 'claude' ? args.indexOf('--resume') : args.indexOf('resume')
  const resumed = resumeAt >= 0 && args[resumeAt + 1] && !args[resumeAt + 1].startsWith('-') ? args[resumeAt + 1] : null
  const fork = args.includes('--fork-session')
  let sessionId = resumed && !fork ? resumed : randomUUID()
  const cwd = process.cwd()
  // The person's own data folders, as the real CLIs honour them: CLAUDE_CONFIG_DIR moves Claude Code's
  // settings (its hooks with them), its transcripts and its process records; CODEX_HOME moves Codex's
  // hooks.json and its rollouts. Set in the person's shell profile, they reach the engine through the
  // shell it is launched in, whatever the daemon's own environment says. Unset (or Codex's the same as
  // the daemon's), everything is where it always was.
  const claudeHome = engine === 'claude' && process.env.CLAUDE_CONFIG_DIR ? process.env.CLAUDE_CONFIG_DIR : null
  // Codex names its moved home, and so every rollout in it, by its real path (codex-rs `find_codex_home`).
  const ownCodexHome = engine === 'codex' && process.env.CODEX_HOME && process.env.CODEX_HOME !== config.codexHome ? realpathSync(process.env.CODEX_HOME) : null
  const projectsDir = claudeHome ? join(claudeHome, 'projects') : config.claudeProjectsDir
  const codexHome = ownCodexHome ?? config.codexHome
  // The hooks this engine's settings carry, read once as it starts, where the real CLI reads them:
  // Claude Code's `settings.json` in its config folder (CLAUDE_CONFIG_DIR, else ~/.claude), Codex's
  // `hooks.json` in its CODEX_HOME. Claude Code snapshots its hooks at start-up ("takes effect on the
  // next claude session start", lib/hooks.ts) and Codex runs a user hook only once it was reviewed, so
  // a change reaches the next process, not this one: a moved home the daemon had not yet put its hooks
  // in starts an engine that never runs them. A settings file outside the test's root is refused out
  // loud before anything is run: those would be the person's own hooks, talking to their own daemon.
  const hookSettingsFile = engine === 'claude'
    ? join(claudeHome ?? join(homedir(), '.claude'), 'settings.json')
    : join(codexHome, 'hooks.json')
  // Every hook it ran, and how it ended, noted in a file and never in the pane: the real CLIs draw
  // nothing for a hook that exits 0, as notify.mjs always does, and a failure the fake once printed under
  // its composer read to the daemon as a draft the person had not sent, so a close waiting for the agent
  // to be idle waited for ever (e2e/ends.e2e.ts).
  // Beside the daemon's data folder when a wrapper names no log, as IsolatedDaemon's would be: a refusal
  // must reach the harness, which fails the test on it, from a wrapper a test wrote by hand as well.
  const hookLogFile = config.hookLog ?? (config.dataDir ? join(dirname(config.dataDir), 'fake-engine-hooks.log') : null)
  const hookLog = (line) => {
    if (!hookLogFile) return
    try { appendFileSync(hookLogFile, `${new Date().toISOString()} ${engine} pid=${process.pid} ${line}\n`) } catch { /* a note, never a failure */ }
  }
  if (!config.root || !within(config.root, hookSettingsFile)) {
    hookLog(config.root ? `REFUSED hooks outside the test root: ${hookSettingsFile}` : `REFUSED hooks: the wrapper names no test root (use IsolatedDaemon.engineConfig)`)
    process.stderr.write(`[fake ${engine}] refusing to run the hooks in ${hookSettingsFile}: outside the test root ${config.root ?? '(none given)'}\r\n`)
    process.exit(78)
  }
  const hookSettings = (() => {
    let text
    try { text = engine === 'claude' ? settingsText(hookSettingsFile) : readFileSync(hookSettingsFile, 'utf8') } catch { return {} }
    try {
      const parsed = JSON.parse(text)
      return parsed && typeof parsed.hooks === 'object' && parsed.hooks ? parsed.hooks : {}
    } catch {
      // Codex 0.169 warns and loads none (codex-rs/hooks/src/engine/discovery.rs): a BOM is not JSON to serde_json.
      hookLog(`hooks not loaded: ${hookSettingsFile} is not JSON`)
      return {}
    }
  })()
  const ownHome = dirname(hookSettingsFile)
  const refuses = (what) => existsSync(join(ownHome, `refuse-${what}`))
  if (resumed && refuses('resume')) {
    process.stderr.write(`[fake ${engine}] cannot resume ${resumed}: refused in this home\r\n`)
    process.exit(1)
  }
  if (engine === 'codex' && resumed && refuses('owner')) {
    process.stderr.write('Error: This thread was created with a different ChatGPT account or workspace. Sign in with the original account to resume it.\n')
    process.exit(1)
  }
  // A conversation Codex archived (its rollout moved to `archived_sessions/`) is not resumed: Codex
  // refuses before its TUI is up (codex-rs app-server thread_processor.rs) until `codex unarchive <id>`
  // moves it back under `sessions/`.
  // `codexResumeDrawMs`: Codex 0.175 draws its startup draft first, `Resuming session…` over a composer that takes a draft,
  // while its server opens the conversation (tui/src/startup_draft.rs), then the conversation or its refusal (#5900). On the
  // alternate screen, as Codex draws: a frame cleared on the main one goes into tmux's history, where a reader finds its
  // composer over the screen drawn next.
  if (engine === 'codex' && resumed && !fork && config.codexResumeDrawMs > 0) {
    process.stdout.write('\x1b[?1049h\x1b[H\x1b[2J  >_ OpenAI Codex (v0.175.0)\r\n     loading\r\n  \x1b[2mResuming session…\x1b[0m\r\n\r\n\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m\r\n\r\n  ? for shortcuts\r\n')
    await new Promise((resolve) => setTimeout(resolve, config.codexResumeDrawMs))
    process.stdout.write('\x1b[?1049l')
  }
  if (engine === 'codex' && resumed && !fork) {
    // Codex 0.163.0 keeps a failed thread's writer in its shared app-server. A --no-daemon resume
    // stays alive on this lock screen without opening the conversation or sending SessionStart
    // (2026-10-19). A live terminal process alone therefore cannot prove that a restart succeeded.
    const writer = join(codexHome, 'app-server-daemon', 'fake-writer.json')
    // `refuse-writer`: another app writes the conversation there, as 0.175 draws it (chatwidget/read_only.rs, #5900).
    const locked = () => refuses('writer') || args.includes('--no-daemon') && existsSync(writer)
      && JSON.parse(readFileSync(writer, 'utf8')).threadId === resumed
    if (locked()) {
      process.stdout.write('This conversation is open in another app\r\nClose it there and press R to continue here.\r\n')
      process.stdin.setRawMode?.(true)
      process.stdin.resume()
      await new Promise(resolve => {
        const retry = data => {
          if (/r/i.test(String(data)) && !locked()) { process.stdin.off('data', retry); resolve() }
        }
        process.stdin.on('data', retry)
      })
    }
    const holds = (dir) => {
      let names = []
      try { names = readdirSync(dir, { withFileTypes: true }) } catch { return false }
      return names.some((entry) => entry.isDirectory() ? holds(join(dir, entry.name)) : entry.name.startsWith('rollout-') && entry.name.endsWith(`-${resumed}.jsonl`))
    }
    if (!holds(join(codexHome, 'sessions')) && holds(join(codexHome, 'archived_sessions'))) {
      process.stderr.write(`Error: session ${resumed} is archived. Run \`codex unarchive ${resumed}\` to unarchive it first.\n`)
      process.exit(1)
    }
  }
  // Asking whether to trust the folder (`trustPrompt`), before any conversation starts, as both CLIs
  // ask in a folder they have no answer for, reading the answer from their own config: Claude Code's
  // `projects[<folder or one above it>].hasTrustDialogAccepted` in `.claude.json` in CLAUDE_CONFIG_DIR,
  // else the home folder (2.1.290: `join(CLAUDE_CONFIG_DIR || homedir(), '.claude.json')`), read past a leading BOM as
  // its settings are and saved whole, without one; Codex's
  // `[projects."<folder>"] trust_level = "trusted"` in its CODEX_HOME's config.toml (0.160:
  // onboarding/directory_trust.rs, whatever the permission flags). Codex: Enter or 1 trusts and saves it as it
  // does; Esc, 2 or ctrl+c quits. Claude Code draws its dialog as recorded (src/lib/__fixtures__/takeoverScreens.ts
  // CLAUDE_TRUST_PROMPT, 2.1.289), which its screen reader names: `No, exit` first and highlighted, so Enter quits,
  // and Down then Enter trusts; Esc or ctrl+c quits. The fake's own numbered rows were read as no dialog (#5624).
  // Off unless a test asks: the real ones also skip folders this models
  // nothing of (Codex a folder outside any project, Claude Code a sandbox), and the daemon answers the
  // question only for folders it made empty (lib/claudeTrust.ts).
  if (config.trustPrompt) {
    const trustFile = engine === 'claude' ? join(claudeHome ?? homedir(), '.claude.json') : join(codexHome, 'config.toml')
    const trusted = (() => {
      let text = ''
      try { text = engine === 'claude' ? settingsText(trustFile) : readFileSync(trustFile, 'utf8') } catch { return false }
      if (engine === 'codex') {
        const at = text.indexOf(`[projects.${JSON.stringify(cwd)}]`)
        return at >= 0 && /^trust_level\s*=\s*"trusted"/m.test(text.slice(at).split(/\n\[/)[0])
      }
      try {
        const projects = JSON.parse(text).projects ?? {}
        return Object.entries(projects).some(([key, entry]) => entry?.hasTrustDialogAccepted === true
          && (cwd === key.replace(/\/+$/, '') || cwd.startsWith(`${key.replace(/\/+$/, '')}/`)))
      } catch { return false }
    })()
    if (!trusted) {
      // Claude Code's highlighted row: `No, exit` until Down moves it.
      let yes = false
      const claudeRow = (label, on) => on ? ` \x1b[38;5;153m❯\x1b[39m \x1b[38;5;153m${label}\x1b[39m` : `   ${label}`
      const claudeDialog = () => ['\x1b[H\x1b[2J' + `\x1b[38;5;220m${'─'.repeat(100)}\x1b[39m`,
        ' \x1b[1m\x1b[38;5;220mAccessing workspace:\x1b[0m', '', ` \x1b[1m${cwd}\x1b[0m`, '',
        ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open',
        ' source project, or work from your team). If not, take a moment to review what’s in this folder first.', '',
        ' Claude Code’ll be able to read, edit, and execute files here.', '', ' \x1b[2mSecurity guide\x1b[0m', '',
        claudeRow('No, exit', !yes), claudeRow('Yes, I trust this folder', yes), '',
        ' \x1b[2m\x1b[3mEnter to confirm · Esc to cancel\x1b[0m', ''].join('\r\n')
      process.stdout.write(engine === 'claude'
        ? claudeDialog()
        : `\r\n> You are in ${cwd}\r\n\r\n  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.\r\n\r\n`
          + '\x1b[36m› 1. Trust and continue\x1b[39m\r\n  2. Quit\r\n\r\n  enter\x1b[2m continue · \x1b[0mesc\x1b[2m quit\x1b[0m\r\n')
      const trust = await new Promise((resolve) => {
        const keys = (chunk) => {
          for (const token of String(chunk).match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Za-z]|\x1b|[\s\S]/g) ?? []) {
            if (engine === 'claude') {
              // Down or Up, in either cursor-key mode, moves the highlight to its other row.
              if (/^\x1b[[O][AB]$/.test(token)) { yes = token.endsWith('B'); process.stdout.write(claudeDialog()); continue }
              if (token === '\r' || token === '\n') { process.stdin.off('data', keys); resolve(yes); return }
              if (token === '\x1b' || token === '\x03') { process.stdin.off('data', keys); resolve(false); return }
              continue
            }
            if (token === '\r' || token === '\n' || token === '1') { process.stdin.off('data', keys); resolve(true); return }
            if (token === '\x1b' || token === '2' || token === '\x03') { process.stdin.off('data', keys); resolve(false); return }
          }
        }
        process.stdin.on('data', keys)
      })
      if (!trust) process.exit(1)
      if (engine === 'codex') appendFileSync(trustFile, `\n[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`)
      else {
        let saved = {}
        try { saved = JSON.parse(settingsText(trustFile)) } catch { /* none yet */ }
        writeFileSync(trustFile, JSON.stringify({ ...saved, projects: { ...saved.projects, [cwd]: { ...saved.projects?.[cwd], hasTrustDialogAccepted: true } } }))
      }
      process.stdout.write('\x1b[H\x1b[2J')
    }
  }
  const claudeTranscript = (id) => join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
  const conversationFile = (id) => engine === 'claude' ? claudeTranscript(id)
    : join(codexHome, 'sessions', '2026', '10', '03', `rollout-2026-10-03T00-00-00-${id}.jsonl`)
  const resumedFile = resumed && (engine === 'codex' && config.rolloutFor?.[resumed] || conversationFile(resumed))
  const account = accountIn(ownHome)
  const keepsAccounts = !!(account || config.accounts)
  if (keepsAccounts && resumed && !existsSync(resumedFile)) {
    process.stderr.write(engine === 'claude' ? `No conversation found with session ID: ${resumed}\n`
      : `ERROR: No saved session found with ID ${resumed}. Run \`codex resume\` without an ID to choose from existing sessions.\n`)
    process.exit(1)
  }
  // Who is signed in, and who owns the conversation this process goes on in or forks.
  const signedIn = engine === 'claude' ? account?.email : null
  const sourceOwner = engine === 'claude' && resumed ? ownerIn(claudeTranscript(resumed)) : null
  // Before the conversation is opened: no transcript, process record or hook until it is answered. Its first row,
  // highlighted, is the exit, which Esc is too; the other rows are the person's to choose, and no test chooses one.
  if (signedIn && sourceOwner && sourceOwner !== signedIn && process.env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG !== '1') {
    process.stdout.write(`\x1b[H\x1b[2J${accountScreen(sourceOwner, signedIn).join('\r\n')}\r\n`)
    await new Promise((resolve) => {
      process.stdin.on('data', (chunk) => { if (['\r', '\n', '\x1b', '\x03'].includes(String(chunk))) resolve() })
    })
    process.exit(0)
  }
  // `graphicsQuery`: Claude Code asks the terminal for kitty graphics, an APC string, when it believes it is not inside
  // tmux, as a guest's harness on a shared machine does (its helper starts the engine with `env -i`, so no TMUX). tmux
  // takes any APC string as the pane's title. Later it sets its title as usual (OSC 0, `title`).
  if (config.graphicsQuery) {
    process.stdout.write('\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\')
    const titled = setTimeout(() => process.stdout.write(`\x1b]0;✳ ${config.graphicsQuery.title}\x07`), config.graphicsQuery.titleAfterMs)
    titled.unref?.()
  }
  /** Until the test writes `file` (or [other]), for at most a minute: a test that failed first does not leave this waiting. */
  const released = async (file, other) => {
    const written = () => existsSync(file) || (other !== undefined && existsSync(other))
    for (const end = Date.now() + 60_000; !written() && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  // `lateTranscript` (Claude Code): the new conversation whose transcript is not created yet, and its records kept back.
  const lateTranscript = engine === 'claude' && config.lateTranscript === true
  let unwritten = null
  const createLate = () => {
    const { file, kept, waiting, release } = unwritten
    unwritten = null
    appendFileSync(file, kept.join(''))
    rmSync(waiting, { force: true })
    rmSync(release, { force: true })
  }
  // A pair of files per session: another process in the same root, or this one's next conversation, has its own.
  const holdTranscript = () => {
    const mine = { file: transcript, kept: [],
      waiting: join(config.root, `transcript.${sessionId}.waiting`), release: join(config.root, `transcript.${sessionId}.release`) }
    unwritten = mine
    writeFileSync(mine.waiting, '')
    // A `!clear` created this one already.
    void released(mine.release).then(() => { if (unwritten === mine) createLate() })
  }
  // Codex 0.175 names a resumed rollout by its real path: under a home whose `sessions` is a link (an added account's, to
  // System default's, #5900), its state_5 `threads.rollout_path`, and so its hooks' `transcript_path`, are under the
  // folder the link points to, not under the home it runs in (a real run, 2026-12-22). One it begins there keeps the home's.
  const codexRealRollout = (file) => {
    for (const top of ['sessions', 'archived_sessions']) {
      const folder = join(codexHome, top)
      // By `within`, not a `/`: a Windows path is spelled with `\`.
      if (!within(folder, file)) continue
      try { return lstatSync(folder).isSymbolicLink() ? join(realpathSync(folder), relative(folder, file)) : file } catch { return file }
    }
    return file
  }
  let transcript = resumed && !fork ? engine === 'codex' ? codexRealRollout(resumedFile) : resumedFile : conversationFile(sessionId)
  mkdirSync(dirname(transcript), { recursive: true })
  // Codex creates its rollout, or opens the one it goes on in, for appending, holds that handle until it exits and writes
  // every record through it: whoever needs to know which conversation this process is writing finds it open, as the
  // daemon does when the conversation's start-up hook was lost. A write per open would not be Codex's on Windows, where a
  // watch hears no write to a file another process holds open (docs/windows-rules.md, #6110). `holdsRollout: false`
  // holds none and writes each record by itself.
  const holdsRollout = engine === 'codex' && config.holdsRollout !== false
  let held = null
  const holdRollout = () => {
    if (held !== null) closeSync(held)
    held = openSync(transcript, 'a')
  }
  // A fork's conversation is a new one: its transcript is new too.
  if (lateTranscript && (!resumed || fork)) holdTranscript()
  else if (holdsRollout) holdRollout()
  else if (!existsSync(transcript)) writeFileSync(transcript, '')
  // The person's name for the conversation, a test's by its environment. Claude Code keeps it in the conversation's
  // transcript and says it from any process that goes on in it: herdr that starts again resumes its panes' conversations
  // itself (`resume_agents_on_restore`), in shells no test gave the name (dial eval I14).
  const savedTitle = engine === 'claude' && resumed ? customTitleIn(transcript) : undefined
  const sessionTitle = engine === 'claude' ? process.env.FAKE_CLAUDE_SESSION_TITLE || savedTitle : undefined
  // What Claude Code leaves for whoever needs to know which conversation this process is writing: a record per process,
  // `~/.claude/sessions/<pid>.json` (Codex holds its rollout, `holdRollout`).
  const procStart = (() => { try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)]).toString().trim() } catch { return '' } })()
  const processRecord = join(dirname(projectsDir), 'sessions', `${process.pid}.json`)
  // Written first outside the records' folder, then renamed over: the daemon never reads half a record, and a test
  // that lists the folder never finds the draft.
  const draftRecord = join(dirname(projectsDir), `.${process.pid}.json.tmp`)
  const writeProcessRecord = (row) => {
    mkdirSync(dirname(processRecord), { recursive: true })
    writeFileSync(draftRecord, JSON.stringify(row))
    renameSync(draftRecord, processRecord)
  }
  // Every start on a conversation and every `!resume` of one, for a test to count the engines on it: Codex's hook says it
  // only with the first prompt there (`lazySessionStart`).
  const noteStart = () => { if (config.root) appendFileSync(join(config.root, 'engine-starts'), `${process.pid} ${sessionId}\n`) }
  const announceProcess = () => {
    if (engine === 'claude' && procStart) {
      // The person's name for the session, which Claude Code keeps in its record: the devices name a session the scan
      // found from there (cable/hosts/record.ts).
      writeProcessRecord({ pid: process.pid, sessionId, cwd: process.cwd(), procStart, status: 'idle',
        ...(sessionTitle ? { name: sessionTitle, nameSource: 'user' } : {}) })
    }
  }
  // Claude Code's record says `busy` while a turn runs and `idle` between turns, and the devices' scan reads a
  // session's last answer only when it is idle (docs/plans/2026-11-17-dial-recap-after-restart-design.md): without
  // it every session the scan found read `working`. Only the status changes, so the fields a test wrote stay, as
  // Claude Code keeps its own. Codex writes none: its busy reader reads its rollout.
  const sayStatus = (status) => {
    if (engine !== 'claude' || !procStart) return
    let row
    // A record it cannot read (one a test broke on purpose) stays as the test left it.
    try { row = JSON.parse(readFileSync(processRecord, 'utf8')) } catch { return }
    writeProcessRecord({ ...row, status })
  }

  const now = () => new Date().toISOString()
  /** `!lagwrite`: the turn's records, each with the time it was made, kept back until its Stop has returned. */
  let lagging = null
  const append = (text) => {
    if (unwritten) unwritten.kept.push(text)
    else appendFileSync(held ?? transcript, text)
  }
  const write = (record) => {
    const line = JSON.stringify(record) + '\n'
    if (lagging) lagging.push(line)
    else append(line)
  }
  let parent = null
  const claude = (record) => {
    const uuid = randomUUID()
    // Each reply says the effort its turn ran at, as 2.1.357 writes it (#6038): the session's, or its turn's own.
    const ran = record.type === 'assistant' && record.message?.model !== '<synthetic>' ? { effort: turnEffort ?? claudeEffort } : {}
    // And the model its turn ran, which under a mode's setting is not the setting's name.
    const reply = ran.effort ? { message: { ...record.message, model: claudeReplyModel(record.message.model) } } : {}
    // `entrypoint`: who drives it, `cli` from a terminal (lib/sessionSearch/externals/claude.ts reads it to list a session).
    write({ parentUuid: parent, isSidechain: false, userType: 'external', entrypoint: 'cli', cwd, sessionId, version, timestamp: now(), uuid, ...ran, ...record, ...reply })
    parent = uuid
  }
  const codex = (type, payload) => write({ timestamp: now(), type, payload })
  if (engine === 'codex' && readFileSync(transcript, 'utf8') === '') {
    codex('session_meta', { id: sessionId, cli_version: version, cwd, source: 'cli' })
  }
  const nameOwner = (account) => { if (account) write({ type: 'fake-owner', account, sessionId }) }
  if (!resumed) nameOwner(signedIn)
  else if (fork) nameOwner(sourceOwner)
  // As Claude Code records a name the person gives the conversation.
  if (sessionTitle && sessionTitle !== savedTitle) write({ type: 'custom-title', customTitle: sessionTitle, sessionId })

  // What the CLI says about its permission mode in an event, read off its own argv as it reads it.
  const permissionMode = engine === 'claude'
    ? (args.includes('--dangerously-skip-permissions') ? 'bypassPermissions'
      : args.includes('--permission-mode') ? args[args.indexOf('--permission-mode') + 1] ?? 'default' : 'default')
    : (args.includes('--dangerously-bypass-approvals-and-sandbox') ? 'bypassPermissions' : 'default')
  // The model passed on either engine's command line outranks the fixture default, as in the real CLI.
  // Codex writes its model and effort in each turn's context; Claude writes its model in the transcript.
  const modelAt = args.findIndex((arg) => arg === '-m' || arg === '--model')
  // Codex 0.172.0 and 0.180.0, on the stubs (#6038): a resume restores the thread's model and effort only when its launch
  // names none of a model, a provider or an effort (merge_persisted_resume_metadata). Else each is the launch's, else the
  // home's config.toml: Harness's `-c model_provider=…` alone has it run the home's.
  const namesSettings = engine === 'codex' && args.some((arg, at) => arg === '-m' || arg === '--model'
    || ['-c', '--config'].includes(args[at - 1]) && /^(model|model_provider|model_reasoning_effort)\s*=/.test(arg))
  const before = keepsAccounts && resumed && !namesSettings ? lastRun(engine, resumedFile) : {}
  const settings = keepsAccounts ? settingsRun(engine, ownHome) : {}
  const model = (modelAt >= 0 && args[modelAt + 1]) || before.model || settings.model
  // Claude Code 2.1.357, on the stubs (#6038): a start or a resume runs `--effort`, else the level the home saved for the model
  // it runs, else `medium`, never what the conversation ran last. `--effort ultracode` runs ultracode at `xhigh`, and its next
  // turn says so (`ultra_effort_enter`).
  // Below 2.1.203 `ultracode` is no level: from 2.1.160 such a level is warned of and the start runs its default (spec note 6;
  // the warning's words here are made up).
  const claudeStart = keepsAccounts ? claudeModelId(model || config.claudeModel || 'claude-opus-5-5') : undefined
  const asked = keepsAccounts && effortOf(args)
  const taken = engine === 'claude' && asked === 'ultracode' && !versionAtLeast(version, [2, 1, 203]) ? undefined : asked
  if (asked && !taken) process.stderr.write(`Warning: --effort ${asked} is not a level of this version; using the default.\n`)
  const effort = engine === 'claude' && keepsAccounts
    ? taken || settingsRun(engine, ownHome, claudeStart).effort || 'medium'
    : (keepsAccounts && effortOf(args)) || before.effort || settings.effort || 'high'
  let current = { model: model || config.codexModel || 'gpt-6', effort }
  /** What a Codex turn's context calls its effort: `effort` from 0.172.0 (0.172.0 and 0.180.0 write no `reasoning_effort`, in
   *  every rollout of the #6038 kit), `reasoning_effort` before. */
  const CODEX_EFFORT_KEY = versionAtLeast(version, [0, 172, 0]) ? 'effort' : 'reasoning_effort'
  let claudeModel = claudeStart ?? (model || config.claudeModel || 'claude-opus-5-5')
  let ultracode = engine === 'claude' && effort === 'ultracode'
  let claudeEffort = ultracode ? 'xhigh' : effort
  /** The attachment the next turn opens with: ultracode's start, or its end once another `/effort` replaced it. */
  let ultraNext = ultracode ? 'enter' : null
  /** The effort of this turn alone, where it is not the session's: an `ultrathink` prompt's, or a skill's. */
  let turnEffort = null
  /** `settings.json` in Claude Code's own home, changed by [change] and written whole, its other keys kept. */
  const saveClaudeSettings = (change) => {
    const file = join(ownHome, 'settings.json')
    const next = change(JSON.parse((existsSync(file) && settingsText(file)) || '{}'))
    mkdirSync(ownHome, { recursive: true })
    writeFileSync(`${file}.${process.pid}`, `${JSON.stringify(next, null, 2)}\n`)
    renameSync(`${file}.${process.pid}`, file)
  }
  /** The level saved for the model the session runs, [level], or none. */
  const saveLevel = (level) => saveClaudeSettings((saved) => {
    const id = claudeModelId(claudeModel), { effortLevel: _, ...rest } = saved.modelSettings?.[id] ?? {}
    const { [id]: __, ...others } = saved.modelSettings ?? {}
    const own = level ? { ...rest, effortLevel: level } : rest
    return { ...saved, modelSettings: { ...others, ...(Object.keys(own).length ? { [id]: own } : {}) } }
  })
  /** Another `/effort` ends ultracode: the next turn says so, if one said it began. */
  const endUltracode = () => {
    if (ultracode) ultraNext = ultraNext === 'enter' ? null : 'exit'
    ultracode = false
  }
  /**
   * What 2.1.357 does at `/effort <value>`, and the line it answers with (#6038, the kit's runs on the stubs): a level up to
   * `xhigh` is saved for the model the session runs, `max` and `ultracode` are this session's alone, `auto` removes the saved
   * level and runs `medium`, and any other word changes nothing. The lines for `low`, `medium` and `high` were not recorded:
   * their text after the colon is made up.
   */
  const setEffort = (value) => {
    if (['low', 'medium', 'high', 'xhigh'].includes(value)) {
      endUltracode()
      claudeEffort = value
      saveLevel(value)
      return `Set effort level to ${value} (saved as your default for new sessions): ${EFFORT_LINES[value]}`
    }
    if (value === 'max') {
      endUltracode()
      claudeEffort = value
      return `Set effort level to max (this session only): ${EFFORT_LINES.max}`
    }
    if (value === 'ultracode') {
      ultracode = true
      ultraNext = 'enter'
      claudeEffort = 'max'
      return 'Ultracode on (this session only): dynamic workflows on every task. Effort stays max.'
    }
    if (value === 'auto') {
      endUltracode()
      claudeEffort = 'medium'
      saveLevel(null)
      return 'Effort level set to auto'
    }
    return `Unknown option: ${value}. Options: low, medium, high, xhigh, max, auto, ultracode [on|off]`
  }
  /** `/model <name>`: the model, saved as the home's `model` as it was typed, and the session's effort kept. */
  const setModel = (value) => {
    claudeModel = claudeModelId(value)
    saveClaudeSettings((saved) => ({ ...saved, model: value }))
    return `Set model to \`${claudeDisplay(value)}\` and saved as your default for new sessions`
  }
  // Test-owned file gate, used to stop an engine worker after its command reached the live CLI.
  const modelGate = async command => {
    const log = join(config.root, 'model-control-commands')
    appendFileSync(log, `${engine} ${command}\n`)
    if (config.modelControlGate) {
      while (!existsSync(`${log}.release`)) await new Promise(resolve => setTimeout(resolve, 20))
    }
  }

  /**
   * What runs in the background, by id, in the shape Claude Code 2.1.357 lists it in `background_tasks` (measured
   * 2026-12-23, #6054): on every Stop and SubagentStop, empty when nothing runs, and on no other event. A subagent is
   * still in it at its own SubagentStop, and gone from the next Stop. A workflow is one entry, its agents are not named.
   */
  const inBackground = new Map()
  const listsTasks = (event) => engine === 'claude' && !config.withoutTaskList && (event === 'Stop' || event === 'SubagentStop')

  /**
   * The JSON an event hands its hooks on stdin, in each CLI's own shape: what notify.mjs reads (session,
   * transcript, folder, the event and its source, prompt or reason) and the rest of what the real CLIs
   * were recorded sending (Claude Code's prompt id and permission mode, Codex's turn id, model and
   * permission mode).
   */
  const hookInput = (event, fields) => ({
    session_id: sessionId,
    transcript_path: transcript,
    cwd,
    hook_event_name: event,
    ...(engine === 'codex' ? { model: current.model, permission_mode: permissionMode } : {}),
    // A Claude app session's Claude Code names the app's title for it, and any session the name the person gave it.
    ...(sessionTitle ? { session_title: sessionTitle } : {}),
    ...(listsTasks(event) ? { background_tasks: [...inBackground.values()] } : {}),
    ...fields,
  })
  /**
   * One hook command, as the CLIs run one: through a shell, in the engine's folder and with its
   * environment (Claude Code adds CLAUDE_PROJECT_DIR), the event on stdin, killed once its `timeout`
   * (seconds) is up. Resolves when it exits or is killed: the CLI waits for its hooks before it goes on.
   */
  const runHookCommand = (event, command, timeoutSeconds, input, held) => new Promise((done) => {
    const started = Date.now()
    // What a test reads back: the event, why it fired, and the conversation it named.
    const what = `${event}${input.source || input.reason ? `(${input.source || input.reason})` : ''} session=${input.session_id}`
    // A held hook starts now, which is when notify.mjs says it ran, and is read late (heldHook.mjs). Its own
    // deadline is not spent waiting for that (notify.mjs HOOK_DEADLINE_MS).
    const holding = held ? { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${heldHookUrl}`.trim(), FAKE_HOOK_RELEASE: held.file, HARNESS_HOOK_DEADLINE_MS: '30000' } : {}
    const env = { ...process.env, ...(engine === 'claude' ? { CLAUDE_PROJECT_DIR: cwd } : {}), ...holding }
    let child
    try {
      // What a PostToolUse hook prints is read, as both CLIs read it: its additionalContext reaches the model.
      child = spawn('/bin/sh', ['-c', command], { cwd, env, stdio: ['pipe', event === 'PostToolUse' ? 'pipe' : 'ignore', 'pipe'] })
    } catch (error) {
      hookLog(`${what} could not start: ${error?.message ?? error}`)
      done()
      return
    }
    let stderr = '', stdout = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => { if (stdout.length < 70_000) stdout += chunk })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { if (stderr.length < 2_000) stderr += chunk })
    const limit = (Number(timeoutSeconds) > 0 ? Number(timeoutSeconds) : 60) * 1000
    let killed = false
    // A held hook is not timed: the CLI ran and waited for it at once, and only the daemon heard it late.
    const timer = held ? undefined : setTimeout(() => {
      killed = true
      hookLog(`${what} killed at its timeout of ${limit} ms`)
      child.kill('SIGTERM')
      done()
    }, limit)
    child.on('error', (error) => { clearTimeout(timer); hookLog(`${what} failed: ${error.message}`); done() })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      hookLog(`${what} ${killed ? 'ended after it was killed' : 'ran'} in ${Date.now() - started} ms · exit=${code ?? signal}`
        + (stderr.trim() ? ` · stderr=${JSON.stringify(stderr.trim().slice(0, 500))}` : ''))
      if (stdout.trim()) {
        let context = null
        try { context = JSON.parse(stdout).hookSpecificOutput?.additionalContext ?? null } catch { /* not JSON: the CLIs ignore it here */ }
        if (typeof context === 'string') {
          hookLog(`${event} context=${JSON.stringify(context)}`)
          // Where each CLI puts it: Claude Code an attachment on the tool's turn, Codex developer context.
          if (engine === 'claude') claude({ type: 'attachment', attachment: { type: 'hook_additional_context', hookName: event, content: [context] } })
          else codex('response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: context }] })
        }
      }
      done()
    })
    child.stdin.on('error', () => { /* a hook that exits without reading its input */ })
    child.stdin.end(JSON.stringify(input))
  })
  // The events this release does not have (`withoutHooks`): an older CLI never runs a hook for one.
  const withoutHooks = new Set(config.withoutHooks ?? [])
  // The hooks lost on the way (`lostHooks`), by event or `<event>:<source>`.
  const lostHooks = new Set(config.lostHooks ?? [])
  /**
   * Every hook the settings carry for this event, at once, each command once: resolves once they all ended. Undefined
   * when there is none to run, so a caller can go on in the same tick, as the CLI does with no hook to wait for.
   */
  const runHooks = (event, fields = {}, held = null) => {
    if (!HOOK_EVENTS[engine].has(event) || withoutHooks.has(event)) return undefined
    const blocks = Array.isArray(hookSettings[event]) ? hookSettings[event] : []
    const commands = new Map()
    for (const block of blocks) {
      if (MATCHED_FIELD[event] && !matcherTakes(block?.matcher, fields[MATCHED_FIELD[event]])) continue
      for (const entry of Array.isArray(block?.hooks) ? block.hooks : []) {
        if (entry?.type !== 'command' || typeof entry.command !== 'string' || !entry.command) continue
        if (!commands.has(entry.command)) commands.set(entry.command, entry.timeout)
      }
    }
    if (!commands.size) return undefined
    if (lostHooks.has(event) || (fields.source && lostHooks.has(`${event}:${fields.source}`))) {
      hookLog(`${event}${fields.source ? `(${fields.source})` : ''} session=${sessionId} lost`)
      return undefined
    }
    const input = hookInput(event, fields)
    return Promise.all([...commands].map(([command, timeout]) => runHookCommand(event, command, timeout, input, held))).then(() => {})
  }
  // `!latestop` (Claude Code): its Stop reaches the daemon only after the next turn has been read opening (the
  // test's `late-stop.release` says when), and that turn's prompt hook only as its answer is written, as a loaded
  // daemon took them in the same-words end to end run (2026-11-10): the CLI ran the hooks in order, but their
  // requests were read late.
  let lateStop = null
  let latePrompt = null
  const hookHeld = () => {
    const file = join(config.root, `held-hook-${randomUUID()}`)
    return { file, release: () => writeFileSync(file, '') }
  }

  announceProcess()
  // The composer, as both CLIs keep it: the bottom of the screen, holding what is being typed and nothing
  // else. Enter takes the prompt off it at once and into the conversation; the turn's output is written
  // above it, and it is drawn again below. The fake used to leave a submitted prompt on its composer line
  // until the answer came, which the daemon reads as a draft never sent: it pressed Enter again for it
  // (sessionInput.ts) whenever the turn was slow to start, as one is behind its UserPromptSubmit hook.
  //
  // Drawn as each engine draws its own, as the daemon reads it to know a message can be typed there
  // (lib/composerScreen.ts): Claude Code 2.1.289's box ruled above and below (its `borderStyle: "round"`
  // with no sides), `❯` and the prompt or a dim example in it, and its footer row under the box
  // (`? for shortcuts` while the prompt is empty); Codex 0.160's blank row, bold `›` and the draft or its
  // dim placeholder, a blank row, and its status line (tui/src/bottom_pane, snapshot `empty`). A draft's
  // further lines are indented under the first.
  let buffer = ''
  // The pictures its boxes took, each by the mark that stands for it in the draft (`pasteImage`), and those of [text]. What
  // came of each Ctrl+V, and what each Enter sent with pictures, is a line of `pictures` in the test's root. With no `xclip`
  // of a test's on the daemon's PATH (harness/fakeClipboard.ts) it takes none, and the key is a letter as ever.
  const pictures = new Map()
  const picturesIn = (text) => (text.match(/\[Image #\d+\]/g) ?? []).filter((mark) => pictures.has(mark))
  const pictureClipboard = config.root ? join(config.root, 'bin', 'xclip') : ''
  const takesPictures = () => existsSync(pictureClipboard)
  const notePicture = (what) => appendFileSync(join(config.root, 'pictures'), `${JSON.stringify({ agent: basename(cwd), ...what })}\n`)
  let composerRows = 0
  // What else is drawn there (`bottom`): Codex's footer pursuing a goal (on the right of its status line),
  // the footer of its transcript browser with the composer dimmed whole, a search through the prompt
  // history (the match in the composer, the search under it), a screen of the engine's own in the
  // composer's place (`screen`), and the screens drawn over the whole pane instead (`pager`, on the
  // alternate screen): Codex's transcript browser and overlay in its scrollback mode, Claude Code's
  // transcript view.
  let bottom = null
  let dialog = null
  /**
   * Claude Code's permission over a box that holds something, as 2.1.358 draws it (src/engines/claude/__fixtures__/
   * pictures-permission-over-two-2.1.358-80x24.txt): no row of it is marked and none takes a key, the box stays under it and
   * keeps them all, and in its footer's place it says so. Only with a picture in the box as it asked (`dialog.over`); over a
   * draft of words this stand-in draws its dialog in the box's place, as before. A box sent or emptied, it goes there too.
   */
  const overBox = () => dialog?.over === true && buffer !== ''
  // Codex's `/model` picker while it is open, in the composer's place (see `openModelPicker`).
  let picker = null
  // `!queued` (Codex, #5520): the questions a call queued while the turn goes on, in the order asked (`questions`), those
  // still waiting (`waiting`, their places in `questions`), those answered in the order answered, and the view the hint's
  // key opened, at its place in `waiting`, or null. Drawn above the composer, the open view in its place (`queuedLines`).
  // `queuedTurn` is the turn `!queued` runs in.
  let queuedAsk = null
  let queuedTurn = null
  // The turn that runs, or null. Before the first drawing, which asks (`composerLines`).
  let open = null
  const columns = () => Math.max(20, process.stdout.columns || 80)
  // `!background` (Codex): the commands it left running. It counts them on its working line, and with no turn open on a dim
  // row of its own over the box (0.180.0, engines/codex/__fixtures__/background-waiting-* and stop-working-command-*).
  const leftRunning = new Set()
  const leftCount = () => `${leftRunning.size} background terminal${leftRunning.size === 1 ? '' : 's'} running · /ps to view · /stop to close`
  // Cut to the pane's width, as Codex fits its status line to one row. It names the model and effort the
  // thread runs on, which `/model` changes.
  const statusLine = () => `  \x1b[2m${`${current.model} ${current.effort} · ${cwd}`.slice(0, columns() - 3)}\x1b[0m`
  const goalBottom = (goal) => ({ footer: `  ${current.model} ${current.effort} · ${cwd}   \x1b[35m${goal}\x1b[0m` })
  const browsingFooter = '\x1b[36mBrowsing transcript\x1b[0m\x1b[2m · \x1b[0m↑↓/jk\x1b[2m scroll · \x1b[0m←→/hl\x1b[2m prompts · \x1b[0m↵\x1b[2m rewind · \x1b[0mesc\x1b[2m back\x1b[0m'
  const browsingBottom = { dim: true, footer: browsingFooter, browsing: true }
  const pagerBottom = (prompt, answer) => ({ browsing: true, pager: `\x1b[?1049h\x1b[H\x1b[2J\x1b[2m/ T R A N S C R I P T ${'/ '.repeat(30)}\x1b[0m`
    + `\r\n\x1b[7m› ${prompt}\x1b[0m\r\n\r\n\x1b[2m•\x1b[0m ${answer}\x1b[999;1H${browsingFooter}` })
  // Claude Code's transcript view (ctrl+o, 2.1.289): the conversation over the whole pane, its prompt
  // hidden, and its footer row under a dim rule.
  const transcriptBottom = (prompt, answer) => ({ transcript: true, pager: `\x1b[?1049h\x1b[H\x1b[2J\x1b[48;5;237m❯ ${prompt}\x1b[49m`
    + `\r\n\r\n⏺ ${answer}\x1b[998;1H\x1b[2m${'─'.repeat(60)}\x1b[0m\x1b[999;1H  \x1b[2mShowing detailed transcript · ctrl+o to toggle · ctrl+e to show all\x1b[0m` })
  // Codex's transcript overlay, ctrl+t, in its scrollback mode (pager_overlay/transcript.rs, snapshot
  // `transcript_flag_off_viewer`): over the whole pane, its hints on the last rows.
  const overlayBottom = (prompt, answer) => ({ overlay: true, prompt, answer, pager: `\x1b[?1049h\x1b[H\x1b[2J\x1b[2m/ T R A N S C R I P T ${'/ '.repeat(30)}\x1b[0m`
    + `\r\n\r\n\x1b[1m›\x1b[0m ${prompt}\r\n\r\n\x1b[2m•\x1b[0m ${answer}\x1b[997;1H\x1b[2mCtrl+Space select\x1b[0m`
    + '\x1b[998;1H\x1b[2m ↑/↓ to scroll · pgup/pgdn to page · home/end to jump\x1b[0m\x1b[999;1H\x1b[2m q close · f3 find · esc browse prompts\x1b[0m' })
  // Screens of the engines' own, drawn in the composer's place, that the daemon has no name for: Claude
  // Code's settings (/config, 2.1.289: its Settings tabs, `Search settings…`, and its rows, where Enter
  // and Space change the highlighted setting) and Codex's agent command center (0.160, snapshot
  // `agents_overview_recent_sessions`, where Enter opens the highlighted task). Esc closes either.
  const SETTINGS = [['Auto-compact', 'true'], ['Show tips', 'true'], ['Thinking mode', 'true']]
  const configScreen = () => {
    const state = { query: '', config: true }
    state.screen = () => {
      const rows = SETTINGS.filter(([name]) => name.toLowerCase().includes(state.query.toLowerCase()))
      return [`\x1b[38;5;153m${'─'.repeat(columns())}\x1b[39m`,
        ' \x1b[1m\x1b[38;5;153mSettings:\x1b[0m  \x1b[7m Status \x1b[0m  Config   Usage   \x1b[2m(←/→ or tab to cycle)\x1b[0m', '',
        ` ⌕ ${state.query || '\x1b[2mSearch settings…\x1b[0m'}`, '',
        ...rows.map(([name, value], index) => `${index === 0 ? ' \x1b[38;5;153m❯\x1b[39m' : '  '} ${name.padEnd(40)}${value}`),
        '', ' \x1b[2m\x1b[3mEnter/Space to change · Esc to close\x1b[0m']
    }
    return state
  }
  const centerScreen = () => ({ center: true, screen: () => [
    '  Agent command center  Group: Project  g',
    '   All 2   Needs you 0   Working 0   Ready 0   Inactive 2',
    `  ${'─'.repeat(Math.max(10, columns() - 4))}`,
    '      Tasks                                            Status         Updated',
    '  /  2',
    '  › ○ Task 2                                           Inactive 1m',
    '    ○ Task 1                                           Inactive 2m',
    '', '  ? help  esc back  ↑/↓ move  enter open  n new'] })
  // The prompts sent so far, newest last, which a search through the prompt history (ctrl+r) looks in.
  const history = []
  // Searching them, as each engine draws it: the match in the composer, and Claude Code's
  // `search prompts: …` (or `no matching prompt: …`) or Codex's `reverse-i-search: …` under it.
  const searchBottom = (query) => {
    const match = query ? history.findLast((sent) => sent.toLowerCase().includes(query.toLowerCase())) ?? null : null
    const footer = engine === 'claude'
      ? `  \x1b[2m${query && !match ? 'no matching prompt:' : 'search prompts:'}\x1b[0m ${query}`
      : `  \x1b[2mreverse-i-search: \x1b[0m${query}  \x1b[2menter accept · esc cancel\x1b[0m`
    return { search: true, query, match, text: match ?? '', footer }
  }
  // The suggestions each engine opens while a `/command` or an `@mention` is typed at the end of the
  // draft, until Esc puts them away: Claude Code's under its box, in its footer's place, padded to six rows
  // and the highlighted one coloured (2.1.289, `Kge`); Codex's above its composer, the `/command` list
  // (snapshot `slash_popup_footer_wide`) or the mention menu (`default_unified_mention_popup`).
  const COMMANDS = [['/model', 'Set the AI model'], ['/memory', 'Edit memory files'], ['/mcp', 'Manage MCP servers'], ['/compact', 'Compact the conversation']]
  const FILES = ['README.md', 'src/index.ts', 'src/login.ts']
  let dismissed = null
  const suggestions = (text) => {
    const token = text.split(/\s/).at(-1) ?? ''
    if (bottom || token === dismissed || !/^[/@]/.test(token)) return null
    // Codex only suggests a slash command at the beginning of its first line (sync_command_popup).
    // A path in ordinary prose must not open a menu just because it ends the draft.
    if (engine === 'codex' && token.startsWith('/') && !text.startsWith('/')) return null
    const found = token.startsWith('/')
      ? COMMANDS.filter(([name]) => name.startsWith(token))
      : FILES.filter((file) => file.startsWith(token.slice(1))).map((file) => [file, ''])
    return found.length ? { token, found } : null
  }
  const popupRows = (popup) => {
    if (engine === 'claude') {
      const rows = popup.found.map(([name, description], index) => `  ${index === 0 ? '\x1b[38;5;153m' : ''}${name.padEnd(16)}${description}${index === 0 ? '\x1b[39m' : ''}`)
      return [...Array(Math.max(0, 6 - rows.length)).fill(''), ...rows]
    }
    if (popup.token.startsWith('/')) {
      return [...popup.found.map(([name, description], index) => index === 0
        ? `\x1b[1;7m› ${name.padEnd(9)}\x1b[22m ${description}\x1b[0m`
        : `  \x1b[1m${name.padEnd(9)}\x1b[0m \x1b[2m${description}\x1b[0m`), '']
    }
    return ['  Mentions', '   All Results   Filesystem Only   Plugins', `  ${popup.token.slice(1)}`,
      ...popup.found.map(([file], index) => `${index === 0 ? '›' : ' '} ${file}`),
      '  enter/tab insert · esc close · ↑/↓ select · ←/→ filter', '']
  }
  /** The rows of the pane a row of text takes, wide (CJK, emoji) characters taking two columns. */
  const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u
  const rowsOf = (row) => {
    let width = 0
    for (const char of row.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')) width += WIDE.test(char) ? 2 : 1
    return Math.max(1, Math.ceil(width / columns()))
  }
  // A draft's lines wrapped to the composer, as both engines wrap theirs, two columns in from the edge
  // where their prompt glyph stands: every row after the first is indented under the text.
  const wrapDraft = (text) => text.split('\n').flatMap((line) => {
    const rows = []
    let row = ''
    let width = 0
    for (const char of line) {
      const w = WIDE.test(char) ? 2 : 1
      if (width + w > columns() - 3) { rows.push(row); row = ''; width = 0 }
      row += char
      width += w
    }
    return [...rows, row]
  })
  /** What the composer draws, row by row. */
  const composerLines = () => {
    if (bottom?.screen) return bottom.screen()
    const text = bottom?.text ?? buffer
    const [first = '', ...more] = wrapDraft(text)
    const rest = more.map((row) => `  ${row}`)
    if (engine === 'claude') {
      const rule = `\x1b[38;5;244m${'─'.repeat(columns())}\x1b[39m`
      const input = text ? `\x1b[39m❯ ${first}` : '\x1b[39m❯ \x1b[2mTry "fix lint errors"\x1b[0m'
      const popup = suggestions(text)
      const draft = [input, ...rest]
      // Its cursor, reversed: with pictures in the box Harness reads by it that a Backspace took the space behind one (#6162).
      if (text === buffer && picturesIn(text).length) draft.push(`${draft.pop()}\x1b[7m \x1b[0m`)
      return [...(overBox() ? overBoxLines() : []), rule, ...draft, rule, ...(popup ? popupRows(popup) : [bottom?.footer ?? (text ? '' : '  \x1b[2m? for shortcuts\x1b[0m')])]
    }
    // `!queued`: the working line and the queued block over the composer, or, with its view open, in the composer's place.
    // Any other turn open: its working line over the composer, as Codex draws one while its turn goes on (0.175.0 and
    // 0.180.0, engines/codex/__fixtures__/stop-working-*), which the app's Stop reads before its key (#6069); under it, with
    // `realStop`, the messages waiting.
    const block = queuedAsk ? queuedLines() : open ? atWork(config.realStop ? waiting.listed() : [])
      : leftRunning.size ? [`\x1b[2m${`  ${leftCount()}`.slice(0, columns())}\x1b[0m`] : []
    if (queuedAsk?.view || hidden) return block
    const input = bottom?.dim ? '\x1b[2m› Ask Codex to do anything\x1b[0m'
      : text ? `\x1b[1m›\x1b[0m ${first}` : '\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m'
    const popup = suggestions(text)
    const footer = bottom?.footer ?? statusLine()
    // Codex 0.162 shades its composer, from the row above `›` to the one under the draft, in a shade of the terminal's own
    // background; a pane that answers no background query (`unshadedComposer`: one no window shows) gets none.
    if (config.unshadedComposer || bottom?.dim) return [...block, ...(popup ? popupRows(popup) : ['']), input, ...rest, '', footer]
    const shaded = (row) => `${CODEX_SHADE}${row.replace(/\x1b\[0m/g, `\x1b[0m${CODEX_SHADE}`)}\x1b[K`
    return [...block, ...(popup ? popupRows(popup) : ['']), shaded(''), shaded(input), ...rest.map(shaded), shaded(''), `\x1b[0m${footer}`]
  }
  const atWork = (submitted) => {
    const [working, ...under] = codexAtWork(submitted, (text) => wrapWords(text, columns() - 2))
    if (!leftRunning.size) return [working, ...under]
    // Cut with `…` at the pane's edge.
    const room = columns() - working.replace(/\x1b\[[0-9;]*m/g, '').length, count = ` · ${leftCount()}`
    return [`${working}\x1b[2m${count.length > room ? `${count.slice(0, Math.max(0, room - 1))}…` : count}\x1b[0m`, ...under]
  }
  /**
   * `!queued`'s rows as Codex 0.175.0 draws them (engines/codex/__fixtures__/async-question-*-0.175.0-*.txt): its working
   * line, the answers waiting under `Messages to be submitted after next tool call`, then under `Queued follow-up inputs`
   * either the queued line and its hint, or the view the hint's key opened: `k of n` while two or more wait, the title,
   * the question's own options and the `Other` Codex adds, and its footer. Codex spells the keys `⇧←` on macOS and
   * `shift+←` elsewhere. The spinner and the seconds animate in the real one; only the words count.
   */
  const queuedLines = () => {
    const { questions, waiting, answered, view } = queuedAsk
    const mac = process.platform === 'darwin'
    const left = mac ? '⇧←' : 'shift+←', right = mac ? '⇧→' : 'shift+→', skip = mac ? '⌃]' : 'ctrl+]'
    const lines = atWork(answered.map(({ title, answer }) => [`  ↳ > ${title}`, '', `    \x1b[2m${answer}\x1b[0m`]))
    if (answered.length) lines.push('')
    if (!waiting.length) return lines
    lines.push('\x1b[2m•\x1b[0m Queued follow-up inputs')
    if (!view) {
      const n = waiting.length
      lines.push(`\x1b[2m  ? \x1b[0;1m\x1b[38;5;75m${n} question${n === 1 ? '' : 's'}\x1b[0m`, `    \x1b[1m${left}\x1b[0;2m to answer\x1b[0m`)
      return lines
    }
    const { title, options } = questions[waiting[view.at]]
    const k = view.at + 1, n = waiting.length
    // On `1 of 2` the right key is the main prompt and the left the next question; past the first, the right key is the
    // previous question and there is no main prompt (async-question-opened-2-of-2-0.175.0-100x30.txt).
    const keys = [['enter', 'submit'], [skip, 'skip'], [right, k === 1 ? 'main prompt' : 'prev question'], ...(k < n ? [[left, 'next question']] : [])]
    lines.push('', '', ...(n > 1 ? [`  \x1b[2m${k} of ${n}\x1b[0m`] : []), `  \x1b[38;5;75m${title}\x1b[39m`, '',
      ...[...options, 'Other'].map((label, i) => (i === 0 ? `  \x1b[1;7m› 1. ${label}\x1b[0m` : `    ${i + 1}. ${label}`)), '',
      `  ${keys.map(([key, what]) => `\x1b[1m${key}\x1b[0m ${what}`).join('   ')}`, '')
    return lines
  }
  /** Clears the composer and what is drawn under it, leaving the cursor where it began. */
  const eraseComposer = () => {
    process.stdout.write(`${composerRows > 1 ? `\x1b[${composerRows - 1}A` : ''}\r\x1b[0J`)
    composerRows = 0
  }
  // `composer.hide` in the test's root: the next paste goes in with the composer not drawn, as one caught between two frames, until
  // a key that stops the turn, or a Ctrl-C. Harness holds its Enter back meanwhile. Codex's working line stays (`composerLines`).
  let hidden = false
  const drawComposer = () => {
    if (hidden && engine === 'claude') return
    if (bottom?.pager) { process.stdout.write(bottom.pager); composerRows = 0; return }
    // A dialog takes the composer's place, as the CLIs draw theirs, until it is answered; so does Codex's
    // model picker, until a choice or Esc closes it.
    if ((dialog && !overBox()) || picker) return
    const rows = composerLines()
    process.stdout.write(rows.join('\r\n'))
    composerRows = rows.reduce((sum, row) => sum + rowsOf(row), 0)
  }
  const draw = () => { eraseComposer(); drawComposer() }
  /** The conversation, written above the composer, or above Codex's model picker while it is open, as
   *  its history cells are. `text` ends at the start of a line. */
  const say = (text) => {
    if (picker) { erasePicker(); process.stdout.write(text); drawPicker(); return }
    // A subagent's dialog stays under what its lead goes on to say (#6172).
    if (dialog?.by) { eraseDialog(); process.stdout.write(text); drawDialog(); return }
    eraseComposer(); process.stdout.write(text); drawComposer()
  }
  // A resize redraws the whole frame, as the TUIs do: the composer measured at the old width cannot be
  // taken back row by row.
  process.stdout.on?.('resize', () => {
    if (bottom?.pager || dialog || picker) return
    process.stdout.write('\x1b[H\x1b[2J')
    composerRows = 0
    drawComposer()
  })
  // Out of the browser, back to the composer: the pager's alternate screen left, or the dimmed composer
  // and its footer redrawn. Enter rewinds on the way out.
  const leaveBrowsing = (rewound) => {
    if (bottom.pager) { process.stdout.write('\x1b[?1049l'); bottom = null }
    else { eraseComposer(); bottom = null; composerRows = 0 }
    if (rewound) say('(rewound to an earlier prompt)\r\n')
    else draw()
  }
  process.stdout.write(`\x1b[?2004h${engine === 'claude' ? '✻ Welcome to Claude Code (fake)' : '>_ OpenAI Codex (fake)'}\r\n`)
  const running = keepsAccounts && resumed
    ? runLines(engine, ownHome, resumedFile, engine === 'claude' ? { model: claudeModel, effort: ultracode ? 'ultracode' : claudeEffort } : current) : []
  process.stdout.write(`${[`session ${sessionId}${resumed ? ' (resumed)' : ''}`, ...running].map((line) => `  ${line}\r\n`).join('')}\r\n`)
  drawComposer()
  // `lazySessionStart` (Codex): the source the next prompt's SessionStart names, until that prompt runs it.
  const lazySessionStart = engine === 'codex' && config.lazySessionStart === true
  let lazyStart = lazySessionStart ? (resumed ? 'resume' : 'startup') : null
  if (!lazySessionStart && config.firstHookDelayMs && !resumed) await new Promise((resolve) => setTimeout(resolve, config.firstHookDelayMs))
  if (config.firstHookGate) {
    if (!within(config.root, config.firstHookGate)) throw new Error('first hook gate outside its throwaway home')
    writeFileSync(`${config.firstHookGate}.waiting`, String(process.pid))
    await released(`${config.firstHookGate}.release`)
  }
  noteStart()
  if (!lazySessionStart) await runHooks('SessionStart', { source: resumed ? 'resume' : 'startup' })

  let turn = 0
  // The limit this conversation met last (`!limit`, Claude Code), for `/rate-limit-options`.
  let limited = null
  // The conversation came to this process by a resume: what `refuse-organization` and `refuse-history` refuse the turns of.
  let broughtHere = !!resumed
  const refusesTurns = refuses(engine === 'claude' ? 'organization' : 'history')
  let interruptSlow = null
  // The tool `!holdtool` left running: an interrupt flushes its output, marked aborted, before the turn ends.
  let runningTool = null
  // A Codex turn stopped and not yet written aborted, its Interrupt hooks running: the next prompt waits for it.
  let aborting = undefined
  // The open turn's Stop, held until the test's release file exists (`!heldstop`, `runHookCommand`), or null.
  let heldStop = null
  /** An interrupt key taken (every Ctrl-C, an Esc that stops a turn), noted in `interrupts` under the test's root with
   *  this pid: the proof a test has of how many the engine took. */
  const noteInterrupt = (key) => appendFileSync(join(config.root, 'interrupts'), `${key} ${process.pid}\n`)
  /**
   * Ends the open turn as the person stops it. Both CLIs write a running tool's output, marked aborted, first; Codex
   * then runs its Interrupt hooks and waits for them (here until each ends or is killed at its installed timeout, which
   * Harness writes as the 3 s Codex caps it at) before it writes `turn_aborted` (0.150.0 on, facts-codex §2). No Stop
   * runs for a stopped turn.
   */
  const interrupt = () => {
    if (runningTool) {
      if (engine === 'claude') claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: runningTool, content: '[Request interrupted by user for tool use]', is_error: true }] } })
      else codex('response_item', { type: 'function_call_output', call_id: runningTool, output: 'aborted by user' })
      runningTool = null
    }
    const ended = open
    if (engine === 'claude') claude({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } })
    else {
      const aborted = () => codex('event_msg', { type: 'turn_aborted', turn_id: ended })
      const hooks = runHooks('Interrupt', { turn_id: ended })
      if (hooks) aborting = hooks.then(aborted)
      else aborted()
    }
    open = null
    sayStatus('idle')
    // Its queued questions go with the turn, unanswered (async-question-interrupted-0.175.0-100x30.txt).
    queuedAsk = null
    say(`${config.realStop ? STOPPED_LINE[engine] : '(interrupted)'}\r\n`)
    interruptSlow?.()
  }
  /** Leaving, as `!exit` and Ctrl-C twice do: the CLI reads no more input, and says so to its hooks first (Claude Code's
   *  SessionEnd, reason prompt_input_exit; Codex has none): what is typed meanwhile stays in the terminal, for whatever
   *  runs next. */
  const quit = async () => {
    process.stdin.removeAllListeners('data')
    process.stdin.pause()
    // A Codex turn the first Ctrl-C stopped is written aborted before it leaves, as before its next prompt.
    await aborting
    await runHooks('SessionEnd', { reason: 'prompt_input_exit' })
    process.stdout.write('\x1b[?2004l\r\n')
    process.exit(0)
  }
  // When the last Ctrl-C was taken: a second within 1 s, at an empty composer with no turn open, quits.
  let lastCtrlC = 0
  // The question dialog `!ask` draws, as the real CLIs draw theirs (the parser's fixtures,
  // src/lib/__fixtures__/question-single.txt and question-codex.txt). Claude takes a digit as the
  // choice; Codex moves its cursor on a digit and takes Enter; Esc cancels either.
  // What a person pasted as notes on the option Codex then submitted, for the answer to say.
  let notes = ''
  const DRINK = ['Which drink would you like?', [['Tea', 'Lighter, steeped leaves.'], ['Coffee', 'Stronger, roasted beans.']]]
  // `!askmenu` (Claude Code): the same dialog in the words of its own limit menu.
  const LIKE_MENU = ['What do you want to do?', [['Stop and wait for the build', 'Nothing else until it is green.'], ['Go on', 'It is built beside it.']]]
  let [QUESTION, CHOICES] = DRINK
  // `!queued` (Codex): the questions and options of the stub the 0.175.0 captures were taken on, in its call's shape
  // (engines/codex/__fixtures__/async-question-hook-post-two-in-one-call-0.175.0.json); `!queued` asks the first.
  const QUEUED = [{ title: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL'] }, { title: 'Ship it today?', options: ['Yes', 'No'] }]
  // `!askcut` (Claude Code): a question of four, drawn as Claude Code's fullscreen renderer draws a dialog taller than
  // its pane (engines/claude/__fixtures__/question-4opt-2.1.337-60x20.txt): its tab bar, question and rows 1-2 are gone
  // off the top, which it keeps no history of. Its PreToolUse hook gets the whole question, as Claude Code's does.
  const REGION = 'Which region should the deploy use?'
  const REGIONS = [['us-east-1', 'Virginia, closest to most users.'], ['eu-west-1', 'Ireland, for the EU accounts.'],
    ['ap-south-1', 'Mumbai, for the India pilot.'], ['sa-east-1', 'São Paulo, the cheapest standby.']]
  // The rows a cut dialog keeps on screen: options 3 and 4, with option 1 (the one the test answers) scrolled off.
  const CUT_FROM = 2
  // `!askmany` (Claude Code): one multiSelect question, drawn as Claude Code draws one
  // (__fixtures__/question-multi.txt and question-review.txt). A digit toggles its row, Tab moves on
  // to the Submit tab's review, whose 1 submits the checked rows and 2 goes back; Esc cancels.
  const MANY = 'Which toppings do you want?'
  const TOPPINGS = [['Cheese', 'Melted and savory.'], ['Ham', 'Salty cured meat.'], ['Basil', 'Fresh herb, aromatic.'],
    ['Olives', 'Briny and dark.'], ['Onion', 'Sweet once cooked.'], ['Peppers', 'Crisp and bright.']]
  // `!elicit` (Claude Code): the MCP server whose tool asks the person for input, and what it asks.
  const ELICIT_SERVER = 'deploy'
  const ELICIT_MESSAGE = 'Deploy to staging?'
  // `!account` (Claude Code): the account screen drawn in a turn, with a fake address for each account, so a test can
  // tell whether any of its words left the pane.
  const ACCOUNT_EMAIL = 'dana@example.com'
  // A dialog drawn as its capture holds it, colors kept: read from the file as the directive runs, from the last row
  // `first` takes (and `above` rows over it) down, the capture's blank rows under it left out, as they are the pane's.
  // No such row throws: a renamed or redrawn capture fails the test rather than drawing other rows.
  const captureDialog = (file, first, above = 0) => {
    const rows = readFileSync(file, 'utf8').split('\n')
    const plain = (row) => row.replace(/\x1b\[[0-9;]*m/g, '').trim()
    while (rows.length && !plain(rows.at(-1))) rows.pop()
    const at = rows.findLastIndex((row) => first(plain(row)))
    if (at < above) throw new Error(`fake ${engine}: no dialog in ${file.pathname.split('/').at(-1)}`)
    const lines = rows.slice(at - above)
    // Its last row leaves its color on: the composer drawn after it is in the pane's own colors.
    return [...lines.slice(0, -1), `${lines.at(-1)}\x1b[0m`]
  }
  // `!bypass` (Claude Code): the warning 2.1.351 draws at `--dangerously-skip-permissions` until the person accepts it
  // (#5622), from its last rule down.
  const BYPASS_CAPTURE = new URL('../../src/engines/claude/__fixtures__/bypass-warning-2.1.351-80x24.txt',
    import.meta.url)
  const bypassWarning = () => captureDialog(BYPASS_CAPTURE, (row) => /^─+$/.test(row))
  // `!ratelimit` (Codex): the nudge 0.178.0 draws in its composer's place once a turn ends near a rate limit (#5623),
  // from the padding row over its title down; the capture's conversation above it is the pane's.
  const RATE_LIMIT_CAPTURE = new URL('../../src/engines/codex/__fixtures__/rate-limit-nudge-0.178.0-80x24.txt',
    import.meta.url)
  const rateLimitNudge = () => captureDialog(RATE_LIMIT_CAPTURE, (row) => row === 'Approaching rate limits', 1)
  // `!safety` (Codex): the recourse 0.178.0 draws in its composer's place once a turn failed on a safety policy
  // (#5653), from the padding row over its title down; the capture's failure notice above it is the pane's.
  const SAFETY_CAPTURE = new URL('../../src/engines/codex/__fixtures__/safety-recourse-0.178.0-80x24.txt',
    import.meta.url)
  const safetyRecourse = () =>
    captureDialog(SAFETY_CAPTURE, (row) => row.startsWith('You can choose a rewrite to start'), 1)
  // `!limit` and `/rate-limit-options` (Claude Code): the menu drawn at a usage limit, from its last rule down, its second
  // row with this limit's reset, in one of the forms seen (#6018): `upgrade`, 2.1.351's (#5326); `funds`, 2.1.357's for an
  // account out of usage credits; `credits`, that one with the third row #6018's pane had. The two last also have its error
  // line's end, ` · out of usage credits`, on the screen alone: no record of 2.1.357's was taken, so the transcript and
  // hooks say what 2.1.351 does. Its rows are drawn again without the capture's colors once the cursor moves.
  const LIMIT_CAPTURE = new URL('../../src/engines/claude/__fixtures__/usage-limit-menu-2.1.351-80x24.txt',
    import.meta.url)
  const FUNDS_CAPTURE = new URL('../../src/engines/claude/__fixtures__/usage-limit-menu-funds-2.1.357-80x24.txt',
    import.meta.url)
  const FUNDS_ROW = 'Add funds to continue with usage credits'
  const menuForm = (asked = 'upgrade') => {
    if (!['upgrade', 'credits', 'funds'].includes(asked)) throw new Error(`fake !limit: no such menu, ${asked}`)
    return asked
  }
  const limitMenu = (when, form) => {
    // 2.1.351 rules the menu off with `─`, 2.1.357 with `▔`.
    const lines = captureDialog(form === 'upgrade' ? LIMIT_CAPTURE : FUNDS_CAPTURE, (row) => /^[─▔]+$/.test(row))
      .map((row) => row.replace(/(continue automatically at ).*/, `$1${when}`))
      .map((row) => form === 'credits' ? row.replace(FUNDS_ROW, 'Switch to usage credits') : row)
    const plain = (row) => row.replace(/\x1b\[[0-9;]*m/g, '')
    const first = lines.findIndex((row) => /^ *❯ 1\. /.test(plain(row)))
    return (cursor) => cursor === 0 ? lines : lines.map((row, at) => at < first || at > first + 2 ? row
      : plain(row).replace(/^ *❯? *(?=\d\. )/, at - first === cursor ? '  ❯ ' : '    '))
  }
  // Every pick on the limit menu, one per line (`limit-menu-picks` in the test's root): the row's number, or `Escape`. Its third
  // row spends or asks for money, which Harness must never pick (#6018): a test holds it to never reading a 3 here.
  const limitPicks = join(config.root, 'limit-menu-picks')
  // Until a row is picked or Esc closes it. Its first row stops, its last (a page the person chooses on, which no test opens)
  // and Esc do no more here, and its second has the engine wait, and say so, as it does by itself after the 5-hour limit.
  const askLimit = async () => {
    const menu = limitMenu(limited.when, limited.menu)
    const row = await new Promise((resolve) => {
      eraseComposer()
      dialog = { kind: 'limit', menu, cursor: 0, drawn: 0, resolve }
      drawDialog()
    })
    appendFileSync(limitPicks, `${row === null ? 'Escape' : row + 1}\n`)
    if (row === 1) waitForReset()
  }
  // The wait itself never ends here: every reset is hours ahead.
  const waitForReset = () => {
    const content = `Usage limit reached · set to continue automatically at ${limited.when}`
    claude({ type: 'system', subtype: 'informational', content, isMeta: false, level: 'notice' })
    say(`${content}\r\n\r\n`)
  }
  // Every key a dialog takes, one per line (`question-keys-<engine>` in the test's root): what reached the
  // engine, whoever typed it. A test can arm `question-keys-<engine>.signal`, `{ pid, signal, after, delayMs? }`:
  // once `after` keys in all have reached a dialog, the engine signals that process before it acts on the
  // key, and leaves `.fired` beside it. That is how a test stops an engine worker between two keystrokes of
  // one answer, exactly, rather than whenever its own poll happens to notice the first.
  const questionKeys = join(config.root, `question-keys-${engine}`)
  const keyName = (key) => key.startsWith('\x1b[200~') ? `paste:${key.slice(6).replace(/\x1b\[201~$/, '')}`
    : ({ '\r': 'Enter', '\n': 'Enter', '\t': 'Tab', '\x1b': 'Escape', '\x1b[A': 'Up', '\x1b[B': 'Down',
      [QUEUED_LEFT]: 'S-Left', [QUEUED_RIGHT]: 'S-Right', '\x1d': 'C-]' })[key] ?? key
  const noteDialogKey = (key) => {
    appendFileSync(questionKeys, `${keyName(key)}\n`)
    const armed = `${questionKeys}.signal`
    if (!existsSync(armed)) return
    let trigger
    try { trigger = JSON.parse(readFileSync(armed, 'utf8')) } catch { return }
    const count = readFileSync(questionKeys, 'utf8').split('\n').filter(Boolean).length
    if (count < trigger.after) return
    renameSync(armed, `${questionKeys}.fired`)
    const fire = () => {
      let outcome = 'sent'
      try { process.kill(trigger.pid, trigger.signal) } catch (error) { outcome = String(error?.code ?? error) }
      appendFileSync(`${questionKeys}.fired`, `\n${JSON.stringify({ count, outcome })}\n`)
    }
    // `delayMs`: a moment later instead, once the worker has heard that the key went in.
    if (trigger.delayMs) setTimeout(fire, trigger.delayMs)
    else fire()
  }
  /** [line] in rows of [width] cells at most, as Claude Code wraps a command in its box (2.1.357,
   *  permission-long-2.1.357-80x24.txt): before the space a word no longer fits behind, the space starting the next row. A
   *  word wider than a row is cut at the row's end. */
  const boxRows = (line, width) => {
    const rows = ['']
    for (const word of line.split(/(?= )/)) {
      if (rows.at(-1).length + word.length <= width) { rows[rows.length - 1] += word; continue }
      let rest = word
      if (rows.at(-1) === '') rows.pop()
      for (; rest.length > width; rest = rest.slice(width)) rows.push(rest.slice(0, width))
      rows.push(rest)
    }
    return rows
  }
  /**
   * A Bash command's permission as Claude Code 2.1.357 draws it, at the pane's width
   * (src/engines/claude/__fixtures__/permission-ordinary-2.1.357-80x24.txt, permission-long-, permission-rows-): its frame
   * across the pane, the heading, the model's words, the command between two dashed rules (one row behind a space, or
   * every row behind a `│ ` gutter when it has more than one, its text a cell short of the frame), the question and its
   * rows. Not as a real one draws it, the reader offers no yes from afar (#6063). A subagent's, drawn in its lead's pane,
   * says whose it is in its heading, and how to stop it in its footer (2.1.358, permission-subagent-long-2.1.358-100x40.txt).
   */
  const claudePermit = (command, cursor, agentType) => {
    const wide = columns(), dashed = '╌'.repeat(wide)
    const one = !command.includes('\n') && command.length + 1 <= wide - 1
    const box = one ? [` ${command}`] : command.split('\n').flatMap((line) => boxRows(line, wide - 4)).map((row) => ` │ ${row}`)
    return ['─'.repeat(wide), ` Bash command${agentType ? ` · from the ${agentType} agent` : ''}`, ' Run shell command', dashed, ...box, dashed, ' Do you want to proceed?',
      ...['Yes', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No']
        .map((label, i) => `${cursor === i ? ' ❯ ' : '   '}${i + 1}. ${label}`),
      '', ` tab to amend · ${agentType ? 'ctrl+x ctrl+k twice to stop background agents · ' : ''}esc to cancel`]
  }
  /**
   * A command's approval as Codex 0.180.0 draws it, at the pane's width
   * (src/engines/codex/__fixtures__/approval-command-ordinary-0.180.0-80x24.txt, approval-command-rows-, and 0.172.0's
   * codex-0.172.0-approval-100x30.txt): its title, its environment, `$ ` and the command with its further rows two in,
   * two blank rows, its three rows (one too wide wraps at a space, its wrap five in) and the footer. It names no reason:
   * the model gives one, and this stand-in has none. Without its title the reader offers no yes from afar (#6063).
   */
  const codexPermit = (command, cursor) => {
    const wide = columns()
    const [first, ...more] = command.split('\n')
    const rows = ['Yes, proceed (y)', `Yes, and don't ask again for commands that start with \`${command.split('\n')[0]}\` (p)`,
      'No, and tell Codex what to do differently (esc)'].flatMap((label, i) => {
      const [head, ...wrap] = boxRows(`${i + 1}. ${label}`, wide - 2).map((row) => row.replace(/^ /, ''))
      return [`${cursor === i ? '›' : ' '} ${head}`, ...wrap.map((row) => `     ${row}`)]
    })
    return ['  Would you like to run the following command?', '', '  Environment: local', '',
      `  $ ${first}`, ...more.map((line) => `  ${line}`), '', '', ...rows, '', '  Press enter to confirm or esc to cancel']
  }
  const overBoxLines = () => [...claudePermit(dialog.command, null, dialog.by?.agent_type).slice(0, -1),
    '  \x1b[38;5;248mSend or clear your message to answer · ctrl+s to stash\x1b[39m', '']
  const drawDialog = () => {
    if (overBox()) { draw(); return }
    const rule = '─'.repeat(60)
    const mark = (i, on) => (dialog.cursor === i ? on : ' ')
    if (dialog.kind === 'many') {
      const lines = dialog.review
        ? [rule, '←  ☒ Toppings  ✔ Submit  →', '', 'Review your answers', '', ` ● ${MANY}`,
            `   → ${TOPPINGS.filter((_, i) => dialog.checked.has(i)).map(([label]) => label).join(', ')}`, '',
            'Ready to submit your answers?', '', `${mark(0, '❯')} 1. Submit answers`, `${mark(1, '❯')} 2. Cancel`]
        : [rule, '←  ☐ Toppings  ✔ Submit  →', '', MANY, '',
            ...TOPPINGS.flatMap(([label, description], i) => [`${mark(i, '❯')} ${i + 1}. [${dialog.checked.has(i) ? '✔' : ' '}] ${label}`, `  ${description}`]),
            `${mark(TOPPINGS.length, '❯')} ${TOPPINGS.length + 1}. [ ] Type something`, '     Submit', rule,
            `  ${TOPPINGS.length + 2}. Chat about this`, '', 'Enter to select · ↑/↓ to navigate · Esc to cancel']
      eraseDialog()
      process.stdout.write(`\r\n${lines.join('\r\n')}\r\n`)
      dialog.drawn = lines.length + 1
      return
    }
    // A permission prompt, as the CLIs draw one (__fixtures__/permission-claude.txt, permission-codex.txt).
    const command = dialog.command
    const lines = dialog.kind === 'permit' ? (engine === 'claude'
      ? claudePermit(command, dialog.cursor, dialog.by?.agent_type)
      : codexPermit(command, dialog.cursor))
      // `!elicit` (Claude Code): an MCP server's request for input. Not recorded from a real Claude Code: drawn in the
      // shape of its other dialogs, with rows the question watcher has no name for.
      : dialog.kind === 'account' ? accountScreen(ACCOUNT_EMAIL, ACCOUNT_EMAIL)
      : dialog.kind === 'bypass' || dialog.kind === 'ratelimit' || dialog.kind === 'safety' ? dialog.lines
      : dialog.kind === 'limit' ? dialog.menu(dialog.cursor)
      : dialog.kind === 'elicit'
      ? [rule, ` MCP server "${ELICIT_SERVER}" requests your input`, '', ` ${ELICIT_MESSAGE}`, '',
          ...['Accept', 'Decline'].map((label, i) => `${dialog.cursor === i ? ' ❯ ' : '   '}${i + 1}. ${label}`),
          ' Esc to cancel']
      // `!askcut`: the dialog under its cut top, the rule over it gone with it, and the marker of the lines above.
      : dialog.kind === 'cut'
      ? [...REGIONS.slice(CUT_FROM).flatMap(([label, description], i) => [`${mark(CUT_FROM + i, '❯')} ${CUT_FROM + i + 1}. ${label}`, `     ${description}`]),
          `${mark(REGIONS.length, '❯')} ${REGIONS.length + 1}. Type something.`, ...(dialog.typed === undefined ? [] : [`     ${dialog.typed}`]),
          rule, `  ${REGIONS.length + 2}. Chat about this`, ` ↑ ${4 + 2 * CUT_FROM} more lines`, 'Enter to select · ↑/↓ to navigate · Esc to cancel']
      : engine === 'claude'
      ? [rule, ' ☐ Drink', '', QUESTION, '',
          ...CHOICES.flatMap(([label, description], i) => [`${mark(i, '❯')} ${i + 1}. ${label}`, `     ${description}`]),
          // Its free-text row: chosen, what is typed or pasted goes in under it, and Enter sends that.
          `${mark(2, '❯')} 3. Type something.`, ...(dialog.typed === undefined ? [] : [`     ${dialog.typed}`]),
          rule, '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel']
      : ['  Question 1/1 (1 unanswered)', `  ${QUESTION}`,
          ...CHOICES.map(([label, description], i) => `  ${mark(i, '›')} ${i + 1}. ${label.padEnd(7)} ${description}`),
          `  ${mark(2, '›')} 3. None of the above  Optionally, add details in notes (tab).`,
          `  option ${dialog.cursor + 1}/3 | tab to add notes`, '  enter to submit answer | esc to interrupt']
    // Repainted in place, as a TUI does: a redraw replaces the dialog, it does not stack another below.
    eraseDialog()
    process.stdout.write(`\r\n${lines.join('\r\n')}\r\n`)
    dialog.drawn = lines.length + 1
  }
  const eraseDialog = () => {
    if (dialog?.drawn) process.stdout.write(`\x1b[${dialog.drawn}A\r\x1b[0J`)
    if (dialog) dialog.drawn = 0
  }
  /**
   * `!queued`'s keys, as Codex 0.175.0 takes them while the turn goes on (#5520); true when the key was the queued
   * block's. Behind the queued line only its hint's key, Shift+Left, opens the view; every other key is the composer's,
   * where Esc interrupts the turn. In the view every key is its own but Ctrl-C, which still interrupts it: Esc only closes
   * the view (opened-esc-closes-view-two-in-one-call-0.175.0-80x24 in the spike), an option's digit (or Enter, for the
   * highlighted first) answers its question and Ctrl+] skips it, and the view then moves to the next one waiting, or
   * closes after the last; the digit of the `Other` row does nothing here. Shift+Left is the next question and
   * Shift+Right the previous, or the main prompt from the first, which closes the view.
   */
  const queuedKeys = (part) => {
    const ask = queuedAsk
    if (!ask?.waiting.length) return false
    if (!ask.view) {
      if (part !== QUEUED_LEFT) return false
      ask.view = { at: 0 }
      draw()
      return true
    }
    if (part === '\x03') return false
    for (const key of part.startsWith('\x1b') ? [part] : [...part]) {
      if (!ask.view) break
      const { at } = ask.view
      const { title, options } = ask.questions[ask.waiting[at]]
      const settle = (answer) => {
        ask.waiting.splice(at, 1)
        if (answer !== null) ask.answered.push({ title, answer })
        ask.view = ask.waiting.length ? { at: Math.min(at, ask.waiting.length - 1) } : null
      }
      if (key === '\x1b') ask.view = null
      else if (key === QUEUED_LEFT) { if (at < ask.waiting.length - 1) ask.view.at++ }
      else if (key === QUEUED_RIGHT) { if (at > 0) ask.view.at--; else ask.view = null }
      else if (key === '\x1d') settle(null)
      else if (key === '\r' || key === '\n') settle(options[0])
      else if (/^[1-9]$/.test(key) && Number(key) <= options.length) settle(options[Number(key) - 1])
    }
    draw()
    return true
  }
  // Keys and pastes as the real CLIs take them while a dialog is up. A bracketed paste is one event, never
  // keys, in both (Claude Code's Ink input parser; Codex's crossterm): neither engine's permission prompt
  // takes a paste (Claude Code's Select has no paste handler, Codex's ApprovalOverlay leaves
  // `handle_paste` to its default), so it is dropped, and Enter then confirms the focused row, which is
  // the first: approve (Codex's own test, approval_overlay.rs `enter_sets_last_selected_index…`, expects
  // Accept). In a question, Claude Code drops the paste the same way and Enter picks the focused option;
  // Codex takes a paste as notes on the focused option (request_user_input `handle_paste`) and Enter
  // submits it. Digits pick a row; Codex's `y` approves; arrows move; Esc declines or cancels.
  // A paste split across reads is one paste: its start is held until its end arrives.
  let dialogPaste = ''
  const dialogKeys = (input) => {
    let chunk = dialogPaste + input
    dialogPaste = ''
    const opened = chunk.lastIndexOf('\x1b[200~')
    if (opened >= 0 && chunk.indexOf('\x1b[201~', opened) < 0) { dialogPaste = chunk.slice(opened); chunk = chunk.slice(0, opened) }
    for (const key of chunk.match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[ABCD]|\x1b|\r|\n|\x7f|./gs) ?? []) {
      if (!dialog) return
      noteDialogKey(key)
      dialog.idle?.refresh()
      const settle = (choice) => {
        // An old dialog can survive in tmux scrollback after a redraw/resize, as in the chaos run.
        // Keep the whole frame for that acceptance case; the composer below it is the live screen.
        if (dialog.keepInScrollback) process.stdout.write('\r\n')
        else eraseDialog()
        clearTimeout(dialog.idle)
        const asked = dialog; dialog = null; notes = asked.notes ?? ''; drawComposer(); asked.resolve(choice)
      }
      if (dialog.kind === 'many') {
        // A paste is dropped, as in Claude Code's other dialogs; Enter on a row toggles it.
        if (key.startsWith('\x1b[200~')) continue
        const rows = dialog.review ? 2 : TOPPINGS.length
        if (key === '\x1b[B') { dialog.cursor = Math.min(dialog.cursor + 1, rows - 1); drawDialog(); continue }
        if (key === '\x1b[A') { dialog.cursor = Math.max(dialog.cursor - 1, 0); drawDialog(); continue }
        if (key === '\x1b') { settle(null); continue }
        if (dialog.review) {
          const row = key === '\r' || key === '\n' ? dialog.cursor : /^[12]$/.test(key) ? Number(key) - 1 : -1
          if (row === 0) settle(TOPPINGS.filter((_, i) => dialog.checked.has(i)).map(([label]) => label).join(', '))
          else if (row === 1) { dialog.review = false; dialog.cursor = 0; drawDialog() }
          continue
        }
        const toggle = key === '\r' || key === '\n' ? dialog.cursor : /^[1-9]$/.test(key) ? Number(key) - 1 : -1
        if (toggle >= 0 && toggle < rows) {
          dialog.cursor = toggle
          if (dialog.checked.has(toggle)) dialog.checked.delete(toggle)
          else dialog.checked.add(toggle)
          drawDialog()
        } else if (key === '\t') { dialog.review = true; dialog.cursor = 0; drawDialog() }
        continue
      }
      // The account dialog, the bypass warning, Codex's rate-limit nudge and its safety recourse take only Esc here:
      // their rows are the person's to choose, and no test chooses one. The real Claude Code ones exit on Esc; these
      // close the dialog and go on, so the test reads the pane after it. Codex's two close on Esc, as their footer's
      // `esc back` says.
      if (['account', 'bypass', 'ratelimit', 'safety'].includes(dialog.kind)) {
        if (key === '\x1b') settle(null)
        continue
      }
      if (dialog.typed !== undefined) {
        // Claude Code's free-text row, chosen: a paste or typing goes in, Enter sends it, Esc cancels.
        if (key.startsWith('\x1b[200~')) { dialog.typed += key.slice(6).replace(/\x1b\[201~$/, ''); drawDialog() }
        else if (key === '\x1b') settle(null)
        else if (key === '\r' || key === '\n') { if (dialog.typed.trim()) settle(dialog.typed) }
        else if (key === '\x7f') { dialog.typed = dialog.typed.slice(0, -1); drawDialog() }
        else if (!key.startsWith('\x1b') && key >= ' ') { dialog.typed += key; drawDialog() }
        continue
      }
      // A permission request, an MCP server's request for input and the limit menu settle on the row chosen.
      const byRow = dialog.kind === 'permit' || dialog.kind === 'elicit' || dialog.kind === 'limit'
      // A cut dialog takes the keys of its rows scrolled off too, as Claude Code does: its options are all there.
      const choices = dialog.kind === 'cut' ? REGIONS : CHOICES
      const rows = dialog.kind === 'permit' || dialog.kind === 'limit' ? 3 : dialog.kind === 'elicit' ? 2 : engine === 'claude' ? choices.length : choices.length + 1
      if (key.startsWith('\x1b[200~')) {
        if (!byRow && engine === 'codex') dialog.notes = key.slice(6).replace(/\x1b\[201~$/, '')
        continue
      }
      if (key === '\x1b[B') { dialog.cursor = Math.min(dialog.cursor + 1, rows - 1); drawDialog(); continue }
      if (key === '\x1b[A') { dialog.cursor = Math.max(dialog.cursor - 1, 0); drawDialog(); continue }
      if (!byRow && engine === 'claude' && key === String(choices.length + 1)) {
        dialog.cursor = choices.length
        dialog.typed = ''
        drawDialog()
        continue
      }
      if (byRow) {
        if (key === '\x1b') settle(null)
        else if (key === 'y' && engine === 'codex') settle(0)
        else if (key === '\r' || key === '\n') settle(dialog.cursor)
        else if (/^[1-9]$/.test(key) && Number(key) <= rows) settle(Number(key) - 1)
        continue
      }
      if (key === '\x1b') settle(null)
      else if (key === '\r' || key === '\n') settle(choices[dialog.cursor]?.[0] ?? 'None of the above')
      else if (/^[1-9]$/.test(key) && Number(key) <= rows) {
        dialog.cursor = Number(key) - 1
        if (engine === 'claude') settle(choices[dialog.cursor][0])
        else drawDialog()
      }
    }
  }
  // Codex 0.160's `/model` picker (tui/src/chatwidget/model_popups.rs, luna_reserve_model.rs,
  // model_popup_state.rs, bottom_pane/list_selection_view.rs at rust-v0.160.0), drawn as it draws it
  // and driven by the keys it takes. The quick menu of auto presets with `All models`, or the full list
  // when there are none; the chosen model's reasoning picker; Advanced Reasoning for Max and Ultra; and,
  // for a thread on the reserve model, the one-row picker that lends it an ordinary model's efforts.
  // Rows are the catalog's display names, from `models_cache.json` in this engine's CODEX_HOME. A digit
  // selects its row and accepts it, arrows move, Enter accepts, `s` takes the row for this session only,
  // Esc goes back a screen. A choice is applied with Codex's `thread_settings_applied` record.
  //
  // The list is redrawn in place when "the server" answers, as 0.160 refreshes it from the models
  // endpoint once it is open: `fake-models-server.json` beside the cache (`{ delayMs, models }`) is that
  // answer. Its models replace the cache's, are saved to `models_cache.json`, and renumber an open list,
  // its highlight kept on the same model, while a reasoning screen open over it stays as it is.
  const LUNA_RESERVE_MODEL = 'gpt-reserve'
  const LUNA_MODEL = 'gpt-6-luna'
  const ADVANCED = new Set(['max', 'ultra'])
  const EFFORT_LABELS = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' }
  const effortLabel = (effort) => EFFORT_LABELS[effort] ?? effort
  const MAX_POPUP_ROWS = 8
  const modelsCacheFile = join(codexHome, 'models_cache.json')
  const modelsServerFile = join(codexHome, 'fake-models-server.json')
  const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }
  /** The presets the picker lists, as Codex builds them from its catalog (models-manager
   *  `build_available_models`): by priority, the first listed one the default. */
  const presetsOf = (models) => {
    const presets = (Array.isArray(models) ? models : []).filter((model) => model?.slug)
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
      .map((model) => ({
        model: model.slug, displayName: model.display_name || model.slug, description: model.description ?? '',
        defaultEffort: model.default_reasoning_level ?? 'none', listed: model.visibility === 'list', isDefault: false,
        efforts: (model.supported_reasoning_levels ?? []).map((level) => ({ effort: level.effort, description: level.description ?? '' })),
      }))
    const first = presets.find((preset) => preset.listed) ?? presets[0]
    if (first) first.isDefault = true
    return presets
  }
  const isAuto = (slug) => slug.startsWith('codex-auto-')
  const autoOrder = (slug) => ({ 'codex-auto-fast': 0, 'codex-auto-balanced': 1, 'codex-auto-thorough': 2 })[slug] ?? 3
  const requiresAdvanced = (preset) => ADVANCED.has(preset.defaultEffort) || preset.efforts.some((option) => ADVANCED.has(option.effort))
  /** The effort a full-list row applies at once: its one ordinary effort, or none to choose. */
  const directEffort = (preset) => {
    const choices = preset.efforts.length ? preset.efforts.map((option) => option.effort) : [preset.defaultEffort]
    return choices.length === 1 && !ADVANCED.has(choices[0]) ? choices[0] : null
  }
  /** Words to lines of at most `width`, as ratatui wraps them; a word longer than a line is cut. */
  const wrapWords = (text, width) => {
    const lines = []
    let line = ''
    for (const word of String(text).split(/\s+/).filter(Boolean)) {
      let next = line ? `${line} ${word}` : word
      if (line && next.length > width) { lines.push(line); next = word }
      while (next.length > width) { lines.push(next.slice(0, width)); next = next.slice(width) }
      line = next
    }
    lines.push(line)
    return lines
  }
  /** One screen of the picker, as list_selection_view.rs renders it: header, two blank lines, the rows
   *  (eight at most, scrolled to the highlight), a blank line and the key hints. */
  const renderView = (view) => {
    const cols = Math.max(20, process.stdout.columns || 80)
    const lines = []
    for (const { text, style } of view.header) {
      for (const part of wrapWords(text, cols - 2)) lines.push(`  ${style}${part}${style ? '\x1b[0m' : ''}`)
    }
    lines.push('', '')
    const label = (item) => `${item.name}${item.current ? ' (current)' : item.isDefault ? ' (default)' : ''}`
    const prefixOf = (index) => `${index === view.selected ? '›' : ' '} ${index + 1}. `
    const nameWidth = Math.max(...view.items.map((item, index) => prefixOf(index).length + label(item).length))
    const descriptionColumn = nameWidth + 2
    // The picker's `HideWhenNarrow`: no descriptions when fewer than 24 columns are left for them.
    const descriptions = cols - descriptionColumn >= 24
    if (view.selected < view.top) view.top = view.selected
    if (view.selected >= view.top + MAX_POPUP_ROWS) view.top = view.selected - MAX_POPUP_ROWS + 1
    view.items.slice(view.top, view.top + MAX_POPUP_ROWS).forEach((item, offset) => {
      const index = view.top + offset
      const prefix = prefixOf(index)
      const selected = index === view.selected
      const rows = descriptions && item.description
        ? wrapWords(item.description, cols - descriptionColumn).map((part, line) => line === 0
          ? `${prefix}${label(item).padEnd(descriptionColumn - prefix.length)}${selected ? part : `\x1b[2m${part}\x1b[0m`}`
          : `${' '.repeat(descriptionColumn)}${selected ? part : `\x1b[2m${part}\x1b[0m`}`)
        : wrapWords(label(item), cols - prefix.length).map((part, line) => `${line === 0 ? prefix : ' '.repeat(prefix.length)}${part}`)
      for (const row of rows) lines.push(selected ? `\x1b[36m${row}\x1b[39m` : row)
    })
    lines.push('')
    const highlighted = view.items[view.selected]
    lines.push(highlighted?.secondary
      ? `  enter\x1b[2m ${highlighted.applies ?? 'default'} · \x1b[0ms\x1b[2m session · \x1b[0mesc\x1b[2m back\x1b[0m`
      : '  enter\x1b[2m select · \x1b[0mesc\x1b[2m back\x1b[0m')
    return lines
  }
  const erasePicker = () => {
    if (picker?.drawn) process.stdout.write(`\x1b[${picker.drawn}A\r\x1b[0J`)
    if (picker) picker.drawn = 0
  }
  const drawPicker = () => {
    erasePicker()
    const lines = renderView(picker.stack.at(-1))
    process.stdout.write(`${lines.join('\r\n')}\r\n`)
    picker.drawn = lines.length
  }
  const closePicker = () => { erasePicker(); picker = null; drawComposer() }
  /** Applies a model and effort to the thread, as Codex does once a choice is accepted: the settings
   *  update its app server answers with `thread_settings_applied` (protocol.rs `ThreadSettingsAppliedEvent`). A thread
   *  with no turn yet has no rollout to write it in: its first turn runs the choice, and nothing says it before (0.180.0 on
   *  the stubs, #6038). [saved]: the choice is Codex's default, saved to config.toml for new sessions too. */
  const applyChoice = (model, effort, saved = false) => {
    current = { model, effort }
    if (saved) saveCodexDefault(model, effort)
    if (!existsSync(transcript) || !readFileSync(transcript, 'utf8').includes('"type":"turn_context"')) { closePicker(); return }
    codex('event_msg', {
      type: 'thread_settings_applied',
      thread_id: sessionId,
      thread_settings: {
        model, model_provider_id: 'openai', approval_policy: 'on-request', cwd, runtime_workspace_roots: [cwd],
        reasoning_effort: effort, collaboration_mode: { mode: 'default', settings: { model, reasoning_effort: effort } },
      },
    })
    closePicker()
  }
  /** The reasoning screen's Enter, `enter default`, as 0.180.0 saves it on the stubs (#6038): `model` and
   *  `model_reasoning_effort` in config.toml, each in its own line's place (else above the first table), the rest kept. */
  const saveCodexDefault = (model, effort) => {
    const file = join(codexHome, 'config.toml'), text = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const tableAt = text.search(/^\[/m), rest = tableAt < 0 ? '' : text.slice(tableAt)
    let top = tableAt < 0 ? text : text.slice(0, tableAt), missing = ''
    for (const [key, value] of [['model', model], ['model_reasoning_effort', effort]]) {
      const line = `${key} = ${JSON.stringify(value)}`, own = new RegExp(`^${key}\\s*=.*$`, 'm')
      if (own.test(top)) top = top.replace(own, line)
      else missing += `${line}\n`
    }
    writeFileSync(`${file}.${process.pid}`, `${missing}${top}${rest}`)
    renameSync(`${file}.${process.pid}`, file)
  }
  const view = (id, header, items, selected = items.findIndex((item) => item.current)) =>
    ({ id, header, items, selected: Math.max(0, selected), top: 0 })
  const title = (text) => ({ text, style: '\x1b[1m' })
  const subtitle = (text) => ({ text, style: '\x1b[2m' })
  /** The reasoning picker for a preset, or the choice applied at once when it has one ordinary effort. */
  const openReasoning = (preset) => {
    const choices = preset.efforts.length ? preset.efforts.map((option) => option.effort) : [preset.defaultEffort]
    const ordinary = choices.filter((effort) => !ADVANCED.has(effort))
    const advanced = choices.filter((effort) => ADVANCED.has(effort))
    if (ordinary.length === 1 && !advanced.length) { applyChoice(preset.model, ordinary[0]); return }
    const defaultChoice = ordinary.includes(preset.defaultEffort) ? preset.defaultEffort : null
    const onModel = current.model === preset.model
    const highlight = onModel ? current.effort : defaultChoice ?? ordinary[0]
    const describe = (effort) => preset.efforts.find((option) => option.effort === effort)?.description ?? ''
    const items = ordinary.map((effort) => ({
      name: `${effortLabel(effort)}${effort === defaultChoice ? ' (default)' : ''}`, description: describe(effort),
      // Enter is the default where `s` is offered beside it (the footer's `enter default · s session`).
      current: onModel && effort === highlight, accept: () => applyChoice(preset.model, effort, preset.model !== LUNA_RESERVE_MODEL),
      secondary: preset.model === LUNA_RESERVE_MODEL ? null : () => applyChoice(preset.model, effort),
    }))
    if (advanced.length) {
      items.push({
        name: 'More reasoning…', description: `${advanced.map(effortLabel).join(' and ')} ${advanced.length === 1 ? 'consumes' : 'consume'} usage limits faster`,
        current: onModel && ADVANCED.has(highlight), accept: () => openAdvanced(preset),
      })
    }
    const selected = items.findIndex((item, index) => index < ordinary.length && ordinary[index] === highlight)
    picker.stack.push(view('reasoning', [title(`Select Reasoning Level for ${preset.displayName}`)], items, selected))
    drawPicker()
  }
  const openAdvanced = (preset) => {
    const choices = preset.efforts.map((option) => option.effort).filter((effort) => ADVANCED.has(effort))
      .sort((a, b) => (a === 'ultra') - (b === 'ultra'))
    const items = choices.map((effort) => ({
      name: effortLabel(effort),
      description: effort === 'max' ? 'For difficult problems when quality matters more than speed · higher usage' : 'For demanding work using multiple agents · highest usage',
      current: current.model === preset.model && current.effort === effort, applies: effort === 'ultra' ? 'apply' : 'default',
      accept: () => applyChoice(preset.model, effort), secondary: () => applyChoice(preset.model, effort),
    }))
    picker.stack.push(view('advanced', [title('Advanced Reasoning'), { text: '⚠ Consumes usage limits faster', style: '\x1b[36m' }], items))
    drawPicker()
  }
  /** The full list (`Select Model and Effort`), or null when it would be empty. */
  const allModelsView = (presets, id) => {
    const listed = presets.filter((preset) => preset.listed && !isAuto(preset.model))
    if (!listed.length) return null
    return view(id, [title('Select Model and Effort')], listed.map((preset) => {
      const effort = directEffort(preset)
      return {
        slug: preset.model, name: preset.displayName, description: preset.description, current: preset.model === current.model,
        isDefault: preset.isDefault, accept: () => openReasoning(preset),
        secondary: effort === null ? null : () => applyChoice(preset.model, effort),
      }
    }))
  }
  /** What `/model` opens on: the reserve picker, the quick menu, or the full list when no auto preset is listed. */
  const firstView = (presets) => {
    if (current.model === LUNA_RESERVE_MODEL) {
      const normal = presets.find((preset) => preset.model === LUNA_MODEL)
      if (!normal) return null
      const preset = { ...normal, model: LUNA_RESERVE_MODEL }
      return view('model-selection', [title('Select Model'), subtitle('Other models return when ordinary usage is available again.')],
        [{ slug: LUNA_RESERVE_MODEL, name: normal.displayName, description: normal.description, current: true, accept: () => openReasoning(preset) }])
    }
    const listed = presets.filter((preset) => preset.listed)
    const autos = listed.filter((preset) => isAuto(preset.model)).sort((a, b) => autoOrder(a.model) - autoOrder(b.model))
    if (!autos.length) return allModelsView(presets, 'model-selection')
    const items = autos.map((preset) => ({
      slug: preset.model, name: preset.displayName, description: preset.description, current: preset.model === current.model,
      isDefault: preset.isDefault,
      accept: requiresAdvanced(preset) ? () => openReasoning(preset) : () => applyChoice(preset.model, preset.defaultEffort),
      secondary: requiresAdvanced(preset) ? null : () => applyChoice(preset.model, preset.defaultEffort),
    }))
    if (listed.some((preset) => !isAuto(preset.model))) {
      const currentLabel = listed.find((preset) => preset.model === current.model)?.displayName ?? current.model
      items.push({
        slug: 'All models', name: 'All models', description: `Choose a specific model and reasoning level (current: ${currentLabel})`,
        current: !items.some((item) => item.current), accept: openAllModels,
      })
    }
    return view('model-selection', [title('Select Model'), subtitle('Pick a quick auto mode or browse all models.')], items)
  }
  // `All models` closes the quick menu and opens the full list in its place: Esc from it closes the picker.
  const openAllModels = () => {
    const next = allModelsView(picker.presets, 'all-models-selection')
    if (!next) { closePicker(); say('No additional models are available right now.\r\n'); return }
    picker.stack = [next]
    drawPicker()
  }
  const openModelPicker = () => {
    const presets = presetsOf(readJson(modelsCacheFile)?.models)
    eraseComposer()
    picker = { stack: [], drawn: 0, presets }
    const first = firstView(presets)
    if (!first) {
      picker = null
      say(current.model === LUNA_RESERVE_MODEL
        ? 'Luna model settings are unavailable; please try /model again in a moment.\r\n'
        : 'No additional models are available right now.\r\n')
      return
    }
    picker.stack = [first]
    drawPicker()
    // The server's answer, once it comes, for this opening only (model_popup_state.rs `on_models_loaded`).
    const server = readJson(modelsServerFile)
    if (!server || !Array.isArray(server.models)) return
    const opened = picker
    setTimeout(() => {
      writeFileSync(modelsCacheFile, JSON.stringify({ ...readJson(modelsCacheFile), fetched_at: new Date().toISOString(), models: server.models }, null, 2))
      if (picker !== opened) return
      const presets = presetsOf(server.models)
      if (JSON.stringify(presets) === JSON.stringify(picker.presets)) return
      picker.presets = presets
      const parent = picker.stack[0]
      if (parent.id !== 'model-selection' && parent.id !== 'all-models-selection') return
      const refreshed = parent.id === 'model-selection' ? firstView(presets) : allModelsView(presets, parent.id)
      if (!refreshed) { closePicker(); return }
      // The highlight stays on the same model, by slug, wherever its row moved to.
      const slug = parent.items[parent.selected]?.slug
      const kept = refreshed.items.findIndex((item) => item.slug === slug)
      if (kept >= 0) refreshed.selected = kept
      picker.stack[0] = refreshed
      if (picker.stack.length === 1) drawPicker()
    }, Number(server.delayMs) || 0)
  }
  /** Keys while the picker is up. Returns what is left once it closes, for the composer. */
  const pickerKeys = (chunk) => {
    let rest = ''
    for (const key of chunk.match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g) ?? []) {
      if (!picker) { rest += key; continue }
      const top = picker.stack.at(-1)
      if (key === '\x1b' || key === '\x03') {
        picker.stack.pop()
        if (picker.stack.length) drawPicker()
        else closePicker()
      } else if (key === '\x1b[A' || key === '\x1b[B') {
        top.selected = (top.selected + (key === '\x1b[A' ? top.items.length - 1 : 1)) % top.items.length
        drawPicker()
      } else if (key === '\r' || key === '\n') top.items[top.selected]?.accept()
      else if (key === 's' && top.items[top.selected]?.secondary) top.items[top.selected].secondary()
      else if (/^[1-9]$/.test(key) && Number(key) <= top.items.length) {
        top.selected = Number(key) - 1
        top.items[top.selected].accept()
      }
      // Anything else, a paste included, is dropped: the list is not searchable.
    }
    return rest
  }
  const compact = () => {
    if (engine === 'claude') {
      claude({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'manual', preTokens: 4096 } })
      claude({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.' } })
    } else {
      codex('compacted', { message: 'Summary of the conversation so far.', replacement_history: [] })
    }
  }
  // [thought]: the final message thought first. Claude Code writes each block of a message as a line of its own, each with the
  // message's stop reason (2.1.322): its thinking, then its text, both `end_turn`, under one message id.
  const finish = async (text, thought = false) => {
    if (latePrompt) {
      const { release, hooks } = latePrompt
      latePrompt = null
      release()
      await hooks
    }
    const ended = open
    if (engine === 'claude') {
      if (thought) claude({ type: 'assistant', message: { id: `msg_${turn}`, role: 'assistant', model: claudeModel, content: [{ type: 'thinking', thinking: 'how to say it' }], stop_reason: 'end_turn' } })
      claude({ type: 'assistant', message: { id: `msg_${turn}`, role: 'assistant', model: claudeModel, content: [{ type: 'text', text }], stop_reason: 'end_turn' } })
    } else {
      codex('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text }], phase: 'final_answer' } })
    }
    open = null
    say(`\r\n${text}\r\n\r\n`)
    // The Stop hooks run once the answer is in, and the CLI waits for them before it takes the next prompt; an
    // interrupt or an error ends a turn without them. Codex runs them before it writes the turn's task_complete
    // (0.144.0 and 0.169.0, facts-codex §2), so its end is never read before its Stop has come. Claude Code is idle in
    // its record only then.
    const held = heldStop
    heldStop = null
    await runHooks('Stop', { stop_hook_active: false, ...(engine === 'codex' ? { turn_id: ended } : {}) }, held)
    if (lagging) { append(lagging.join('')); lagging = null }
    sayStatus('idle')
    if (engine === 'codex') codex('event_msg', { type: 'task_complete', turn_id: ended, last_agent_message: text })
  }
  /**
   * What Claude Code hands its SubagentStart and SubagentStop hooks (facts-claude §2): the subagent's id and type, and
   * no version. A stop says whether a Stop hook continued it.
   * An empty [type] is one of Claude Code's own forked agents (a prompt suggestion, `/btw`), which ends with no start.
   */
  const subagentInput = (agentId, { type = 'general-purpose', stop = false } = {}) =>
    ({ agent_id: agentId, agent_type: type, ...(stop ? { stop_hook_active: false } : {}) })
  /** A running subagent as `inBackground` lists it. */
  const subagentTask = (id, description) => ({ id, type: 'subagent', status: 'running', description, agent_type: 'general-purpose' })

  // A permission asked for in a turn, answered: the command run (and written as the engine writes it)
  // or not. Returns what the turn says of it. `turnOf` is the turn that asked.
  const answered = (command, row, turnOf = turn) => {
    const allowed = row === 0 || row === 1
    const id = `call_${turnOf}_p`
    if (allowed) {
      if (engine === 'claude') {
        claude({ type: 'assistant', message: { id: `msg_${turnOf}_p`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }], stop_reason: 'tool_use' } })
        claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `ran ${command}` }] } })
      } else {
        codex('response_item', { type: 'function_call', call_id: id, name: 'exec_command', arguments: JSON.stringify({ cmd: command }) })
        codex('response_item', { type: 'function_call_output', call_id: id, output: `ran ${command}` })
      }
    }
    return allowed ? `ran ${command}` : `did not run ${command}`
  }
  // The same, and the turn over with it.
  const permitted = (command, row, turnOf = turn) => finish(answered(command, row, turnOf))
  // A dialog in the composer's place, as the CLIs draw theirs, until it is answered. Claude Code also says so to its
  // Notification hooks once a permission or MCP input dialog has waited 6 s with no key (2.1.x: `permission_prompt`,
  // "Claude needs your permission to use Bash"; `elicitation_dialog`): each key starts the wait again, and an answer in
  // time sends none. Codex has no such hook.
  const PERMIT_NOTICE_MS = 6_000
  const noticeDialog = (state, notice, noticeMs = PERMIT_NOTICE_MS) => {
    eraseComposer()
    const over = engine === 'claude' && state.kind === 'permit' && picturesIn(buffer).length > 0
    dialog = { cursor: 0, drawn: 0, over, ...state, idle: setTimeout(() => { void runHooks('Notification', notice) }, noticeMs) }
    drawDialog()
  }
  /** What a permission request hands its hooks: the tool and its input, as each CLI names them. */
  const permitInput = (command) => engine === 'claude'
    ? { tool_name: 'Bash', tool_input: { command }, permission_suggestions: [] }
    : { turn_id: open, tool_name: 'exec_command', tool_input: { cmd: command } }
  /** [by]: the subagent that asks (`subagentInput`), in its lead's pane; the lead itself when absent. */
  const permitDialog = (command, resolve, noticeMs, by) => {
    noticeDialog({ kind: 'permit', command, by, resolve }, { message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' }, noticeMs)
    // Claude Code runs its PermissionRequest hooks beside the dialog it has just drawn, not before it, in the lead's
    // own session (2.1.209 and 2.1.326, facts-claude §2), a subagent's with its id and type.
    if (engine === 'claude') void runHooks('PermissionRequest', { ...by, ...permitInput(command) })
  }
  /**
   * Asks permission to run [command]: Codex first runs its PermissionRequest hooks and waits for them (facts-codex §2),
   * then draws the request; Claude Code draws it at once. [resolve] takes the row chosen.
   */
  const askPermission = (command, resolve, noticeMs) => {
    const hooks = engine === 'codex' ? runHooks('PermissionRequest', permitInput(command)) : undefined
    if (hooks) void hooks.then(() => permitDialog(command, resolve, noticeMs))
    else permitDialog(command, resolve, noticeMs)
  }
  /**
   * A question asked through the engine's question tool, its dialog drawn from [state]: the tool's PreToolUse hooks
   * first, waited for, as both CLIs wait for them before the tool runs; Claude Code then also runs its
   * PermissionRequest hooks beside the dialog, a second wait on the same one (facts-claude §5). Resolves with the answer.
   *
   * Claude Code's call is in its transcript before the dialog is drawn (0.3 s before on 2.1.337 and 2.1.358, up to 0.1 s
   * after on 2.1.209, #6153), its result once it is answered, or rejected at Esc.
   */
  const askQuestion = async (questions, state) => {
    const tool = { tool_name: engine === 'claude' ? 'AskUserQuestion' : 'request_user_input', tool_input: { questions } }
    const id = engine === 'claude' ? `toolu_${turn}` : `call_${turn}_q`
    if (engine === 'claude') claude({ type: 'assistant', message: { id: `msg_${turn}_q`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: tool.tool_name, input: tool.tool_input }], stop_reason: 'tool_use' } })
    await runHooks('PreToolUse', { ...(engine === 'codex' ? { turn_id: open } : {}), ...tool, tool_use_id: id })
    const choice = await new Promise((resolve) => {
      eraseComposer()
      dialog = { cursor: 0, drawn: 0, ...state, resolve }
      drawDialog()
      if (engine === 'claude') void runHooks('PermissionRequest', { ...tool, permission_suggestions: [] })
    })
    if (engine === 'claude') {
      const [{ question }] = questions
      const result = choice === null ? { content: 'The tool use was rejected.', is_error: true } : { content: `User has answered your questions: "${question}"="${choice}"` }
      claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...result }] } })
      if (choice !== null) say(`⏺ User answered Claude's questions:\r\n  ⎿  · ${question} → ${choice}\r\n`)
    }
    return choice
  }
  // `!permitnext` and `!permitpicture`: the request waiting for the next paste, or for that many pictures in the box.
  let armed = null
  const askIfArmed = (pictures = 0) => {
    if (armed?.pictures !== pictures) return
    const { command, settled } = armed
    armed = null
    askPermission(command, settled)
  }

  /** A Codex turn's first records: its start, what it runs and the person's prompt. */
  const codexAsked = (prompt) => {
    codex('event_msg', { type: 'task_started', turn_id: open })
    codex('turn_context', { turn_id: open, model: current.model, [CODEX_EFFORT_KEY]: current.effort, collaboration_mode: { mode: 'default' } })
    codex('event_msg', { type: 'item_completed', turn_id: open, item: { type: 'UserMessage', id: open, content: [{ type: 'text', text: prompt, text_elements: [] }] } })
  }
  /**
   * A turn the server refuses at its first request: the prompt, then the refusal in the engine's own record, and no thought,
   * answer or Stop. At [limit] (`!limit`), or with none in a conversation this home's account may not go on with
   * (`refuse-organization`, `refuse-history`), whose words name no limit.
   */
  const refusedTurn = async (prompt, limit) => {
    if (engine === 'codex') {
      const started = Date.now()
      codexAsked(prompt)
      const error = limit?.error ?? {
        message: JSON.stringify({ error: { message: 'The encrypted content could not be verified. Reason: Encrypted content organization_id did not match the target organization.',
          type: 'invalid_request_error', param: null, code: 'invalid_encrypted_content' } }),
        codex_error_info: 'bad_request',
      }
      if (limit?.rateLimits) codex('event_msg', { type: 'token_count', info: null, rate_limits: limit.rateLimits })
      const ended = Date.now()
      codex('event_msg', { type: 'task_complete', root_turn_id: open, turn_id: open, last_agent_message: null, error,
        started_at: Math.floor(started / 1000), completed_at: Math.floor(ended / 1000), duration_ms: ended - started })
      open = null
      say(`\r\n■ ${error.message}\r\n\r\n`)
      return
    }
    limited = limit
    claude({ type: 'user', message: { role: 'user', content: prompt } })
    const { text, fields } = limit ?? {
      text: 'Nothing was sent: this session has held a conversation from an organization whose policy disables using it outside that '
        + 'organization. To go on, you can sign in to that organization with no API key or token set in its place, or restart Claude Code.',
      fields: { error: 'oauth_org_not_allowed' },
    }
    if (limit) {
      write({ type: 'api-request', sessionId, id: randomUUID(), timestamp: now(), version, querySource: 'repl_main_thread',
        params: { model: claudeModel, output_config: { effort: claudeEffort } } })
    }
    claude({ type: 'assistant', message: { id: randomUUID(), type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }],
      stop_reason: 'stop_sequence', stop_sequence: '' }, ...fields, isApiErrorMessage: true })
    open = null
    say(`\r\n${text}${limit && limit.menu !== 'upgrade' ? ' · out of usage credits' : ''}\r\n\r\n`)
    if (limit?.waits) waitForReset()
    write({ type: 'last-prompt', lastPrompt: prompt, leafUuid: parent, sessionId })
    await runHooks('StopFailure', { error: fields.error, last_assistant_message: text })
    sayStatus('idle')
    if (limit && !limit.waits) await askLimit()
  }

  /** One request: [raw] is what was sent, and [texts] its messages when a stop sent several together. */
  const handle = async (raw, texts = [raw]) => {
    // A stopped Codex turn is written aborted before the next prompt is taken.
    await aborting
    const prompt = raw.trim()
    // Enter on an empty composer takes nothing.
    if (!prompt) return
    history.push(prompt)
    // The prompt the CLI took, in the conversation, where both CLIs show what was sent.
    for (const text of texts) say(`${config.realStop && engine === 'claude' ? '❯' : '>'} ${text.trim().replace(/\n/g, '\r\n  ')}\r\n`)
    if (prompt === '!exit') await quit()
    if (engine === 'claude' && /^\/(?:model|effort) \S+$/.test(prompt)) {
      await modelGate(prompt)
      const [, command, value] = /^\/(model|effort) (\S+)$/.exec(prompt)
      const output = command === 'model' ? setModel(value) : setEffort(value)
      // Written as 2.1.357 writes a local command (#6038): a caveat, the command and its output, linked by `parentUuid` and
      // sharing one `promptId`. This fake tests the process boundary; it is not real-model acceptance evidence.
      const promptId = randomUUID()
      claude({ type: 'user', isMeta: true, promptId, message: { role: 'user', content: COMMAND_CAVEAT } })
      claude({ type: 'user', promptId, message: { role: 'user', content: `<command-name>/${command}</command-name>\n            <command-message>${command}</command-message>\n            <command-args>${value}</command-args>` } })
      claude({ type: 'user', promptId, message: { role: 'user', content: `<local-command-stdout>${output}</local-command-stdout>` } })
      say(`${output}\r\n`)
      return
    }
    if (limited && prompt === '/rate-limit-options') {
      await askLimit()
      return
    }
    if (prompt === '!compact') {
      // `/compact` is a command, not a turn: a summary replaces the history, and Claude Code announces
      // the same session again (SessionStart, source compact), which makes the daemon re-read it.
      compact()
      say('(compacted)\r\n')
      if (engine === 'claude') await runHooks('SessionStart', { source: 'compact' })
      return
    }
    if (engine === 'claude' && /^\/compact(\s|$)/.test(prompt)) {
      // Claude Code's own /compact, written as 2.1.290 writes it (recorded by daemon QA): the command as a
      // plain user line, the compaction, a caveat and the command's tags, then its output. There is no
      // answer, no UserPromptSubmit and no turn of its own, and it announces the same session again.
      claude({ type: 'user', message: { role: 'user', content: prompt } })
      compact()
      claude({ type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.</local-command-caveat>' } })
      claude({ type: 'user', message: { role: 'user', content: '<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>' } })
      claude({ type: 'user', message: { role: 'user', content: '<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>' } })
      say('(compacted)\r\n')
      await runHooks('SessionStart', { source: 'compact' })
      return
    }
    const other = /^!resume (\S+)$/.exec(prompt)?.[1]
    if (other && !existsSync(conversationFile(other))) {
      say(`(no conversation ${other})\r\n`)
      return
    }
    if (prompt === '!clear' || other) {
      // The old conversation ends (its open turn first), a new id and transcript begin, or another conversation goes
      // on, and the engine says both through its hooks, as the real CLIs do.
      if (open) await finish(`(interrupted by ${other ? 'another' : 'a new'} conversation)`)
      await runHooks('SessionEnd', { reason: other ? 'resume' : 'clear' })
      // The conversation that ended is on disk before the next begins.
      if (unwritten) createLate()
      sessionId = other ?? randomUUID()
      transcript = conversationFile(sessionId)
      mkdirSync(dirname(transcript), { recursive: true })
      if (holdsRollout) holdRollout()
      else if (!other) {
        if (lateTranscript) holdTranscript()
        else writeFileSync(transcript, '')
      }
      parent = null
      turn = 0
      limited = null
      broughtHere = !!other
      if (!other) {
        if (engine === 'codex') codex('session_meta', { id: sessionId, cli_version: version, cwd, source: 'cli' })
        nameOwner(signedIn)
      }
      announceProcess()
      say(other ? `(resumed ${other})\r\n` : '(new conversation)\r\n')
      const source = other ? 'resume' : 'clear'
      if (other) noteStart()
      if (lazySessionStart) lazyStart = source
      else await runHooks('SessionStart', { source })
      return
    }
    if (config.submissionGate && /^!latestart\b/.test(prompt)) {
      // Taken off the composer (above), its turn not started: the daemon's check of the submission finds
      // the composer clear and no turn yet, and keeps looking, until the test releases it.
      const release = join(config.root, 'submitted-prompts.release')
      while (!existsSync(release)) await new Promise((resolve) => setTimeout(resolve, 20))
    }
    runningTool = null
    if (open) await finish('(interrupted by a new prompt)')
    const late = lateStop
    lateStop = null
    const lateLimit = engine === 'codex' && /^!latelimit\b/.test(prompt.replace(START_HEADER, '')) ? { file: join(config.root, 'late-limit.release') } : null
    const promptHeld = late ? hookHeld() : lateLimit
    if (lazyStart) {
      const source = lazyStart
      lazyStart = null
      const started = runHooks('SessionStart', { source }, lateLimit)
      if (!lateLimit) await started
    }
    // Both CLIs run their UserPromptSubmit hooks on every prompt, before the prompt is taken: notify.mjs
    // sends it through the same door as SessionStart, the catch hook that re-registers a session whose
    // start-up announcement the daemon missed. The fields beyond the prompt are those each CLI was
    // recorded sending.
    const promptHooks = runHooks('UserPromptSubmit', engine === 'claude'
      ? { prompt_id: randomUUID(), permission_mode: permissionMode, prompt }
      : { turn_id: `turn-${turn + 1}`, prompt }, promptHeld)
    if (!late && !lateLimit) await promptHooks
    // `!fail nudge` (Codex): the rate-limit nudge drawn before the turn is written, which waits for the test's
    // `nudge.release`: the daemon reads the dialog before it sees that turn's start, as it can under load (#5682).
    let nudged
    if (engine === 'codex' && /^!fail nudge$/.test(prompt.replace(START_HEADER, ''))) {
      const lines = rateLimitNudge()
      nudged = new Promise((resolve) => {
        eraseComposer()
        dialog = { kind: 'ratelimit', lines, cursor: 0, drawn: 0, resolve }
        drawDialog()
      })
      const release = join(config.root, 'nudge.release')
      await released(release)
      rmSync(release, { force: true })
    }
    turn++
    open = `turn-${turn}`
    turnEffort = null
    // Codex draws its working line as the turn starts: on screen by the time the test knows of the turn.
    if (engine === 'codex') draw()
    if (config.realStop) appendFileSync(join(config.root, 'read-prompts'), `${JSON.stringify(texts)}\n`)
    sayStatus('busy')
    const limit = /^!(?:late)?limit(?:\s+(\S+))?(?:\s+(\S+))?$/.exec(prompt.replace(START_HEADER, ''))
    if (limit || broughtHere && refusesTurns) {
      await refusedTurn(prompt, limit && (engine === 'claude' ? { ...claudeLimit(limit[1], claudeModel), menu: menuForm(limit[2]) }
        : codexLimit(limit[1], current.model)))
      return
    }
    if (engine === 'claude') {
      if (/^!lagwrite(?:\s|$)/.test(prompt.replace(START_HEADER, ''))) lagging = []
      // `/<name>` of a skill in the home: its command and its text, and its turn runs at the effort its frontmatter names.
      const skillName = /^\/([\w-]+)$/.exec(prompt.replace(START_HEADER, ''))?.[1]
      const skill = skillName ? skillOf(ownHome, skillName) : null
      if (skill) {
        const promptId = randomUUID()
        claude({ type: 'user', promptId, message: { role: 'user', content: `<command-message>${skillName}</command-message>\n<command-name>/${skillName}</command-name>` } })
        claude({ type: 'user', isMeta: true, promptId, message: { role: 'user', content: [{ type: 'text', text: `Base directory for this skill: ${skill.dir}\n\n${skill.body}` }] } })
        if (skill.effort) turnEffort = skill.effort
      } else claude({ type: 'user', message: { role: 'user', content: texts.length > 1 ? texts.map((text) => ({ type: 'text', text })) : prompt } })
      // An `ultrathink` prompt runs its own turn at `xhigh`, and leaves the session's level as it was.
      if (/\bultrathink\b/i.test(prompt)) {
        claude({ type: 'attachment', attachment: { type: 'ultrathink_effort' } })
        turnEffort = 'xhigh'
      }
      if (ultraNext) claude({ type: 'attachment', attachment: ultraNext === 'enter' ? { type: 'ultra_effort_enter', reminderType: 'full' } : { type: 'ultra_effort_exit' } })
      ultraNext = null
      claude({ type: 'assistant', message: { id: `msg_${turn}_t`, role: 'assistant', model: claudeModel, content: [{ type: 'thinking', thinking: `considering: ${prompt}` }], stop_reason: null } })
      if (late) {
        await released(join(config.root, 'late-stop.release'))
        late.release()
        await late.stop
        // The prompt hook comes in once the turn's answer is written (`finish`), after any Stop grace has run out.
        latePrompt = { release: promptHeld.release, hooks: promptHooks }
      }
    } else {
      codexAsked(prompt)
      codex('response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: `considering: ${prompt}` }] })
    }
    // `!heldstop`: this turn's Stop reaches the daemon only once the test writes `held-stop.release` (a second in one
    // test removes it first), and the CLI waits for it all that time: Codex writes its task_complete only after it. What
    // follows it is the turn's prompt, so a turn that asks the person can have its Stop held too.
    const asked = prompt.replace(START_HEADER, '')
    const holding = /^!heldstop(?:\s+|$)/.exec(asked)
    heldStop = holding ? { file: join(config.root, 'held-stop.release') } : null
    const directive = /^!(\w+)\s*(.*)$/.exec(asked.slice(holding ? holding[0].length : 0))
    if (directive?.[1] === 'grow' || directive?.[1] === 'burst') {
      // `grow` writes the way Codex compacts — a snapshot at a time, with the engine still working in
      // between — so a live tail sees a few MiB per read. `burst` writes it all at once.
      const mib = Number(directive[2]) || 1
      const chunk = 'x'.repeat(1024 * 1024 - 256)
      for (let i = 0; i < mib; i++) {
        if (engine === 'claude') claude({ type: 'user', isCompactSummary: true, message: { role: 'user', content: chunk } })
        else codex('compacted', { message: chunk, replacement_history: [] })
        if (directive[1] === 'grow' && i % 4 === 3) await new Promise((resolve) => setTimeout(resolve, 60))
      }
    }
    if (directive?.[1] === 'tool') {
      const id = `call_${turn}`
      if (engine === 'claude') {
        claude({ type: 'assistant', message: { id: `msg_${turn}_u`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: directive[2] } }], stop_reason: 'tool_use' } })
        claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `ran ${directive[2]}` }] } })
      } else {
        codex('response_item', { type: 'function_call', call_id: id, name: 'exec_command', arguments: JSON.stringify({ cmd: directive[2] }) })
        codex('response_item', { type: 'function_call_output', call_id: id, output: `ran ${directive[2]}` })
      }
    }
    if (engine === 'claude' && directive?.[1] === 'background') {
      // Claude Code 2.1.322's Bash tool with `run_in_background` (recorded 2026-11-12, docs/plans/2026-11-12-background-count-plan.md):
      // the command runs in a shell that is the engine's direct child and that the trailing `pwd` keeps alive while it
      // runs, and the turn ends without waiting for it.
      const command = directive[2]
      const id = `toolu_${turn}_sh`
      claude({ type: 'assistant', message: { id: `msg_${turn}_sh`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }], stop_reason: 'tool_use' } })
      claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Command running in background with ID: bg_${turn}` }] } })
      const home = claudeHome ?? join(homedir(), '.claude')
      const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`
      const tag = randomUUID().replaceAll('-', '')
      const snapshot = join(home, 'shell-snapshots', `snapshot-sh-${Date.now()}-${tag.slice(0, 6)}.sh`)
      const cwdFile = join(home, `claude-${tag.slice(6, 10)}-cwd`)
      // Claude Code writes its snapshot before it sources it; a `source` of a missing file ends a POSIX `sh` (macOS's
      // bash as sh) at once, so the command would never run.
      mkdirSync(dirname(snapshot), { recursive: true })
      writeFileSync(snapshot, '')
      spawn('/bin/sh', ['-c', `source ${quoted(snapshot)} 2>/dev/null || true && eval ${quoted(command)} < /dev/null && pwd -P >| ${quoted(cwdFile)}`], { stdio: 'ignore' })
      await finish(`started in the background: ${command}`)
      return
    }
    if (engine === 'codex' && directive?.[1] === 'background') {
      // A command that outlasts the time Codex waits for one is answered with its session, and the turn goes on without it.
      // Its end starts no turn: only the count on the screen says it (0.180.0).
      const id = `call_${turn}`
      codex('response_item', { type: 'function_call', call_id: id, name: 'exec_command', arguments: JSON.stringify({ cmd: directive[2] }) })
      codex('response_item', { type: 'function_call_output', call_id: id, output: `Process running with session ID ${turn}` })
      const command = spawn('/bin/sh', ['-c', directive[2]], { stdio: 'ignore' })
      leftRunning.add(command)
      command.once('exit', () => {
        leftRunning.delete(command)
        // What is drawn in the composer's place stays: the composer comes back with the count as it is then.
        if (!dialog && !picker && !bottom?.pager) draw()
      })
      await finish(`left running: ${directive[2]}`)
      return
    }
    // Codex says what it is about to do in a message of its own, its commentary, ahead of the answer, and its transcript reader leaves
    // such a message out of what the turn said.
    if (engine === 'codex' && directive?.[1] === 'commentary') {
      codex('event_msg', { type: 'item_completed', turn_id: open, item: { type: 'AgentMessage', content: [{ type: 'Text', text: `About to answer: ${directive[2]}` }], phase: 'commentary' } })
    }
    if (engine === 'claude' && directive?.[1] === 'bgagent') {
      // A background sub-agent that finishes while its parent still works, as Claude Code 2.1.287 records
      // it: the Agent call, its launch ack, the parent's own next tool, then the sub-agent's
      // `<task-notification>` handed back INTO the running turn as a queued_command attachment, not as the
      // user record Claude Code writes when the parent is idle.
      const name = directive[2] || 'scout'
      const id = `toolu_${turn}_bg`
      claude({ type: 'assistant', message: { id: `msg_${turn}_bg`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'Agent', input: { description: `Count for ${name}`, prompt: `Count the files for ${name}.`, run_in_background: true } }], stop_reason: 'tool_use' } })
      inBackground.set('a0f1e2d3c4b5a6978', subagentTask('a0f1e2d3c4b5a6978', `Count for ${name}`))
      await runHooks('SubagentStart', subagentInput('a0f1e2d3c4b5a6978'))
      claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Async agent launched successfully.\nagentId: a0f1e2d3c4b5a6978' }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a0f1e2d3c4b5a6978' } })
      const edit = `toolu_${turn}_ed`
      claude({ type: 'assistant', message: { id: `msg_${turn}_ed`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id: edit, name: 'Bash', input: { command: 'true' } }], stop_reason: 'tool_use' } })
      claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: edit, content: 'ran true' }] } })
      await runHooks('SubagentStop', subagentInput('a0f1e2d3c4b5a6978', { stop: true }))
      inBackground.delete('a0f1e2d3c4b5a6978')
      const notification = `<task-notification>\n<task-id>a0f1e2d3c4b5a6978</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>${join(cwd, '.tasks', 'a0f1e2d3c4b5a6978.output')}</output-file>\n<status>completed</status>\n<summary>Agent "Count for ${name}" finished</summary>\n<result>${name} found 3 files</result>\n</task-notification>`
      claude({ type: 'attachment', attachment: { type: 'queued_command', prompt: notification, commandMode: 'task-notification', origin: { kind: 'task-notification', producer: 'session-task' } } })
    }
    if (engine === 'codex' && directive?.[1] === 'spawn') {
      // A sub-agent, recorded as Codex 0.160 records one (multi-agent v2, measured on real rollouts): the
      // spawn call; a SubAgentActivity naming the child's thread, written before the spawn's output; an output
      // that names the child only by its path; the child's report to its parent; and its completion. No
      // `<subagent_notification>`, which is what 0.160's parent never writes. The child keeps a rollout of
      // its own, as Codex does, that the Task card reads its work from.
      const { name, model = current.model, effort = current.effort } = spawnOf(directive[2])
      const id = `call_${turn}_spawn`
      const thread = randomUUID()
      const path = `/root/${name}`
      const childFile = join(codexHome, 'sessions', '2026', '10', '03', `rollout-2026-10-03T00-00-01-${thread}.jsonl`)
      const child = (type, payload) => appendFileSync(childFile, JSON.stringify({ timestamp: now(), type, payload }) + '\n')
      codex('response_item', { type: 'function_call', namespace: 'collaboration', name: 'spawn_agent', call_id: id, arguments: JSON.stringify({ task_name: name, agent_type: 'explorer', message: `Count the files for ${name}.` }) })
      child('session_meta', { id: thread, cli_version: version, cwd, agent_nickname: 'Goodall', agent_role: 'explorer', agent_path: path, multi_agent_version: 'v2',
        source: { subagent: { thread_spawn: { parent_thread_id: sessionId, depth: 1, agent_path: path, agent_nickname: 'Goodall', agent_role: 'explorer' } } } })
      codex('event_msg', { type: 'item_completed', turn_id: open, item: { type: 'SubAgentActivity', id, kind: 'started', agent_thread_id: thread, agent_path: path } })
      codex('response_item', { type: 'function_call_output', call_id: id, output: JSON.stringify({ task_name: path }) })
      child('event_msg', { type: 'task_started', turn_id: `${thread}-1` })
      if (keepsAccounts) child('turn_context', { turn_id: `${thread}-1`, model, [CODEX_EFFORT_KEY]: effort, collaboration_mode: { mode: 'default' } })
      child('response_item', { type: 'function_call', call_id: `${thread}-ls`, name: 'exec_command', arguments: JSON.stringify({ cmd: 'ls' }) })
      child('response_item', { type: 'function_call_output', call_id: `${thread}-ls`, output: 'one\ntwo\nthree' })
      child('event_msg', { type: 'task_complete', turn_id: `${thread}-1`, last_agent_message: `${name} found 3 files` })
      codex('inter_agent_communication_metadata', { trigger_turn: false })
      codex('response_item', { type: 'agent_message', author: path, recipient: '/root', content: [
        { type: 'input_text', text: `Message Type: FINAL_ANSWER\nTask name: /root\nSender: ${path}\nPayload:\n${name} found 3 files` },
        { type: 'encrypted_content', encrypted_content: 'gAAAA' },
      ] })
      codex('event_msg', { type: 'item_completed', turn_id: open, item: { type: 'SubAgentActivity', id: `subagent-completed-${thread}`, kind: 'completed', agent_thread_id: thread, agent_path: path } })
    }
    if (directive?.[1] === 'flood') {
      // Numbered, so whoever reads the terminal can tell a lost, repeated or reordered line.
      const kib = Number(directive[2]) || 256
      let written = 0
      eraseComposer()
      for (let line = 0; written < kib * 1024; line++) {
        const text = `flood ${String(line).padStart(7, '0')} ${'.'.repeat(80)}\r\n`
        process.stdout.write(text)
        written += text.length
      }
      drawComposer()
      await finish(`flooded ${kib} KiB`)
      return
    }
    if (directive?.[1] === 'compactmid') {
      // An automatic compaction in the middle of a turn: the turn goes on after it and ends once.
      await new Promise((resolve) => setTimeout(resolve, 300))
      compact()
      if (engine === 'claude') await runHooks('SessionStart', { source: 'compact' })
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    if (directive?.[1] === 'hold') return
    if (directive?.[1] === 'holdtool') {
      // A tool still running when the person interrupts. Both CLIs write its output, marked aborted, only
      // AFTER the interrupt and just before the turn's end: what a real Codex 0.160 did in daemon QA.
      const id = `call_${turn}`
      if (engine === 'claude') claude({ type: 'assistant', message: { id: `msg_${turn}_u`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: directive[2] } }], stop_reason: 'tool_use' } })
      else codex('response_item', { type: 'function_call', call_id: id, name: 'exec_command', arguments: JSON.stringify({ cmd: directive[2] }) })
      runningTool = id
      return
    }
    if (directive?.[1] === 'permitnext') {
      // The turn goes on; its request arrives with the next paste, between it and its Enter.
      const command = directive[2] || 'printf hi', turnOf = turn
      armed = { command, pictures: 0, settled: (row) => { void permitted(command, row, turnOf) } }
      return
    }
    if (directive?.[1] === 'permitpicture') {
      // A message sent meanwhile waits for the end of this turn, which its answer brings.
      const [, pictures, command] = /^(\d+)\s+(.+)$/.exec(directive[2])
      const row = await new Promise((settled) => { armed = { command, pictures: Number(pictures), settled } })
      await permitted(command, row)
      return
    }
    if (directive?.[1] === 'permit') {
      const command = directive[2] || 'printf hi'
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      const row = await new Promise((resolve) => askPermission(command, resolve))
      await permitted(command, row)
      return
    }
    if (directive?.[1] === 'ask' || directive?.[1] === 'askscrollback' || engine === 'claude' && directive?.[1] === 'askmenu') {
      [QUESTION, CHOICES] = directive[1] === 'askmenu' ? LIKE_MENU : DRINK
      // A real engine thinks before it asks; a dialog already on screen when its turn began reads to the
      // daemon as the previous turn's (askQuestion.ts `noteTurnStart`).
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      const questions = [{ question: QUESTION, header: 'Drink', multiSelect: false, options: CHOICES.map(([label, description]) => ({ label, description })) }]
      const choice = await askQuestion(questions, { keepInScrollback: directive[1] === 'askscrollback' })
      if (choice === null) {
        say('(question cancelled)\r\n')
        await finish('(question cancelled)')
        return
      }
      if (engine === 'codex') {
        // Written once it is answered, with its output.
        const id = `call_${turn}_q`
        codex('response_item', { type: 'function_call', call_id: id, name: 'request_user_input', arguments: JSON.stringify({ questions }) })
        codex('response_item', { type: 'function_call_output', call_id: id, output: JSON.stringify({ answers: { [QUESTION]: choice } }) })
        say(`• ${QUESTION} → ${choice}\r\n`)
      }
      await finish(`you chose ${choice}${notes ? ` (notes: ${notes})` : ''}`)
      return
    }
    if (engine === 'claude' && (directive?.[1] === 'askcut' || directive?.[1] === 'askcutother')) {
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      // `!askcutother`: the hook is told a question whose option 3 the rows on screen do not show, so the cut dialog
      // matches none of its hook's questions.
      const told = directive[1] === 'askcutother' ? REGIONS.map((choice, i) => (i === CUT_FROM ? ['me-central-1', 'UAE, for the Gulf pilot.'] : choice)) : REGIONS
      const questions = [{ question: REGION, header: 'Region', multiSelect: false, options: told.map(([label, description]) => ({ label, description })) }]
      const choice = await askQuestion(questions, { kind: 'cut' })
      if (choice === null) {
        say('(question cancelled)\r\n')
        await finish('(question cancelled)')
        return
      }
      await finish(`you chose ${choice}`)
      return
    }
    if (engine === 'claude' && directive?.[1] === 'askmany') {
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      const questions = [{ question: MANY, header: 'Toppings', multiSelect: true, options: TOPPINGS.map(([label, description]) => ({ label, description })) }]
      const choice = await askQuestion(questions, { kind: 'many', checked: new Set(), review: false })
      if (choice === null) {
        say('(question cancelled)\r\n')
        await finish('(question cancelled)')
        return
      }
      await finish(`you chose ${choice || 'nothing'}`)
      return
    }
    if (engine === 'codex' && directive?.[1] === 'queued') {
      // A question queued while the turn goes on, as Codex 0.175.0 queues one (#5520, the captures and hook stdin in
      // engines/codex/__fixtures__/async-question-*): the call's PreToolUse, the call and its `{"accepted":true}` in the
      // rollout, its PostToolUse with that response, each hook waited for, then the history cell of its questions and the
      // block under the working line, while the turn works on until the test writes `queued.release` (a minute at most),
      // answered with that file's text when it holds any. Thought about first, as `!ask` is: a block already on the pane
      // as the turn began reads to the daemon as the previous turn's.
      queuedTurn = open
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      if (!open) return
      const mine = open
      const questions = QUEUED.slice(0, directive[2] === 'two' ? 2 : 1)
      const id = `call_${turn}_qq`
      const tool = { tool_name: 'request_user_input_async', tool_input: { questions } }
      await runHooks('PreToolUse', { turn_id: mine, ...tool, tool_use_id: id })
      const response = JSON.stringify({ accepted: true })
      codex('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: id, arguments: JSON.stringify({ questions }) })
      codex('response_item', { type: 'function_call_output', call_id: id, output: response })
      await runHooks('PostToolUse', { turn_id: mine, ...tool, tool_response: response, tool_use_id: id })
      if (open !== mine) return
      say(questions.map(({ title, options }) => `\x1b[38;5;75m? ${title}\x1b[39m\r\n${options.map((option) => `  \x1b[38;5;116m•\x1b[39m ${option}\r\n`).join('')}`).join(''))
      queuedAsk = { questions, waiting: questions.map((_, i) => i), answered: [], view: null }
      draw()
      // Ends with an interrupt too, which drops the block.
      const release = join(config.root, 'queued.release')
      for (const end = Date.now() + 60_000; open === mine && !existsSync(release) && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 20))
      if (open !== mine) return
      // The answers go to the model with the turn (async-question-released-0.175.0-100x30.txt); the questions still
      // waiting go unanswered.
      const { answered } = queuedAsk
      queuedAsk = null
      say(answered.map(({ title, answer }) => `↪ Re: ${title}\r\n  ${answer}\r\n`).join(''))
      let text = ''
      try { text = readFileSync(release, 'utf8') } catch { /* not written within the minute */ }
      await finish(text || 'done.')
      return
    }
    if (engine === 'codex' && directive?.[1] === 'askasync') {
      // Codex 0.160's question that does not stop the turn (shape measured on real rollouts): the call, its
      // `{"accepted":true}` at once, and later the person's answer as a user message wrapped in
      // `<send_user_message_question_reply>`. Only the transcript is faked: the answer is written as if
      // given at once, with no dialog drawn, since 0.160's panel for it was not recorded.
      const id = `call_${turn}_qa`
      const question = 'Which database should the service use?'
      codex('response_item', { type: 'function_call', name: 'request_user_input_async', call_id: id, arguments: JSON.stringify({ questions: [{ title: question, options: ['Postgres', 'SQLite'] }] }) })
      codex('event_msg', { type: 'item_completed', turn_id: open, item: { type: 'AgentMessage', content: [{ type: 'Text', text: 'Asked which database to use.' }], phase: 'commentary' } })
      codex('response_item', { type: 'function_call_output', call_id: id, output: JSON.stringify({ accepted: true }) })
      const answer = `<send_user_message_question_reply>\n${JSON.stringify([{ answer: directive[2] || 'Postgres', question, questionItemId: JSON.stringify([id]) }])}\n</send_user_message_question_reply>`
      codex('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: answer }] })
      codex('event_msg', { type: 'item_completed', turn_id: open, item: { type: 'UserMessage', id: `${id}-reply`, content: [{ type: 'text', text: answer, text_elements: [] }] } })
    }
    if (engine === 'claude' && directive?.[1] === 'goalpause') {
      // The same refusal, after which Claude Code pauses the goal instead of working on (real 2.1.283): two
      // notices and its turn_duration, with no output and no further Stop hook.
      const condition = directive[2] || 'the work is done'
      claude({ type: 'assistant', message: { id: `msg_${turn}_p1`, role: 'assistant', model: claudeModel, content: [{ type: 'text', text: `first pass at: ${condition}` }], stop_reason: 'end_turn' } })
      say(`\r\nfirst pass at: ${condition}\r\n`)
      await runHooks('Stop', { stop_hook_active: false })
      claude({ type: 'user', isMeta: true, promptId: randomUUID(), message: { role: 'user', content: `Stop hook feedback:\n[goal]: not met yet: ${condition}` } })
      claude({ type: 'attachment', attachment: { type: 'goal_status', met: false, condition, reason: 'one check still fails' } })
      claude({ type: 'system', subtype: 'stop_hook_summary', hookCount: 1, hookInfos: [], hookErrors: [], preventedContinuation: false, stopReason: '', hasOutput: false, level: 'suggestion' })
      claude({ type: 'system', subtype: 'informational', content: 'A hook blocked the stop again — pausing the goal.', level: 'notice' })
      claude({ type: 'system', subtype: 'informational', content: 'Goal paused · /goal to resume', level: 'notice' })
      claude({ type: 'system', subtype: 'turn_duration', durationMs: 5_000, messageCount: 6 })
      say('Goal paused\r\n')
      open = null
      sayStatus('idle')
      return
    }
    if (engine === 'claude' && directive?.[1] === 'goalloop') {
      // Claude Code's /goal, its condition not met at the first stop, as 2.1.283 writes it: the answer and
      // its Stop hooks, then the goal hook's refusal (a hidden feedback line, the goal's status and the
      // hooks' summary) and the next pass in the SAME turn, with no prompt line between; a tool runs in it.
      // The daemon closed the turn at the first stop and read the next pass as no turn at all.
      //
      // The first pass's Stop reaches the daemon only once the next pass is on disk, as a loaded daemon took
      // it in a full end-to-end run (520 ms after that pass started). Claude Code runs its Stop hooks together, the
      // goal hook among them, and waits for them all before it writes the refusal, so the Stop is stamped as run
      // before the next pass opens; only its request is read after it has gone on. Run late instead, it reads as
      // that pass's own Stop. So it starts here, held (`hookHeld`), the refusal waits for its process to start
      // (when notify.mjs stamps it), and it is read once the pass has begun.
      const condition = directive[2] || 'the work is done'
      const model = claudeModel
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      claude({ type: 'assistant', message: { id: `msg_${turn}_g1`, role: 'assistant', model, content: [{ type: 'text', text: `first pass at: ${condition}` }], stop_reason: 'end_turn' } })
      say(`\r\nfirst pass at: ${condition}\r\n`)
      const held = hookHeld()
      const lateStop = runHooks('Stop', { stop_hook_active: false }, held)
      await released(`${held.file}.started`)
      claude({ type: 'user', isMeta: true, promptId: randomUUID(), message: { role: 'user', content: `Stop hook feedback:\n[goal]: not met yet: ${condition}` } })
      claude({ type: 'attachment', attachment: { type: 'goal_status', met: false, condition, reason: 'one check still fails' } })
      claude({ type: 'system', subtype: 'stop_hook_summary', hookCount: 1, hookInfos: [], hookErrors: [], preventedContinuation: false, stopReason: '', hasOutput: false, level: 'suggestion' })
      const id = `call_${turn}_g`
      claude({ type: 'assistant', message: { id: `msg_${turn}_g2`, role: 'assistant', model, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'make check' } }], stop_reason: 'tool_use' } })
      await pause(600)
      held.release()
      await pause(Number(config.goalPassMs) || 4_000)
      await lateStop
      claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'all checks pass' }] } })
      await finish(`goal met: ${condition}`)
      claude({ type: 'attachment', attachment: { type: 'goal_status', met: true, condition, reason: 'all checks pass' } })
      claude({ type: 'system', subtype: 'turn_duration', durationMs: 6_000, messageCount: 8 })
      return
    }
    if (engine === 'claude' && directive?.[1] === 'latestop') {
      claude({ type: 'assistant', message: { id: `msg_${turn}`, role: 'assistant', model: claudeModel, content: [{ type: 'text', text: `answer ${turn}: ${prompt}` }], stop_reason: 'end_turn' } })
      open = null
      sayStatus('idle')
      say(`\r\nanswer ${turn}: ${prompt}\r\n\r\n`)
      const stop = hookHeld()
      lateStop = { stop: runHooks('Stop', { stop_hook_active: false }, stop), release: stop.release }
      return
    }
    if (engine === 'codex' && directive?.[1] === 'fail') {
      // A turn that ends in an error, as Codex 0.169.0 writes one: the error on its task_complete (codexTaskError), and
      // no Stop: Codex runs none for a turn that ends in an error (facts-codex §2). `capacity` and `usage` end it as Codex
      // 0.175.0 did against a mock that answered overloaded and over its usage limit (#5547's probe): the same record,
      // with Codex's own kind of error beside its words. Their words are quotaStops.ts's rows 'Codex selected model at
      // capacity' and 'Codex no time' (its first), which the tests compare with.
      const failures = {
        capacity: { message: 'Selected model is at capacity. Please try a different model.', codex_error_info: 'server_overloaded' },
        usage: { message: 'You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again later.', codex_error_info: 'usage_limit_exceeded' },
      }
      const error = Object.hasOwn(failures, directive[2]) ? failures[directive[2]] : { message: 'stream disconnected before completion' }
      const { message } = error
      codex('event_msg', { type: 'task_complete', turn_id: open, last_agent_message: null, error })
      open = null
      if (nudged) {
        // Written above the nudge, which stays under it until Esc closes it.
        eraseDialog()
        process.stdout.write(`\r\n■ ${message}\r\n\r\n`)
        drawDialog()
        await nudged
      } else {
        say(`\r\n■ ${message}\r\n\r\n`)
      }
      return
    }
    if (engine === 'claude' && directive?.[1] === 'fail') {
      // A turn the API refused as overloaded, as Claude Code writes one: its error as the turn's last message, then its
      // StopFailure hooks and no Stop, which Claude Code runs only for a turn that ended well.
      const text = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'
      claude({ type: 'assistant', isApiErrorMessage: true, message: { id: randomUUID(), role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], stop_reason: 'stop_sequence' } })
      open = null
      say(`\r\n${text}\r\n\r\n`)
      await runHooks('StopFailure', { error: 'server_error', error_details: '529 overloaded_error: Overloaded', last_assistant_message: text })
      sayStatus('idle')
      return
    }
    if (engine === 'claude' && directive?.[1] === 'account') {
      // Drawn after a moment, in the turn, as Claude Code draws it at the turn's first API call: one already on screen
      // when the turn began reads to the daemon as the previous turn's (askQuestion.ts `noteTurnStart`).
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      await new Promise((resolve) => {
        eraseComposer()
        dialog = { kind: 'account', cursor: 0, drawn: 0, resolve }
        drawDialog()
      })
      say('(account kept)\r\n')
      await finish('(account kept)')
      return
    }
    if (engine === 'claude' && directive?.[1] === 'bypass') {
      // Drawn a moment into the turn, as `!account`'s dialog is, so the daemon reads it as this turn's. Esc closes it.
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      const lines = bypassWarning()
      await new Promise((resolve) => {
        eraseComposer()
        dialog = { kind: 'bypass', lines, cursor: 0, drawn: 0, resolve }
        drawDialog()
      })
      say('(bypass declined)\r\n')
      await finish('(bypass declined)')
      return
    }
    if (engine === 'codex' && directive?.[1] === 'ratelimit') {
      // The turn answers and ends first, its Stop hooks then its task_complete, as Codex draws the nudge only once the
      // turn is over (chatwidget/rate_limits.rs): the daemon reads it in its window after the turn. Esc closes it.
      await finish(`answer ${turn}: ${prompt}`)
      const lines = rateLimitNudge()
      await new Promise((resolve) => {
        eraseComposer()
        dialog = { kind: 'ratelimit', lines, cursor: 0, drawn: 0, resolve }
        drawDialog()
      })
      return
    }
    if (engine === 'codex' && directive?.[1] === 'safety') {
      // A turn that fails on a safety policy, as Codex 0.178.0 ended one against a stub that answered `response.failed`
      // with `cyber_policy` (#5653's capture run): its task_complete carries the error, with no Stop hook, no
      // turn_aborted and no error record of its own, as `!fail` ends one. Only then is the recourse drawn
      // (chatwidget/safety_recourse.rs), so the daemon reads it in its window after a failed turn. Esc closes it.
      const error = {
        message: 'This request has been flagged for possible cybersecurity risk.', codex_error_info: 'cyber_policy',
      }
      codex('event_msg', { type: 'task_complete', turn_id: open, last_agent_message: null, error })
      open = null
      const lines = safetyRecourse()
      await new Promise((resolve) => {
        eraseComposer()
        dialog = { kind: 'safety', lines, cursor: 0, drawn: 0, resolve }
        drawDialog()
      })
      return
    }
    if (engine === 'claude' && directive?.[1] === 'elicit') {
      // An MCP tool whose server asks the person for input: Claude Code runs its Elicitation hooks and waits for them
      // before it draws the dialog (facts-claude §2). Accepted with its first row, declined with its second or Esc.
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      const id = `toolu_${turn}_mcp`
      claude({ type: 'assistant', message: { id: `msg_${turn}_mcp`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: `mcp__${ELICIT_SERVER}__deploy`, input: {} }], stop_reason: 'tool_use' } })
      await runHooks('Elicitation', { mcp_server_name: ELICIT_SERVER, message: ELICIT_MESSAGE, mode: 'form', elicitation_id: `elicit_${turn}`, requested_schema: { type: 'object', properties: {} } })
      const row = await new Promise((resolve) => noticeDialog({ kind: 'elicit', resolve }, { message: 'Claude Code needs your input', notification_type: 'elicitation_dialog' }))
      const answer = row === 0 ? 'accepted' : 'declined'
      claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: answer }] } })
      await finish(`the deploy was ${answer}`)
      return
    }
    if (engine === 'claude' && directive?.[1] === 'spawn') {
      // Background subagents that outlive their lead's turn (the Agent tool's `run_in_background`): each one's start, then
      // the lead's answer and Stop while they run. Each ends once the test writes its `<name>.release`: its SubagentStop,
      // its `<task-notification>` handed to the idle lead as a user record (which opens no turn), and the lead's wrap-up and its Stop. The lead is idle meanwhile, as in Claude Code.
      // A word after the names adds what else Claude Code sends while they run (facts-claude §5): `helper`, one of its
      // own forked agents ending, a SubagentStop with an empty agent_type and no start; `resume`, another subagent
      // resumed and ending, a start with its own stop. `workflow` starts a workflow whose one agent this is: the list
      // names the workflow alone, and it outlives its agent's stop. `handback` hands each
      // report to the lead as 2.1.357 does: a prompt of its own (its UserPromptSubmit, and a record that opens a turn),
      // answered, with the notice written after that turn's Stop. `killed` has the lead stop it with TaskStop, in the
      // turn that started it, once the release is written: no SubagentStop comes, and its notice (`killed`) is handed
      // over after that turn's Stop, once the test writes `<name>.notice`. `asks <command>` has it ask to run that command
      // each time the test writes `<name>.ask`: the dialog stands in the lead's pane, while the call and its result are in
      // the subagent's own transcript alone, so the lead's reads the same however often it asked (#6153).
      // That one works until its release, or the engine's end, however long.
      const { name: names, extra, command, model: askedModel, effort: askedEffort } = spawnOf(directive[2])
      const agentOf = () => randomUUID().replaceAll('-', '').slice(0, 17)
      const lead = turn
      const type = extra === 'workflow' ? 'workflow-subagent' : 'general-purpose'
      const spawned = names.split(',').map((name, at) => {
        const agentId = agentOf()
        return { name, agentId, taskId: extra === 'workflow' ? agentOf() : agentId, key: `${lead}_sp${at || ''}`, description: `Count for ${name}` }
      })
      for (const { name, agentId, taskId, key, description } of spawned) {
        const id = `toolu_${key}`
        if (keepsAccounts) {
          const asks = { isSidechain: true, agentId, sessionId, cwd, version, timestamp: now() }
          const definition = definitionOf(ownHome, name)
          keepSubagent(transcript, agentId, [
            { ...asks, type: 'user', uuid: randomUUID(), message: { role: 'user', content: `Count the files for ${name}.` } },
            { ...asks, type: 'assistant', uuid: randomUUID(), effort: askedEffort ?? definition?.effort ?? claudeEffort, message: { role: 'assistant', model: askedModel ?? definition?.model ?? claudeModel, content: [{ type: 'text', text: 'Counting.' }], stop_reason: 'end_turn' } },
          ], { agentType: definition ? name : 'general-purpose', description, ...(askedModel ? { model: askedModel } : {}) })
        }
        const call = extra === 'workflow' ? { name: 'Workflow', input: { name } }
          : { name: 'Agent', input: { description, prompt: `Count the files for ${name}.`, run_in_background: true } }
        claude({ type: 'assistant', message: { id: `msg_${key}`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, ...call }], stop_reason: 'tool_use' } })
        inBackground.set(taskId, extra === 'workflow' ? { id: taskId, type: 'workflow', status: 'running', description, name } : subagentTask(taskId, description))
        await runHooks('SubagentStart', subagentInput(agentId, { type }))
        if (extra === 'workflow') claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Workflow launched in background. Task ID: ${taskId}` }] } })
        else claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Async agent launched successfully.\nagentId: ${agentId}` }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId } })
      }
      const handOver = async ({ name, taskId, key, description }, wrapUp) => {
        const killed = extra === 'killed'
        const notice = `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_${key}</tool-use-id>\n<status>${killed ? 'killed' : 'completed'}</status>\n<summary>Agent "${description}" ${killed ? 'was stopped by Claude' : 'finished'}</summary>${killed ? '' : `\n<result>${name} found 3 files</result>`}\n</task-notification>`
        const report = extra === 'handback' ? `Another Claude session sent a message:\n<agent-message from="${taskId}">\n[Subagent hand-back] The report follows:\n  ${name} found 3 files\n</agent-message>` : notice
        if (extra === 'handback' || killed) await runHooks('UserPromptSubmit', { prompt_id: randomUUID(), permission_mode: permissionMode, prompt: report })
        claude({ type: 'user', ...(extra === 'handback' ? { isMeta: true, promptSource: 'system', origin: { kind: 'peer', from: taskId, handback: true } } : {}), message: { role: 'user', content: report } })
        claude({ type: 'assistant', message: { id: `msg_${key}_end`, role: 'assistant', model: claudeModel, content: [{ type: 'text', text: wrapUp }], stop_reason: 'end_turn' } })
        say(`\r\n${wrapUp}\r\n\r\n`)
        await runHooks('Stop', { stop_hook_active: false })
        if (extra === 'handback') claude({ type: 'user', promptSource: 'system', origin: { kind: 'task-notification' }, message: { role: 'user', content: notice } })
      }
      if (extra === 'killed') {
        for (const { name, taskId, key } of spawned) {
          await released(join(config.root, `${name}.release`))
          const id = `toolu_${key}_kill`
          claude({ type: 'assistant', message: { id: `msg_${key}_kill`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'TaskStop', input: { task_id: taskId } }], stop_reason: 'tool_use' } })
          inBackground.delete(taskId)
          claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Successfully stopped task: ${taskId}` }] } })
        }
        await finish(`stopped ${names}`)
        void (async () => {
          for (const task of spawned) {
            await released(join(config.root, `${task.name}.notice`))
            await handOver(task, `${task.name} was stopped`)
          }
        })()
        return
      }
      await finish(`started ${names} in the background`)
      for (const task of spawned) void (async () => {
        const { name, agentId, taskId, key, description } = task
        if (extra === 'helper') await runHooks('SubagentStop', subagentInput(agentOf(), { type: '', stop: true }))
        if (extra === 'resume') {
          const resumed = agentOf()
          inBackground.set(resumed, subagentTask(resumed, description))
          await runHooks('SubagentStart', subagentInput(resumed))
          await runHooks('SubagentStop', subagentInput(resumed, { stop: true }))
          inBackground.delete(resumed)
        }
        if (extra === 'asks') {
          const records = []
          const record = (message) => {
            records.push({ isSidechain: true, agentId, sessionId, cwd, version, timestamp: now(), type: message.role, uuid: randomUUID(), message })
            keepSubagent(transcript, agentId, records, { agentType: type, description })
          }
          record({ role: 'user', content: `Count the files for ${name}.` })
          const ask = join(config.root, `${name}.ask`), release = join(config.root, `${name}.release`)
          while (!existsSync(release)) {
            await released(ask, release)
            if (!existsSync(ask)) continue
            rmSync(ask)
            const id = `toolu_${key}_${records.length}`
            record({ role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }], stop_reason: 'tool_use' })
            const row = await new Promise((resolve) => permitDialog(command, resolve, undefined, subagentInput(agentId, { type })))
            record({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `${row === 0 || row === 1 ? 'ran' : 'did not run'} ${command}` }] })
          }
        }
        await released(join(config.root, `${name}.release`))
        await runHooks('SubagentStop', subagentInput(agentId, { type, stop: true }))
        inBackground.delete(taskId)
        await handOver(task, `${name} found 3 files`)
      })()
      return
    }
    if (directive?.[1] === 'version') { await finish(versionLine); return }
    if (directive?.[1] === 'env') {
      const prefixes = directive[2].split(',').filter(Boolean)
      const names = Object.keys(process.env).filter((name) => prefixes.some((prefix) => name.startsWith(prefix))).sort()
      await finish(`env ${directive[2]}: ${names.join(',') || '(none)'}`)
      return
    }
    if (engine === 'codex' && directive?.[1] === 'goal') {
      bottom = goalBottom(directive[2] === 'done' ? 'Goal achieved (1m)' : 'Pursuing goal (1m)')
      await finish(`answer ${turn}: ${prompt}`)
      return
    }
    if (engine === 'claude' && directive?.[1] === 'transcript') {
      bottom = transcriptBottom(prompt, `answer ${turn}: ${prompt}`)
      await finish(`answer ${turn}: ${prompt}`)
      return
    }
    if (engine === 'claude' && directive?.[1] === 'config') {
      bottom = configScreen()
      await finish(`answer ${turn}: ${prompt}`)
      return
    }
    if (engine === 'codex' && directive?.[1] === 'center') {
      bottom = centerScreen()
      await finish(`answer ${turn}: ${prompt}`)
      return
    }
    if (engine === 'codex' && directive?.[1] === 'overlay') {
      bottom = overlayBottom(prompt, `answer ${turn}: ${prompt}`)
      finish(`answer ${turn}: ${prompt}`)
      return
    }
    if (directive?.[1] === 'search') {
      bottom = searchBottom(directive[2] ?? '')
      finish(`answer ${turn}: ${prompt}`)
      return
    }
    if (engine === 'codex' && directive?.[1] === 'browse') {
      // Reached in Codex by Esc twice on an empty composer; the directive goes straight there.
      bottom = directive[2] === 'scrollback' ? pagerBottom(prompt, `answer ${turn}: ${prompt}`) : browsingBottom
      await finish(`answer ${turn}: ${prompt}`)
      return
    }
    if (directive?.[1] === 'work') {
      // A long turn of tool calls, one a second, each followed by its PostToolUse hooks: how a working agent hears
      // Agent Messages (engines/kit/messagesHook.ts) without a keystroke reaching its pane.
      for (let step = 1; step <= (Number(directive[2]) || 5); step++) {
        const id = `call_${turn}_${step}`
        if (engine === 'claude') {
          claude({ type: 'assistant', message: { id: `msg_${turn}_w${step}`, role: 'assistant', model: claudeModel, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `step ${step}` } }], stop_reason: 'tool_use' } })
          claude({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `ran step ${step}` }] } })
        } else {
          codex('response_item', { type: 'function_call', call_id: id, name: 'exec_command', arguments: JSON.stringify({ cmd: `step ${step}` }) })
          codex('response_item', { type: 'function_call_output', call_id: id, output: `ran step ${step}` })
        }
        await runHooks('PostToolUse', { tool_name: 'Bash', tool_input: { command: `step ${step}` }, tool_use_id: id })
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }
    if (directive?.[1] === 'slow') {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); interruptSlow = null; resolve() }
        const timer = setTimeout(done, Number(directive[2]) || 1000)
        interruptSlow = done
      })
      if (!open) return
    }
    if (directive?.[1] === 'until') {
      const release = join(config.root, `${directive[2]}.release`)
      const permit = join(config.root, `${directive[2]}.permit`)
      await released(release, permit)
      if (!open) return
      // A turn that asked goes on once answered, as one whose command ran works on, until its release file.
      let said
      if (!existsSync(release) && existsSync(permit)) {
        const command = readFileSync(permit, 'utf8').trim() || 'printf hi'
        const row = await new Promise((resolve) => askPermission(command, resolve, 0))
        said = answered(command, row)
        await released(release)
        if (!open) return
      }
      let answer = ''
      try { answer = readFileSync(release, 'utf8') } catch { /* not written within the minute */ }
      if (answer || said) {
        await finish(answer || said)
        return
      }
    }
    await finish(`answer ${turn}: ${prompt}`)
  }

  /** The box under Claude Code's permission sent or emptied: the permission takes its place, and [rest], the keys behind that
   *  one, are its own. */
  const boxGone = (rest) => {
    if (!dialog?.over || overBox()) return false
    drawDialog()
    dialogKeys(rest)
    return true
  }
  // Raw input: bracketed paste brackets the text, Enter (\r) submits, Ctrl-C interrupts, Ctrl+Z suspends.
  process.stdin.setEncoding('utf8')
  let queue = Promise.resolve()
  const waiting = messagesWaiting()
  // Inside a bracketed paste a carriage return or newline is a newline in the prompt, as Ink and
  // ratatui read it; only one typed outside a paste submits. The paste's markers say which.
  let pasting = false
  // A large paste is shown in the draft as a placeholder and sent whole: Claude Code's
  // `[Pasted text #1 +4 lines]` past 800 characters or two lines (2.1.289), Codex's
  // `[Pasted Content 1200 chars]` past 1000 characters (chat_composer.rs LARGE_PASTE_CHAR_THRESHOLD).
  let pasted = ''
  const pastes = new Map()
  const placeholder = (text) => {
    const lines = (text.match(/\n/g) ?? []).length
    if (engine === 'claude' ? text.length <= 800 && lines <= 2 : text.length <= 1000) return text
    const label = engine === 'claude' ? `[Pasted text #${pastes.size + 1}${lines ? ` +${lines} lines` : ''}]` : `[Pasted Content ${text.length} chars]`
    pastes.set(label, text)
    return label
  }
  const expand = (draft) => {
    let text = draft
    for (const [label, content] of pastes) text = text.replace(label, content)
    pastes.clear()
    return text
  }
  /**
   * Ctrl+V with a picture on the clipboard (#6162): read as the engine reads it, by the `xclip` on the daemon's PATH, and drawn
   * at the end of the box as `[Image #n]`. Codex 0.180.0 takes none within 250 ms of the last Ctrl+V, a dropped one included,
   * and none while it starts: as long as `<folder>.starting` is in the test's root. A test holds back the k-th picture an agent
   * takes by `<folder>.picture-<k>.hold` there, until it writes `….hold.release`: it is read only then, as a slow engine reads
   * what lies there by then.
   */
  let picturesTaken = 0, pressedAt = -Infinity
  const pasteImage = async () => {
    const at = Date.now(), soon = at - pressedAt < 250
    pressedAt = at
    if (engine === 'codex' && (soon || existsSync(join(config.root, `${basename(cwd)}.starting`)))) { notePicture({ dropped: true }); return }
    notePicture({ pressed: true })
    const place = ++picturesTaken, hold = join(config.root, `${basename(cwd)}.picture-${place}.hold`)
    if (existsSync(hold)) await released(`${hold}.release`)
    const picture = await new Promise((resolve) => execFile(pictureClipboard, ['-selection', 'clipboard', '-t', 'image/png', '-o'], (error, out) => resolve(error ? '' : out)))
    if (!picture) { notePicture({ empty: true }); return }
    // Claude Code counts a conversation's pictures, Codex those in its box.
    const number = engine === 'claude' ? place : picturesIn(buffer).length + 1
    pictures.set(`[Image #${number}]`, picture)
    typeIn(`[Image #${number}]`)
    draw()
    notePicture({ took: picture, mark: number })
    askIfArmed(picturesIn(buffer).length)
  }
  /** Puts [text] at the end of the box. Claude Code sets a space between a picture and what comes behind it, Codex none. */
  const typeIn = (text) => { buffer += engine === 'claude' && pictureAtEnd() ? ` ${text}` : text }
  const pictureAtEnd = () => picturesIn(buffer).find((mark) => buffer.endsWith(mark))
  const noteSuspend = (what) => {
    if (!config.root) return
    try { appendFileSync(join(config.root, 'suspends'), `${what} ${process.pid}\n`) } catch { /* a note, never a failure */ }
  }
  // Ctrl+Z, as the real CLIs do it: give the terminal back, and stop the whole process group (the
  // npm Codex's wrapper with it) once the terminal is restored; in raw mode the terminal sends no
  // SIGTSTP of its own. Raw mode comes back only from this stop: Claude Code arms a one-time SIGCONT
  // handler here, Codex takes the terminal again when its stop returns.
  // Both are noted for the test: `stopped` before the SIGTSTP, as nothing runs between it and the
  // continue, and `continued` from this stop's own handler alone, which only a `fg` reaches.
  const suspend = () => {
    process.stdout.write('\x1b[?2004l')
    if (engine === 'claude') process.stdout.write('\r\nClaude Code has been suspended. Run `fg` to bring Claude Code back.\r\n')
    process.stdin.setRawMode?.(false)
    process.once('SIGCONT', () => {
      noteSuspend('continued')
      process.stdin.setRawMode?.(true)
      process.stdout.write('\x1b[?2004h')
    })
    noteSuspend('stopped')
    process.kill(0, 'SIGTSTP')
  }
  // Continued, whoever stopped it, the renderer repaints, and that is all: after a stop from outside
  // the terminal is in whatever modes the shell that resumed it left (an interactive bash puts back its
  // own, line mode), as it is for the real CLIs.
  process.on('SIGCONT', () => draw())
  process.stdin.on('data', (input) => {
    // `!queued`'s turn notes every key it takes, whatever it reaches, so a test sees all that was typed (#5520).
    if (queuedTurn && queuedTurn === open) for (const key of input.match(KEY_TOKENS) ?? []) noteDialogKey(key)
    // The key, not the byte: a Ctrl+Z inside a paste is pasted text.
    if (input.includes('\x1a') && !pasting && !input.includes('\x1b[200~')) { suspend(); return }
    if (dialog && !overBox()) { dialogKeys(input); return }
    let chunk = input
    if (picker) {
      chunk = pickerKeys(chunk)
      if (!chunk) return
    }
    if (bottom?.transcript) {
      // As Claude Code takes input in its transcript view: its Transcript keys only, where Esc, q and ctrl+c
      // close it; it has no Enter and no paste, so a message is lost there. Keys after the one that closes
      // it reach the prompt.
      let rest = ''
      for (const token of chunk.match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g) ?? []) {
        if (!bottom?.transcript) rest += token
        else if (token === '\x1b' || token === 'q' || token === '\x03') { process.stdout.write('\x1b[?1049l'); bottom = null; draw() }
      }
      if (!rest) return
      chunk = rest
    }
    if (bottom?.overlay) {
      // As Codex 0.160 takes input in its transcript overlay: q, ctrl+c or ctrl+t close it, Esc starts
      // browsing prompts in it; a paste is dropped and Enter does nothing, so a message is lost there.
      let rest = ''
      for (const token of chunk.match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g) ?? []) {
        if (!bottom?.overlay) rest += token
        else if (token === 'q' || token === '\x03' || token === '\x14') { process.stdout.write('\x1b[?1049l'); bottom = null; draw() }
        else if (token === '\x1b') { bottom = pagerBottom(bottom.prompt, bottom.answer); draw() }
      }
      if (!rest) return
      chunk = rest
    }
    if (bottom?.screen) {
      // Claude Code's settings take a paste as what to search for, and Enter or Space change the highlighted
      // setting; Codex's command center opens the highlighted task on Enter. Esc closes either.
      let rest = ''
      for (const token of chunk.match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g) ?? []) {
        if (!bottom?.screen) { rest += token; continue }
        if (token === '\x1b') { eraseComposer(); bottom = null; drawComposer() }
        else if (bottom.config && token.startsWith('\x1b[200~')) { bottom.query += token.slice(6).replace(/\x1b\[201~$/, ''); draw() }
        else if (bottom.config && (token === '\r' || token === ' ')) {
          const [name] = SETTINGS.find(([setting]) => setting.toLowerCase().includes(bottom.query.toLowerCase())) ?? []
          if (name) say(`(${name} changed)\r\n`)
        } else if (bottom.center && token === '\r') { eraseComposer(); bottom = null; say('(opened Task 2)\r\n') }
      }
      if (!rest) return
      chunk = rest
    }
    if (bottom?.search) {
      // As each engine takes input while searching its prompt history. A paste and typing extend the
      // search. Claude Code's Enter SENDS the earlier prompt found (2.1.289, historySearch:execute), its Esc
      // puts it in the prompt, its ctrl+c leaves the prompt as it was; Codex's Enter puts the match in the
      // composer (chat_composer/history_search.rs), its Esc and ctrl+c leave the composer as it was.
      let rest = ''
      const leave = (draft) => {
        eraseComposer()
        bottom = null
        buffer = draft
        drawComposer()
      }
      for (const token of chunk.match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g) ?? []) {
        if (!bottom?.search) { rest += token; continue }
        const { query, match } = bottom
        if (token.startsWith('\x1b[200~')) { bottom = searchBottom(query + token.slice(6).replace(/\x1b\[201~$/, '')); draw() }
        else if (token === '\r' || token === '\n') {
          if (engine === 'claude') { leave(''); if (query && match) queue = queue.then(() => handle(match)) }
          else leave(match ?? '')
        } else if (token === '\x03') leave('')
        else if (token === '\x1b') leave(engine === 'claude' ? match ?? '' : '')
        else if (token.length === 1 && token >= ' ') { bottom = searchBottom(query + token); draw() }
      }
      if (!rest) return
      chunk = rest
    }
    if (bottom?.browsing) {
      // As Codex 0.160 takes input while browsing (app.rs, app_backtrack): Esc goes back to the composer
      // and Enter reverts the conversation to the prompt in view, in both modes; arrows and hjkl move
      // through the transcript. Anything else, a paste included, leaves the fullscreen browser for the
      // composer it was meant for, while the scrollback pager drops it, so the Enter behind it rewinds.
      let rest = ''
      for (const token of chunk.match(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)|\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g) ?? []) {
        if (!bottom?.browsing) rest += token
        else if (token === '\x1b') leaveBrowsing(false)
        else if (token === '\r' || token === '\n') leaveBrowsing(true)
        else if (/^(?:\x1b\[[ABCD]|[hjkl])$/.test(token) || bottom.pager) continue
        else { leaveBrowsing(false); rest += token }
      }
      if (!rest) return
      chunk = rest
    }
    const parts = chunk.split(/(\x1b\[20[01]~|\x1b\[[0-9;]*[A-Za-z~]|\x1b|\x7f|\r|\n|\x03|\x16)/)
    for (const [index, part] of parts.entries()) {
      if (part === '\x16' && !pasting && takesPictures()) { void pasteImage(); continue }
      if (part === '\x1b[200~') { pasting = true; pasted = ''; continue }
      if (part === '\x1b[201~') {
        pasting = false
        typeIn(placeholder(pasted))
        // `<folder>.picture-gone`: the person takes the first picture out as the words come.
        const gone = config.root && join(config.root, `${basename(cwd)}.picture-gone`)
        if (gone && existsSync(gone)) { rmSync(gone); buffer = buffer.replace(picturesIn(buffer)[0], '').trimStart() }
        const hide = config.root && join(config.root, 'composer.hide')
        if (hide && existsSync(hide)) { rmSync(hide); hidden = true }
        draw()
        askIfArmed()
        // What follows the paste goes to the request, once it is up.
        if (dialog && !overBox()) { dialogKeys(parts.slice(index + 1).join('')); return }
        continue
      }
      if (pasting) { pasted += part === '\r' ? '\n' : part; continue }
      if (engine === 'codex' && open && queuedKeys(part)) continue
      if (part === '\x1b' && open && !suggestions(buffer)) {
        // Observed on real Claude Code 2.1.307: Esc interrupts the response,
        // then runs a queued follow-up; it does not restore it as an unsent draft. Codex's Esc interrupts too.
        // Noted after the stop is in the transcript (Claude Code's interrupt line; Codex's `turn_aborted` when it runs no
        // Interrupt hook, which otherwise comes once they end): a test that kills the engine after the note kills a
        // stopped turn.
        if (config.realStop) waiting.sendAll(engine)
        hidden = false
        interrupt()
        noteInterrupt('Escape')
        continue
      }
      if (part.startsWith('\x1b')) {
        // Esc puts the suggestions away, the draft kept; other keys move nothing here.
        const popup = suggestions(buffer)
        if (part === '\x1b' && popup) { dismissed = popup.token; draw() }
        continue
      }
      if (part === '\x7f') {
        // A picture goes whole.
        buffer = buffer.slice(0, -(pictureAtEnd()?.length ?? 1))
        draw()
        if (boxGone(parts.slice(index + 1).join(''))) return
        continue
      }
      if ((part === '\r' || part === '\n') && suggestions(buffer)) {
        const popup = suggestions(buffer)
        // Codex runs the highlighted command on Enter (chat_composer/slash_input.rs), the draft cleared; of
        // its commands the fake carries out `/model`, whose picker takes the composer's place. The keys
        // after it in this read are the picker's.
        if (engine === 'codex' && popup.found[0][0] === '/model' && popup.token.startsWith('/')) {
          buffer = ''
          pastes.clear()
          void modelGate('/model').then(() => {
            openModelPicker()
            const rest = parts.slice(index + 1).join('')
            if (rest && picker) { const left = pickerKeys(rest); if (left) process.stdin.emit('data', left) }
          })
          return
        }
        // Otherwise Enter with suggestions open takes the highlighted one into the draft, and sends nothing.
        buffer = `${buffer.slice(0, buffer.length - popup.token.length)}${popup.token.startsWith('@') ? '@' : ''}${popup.found[0][0]} `
        draw()
        continue
      }
      if (part === '\x03') {
        // Ctrl-C ends a running turn, and empties the composer either way, but as `unsentAtStop` says with `realStop`; a second
        // within 1 s at an empty composer with no turn open quits.
        const at = Date.now()
        const twice = !open && !buffer && at - lastCtrlC <= 1_000
        lastCtrlC = at
        const { box, stops } = open && config.realStop ? unsentAtStop(engine, buffer) : { box: '', stops: true }
        buffer = box
        hidden = false
        noteInterrupt('C-c')
        if (twice) { void quit(); return }
        if (!stops) { draw(); continue }
        if (open && config.realStop) {
          if (engine === 'codex') buffer = waiting.giveBack()
          else waiting.sendAll(engine)
        }
        if (open) interrupt()
        else draw()
      } else if (part === '\r' || part === '\n') {
        const line = expand(buffer)
        const marks = picturesIn(line)
        if (marks.length) notePicture({ sent: line, pictures: marks.map((mark) => pictures.get(mark)) })
        buffer = ''
        // Taken off the composer at once, whatever the engine is doing: a prompt sent while a turn runs
        // waits its turn out of the composer, as both CLIs queue one.
        draw()
        // Codex's `/model` is a command, not a prompt: its picker takes the composer's place at once and
        // nothing is sent. The keys after it in this read are the picker's.
        if (engine === 'codex' && line.trim() === '/model') {
          void modelGate('/model').then(() => {
            openModelPicker()
            const rest = parts.slice(index + 1).join('')
            if (rest && picker) { const left = pickerKeys(rest); if (left) process.stdin.emit('data', left) }
          })
          return
        }
        const sent = waiting.add(line)
        // Codex lists it under its working line, on screen by the time the test knows of the Enter.
        if (config.realStop) draw()
        // What the test counts: every Enter that sent the composer's text, an empty one included.
        if (config.submissionGate) appendFileSync(join(config.root, 'submitted-prompts'), `${JSON.stringify(line)}\n`)
        queue = queue.then(() => {
          const texts = waiting.take(sent)
          return texts && handle(texts.join('\n'), texts)
        })
        if (boxGone(parts.slice(index + 1).join(''))) return
      } else if (part) {
        typeIn(part)
        draw()
      }
    }
  })
  // A first message on the command line (`claude "…"`, `codex "…"`, the daemon's `firstPromptArgs`) is sent as the
  // session starts, as both CLIs send theirs. The fake used to drop it, so a harness started with a task never
  // started its turn here (found by the agent verbs' end to end, e2e/agentClient.e2e.ts).
  const launchPrompt = firstPromptOf(args)
  if (launchPrompt) queue = queue.then(() => handle(launchPrompt))
  process.on('SIGTERM', () => process.exit(0))
  setInterval(() => {}, 60_000)
}

/** Whether [version] (`a.b.c`) is [least] or later. */
const versionAtLeast = (version, least) => {
  const parts = version.split('.').map(Number)
  const at = least.findIndex((part, i) => (parts[i] ?? 0) !== part)
  return at < 0 || (parts[at] ?? 0) > least[at]
}

/** What Claude Code 2.1.357 writes before a local command's own records. */
const COMMAND_CAVEAT = '<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It\'s recorded here as context for later messages.</local-command-caveat>'
/** What `/effort` says of each level after its colon: `xhigh` and `max` as 2.1.357 said them, the others made up. */
const EFFORT_LINES = {
  low: 'Quick answers with light reasoning',
  medium: 'Balanced reasoning for everyday tasks',
  high: 'Thorough reasoning for complex tasks',
  xhigh: 'Deeper reasoning than high, just below maximum (on supported models)',
  max: 'Maximum capability with deepest reasoning. May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest tasks.',
}

/** The line `harness new` puts before an agent's task (agentClient/commands.ts `startHeader`). */
const START_HEADER = /^\[from [^\]\n]*, the harness that started you\. It reads your answer itself\.\]\n\n/

/** What `!spawn` is asked for: the subagent's name, what it is to run where that is said, the word after the name, and the
 *  command after `asks`. */
function spawnOf(asked) {
  const words = asked.split(/\s+/).filter(Boolean)
  const said = (key) => words.find((word) => word.startsWith(`${key}=`))?.slice(key.length + 1)
  const [name = 'scout', extra, ...command] = words.filter((word) => !word.includes('='))
  return { name, extra, command: command.join(' '), model: said('model'), effort: said('effort') }
}

/** The options both CLIs read a value after, and Codex's `resume <id>` and `fork <id>`: the word after one is not a
 *  prompt. `--settings <file-or-json>` carries the pull request line of a harness another agent started
 *  (lib/agentAttribution.ts), last on a relaunch, where no first message follows it. */
const TAKES_VALUE = new Set(['--model', '-m', '--permission-mode', '--resume', '-r', '--session-id', '--append-system-prompt',
  '--mcp-config', '--effort', '--settings', '-c', '--config', '-s', '--sandbox', '-a', '--ask-for-approval', 'resume', 'fork'])

/** The effort the command line asks for: Claude Code's `--effort <effort>`, Codex's `-c model_reasoning_effort=<effort>`. */
const effortOf = (args) => args.map((arg, at) => args[at - 1] === '--effort' ? arg
  : /^model_reasoning_effort="?([^"]+)"?$/.exec(arg)?.[1]).find(Boolean)

/** The prompt at the end of the command line, when there is one. */
function firstPromptOf(args) {
  const last = args.at(-1)
  if (!last || last.startsWith('-') || TAKES_VALUE.has(last) || args.length > 1 && TAKES_VALUE.has(args.at(-2))) return null
  return last
}

// The native Codex: this module run as a script by `codexWrapper`. Last, so everything `run` reads at
// the top level of the module is there when it starts.
if (process.env[CODEX_NATIVE] && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(process.env[CODEX_NATIVE])
  delete process.env[CODEX_NATIVE]
  void run('codex', config, { native: true })
}
