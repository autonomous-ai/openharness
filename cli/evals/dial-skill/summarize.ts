// npx tsx evals/dial-skill/summarize.ts <flow>: writes each variant's table.md, the status, held-out and close tables
// in narrative.md and the aggregate table in metrics.md, and prints the headline. A lead flow gets, beside each
// variant's table.md, only the lead block of narrative.md: the status, held-out, close and aggregate tables are skipped
// there, as over a text's rows they would blend the two arms.
// npx tsx evals/dial-skill/summarize.ts read <climb-flow> <test-flow>: once the climb stopped, the climb's best against
// the shipped text on the test set, beside validation; prints the read and writes it to <climb-flow>/read.md.
// npx tsx evals/dial-skill/summarize.ts read-hand <val-flow> <test-flow> <base> <hand>: a hand text against the base on a
// family's held-out flow (lib/handRead.ts); writes <test-flow>/read.md and prints only its path, so who runs it passes
// the read on unread.
// npx tsx evals/dial-skill/summarize.ts read-close <flow> <split> <base> [<candidate>...]: the close family's closes on one
// split, as counts, and each candidate's lo90 over the base (lib/closeRead.ts). On test it writes <flow>/read.md and prints
// only its path, as read-hand does; on train and val it prints the read and writes nothing.
// npx tsx evals/dial-skill/summarize.ts read-long <flow> <split> <base> [<candidate>...]: the long sessions' closes by
// length, and whether the base is good enough for the work to end (lib/longRead.ts); it prints and writes as read-close does.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { writeSummaries } from './lib/summarize.js'

if (process.argv[2] === 'read-hand') {
  const args = process.argv.slice(3)
  if (args.length !== 4) {
    console.error('usage: npx tsx evals/dial-skill/summarize.ts read-hand <val-flow> <test-flow> <base> <hand>')
    process.exit(2)
  }
  const [valFlow, testFlow, base, hand] = args
  // Loaded here, as read loads its code: the plain summary loads none of it.
  const { handReadOf, Refusal } = await import('./lib/handRead.js')
  let text: string
  try {
    text = handReadOf(dirname(resolve(valFlow)), { valFlow: resolve(valFlow), testFlow: resolve(testFlow), base, hand })
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    console.error(`${testFlow}: ${error.message}`)
    process.exit(2)
  }
  const file = join(testFlow, 'read.md')
  writeFileSync(file, text + '\n')
  console.log(`wrote ${file}`)
} else if (process.argv[2] === 'read-close' || process.argv[2] === 'read-long') {
  const [flow, split, base, ...candidates] = process.argv.slice(3)
  if (!flow || !split || !base) {
    console.error(`usage: npx tsx evals/dial-skill/summarize.ts ${process.argv[2]} <flow> <split> <base> [<candidate>...]`)
    process.exit(2)
  }
  // Loaded here, as read-hand loads its code.
  const [{ closeReadOf }, { longReadOf }, { Refusal }, { loadScenarios }] = await Promise.all([
    import('./lib/closeRead.js'), import('./lib/longRead.js'), import('./lib/handRead.js'), import('./lib/scenarios.js'),
  ])
  let text: string
  try {
    // Any word may stand for the split here: the read refuses one that is none.
    const options = { flow, split: split as 'train' | 'val' | 'test', base, candidates, scenarios: loadScenarios() }
    text = process.argv[2] === 'read-long' ? longReadOf(options) : closeReadOf(options).text
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    console.error(`${flow}: ${error.message}`)
    process.exit(2)
  }
  if (split === 'test') {
    const file = join(flow, 'read.md')
    writeFileSync(file, text + '\n')
    console.log(`wrote ${file}`)
  } else {
    console.log(text)
  }
} else if (process.argv[2] === 'read') {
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
    const [{ agreementOf, readOf }, { rowsOf }, { loadScenarios, shapeOf, splitIdOf }, { stopTextOf }, audit] = await Promise.all([
      import('./lib/climbRead.js'), import('./lib/climbRows.js'), import('./lib/scenarios.js'), import('./lib/climbFlows.js'),
      import('./lib/audit.js'),
    ])
    // Rule 7.6 reads the engine's final judge audit; a number missing from it refuses (agreementOf).
    const refuse = (why: string): never => {
      console.error(`${climbFlow}: ${why}`)
      process.exit(2)
    }
    const engine = audit.engineOf(climb)
    const verdict = audit.finalVerdict(dirname(resolve(climbFlow)), engine)
      ?? refuse(`no final judge audit of ${audit.ENGINE_NAMES[engine]}; run audit.mjs --engine ${engine} --final first.`)
    if (verdict.rubric_sha !== audit.AUDIT_RUBRIC_SHA || verdict.engine !== engine) refuse('the final judge audit is of another rubric or engine; run it again.')
    // A climb resumed after its final audit has rows and maybe a best that audit never read.
    const stopped: string = climb.climb.stopped.at
    if (verdict.stopped_at !== stopped || verdict.best !== best) {
      refuse(`the final judge audit is of the climb stopped at ${verdict.stopped_at ?? 'an unnamed time'}, best ${verdict.best ?? 'unnamed'}; it stopped at ${stopped}, best ${best}: move audit/${engine}/final aside and run audit.mjs --engine ${engine} --final again.`)
    }
    const failed = agreementOf(verdict, `${engine}-fail`) ?? refuse('the final judge audit has no fail stratum to read 7.6 from.')
    const overall = agreementOf(verdict, 'all') ?? refuse('the final judge audit has no agreement over all its items.')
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
      failed,
      overall,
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
