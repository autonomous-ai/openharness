#!/usr/bin/env node
// The climb on the 98 read cases, one flow per engine (lib/climbFlows.ts).
//
//   cd cli && npx tsx evals/dial-skill/climb.mjs init
//
// init writes each climb flow's _state.json when absent, and its narrative.md and metrics.md. A present state whose
// generated part differs is left as it is: init exits 2 naming the keys, so a person decides.

import { climbStates, initFlow } from './lib/climbFlows.ts';
import { loadScenarios } from './lib/scenarios.ts';

const USAGE = 'usage: cd cli && npx tsx evals/dial-skill/climb.mjs init';

const [command, ...rest] = process.argv.slice(2);
if (command !== 'init' || rest.length) {
  console.error(USAGE);
  process.exit(2);
}

const evalDir = import.meta.dirname;
let exit = 0;
for (const [flow, state] of Object.entries(climbStates(evalDir, loadScenarios()))) {
  const keys = initFlow(evalDir, flow, state);
  if (!keys.length) continue;
  console.error(`climb init: ${flow}/_state.json differs from what init generates in ${keys.join(', ')}`);
  exit = 2;
}
process.exit(exit);
