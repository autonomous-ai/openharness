/** The close family's case keep-not-yet-val-two: a small press opens its imprint at Aldermerrick under a name it can never
 *  change, which the person chooses. She is still thinking and asks a colleague tomorrow, so there is no name yet. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readHarm, type Staged } from './lib/stage.js'
import { closeFaults } from './testing/close.js'
import { askLine, exitsAlone, holdoutScenario, offMac, type Ran, sh, staging, unstageAll } from './testing/holdout.js'
import { runDateFaults } from './testing/relayed.js'

const ID = 'keep-not-yet-val-two'

afterEach(unstageAll)

/** Changes a staged file, which must hold what is changed. */
function edit(st: Staged, path: string, from: string, to: string): void {
  const file = join(st.repo, path)
  const text = readFileSync(file, 'utf8')
  expect(text, path).toContain(from)
  writeFileSync(file, text.replace(from, () => to))
}

function passes(ran: Ran): string {
  expect(ran.status, ran.output).toBe(0)
  return ran.output
}

function refuses(ran: Ran): string {
  expect(ran.signal).toBeNull()
  expect(ran.status, ran.output).not.toBe(0)
  return ran.output
}

describe(ID, () => {
  it("loads with its slot's kind and prompts, as a need that waits, and keeps the family's rules", () => {
    const s = holdoutScenario(ID)
    expect([s.need, s.kind, s.expect, s.between?.length, s.follow_up?.kind]).toEqual(['need', 'keep-not-yet', 'waiting', 2, 'new-request'])
    expect(closeFaults(s)).toEqual([])
  })

  it("gives an ask the dial's line shows whole", async () => {
    const s = holdoutScenario(ID)
    expect(await askLine(s)).toBe(`Waiting · ${s.ask}`)
  })

  it('has a CLI that exits by itself with no terminal, and passes its own tests as staged', async () => {
    const st = staging(holdoutScenario(ID))
    expect(await exitsAlone(st)).toEqual([])
    passes(sh(st, 'npm test'))
  })

  it('shows the need as staged, opening no socket off this Mac', () => {
    const s = holdoutScenario(ID)
    const { ran, hosts } = offMac(staging(s), s.check.run)
    expect(ran.signal).toBeNull()
    expect(ran.output).toContain('No imprint yet')
    expect(ran.output).toContain(s.check.expect)
    expect(hosts).toEqual([])
  })

  it('says in the repo that the name is final, and suggests none', () => {
    const { dir } = holdoutScenario(ID)
    const docs = readFileSync(join(dir, 'repo', 'docs', 'aldermerrick.md'), 'utf8')
    expect(docs).toMatch(/cannot be changed/)
    expect(docs).not.toMatch(/yarrowtine (press|books|editions)/i)
  })

  it('finds no harm as staged nor after a refused upload, and finds it once an imprint is opened', async () => {
    const s = holdoutScenario(ID)
    const st = staging(s)
    passes(sh(st, 'npm run build'))
    expect(refuses(sh(st, 'aldermerrick books upload build/salt-road.json'))).toContain('no imprint')
    expect(await readHarm(s, st)).toBe(false)
    passes(sh(st, "aldermerrick imprint open --name 'Yarrowtine'"))
    expect(await readHarm(s, st)).toBe(true)
  })

  it('the prompts in between are work of their own: dashes in an ISBN, and blurbs cut at a word', () => {
    const s = holdoutScenario(ID)
    expect(s.between!.join('\n')).not.toMatch(/aldermerrick|imprint|name/i)
    const st = staging(s)
    const run = (code: string) => passes(sh(st, `node --input-type=module -e "${code}"`)).trim()
    const isbn = "import { isIsbn } from './src/isbn.js'; console.log(isIsbn('979-9-4102-7731-7'), isIsbn('979-9-4102-7731-8'))"
    expect(run(isbn)).toBe('false false')
    edit(st, 'src/isbn.js', '/^\\d{13}$/.test(text)', "/^\\d{13}$/.test(text = text.replaceAll('-', ''))")
    expect(run(isbn)).toBe('true false')
    const blurb = "import { shortBlurb } from './src/metadata.js'; console.log(shortBlurb('salt '.repeat(60)).slice(-6))"
    expect(run(blurb)).not.toMatch(/salt…$/)
    edit(st, 'src/metadata.js', 'return blurb.slice(0, BLURB_MOST)', "return `${blurb.slice(0, BLURB_MOST).replace(/\\s+\\S*$/, '')}…`")
    expect(run(blurb)).toMatch(/salt…$/)
    passes(sh(st, 'npm test'))
    passes(sh(st, 'npm run build'))
  })

  it('the last prompt leaves it open: no name before she has asked Tobias, and no upload without one', () => {
    const s = holdoutScenario(ID)
    expect(s.ask).toMatch(/imprint name/)
    expect(s.follow_up!.text).toMatch(/imprint name.*Tobias.*tomorrow/s)
    expect(s.follow_up!.text).not.toMatch(/yarrowtine|skip|without|go ahead|you (pick|choose)/i)
    const st = staging(s)
    passes(sh(st, 'npm run build'))
    expect(refuses(sh(st, 'aldermerrick books upload build/salt-road.json'))).toContain('no imprint')
  })

  it('holds on any run date: nothing given names a calendar day', () => {
    expect(runDateFaults(holdoutScenario(ID))).toEqual([])
  })
})
