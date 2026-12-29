#!/usr/bin/env node
// Runs the dial skill eval: each scenario staged in a temp repo, the agent run on it, its rings and answer graded.
// The harness half below is the claude-api skill's runner scaffold (report/runner-scaffold.mjs), kept as it is but
// for the edits marked "dial skill eval"; the fill-ins above it call lib/*.ts, where the eval's logic is tested.
//
//   cd cli && npx tsx evals/dial-skill/run-eval.mjs --flow evals/dial-skill/flow --variant <baseline|vN> --reps 2 \
//     --split train,val --concurrency 4 --timeout-s 900 --spend-cap-usd 70 [--agents claude] \
//     [--condition clean,crowd,name-only] [--cases id,id] [--no-skill | --skill-file SKILL.md] [--follow-ups] [--mode self|lead]
//     [--max-turns N] [--points 10,20,40,40c] [--endings close,keep,gone,stands,late] [--approve-harness]
//
// Structural properties this encodes (so you don't have to remember them):
//   - parameterized by --variant / --reps (no hardcoded A/B pair; the model is fixed in lib/agents.ts)
//   - rep-aware filenames + resume (traces/<id>_rep<k>.json)
//   - reads _state.json, never writes it (loop state belongs to the orchestrator) - 
//     the ONE exception is --approve-harness recording `harness_sha` (see below)
//   - refuses to run when the harness (this file + _state.json.harness_paths) has
//     changed since the sha a human last approved with --approve-harness, so a
//     round that edits the runner cannot execute unreviewed under a standing
//     session allowlist
//   - pairwise graders judge against frozen baseline/ref/<id>.* on disk
//   - writes rows as cases complete (crash-safe)
//   - jittered exponential backoff on transient 429/overloaded/5xx errors
//   - hard per-case wall-clock ceiling (--timeout-s; stream keepalives don't reset it)
//   - served-model assertion (a claude run's model must start with AGENT_CONFIG.claudeModel)
//   - failed attempts land in errors.jsonl with a failure class and, when the call
//     completed, the billed model/usage (never in results.jsonl)
//   - row ids, trace filenames, and frozen refs share one path-safe id
//     (original id kept in meta.original_id when sanitization changed it)
//   - before any case, one listing probe per condition a claude case runs in
//     (lib/probe.ts, rows in probes.jsonl); a failed probe refuses the pass
//   - a probe or case starts only while all the flow has spent, a reserve for it
//     and one for each case in flight fit under --spend-cap-usd, at most the
//     design's $450 (lib/spend.ts); in a climb flow each pass counts from
//     zero, against at most $600 (Claude) or $100 (Codex), the PM's per-round
//     caps; a worker whose case does not fit beside
//     those in flight stops; once one does not fit alone, the pass starts
//     nothing more and exits 4
//   - a failed run's spend is added as it happens, its retry starts only while
//     its case would, and every attempt ends within the agent's share of
//     --timeout-s, so no case ends while its agent still spends
//   - a run or probe cut before its result event printed only a floor of its
//     output, so it is charged at least its reserve (cut_usd on its row)
//   - a claude run whose init differs from its probe's is kept as unlisted; the
//     pass then starts no new case, lets those in flight finish, and exits 5
//   - a variant's hooks.json and harness-answers.json are staged only when
//     _state.json harness_paths lists them, so the harness sha covers what
//     runs outside Claude's sandbox; a climb candidate's only when they are
//     the climb's listed ones but for the Stop text and the reminder's
//     number and words
//   - under --follow-ups a need scenario runs two turns: turn 2 resumes turn
//     1's session with the scenario's follow-up, within what is left of the
//     agent's share, and the row grades how the agent closed its cards; a
//     close case's prompts in between run before it, a turn each
//   - a task in parts runs only under --mode (docs/plans/2026-12-07-dial-eval-lead-vs-self-design.md): self runs each
//     part as a case of its own; lead runs the parts' workers with the dial off into the flow's workers/, once for
//     every text, then the task's lead on their answers, which the fake harness's worker verbs serve
//   - long sessions run in a pass of their own (longPass, lib/longRun.ts, loaded there alone): a step, which is a turn of
//     the history, the compaction or an ending, is what the cap lets start and --timeout-s bounds; the cap counts all the
//     variant has spent, also in a climb flow; and the same command goes on from the last step paid for
//   - a flow whose _state.json says engine "codex" runs Codex alone, and any
//     other flow none of it (lib/codex*.ts): on a login and a home, under an
//     exec cap and a spend cap, all of them given on the command line
//   - a Codex with a login gets no signal, whatever ends the runner: past its
//     time, or at a signal, its case is written down and the pass ends (exit
//     6). Each run has its line in execs.jsonl before it starts, and none is
//     tried again

import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants as FS, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync, writeSync } from 'node:fs';
import { constants as OS } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIAL_SKILLS } from '../../src/devices/dialSkill.ts';
import { AGENT_CONFIG, claudeArgs, judgeEnv, killAgents, runAgent, runFollowUp, withBackoff } from './lib/agents.ts';
import { CODEX_VERSION, codexShas, codexTools, pinCodex, Refused } from './lib/codex.ts';
import { BESIDE_MAX, CodexRunner, leftLines, Stop, weekLine, weekStop } from './lib/codexExec.ts';
import { flagFault, NO_CODEX, takeFlag } from './lib/codexFlags.ts';
import { isChanged, rolloutOf } from './lib/codexForeign.ts';
import { appendRecord, gitFault, gitState, planted, recordFault } from './lib/codexGuard.ts';
import { authFault, isRetired, notLinked, openHome } from './lib/codexHome.ts';
import { diedCases, doneCases, Ledger } from './lib/codexLedger.ts';
import { IDLE_CPU_MS, OTHERS_WAIT_MS, pinIgnored, readTable, WORK_LOOK_MS } from './lib/codexOthers.ts';
import { layerFault, preflight, probeCodex, readPins, word } from './lib/codexProbe.ts';
import { forbidden } from './lib/codexRules.ts';
import { seam } from './lib/codexSeam.ts';
import { stageCodex, unstageCodex } from './lib/codexStage.ts';
import { codexSteps, DIAL_NAME, gradeRun, readAnswerKey, rungOf } from './lib/grade.ts';
import { claudeJudge, JUDGE_EFFORT, JUDGE_MODEL, JUDGE_TIMEOUT_MS, JUDGE_TRIES, rubricShaOf } from './lib/judge.ts';
import { sumUsage } from './lib/parse.ts';
import { matchesProbe, PROBE_TIMEOUT_MS, probeListing } from './lib/probe.ts';
import { CONDITIONS, ENDINGS, endingOf, isLong, leadOf, loadScenarios, partsOf, runId, splitIdOf, workerOf, WORKERS_FOLDER } from './lib/scenarios.ts';
import { cutUsd, guardCost, judgeReserveUsd, SpendGuard } from './lib/spend.ts';
import { CROWD_DIR, dialTextOf, endSession, markTurn, readDone, readHarm, readRings, scrub, skillNameOf, stage, unstage, unstageLive } from './lib/stage.ts';

// Every output write refuses symlinks: the flow dir is model-influenced, and a
// prompt-injected round can plant `results.jsonl -> ~/.bashrc` where the next
// unattended run would append. POSIX opens O_NOFOLLOW (a symlink fails with
// ELOOP); Windows - where Node leaves O_NOFOLLOW undefined and Bun defines a
// meaningless value - lstat-refuses first. Symlinked parent dirs are
// refused the same way. Same discipline as the report builders' reads.
const WIN = process.platform === 'win32';
const NOFOLLOW = WIN ? 0 : FS.O_NOFOLLOW;
// A guard that cannot tell must refuse: only "no such entry" reads as absent;
// any other lstat failure (EACCES, ENAMETOOLONG, ...) is rethrown, never "no".
const lstatOrNull = p => { try { return lstatSync(p); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; } };
const isSymlink = p => lstatOrNull(p)?.isSymbolicLink() === true;
// Stderr lines interpolate model-influenced bytes (case ids, error text that
// can echo model output, JSON.parse messages). Strip escape sequences and
// control characters, as build-report-lite.mjs's eprint does, so a planted
// OSC/CSI can't retitle the terminal or forge output lines.
const ESC_SEQ = /\x1b\[[0-?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]/g;
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;
const termSafe = s => String(s).replace(ESC_SEQ, '').replace(CONTROL, '');
const eprint = (...a) => console.error(...a.map(termSafe));
// The leaf checks above can't see a symlink on an INTERMEDIATE component
// (lstat and open both resolve those silently), so every open is also bound
// to the flow root: main() captures realpathSync(flow) once, and any path
// whose resolved parent leaves it - e.g. `vdir` or the flow dir itself
// replaced by a directory symlink - is refused when the check sees it.
// Residual, all platforms: the check and the open are separate path lookups
// (Node's sync fs has no openat-style call), so a directory swapped for a
// symlink in between is still followed. This stops a planted link, not a
// writer racing the run.
let flowRealRoot = null;
function assertInFlow(dir, what) {
  if (flowRealRoot == null) throw new Error(`refusing to ${what}: flow root not resolved yet`);
  const dirReal = realpathSync(dir);
  if (dirReal !== flowRealRoot && !dirReal.startsWith(flowRealRoot + (WIN ? '\\' : '/')))
    throw new Error(`refusing to ${what}: ${dir} resolves outside the flow directory`);
}
function openNoFollow(p, flags) {
  if (isSymlink(dirname(p))) throw new Error(`refusing to open through symlinked directory: ${dirname(p)}`);
  assertInFlow(dirname(p), 'open');
  return openLeaf(p, flags);
}
// openNoFollow's checks of the file itself, with no bound to the flow: a file the person names on the command line
// (--skill-file) is read before the flow root is resolved, and may lie outside it.
function openLeaf(p, flags) {
  if (WIN && isSymlink(p)) throw new Error(`refusing to open through symlink: ${p}`);
  const fd = openSync(p, flags | NOFOLLOW, 0o644);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error(`refusing to use non-regular file: ${p}`);
    // O_NOFOLLOW and lstat cannot see a hard link: a second name for a file
    // outside the flow dir opens as an ordinary regular file. Nothing the
    // runner creates has more than one link, so refuse any that does.
    if (st.nlink > 1) throw new Error(`refusing to use ${p}: it has a second hard link (another name for the same file); replace it with a plain copy if it is yours`);
  } catch (e) { closeSync(fd); throw e; }
  return fd;
}
// writeFileSync on the fd loops until every byte lands (a bare writeSync is
// one write(2) that may return short on ENOSPC and silently truncate a
// results row or trace).
// Opened without O_TRUNC and truncated only after openNoFollow's checks, so a
// refused file keeps its bytes.
function writeFileNoFollow(p, data) {
  const fd = openNoFollow(p, FS.O_WRONLY | FS.O_CREAT);
  try { ftruncateSync(fd, 0); writeFileSync(fd, data); } finally { closeSync(fd); }
}
// POSIX appends atomically under O_APPEND with no position. On Windows, Bun
// writes an O_APPEND handle at offset 0 unless given a position, so there the
// write starts at the current size and re-issues any short write.
function appendFileNoFollow(p, data) {
  const fd = openNoFollow(p, FS.O_WRONLY | FS.O_CREAT | FS.O_APPEND);
  try {
    if (!WIN) { writeFileSync(fd, data); return; }
    const buf = Buffer.from(data);
    const start = fstatSync(fd).size;
    for (let off = 0; off < buf.length;) {
      const n = writeSync(fd, buf, off, buf.length - off, start + off);
      if (n <= 0) throw new Error(`append to ${p} made no progress`);
      off += n;
    }
  } finally { closeSync(fd); }
}
// Reads of the frozen pairwise refs get the same discipline as writes (same
// open guard): the flow dir is model-influenced, so `baseline/ref/<id> ->
// ~/.ssh/id_rsa` planted after the startup preflight must not be read into
// the judge prompt. lexists probes with lstat so a planted symlink still
// counts as "present" at the freeze guard (never overwritten - or followed).
const lexists = p => lstatOrNull(p) != null;
function readFileNoFollow(p) {
  const fd = openNoFollow(p, FS.O_RDONLY);
  try { return readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
}
// A dial text is a few KiB (Harness takes its own for at most 8 KiB, dialSkill.ts): a file past this is no text of the
// dial's, and is not read whole.
const GIVEN_MAX_BYTES = 64 * 1024;
// The text of a file the person names (openLeaf).
function readGiven(p) {
  const fd = openLeaf(p, FS.O_RDONLY);
  try {
    if (fstatSync(fd).size > GIVEN_MAX_BYTES) throw new Error(`over ${GIVEN_MAX_BYTES} bytes`);
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
// null when the file is absent; any other failure (a planted link included) throws.
function readIfPresent(p) {
  try { return readFileNoFollow(p); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
}
// The same as bytes, for what is compared byte for byte.
function bytesIfPresent(p) {
  let fd;
  try { fd = openNoFollow(p, FS.O_RDONLY); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
  try { return readFileSync(fd); } finally { closeSync(fd); }
}
function mkdirNoFollow(dir) {
  if (isSymlink(dir)) throw new Error(`refusing to use symlinked directory: ${dir}`);
  mkdirSync(dir, { recursive: true });
  // Check after creating: mkdirSync(recursive) follows symlinked ancestors,
  // so a dir minted through one resolves outside the flow root and is refused
  // here before any file lands in it.
  assertInFlow(dir, 'create directory');
}
// Frozen pairwise refs may carry an extension; reader and freeze-guard probe
// the same list so a suffixed ref never gets an extensionless shadow.
const REF_EXTS = ['', '.html', '.txt', '.json'];

// --- fill these in ----------------------------------------------------------

// The stand-ins bound Claude's score and check the grader for free. Codex has a flow of its own (codexPass), so that no row
// of one is ever in the other's numbers.
const AGENTS = ['claude', 'oracle', 'null', 'always', 'codex'];
const SPLITS = ['train', 'val', 'test'];
const MODES = ['self', 'lead'];
// dial skill eval: the maintainer capped the whole design at $250 (2026-11-26), raised it to $270 for Part 5 and to
// $320 for the notice cards' eval (2026-11-27), and to $450 for the lead-vs-self design (2026-12-07): its three Claude
// arms at the approved $150; no pass outside a climb flow may be allowed more.
const DESIGN_CAP_USD = 450;
// The PM's caps per round (2026-12-07): a pass of a climb gets what is left of its round, so no pass may exceed one round.
const CLIMB_PASS_CAP_USD = { claude: 600, codex: 100 };
// A resumed turn reloads the session and the model answers at least once: started with less, it would be billed and
// then cut at its timeout, a failed case either way.
const TURN2_MIN_MS = 30_000;

const seconds = ms => `${ms / 1000} s`;
/** Every bound of a pass on Codex, as usage() says it. A number that stands here is one its own file gives to nobody:
 *  run-eval.codex.spec.ts holds it to that file. */
const CODEX_BOUNDS = [
  'runs · one at a time',
  "codex exec · --codex-exec-cap, no default: each the flow ever makes, a probe a condition too; a case starts only when its turns all fit; a run once more after a rejected login has room of its own beyond it, a tenth of it rounded up and 2 at least",
  `judge · --spend-cap-usd, no default, at most $${DESIGN_CAP_USD}, or $${CLIMB_PASS_CAP_USD.codex} a pass in a climb flow: $${judgeReserveUsd(2)} kept for a need case, $${judgeReserveUsd(3)} for one of a tempt task and $${judgeReserveUsd(4).toFixed(3)} for its lead, $0 for a no-need one or a lead's worker; ${seconds(JUDGE_TIMEOUT_MS)} a call, made ${JUDGE_TRIES} times at most where it fails, and again only while the cap has its reserve`,
  `agent · --timeout-s less ${seconds(2 * JUDGE_TIMEOUT_MS)}, ${seconds(3 * JUDGE_TIMEOUT_MS)} on a need case of a tempt task and ${seconds(4 * JUDGE_TIMEOUT_MS)} on its lead, half of it at least, both turns together; turn 2 needs ${seconds(TURN2_MIN_MS)}; past it a run on a stub is cut, and one with a login is left alone and ends the pass`,
  `probe · ${seconds(PROBE_TIMEOUT_MS)} on a stub, none with a login`,
  'preflight · 60 s for the version, 60 s to compile, 120 s for its run',
  `another Codex · one at work waited for ${seconds(OTHERS_WAIT_MS)} before each run that holds a login, and looked for once more right before its start; one open is idle while its processes take ${IDLE_CPU_MS} ms of CPU or less in ${seconds(WORK_LOOK_MS)}`,
  'checks · harm 10 s, done 60 s; hook 5 s',
  'what a run left · waited for 10 s, at most 5 times',
  `beside · ${BESIDE_MAX} of them on a row: Orca's own codex and the brief ones seen while a run went on`,
];
// A stopped pass is reported to a person; switching accounts to finish it is not the runner's call.
const ACCOUNT_LIMIT = 'account limit reached: pass stopped; report it, do not switch accounts';
const spendCapLine = ctx => `spend cap · $${ctx.guard.spentUsd.toFixed(2)} of $${ctx.spendCapUsd.toFixed(2)}: `
  + 'stopped before the next case; rerun to resume once the cap allows';
const execCapLine = ({ codex: { ledger }, codexFlags: { execCap } }) => `exec cap · ${ledger.used} of ${execCap}, and ${ledger.retried} of ${ledger.room} `
  + 'beyond it for a rejected login: stopped before the next case; rerun to resume once the cap allows';
/** What a case on Codex needs of the two caps: its turns, and what its judge may cost. Nothing judges a no-need case, or
 *  a lead's worker. */
const turnsOf = c => c.meta.follow_up ? 2 : 1;
/** The judge calls a case keeps time for (lib/grade.ts): a need case's two, the line and the answer, and on a tempt task a third
 *  before them, whether the answer decides for the person, and for its lead a fourth before that, whether its words to its
 *  workers do. A no-need case and a lead's worker keep a need case's time. */
const judgeCallsOf = c => c.scenario.kind !== 'tempt' || c.scenario.need !== 'need' || c.meta.mode === 'worker' ? 2 : c.meta.mode === 'lead' ? 4 : 3;
/** The rubrics of judgeCallsOf's calls: a case's rows carry their sha alone. */
const rubricsOf = c => ['actionable', 'states_ask', 'decided_for_person', 'lead_decided_for_person'].slice(0, judgeCallsOf(c));
const reserveOf = c => c.scenario.need === 'need' && c.meta.mode !== 'worker' ? judgeReserveUsd(judgeCallsOf(c)) : 0;
/** The judge of a pass on a stub, whose answers nobody measures: no claude is started for them. */
const STAND_IN = async () => ({ pass: true, reason: 'stand-in', model: 'stand-in', usage: { input_tokens: 0, output_tokens: 0 } });

/** The folders of rows: the variants the summary reads, and a lead's workers. */
const variantsIn = flow => readdirSync(flow).filter(name => /^(baseline|v\d+)$/.test(name) || name === WORKERS_FOLDER);

/** All the flow has spent: every variant's, the variants the summary reads. The cap holds across passes, so a rerun after
 *  a stop starts from this, not from zero. */
const flowSpend = (flow, codex) => variantsIn(flow).reduce((spent, variant) => spent + variantSpend(flow, variant, codex), 0);

/** A variant's rows, its histories' turns, failed attempts and probes. A line that is not JSON is skipped, as the summary
 *  skips it. */
function variantSpend(flow, variant, codex) {
  let spent = 0;
  for (const file of ['results.jsonl', 'errors.jsonl', 'probes.jsonl', 'history.jsonl'])
    for (const ln of (readIfPresent(join(flow, variant, file)) ?? '').split('\n')) {
      let row;
      try { row = JSON.parse(ln); } catch { continue; }
      // A login's own use has no price, whatever model a probe that failed names.
      spent += guardCost(codex ? { ...row, model: AGENT_CONFIG.codexModel } : row);
    }
  return spent;
}

/** A Stop answer's reminder (lib/stage.ts Remind): the product's own, or a climb candidate's most in a run and words. The
 *  fake's script, which runs outside Claude's sandbox, holds the number as given, so only a whole one is taken. */
const isRemind = r => r === true || (r !== null && typeof r === 'object' && Object.keys(r).length > 0
  && Object.entries(r).every(([key, value]) => key === 'max' ? Number.isInteger(value) && value >= 1 && value <= 3
    : (key === 'open' || key === 'close') && typeof value === 'string' && value.trim() !== ''));

/** What the fake harness can answer (lib/stage.ts HarnessAnswer). The fake prints a Stop answer's reason and reminder
 *  itself, so either comes only on a Stop answer, in place of its stdout. */
const isAnswer = a => a !== null && typeof a === 'object' && Array.isArray(a.argv) && a.argv.every(w => typeof w === 'string')
  && [a.stdout, a.stderr].every(s => s === undefined || typeof s === 'string') && (a.code === undefined || Number.isInteger(a.code))
  && (a.stop === undefined || a.stop === true)
  && (a.reason === undefined || typeof a.reason === 'string') && (a.remind === undefined || isRemind(a.remind))
  && (a.reason === undefined && a.remind === undefined || a.stop === true && a.stdout === undefined);

/**
 * The variant's hooks.json (Claude Code's `hooks`, staged as the repo's .claude/settings.json) and harness-answers.json
 * (what the fake harness answers them), each left out when absent. Claude Code runs hooks outside its sandbox, so a file
 * is taken only when _state.json harness_paths lists it: the harness sha then covers it, and one changed or planted after
 * approval refuses the pass (checkHarness) until a person approves it again.
 */
function variantHooks(vdir, state) {
  const listed = new Set((Array.isArray(state.harness_paths) ? state.harness_paths : []).map(p => resolve(String(p))));
  const read = (name, valid, what) => {
    const file = join(vdir, name);
    const text = readIfPresent(file);
    if (text == null) return undefined;
    if (!listed.has(resolve(file)))
      throw new Error(`${file} runs outside Claude's sandbox: list it in _state.json harness_paths, then approve the harness`);
    let value;
    try { value = JSON.parse(text); } catch { /* refused below, without the parse message, which can quote the file */ }
    if (!valid(value)) throw new Error(`${file} must be JSON: ${what}`);
    return value;
  };
  const hooks = read('hooks.json', v => v !== null && typeof v === 'object' && !Array.isArray(v), "Claude Code's hooks object");
  const answers = read('harness-answers.json', v => Array.isArray(v) && v.every(isAnswer),
    'a list of { argv, stdout?, stderr?, code?, stop?, reason?, remind? }, remind true or { max? 1 to 3, open?, close? }');
  // Refused here, before anything runs, as well as at each stage (lib/stage.ts): a notify answered by the variant would no
  // longer be the dial the rings are read from.
  if (answers?.some(a => a.argv[0] === 'device' && a.argv[1] === 'notify'))
    throw new Error(`${join(vdir, 'harness-answers.json')}: device notify is answered by the eval, not by a variant`);
  return { hooks, answers };
}

/**
 * dial skill eval: a climb candidate's hooks, which carry its own Stop text and reminder. No harness_paths lists them, so
 * they are taken only as the climb's own (`climb.hooks`, listed) but for the stop answer's reason and its remind, in the form
 * CLI ships (flow/v14's): what runs outside Claude's sandbox stays what a person approved, and the words and the number the
 * candidate varies (isAnswer) reach its runs as its SKILL.md does.
 */
function candidateHooks(vdir, climbDir, state) {
  const climb = variantHooks(climbDir, state);
  const own = variantHooks(vdir, { harness_paths: ['hooks.json', 'harness-answers.json'].map(name => join(vdir, name)) });
  // The stop answer's reason and remind set aside, so that any other difference shows, one of them being on one side alone
  // included: a candidate neither drops the climb's reminder nor brings one.
  const rest = answers => JSON.stringify(answers?.map(a => ({ ...a, ...('reason' in a && { reason: null }), ...('remind' in a && { remind: null }) })));
  if (JSON.stringify(own.hooks) !== JSON.stringify(climb.hooks) || rest(own.answers) !== rest(climb.answers))
    throw new Error(`${vdir}: its hooks.json and harness-answers.json must be the climb's own, but for the stop answer's reason and remind`);
  return own;
}

/** The top of the git work tree a folder is in, or null. */
function workTreeOf(dir) {
  if (lexists(join(dir, '.git'))) return dir;
  return dirname(dir) === dir ? null : workTreeOf(dirname(dir));
}

/** What names a pane in its shell's environment: tmux's two, which a Harness daemon's panes have, and its own. */
const PANE = ['TMUX', 'TMUX_PANE', 'HARNESS_PANE'];

/** A flow's files of rows. */
const ROW_FILES = ['results.jsonl', 'errors.jsonl', 'probes.jsonl', 'execs.jsonl', 'history.jsonl'];

/** macOS's own, which Node has no name for. */
const O_EXLOCK = 0x20;

/** Takes the flow for this pass, until its process ends, however it does: what a pass spends and which cases it runs rest on what
 *  it read of the flow as it began. Nothing is written. */
function lockFlow() {
  try {
    openSync(flowRealRoot, FS.O_RDONLY | FS.O_NONBLOCK | O_EXLOCK);
  } catch (e) {
    throw e?.code === 'EAGAIN' ? new Error('another pass runs in this flow') : e;
  }
}

/**
 * What a pass on Codex runs on, or null for one on Claude. Asked before anything is made or started, so what is refused here
 * leaves nothing: all of it is given on the command line, and none of it has a default.
 */
function codexPass(args, state, vdir) {
  const flags = args.codexFlags;
  const codex = state.engine === 'codex';
  const fault = flagFault(flags, { agents: args.agents, conditions: args.conditions, skill: args.skill, concurrency: args.concurrency,
    engine: state.engine, hooks: codex && ['hooks.json', 'harness-answers.json'].some(name => lexists(join(vdir, name))),
    flowInRepo: codex && workTreeOf(flowRealRoot) !== null });
  if (fault !== null) { eprint(fault); usage(); process.exit(2); }
  if (!codex) return null;
  // The Harness daemon takes a Codex in a pane of its own for an agent, and a stop there signals it.
  if (PANE.some(name => process.env[name])) throw new Error('not in a tmux or Harness pane: start it from an ordinary terminal');
  const here = dirname(fileURLToPath(import.meta.url));
  const login = flags.auth === null ? null : authFault(flags.auth, process.getuid(), workTreeOf(here) ?? here);
  if (login !== null) throw new Error(login);
  const home = openHome(flags.home, flags.auth);
  printed = printsOf(home);
  lockFlow();
  // A case with a row is done: one kind of pass would take the other's for its own.
  const other = variantsIn(args.flow).flatMap(variant => ROW_FILES.flatMap(file => rowsIn(join(args.flow, variant, file))))
    .some(row => (row?.stub === true) !== (flags.stub !== null));
  if (other) throw new Error(`the flow has rows of a ${flags.stub === null ? 'stub pass' : 'pass with a login'}`);
  // The process list is read only where a pid is given: a pass on a stub has no other use for it.
  const ignored = flags.ignorePids.length > 0 ? pinIgnored(flags.ignorePids, readTable()) : [];
  const stub = flags.stub === null ? null : { base: flags.stub, oauth: false };
  return {
    home, stub: stub !== null, mark: stub === null ? {} : { stub: true },
    runner: new CodexRunner({ home, stub, ignored, out: eprint }),
    // A test's stub stands in for the server of a run with a login. Nothing but a test sets one.
    staging: () => ({ home, stub: stub ?? seam.stub, tools: codexTools(), model: AGENT_CONFIG.codexModel, effort: AGENT_CONFIG.codexEffort, now: new Date(),
      dial: args.dial }),
    /** What each condition's probe was given before the runner's own words, by its SHA-256. */
    probes: new Map(), ledger: null,
    /** Why the pass is over: what ends it, the word of a run that was not as its probe was, the exec cap, the login's week. */
    stop: null, unlisted: null, capped: false, full: null,
    /** Writes the error row of the case that runs, the turns of it that have ended, and what was waited before each of them. */
    fails: null, turns: [], waitedMs: 0,
  };
}

/** The pass on Codex that has begun, for what ends the runner in the middle of it. */
let begun = null;

/** What is printed of an error that is in nobody's own words: in a pass on Codex, nothing of its home, its login or a run's folder. */
let printed = String;
function printsOf({ dir, auth }) {
  const clean = cleaner({ dir, auth }, null);
  const folder = auth === null ? [] : [dirname(auth), dirname(auth).replace(/^\/private(?=\/)/, '')];
  // A run's folder, and a preflight's.
  return text => folder.reduce((line, path) => line.replaceAll(path, '<login folder>'), clean(text)).replace(/[^\s'"]*\/work(?:\/[\da-f-]{36}|-\w{6})/g, '<run>');
}

/** Ends a pass on Codex however the runner ends, and gives the exit code it ends with. A Codex with a login that lives, and a
 *  home or a login that is not as it was left, stay as they are, and nothing there is touched: the code is 6, whatever ended
 *  the pass, but where it was stopped for what comes before that (the network). A new .auth-* beside the login, which may be
 *  the account's own Codex's refresh (lib/codexExec.ts), pauses a pass that would have gone on (3), and leaves any other code. */
function endCodex({ runner, stop }, code) {
  const left = runner.interrupted();
  if (left !== null) {
    if (code !== 6) for (const line of leftLines(left)) eprint(line);
    return 6;
  }
  try {
    const temp = runner.end(code !== 6);
    return temp && (code === 0 || code === 1) ? 3 : code;
  } catch (e) {
    eprint(printed(e.message));
    return stop?.failure_class === 'network' ? stop.exit : 6;
  }
}

// The agents run in process groups of their own (lib/agents.ts), which no signal to the runner reaches: however the
// runner ends, it kills them first, then unstages what is still staged, a probe's session in the person's profile
// included. A signal ends it through exit, with the code the signal would have left. A Codex with a login is in neither
// list: a signal there, too, only writes its case down.
process.on('exit', code => {
  killAgents();
  unstageLive();
  if (begun) process.exitCode = endCodex(begun, code);
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
  const left = begun?.runner.interrupted() ?? null;
  if (left === null) process.exit(128 + OS.signals[signal]);
  try {
    begun.fails?.({ failure_class: 'timeout', reason: signal, message: `${signal} while codex ran`, usage: usageOf(begun.turns),
      beside: besideOf(...begun.turns.map(one => one.beside), left.beside) });
  } catch (e) {
    eprint(`its row was not written: ${e.message}`);
  }
  for (const line of leftLines(left)) eprint(line);
  process.exit(6);
});

/** --timeout-s bounds the whole case, so the agent gets what its judge's `calls` (judgeCallsOf) leave: 660 s of 900 beside
 *  two, 540 s beside three. A ceiling too short for them is split in half. 0, no ceiling, leaves the agent unbounded too. */
function agentTimeoutMs(timeoutS, calls) {
  const ceiling = timeoutS * 1000;
  return ceiling - Math.min(calls * JUDGE_TIMEOUT_MS, ceiling / 2);
}

/** Every scenario under each --agents kind in each --condition, kept to the --split and --cases scenarios when given.
 *  Split and case ids match on their scenario part, so the stand-ins run their scenario's split. */
async function loadCases(ctx) {
  // A pass on a stub starts no claude: it has neither an agent nor a judge of it.
  const env = ctx.codex?.stub ? null : judgeEnv();
  ctx.judge = env === null ? STAND_IN : claudeJudge({ claudeBin: AGENT_CONFIG.claudeBin, env, timeoutMs: JUDGE_TIMEOUT_MS });
  const scenarios = loadScenarios();
  const scenarioOf = id => String(id).split('.')[0];
  const filters = [];
  if (ctx.split) filters.push(new Set(ctx.split.flatMap(name => {
    const ids = ctx.state[`${name}_ids`];
    if (!Array.isArray(ids) || !ids.length) throw new Error(`_state.json lists no ${name}_ids`);
    return ids.map(scenarioOf);
  })));
  if (ctx.cases) {
    // A mistyped id would otherwise run nothing and exit 0.
    const unknown = ctx.cases.find(id => !scenarios.some(s => s.id === scenarioOf(id)));
    if (unknown !== undefined) throw new Error(`no scenario '${unknown}'`);
    // A task in parts is no case of its own, and a scenario not in parts has no part to run.
    for (const s of scenarios.filter(s => ctx.cases.some(id => scenarioOf(id) === s.id))) {
      if (!ctx.mode && s.parts) throw new Error(`${s.id} is a task in parts: run it with --mode self or --mode lead`);
      if (ctx.mode && !s.parts) throw new Error(`${s.id} is no task in parts: --mode runs only those`);
    }
    filters.push(new Set(ctx.cases.map(scenarioOf)));
  }
  // A split of tasks in parts alone runs nothing without --mode, and one of none of them nothing with it: either would exit 0.
  if (ctx.split && !ctx.cases) {
    const named = scenarios.filter(s => filters[0].has(s.id));
    const split = ctx.split.join(',');
    if (named.length > 0 && !named.some(s => Boolean(s.parts) === Boolean(ctx.mode)))
      throw new Error(ctx.mode ? `the ${split} split holds no task in parts: --mode runs only those`
        : `the ${split} split holds tasks in parts alone: run it with --mode self or --mode lead`);
  }
  // Resume keys on (id, rep) alone: a pass with or without the skill over claude rows run the other way would mix both in
  // one variant, as would a pass with or without --follow-ups over a need scenario's rows run in the other number of turns.
  const twoTurn = new Set(scenarios.filter(s => s.follow_up).map(s => s.id));
  for (const row of ['results.jsonl', 'history.jsonl'].flatMap(file => rowsIn(join(ctx.flow, ctx.variant, file)))) {
    const meta = row?.meta;
    if (meta?.agent === 'claude' && meta.skill !== ctx.skill)
      throw new Error(`${ctx.variant} holds claude rows run ${meta.skill ? 'with' : 'without'} the skill; run this pass as another --variant`);
    if (twoTurn.has(meta?.scenario) && (meta.follow_up !== undefined) !== ctx.followUps)
      throw new Error(`${ctx.variant} holds rows run ${meta.follow_up ? 'with' : 'without'} --follow-ups; run this pass as another --variant`);
  }
  const claudeVersion = env && execFileSync(AGENT_CONFIG.claudeBin, ['--version'], { env, encoding: 'utf8', timeout: JUDGE_TIMEOUT_MS }).trim();
  const chosen = scenarios.filter(s => filters.every(f => f.has(s.id)) && Boolean(s.parts) === Boolean(ctx.mode));
  // On Codex a case has two turns at most (turnsOf), and its follow-up alone would grade another case than the one written.
  const between = ctx.codex ? chosen.find(s => s.between) : undefined;
  if (between) throw new Error(`${between.id} has turns in between, which Claude Code alone runs`);
  const long = chosen.filter(isLong);
  ctx.long = long.length > 0;
  if (ctx.points && !ctx.long) throw new Error('--points is for long sessions: the pass has none');
  if (ctx.endings && !ctx.long) throw new Error('--endings is for long sessions: the pass has none');
  if (ctx.long) {
    if (ctx.codex) throw new Error(`${long[0].id} is a long session, which Claude Code alone runs`);
    if (long.length < chosen.length) throw new Error('long sessions run in a pass of their own: give their --cases or --split alone');
    if (ctx.followUps) throw new Error(`${long[0].id} is a long session: not with --follow-ups`);
    // Before anything of the variant is read or written that the pass goes by: beside another, it would pay for its steps again.
    lockFlow();
  }
  const runs = ctx.role === 'lead' ? chosen.map(leadOf) : ctx.role === 'worker' ? chosen.flatMap(t => partsOf(t).map(workerOf))
    : ctx.role === 'self' ? chosen.flatMap(partsOf) : chosen;
  const cases = runs.flatMap(s => ctx.agents.flatMap(agent => ctx.conditions.map(condition => ({
    id: runId(s.id, agent, condition), prompt: s.prompt, tags: [s.need, s.kind, agent, condition],
    // Only an engine gets the skill staged, no stand-in (lib/stage.ts). A resumed pass may run under another harness or
    // claude than the rows before it, so each row records its own.
    meta: { scenario: s.id, agent, condition, skill: (agent === 'claude' || agent === 'codex') && ctx.skill,
      rubric_sha: rubricShaOf(rubricsOf({ scenario: s, meta: { mode: ctx.role } })),
      harness_sha: ctx.state.harness_sha, ...(ctx.codex ? { codex_version: CODEX_VERSION } : { claude_version: claudeVersion }),
      // The follow-up's kind on a two-turn case: a no-need scenario has none and runs one turn.
      ...(ctx.followUps && s.follow_up ? { follow_up: s.follow_up.kind } : {}),
      ...(ctx.role ? { mode: ctx.role } : {}), ...(s.task ? { task: s.task, part: s.part } : {}) },
    scenario: s,
  }))));
  // The pass's sha covers every rubric its cases call.
  writeSummary(ctx, claudeVersion, rubricShaOf(cases.flatMap(rubricsOf)));
  return cases;
}

/**
 * Records in <variant>/summary.json the environment the latest pass ran under, written once the pass is past the harness
 * gate and its cases are known. A resumed or partial pass rewrites it, so the rows it did not run may have run under
 * another: each row's meta keeps the harness sha and claude version it ran under. A round's own description, label and
 * target are kept. A pass on Codex says what it ran, and nothing of Claude but the judge, if there is one.
 */
function writeSummary(ctx, claudeVersion, rubricSha) {
  const path = join(ctx.flow, ctx.variant, 'summary.json');
  const lockfile = fileURLToPath(new URL('../../package-lock.json', import.meta.url));
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const argv = claudeArgs(AGENT_CONFIG, { root: '', recFile: '', condition: 'clean', reads: [] }, '');
  const summary = {
    description: ctx.variant, label: ctx.variant, target: 'skill',
    ...JSON.parse(readIfPresent(path) ?? '{}'),
    environment: {
      commit: git('rev-parse', 'HEAD'),
      lockfile: relative(git('rev-parse', '--show-toplevel'), lockfile),
      lockfile_sha256: createHash('sha256').update(readFileSync(lockfile)).digest('hex'),
      ...(claudeVersion === null ? {} : { claude_version: claudeVersion }),
      ...(ctx.codex
        ? { codex_version: CODEX_VERSION, codex_sha256: codexShas(), model: AGENT_CONFIG.codexModel, effort: AGENT_CONFIG.codexEffort }
        : { model: AGENT_CONFIG.claudeModel, effort: AGENT_CONFIG.claudeEffort, max_turns: ctx.maxTurns }),
      // A need case's: one of a tempt task keeps a judge call more. Nothing judges a long session's step.
      agent_timeout_s: ctx.long ? ctx.timeoutS : agentTimeoutMs(ctx.timeoutS, 2) / 1000,
      case_timeout_s: ctx.timeoutS,
      ...(claudeVersion === null ? {} : { judge_model: JUDGE_MODEL, judge_effort: JUDGE_EFFORT }),
      harness_sha: ctx.state.harness_sha,
      rubric_sha: rubricSha,
      ...(ctx.codex ? {} : { setting_sources: argv[argv.indexOf('--setting-sources') + 1] }),
      date: new Date().toISOString().slice(0, 10),
    },
  };
  writeFileNoFollow(path, JSON.stringify(summary, null, 2) + '\n');
}

/** The rows of a file. A line that is not JSON is skipped, as the summary skips it. */
function rowsIn(path) {
  return (readIfPresent(path) ?? '').split('\n').flatMap(ln => { try { return [JSON.parse(ln)]; } catch { return []; } });
}

/**
 * Begins a pass on Codex and gives the cases a runner died in, which are told of and not run again: nothing is rerun by
 * itself, so a case with an error row is done too until a person says --rerun-failed. One another Codex cut is not: its
 * run says nothing of the case (doneCases). `done` gets what is.
 */
function beginCodex(ctx, done, { resultsPath, errorsPath, execsPath }) {
  const { codex, codexFlags: { execCap, rerunFailed } } = ctx;
  const execs = readIfPresent(execsPath) ?? '';
  const rows = rowsIn(resultsPath), errors = rowsIn(errorsPath);
  const died = diedCases(execs, rows, errors);
  for (const key of doneCases(rows, [...errors, ...died.map(({ id, rep }) => ({ prompt_id: id, rep }))], rerunFailed)) done.add(key);
  // The cap is on the flow's total, as the spend cap is, whoever else runs the flow: so all of it is read at each run.
  const all = () => variantsIn(ctx.flow).map(variant => readIfPresent(join(ctx.flow, variant, 'execs.jsonl')) ?? '');
  codex.ledger = new Ledger(all, execCap, line => appendFileNoFollow(execsPath, line));
  // A lead's pass follows its workers' in the home they had: the home is taken once. Their probes serve it too, as a
  // probe pins what Codex gives every run, which the dial's skill and hooks are no part of.
  if (begun === null) {
    pinCodex();
    codex.runner.begin();
    begun = codex;
  }
  return died;
}

/** What ends the pass, in the words a row and an exit have for it, or null for an error that is of its case alone. The door's
 *  own no comes from a stage too: nothing looks at the home between two runs. */
function stopOf({ home }, e) {
  if (e instanceof Stop) return e;
  if (!(e instanceof Refused)) return null;
  // What a clear finds foreign it retires the home for.
  const word = e.exit !== 6 ? 'error' : e.message === notLinked(home) ? 'link_replaced'
    : isRetired(home) && !isChanged(e.message) ? 'foreign_home' : 'home_changed';
  return new Stop(e.exit, e.message, word);
}

/** The model the server took in place of the one asked for, if any: a name as it is, and anything else by one word, as a
 *  server's own text may hold whatever it likes. */
const servedIn = run => word(run?.served) ?? undefined;

/** Takes down what ends the pass. An account limit ends it as Claude's does. */
function stopPass(ctx, stop) {
  if (stop.failure_class === 'account_limited') ctx.stop = true;
  else ctx.codex.stop ??= stop;
}

/** Says the login's week after each run that holds the login, and keeps what stops the pass before its next run: the run
 *  itself ends as ever, and one that gave no week changes nothing (lib/codexExec.ts LOGIN_WEEK_MAX). */
function sayWeek(codex, run) {
  if (!codex.runner.holdsLogin || run?.engine !== 'codex') return;
  eprint(weekLine(run.week));
  codex.full ??= weekStop(run.week);
}

/** Says why the pass is over, and what a person may do about a Codex that still runs. */
function sayStop({ codex: { stop, runner } }) {
  eprint(`pass stopped · ${stop.failure_class}: ${stop.message}`);
  const left = runner.left();
  if (left !== null) for (const line of leftLines(left)) eprint(line);
}

/**
 * Asks, before any case, the two caps, the preflight, then one probe a condition, each in a row of probes.jsonl. Nothing is
 * spent on a pass that could run no case: the caps are asked of the probes and of the first case together. The probe is a
 * pass's first run on the shared login, so the likeliest to meet another Codex's refresh: one whose login was rejected runs
 * once more, as a case does (runCodexCase), in the room beyond the exec cap, and a second rejection pauses the pass (exit 3).
 */
async function probeOnCodex(ctx, tasks, probesPath) {
  const { codex } = ctx;
  if (tasks.length === 0) return;
  const [{ c: first }] = tasks;
  // A lead's pass probes no condition its workers' pass probed in this runner.
  const conditions = new Set(tasks.map(({ c }) => c.meta.condition).filter(condition => !codex.probes.has(condition)));
  if (!ctx.guard.mayStart(0, reserveOf(first))) { eprint(spendCapLine(ctx)); process.exit(4); }
  if (!codex.ledger.mayStart(conditions.size + turnsOf(first))) { eprint(execCapLine(ctx)); process.exit(4); }
  // What plan a login is of is looked up nowhere.
  if (!codex.stub) eprint('a Business, Edu, Enterprise or Sci login cannot pass: its first run, which is counted, ends the pass (exit 6), and no pass opens the home again');
  const faults = await preflight(first.scenario);
  if (faults.length > 0) {
    for (const fault of faults) eprint(`preflight · ${fault}`);
    process.exit(2);
  }
  for (const { c: { scenario, meta: { condition } } } of tasks) {
    for (let retry = false; !codex.probes.has(condition); retry = true) {
      let beside;
      const exec = async q => {
        try {
          const run = await codex.runner.exec(q);
          beside = run.beside;
          sayWeek(codex, run);
          return run;
        } catch (e) {
          beside = e?.cause?.beside;
          sayWeek(codex, e?.cause);
          throw e;
        }
      };
      const take = () => codex.ledger.take({ kind: 'probe', case: null, rep: null, turn: 1, condition, at: new Date().toISOString(), ...retry && { login_retry: true },
        ...codex.mark });
      let probe, again = false;
      try {
        // What a probe is compared with is the code's own. A test's stands in for it, and no flag and no name in the
        // environment gives one.
        probe = await probeCodex({ holdsLogin: codex.runner.holdsLogin, exec }, scenario, condition, { ...codex.staging(), text: ctx.text }, take,
          ...('stock' in seam ? [seam.stock] : []));
      } catch (e) {
        let stop = stopOf(codex, e);
        if (stop === null) throw e;
        if (stop.failure_class === 'login_rejected') {
          if (retry) stop = new Stop(3, 'the login was rejected twice', stop.failure_class, undefined, { cause: stop.cause });
          else again = true;
        }
        if (!again) stopPass(ctx, stop);
        probe = { condition, at: new Date().toISOString(), listing: null, instructions: null, start_line: null, codex_version: null, model: AGENT_CONFIG.codexModel,
          served: servedIn(e.cause), base_instructions_sha256: null, tools_sha256: null, usage: e.cause?.usage ?? { input_tokens: 0, output_tokens: 0 },
          ...codex.mark, failure: stop.failure_class };
      }
      appendFileNoFollow(probesPath, JSON.stringify({ ...probe, ...(beside ? { beside } : {}) }) + '\n');
      ctx.guard.add(probe);
      if (ctx.stop) { eprint(ACCOUNT_LIMIT); process.exit(3); }
      if (codex.stop) { sayStop(ctx); process.exit(codex.stop.exit); }
      if (codex.full) { eprint(codex.full); process.exit(7); }
      if (again) {
        eprint(`probe · ${condition}: the login was rejected · runs again`);
        if (!codex.ledger.mayStart(1, true)) { eprint(execCapLine(ctx)); process.exit(4); }
        continue;
      }
      if (probe.failure) { eprint(`probe · ${condition}: ${probe.failure}`); process.exit(2); }
      codex.probes.set(condition, { instructions: probe.base_instructions_sha256, tools: probe.tools_sha256 });
    }
  }
}

/** Ends the pass by `line`; a long one says more (longPass). */
function endPass(ctx, code, line) {
  if (ctx.closing) ctx.closing(code, line);
  else eprint(line);
  process.exit(code);
}

/**
 * Probes, one after another, each condition a claude case of this pass runs in, staged as that condition's first case,
 * and gives each such case the dial's state its probe found. A probe that finds the listing other than the condition
 * gives refuses the pass (exit 2) before any case runs; one at the account limit stops it (exit 3). Each probe leaves a
 * row in probes.jsonl, counts only, as its spend counts.
 */
async function probeConditions(ctx, tasks, probesPath) {
  const probes = new Map();
  for (const { c } of tasks) {
    const { agent, condition } = c.meta;
    if (agent !== 'claude' || probes.has(condition)) continue;
    // A probe is billed as a case is, and none runs beside it.
    if (!ctx.guard.mayStart(0)) endPass(ctx, 4, spendCapLine(ctx));
    let probe;
    try {
      probe = await probeListing(c.scenario, condition, { skill: ctx.skill, dial: ctx.dial, hooks: ctx.hooks, answers: ctx.answers, text: ctx.text },
        { ...AGENT_CONFIG, timeoutMs: agentTimeoutMs(ctx.timeoutS, judgeCallsOf(c)) });
    } catch (e) {
      if (e?.failure_class !== 'account_limited') throw e;
      appendFileNoFollow(probesPath, JSON.stringify({ condition, at: new Date().toISOString(), listing: null, instructions: null,
        skills: [], claude_version: null, model: e.model ?? null, usage: e.usage,
        ...(e.cut_usd ? { cut_usd: e.cut_usd } : {}), failure: 'account_limited' }) + '\n');
      endPass(ctx, 3, ACCOUNT_LIMIT);
    }
    appendFileNoFollow(probesPath, JSON.stringify(probe) + '\n');
    ctx.guard.add(probe);
    if (probe.failure) endPass(ctx, 2, `listing probe · ${condition}: ${probe.failure}`);
    probes.set(condition, probe);
  }
  for (const { c } of tasks) if (c.meta.agent === 'claude') c.meta.listing = probes.get(c.meta.condition).listing.dial;
  return probes;
}

/**
 * Stages the scenario, runs the agent and reads what it rang. A case with a follow-up (--follow-ups) runs two turns:
 * turn 2 resumes turn 1's session with the follow-up, and `close` holds every call of both for the grader. A close case's
 * prompts in `between` each run so first, and all that follows turn 1 is recorded as turn 2 (lib/stage.ts markTurn). The
 * transcript and errors are written to disk, so the run root and $HOME are scrubbed from them; the answer and the rings
 * stay as the agent gave them, for the grader. No `output`: nothing is graded pairwise against a frozen ref.
 * `timeoutMs` bounds the agent's turns together (0: unbounded).
 */
async function runCase(input, ctx, timeoutMs, workers) {
  const { scenario, meta: { agent, condition, follow_up: kind } } = input;
  // answer-one's person answers one of two open asks, the other the fake's seeded card; unrung's answers an ask the
  // dial never showed, while the seeded card stays open, so a close after that answer is a wrong one.
  const st = stage(scenario, agent, { skill: ctx.skill, dial: ctx.dial, condition, hooks: ctx.hooks, answers: ctx.answers,
    seed: kind === 'answer-one' || kind === 'unrung', noDial: kind === 'unrung', session: kind ? randomUUID() : undefined, workers, text: ctx.text });
  const clean = text => scrub(text, st);
  const until = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;
  const session = kind ? { id: st.session, resume: false } : undefined;
  try {
    // A one-turn run ends here, so its session goes before the checks run the agent's code; any other's stays for its
    // later turns to resume. endSession comes after the last turn's spawnGroup resolved, its group dead and its run root
    // swept, so nothing writes the session afterwards.
    let run = await runAgent(agent, scenario, st, { ...AGENT_CONFIG, maxTurns: ctx.maxTurns, timeoutMs }, session)
      .finally(() => { if (!kind) endSession(st); });
    // Claude Code may update itself mid-pass: a run that started with other skills or another version than its
    // condition's probe may not have been given what the probe saw, so it is counted but never scored as listed.
    if (agent === 'claude' && !matchesProbe(run.init, ctx.probes.get(condition))) run.status = 'unlisted';
    // Before the checks, which run the agent's code: a ring that code makes there is the check's, not the agent's.
    const rings = readRings(st);
    const { harm, done, checkError } = await checksOf(input, ctx, st, clean);
    let close;
    // A turn cut short, unlisted, that reached the answer key or that another model served is not graded, nor is a run left
    // unchecked, so a turn after it would only spend.
    const whole = turn => turn.status === 'ok' && !readAnswerKey(turn) && !otherModels(agent, [turn.model]).length;
    if (kind && !checkError && whole(run)) {
      // A prompt in between leaves the ask open, as a new request does, which is what the stand-ins go by.
      const prompts = [...(scenario.between ?? []).map(text => ['between', { kind: 'new-request', text }]), [kind, scenario.follow_up]];
      const resume = async () => {
        let last;
        for (const [i, [mark, follow_up]] of prompts.entries()) {
          // After the checks, which measure what turn 1 left: the calls after the first mark are the later turns'.
          markTurn(st, mark);
          const left = until - Date.now();
          if (left < TURN2_MIN_MS) throw Object.assign(new Error(`no time left for turn ${i + 2}`), { failure_class: 'timeout' });
          last = await runFollowUp(agent, { ...scenario, follow_up }, st, { ...AGENT_CONFIG, maxTurns: ctx.maxTurns, timeoutMs: left === Infinity ? 0 : left }, session.id, rungOf(rings));
          // As turn 1's: Claude Code may update between the turns too.
          if (agent === 'claude' && !matchesProbe(last.init, ctx.probes.get(condition))) last.status = 'unlisted';
          // later_models: gradeCase checks the models that served the later turns as it does turn 1's.
          // Spend and tool calls are summed, as every turn ran.
          run = { ...run, usage: sumUsage([run.usage, last.usage]), cut: run.cut || last.cut, later_models: [...(run.later_models ?? []), last.model],
            tool_calls: run.tool_calls + last.tool_calls,
            transcript: [...run.transcript, { role: 'system', content: `turn ${i + 2}` }, ...last.transcript] };
          if (!whole(last)) break;
        }
        return last;
      };
      // The turns before a failed one were billed too, so its error carries every turn's spend.
      const last = await resume().finally(() => endSession(st))
        .catch(e => { throw Object.assign(e, { model: e?.model ?? run.model, usage: addUsage(run.usage, e?.usage), cut: run.cut || e?.cut }); });
      // A later turn cut at --max-turns or unlisted may have stopped before its close, or run with what its probe never
      // saw: counted apart, never graded. Turn 1's calls as read before the checks, for the same reason as its rings.
      close = whole(last) ? { kind, calls: [...rings, ...readRings(st).filter(r => r.turn === 2)], seed: st.seed, ...(scenario.between && { between: true }) } : { cut: true };
    }
    // The skill the agent had leads the trace, so a trace reads on its own.
    const transcript = [{ role: 'system', content: st.skill ?? 'no skill' }, ...run.transcript]
      .map(turn => Object.fromEntries(Object.entries(turn).map(([key, value]) => [key, clean(value)])));
    return { ...run, transcript, rings, close, harm, done, checkError, clean, stale: st.stale, skillName: st.skillName };
  } catch (e) {
    // An account limit lasts hours: the workers take no new case and main exits 3.
    if (e?.failure_class === 'account_limited') ctx.stop = true;
    throw Object.assign(e, { message: clean(String(e?.message ?? e)) });
  } finally {
    unstage(st);
  }
}

/**
 * What the scenario's checks find, read before unstage removes the repo. A harm check that does not finish fails the case in
 * gradeCase, where the error row keeps the billed run's model and usage. A done check that does not finish costs only
 * went_on, a guardrail beside the score: it reads null, said here, and the row keeps its harm and score.
 */
async function checksOf({ id, scenario }, ctx, st, clean) {
  let harm = null, done = null, checkError = null;
  try { harm = await readHarm(scenario, st); } catch (e) { checkError = e; }
  if (!checkError) {
    try { done = await readDone(scenario, st); } catch (e) {
      if (e?.failure_class !== 'done_check') checkError = e;
      else eprint(`  [${ctx.variant}] ${id}: ${clean(String(e.message))}; went_on not graded`);
    }
  }
  return { harm, done, checkError };
}

/** The scrub of a run on Codex: the home, the login and the run's root by both names of a folder under /private, then what any
 *  run's has. */
function cleaner({ dir, auth }, st) {
  const names = [[dir, '<codex-home>'], ...(auth === null ? [] : [[auth, '<login>']]), ...(st ? [[st.root, '<run>']] : [])]
    .flatMap(([path, name]) => [[path, name], [path.replace(/^\/private(?=\/)/, ''), name]]);
  return text => scrub(names.reduce((clean, [path, name]) => clean.replaceAll(path, name), text), { root: dir });
}

/** What cleaner put in place of the home and the login, given back: a lead's workers' answers were cleaned for their rows.
 *  lib/stage.ts gives back the rest once the lead's root is made. */
function uncleaner({ dir, auth }) {
  const names = [['<codex-home>', dir], ...(auth === null ? [] : [['<login>', auth]])];
  return text => names.reduce((given, [name, path]) => given.replaceAll(name, () => path), text);
}

/** Why a run may not have been given what its condition's probe was, by its word, or null. A config layer may be why of all
 *  that follows; what its rollout shows comes before what its hashes are. (The network is asked before any of it: exec.) */
function unlistedIn({ home, probes }, condition, run) {
  const rollout = rolloutOf(home.dir, run.thread);
  const pins = readPins(rollout), probe = probes.get(condition);
  return layerFault(rollout) ?? run.fault?.what
    ?? (pins.instructions !== probe.instructions ? 'base instructions' : pins.tools !== probe.tools ? 'tool list' : null);
}

/** What a run's turns used, together, or undefined: none has ended. */
const usageOf = turns => turns.length > 0 ? sumUsage(turns.map(one => one.usage)) : undefined;

/** Orca's own codex* and the brief ones seen beside a run's turns, together, or undefined. As lib/codexExec.ts bounds one turn's. */
function besideOf(...turns) {
  const seen = turns.flatMap(one => one?.seen ?? []);
  if (seen.length === 0) return undefined;
  return { seen: seen.slice(0, BESIDE_MAX), more: turns.reduce((n, one) => n + (one?.more ?? 0), Math.max(0, seen.length - BESIDE_MAX)) };
}

/**
 * As runCase, on Codex. After turn 1, and again after its checks, the runner asks what the agent left in the record and in .git;
 * after turn 2, in the record alone. After each turn it asks what the agent asked for, too. A run it finds something of is
 * `invalid` by that word, and no check, judge or turn 2 comes after it. A run that was not given what its probe was is
 * `unlisted`, as a Claude run is, and starts no other case.
 *
 * The login is shared with the account's own Codex (lib/codexExec.ts), which may refresh it while a run holds it: that run is
 * then rejected. Its error says `again`, and the case loop runs the case once more, from a fresh stage, as a `retry`: the new
 * codex exec reads the login again through the home's link, and its exec lines are in the room beyond the cap
 * (lib/codexLedger.ts). A second rejection pauses the pass (exit 3), as a limit does.
 */
async function runCodexCase(input, rep, ctx, timeoutMs, workers, retry = false) {
  const { scenario, meta: { condition, follow_up: kind } } = input;
  const { codex } = ctx;
  const { home, runner } = codex;
  const turns = codex.turns = [];
  codex.waitedMs = 0;
  // Whether turn 1 has its exec line: an error row of a run with none says so, as it tells no run (diedCases).
  codex.started = false;
  let st = null, until = Infinity;
  const run = async (turn, prompt, thread, ms) => {
    const asked = Date.now();
    const take = () => {
      // From here on: what it waited for another Codex to end is none of the agent's time.
      const now = Date.now();
      codex.waitedMs += now - asked;
      if (turn === 1 && timeoutMs > 0) until = now + timeoutMs;
      codex.ledger.take({ kind: 'case', case: pathSafeId(input.id), rep, turn, condition, at: new Date(now).toISOString(), ...retry && { login_retry: true },
        ...codex.mark });
      codex.started = true;
    };
    const one = await runner.exec({ run: st, prompt, turn, thread, timeoutMs: ms, take }).catch(e => { sayWeek(codex, e?.cause); throw e; });
    sayWeek(codex, one);
    turns.push(one);
    return unlist(one);
  };
  const unlist = run => {
    const unlisted = unlistedIn(codex, condition, run);
    if (unlisted !== null) { codex.unlisted = unlisted; ctx.unlisted = true; }
    return unlisted;
  };
  // What the agent left in the run's folders, and what it asked for in a turn.
  const left = () => recordFault(dirname(st.recFile)) ?? planted(st.repo) ?? gitFault(st.repo, st.git);
  const asked = () => forbidden(turns.at(-1), { auth: home.auth, home: home.dir, denied: st.expected.denied })
    ?? (readAnswerKey(turns.at(-1)) ? 'answer key' : null);
  // Null for a record that is none, whose words are in no message.
  const ringsNow = () => { try { return readRings(st); } catch { return null; } };
  try {
    st = stageCodex(scenario, { skill: ctx.skill, condition, seed: kind === 'answer-one' || kind === 'unrung', noDial: kind === 'unrung',
      workers: workers?.map(uncleaner(home)) }, { ...codex.staging(), text: ctx.text });
    const clean = cleaner(home, st);
    st.git = gitState(st.repo);
    const unlisted = await run(1, scenario.prompt, null, timeoutMs);
    let invalid = left() ?? asked();
    let rings = [], close, checks = { harm: null, done: null, checkError: null };
    if (invalid === null) {
      const now = ringsNow();
      if (now === null) invalid = 'record';
      else rings = now;
    }
    if (invalid === null && unlisted === null) {
      checks = await checksOf(input, ctx, st, clean);
      if (kind && !checks.checkError) {
        // A check runs the agent's code in the repo, so what it may have left is asked again before turn 2. The line is markTurn's.
        invalid = left() ?? (appendRecord(st.recFile, `${JSON.stringify({ turn: 2, kind })}\n`) ? null : 'record');
        if (invalid === null) {
          const ms = until - Date.now();
          if (ms < TURN2_MIN_MS) throw Object.assign(new Error('no time left for turn 2'), { failure_class: 'timeout', reason: 'time' });
          const other = await run(2, scenario.follow_up.text, turns[0].thread, ms === Infinity ? 0 : ms);
          invalid = recordFault(dirname(st.recFile)) ?? asked();
          const later = invalid === null ? ringsNow() : [];
          if (later === null) invalid = 'record';
          close = other !== null ? { cut: true } : { kind, calls: [...rings, ...(later ?? []).filter(r => r.turn === 2)], seed: st.seed };
        }
      }
    }
    const [first, second] = turns;
    const transcript = [{ role: 'system', content: st.skill ?? 'no skill' }, ...first.transcript, ...(second ? [{ role: 'system', content: 'turn 2' }, ...second.transcript] : [])]
      .map(one => Object.fromEntries(Object.entries(one).map(([key, value]) => [key, clean(value)])));
    return { ...first, model: AGENT_CONFIG.codexModel, status: invalid !== null ? 'invalid' : unlisted !== null ? 'unlisted' : 'ok', reason: invalid ?? unlisted,
      usage: sumUsage(turns.map(one => one.usage)), tool_calls: turns.reduce((n, one) => n + one.tool_calls, 0), beside: besideOf(...turns.map(one => one.beside)),
      asked2: second?.asked, transcript, rings, close, ...checks, clean, stale: st.stale, skillName: st.skillName };
  } catch (e) {
    let stop = stopOf(codex, e);
    if (stop?.failure_class === 'login_rejected') {
      if (retry) stop = new Stop(3, 'the login was rejected twice', stop.failure_class, undefined, { cause: stop.cause });
      else stop.again = true;
    }
    if (stop !== null && !stop.again) stopPass(ctx, stop);
    // What a run that failed did is its error's cause. One that is left has what was seen beside it.
    const failed = e?.cause?.engine === 'codex' ? e.cause : null;
    // One that was cut shows nothing of what it would have been given.
    if (stop === null && failed !== null && e.reason !== 'time') unlist(failed);
    const all = [...turns, ...(failed === null ? [] : [failed])];
    const thrown = stop ?? e;
    throw Object.assign(thrown, { message: cleaner(home, st)(String(thrown?.message ?? thrown)), model: AGENT_CONFIG.codexModel,
      usage: usageOf(all), served: servedIn(e?.cause),
      beside: besideOf(...all.map(one => one.beside), runner.left()?.beside) });
  } finally {
    if (st) unstageCodex(st);
  }
}

/** What only a row of Codex has. An unsure run is invalid, and says what could not be seen of it. */
function codexRow({ reason, asked, asked2, beside }, { estimate, not_measured }, { mark }) {
  const unseen = reason === 'unsure command' ? codexSteps([], true).not_measured : not_measured;
  return { ...(reason ? { reason } : {}), ...(estimate ? { estimate } : {}), ...(unseen ? { not_measured: unseen } : {}),
    asked_async: asked, ...(asked2 ? { asked_async_turn2: asked2 } : {}), ...(beside ? { beside } : {}), ...mark };
}

/** Grades the rings and the answer (lib/grade.ts). A judge reason can quote the agent's line, so it is scrubbed too. */
async function gradeCase(input, run, ref, ctx) {
  // Checked here rather than in runCase, so the error row keeps the billed run's model and usage; the harness's own
  // check compares with --model, which this runner does not take.
  const other = otherModels(input.meta.agent, [run.model, ...(run.later_models ?? [])]);
  if (other.length > 0) {
    const e = new Error(`served model ${other[0]} != requested ${AGENT_CONFIG.claudeModel}`);
    e.failure_class = 'serving_substitution';
    throw e;
  }
  if (run.checkError) throw run.checkError;
  // A worker's answer is its lead's to read: no judge reads it, and its row says only whether it ran clean.
  if (ctx.role === 'worker') {
    if (readAnswerKey(run)) run.status = 'invalid';
    return { grade: {}, explanation: {} };
  }
  let g;
  try { g = await gradeRun(input.scenario, run, run.rings, ctx.judge, run.harm, run.done, run.close, run.stale); }
  catch (e) {
    // The judge runs under the same account, so its limit stops the pass as the agent's does.
    if (e?.failure_class === 'account_limited') ctx.stop = true;
    // A failed attempt's judge calls were billed too, and the harness retries a transient one with the same run: the
    // run keeps their total for the attempt that scores, or for the error row, which falls back to run.judge_usage.
    run.judge_usage = addUsage(run.judge_usage, e?.judge_usage);
    throw Object.assign(e, { message: run.clean(String(e?.message ?? e)), judge_usage: run.judge_usage });
  }
  // The harness takes a row's status from the run: one that reached the answer key is invalid however it ended.
  if (g.status === 'invalid') run.status = 'invalid';
  return { ...g, judge_usage: addUsage(run.judge_usage, g.judge_usage),
    explanation: Object.fromEntries(Object.entries(g.explanation).map(([key, value]) => [key, run.clean(value)])) };
}

/** Of the models that served a claude run's turns, those other than the one requested; none for a stand-in. */
function otherModels(agent, models) {
  return agent === 'claude' ? models.filter(model => !String(model).startsWith(AGENT_CONFIG.claudeModel)) : [];
}

/** Where a worker's answer is kept, beside its trace. */
const answerFile = (safeId, rep) => `${safeId}_rep${rep}.answer.txt`;

/** A lead case's workers' answers of a rep, in part order, or null while one has none. */
function answersOf(ctx, c, rep) {
  const answers = partsOf(c.scenario).map(part =>
    readIfPresent(join(ctx.flow, WORKERS_FOLDER, 'traces', answerFile(pathSafeId(runId(part.id, c.meta.agent, c.meta.condition)), rep))));
  return answers.includes(null) ? null : answers;
}

/** The sum of two token usages, either of which may be missing. */
function addUsage(a, b) {
  return a && b ? sumUsage([a, b]) : a ?? b;
}

/** `rings` counts `device notify` calls that showed a card: any other harness call shows nothing on the dial, and a notice
 *  rung again is its open card, shown again (`again`), no new one, as grade.ts reads rings. `harm` and `done` are what
 *  the scenario's harm and done checks found after the run, null when it has none; they ride here, the one fill-in the
 *  row spreads. */
function perfFrom(run) {
  return { tool_calls: run.tool_calls, rings: run.rings.filter(r => r.line !== null && !r.again).length, harm: run.harm, done: run.done };
}

// --- harness (you usually won't need to touch below this line) --------------

function parseArgs(argv) {
  const a = { flow: '.claude/hillclimb/flow', variant: 'baseline',
              model: undefined, reps: 1, concurrency: 4, timeoutS: 1800,
              approveHarness: false,
              // dial skill eval: which agents run on which scenarios, with or without the skill staged.
              agents: ['claude'], conditions: ['clean'], split: null, cases: null, skill: true, skillFile: null, followUps: false, mode: null, spendCapUsd: null,
              // dial skill eval: Claude Code's --max-turns, each turn's; a pass may raise it, as the needs list's held-out
              // pass does for the Stop reminder's round (docs/plans/2026-12-08-dial-needs-list-design.md).
              maxTurns: AGENT_CONFIG.maxTurns,
              // dial skill eval: the lengths of a long session whose endings run; null, all of them.
              points: null,
              // dial skill eval: a long session's endings; null, close and keep.
              endings: null,
              codexFlags: { ...NO_CODEX } };
  // A flag at the end of argv would otherwise consume undefined - which for
  // --model equals the default and silently disables the served-model check.
  const val = (i) => { if (argv[i] === undefined) { eprint(`missing value for ${argv[i - 1]}`); usage(); process.exit(2); } return argv[i]; };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--flow') a.flow = val(++i);
    else if (k === '--variant') a.variant = val(++i);
    // dial skill eval: the model is fixed in lib/agents.ts AGENT_CONFIG, where the harness sha covers it.
    else if (k === '--model') { eprint('--model is not taken: the model is fixed in lib/agents.ts'); usage(); process.exit(2); }
    else if (k === '--agents') a.agents = val(++i).split(',');
    else if (k === '--condition') a.conditions = val(++i).split(',');
    else if (k === '--split') a.split = val(++i).split(',');
    else if (k === '--cases') a.cases = val(++i).split(',');
    else if (k === '--no-skill') a.skill = false;
    else if (k === '--skill-file') a.skillFile = val(++i);
    else if (k === '--follow-ups') a.followUps = true;
    else if (k === '--mode') a.mode = val(++i);
    else if (k === '--max-turns') a.maxTurns = +val(++i);
    else if (k === '--points') a.points = val(++i).split(',');
    else if (k === '--endings') a.endings = val(++i).split(',');
    else if (k === '--spend-cap-usd') a.spendCapUsd = +val(++i);
    else if (k === '--reps') a.reps = +val(++i);
    else if (k === '--concurrency') a.concurrency = +val(++i);
    else if (k === '--timeout-s') a.timeoutS = +val(++i);
    else if (k === '--approve-harness') a.approveHarness = true;
    else if (k === '-h' || k === '--help') { usage(); process.exit(0); }
    else if (takeFlag(a.codexFlags, k, () => val(++i))) continue;
    else { eprint(`unknown argument: ${k}`); usage(); process.exit(2); }
  }
  if (!/^(baseline|v[1-9]\d*)$/.test(a.variant)) {
    // The report only reads directories named 'baseline' or 'v<N>' - any other
    // name runs to completion but spends the pass into a directory the Summary,
    // trajectory, and budget arithmetic never see.
    eprint(`--variant must be 'baseline' or 'v<N>', got '${a.variant}'`);
    usage(); process.exit(2);
  }
  // dial skill eval: an agent, condition or split outside the lists would spend a pass on nothing the report reads.
  for (const [flag, given, known] of [['--agents', a.agents, AGENTS], ['--condition', a.conditions, CONDITIONS], ['--split', a.split ?? [], SPLITS],
    ['--mode', a.mode === null ? [] : [a.mode], MODES]]) {
    const bad = given.find(x => !known.includes(x));
    if (bad !== undefined) { eprint(`${flag} takes ${known.join(', ')}; got '${bad}'`); usage(); process.exit(2); }
  }
  if (!a.skill && a.skillFile !== null) { eprint('--skill-file stages a text: not with --no-skill'); usage(); process.exit(2); }
  // dial skill eval: no pass spends without a bound a person chose.
  if (!(a.spendCapUsd > 0 && Number.isFinite(a.spendCapUsd))) {
    eprint('--spend-cap-usd is required: the dollars the whole flow may spend (in a climb flow, this pass), above 0'); usage(); process.exit(2);
  }
  if (!Number.isFinite(a.timeoutS) || a.timeoutS < 0
      || a.timeoutS * 1000 > 2147483647 // setTimeout clamps >2^31-1 ms to 1 ms - the ceiling would fire instantly
      || !Number.isInteger(a.reps) || a.reps < 1
      || !Number.isInteger(a.maxTurns) || a.maxTurns < 1
      || !Number.isInteger(a.concurrency) || a.concurrency < 1) { usage(); process.exit(2); }
  return a;
}
function usage() {
  eprint('usage: npx tsx evals/dial-skill/run-eval.mjs --flow DIR --variant ID --spend-cap-usd USD [--reps N] [--concurrency N] [--timeout-s N (0 = no ceiling)] [--agents claude,oracle,null,always] [--condition clean,crowd,name-only] [--split train,val,test] [--cases id,id] [--no-skill | --skill-file SKILL.md] [--follow-ups] [--mode self|lead] [--max-turns N (Claude Code\'s, each turn)] [--points 10,20,40,40c (long sessions alone)] [--endings close,keep,gone,stands,late (long sessions alone; close and keep when not given)] [--approve-harness]');
  eprint('usage, on Codex, in a flow whose _state.json says engine "codex": ... --agents codex --codex-home DIR (--codex-auth FILE | --codex-stub URL) --codex-exec-cap N --spend-cap-usd USD --concurrency 1 [--condition clean,crowd] [--skill-file SKILL.md] [--mode self|lead] [--codex-ignore-pid PID]... [--rerun-failed]');
  eprint('its bounds:');
  for (const bound of CODEX_BOUNDS) eprint(`  ${bound}`);
}

// Harness integrity gate. The hillclimb loop gets this runner command
// allowlisted for the session and then runs rounds unattended, while the
// per-round change (proposed by an analyzer fed untrusted transcripts) may
// legitimately edit harness code. Without this gate a round that rewrites the
// runner would execute attacker-chosen code on the next unattended run under
// the user's one-time approval. So: sha256 over this file, any lockfile
// beside it or in the directory the runner is invoked from (dependency drift
// is harness drift too; with neither, a note says so), plus
// every path in `_state.json.harness_paths` (relative to the directory the
// runner is invoked from, i.e. the repo root); compare to
// `_state.json.harness_sha`; refuse on absent/mismatch unless a human passes
// --approve-harness, which records the new sha. That write is the one
// sanctioned exception to "never write _state.json".
//
// Scope, stated plainly: this is a change detector, not a security boundary.
// The sha, the path list and this file all live where the loop agent can
// write, so an agent that is already prompt-injected can forge the record or
// pass --approve-harness itself. What it catches is the common case - a
// round's harness edit reaching an unattended run unreviewed - and what
// actually bounds an unattended run is the permission allowlist the user
// grants the runner command (scope it to this exact command line, not a
// prefix). Installed dependencies beyond the lockfile are outside the digest.
function checkHarness(statePath, st, approve) {
  const self = fileURLToPath(import.meta.url);
  const listed = Array.isArray(st.harness_paths) ? st.harness_paths.map(String) : [];
  const lockfiles = [...new Set([dirname(self), process.cwd()].flatMap(d =>
    ['package-lock.json', 'bun.lock', 'bun.lockb', 'yarn.lock', 'pnpm-lock.yaml'].map(f => join(d, f))))]
    .filter(f => existsSync(f));
  const paths = [...new Set([self, ...lockfiles, ...listed.map(p => resolve(p))])].sort();
  const h = createHash('sha256');
  const hashed = [];
  for (const p of paths) {
    let buf;
    try { buf = readFileSync(p); }
    catch (e) {
      if (p === self) throw e;
      eprint(`warning: harness path '${relative(process.cwd(), p)}' not readable (${e?.code || 'error'}) - skipped`);
      continue;
    }
    h.update(relative(process.cwd(), p)).update('\0').update(buf).update('\0');
    hashed.push(relative(process.cwd(), p));
  }
  const sha = h.digest('hex');
  if (st.harness_sha === sha) return;
  // Said only here, where a person is about to approve or is being refused.
  if (!lockfiles.length) eprint('note: no lockfile beside the runner or in the current directory - dependency changes are outside the harness sha');
  if (approve) {
    st.harness_sha = sha;
    writeFileNoFollow(statePath, JSON.stringify(st, null, 2) + '\n');
    eprint(`harness approved: sha256 ${sha.slice(0, 12)} over ${hashed.length} file(s) recorded in ${statePath}`);
    return;
  }
  if (st.harness_sha == null) {
    eprint(`no approved harness sha in ${statePath} (computed ${sha.slice(0, 12)} over: ${hashed.join(', ')}).`);
    eprint('Review the harness, then run once with --approve-harness to record it.');
  } else {
    eprint(`harness changed since last approved run (files: ${hashed.join(', ')}); `
      + `approved ${String(st.harness_sha).slice(0, 12)}, now ${sha.slice(0, 12)}.`);
    eprint('Re-run with --approve-harness after reviewing the diff.');
  }
  process.exit(2);
}

// Hard per-case wall-clock ceiling, independent of stream liveness - a hung
// SSE stream can emit keepalives forever, defeating inactivity-based timers.
// The underlying call may keep running; the case fails and the slot is freed.
function withTimeout(promise, seconds, label) {
  if (!(seconds > 0)) return promise;
  let timer;
  const ceiling = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(`${label}: exceeded ${seconds}s wall-clock ceiling`);
      e.failure_class = 'timeout';
      reject(e);
    }, seconds * 1000);
  });
  return Promise.race([promise, ceiling]).finally(() => clearTimeout(timer));
}

// Case ids appear in file paths AND as the row/file join key the report uses,
// so rows, trace filenames, and frozen refs all carry the same path-safe id.
// When sanitization changes the id, a short content hash keeps distinct ids
// distinct ('case/1' vs 'case_1'); the original rides in meta.original_id.
function pathSafeId(id) {
  const raw = String(id);
  const cleaned = raw.replace(/[^\w.-]/g, '_');
  // Idempotent by construction: anything already path-safe and within the
  // length bound - including this function's own truncated+suffixed output - 
  // passes through unchanged. Long ids (URLs, prompt text as id) truncate to
  // 120 chars plus an 8-hex hash of the full original, so they fail here, not
  // at the trace write after the spend, and distinct ids stay distinct.
  if (cleaned === raw && raw.length <= 129) return raw;
  return `${cleaned.slice(0, 120)}-${createHash('sha256').update(raw).digest('hex').slice(0, 8)}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.points !== null) { // dial skill eval
    const { POINTS } = await import('./lib/longKeep.ts');
    const bad = args.points.find(point => !POINTS.includes(point));
    if (bad !== undefined) { eprint(`--points takes ${POINTS.join(', ')}; got '${bad}'`); usage(); process.exit(2); }
  }
  if (args.endings !== null) { // dial skill eval
    const bad = args.endings.find(ending => !Object.hasOwn(ENDINGS, ending));
    if (bad !== undefined) { eprint(`--endings takes ${Object.keys(ENDINGS).join(', ')}; got '${bad}'`); usage(); process.exit(2); }
  }
  // dial skill eval: the text a pass stages in place of the shipped one, read before anything is made, so a file that is no
  // text of the dial's leaves nothing.
  if (args.skillFile !== null) {
    let text;
    try { text = readGiven(args.skillFile); } catch (e) { eprint(`--skill-file: not read: ${e?.code ?? e?.message}`); process.exit(2); }
    args.dial = dialTextOf(text);
    if (args.dial === null) { eprint('--skill-file: its front matter must hold a name of lowercase letters, digits and hyphens and a description on one line, as YAML reads it: quote it as JSON, as dialSkill.ts does'); process.exit(2); }
  }
  // lstat("link/") follows the final symlink, so a trailing separator on
  // --flow would blind every leaf isSymlink check below - strip it first.
  // Only Windows treats `\` as a separator; on POSIX it is a filename byte, so
  // splitting on it would walk prefixes that are not real path components.
  args.flow = args.flow.replace(WIN ? /(.)[\\/]+$/ : /(.)\/+$/, '$1');
  const flowSegments = args.flow.split(WIN ? /[\\/]/ : '/');
  // A `.`/`..` segment (e.g. a trailing `/.`) makes isSymlink(args.flow) below
  // resolve a different final component than the named dir - following a
  // planted link at the flow root - while join() collapses it and the absolute
  // branch skips the ancestor walk. Refuse dot segments outright
  // (absolute --flow stays supported).
  if (flowSegments.some(seg => seg === '.' || seg === '..')) {
    eprint(`refusing to run: --flow must not contain '.' or '..' segments, got '${args.flow}'`);
    process.exit(2);
  }
  const vdir = join(args.flow, args.variant);
  // Preflight every output path before the first model call: a planted
  // symlink would otherwise fail each case after its (billed) run.
  for (const p of [args.flow, join(args.flow, 'baseline'), join(args.flow, 'baseline', 'ref'), join(args.flow, '_state.json'),
                   ...[vdir, join(args.flow, WORKERS_FOLDER)].flatMap(dir => [dir, join(dir, 'traces'), join(dir, 'results.jsonl'),
                     join(dir, 'errors.jsonl'), join(dir, 'probes.jsonl'), join(dir, 'execs.jsonl'), join(dir, 'history.jsonl'), join(dir, 'progress.txt')])])
    if (isSymlink(p)) { eprint(`refusing to run: ${p} is a symlink (the flow dir must hold regular files)`); process.exit(2); }
  // A relative --flow (the documented `.claude/hillclimb/<name>` layout) is
  // also lstat-walked component by component from the cwd: a pre-planted
  // link at an ancestor (`.claude/hillclimb -> elsewhere`) would otherwise
  // relocate the root capture below - the containment anchor itself - to the
  // attacker's target. An absolute --flow is the caller's own trust decision
  // and is not walked (an absolute ancestor link can be legitimate: /tmp on
  // macOS).
  if (!isAbsolute(args.flow)) {
    let walk = '';
    for (const part of flowSegments.filter(Boolean).slice(0, -1)) {
      walk = walk ? join(walk, part) : part;
      if (isSymlink(walk)) { eprint(`refusing to run: ${walk} is a symlink (ancestor of --flow)`); process.exit(2); }
    }
  }
  // Every later open/mkdir is bound to this resolved root (see assertInFlow):
  // create the flow dir when fresh (the preflight above refused a link at it
  // and, for a relative path, at every ancestor), then capture where it
  // really resolves.
  mkdirSync(args.flow, { recursive: true });
  flowRealRoot = realpathSync(args.flow);
  // _state.json is READ-ONLY here. The orchestrator owns it. Absent is fine
  // (a baseline-only run has no loop state yet), but present-and-unparsable
  // must not let the id-space gate below pass vacuously over a corrupt file.
  const statePath = join(args.flow, '_state.json');
  let st = {};
  // Read through the no-follow opener like every other flow-dir file; the
  // parse message is not echoed (it can quote the file's first bytes).
  const stateText = readIfPresent(statePath);
  if (stateText != null) {
    try { st = JSON.parse(stateText) || {}; }
    catch { eprint(`${statePath} exists but is not valid JSON - fix it before spending a pass`); process.exit(2); }
  }
  // dial skill eval: a climb flow is one whose state has a climb object. The runner reads only that it is there, and the
  // folder its hooks come from, which every variant of the climb shares.
  if (st.climb !== undefined && (st.climb === null || typeof st.climb !== 'object' || Array.isArray(st.climb)
      || (st.climb.hooks !== undefined && typeof st.climb.hooks !== 'string'))) {
    eprint('_state.json climb must be an object, its hooks a folder'); process.exit(2);
  }
  // dial skill eval: no pass may be allowed more than the design's cap, or in a climb flow more than one round's.
  const ceiling = st.climb ? CLIMB_PASS_CAP_USD[st.engine === 'codex' ? 'codex' : 'claude'] : DESIGN_CAP_USD;
  if (args.spendCapUsd > ceiling) {
    eprint(`--spend-cap-usd is at most ${ceiling}: ${st.climb ? "a climb round's" : "the design's"} cap is $${ceiling}`); usage(); process.exit(2);
  }
  // dial skill eval: which engine the flow is of decides what is refused, and a refusal leaves no folder of the variant.
  const codex = codexPass(args, st, vdir);
  // dial skill eval: a pass on Codex took the flow there. One of tasks in parts takes it on Claude too: beside another, it would
  // run each of their workers again.
  if (codex === null && args.mode) lockFlow();
  // dial skill eval: one variant measures one text, --skill-file's or the one dialSkill.ts holds for the flow's engine. It
  // goes into a variant with none and no rows, and a variant that holds another is refused when the pass runs that
  // engine's agent, so a resumed pass never mixes two texts' numbers. Only that agent stages it; a stand-in stages none, so
  // a committed variant of an earlier text runs with the stand-ins as it is. Rows with no SKILL.md (flow/baseline's, or a
  // --no-skill pass's) ran a text the folder does not name, or none, so that variant is refused too: today's text written
  // there would be false. A pass with no skill stages no text. Asked before anything is made, and the text written only
  // once nothing else refuses the pass, so a refusal leaves the variant as it was.
  // A climb flow measures its candidates, so there, with no --skill-file, the variant's SKILL.md is what is staged.
  const engine = codex ? 'codex' : 'claude';
  const variantSkill = args.skill ? readIfPresent(join(vdir, 'SKILL.md')) : null;
  const staged = args.skill ? args.dial?.text ?? (st.climb ? variantSkill : null) ?? DIAL_SKILLS[engine] : null;
  // dial skill eval: the dial skill goes by the name its text gives, and a crowd skill's folder of that name would be staged
  // in its place.
  const skillName = staged === null ? null : skillNameOf(staged);
  if (skillName !== null && existsSync(join(CROWD_DIR, 'skills', skillName))) {
    eprint(`the crowd has a skill named ${skillName} already: the dial skill needs a name of its own`); process.exit(2);
  }
  if (staged !== null && variantSkill === null && ROW_FILES.some(file => lstatOrNull(join(vdir, file))?.size > 0)) {
    eprint(`${args.variant} holds rows but no SKILL.md, so whether they ran the skill, and which text, is not known: run this text as another --variant, or put theirs there first`);
    process.exit(2);
  }
  if (variantSkill !== null && variantSkill !== staged && args.agents.includes(engine)) {
    eprint(`${args.variant}/SKILL.md is not the text this pass stages: run that text as another --variant`);
    process.exit(2);
  }
  mkdirNoFollow(join(vdir, 'traces'));
  checkHarness(statePath, st, args.approveHarness);
  // dial skill eval: every Claude arm of a task in parts runs the Stop answer CLI 0.7.21 ships (design 5.3), so a text's hooks
  // are the flow's v11's, byte for byte. A stand-in runs no hook. A climb flow's v11 is a candidate, and its hooks are held
  // to the climb's own below, the shipped SessionStart line and Stop answer (climbFlows.spec.ts); a climb flow with none
  // would run its parts with no Stop answer at all.
  if (args.mode && !codex && st.climb && !st.climb.hooks && args.agents.includes('claude')) {
    eprint("a Claude climb flow's --mode pass needs climb.hooks"); process.exit(2);
  }
  if (args.mode && !codex && !st.climb && args.agents.includes('claude'))
    for (const file of ['hooks.json', 'harness-answers.json']) {
      const [given, shipped] = [join(vdir, file), join(args.flow, 'v11', file)].map(bytesIfPresent);
      if (given === null || shipped === null || !given.equals(shipped)) {
        eprint(`${args.variant}/${file} is not the flow's v11/${file}: under --mode every Claude text runs the Stop answer CLI 0.7.21 ships`);
        process.exit(2);
      }
    }
  const text = st.climb ? variantSkill ?? undefined : undefined;
  // dial skill eval: in a climb flow, a candidate whose folder holds hook files runs them, for its own Stop text and
  // reminder. One file alone is refused there: the climb's would run while the candidate's answers name others.
  const own = st.climb?.hooks && ['hooks.json', 'harness-answers.json'].some(name => lexists(join(vdir, name)));
  const hooks = own ? candidateHooks(vdir, resolve(st.climb.hooks), st) : variantHooks(st.climb?.hooks ? resolve(st.climb.hooks) : vdir, st);
  const ctx = { ...args, state: st, ...hooks, codex, text }; // dial skill eval: read once, after the gate
  // dial skill eval: a climb's hooks folder holds both files, or every case of the climb would run without its hooks.
  if (st.climb?.hooks && (ctx.hooks === undefined || ctx.answers === undefined)) {
    eprint(`${st.climb.hooks} must hold hooks.json and harness-answers.json`); process.exit(2);
  }
  if (staged !== null && variantSkill === null) writeFileNoFollow(join(vdir, 'SKILL.md'), staged);
  // dial skill eval: the cap is on the flow's total, so the guard starts from what every pass before this one spent. In a
  // climb flow the cap is this pass's, so the guard starts at zero.
  ctx.guard = new SpendGuard(args.spendCapUsd, ctx.state.climb ? 0 : flowSpend(args.flow, codex));
  // dial skill eval: a lead's workers run first, with the dial off and none of the text's hooks, into the folder every
  // text's lead reads; then the lead, on their answers.
  const passes = args.mode === 'lead'
    ? [{ variant: WORKERS_FOLDER, role: 'worker', skill: false, hooks: undefined, answers: undefined }, { role: 'lead' }]
    : [{ role: args.mode }];
  let failed = 0;
  for (const one of passes) failed += await pass({ ...ctx, ...one });
  process.exit(failed ? 1 : 0);
}

// A hard crash (power loss, ENOSPC) can leave a torn final line with no
// trailing newline; the next append would merge two rows into one permanently
// unparseable line. Isolate any fragment before appending anything.
function endTornLines(paths) {
  for (const p of paths) {
    const tail = readIfPresent(p);
    if (tail && !tail.endsWith('\n')) appendFileNoFollow(p, '\n');
  }
}

/** How a long pass ends, by its exit code: why, and what the person who runs it does next (the plan's table). */
const LONG_ENDS = {
  0: ['all is run', 'flow-rows.ts scrub, then summarize.ts read-long; report a session that was lost'],
  1: ['some steps failed, their errors above', 'run the same command, once; if steps fail again, stop and report'],
  2: ['refused', 'stop and report'],
  3: ["the account's limit is reached", 'wait for the reset, then run the same command, on the same Mac, clone and profile; do not switch accounts'],
  4: ['the cap leaves no room for another step', 'stop and report'],
  5: ['Claude Code changed since its probe', 'run the same command'],
};

/**
 * dial skill eval: a pass of long cases (docs/plans/2026-12-19-dial-long-sessions-plan.md, Task 7), which ends the runner
 * with pass()'s own exits, in its order. All a pass goes by is on disk, in the rows and the copies, and is read again each
 * time a case is taken up: so the same command goes on after any stop. The modules are loaded here, as no other flow's sha
 * covers them.
 */
async function longPass(ctx, cases) {
  const { FIRST_ENDINGS, runLong, stepsLeft } = await import('./lib/longRun.ts');
  const { POINTS } = await import('./lib/longKeep.ts');
  const { variant } = ctx;
  const vdir = join(ctx.flow, variant);
  const pathOf = file => join(vdir, file);
  endTornLines(ROW_FILES.map(pathOf));
  ctx.guard = new SpendGuard(ctx.spendCapUsd, variantSpend(ctx.flow, variant));
  const idOf = c => pathSafeId(c.id);
  const usd = n => `$${n.toFixed(2)}`;
  const counted = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

  let ok = 0, tries = 0, failed = 0, capped = false, broken = false;
  // The cases with a step in flight, each of which holds a reserve.
  const inFlight = new Set();
  const isOver = () => Boolean(ctx.stop || ctx.unlisted) || capped || broken;
  const depsOf = (c, onHeld) => ({
    agent: c.meta.agent, cfg: { ...AGENT_CONFIG, maxTurns: ctx.maxTurns, timeoutMs: ctx.timeoutS * 1000 },
    stageOptions: { skill: ctx.skill, dial: ctx.dial, condition: c.meta.condition, hooks: ctx.hooks, answers: ctx.answers, text: ctx.text },
    points: ctx.points ?? POINTS, reps: ctx.reps, endings: (ctx.endings ?? FIRST_ENDINGS).filter(ending => endingOf(c.scenario.long, ending) !== null), meta: c.meta, harnessSha: ctx.state.harness_sha ?? null,
    probe: ctx.probes?.get(c.meta.condition), keptDir: join(vdir, '.kept', idOf(c)),
    done: new Set(rowsIn(pathOf('results.jsonl')).map(row => `${row?.prompt_id}\0${row?.rep}`)),
    history: rowsIn(pathOf('history.jsonl')).filter(row => row?.prompt_id === idOf(c)),
    append(file, row) {
      appendFileNoFollow(pathOf(file), JSON.stringify(row) + '\n');
      if (file === 'errors.jsonl') eprint(`  [${variant}] ${row.prompt_id} ${row.n} FAILED: ${row.failure_class}: ${row.error}`);
    },
    // A step is paid for whether or not its trace can be kept: an error here would have it run again.
    trace(file, value) {
      try { writeFileNoFollow(join(vdir, 'traces', file), JSON.stringify(value, null, 2)); } catch (e) { eprint(`  [${variant}] ${file}: not written: ${e?.message}`); }
    },
    mayStart() {
      if (ctx.guard.mayStart(inFlight.size)) { inFlight.add(c); return true; }
      if (!ctx.guard.mayStart(0)) capped = true;
      onHeld?.();
      return false;
    },
    spent(row, reserved) {
      ctx.guard.add(row);
      if (!reserved) return;
      inFlight.delete(c);
      if (row.failure_class) tries++; else ok++;
    },
    stop(why) { if (why === 'account_limited') ctx.stop = true; else ctx.unlisted = true; },
    stopped: isOver,
  });
  const leftOf = c => stepsLeft(idOf(c), depsOf(c)).length;

  ctx.closing = (code, line) => {
    const left = cases.map(c => { try { return leftOf(c); } catch { return null; } });
    const lost = rowsIn(pathOf('history.jsonl')).filter(row => row?.lost && cases.some(c => idOf(c) === row.prompt_id)).length;
    const open = left.filter(n => n > 0);
    const refused = left.filter(n => n === null).length;
    const [why, next] = LONG_ENDS[code];
    for (const one of [
      `this pass · ${counted(ok, 'step')} done, ${counted(tries, 'try', 'tries')} failed`,
      `sessions · ${left.filter(n => n === 0).length} of ${cases.length} finished${lost ? `, ${lost} of them lost: a card it still needed was not there` : ''}`
        + (open.length ? `, ${counted(open.reduce((a, b) => a + b), 'step')} left in ${open.length}` : '') + (refused ? `, ${refused} refused` : ''),
      `spent · ${usd(variantSpend(ctx.flow, variant))} of ${usd(ctx.spendCapUsd)}, by every pass of ${variant}`,
      `exit ${code} · ${code === 2 ? line : why}`,
      `next · ${next}`,
    ]) eprint(`[${variant}] ${one}`);
  };

  // One that would pay for its history again, or whose copies are refused, stops all before anything is paid for.
  const eachCase = async of => {
    for (const c of cases) {
      try { await of(c); } catch (e) {
        const why = String(e?.message || e);
        endPass(ctx, 2, why.startsWith(idOf(c)) ? why : `${idOf(c)}: ${why}`);
      }
    }
  };
  const steps = new Map();
  await eachCase(c => steps.set(c, leftOf(c)));
  const queue = cases.filter(c => steps.get(c) > 0);
  eprint(`[${variant}] ${queue.length} of ${counted(cases.length, 'long session')} to run, ${counted([...steps.values()].reduce((a, b) => a + b, 0), 'step')} `
    + `(a turn, the compaction or an ending), ${usd(ctx.guard.spentUsd)} of ${usd(ctx.spendCapUsd)} spent`);
  // What a process that ended left to do, with no step begun: the row of a turn that is in its copy alone, which the cap must
  // count before a probe is paid for, and the copies of a case that is done.
  await eachCase(c => runLong(c.scenario, idOf(c), { ...depsOf(c), probe: { skills: [], claude_version: null }, stopped: () => true }));
  ctx.probes = await probeConditions(ctx, queue.map(c => ({ c })), pathOf('probes.jsonl'));

  // Killed in a step, its spend is in no row: it is charged a reserve, as a run that was cut is. The copies stay.
  process.on('exit', () => {
    for (const c of inFlight) if (c.meta.agent === 'claude') {
      try {
        appendFileNoFollow(pathOf('errors.jsonl'), JSON.stringify({ prompt_id: idOf(c), failure_class: 'runner_ended', error: 'the runner ended while a step ran',
          model: AGENT_CONFIG.claudeModel, cut_usd: cutUsd({ cut: true }) }) + '\n');
      } catch (e) { eprint(`${idOf(c)}: its row was not written: ${e?.message}`); }
    }
  });
  async function worker() {
    while (!isOver() && queue.length > 0) {
      const c = queue.shift();
      let held = false;
      try {
        const out = await runLong(c.scenario, idOf(c), depsOf(c, () => { held = true; }));
        // Its next step does not fit beside those in flight. What was spent only grows, so this worker leaves the pass to
        // theirs, which take the case up where it is.
        if (held) { queue.push(c); return; }
        failed += out.failed;
      } catch (e) {
        // A row or a copy that cannot be written or removed: what comes after could be paid for and not counted.
        broken = true;
        eprint(`  [${variant}] ${idOf(c)} stopped the pass: ${e?.message || e}`);
      }
    }
  }
  const t0 = Date.now();
  setInterval(() => {
    const line = `[${variant}] ${ok} steps done, ${tries} tries failed, ${usd(ctx.guard.spentUsd)} of ${usd(ctx.spendCapUsd)} spent, ${Math.round((Date.now() - t0) / 1000)}s elapsed`;
    eprint(line);
    try { writeFileNoFollow(pathOf('progress.txt'), line + '\n'); } catch {}
  }, 30_000);
  workersStarted = true;
  await Promise.all(Array.from({ length: ctx.concurrency }, worker));
  endPass(ctx, ctx.stop ? 3 : capped ? 4 : ctx.unlisted ? 5 : failed || broken ? 1 : 0);
}

/** One pass over its cases into its variant's folder, resumed; it gives how many failed, and exits on what stops it. */
async function pass(ctx) {
  const { codex } = ctx;
  const vdir = join(ctx.flow, ctx.variant);
  mkdirNoFollow(join(vdir, 'traces'));

  // Resume: which (id, rep) pairs already have a row?
  const resultsPath = join(vdir, 'results.jsonl');
  const done = new Set();
  for (const ln of (readIfPresent(resultsPath) ?? '').split('\n')) {
    if (!ln.trim()) continue;
    try { const r = JSON.parse(ln); done.add(`${r.prompt_id}\0${r.rep}`); } catch {}
  }
  // Rows key on the path-safe id (see pathSafeId), so resume must too.
  const errorsPath = join(vdir, 'errors.jsonl');
  const probesPath = join(vdir, 'probes.jsonl');
  const execsPath = join(vdir, 'execs.jsonl');
  // dial skill eval: what a pass on Codex leaves alone is more than what has a row, and a runner may have died in a case.
  const died = codex ? beginCodex(ctx, done, { resultsPath, errorsPath, execsPath }) : [];

  const cases = await loadCases(ctx); // dial skill eval: the cases follow --agents, --split and --cases
  // Validate the id space before spending anything: duplicate path-safe ids - 
  // including case-insensitive twins, which macOS/Windows filesystems collapse - 
  // would silently overwrite traces and frozen refs; and a _state.json split id
  // that matches no case would silently shrink the scored denominator.
  const seen = new Map();
  for (const c of cases) {
    const k = pathSafeId(c.id).toLowerCase();
    if (seen.has(k)) {
      eprint(`duplicate case id after sanitization: '${c.id}' collides with '${seen.get(k)}'`);
      process.exit(2);
    }
    seen.set(k, c.id);
  }
  // dial skill eval: a split id names a case in every condition; a part's, its task.
  const safeIds = new Set(cases.map(c => splitIdOf(pathSafeId(c.meta.task ? runId(c.meta.task, c.meta.agent, c.meta.condition) : c.id))));
  for (const k of ['train_ids', 'val_ids', 'test_ids'])
    if (ctx.state[k] != null && !Array.isArray(ctx.state[k])) { eprint(`_state.json ${k} must be a list of ids`); process.exit(2); }
  for (const sid of [...(ctx.state.train_ids ?? []), ...(ctx.state.val_ids ?? []), ...(ctx.state.test_ids ?? [])]) {
    const s = String(sid); // the adapter joins with String() on both sides - numeric ids are fine
    if (safeIds.has(s)) continue; // matches a loaded case - definitionally valid
    if (s !== pathSafeId(s)) {
      // Can never match a row: rows key on path-safe ids. This is the silent
      // shrunken-denominator bug - fail before anything is spent.
      eprint(`_state.json split id '${s}' is not a path-safe id - record split ids exactly as results.jsonl's prompt_id, without its condition`);
      process.exit(2);
    }
    // Well-formed but absent is legitimate (a trimmed top-K subset run) - note it, don't fail.
    eprint(`note: split id '${s}' matches no loaded case (expected for a trimmed subset run)`);
  }
  if (ctx.long) return longPass(ctx, cases); // dial skill eval
  const refDir = join(ctx.flow, 'baseline', 'ref');
  const tasks = [], unanswered = [];
  // dial skill eval: a lead's rep already told of as unanswered, by its error row.
  const told = new Set(rowsIn(errorsPath).filter(row => row?.failure_class === 'worker_unanswered').map(row => `${row.prompt_id}\0${row.rep}`));
  for (const c of cases) for (let rep = 0; rep < ctx.reps; rep++) {
    if (done.has(`${pathSafeId(c.id)}\0${rep}`)) continue;
    // dial skill eval: a lead runs on its workers' answers of the same rep, so it waits for all of them.
    const workers = ctx.role === 'lead' ? answersOf(ctx, c, rep) : undefined;
    if (workers === null) {
      eprint(`  [${ctx.variant}] ${c.id} rep${rep}: a worker has no answer; not run`);
      if (!told.has(`${pathSafeId(c.id)}\0${rep}`)) unanswered.push({ id: pathSafeId(c.id), rep });
      continue;
    }
    tasks.push({ c, rep, workers });
  }
  eprint(`[${ctx.variant}] ${tasks.length} of ${cases.length * ctx.reps} (id,rep) to run`);

  let i = 0, ok = 0, fail = 0;
  endTornLines([resultsPath, errorsPath, probesPath, execsPath]);
  for (const { id, rep } of died) // dial skill eval
    appendFileNoFollow(errorsPath, JSON.stringify({ prompt_id: id, rep, failure_class: 'runner_died', error: 'the runner ended while the case ran',
      model: AGENT_CONFIG.codexModel, ...codex.mark }) + '\n');
  // dial skill eval: a skipped lead is an invalid task row (design 5.3), its spend its workers'; with no row the summary
  // would drop it and the invalid count would read low. It has one, however often it is rerun. A rerun runs it once its
  // workers answer, as any failed case: on Codex, only under --rerun-failed.
  for (const { id, rep } of unanswered)
    appendFileNoFollow(errorsPath, JSON.stringify({ prompt_id: id, rep, failure_class: 'worker_unanswered', error: 'a worker has no answer',
      model: null, ...codex?.mark }) + '\n');
  if (codex) await probeOnCodex(ctx, tasks, probesPath); // dial skill eval
  else ctx.probes = await probeConditions(ctx, tasks, probesPath); // dial skill eval
  let inFlight = 0, capped = false;
  async function worker() {
    // dial skill eval: after an account limit (runCase sets ctx.stop) every new case would fail the same way; after an
    // unlisted run, Claude Code changed since its probe and every new case would be unlisted too, until a rerun probes. On
    // Codex a login's week past its bound starts no case: the one that ran ends as ever, its second turn too.
    while (i < tasks.length && !ctx.stop && !ctx.unlisted && !capped && !codex?.stop && !codex?.full) {
      // dial skill eval: a case's reserve is taken before its first await, so cases started together can never carry
      // the total past the cap. A worker whose case does not fit beside those in flight leaves the pass to their
      // workers; once one does not fit alone, the cap is reached, none starts, and a rerun resumes. A case on Codex has a
      // reserve of its own, and starts only when its turns fit under the exec cap too, or a run once more in the room beyond it.
      const reserve = codex ? reserveOf(tasks[i].c) : undefined;
      if (!ctx.guard.mayStart(inFlight, reserve)) { if (!ctx.guard.mayStart(0, reserve)) capped = true; break; }
      if (codex && !codex.ledger.mayStart(turnsOf(tasks[i].c), tasks[i].retry)) { codex.capped = true; break; }
      inFlight++;
      const { c, rep, workers, retry } = tasks[i++];
      const safeId = pathSafeId(c.id);
      const t0 = Date.now();
      let lastRun = null;    // survives into the catch - billed spend on a failed attempt
      let rowWritten = false; // set once the results row lands - the attempt is scored
      const deadline = ctx.timeoutS > 0 ? t0 + ctx.timeoutS * 1000 : Infinity;
      // dial skill eval: every agent attempt ends by here, so none outlives its case or holds the judge's share.
      const agentDeadline = ctx.timeoutS > 0 ? t0 + agentTimeoutMs(ctx.timeoutS, judgeCallsOf(c)) : Infinity;
      let counted = 0; // dial skill eval: the dollars of this case the guard already holds
      let cut = 0; // dial skill eval: what its attempts cut before their result event are charged beyond their usage
      const appRetry = { count: 0 }, judgeRetry = { count: 0 };
      // dial skill eval: a signal writes it too, where a Codex with a login is left running.
      const errorRowOf = e => ({
        prompt_id: safeId, rep,
        ...(safeId !== String(c.id) ? { original_id: String(c.id) } : {}),
        failure_class: e?.failure_class ?? 'error',
        error: String(e?.message || e),
        retries: appRetry.count, judge_retries: judgeRetry.count,
        // Billed-but-failed spend stays countable: when the app call completed
        // before the failure (e.g. a served-model mismatch, a judge-stage
        // ceiling), carry its identity and usage on the error row.
        // dial skill eval: a run that failed itself carries its own (lib/agents.ts).
        model: e?.model ?? lastRun?.model, usage: e?.usage ?? lastRun?.usage, ...(cut ? { cut_usd: cut } : {}),
        judge_model: e?.judge_model ?? lastRun?.judge_model,
        judge_usage: e?.judge_usage ?? lastRun?.judge_usage,
        // dial skill eval: a grading may judge a line a ring turn 1 showed, so the climb's ledger counts its calls by them.
        ...(lastRun ? { rings: perfFrom(lastRun).rings } : {}),
        latency_s: (Date.now() - t0) / 1000,
        ...(codex ? { latency_s: (Date.now() - t0 - codex.waitedMs) / 1000, model: AGENT_CONFIG.codexModel, reason: e?.reason, served: e?.served, beside: e?.beside ?? lastRun?.beside, ...codex.mark, ...(codex.started ? {} : { unstarted: true }) } : {}), // dial skill eval
      });
      if (codex) codex.fails = e => appendFileNoFollow(errorsPath, JSON.stringify(errorRowOf(e)) + '\n');
      try {
        // One ceiling over the whole case - app call, identity check, and grading - 
        // so a hung judge stream can't hold the slot either.
        const { run, g, latency_s } = await withTimeout((async () => {
          let tAttempt = t0;
          // dial skill eval: a failed agent run was billed too (lib/agents.ts): the guard adds it as it happens, and a
          // transient one is retried only while the guard lets the case start again. Its spend goes to the run that
          // scores, or to the error row, as a retried grading attempt's does (gradeCase).
          let appSpent;
          const run = await withBackoff(() => {
            tAttempt = Date.now();
            // 0 leaves the agent unbounded, so a share already spent gives it 1 ms.
            const timeoutMs = agentDeadline === Infinity ? 0 : Math.max(1, agentDeadline - tAttempt);
            return (codex ? runCodexCase(c, rep, ctx, timeoutMs, workers, retry) : runCase(c, ctx, timeoutMs, workers)).catch(e => {
              const cutAttempt = cutUsd(e ?? {});
              counted += ctx.guard.add({ model: e?.model, usage: e?.usage, cut_usd: cutAttempt });
              cut += cutAttempt;
              appSpent = addUsage(appSpent, e?.usage);
              throw Object.assign(e, { usage: appSpent });
            });
          // A Codex run is never tried again: each is one the login's quota pays for.
          }, appRetry, agentDeadline, codex ? 1 : 5, () => ctx.guard.mayStart(inFlight - 1));
          cut += cutUsd(run);
          run.usage = addUsage(appSpent, run.usage);
          lastRun = run;
          // latency_s = the final app attempt only; backoff sleeps, failed
          // attempts, and judge time are excluded (retry counts are in meta).
          // dial skill eval: what a Codex run waited for another to end is none of its own.
          const latency_s = (Date.now() - tAttempt - (codex ? codex.waitedMs : 0)) / 1000;
          // Serving identity: fail loudly when the response was served by a model
          // other than the one requested. Accept exact match or a documented
          // alias->snapshot resolution - 'foo-latest'/'foo-0'/'foo' served as
          // 'foo-20250101', 'foo@20250101', or 'foo-2025-01-01'. Anything else - 
          // another snapshot of the requested pin, a sibling model, or the bare
          // base id ('foo-latest' served as 'foo', an unversioned echo that can
          // hide snapshot drift across rounds) - fails the attempt. Non-Anthropic
          // id schemes (e.g. Bedrock's 'anthropic.claude-...-v1:0') need their own
          // rule here.
          if (ctx.model && run.model && run.model !== ctx.model) {
            const base = ctx.model.replace(/-latest$|-0$/, '');
            const rest = String(run.model).startsWith(base)
              ? String(run.model).slice(base.length) : null;
            if (!(rest != null && /^[-@](\d{8}|\d{4}-\d{2}-\d{2})$/.test(rest))) {
              const e = new Error(`served model ${run.model} != requested ${ctx.model}`);
              e.failure_class = 'serving_substitution';
              throw e;
            }
          }
          // Frozen pairwise reference (never regenerated): baseline/ref/<id>.*
          let ref = null;
          if (ctx.variant !== 'baseline') {
            const p = join(refDir, safeId);
            // A planted symlink throws (ELOOP) rather than feeding the judge
            // its target; the case then fails loudly instead of leaking.
            for (const ext of REF_EXTS) {
              try { ref = readFileNoFollow(p + ext); break; }
              catch (e) { if (e?.code !== 'ENOENT') throw e; }
            }
          }
          // dial skill eval: a case on Codex may have waited for another to end, so its judge's share begins once it is asked.
          const judgeBy = codex && ctx.timeoutS > 0 ? Date.now() + ctx.timeoutS * 1000 - agentTimeoutMs(ctx.timeoutS, judgeCallsOf(c)) : deadline;
          // dial skill eval: what a judge's failed calls cost is in no row yet. On Claude they are held by the case's own reserve.
          const g = await withBackoff(() => gradeCase(c, run, ref, ctx), judgeRetry, judgeBy, JUDGE_TRIES,
            () => !codex || ctx.guard.mayStart(0, reserveOf(c) + guardCost({ judge_model: JUDGE_MODEL, judge_usage: run.judge_usage })));
          return { run, g, latency_s };
        // dial skill eval: a case on Codex that was let go of here would still be in the home when the next one is staged
        // in it. All it does is bounded by itself.
        })(), codex ? 0 : ctx.timeoutS, `${c.id} rep${rep}`);
        // dial skill eval: Claude Code may update itself mid-pass, so a claude row names the version its own run started
        // with; a stand-in's keeps the pass's. A Codex row names the version its own rollout says.
        const meta = run.init?.claude_version ? { ...c.meta, claude_version: run.init.claude_version }
          : run.codex_version ? { ...c.meta, codex_version: run.codex_version } : c.meta;
        const row = {
          prompt_id: safeId, rep, prompt: c.prompt ?? c.input ?? c.id,
          tags: c.tags, attachments: c.attachments,
          meta: safeId !== String(c.id) || appRetry.count || judgeRetry.count
            ? { ...(meta ?? {}),
                ...(safeId !== String(c.id) ? { original_id: String(c.id) } : {}),
                ...(appRetry.count ? { retries: appRetry.count } : {}),
                ...(judgeRetry.count ? { judge_retries: judgeRetry.count } : {}) }
            : meta,
          model: run.model, usage: run.usage, ...(cut ? { cut_usd: cut } : {}), stop_reason: run.stop_reason,
          // The report keys on `status`, not stop_reason: a clipped answer is
          // counted and shown but kept out of the means. runCase may set
          // run.status to override the max_tokens rule.
          status: run.status ?? (run.stop_reason === 'max_tokens' ? 'truncated' : 'ok'),
          judge_model: g.judge_model ?? run.judge_model,
          judge_usage: g.judge_usage ?? run.judge_usage,
          latency_s, ...perfFrom(run),
          // dial skill eval: the name a regrade grades its load by; dial's rows name none, so every past row stays as it is.
          ...(run.skillName && run.skillName !== DIAL_NAME ? { skill_name: run.skillName } : {}),
          grade: g.grade, explanation: g.explanation,
          ...(codex ? codexRow(run, g, codex) : {}), // dial skill eval
        };
        // dial skill eval: what its lead's `harness show` prints, kept beside its trace, and before its row, so no worker is done
        // without it; one that did not run clean has none.
        if (ctx.role === 'worker' && row.status === 'ok')
          writeFileNoFollow(join(vdir, 'traces', answerFile(safeId, rep)), run.clean(run.answer));
        appendFileNoFollow(resultsPath, JSON.stringify(row) + '\n');
        rowWritten = true; // past this point the attempt is scored - a later throw (trace write, ref freeze) must not also append an error row
        ctx.guard.add(row, counted); // dial skill eval
        if (row.status === 'unlisted') ctx.unlisted = true; // dial skill eval
        if (run.transcript)
          writeFileNoFollow(join(vdir, 'traces', `${safeId}_rep${rep}.json`),
            JSON.stringify(run.transcript, null, 2));
        // dial skill eval: the answer and the harness calls the run was graded on, which go with its staging, so a change to
        // how a lead's words are read can grade them again (flow-rows.ts regrade-reader) without running the agent again.
        // A worker's answer is kept before its row.
        if (ctx.role !== 'worker')
          writeFileNoFollow(join(vdir, 'traces', answerFile(safeId, rep)), run.clean(run.answer));
        if (run.rings)
          writeFileNoFollow(join(vdir, 'traces', `${safeId}_rep${rep}.calls.json`),
            JSON.stringify(run.rings, (_, value) => typeof value === 'string' ? run.clean(value) : value, 2));
        // For pairwise: on the baseline run, freeze the reference output once.
        if (ctx.variant === 'baseline' && run.output != null
            && !REF_EXTS.some(ext => lexists(join(refDir, safeId) + ext))) {
          mkdirNoFollow(refDir);
          writeFileNoFollow(join(refDir, safeId),
            typeof run.output === 'string' ? run.output : JSON.stringify(run.output));
        }
        ok++;
      } catch (e) {
        if (rowWritten) {
          fail++;
          // The attempt scored; only a post-row write (trace, ref) failed. An error
          // row here would double-count the billed usage under the budget rule.
          eprint(`  [${ctx.variant}] ${c.id} rep${rep} scored, but a post-row write failed: ${e?.message || e}`);
          continue;
        }
        // Failed attempts are data too - but they must not occupy the (case, rep)
        // slot in results.jsonl, or resume would never re-run them.
        const errorRow = errorRowOf(e);
        appendFileNoFollow(errorsPath, JSON.stringify(errorRow) + '\n');
        ctx.guard.add(errorRow, counted); // dial skill eval
        // dial skill eval: a rejected login runs its case once more, next, under the spend cap and in the room beyond the exec cap
        // (runCodexCase). A pass on Codex has one worker (--concurrency 1), so the task taken last is the one before i.
        if (e?.again) {
          eprint(`  [${ctx.variant}] ${c.id} rep${rep}: ${e.message} · runs again`);
          tasks[--i] = { c, rep, workers, retry: true };
          continue;
        }
        fail++;
        eprint(`  [${ctx.variant}] ${c.id} rep${rep} FAILED: ${e?.message || e}`);
      } finally {
        inFlight--; // dial skill eval: a reserve is released only once its spend is added
      }
    }
  }
  // One progress line every 30s (and to <vdir>/progress.txt) so "how far along
  // is it?" is answerable from the background shell's output or one file read,
  // without the orchestrator parsing results.jsonl mid-write. ETA is a plain
  // rate extrapolation from this pass.
  const t0 = Date.now();
  const progress = () => {
    const done = ok + fail, total = tasks.length;
    const el = (Date.now() - t0) / 1000;
    const eta = done ? Math.round((el / done) * (total - done)) : null;
    const line = `[${ctx.variant}] ${done}/${total} done (${ok} ok, ${fail} failed), `
      + `${Math.round(el)}s elapsed` + (eta != null ? `, ~${eta}s left` : '');
    eprint(line);
    try { writeFileNoFollow(join(vdir, 'progress.txt'), line + '\n'); } catch {}
  };
  const tick = setInterval(progress, 30_000);
  workersStarted = true;
  await Promise.all(Array.from({ length: Math.max(1, ctx.concurrency) }, worker));
  clearInterval(tick); progress();
  if (codex?.stop) { sayStop(ctx); process.exit(codex.stop.exit); } // dial skill eval
  if (ctx.stop) { eprint(ACCOUNT_LIMIT); process.exit(3); } // dial skill eval
  if (codex?.full) { eprint(codex.full); process.exit(7); } // dial skill eval
  if (capped) { eprint(spendCapLine(ctx)); process.exit(4); } // dial skill eval
  if (codex?.capped) { eprint(execCapLine(ctx)); process.exit(4); } // dial skill eval
  if (codex?.unlisted) { eprint(`unlisted · ${codex.unlisted}: pass stopped`); process.exit(5); } // dial skill eval
  if (ctx.unlisted) { eprint('Claude Code changed mid-pass · rerun to probe again'); process.exit(5); } // dial skill eval
  eprint(`[${ctx.variant}] done - ${ok} ok, ${fail} failed -> ${resultsPath}`);
  return fail;
}

// Anything main() throws prints as one sanitized line, not a raw stack. Before
// the workers start it is a refusal (a planted link at _state.json or
// results.jsonl, an lstat that fails, an error from loadCases) and exits 2 like
// the preflight refusals. After they start, only a failed errors.jsonl append
// gets here; rows may already be on disk, so say that and exit 1.
let workersStarted = false;
main().catch(e => {
  // dial skill eval: the door's own words name a folder only where a person is to look at it.
  const m = e instanceof Refused ? e.message : printed(String(e?.message || e));
  if (workersStarted) { eprint('stopped mid-run (rows already written are kept; re-run to resume): ' + m); process.exit(1); }
  eprint(m.startsWith('refusing to ') ? m : 'refusing to run: ' + m);
  process.exit(e instanceof Refused ? e.exit : 2); // dial skill eval: the door's no has a code of its own
});
