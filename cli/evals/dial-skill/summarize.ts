// npx tsx evals/dial-skill/summarize.ts <flow>: writes each variant's table.md, the status, held-out and close tables
// in narrative.md and the aggregate table in metrics.md, and prints the headline. A lead flow gets, beside each
// variant's table.md, only the lead block of narrative.md: the status, held-out, close and aggregate tables are skipped
// there, as over a text's rows they would blend the two arms.
// npx tsx evals/dial-skill/summarize.ts read <climb-flow> <test-flow>: once the climb stopped, the climb's best against
// the shipped text on the test set, beside validation; prints the read and writes it to <climb-flow>/read.md.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { writeSummaries } from './lib/summarize.js'

if (process.argv[2] === 'read') {
  const [climbFlow, testFlow] = process.argv.slice(3)
  if (!climbFlow || !testFlow || process.argv.length > 5) {
    console.error('usage: npx tsx evals/dial-skill/summarize.ts read <climb-flow> <test-flow>')
    process.exit(2)
  }
  const stateOf = (flow: string) => JSON.parse(readFileSync(join(flow, '_state.json'), 'utf8'))
  const climb = stateOf(climbFlow)
  if (!climb.climb || typeof climb.climb !== 'object') {
    console.error(`${climbFlow} is not a climb flow: its _state.json has no climb.`)
    process.exit(2)
  }
  // The test set is read once, for the final text only (design 5.1): a best read before the climb stopped may not be it.
  if (!climb.climb.stopped) {
    console.error(`${climbFlow}: the climb has not stopped; the test set is read only after it stops.`)
    process.exit(2)
  }
  const best: string = climb.climb.best
  let text = 'No candidate beat the shipped text.'
  if (best !== 'baseline') {
    // Loaded here, so the plain summary loads none of the climb's code: climbRows reaches lib/agents.ts, which looks
    // claude up on PATH as it loads.
    const [{ readOf }, { rowsOf }, { loadScenarios, shapeOf, splitIdOf }, { stopTextOf }] = await Promise.all([
      import('./lib/climbRead.js'), import('./lib/climbRows.js'), import('./lib/scenarios.js'), import('./lib/climbFlows.js'),
    ])
    const testIds: string[] = stateOf(testFlow).test_ids
    const byScenario = new Map(loadScenarios().map((s) => [s.id, shapeOf(s)]))
    // Split ids name the engine after the scenario: `<scenario>.<agent>`.
    const shapes = new Map(testIds.flatMap((id) => {
      const shape = byScenario.get(splitIdOf(id).split('.')[0])
      return shape ? [[id, shape] as const] : []
    }))
    const val = join(climbFlow, 'val')
    // A Claude climb's hooks are named from cli/, where the runner runs; the shipped text runs their Stop text.
    const hooks: string | undefined = climb.climb.hooks
    const stopOf = (variant: string) => stopTextOf(join(climbFlow, variant), resolve(hooks!))
    const stopText = hooks && stopOf(best) !== stopOf('baseline') ? stopOf(best) : undefined
    text = readOf({
      test: { base: rowsOf(testFlow, 'baseline'), best: rowsOf(testFlow, best) },
      val: { base: rowsOf(val, 'baseline'), best: rowsOf(val, best) },
      testIds,
      valIds: climb.val_ids,
      shapes,
      best,
      stopText,
    }).text
  }
  writeFileSync(join(climbFlow, 'read.md'), text + '\n')
  console.log(text)
} else {
  const flow = process.argv[2]
  if (!flow || process.argv.length > 3) {
    console.error('usage: npx tsx evals/dial-skill/summarize.ts <flow>')
    process.exit(2)
  }
  const { headline, warnings } = writeSummaries(flow)
  for (const warning of warnings) console.error(warning)
  console.log(headline)
}
