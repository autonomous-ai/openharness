// npx tsx evals/dial-skill/summarize.ts <flow>: writes each variant's table.md, the status, held-out and close tables
// in narrative.md and the aggregate table in metrics.md, and prints the headline. A lead flow gets, beside each
// variant's table.md, only the lead block of narrative.md: the status, held-out, close and aggregate tables are skipped
// there, as over a text's rows they would blend the two arms.
import { writeSummaries } from './lib/summarize.js'

const flow = process.argv[2]
if (!flow || process.argv.length > 3) {
  console.error('usage: npx tsx evals/dial-skill/summarize.ts <flow>')
  process.exit(2)
}
const { headline, warnings } = writeSummaries(flow)
for (const warning of warnings) console.error(warning)
console.log(headline)
