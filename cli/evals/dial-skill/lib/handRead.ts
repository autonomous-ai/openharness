/** Section 7's read for a text written by hand rather than climbed (docs/plans/2026-12-15-dial-skill-relayed-design.md,
 *  5.6): the hand text against the base on a family's held-out flow, the family's kinds read as shapes, and 7.6 armed by
 *  the engine's final judge audit or the family's own. */
import { basename, join, resolve } from 'node:path'
import { AUDIT_RUBRIC_SHA, ENGINE_NAMES, engineOf, finalVerdict, outVerdict, type AuditVerdict } from './audit.js'
import { agreementOf, readOf } from './climbRead.js'
import { jsonOf, rowsOf } from './climbRows.js'
import { loadScenarios, RELAYED_KINDS, type Scenario, splitIdOf } from './scenarios.js'

/** Why the read cannot be made, as summarize.ts read-hand prints it. */
export class Refusal extends Error {}

const refuse = (why: string): never => {
  throw new Refusal(why)
}

/** The read's text. `valFlow` and `testFlow` are folders under `evalDir` or paths; `base` and `hand` are variants of both. */
export function handReadOf(evalDir: string, o: { valFlow: string; testFlow: string; base: string; hand: string }, scenarios: Scenario[] = loadScenarios()): string {
  if (o.base === o.hand) refuse(`the hand text is the base: ${o.base}`)
  const valDir = resolve(evalDir, o.valFlow)
  const testDir = resolve(evalDir, o.testFlow)
  const val = basename(valDir)
  const test = basename(testDir)
  const stateOf = (dir: string, name: string) =>
    (jsonOf(join(dir, '_state.json')) ?? refuse(`${name} has no _state.json`)) as { engine?: string; val_ids?: string[]; test_ids?: string[] }
  const valState = stateOf(valDir, val)
  const testState = stateOf(testDir, test)
  const valIds = valState.val_ids ?? refuse(`${val} has no val_ids`)
  const testIds = testState.test_ids ?? refuse(`${test} has no test_ids`)
  const sides = (dir: string, name: string) => [o.base, o.hand].map((variant) => {
    const rows = rowsOf(dir, variant)
    return rows.results.length + rows.errors.length > 0 ? rows : refuse(`${variant} has no rows in ${name}`)
  })
  const [valBase, valHand] = sides(valDir, val)
  const [testBase, testHand] = sides(testDir, test)

  const engine = engineOf(valState)
  // Both flows' rows are read as one engine's, by that engine's audits: a test flow of the other says nothing of them.
  const testEngine = engineOf(testState)
  if (testEngine !== engine) refuse(`${test} is of ${ENGINE_NAMES[testEngine]}, ${val} of ${ENGINE_NAMES[engine]}`)
  const groups = (verdict: AuditVerdict, which: string) => ({
    failed: agreementOf(verdict, `${engine}-fail`) ?? refuse(`${which} has no fail stratum to read 7.6 from.`),
    overall: agreementOf(verdict, 'all') ?? refuse(`${which} has no agreement over all its items.`),
  })
  const of = (verdict: AuditVerdict, which: string) =>
    (verdict.rubric_sha === AUDIT_RUBRIC_SHA && verdict.engine === engine ? groups(verdict, which) : refuse(`${which} is of another rubric or engine; run it again.`))
  const final = of(finalVerdict(evalDir, engine) ?? refuse(`no final judge audit of ${ENGINE_NAMES[engine]}; run audit.mjs --engine ${engine} --final first.`), 'the final judge audit')
  // The family's audit is of these two texts' val rows alone (5.6): one of other rows says nothing of them.
  const out = val.replace(/^flow-/, '')
  const rows = [o.base, o.hand].map((variant) => `${val}/${variant}`)
  const verdict = outVerdict(evalDir, engine, out)
    ?? refuse(`no judge audit of ${val}'s rows; run audit.mjs --engine ${engine} --rows ${rows.join(',')} --out ${out} first.`)
  const family = of(verdict, "the family's judge audit")
  const read = Array.isArray(verdict.rows) ? verdict.rows : []
  if (read.length !== rows.length || !rows.every((row) => read.includes(row))) {
    refuse(`the family's judge audit read ${read.join(', ')}, not ${rows.join(' and ')}; run it again on these.`)
  }

  // Split ids name the engine after the scenario: `<scenario>.<agent>`.
  const kindOf = new Map(scenarios.map((s) => [s.id, s.kind]))
  const kinds: readonly string[] = RELAYED_KINDS
  const shapes = new Map(testIds.map((id) => {
    const kind = kindOf.get(splitIdOf(id).split('.')[0])
    return [id, kind !== undefined && kinds.includes(kind) ? kind : refuse(`${id} is not a case of a relayed kind`)] as const
  }))

  return readOf({
    test: { base: testBase, best: testHand },
    val: { base: valBase, best: valHand },
    testIds,
    valIds,
    shapes,
    best: o.hand,
    failed: final.failed,
    overall: final.overall,
    order: RELAYED_KINDS,
    family,
  }).text
}

