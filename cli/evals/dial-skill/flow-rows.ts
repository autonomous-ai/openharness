// npx tsx evals/dial-skill/flow-rows.ts scrub <flow>: rewrites every variant's results, errors and probes rows fit to
// commit, keeping what it takes out in the variant's git-ignored private.jsonl, then checks them; exit 1 lists what is
// left.
// npx tsx evals/dial-skill/flow-rows.ts supersede <flow> <variant> <scenario>: moves a scenario's rows to errors.jsonl,
// so the runner runs its cases again; exit 1 when it has none.
// npx tsx evals/dial-skill/flow-rows.ts regrade <flow> <variant> [--apply]: lists a Codex variant's `unsure command`
// rows whose saved scripts the reader now reads as written out; --apply supersedes them, so a resume runs them again;
// exit 1 when there is none.
import { homedir, hostname, userInfo } from 'node:os'
import { regradeFlow, scrubFlow, supersedeFlow } from './lib/flow-rows.js'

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
  } else {
    console.error('usage: npx tsx evals/dial-skill/flow-rows.ts scrub <flow> | supersede <flow> <variant> <scenario> | regrade <flow> <variant> [--apply]')
    process.exit(2)
  }
} catch (error) {
  console.error((error as Error).message)
  process.exit(2)
}
