// npx tsx evals/dial-skill/flow-rows.ts scrub <flow>: rewrites every variant's results, errors and probes rows fit to
// commit, keeping what it takes out in the variant's git-ignored private.jsonl, then checks them; exit 1 lists what is
// left.
// npx tsx evals/dial-skill/flow-rows.ts supersede <flow> <variant> <scenario>: moves a scenario's rows to errors.jsonl,
// so the runner runs its cases again; exit 1 when it has none.
// npx tsx evals/dial-skill/flow-rows.ts regrade <flow> <variant> [--apply]: lists a Codex variant's `unsure command`
// rows whose saved scripts the reader now reads as written out; --apply supersedes them, so a resume runs them again;
// exit 1 when there is none.
// npx tsx evals/dial-skill/flow-rows.ts regrade-reader <flow> <variant> [--apply]: lists each grade field of a variant's
// lead rows that the reader as it is now changes, graded again from the harness calls and answer the run saved; --apply
// asks the judge for the verdicts a lifted pick left unread and rewrites the rows; exit 1 when there is none, 3 when the
// account limit stopped it.
import { homedir, hostname, userInfo } from 'node:os'
import { AGENT_CONFIG, sessionEnv } from './lib/agents.js'
import { regradeFlow, regradeReaderFlow, scrubFlow, supersedeFlow } from './lib/flow-rows.js'
import { claudeJudge, JUDGE_TIMEOUT_MS } from './lib/judge.js'

const [command, flow, ...rest] = process.argv.slice(2)
try {
  if (command === 'scrub' && flow && rest.length === 0) {
    const { read, faults } = scrubFlow(flow, { home: homedir(), user: userInfo().username, host: hostname() })
    for (const fault of faults) console.error(fault)
    if (faults.length) process.exit(1)
    for (const line of read) console.log(line)
  } else if (command === 'supersede' && flow && rest.length === 2) {
    const [variant, scenario] = rest
    const moved = supersedeFlow(flow, variant, scenario)
    if (!moved) {
      console.error(`no rows of ${scenario} in ${variant}/results.jsonl`)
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
    const { reread, left, limited } = await regradeReaderFlow(flow, variant, { apply, at: new Date().toISOString(), judge })
    const upTo = apply ? '' : 'up to '
    for (const { id, rep, changes, judged, superseded } of reread) {
      for (const [field, from, to] of changes) console.log(`${id} rep${rep}: ${field} ${from ?? 'none'} → ${to ?? 'none'}`)
      if (judged) console.log(`${id} rep${rep}: ${upTo}${judged} judge calls`)
      if (superseded) console.log(`${id} rep${rep}: a judge call failed; moved to ${variant}/errors.jsonl as superseded, a resume of ${variant} runs it again`)
    }
    for (const { id, rep } of left) console.log(`${id} rep${rep}: no calls or answer saved, left as it is`)
    const counts = `${reread.length} read anew, ${upTo}${reread.reduce((sum, row) => sum + row.judged, 0)} judge calls, ${left.length} left as it is`
    if (!reread.length) {
      console.error(counts)
      process.exit(1)
    }
    console.log(counts)
    if (limited) {
      console.error('the Claude account limit is reached: stopped there; run regrade-reader again once it resets')
      process.exit(3)
    }
  } else {
    console.error('usage: npx tsx evals/dial-skill/flow-rows.ts scrub <flow> | supersede <flow> <variant> <scenario> | regrade <flow> <variant> [--apply] | regrade-reader <flow> <variant> [--apply]')
    process.exit(2)
  }
} catch (error) {
  console.error((error as Error).message)
  process.exit(2)
}
