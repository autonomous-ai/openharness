#!/usr/bin/env node
// The judge audit: two other judges grade a sample of the shipped judge's verdicts again, and the climb proposes only
// while audit/verdict.json says the judge stands (lib/audit.ts, lib/auditRun.ts).
//
//   cd cli && npx tsx evals/dial-skill/audit.mjs [--rows flow-climb/baseline,flow-codex-climb/baseline] --spend-cap-usd N
//
// --rows names <flow>/<variant> folders of local rows, by default round 0's of both climb flows. It runs in the Claude
// climb flow's window and waits its resume_hours after an account limit, as that climb does. Exits as runAudit says.

import { join } from 'node:path';
import { AGENT_CONFIG, sessionEnv } from './lib/agents.ts';
import { AUDIT_ROWS } from './lib/audit.ts';
import { runAudit } from './lib/auditRun.ts';
import { realClock } from './lib/climbClock.ts';
import { climbSettings, readState } from './lib/climbFlows.ts';
import { climbFiles, holdRunLock } from './lib/climbLedger.ts';
import { claudeJudge } from './lib/judge.ts';
import { loadScenarios } from './lib/scenarios.ts';

const USAGE = 'usage: cd cli && npx tsx evals/dial-skill/audit.mjs [--rows <flow>/<variant>,...] --spend-cap-usd N';
// The runner's own bound on a judge call, so the audit's judges are held as the shipped one is.
const JUDGE_TIMEOUT_MS = 120_000;

function refuse(message) {
  console.error(`audit: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

let rows = [...AUDIT_ROWS];
let capUsd = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const [flag, value] = [argv[i], argv[i + 1]];
  if (value === undefined) refuse(`missing value for ${flag}`);
  if (flag === '--rows') rows = value.split(',').filter(Boolean);
  else if (flag === '--spend-cap-usd') capUsd = Number(value);
  else refuse(`unknown argument: ${flag}`);
}
if (capUsd === null || !(Number.isFinite(capUsd) && capUsd > 0)) refuse('--spend-cap-usd is required: the dollars the audit may spend, above 0');
if (!AGENT_CONFIG.claudeBin) refuse('claude was not found on PATH');
let settings;
try {
  settings = climbSettings(readState(join(import.meta.dirname, 'flow-climb')).climb);
} catch (error) {
  refuse(`flow-climb: ${error.message}`);
}

let exit = 2;
try {
  const files = climbFiles(import.meta.dirname);
  // One climb or audit at a time: they spend the same day's units.
  const release = holdRunLock(files.lock);
  try {
    ({ exit } = await runAudit({ evalDir: import.meta.dirname, rows, capUsd, scenarios: loadScenarios(), ...settings }, {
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
