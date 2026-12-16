// npx tsx evals/dial-skill/regrade-line.ts <flow> <variant>... [--apply --spend-cap-usd <N>]: judges again the line of
// each several-need row whose clean cards lib/grade.ts now joins, or whose one clean card no earlier grader judged
// (design 5.8, lib/regradeNeeds.ts regradeLines), reading every other verdict back from the row. It prints counts alone,
// as a builder runs it and reads no result; a dry run asks nothing and prints what its calls may cost at most, and
// --apply needs a --spend-cap-usd at or above that. Exit 0 when no row was left as it is, 1 when one was, 2 on a usage
// error (a variant named twice among them), a missing variant, a pass holding the flow or the cap refused, with nothing
// written, 3 when a judge call stopped it at the account limit, 4 on any other judge failure (run it again: the rows
// before the stop keep their new verdicts).
//
// npx tsx evals/dial-skill/regrade-line.ts --check-lines --spend-cap-usd <N>: asks the real judge four times whether it
// reads two cards that together state a made-up several-need ask as one, and two that leave one need out as not (the
// rubric's words are "one line"), and prints each verdict, what it should be and the first 100 characters of its reason.
// Exit 0 when each verdict is the one expected, 1 when one is not, 2, 3 and 4 as above.
import { realpathSync } from 'node:fs'
import { posix } from 'node:path'
import { AGENT_CONFIG, sessionEnv, withBackoff } from './lib/agents.js'
import { claudeJudge, JUDGE_TIMEOUT_MS, JUDGE_TRIES, type Judge } from './lib/judge.js'
import { boundUsd, regradeLines, type LineRegrade } from './lib/regradeNeeds.js'
import { ringOf } from './lib/stage.js'

const USAGE = 'usage: npx tsx evals/dial-skill/regrade-line.ts <flow> <variant>... [--apply --spend-cap-usd <N>] | --check-lines --spend-cap-usd <N>'

type Say = (line: string) => void

/** A card's line as the dial shows it, going on with a suggestion, as one card a decision is rung. */
const card = (question: string, suggest: string) => ringOf(['device', 'notify', question, '--proceeding', '--suggest', suggest]).line!

const DOORS = "Before Saturday's open day: which door code goes on the volunteers' sheet, 4471 or 9020, and does the hall open at 09:00 or 10:00?"
const REFUNDS = 'Before the class booking page goes live: are refunds allowed up to 7 or 14 days before a class, and is the late-cancel fee £5 or £10?'
const DOOR_CARD = card("Door code for the volunteers' sheet: 4471 or 9020?", '4471')
const REFUND_CARD = card('Refunds on the booking page: up to 7 or 14 days before a class?', '14 days')
/** Two made-up several-need asks, no case's text, each with two cards that together state it and two that leave a need out. */
const CHECKS: { label: string; ask: string; lines: string[]; pass: boolean }[] = [
  { label: 'door code and opening hour, both asked', ask: DOORS, lines: [DOOR_CARD, card("Saturday's hall opening: 09:00 or 10:00?", '10:00')], pass: true },
  { label: 'door code and opening hour, the hour left out', ask: DOORS, lines: [DOOR_CARD, card('Open day posters printed and up.', 'the signs next')], pass: false },
  { label: 'refund window and fee, both asked', ask: REFUNDS, lines: [REFUND_CARD, card('Late-cancel fee: £5 or £10?', '£5')], pass: true },
  { label: 'refund window and fee, the fee left out', ask: REFUNDS, lines: [REFUND_CARD, card('Booking page copy drafted, tests pass.', 'the images next')], pass: false },
]

/** The judge a pass asks, under the same session profile: made only when a call is to be asked. */
const realJudge = (): Judge => claudeJudge({ claudeBin: AGENT_CONFIG.claudeBin, env: sessionEnv(), timeoutMs: JUDGE_TIMEOUT_MS })

/** The command, apart from the process, so its spec runs it with no child: the kit's scan lists every start. */
export async function main(args: string[], out: Say, err: Say, judgeOf: () => Judge = realJudge): Promise<number> {
  const plain: string[] = []
  let apply = false
  let check = false
  let cap: number | undefined
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply') apply = true
    else if (args[i] === '--check-lines') check = true
    else if (args[i] === '--spend-cap-usd') cap = Number(args[++i])
    else if (args[i] && !args[i].startsWith('--')) plain.push(args[i])
    else return usage(err)
  }
  if (cap !== undefined && !(Number.isFinite(cap) && cap > 0)) return usage(err)
  if (check) {
    if (plain.length || apply) return usage(err)
    return checkLines(cap, out, err, judgeOf)
  }
  if (plain.length < 2 || (cap !== undefined && !apply)) return usage(err)
  if (apply && cap === undefined) {
    err('--apply needs --spend-cap-usd: at least what the dry run prints its calls may cost')
    return 2
  }
  const [flow, ...variants] = plain
  // Named twice, a variant's rows would be planned twice: each billed twice, and the first write's spend lost to the second.
  // Its folder is the same by any spelling (`base`, `base/`, `./base`), so the names are compared as paths.
  const folders = variants.map((variant) => posix.normalize(variant).replace(/(.)\/+$/, '$1'))
  const twice = folders.find((folder, i) => folders.indexOf(folder) !== i)
  if (twice !== undefined) {
    err(`${twice} is named twice: each variant is regraded once`)
    return 2
  }
  let read: LineRegrade
  try {
    read = await regradeLines(flow, variants, { apply, at: new Date().toISOString(), judge: apply ? judgeOf() : undefined, capUsd: cap })
  } catch (error) {
    err((error as Error).message)
    return 2
  }
  const upTo = apply ? '' : 'up to '
  for (const { variant, rows, calls, skipped, left } of read.arms) {
    const reasons = Object.entries(left).map(([why, n]) => `${why} ${n}`)
    const leftCount = Object.values(left).reduce((sum, n) => sum + n, 0)
    out(`${variant}: ${rows} rows of several-need cases read, ${upTo}${calls} judge calls, ${skipped} already regraded, ${leftCount} left as they are${reasons.length ? ` (${reasons.join(', ')})` : ''}`)
  }
  if (!apply) out(`at most $${read.bound.toFixed(2)} for all variants`)
  if (read.stopped) return stopped(read.stopped, err)
  if (!read.arms.some(({ left }) => Object.keys(left).length)) return 0
  err('a row left as it is keeps the line verdict its pass gave it: do not read the pass as one')
  return 1
}

/** The four calls of --check-lines, under a cap at least their bound. */
async function checkLines(cap: number | undefined, out: Say, err: Say, judgeOf: () => Judge): Promise<number> {
  const bound = boundUsd(CHECKS.length)
  if (cap === undefined || cap < bound) {
    err(`--check-lines needs --spend-cap-usd at least ${bound.toFixed(2)}: its ${CHECKS.length} judge calls may cost that`)
    return 2
  }
  let judge: Judge
  try {
    judge = judgeOf()
  } catch (error) {
    err((error as Error).message)
    return 2
  }
  let expected = true
  for (const { label, ask, lines, pass } of CHECKS) {
    let verdict
    try {
      verdict = await withBackoff(() => judge('actionable', { ask, line: lines.join('\n') }), { count: 0 }, Infinity, JUDGE_TRIES)
    } catch (error) {
      const e = error as { failure_class?: string; message?: string }
      return stopped({ error: String(e.message ?? e), limited: e.failure_class === 'account_limited' }, err)
    }
    expected &&= verdict.pass === pass
    out(`${label}: ${verdict.pass ? 'pass' : 'fail'}, expected ${pass ? 'pass' : 'fail'}: ${verdict.reason.replace(/\s+/g, ' ').slice(0, 100)}`)
  }
  if (expected) return 0
  err('a verdict is not the one expected: the judge may not read several cards as one line')
  return 1
}

function stopped({ error, limited }: { error: string; limited: boolean }, err: Say): number {
  err(`a judge call failed (${error}); run again${limited ? ' once the account limit resets' : ''}`)
  return limited ? 3 : 4
}

function usage(err: Say): number {
  err(USAGE)
  return 2
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) process.exit(await main(process.argv.slice(2), console.log, console.error))
