#!/usr/bin/env node
// The climb on the 98 read cases, one flow per engine (lib/climbFlows.ts).
//
//   cd cli && npx tsx evals/dial-skill/climb.mjs init
//   cd cli && npx tsx evals/dial-skill/climb.mjs run --flow evals/dial-skill/flow-climb [--approve-harness]
//     Codex adds --codex-home DIR --codex-auth FILE [--codex-ignore-pid PID]...
//   cd cli && npx tsx evals/dial-skill/climb.mjs stage --flow evals/dial-skill/flow-climb --test-flow <test flow>
//   cd cli && npx tsx evals/dial-skill/climb.mjs rings --flow evals/dial-skill/flow-climb
//
// init writes each climb flow's _state.json when absent, Claude's val flow's copy of the climb's hooks (the runner opens
// no file outside a flow's folder), and each flow's narrative.md and metrics.md. A present state whose generated part
// differs, or a hooks copy that differs, is left as it is: init exits 2 naming the keys or files, so a person decides.
//
// run drives the flow's rounds (lib/climbRound.ts) through the runner, one chunk at a time, until the climb stops or
// waits for the judge audit; it prints why and exits 0. A refusal, its own or the runner's, exits 2. A signal ends the
// pass that runs, releases the lock and exits 128 plus the signal's number. The flow's climb.window ('any', or 'night')
// says when passes run, and climb.resume_hours (at least 1) how long it waits after an account limit.
//
// stage copies a stopped climb's best into the test flow's folder of the same name, for the final check: its SKILL.md, and a
// Claude best's hooks.json and harness-answers.json with it. A folder already there with the same files is left as it is;
// a refusal exits 2.
//
// rings prints each variant's ring split over the train need cases' rep-0 rows (lib/climbRings.ts, Decision 16): the
// grade's needless as turn-1 extra and other turn-2 rings, and the rings the grade spares; the rows it cannot read and
// those whose needless rings differ from their grade's needless; and the no-need rows' needless. It
// reads saved rows, calls and traces only: no lock, no judge, nothing written, so it may run beside a pass. A flow
// that is no climb flow exits 2.

import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { AGENT_CONFIG, profileFault, sessionEnv } from './lib/agents.ts';
import { auditStands, ENGINE_NAMES } from './lib/audit.ts';
import { realClock } from './lib/climbClock.ts';
import { climbSettings, climbStates, hooksDrift, initFlow, readState, stageBest, stateDrift } from './lib/climbFlows.ts';
import { climbFiles, holdRunLock } from './lib/climbLedger.ts';
import { passArgs } from './lib/climbPlan.ts';
import { propose } from './lib/climbPropose.ts';
import { EXTRA_MARGIN, ringCounts, trainIdsOf } from './lib/climbRings.ts';
import { climb, REFUSED } from './lib/climbRound.ts';
import { rowsOf, variantsOf } from './lib/climbRows.ts';
import { caseId, loadScenarios, splitIdOf } from './lib/scenarios.ts';

const USAGE = [
  'usage: cd cli && npx tsx evals/dial-skill/climb.mjs init',
  '       cd cli && npx tsx evals/dial-skill/climb.mjs run --flow <climb flow> [--approve-harness]',
  '              [--codex-home DIR --codex-auth FILE [--codex-ignore-pid PID]...]',
  '       cd cli && npx tsx evals/dial-skill/climb.mjs stage --flow <climb flow> --test-flow <test flow>',
  '       cd cli && npx tsx evals/dial-skill/climb.mjs rings --flow <climb flow>',
].join('\n');

const evalDir = import.meta.dirname;
const cliDir = join(evalDir, '..', '..');
/** The runner's pass now running, if one is. */
let pass = null;

function refuse(message) {
  if (message) console.error(`climb: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'init' && !rest.length) init();
else if (command === 'run') await run(rest);
else if (command === 'stage') stage(rest);
else if (command === 'rings') rings(rest);
else refuse();

function init() {
  let exit = 0;
  try {
    for (const [flow, state] of Object.entries(climbStates(evalDir, loadScenarios()))) {
      const keys = initFlow(evalDir, flow, state);
      if (!keys.length) continue;
      console.error(`climb init: ${flow} differs from what init generates in ${keys.join(', ')}`);
      exit = 2;
    }
  } catch (error) {
    console.error(`climb init: ${error.message}`);
    exit = 2;
  }
  process.exit(exit);
}

function stage(args) {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { flow: { type: 'string' }, 'test-flow': { type: 'string' } } }));
  } catch (error) {
    refuse(error.message);
  }
  if (!values.flow || !values['test-flow']) refuse('--flow and --test-flow are required');
  // Named from cli/, as run takes its flow.
  const fromCli = (path) => relative(cliDir, resolve(cliDir, path));
  const flow = fromCli(values.flow);
  const testFlow = fromCli(values['test-flow']);
  let staged;
  try {
    // The test set is read once, for the final text only (design 5.1): a best staged before the climb stopped may not be it.
    if (!readState(join(cliDir, flow)).climb?.stopped) refuse(`${flow}: the climb has not stopped; the test set is read only after it stops.`);
    staged = stageBest(cliDir, flow, testFlow);
  } catch (error) {
    refuse(error.message);
  }
  const folder = join(testFlow, staged.variant);
  console.log(staged.staged ? `${folder}: staged ${staged.files.join(', ')}` : `${folder} already holds the climb's best`);
}

function rings(args) {
  let values;
  try {
    ({ values } = parseArgs({ args, options: { flow: { type: 'string' } } }));
  } catch (error) {
    refuse(error.message);
  }
  if (!values.flow) refuse('--flow is required');
  const outer = resolve(cliDir, values.flow);
  const name = relative(evalDir, outer).split(sep).join('/');
  let state;
  try {
    state = readState(outer);
  } catch (error) {
    refuse(`${name}: ${error.message}`);
  }
  // A val flow has no train rows: the bound reads the outer flow's.
  if (!state.climb?.val) refuse(`${name} is no climb flow: its _state.json has no climb.val`);
  const engine = state.engine === 'codex' ? 'codex' : 'claude';
  const scenarios = loadScenarios();
  const byId = new Map(scenarios.map((s) => [caseId(s.id, engine), s]));
  // The same train need ids the round driver's bound reads (lib/climbRound.ts).
  const needIds = trainIdsOf(state.train_ids ?? [], scenarios, 'need');
  const noNeedIds = trainIdsOf(state.train_ids ?? [], scenarios, 'no-need');
  try {
    for (const variant of variantsOf(outer)) {
      const { results } = rowsOf(outer, variant);
      const c = ringCounts(join(outer, variant), results, needIds, (id) => byId.get(id));
      // The climb bounds every candidate against round 0's base alone (lib/climbRound.ts), so only its line gives the bound.
      const bound = variant === 'baseline' ? `; bound for a candidate: ${c.t1_extra + EXTRA_MARGIN} of ${c.rows}` : '';
      console.log(`${name}/${variant}: ${c.rows} need rows read; needless ${c.needless} (the grade's) = ${c.t1_extra} turn-1 extra on ${c.extra.length} rows + ${c.t2_needless} other turn-2; spared: ${c.decided} decided, ${c.t2_rings} asked again${bound}`);
      if (c.unread.length) console.log(`  unread: ${c.unread.join(', ')}`);
      if (c.differ.length) console.log(`  differ: ${c.differ.join(', ')}`);
      // As the keep rule counts them: a row graded before needless was counted is in neither sum.
      const noNeed = results.filter((row) => row.status === 'ok' && row.rep === 0 && noNeedIds.has(splitIdOf(row.prompt_id)) && typeof row.grade.needless === 'number');
      console.log(`  no-need rows: needless ${noNeed.reduce((sum, row) => sum + row.grade.needless, 0)} on ${noNeed.length} rows`);
    }
  } catch (error) {
    refuse(`${name}: ${error.message}`);
  }
}

async function run(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        flow: { type: 'string' },
        'approve-harness': { type: 'boolean' },
        'codex-home': { type: 'string' },
        'codex-auth': { type: 'string' },
        'codex-ignore-pid': { type: 'string', multiple: true },
      },
    }));
  } catch (error) {
    refuse(error.message);
  }
  if (!values.flow) refuse('--flow is required');
  // The round driver and the runner both take the flow relative to cli/, where the runner runs.
  const flow = relative(cliDir, resolve(cliDir, values.flow));
  let state;
  try {
    state = readState(join(cliDir, flow));
  } catch (error) {
    refuse(`${flow}: ${error.message}`);
  }
  // A val flow has a climb object too, but no val of its own: it is run by its outer flow's climb.
  if (!state.climb?.val) refuse(`${flow} is no climb flow: its _state.json has no climb.val`);
  try {
    climbSettings(state.climb);
  } catch (error) {
    refuse(`${flow}: ${error.message}`);
  }
  // val/ is git-ignored, so a fresh clone has none until init writes it.
  let val;
  try {
    val = readState(join(cliDir, state.climb.val));
  } catch {
    refuse(`${state.climb.val} has no _state.json: run climb.mjs init first`);
  }
  // val's passes run its own copy of the climb's hooks, as the runner opens no file outside a flow's folder.
  const drift = val.climb?.hooks ? hooksDrift(join(cliDir, state.climb.hooks), join(cliDir, val.climb.hooks)) : [];
  if (drift.length) {
    const copies = drift.map((name) => join(val.climb.hooks, name)).join(', ');
    refuse(`${copies} differs from the climb's ${state.climb.hooks}: a person decides which is right`);
  }
  // val is local, so git shows no change to it; yet the round takes its val_ids from it and the runner hashes its
  // harness_paths.
  let generated;
  try {
    generated = climbStates(evalDir, loadScenarios())[relative(evalDir, join(cliDir, state.climb.val)).split(sep).join('/')];
  } catch (error) {
    refuse(error.message);
  }
  if (!generated) refuse(`${state.climb.val} is no val flow climb.mjs init generates`);
  const keys = stateDrift(val, generated);
  if (keys.length) {
    refuse(`${join(state.climb.val, '_state.json')} differs from what climb.mjs init generates in ${keys.join(', ')}: a person decides which is right`);
  }
  // A stopped climb runs nothing, so it takes no lock: its reason is printed while another climb runs too.
  if (state.climb.stopped) {
    console.log(`${flow}: the climb stopped: ${state.climb.stopped.why}`);
    process.exit(0);
  }
  const engine = state.engine === 'codex' ? 'codex' : 'claude';
  let codex = null;
  if (engine === 'codex') {
    const { 'codex-home': home, 'codex-auth': auth } = values;
    if (!home) refuse(`${flow} is a Codex climb flow: --codex-home is required`);
    if (!auth) refuse(`${flow} is a Codex climb flow: --codex-auth is required`);
    // The login goes to the runner by path; nothing here opens it.
    codex = { home, auth, ignorePids: values['codex-ignore-pid'] ?? [] };
    // The runner's own refusal (run-eval.mjs PANE): the Harness daemon takes a Codex in a pane for an agent.
    if (['TMUX', 'TMUX_PANE', 'HARNESS_PANE'].some((name) => process.env[name])) {
      refuse('not in a tmux or Harness pane: start it from an ordinary terminal');
    }
  }
  // What the runner refuses anyway, refused here before the lock is taken: every pass, Codex's too, runs a Claude judge.
  const fault = profileFault(process.env.CLAUDE_CONFIG_DIR);
  if (fault !== null) refuse(fault);

  let files;
  let release;
  try {
    files = climbFiles(evalDir, engine);
    // One climb or audit of this engine at a time; the other engine's runs beside it (Decision 17).
    release = holdRunLock(files.lock, ENGINE_NAMES[engine]);
  } catch (error) {
    refuse(error.message);
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stopOn(signal, release));
  let exit = 2;
  try {
    const outcome = await climb({ cliDir, flow, scenarios: loadScenarios(), approve: values['approve-harness'] === true }, {
      clock: realClock,
      runPass: (pass) => runner(passArgs(pass, codex)),
      propose: (input, name) => propose(input, engine, name, { claudeBin: AGENT_CONFIG.claudeBin, env: sessionEnv() }),
      auditStands: () => auditStands(evalDir, engine),
      ledgerFile: files.ledger,
      log: (line) => console.log(line),
    });
    console.log(`${flow}: ${outcome.waiting ? '' : 'the climb stopped: '}${outcome.why}`);
    // The runner's refusal waits on a person, as one of climb.mjs's own does.
    exit = outcome.why === REFUSED ? 2 : 0;
  } catch (error) {
    console.error(`climb: ${error.message}`);
  } finally {
    release();
  }
  process.exit(exit);
}

/** One pass of the runner, its output the person's to watch; its exit code, or the signal that ended it. */
function runner(args) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--import', 'tsx', join(evalDir, 'run-eval.mjs'), ...args], { cwd: cliDir, stdio: 'inherit' });
    pass = child;
    child.on('error', fail);
    child.on('exit', (code, signal) => {
      pass = null;
      done(code ?? signal);
    });
  });
}

/** A signal ends the climb as it would the runner: the pass running is told, and keeps the rows it wrote, and the lock
 *  is released once it has ended. The climb exits from within the pass's exit, before the round driver could take the
 *  pass for one that failed and record a stop. */
function stopOn(signal, release) {
  const exit = () => {
    release();
    process.exit(128 + constants.signals[signal]);
  };
  if (!pass) return exit();
  pass.once('exit', exit);
  pass.kill(signal);
}
