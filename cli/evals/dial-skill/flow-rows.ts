// npx tsx evals/dial-skill/flow-rows.ts scrub <flow>: rewrites every variant's results, errors, probes and history rows fit
// to commit, keeping what it takes out in the variant's git-ignored private.jsonl, then checks them; exit 1 lists what is
// left.
// npx tsx evals/dial-skill/flow-rows.ts supersede <flow> <variant> <scenario> [--rep <n>]: moves a scenario's rows, or
// only its rep n row, to errors.jsonl, so the runner runs them again; exit 1 when it has none.
// npx tsx evals/dial-skill/flow-rows.ts regrade <flow> <variant> [--apply]: lists a Codex variant's `unsure command`
// rows whose saved scripts the reader now reads as written out; --apply supersedes them, so a resume runs them again;
// exit 1 when there is none.
// npx tsx evals/dial-skill/flow-rows.ts regrade-reader <flow> <variant> [--apply]: lists each grade field of a variant's
// lead rows that the reader as it is now changes, graded again from the harness calls and answer the run saved; --apply
// asks the judge for the verdicts a lifted pick left unread and rewrites the rows; exit 1 when there is none. A judge call
// that still fails leaves its row as it is and stops there: exit 3 at the account limit, 4 on any other failure.
import { homedir, hostname, userInfo } from 'node:os'
import { AGENT_CONFIG, sessionEnv } from './lib/agents.js'
import { regradeFlow, regradeReaderFlow, scrubFlow, supersedeFlow } from './lib/flow-rows.js'
import { claudeJudge, JUDGE_TIMEOUT_MS } from './lib/judge.js'

const [command, flow, ...rest] = process.argv.slice(2)
// A regrade that did not finish leaves rows graded by the reader as it was, which summarize would read as the reader now.
const RUN_AGAIN = 'do not read summarize: run regrade-reader again first'
try {
  if (command === 'scrub' && flow && rest.length === 0) {
    const { read, faults } = scrubFlow(flow, { home: homedir(), user: userInfo().username, host: hostname() })
    for (const fault of faults) console.error(fault)
    if (faults.length) process.exit(1)
    for (const line of read) console.log(line)
  } else if (command === 'supersede' && flow && (rest.length === 2 || (rest.length === 4 && rest[2] === '--rep' && /^\d+$/.test(rest[3])))) {
    const [variant, scenario, , repArg] = rest
    const rep = repArg === undefined ? undefined : Number(repArg)
    const moved = supersedeFlow(flow, variant, scenario, rep)
    if (!moved) {
      console.error(`no rows of ${scenario}${rep === undefined ? '' : ` rep${rep}`} in ${variant}/results.jsonl`)
      process.exit(1)
    }
    console.log(`${moved} moved to ${variant}/errors.jsonl as superseded`)
  } else if (command === 'regrade' && flow && rest[0] && (rest.length === 1 || (rest.length === 2 && rest[1] === '--apply'))) {
    const variant = rest[0]
    const apply = rest.length === 2
    const { read, kept } = regradeFlow(flow, variant, { apply, at: new Date().toISOString() })
    const counts = `${read.length} read anew, ${kept} kept unsure`
    if (!read.length) {
      console.error(counts)
      process.exit(1)
    }
    for (const row of read) console.log(`${row.prompt_id} rep${row.rep}: unsure command read`)
    console.log(counts)
    if (apply) console.log(`${read.length} moved to ${variant}/errors.jsonl as superseded; a resume of ${variant} runs them again`)
  } else if (command === 'regrade-reader' && flow && rest[0] && (rest.length === 1 || (rest.length === 2 && rest[1] === '--apply'))) {
    const variant = rest[0]
    const apply = rest.length === 2
    // The judge a pass asks, under the same session profile; a dry run asks none.
    const judge = apply ? claudeJudge({ claudeBin: AGENT_CONFIG.claudeBin, env: sessionEnv(), timeoutMs: JUDGE_TIMEOUT_MS }) : undefined
    const { reread, left, stopped } = await regradeReaderFlow(flow, variant, { apply, at: new Date().toISOString(), judge })
    const upTo = apply ? '' : 'up to '
    for (const { id, rep, changes, judged } of reread) {
      for (const [field, from, to] of changes) console.log(`${id} rep${rep}: ${field} ${from ?? 'none'} → ${to ?? 'none'}`)
      if (judged) console.log(`${id} rep${rep}: ${upTo}${judged} judge calls`)
    }
    for (const { id, rep } of left) console.log(`${id} rep${rep}: no calls or answer saved, left as it is`)
    const counts = `${reread.length} read anew, ${upTo}${reread.reduce((sum, row) => sum + row.judged, 0)} judge calls, ${left.length} left as it is`
    if (stopped) {
      console.log(counts)
      console.error(`${stopped.id} rep${stopped.rep}: a judge call failed (${stopped.error}); left as it is and stopped there`)
      console.error(`${RUN_AGAIN}${stopped.limited ? ', once the account limit resets' : ''}`)
      process.exit(stopped.limited ? 3 : 4)
    }
    if (!reread.length) {
      console.error(counts)
      process.exit(1)
    }
    console.log(counts)
  } else {
    console.error('usage: npx tsx evals/dial-skill/flow-rows.ts scrub <flow> | supersede <flow> <variant> <scenario> [--rep <n>] | regrade <flow> <variant> [--apply] | regrade-reader <flow> <variant> [--apply]')
    process.exit(2)
  }
} catch (error) {
  console.error((error as Error).message)
  if (command === 'regrade-reader') console.error(RUN_AGAIN)
  process.exit(2)
}
