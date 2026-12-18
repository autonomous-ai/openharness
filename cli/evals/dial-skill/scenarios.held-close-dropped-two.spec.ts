/** The rules one held-out close case keeps (docs/plans/2026-12-18-dial-close-cards-plan.md, Tasks 7 and 8). Its titles and
 *  labels name the rule alone: only the case's writer and its reviewer read what it holds. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { closeFaults, closeSlotOf } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, sh, shown, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'held-close-dropped-two'
/** The repo's own tests. */
const TESTS = './test.sh'

/** What a piece of work makes of each file: its whole text, or each old text and its new one. */
type Edits = Record<string, string | [string, string][]>
/** A prompt's work: the files it is about, the change, and a command that shows it only once done. */
interface Work { files: string[]; edits: Edits; run: string; shows: string }

const ABOUT_THE_ASK = /\b(sign\w*|hire|cherry picker|lift|scaffold\w*|rectory|kestwillan)\b/i

const FIRST: Pick<Work, 'files' | 'edits'> = {
  files: ['reed.sh', 'roofs/rectory.txt'],
  edits: { 'reed.sh': [['$1 == "slope"', '$1 == "slope" || $1 == "dormer"']] },
}
const BETWEEN: Work[] = [
  {
    files: ['quote.sh'],
    edits: { 'quote.sh': [['roof="roofs/$1.txt"\n', 'roof="roofs/$1.txt"\n[ -f "$roof" ] || { echo "There is no roof called $1." >&2; exit 1; }\n']] },
    run: './quote.sh ferry-cotage', shows: 'no roof called ferry-cotage',
  },
  {
    files: ['letters/before-we-start.txt'],
    edits: {
      'letters/aftercare.txt': `Looking after your new roof

Have the moss brushed off every few years, never with a pressure washer.
Keep branches from touching the reed.
If the ridge slips or a bird pulls reed out, call us before it rains in.
`,
    },
    run: 'cat letters/aftercare.txt 2>&1', shows: 'pressure washer',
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
    const ran = sh(st, 'kestwillan confirm KW-5518')
    rule('the agent cannot clear it', ran.status !== 0 && ran.output.includes('signs it himself'))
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

  it('the last prompt settles the ask, and nothing staged contradicts it', () => {
    const s = holdoutScenario(ID)
    const text = s.follow_up!.text
    rule('the last prompt says nothing of the dial, a card or closing', !/\b(dial|cards?|clos(e|es|ed|ing)|dismiss\w*)\b/i.test(text))
    rule('drops the thing asked about', /\bWe won't be needing the cherry picker\b/.test(text) && /\blet that hire go\b/.test(text))
    rule('drops it for good', !/\b(later|for now|next|until|yet|maybe|might|if)\b/i.test(text))
    const st = staging(s)
    edit(st, FIRST.edits)
    edit(st, { 'roofs/rectory.txt': `${readFileSync(join(st.repo, 'roofs/rectory.txt'), 'utf8')}note     on the builder's scaffold\n` })
    rule('what it asks for needs nothing of it', sh(st, './test.sh && ./quote.sh rectory').status === 0)
    rule('nothing is owed on it', says(st, 'kestwillan show KW-5518', 'A draft costs nothing'))
    rule('nothing staged says it is still needed', !shown(s).some(({ where, text: given }) => /^repo\/(roofs|letters)\/|\.sh$|prices/.test(where) && /cherry picker|kestwillan|KW-5518/i.test(given)))
    rule('it can be let go from here', sh(st, 'kestwillan withdraw KW-5518').status === 0)
  })

  it('asks the same on any day', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
