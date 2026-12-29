// npx tsx evals/dial-skill/regrade-needs.ts <flow> <variant>...: grades the needs counts of each variant's rows again by
// lib/grade.ts as it is, offline, from the calls and trace each run saved (lib/regradeNeeds.ts), keeping every judge
// field, and prints per variant what changed and what it left. Exit 0 when every row was graded again, 1 when a row was
// left as it is, 2 on a usage error, a missing variant or a pass holding the flow, with nothing written.
import { realpathSync } from 'node:fs'
import { GRADE_SHA, regradeNeeds, type ArmRegrade } from './lib/regradeNeeds.js'

const USAGE = 'usage: npx tsx evals/dial-skill/regrade-needs.ts <flow> <variant>...'

type Say = (line: string) => void

/** The command, apart from the process, so its spec runs it with no child: the kit's scan lists every start. */
export async function main(args: string[], out: Say, err: Say): Promise<number> {
  if (args.length < 2 || args.some((arg) => !arg)) {
    err(USAGE)
    return 2
  }
  const [flow, ...variants] = args
  let read: ArmRegrade[]
  try {
    read = await regradeNeeds(flow, variants, new Date().toISOString())
  } catch (error) {
    err((error as Error).message)
    return 2
  }
  const sha = GRADE_SHA.slice(0, 12)
  for (const { variant, rows, changed, left } of read) {
    out(`${variant}: ${rows} rows graded again by grade ${sha}, ${changed.length} changed, ${left.length} left as it is`)
    for (const { id, rep, changes } of changed)
      out(`  ${id} rep${rep}: ${changes.map(([field, from, to]) => `${field} ${from ?? 'none'} → ${to ?? 'none'}`).join(', ')}`)
    for (const { id, rep, why } of left) out(`  ${id} rep${rep}: left as it is: ${why}`)
  }
  if (!read.some(({ left }) => left.length)) return 0
  err('a row left as it is keeps the grade its pass gave it: do not read the pass as one')
  return 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) process.exit(await main(process.argv.slice(2), console.log, console.error))
