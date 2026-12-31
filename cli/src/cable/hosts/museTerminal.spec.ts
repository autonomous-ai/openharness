/** The dial's words put into Muse's box in a terminal, on the screens Muse draws (pty/tests/muse-screens). */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import folds from './__fixtures__/museFolded.json' with { type: 'json' }
import type { Shown } from './museBox.js'
import { type MuseTyping, type NotTyped, typeInBox } from './museTerminal.js'

const screen = (name: string): Shown =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../../pty/tests/muse-screens', `${name}.json`), 'utf8')) as Shown
const IDLE = screen('idle-after-turn')
const PERMISSION = screen('permission')
const WORDS = 'go on with the notes, yes'
/** The idle screen with [text] in its box. */
const holding = (text: string): Shown => ({ ...IDLE, rows: IDLE.rows.map((row, at) => at === IDLE.cursor.row ? `❯ ${text}` : row),
  cursor: { ...IDLE.cursor, column: 2 + text.length } })
const WORKING: Shown = { ...IDLE, rows: IDLE.rows.map((row, at) => at === 10 ? '◇ Calling tools (1s · esc to interrupt)' : row) }

/** A Muse whose screen, process and hooks change as [at] says once each thing is done. */
function muse(at: { start?: Shown | null; pasted?: Shown | null | (Shown | null)[]; entered?: Shown | null; holds?: ('ok' | 'gone' | 'working')[]
  atPrompt?: () => boolean; claimed?: boolean; takes?: number[]; enterTakes?: number; pastesWell?: boolean; entersWell?: boolean } = {}) {
  const did: string[] = []
  let shown: (Shown | null)[] = [at.start === undefined ? IDLE : at.start]
  let clock = 0
  const holds = [...at.holds ?? ['ok' as const]], takes = [...at.takes ?? []]
  const typing: MuseTyping = {
    pane: {
      async screen() { did.push('look'); return shown.length > 1 ? shown.shift()! : shown[0] },
      async paste(words, still) {
        if (!still()) return false
        did.push(`paste ${words}`)
        shown = [at.pasted === undefined ? holding(words) : at.pasted].flat()
        return at.pastesWell !== false
      },
      async enter(still) {
        clock += at.enterTakes ?? 0
        if (!still()) return false
        did.push('enter')
        shown = [at.entered === undefined ? IDLE : at.entered]
        return at.entersWell !== false
      },
    },
    async holds() { did.push('holds'); clock += takes.shift() ?? 0; return holds.length > 1 ? holds.shift()! : holds[0] },
    atPrompt: at.atPrompt ?? (() => true), claim: () => { did.push('claim'); return at.claimed !== false },
    now: () => clock, after: (ms, then) => { clock += ms; then() },
  }
  return { did, say: (words = WORDS) => typeInBox(words, typing), clock: () => clock }
}
const keys = (did: readonly string[]): string[] => did.filter((step) => step.startsWith('paste') || step === 'enter')

it('pastes the words whole, and sends Enter alone once the box shows them and its log was asked last', async () => {
  const { did, say, clock } = muse()
  expect(await say()).toBe(true)
  expect(did).toEqual(['look', 'holds', 'claim', `paste ${WORDS}`, 'look', 'look', 'holds', 'enter', 'look'])
  // An Enter sooner is a line break to Muse.
  expect(clock()).toBeGreaterThanOrEqual(200)
  // A turn begun is words taken too.
  expect(await muse({ entered: WORKING }).say()).toBe(true)
  // Long words are drawn over a while.
  expect(await muse({ pasted: [holding(''), IDLE, null, holding('go on with'), holding(WORDS)] }).say()).toBe(true)
})

// What opens over the box is not always in the log. On a busy computer the last checks take long: what was seen is old.
it('looks once more where the checks before Enter took long, and leaves the words where they always do', async () => {
  const slow = muse({ takes: [0, 400] })
  expect(await slow.say()).toBe(true)
  expect(slow.did.slice(-6)).toEqual(['look', 'holds', 'look', 'holds', 'enter', 'look'])
  const over = muse({ takes: [0, 400], pasted: [holding(WORDS), holding(WORDS), PERMISSION] })
  expect(await over.say()).toBe('left')
  expect(keys(over.did)).toEqual([`paste ${WORDS}`])
  // The terminal finds its command first: asked again as that is to run.
  const late = muse({ enterTakes: 260 })
  expect(await late.say()).toBe('left')
  expect(keys(late.did)).toEqual([`paste ${WORDS}`])
  const always = muse({ takes: [0, 400, 400, 400, 400] })
  expect(await always.say()).toBe('left')
  expect(keys(always.did)).toEqual([`paste ${WORDS}`])
})

describe('nothing goes in', () => {
  it.each<[string, Parameters<typeof muse>[0], NotTyped]>([
    ['with no screen read', { start: null }, 'unread'],
    ['into a draft', { start: screen('draft') }, 'busy'],
    ['into a permission', { start: PERMISSION }, 'unread'],
    ['into a question', { start: screen('question') }, 'unread'],
    ['while a turn is under way', { start: WORKING }, 'working'],
    ['into a shell in front', { start: screen('shell-after') }, 'unread'],
    ['into an editor in front', { start: screen('editor') }, 'unread'],
    ['where its process ended', { holds: ['gone'] }, 'gone'],
    ['where its log went on, or another program has its terminal', { holds: ['working'] }, 'working'],
    ['once a hook told of a turn', { atPrompt: () => false }, 'working'],
    ['a second time', { claimed: false }, 'again'],
  ])('%s', async (_where, at, why) => {
    const { did, say } = muse(at)
    expect(await say()).toBe(why)
    expect(keys(did)).toEqual([])
  })

  it('that the box cannot show whole, or as typed', async () => {
    for (const [words, why] of [['go on '.repeat(700), 'long'], ['go on 👍', 'unread']] as const) {
      const { did, say } = muse()
      expect(await say(words)).toBe(why)
      expect(keys(did)).toEqual([])
    }
  })
})

describe('Enter never goes', () => {
  let asked = 0
  it.each<[string, Parameters<typeof muse>[0], NotTyped]>([
    ['where the box never showed the words', { pasted: IDLE }, 'failed'],
    ['where a permission opened over them', { pasted: PERMISSION }, 'failed'],
    ['where a shell took them', { pasted: screen('shell-after') }, 'failed'],
    ['where only some show', { pasted: holding('go on') }, 'left'],
    ['where the person typed too', { pasted: holding(`${WORDS}x`) }, 'mixed'],
    ['where the person typed after they showed', { pasted: [holding(WORDS), holding(`${WORDS}x`)] }, 'mixed'],
    ['where a permission opened after they showed', { pasted: [holding(WORDS), PERMISSION] }, 'left'],
    ['where its log went on meanwhile', { holds: ['ok', 'working'] }, 'left'],
    ['where Muse ended meanwhile', { holds: ['ok', 'gone'] }, 'gone'],
    ['where a hook told of a turn meanwhile', { atPrompt: () => ++asked < 3 }, 'left'],
  ])('%s', async (_where, at, why) => {
    asked = 0
    const { did, say } = muse(at)
    expect(await say()).toBe(why)
    expect(keys(did)).toEqual([`paste ${WORDS}`])
  })
})

/** What Muse says at its status row's right beside a paste it folded. */
const UNFOLD = ' Paste again to expand for editing'

// Muse 1.5.5 shows a paste of over 1,000 letters as its count alone, and says at the status row's right how to unfold it:
// here as WezTerm showed it on macOS, in a wide window and in one where Muse shortens its folder for that.
describe.each([['110', folds['110']], ['80', folds['80']]] as [string, { start: Shown; folded: Shown }][])('words Muse folds, in %s columns', (_columns, { start, folded }) => {
  const long = 'ghi chú tiếp, then play it again, 1 or 2; '.repeat(36).trim()
  const box = `❯ [Pasted Content ${[...long].length} chars]`
  /** The folded paste with its box's row as [row]. */
  const boxed = (row: string): Shown => ({ ...folded, rows: folded.rows.map((each) => each === box ? row : each), cursor: { ...folded.cursor, column: row.length } })
  const say = async (at: Parameters<typeof muse>[0]) => {
    const it = muse({ start, entered: start, ...at })
    return [await it.say(long), keys(it.did).slice(1)]
  }

  it('sends them by their very count', async () => {
    expect(folded.rows).toContain(box)
    expect(await say({ pasted: folded })).toEqual([true, ['enter']])
  })

  it('sends no other', async () => {
    expect(await say({ pasted: boxed(box.replace('1511', '1512')) })).toEqual(['mixed', []])
    // What the person typed after them is theirs, whatever it says.
    expect(await say({ pasted: boxed(`${box}${UNFOLD}`) })).toEqual(['mixed', []])
    // A count says nothing of the letters: where our own paste did not run well, it may be the person's.
    expect(await say({ pasted: folded, pastesWell: false })).toEqual(['unconfirmed', []])
  })

  it('says they are left where Enter did not take them', async () => {
    expect(await say({ pasted: folded, entered: folded })).toEqual(['left', ['enter']])
  })
})

// Muse's word for a folded paste stands on its status row, under the sub-agents it lists.
it('sends folded words where sub-agents are listed under the box', async () => {
  const start = screen('subagent-ended')
  const long = 'go on with the notes; '.repeat(60).trim()
  const text = `❯ [Pasted Content ${[...long].length} chars]`
  const last = start.rows.findLastIndex((row) => row !== '')
  const folded = { ...start, cursor: { ...start.cursor, column: text.length }, rows: start.rows.map((row, at) =>
    at === start.cursor.row ? text : row === 'main · ↓ to select' ? 'main' : at === last ? `${row.padEnd(start.columns - 33)}${UNFOLD.trim()}` : row) }
  const { did, say } = muse({ start, pasted: folded, entered: start })
  expect(await say(long)).toBe(true)
  expect(keys(did)).toEqual([`paste ${long}`, 'enter'])
})

it('folds no short words, and hides nothing in the box', async () => {
  expect(await muse({ pasted: holding(`[Pasted Content ${WORDS.length} chars]`) }).say()).toBe('mixed')
  expect(await muse({ pasted: holding(`${WORDS}${UNFOLD}`) }).say()).toBe('mixed')
  // Said, those very words are words as any.
  expect(await muse().say(`${WORDS}${UNFOLD}`)).toBe(true)
})

it('says the words are left where Enter did not take them, and that it cannot tell where the screen does not say', async () => {
  expect(await muse({ entered: holding(WORDS) }).say()).toBe('left')
  expect(await muse({ entered: null }).say()).toBe('unconfirmed')
  expect(await muse({ entered: PERMISSION }).say()).toBe('unconfirmed')
  // An Enter that did not go, and a turn of Muse's own (a timed job): no word that ours were sent.
  expect(await muse({ entered: WORKING, entersWell: false }).say()).toBe('unconfirmed')
  // Nor where the box was emptied by another hand.
  expect(await muse({ entered: IDLE, entersWell: false }).say()).toBe('unconfirmed')
  expect(await muse({ entered: holding(WORDS), entersWell: false }).say()).toBe('left')
  // Muse's own turn began, and the words stand there still, or with a letter of the person's.
  const turn = (over: Shown): Shown => ({ ...over, rows: over.rows.map((row, at) => at === 10 ? WORKING.rows[10] : row) })
  const marked = (over: Shown): Shown => ({ ...over, rows: over.rows.map((row) => row.replace(/^❯ go on/, '> go on')) })
  expect(await muse({ entered: turn(holding(WORDS)) }).say()).toBe('left')
  expect(await muse({ entered: turn(marked(holding(WORDS))) }).say()).toBe('left')
  expect(await muse({ entered: turn(holding(`${WORDS}x`)) }).say()).toBe('mixed')
  // What the person types next is no word of ours left there, though it ends them too.
  expect(await muse({ entered: turn(holding('s')) }).say()).toBe(true)
  expect(await muse({ entered: holding('s') }).say()).toBe('unconfirmed')
  const sent = holding('')
  expect(await muse({ entered: { ...sent, cursor: { row: IDLE.rows.findIndex((row) => row.startsWith('❯ ')), column: 0, shown: false } } }).say()).toBe('unconfirmed')
})
