/**
 * The weekly sign-in pin guard's run (#5412), in its container with no network (cli/e2e/signInPins/): the real Claude
 * Code's and Codex's logins, each page through the daemon's own check (scripts/lib/signInPins.ts), into one JSON file.
 *
 *   tsx scripts/sign-in-pins.ts <result.json>
 *
 * The file holds each page's engine, where it came from, the URL and its result, nothing else of the logins' output.
 * Exit 0 once written: scripts/sign-in-pins-result.py gives the verdict.
 */
import { writeFileSync } from 'node:fs'
import { checkSignInPins, type PinCheck } from './lib/signInPins.js'

/** Each login's whole time: with no network, a page that has not come by then will not. */
const LOGIN_MS = 60_000

async function main(): Promise<void> {
  const out = process.argv[2]
  if (!out) throw new Error('usage: sign-in-pins.ts <result.json>')
  const checks: PinCheck[] = []
  for (const engine of ['claude', 'codex'] as const) checks.push(...await checkSignInPins(engine, { timeoutMs: LOGIN_MS }))
  writeFileSync(out, JSON.stringify(checks, null, 2) + '\n')
}

await main()
