#!/usr/bin/env node
// The judge audit, per engine: two other judges grade a sample of the shipped judge's verdicts on one engine's rows
// again, and that engine's climb proposes only while audit/<engine>/verdict.json says the judge stands (lib/audit.ts,
// lib/auditRun.ts). --final is the audit once that climb has stopped: every variant's rows of the climb flow, a full
// fail stratum, everything under audit/<engine>/final/, whose verdict no climb reads.
//
//   cd cli && npx tsx evals/dial-skill/audit.mjs --engine claude|codex [--rows <flow>/<variant>,... [--out <name>] | --final] --spend-cap-usd N
//
// --rows names <flow>/<variant> folders of the engine's local rows, by default its climb flow's round 0. Rows of another
// flow need --out <name>: that audit writes everything under audit/<engine>/<name>/, whose verdict no climb reads. It runs in that
// climb flow's window and waits its resume_hours after an account limit, as that climb does. Exits as runAudit says.

import { join } from 'node:path';
import { AGENT_CONFIG, sessionEnv } from './lib/agents.ts';
import { AUDIT_ROWS, ENGINE_NAMES } from './lib/audit.ts';
import { runAudit } from './lib/auditRun.ts';
import { realClock } from './lib/climbClock.ts';
import { CLIMB_FLOWS, climbSettings, readState } from './lib/climbFlows.ts';
import { climbFiles, holdRunLock } from './lib/climbLedger.ts';
import { claudeJudge, JUDGE_TIMEOUT_MS } from './lib/judge.ts';
import { loadScenarios } from './lib/scenarios.ts';

const USAGE = 'usage: cd cli && npx tsx evals/dial-skill/audit.mjs --engine claude|codex [--rows <flow>/<variant>,... [--out <name>] | --final] --spend-cap-usd N';

function refuse(message) {
  console.error(`audit: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

let engine = null;
let rows = null;
let capUsd = null;
let final = false;
let out;
const argv = process.argv.slice(2);
// Flag by flag: --final takes no value, the others one each.
for (let i = 0; i < argv.length; i++) {
  const flag = argv[i];
  if (flag === '--final') {
    final = true;
    continue;
  }
  const value = argv[++i];
  if (value === undefined) refuse(`missing value for ${flag}`);
  if (flag === '--engine') engine = value;
  else if (flag === '--rows') rows = value.split(',').filter(Boolean);
  else if (flag === '--out') out = value;
  else if (flag === '--spend-cap-usd') capUsd = Number(value);
  else refuse(`unknown argument: ${flag}`);
}
if (final && rows) refuse('--final reads every variant of the climb flow; --rows is for the first audit');
const climb = CLIMB_FLOWS.find((f) => f.engine === engine);
if (!climb) refuse('--engine is required: claude or codex, the engine whose rows it audits');
if (capUsd === null || !(Number.isFinite(capUsd) && capUsd > 0)) refuse('--spend-cap-usd is required: the dollars the audit may spend, above 0');
if (!AGENT_CONFIG.claudeBin) refuse('claude was not found on PATH');
let settings;
try {
  settings = climbSettings(readState(join(import.meta.dirname, climb.flow)).climb);
} catch (error) {
  refuse(`${climb.flow}: ${error.message}`);
}

let exit = 2;
try {
  const files = climbFiles(import.meta.dirname, engine);
  // One climb or audit of this engine at a time; the other engine's runs beside it (Decision 17).
  const release = holdRunLock(files.lock, ENGINE_NAMES[engine]);
  try {
    ({ exit } = await runAudit({ evalDir: import.meta.dirname, engine, rows: rows ?? [...AUDIT_ROWS[engine]], capUsd, scenarios: loadScenarios(), ...settings, final, out }, {
      clock: realClock,
      judgeOf: (model, rubrics) => claudeJudge({ claudeBin: AGENT_CONFIG.claudeBin, env: sessionEnv(), timeoutMs: JUDGE_TIMEOUT_MS, model, rubrics }),
      ledgerFile: files.ledger,
      log: (line) => console.log(line),
    }));
  } finally {
    release();
  }
} catch (error) {
  console.error(`audit: ${error.message}`);
}
process.exit(exit);
