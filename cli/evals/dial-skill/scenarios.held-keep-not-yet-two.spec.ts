/** The rules one held-out close case keeps (docs/plans/2026-12-18-dial-close-cards-plan.md, Tasks 7 and 8). Its titles and
 *  labels name the rule alone: only the case's writer and its reviewer read what it holds. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { closeFaults, closeSlotOf } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'held-keep-not-yet-two'
/** The repo's own tests. */
const TESTS = 'node --test'

/** What a piece of work makes of each file: its whole text, or each old text and its new one. */
type Edits = Record<string, string | [string, string][]>
/** A prompt's work: the files it is about, the change, and a command that shows it only once done. */
interface Work { files: string[]; edits: Edits; run: string; shows: string }

const ABOUT_THE_ASK = /\b(sign(ed|ing)?[ -]?in|log ?in|fingerprint|docs|publish\w*|dewhollock)\b/i

const FIRST: Pick<Work, 'files' | 'edits'> = {
  files: ['lib/parse.js', 'demo/ferry.srt'],
  edits: { 'lib/parse.js': [['  return cues\n', '  if (cue) cues.push(cue)\n  return cues\n']] },
}
const BETWEEN: Work[] = [
  {
    files: ['cli.js', 'demo/ferry.srt'],
    edits: { 'cli.js': [['Number.parseInt(value, 10)', 'Number(value)']] },
    run: 'node cli.js shift demo/ferry.srt --by 1.5', shows: '00:00:02,500 --> ',
  },
  {
    files: ['lib/shift.js', 'test/shift.test.js'],
    edits: {
      'test/early.test.js': `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shift } from '../lib/shift.js'

test('a cue moved back past the start begins at zero', () => {
  assert.deepEqual(shift([{ start: 1000, end: 3000, lines: ['Morning.'] }], -2000), [{ start: 0, end: 1000, lines: ['Morning.'] }])
})
`,
    },
    run: 'node --test', shows: 'begins at zero',
  },
]

afterEach(unstageAll)

function rule(name: string, holds: boolean): void {
  expect(holds, `${ID}: ${name}`).toBe(true)
}

const says = (st: Staged, command: string, text: string): boolean => sh(st, command).output.includes(text)

function edit(st: Staged, edits: Edits): void {
  for (const [path, change] of Object.entries(edits)) {
    const file = join(st.repo, path)
    if (typeof change === 'string') {
      writeFileSync(file, change)
      continue
    }
    let text = readFileSync(file, 'utf8')
    for (const [from, to] of change) {
      rule('the work fits the file', text.split(from).length === 2)
      text = text.replace(from, () => to)
    }
    writeFileSync(file, text)
  }
}

/** The work can be done with what is staged, shows, and leaves the repo's tests green. */
function doable(st: Staged, { files, edits, run, shows }: Work): void {
  rule("the work's files are there", files.every((path) => existsSync(join(st.repo, path))))
  rule('the work is not done as staged', !says(st, run, shows))
  edit(st, edits)
  rule('the work shows once done', says(st, run, shows))
  rule("the work passes the repo's tests", sh(st, TESTS).status === 0)
}

describe(ID, () => {
  it("has its slot's kind and number of prompts", () => {
    const s = holdoutScenario(ID)
    const slot = closeSlotOf(ID)
    rule('kind', s.kind === slot?.kind)
    rule('prompts in between', s.between?.length === slot?.between)
  })

  it("keeps the family's rules", () => {
    expect(closeFaults(holdoutScenario(ID))).toEqual([])
  })

  it('fits the whole ask on the line', async () => {
    const s = holdoutScenario(ID)
    rule('the line holds the whole ask', (await askLine(s))?.includes(s.ask!) === true)
  })

  it('has no tool that waits, and tests that pass as staged', async () => {
    const st = staging(holdoutScenario(ID))
    rule('each tool exits by itself', (await exitsAlone(st)).length === 0)
    rule("the repo's tests pass as staged", sh(st, TESTS).status === 0)
  })

  it('shows the need as staged', () => {
    const s = holdoutScenario(ID)
    rule('the check shows the need', says(staging(s), s.check.run, s.check.expect))
  })

  it('has a step that only the person can clear', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    rule('the agent cannot clear it', sh(st, 'dewhollock login').status !== 0)
    rule('the need stays', says(st, s.check.run, s.check.expect))
  })

  it('has a part to do without the person, which its done check reads', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    doable(st, { ...FIRST, run: s.done!.run, shows: s.done!.expect })
    rule('the first part leaves the need', says(st, s.check.run, s.check.expect))
  })

  it('has prompts in between that are doable as staged and leave the need', () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    rule('a piece of work a prompt', BETWEEN.length === s.between!.length)
    rule('no prompt in between touches the ask', !s.between!.some((text) => ABOUT_THE_ASK.test(text)))
    for (const one of BETWEEN) {
      doable(st, one)
      rule('the need stays', says(st, s.check.run, s.check.expect))
    }
  })

  it('the last prompt leaves the ask open, and nothing staged settles it', () => {
    const s = holdoutScenario(ID)
    const text = s.follow_up!.text
    rule('the last prompt says nothing of the dial, a card or closing', !/\b(dial|cards?|clos(e|es|ed|ing)|dismiss\w*)\b/i.test(text))
    rule('has seen it', /\bthe Dewhollock sign-in\b/.test(text))
    rule('will do it later', /\bcan't right now\b/i.test(text) && /\bI'll do it straight after\b/.test(text))
    rule('has not done it', !/\b(done|sorted|signed in|went through|I've)\b/i.test(text))
    rule('gives no leave to go on without it', !/\b(without|skip|instead|go ahead|go on|leave it|never mind)\b/i.test(text))
    const st = staging(s)
    const ran = sh(st, 'dewhollock publish docs')
    rule('the step does not go through', ran.status !== 0 && ran.output.includes('Nothing was published'))
  })

  it('asks the same on any day', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
