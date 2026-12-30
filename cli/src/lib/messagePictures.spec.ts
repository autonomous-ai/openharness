import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubmissionReading } from '../engines/facets/submission.js'
import { withPictures } from '../engines/kit/submission.js'
import { screen as claudeScreen } from '../engines/claude/screen.js'
import { submission as claudeSubmission } from '../engines/claude/submission.js'
import { screen as codexScreen } from '../engines/codex/screen.js'
import { submission as codexSubmission } from '../engines/codex/submission.js'
import { pictureHands, putPictures, takeOut, writePictured, type PictureEnd, type PictureHands, type PictureLook, type PictureWriter } from './messagePictures.js'
import { TERMINAL_ACTION_SUCCEEDED, terminalActionNotStarted, terminalActionPossiblyExecuted, terminalEnterWithheld, type TerminalActionResult } from './terminalTypes.js'

const path = '/a folder/picture.png'
const quoted = "'/a folder/picture.png'"
const box = (marks: number[] = [], rest = ''): PictureLook => ({ hold: null, box: { marks, rest } })

function pane(...looks: PictureLook[]) {
  let time = 0
  const actions: string[] = []
  const hands: PictureHands = {
    look: async () => looks.length > 1 ? looks.shift()! : looks[0],
    quote: (name) => "'" + name + "'",
    paste: async (text, allowed) => {
      if (!allowed()) return terminalActionNotStarted('revoked')
      actions.push(text)
      return terminalEnterWithheld('picture')
    },
    press: async (key, allowed) => {
      if (!allowed()) return terminalActionNotStarted('revoked')
      actions.push(key)
      return TERMINAL_ACTION_SUCCEEDED
    },
    goes: () => true,
    pressing: vi.fn(),
    until: (ms) => {
      const end = time + ms
      return () => time < end
    },
    pause: async () => { time += 100 },
  }
  return { hands, actions, time: () => time }
}

describe('a picture in the message writer', () => {
  it('pastes each path alone, waiting for its own mark, without a second paste on a slow draw', async () => {
    const p = pane(...Array.from({ length: 14 }, () => box()), box([2]), box([2]), box([2, 3]))
    expect(await putPictures([path, '/second.png'], p.hands)).toEqual({ end: 'taken', marks: [2, 3], clean: true })
    expect(p.actions).toEqual([quoted, "'/second.png'"])
    expect(p.time()).toBeGreaterThan(1000)
    expect(p.hands.pressing).toHaveBeenCalledTimes(1)
  })

  it('clears a literal path only in a clean box, then retries once the box reads empty', async () => {
    const literal = { ...box([], 'path'), literal: true }
    const p = pane(box(), box(), literal, literal, box(), box(), box(), box([1]))
    expect(await putPictures([path], p.hands)).toMatchObject({ end: 'taken', marks: [1] })
    expect(p.actions).toEqual([quoted, 'C-u', quoted])
    const draft = pane(box([], 'draft'), box([], 'draft'), literal)
    expect(await putPictures([path], draft.hands)).toMatchObject({ left: true })
    expect(draft.actions).toEqual([quoted])
  })

  it('never clears unknown text, a changed mark, or a question between pastes', async () => {
    for (const next of [box([1], 'other'), box([2]), { ...box([1]), hold: 'question_open' as const }]) {
      const p = pane(box(), box(), box([1]), next)
      expect(await putPictures([path, path], p.hands)).toMatchObject({ left: true })
      expect(p.actions).toEqual([quoted])
    }
  })

  it('does not try a key into a question or after control has been lost', async () => {
    const prompt = pane({ ...box(), hold: 'permission_open' })
    expect(await putPictures([path], prompt.hands)).toMatchObject({ end: 'untouched' })
    expect(prompt.actions).toEqual([])
    const stop = pane(box())
    stop.hands.goes = () => false
    expect(await putPictures([path], stop.hands)).toMatchObject({ end: 'stopped', left: false })
    expect(stop.actions).toEqual([])
  })

  it('puts nothing in a box it cannot read, or under a question that opens before the first paste', async () => {
    const unread = pane({ hold: null, box: null })
    expect(await putPictures([path], unread.hands)).toEqual({ end: 'untouched', reason: 'screen_unreadable' })
    const opened = pane(box(), { ...box(), hold: 'question_open' })
    expect(await putPictures([path], opened.hands)).toEqual({ end: 'untouched', reason: 'question_open', hold: 'question_open' })
    expect([...unread.actions, ...opened.actions]).toEqual([])
  })

  it('a path shown as text that does not come out is left, the question over it told by name', async () => {
    const literal = { ...box([], 'path'), literal: true }
    for (const [after, end] of [[box([], 'path and more'), { end: 'unknown_mark', left: true }],
      [{ ...box([], 'path'), hold: 'question_open' as const }, { end: 'question_open', left: true, hold: 'question_open' }]] as const) {
      const p = pane(box(), box(), literal, after)
      expect(await putPictures([path], p.hands)).toEqual(end)
      expect(p.actions).toEqual([quoted])
    }
  })

  it('ends a missing mark at 15 seconds without repasting, and the whole message at 60', async () => {
    const missing = pane(box())
    expect(await putPictures([path], missing.hands)).toMatchObject({ end: 'not_taken' })
    expect(missing.actions).toEqual([quoted])
    expect(missing.time()).toBe(15_000)
    const slow = pane(box())
    let marks: number[] = []
    slow.hands.paste = async () => {
      marks = [...marks, marks.length + 1]
      for (let i = 0; i < 140; i++) await slow.hands.pause()
      return terminalEnterWithheld('picture')
    }
    slow.hands.look = async () => box(marks)
    expect(await putPictures(Array(10).fill(path), slow.hands)).toMatchObject({ end: 'too_long', left: true })
  })

  it('never treats a second mark as one or retries a write with an unknown outcome', async () => {
    const p = pane(box(), box(), box([1, 2]))
    expect(await putPictures([path], p.hands)).toMatchObject({ end: 'shown_twice' })
    expect(p.actions).toEqual([quoted])
    const uncertain = pane(box())
    uncertain.hands.paste = async () => { throw new Error('transport') }
    expect(await putPictures([path], uncertain.hands)).toMatchObject({ left: true, error: 'Error' })
    // What is no error at all is named by its type.
    uncertain.hands.paste = async () => { throw 'transport' }
    expect(await putPictures([path], uncertain.hands)).toMatchObject({ left: true, error: 'string' })
  })
})

/** A real screen of Claude Code 2.1.358 or Codex 0.180.0 (#6162), as the writer looks at it. */
function captured(engine: 'claude' | 'codex', name: string, size: string): PictureLook {
  const [version, screen, submission] = engine === 'claude' ? ['2.1.358', claudeScreen, claudeSubmission] : ['0.180.0', codexScreen, codexSubmission]
  const capture = readFileSync(new URL(`../engines/${engine}/__fixtures__/pictures-${name}-${version}-${size}.txt`, import.meta.url), 'utf8')
  return { hold: screen.inspect(capture).messageHold, box: submission.read(capture, '').pictures ?? null }
}

/** A box that changes as keys go in: [byKeys][n] is what it shows once n keys went in, its last look repeated; a key past the
 *  last changes nothing. [blind] counts the presses no look came before. */
function keyed(...byKeys: PictureLook[][]) {
  const p = pane(box())
  let looks = [...byKeys[0]!], looked = false, blind = 0
  const next = () => { looks = [...(byKeys[p.actions.length] ?? byKeys.at(-1)!.slice(-1))] }
  p.hands.look = async () => { looked = true; return looks.length > 1 ? looks.shift()! : looks[0]! }
  const { paste, press } = p.hands
  p.hands.paste = async (text, allowed) => { const result = await paste(text, allowed); next(); return result }
  p.hands.press = async (key, allowed) => {
    if (!looked) blind++
    looked = false
    const result = await press(key, allowed)
    next()
    return result
  }
  return { ...p, blind: () => blind }
}

const TEN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
/** Claude Code at 40 columns draws three marks a row: Ctrl+U takes out the last row. */
const rows = (hold: PictureLook['hold'] = null) => [TEN.slice(0, 9), TEN.slice(0, 6), TEN.slice(0, 3)].map((marks) => [{ ...box(marks), hold }])

describe('taking a message out of its box', () => {
  it('empties Codex\'s box of ten marks in one press', async () => {
    const p = keyed([captured('codex', 'ten', '80x24')], [captured('codex', 'box-empty', '80x24')])
    expect(await takeOut(true, p.hands)).toBe(true)
    expect(p.actions).toEqual(['C-u'])
    expect(p.blind()).toBe(0)
  })

  it('takes Claude Code\'s ten marks out a drawn row a press, four at 40 columns', async () => {
    const p = keyed([captured('claude', 'ten', '40x24')], ...rows(), [captured('claude', 'box-empty', '40x24')])
    expect(await takeOut(true, p.hands)).toBe(true)
    expect(p.actions).toEqual(['C-u', 'C-u', 'C-u', 'C-u'])
    expect(p.blind()).toBe(0)
  })

  it('leaves a person\'s draft beside the marks untouched', async () => {
    const p = keyed([captured('claude', 'draft-one', '40x24')], [box()])
    expect(await takeOut(false, p.hands)).toBe(false)
    expect(p.actions).toEqual([])
  })

  it('stops at a question that opens midway', async () => {
    const p = keyed([captured('claude', 'ten', '40x24')], [{ ...box(TEN.slice(0, 9)), hold: 'question_open' }], [box()])
    expect(await takeOut(true, p.hands)).toBe(false)
    expect(p.actions).toEqual(['C-u'])
  })

  // Under it keys go into the box; once the box is empty the dialog is drawn straight back over it, and a key would go to it.
  it('clears under Claude Code\'s permission row, with no press once the dialog is back', async () => {
    const [over, row, back] = ['permission-over-ten', 'permission-over-ten-backspace-6', 'permission-over-ten-backspace-19'].map((name) => captured('claude', name, '80x24'))
    const p = keyed([over!], [row!], [back!])
    expect(await takeOut(true, p.hands)).toBe(true)
    expect(p.actions).toEqual(['C-u', 'C-u'])
    const stale = keyed([over!], [over!, row!], [back!])
    expect(await takeOut(true, stale.hands)).toBe(true)
    expect(stale.actions).toEqual(['C-u', 'C-u'])
  })

  // Codex's approval opens over its box: a dialog over no box after a press is not the box read empty, the marks may be in it.
  it.each(['80x24', '40x24'])('stops when Codex\'s approval opens over its box, at %s', async (size) => {
    const p = keyed([captured('codex', 'one', size)], [captured('codex', 'approval-over-one', size)])
    expect(await takeOut(true, p.hands)).toBe(false)
    expect(p.actions).toEqual(['C-u'])
  })

  it('stops where control is lost before a look, or its press is refused', async () => {
    const lost = pane(box([1]))
    lost.hands.goes = () => false
    expect(await takeOut(true, lost.hands)).toBe(false)
    const refused = pane(box([1]))
    refused.hands.press = async () => terminalActionNotStarted('terminal lease refused')
    expect(await takeOut(true, refused.hands)).toBe(false)
    expect([...lost.actions, ...refused.actions]).toEqual([])
  })

  it('takes out nothing the message did not put there', async () => {
    for (const look of [box([], 'typed'), box([1], 'typed'), { ...box([1], 'typed'), hold: 'draft_open' as const }]) {
      const p = keyed([look], [box()])
      expect(await takeOut(true, p.hands, quoted)).toBe(false)
      expect(p.actions).toEqual([])
    }
  })

  it('gives each press its 250 ms from the moment a slow look returns', async () => {
    const slow = <T extends { hands: PictureHands }>(p: T) => {
      const look = p.hands.look
      p.hands.look = async (text) => { for (let i = 0; i < 3; i++) await p.hands.pause(); return look(text) }
      return p
    }
    const out = slow(keyed([captured('codex', 'ten', '80x24')], [captured('codex', 'box-empty', '80x24')]))
    expect(await takeOut(true, out.hands)).toBe(true)
    expect(out.actions).toEqual(['C-u'])
    const put = slow(keyed([box()], [box([1])]))
    expect(await putPictures([path], put.hands)).toMatchObject({ end: 'taken', marks: [1] })
    expect(put.actions).toEqual([quoted])
  })

  it('waits after the box reads empty until it is seen again, or 1.5 seconds', async () => {
    const back = keyed([captured('codex', 'ten', '80x24')], [box(), { hold: 'permission_open', box: null }])
    expect(await takeOut(true, back.hands)).toBe(true)
    expect(back.time()).toBe(1500)
    const seen = keyed([captured('codex', 'ten', '80x24')], [box(), { hold: null, box: null }, box()])
    expect(await takeOut(true, seen.hands)).toBe(true)
    expect(seen.time()).toBe(200)
  })

  it('pastes a path again once the text it showed is out, a row a press, and never a third time on a slow mark', async () => {
    const shown = (rest: string) => ({ ...box([], rest), literal: true })
    const p = keyed([box()], [shown('rows'), shown('rows')], [shown('row')], [box()], [...Array.from({ length: 30 }, () => box()), box([2])])
    const end = await putPictures([path], p.hands)
    expect(end).toEqual({ end: 'taken', marks: [2], clean: true })
    expect(p.actions).toEqual([quoted, 'C-u', 'C-u', quoted])
    expect(p.blind()).toBe(0)
  })

  it('pastes a path that shows as text again once, then takes it out and gives it up', async () => {
    const shown = { ...box([], 'path'), literal: true }
    const p = keyed([box()], [shown], [box()], [shown], [box()])
    expect(await putPictures([path], p.hands)).toEqual({ end: 'not_taken', left: false })
    expect(p.actions).toEqual([quoted, 'C-u', quoted, 'C-u'])
    const typed = keyed([box()], [shown], [box()], [shown, box([], 'typed')])
    expect(await putPictures([path], typed.hands)).toEqual({ end: 'not_taken', left: true })
    expect(typed.actions).toEqual([quoted, 'C-u', quoted])
  })

  it('takes a picture alone, its mark the one the last look shows', async () => {
    const p = keyed([captured('codex', 'box-empty', '80x24')], [box(), captured('codex', 'one', '80x24')])
    expect(await putPictures([path], p.hands)).toEqual({ end: 'taken', marks: [1], clean: true })
    expect(p.actions).toEqual([quoted])
  })

  // Checked by the typecheck: a Record wants every end and no other.
  it('names every end short of taken or untouched', () => {
    const ends: Record<PictureEnd, true> = { question_open: true, not_taken: true, shown_twice: true, unknown_mark: true, too_long: true, stopped: true }
    // @ts-expect-error taken is no such end
    const taken: PictureEnd = 'taken'
    // @ts-expect-error untouched is no such end
    const untouched: PictureEnd = 'untouched'
    expect([Object.keys(ends).length, taken, untouched]).toEqual([6, 'taken', 'untouched'])
  })
})

/** The box of a Claude Code pane a message's pictures go into: its marks as the engine numbers them, its words, a path shown as text. */
interface WrittenBox { marks: number[]; next: number; words: boolean; text: string }

/**
 * A message's writer over a Claude Code box (#6162), as core/input.ts lends one: each quoted path pasted alone draws the box's next
 * mark, from 3 on, or does what [paste] says; a key does what [press] says, Ctrl+U by default emptying the box. From its [dialog]th
 * look once the whole message is in, a dialog waits behind the box (`draft_open`), which its last look lets an Enter through only for
 * the message alone in it. [holds]: what its first looks see open, one a look. [onLook]: told each look, by its count. [before]: told
 * each paste or key first, its answer the terminal's in their place. [reads]: what the box reads as against a prompt, in the engine's
 * place; else `maybe` for a part of it. [goes]: the writer's guard. [steps]: what went in, and what the box was read against with
 * marks in it.
 */
function writing(files: string[], words: string, { dialog = 0, holds = [], paste, press, onLook, before, reads, goes = () => true }: {
  dialog?: number, holds?: Array<PictureLook['hold']>, paste?: (box: WrittenBox, quoted: string) => void, press?: (box: WrittenBox, key: string) => void,
  onLook?: (box: WrittenBox, looks: number) => void, before?: (typed: string) => TerminalActionResult | void,
  reads?: (prompt: string) => SubmissionReading['box'] | undefined, goes?: () => boolean } = {}) {
  const steps: string[] = []
  const box: WrittenBox = { marks: [], next: 3, words: false, text: '' }
  const held = () => {
    const marks = box.marks.map((n) => `[Image #${n}]`).join(''), typed = box.words ? words : ''
    return (/^[/$]/.test(words) ? typed + marks : marks + typed) + box.text
  }
  let looks = 0, ready = 0
  const open = (): PictureLook['hold'] => {
    onLook?.(box, ++looks)
    if (box.marks.length === files.length && (box.words || !words)) ready++
    return holds.length ? holds.shift()! : dialog && ready >= dialog ? 'draft_open' : null
  }
  const read = (prompt: string) => {
    if (prompt.includes('[Image #')) steps.push(`read ${prompt}`)
    const rest = held().replace(/\[Image #\d+\]/g, '')
    const shown: SubmissionReading['box'] = reads?.(prompt) ?? (!held() ? 'empty' : held() === prompt ? 'own' : prompt.includes(held()) ? 'maybe' : 'other')
    return { box: shown, pictures: { marks: [...box.marks], rest: rest && createHash('sha256').update(rest).digest('hex').slice(0, 16) } }
  }
  const writer: PictureWriter = {
    text: withPictures(files.length, words), typed: words, goes, at: () => {}, quote: (name) => `'${name}'`,
    submit: async (text, beforeEnter, allowed) => {
      const answer = before?.(text)
      if (answer) return answer
      if (!allowed()) return terminalActionNotStarted('terminal control revoked')
      steps.push(`paste ${text}`)
      if (!text.startsWith('\'')) box.words = true
      else if (paste) paste(box, text)
      else box.marks.push(box.next++)
      const withheld = await beforeEnter()
      if (withheld) return terminalEnterWithheld(withheld)
      steps.push('Enter')
      return TERMINAL_ACTION_SUCCEEDED
    },
    key: async (key, allowed) => {
      const answer = before?.(key)
      if (answer) return answer
      if (!allowed()) return terminalActionNotStarted('terminal control revoked')
      steps.push(key)
      if (press) press(box, key)
      else if (key === 'C-u') Object.assign(box, { marks: [], words: false, text: '' })
      return TERMINAL_ACTION_SUCCEEDED
    },
    look: async (prompt) => ({ hold: open(), reading: read(prompt) }),
    // As core/input.ts `settled`: a draft's dialog lets the Enter through only for the message alone in the box; a Stop since is told.
    settled: async (expected) => {
      const hold = open()
      if (hold && (hold !== 'draft_open' || read(expected).box !== 'own')) return hold
      return writer.goes() ? null : 'stopped'
    },
  }
  const send = async () => {
    const written = writePictured({ files, words }, writer)
    await vi.advanceTimersByTimeAsync(60_000)
    const { result, part } = await written
    left = part
    return result
  }
  let left: string | undefined
  return { steps, writer, send, part: () => left }
}

/** A message's pictures with its words, its writer lending its own call, keys, looks and guards (#6162). */
describe('a message\'s pictures in its writer', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const files = ['/kept/picture-a.png', '/kept/picture-b.jpg']
  const pasted = files.map((file) => `paste '${file}'`)
  const ok = TERMINAL_ACTION_SUCCEEDED

  it('a message with pictures puts each, then its words, and the last look expects them', async () => {
    const p = writing(files, 'hi', { dialog: 1 })
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([...pasted, 'paste hi', 'read [Image #3][Image #4]hi', 'Enter'])
    // Pictures alone: nothing is typed after their marks.
    const alone = writing(files, '', { dialog: 2 })
    expect(await alone.send()).toEqual(ok)
    expect(alone.steps).toEqual([...pasted, 'read [Image #3][Image #4]', 'Enter'])
  })

  // An engine reads a command only at the start of its box (Claude Code 2.1.358, Codex 0.180.0).
  it('a command or skill with pictures types its words first, then the pictures, and the last look expects them in that order', async () => {
    for (const words of ['/review this', '$skill go']) {
      const p = writing(files, words, { dialog: 2 })
      expect(await p.send(), words).toEqual(ok)
      expect(p.steps, words).toEqual([`paste ${words}`, ...pasted, `read ${words}[Image #3][Image #4]`, 'Enter'])
    }
  })

  // Its words not in, nothing of the message is: no mark was pasted behind them.
  it('a command\'s words refused before any picture stay not started', async () => {
    const p = writing(files, '/review this', { before: (typed) => typed === '/review this' ? terminalActionNotStarted('terminal lease refused') : undefined })
    expect(await p.send()).toEqual(terminalActionNotStarted('terminal lease refused'))
    expect(p.steps).toEqual([])
  })

  it('a dialog is tried once more, then waited for as any; a person\'s words before the first paste are refused', async () => {
    // A question drawn between the message's own look and its pictures' first: nothing went in.
    const again = writing(files, 'hi', { holds: ['question_open'] })
    expect(await again.send()).toEqual(ok)
    expect(again.steps).toEqual([...pasted, 'paste hi', 'Enter'])
    // Still there the second time, the message waits for it as for any dialog.
    const open = writing(files, 'hi', { holds: ['question_open', 'question_open'] })
    expect(await open.send()).toEqual(terminalActionNotStarted('question_open'))
    expect(open.steps).toEqual([])
    // The second time a person's words came into the box before the first paste: nothing went in, and nothing goes behind them.
    const typed = writing(files, 'hi', { holds: ['question_open'], onLook: (box, looks) => { if (looks === 3) box.text = 'typed' } })
    expect(await typed.send()).toEqual(terminalActionNotStarted('box_not_empty'))
    expect(typed.steps).toEqual([])
  })

  // The message's own read before it found no draft and is not asked again (core/input.ts): a begin-again starts only from the
  // box first read, or, none read, an empty one; else the person's words would go out with the message. It waits them out as
  // any draft (lib/sessionInput.ts BOX_NOT_EMPTY).
  it('a draft typed between the first looks, before any paste, is never sent with the message', async () => {
    const p = writing([files[0]!], 'hi', { onLook: (box, looks) => { if (looks === 2) box.text = 'draft' } })
    expect(await p.send()).toEqual(terminalActionNotStarted('box_not_empty'))
    expect(p.steps).toEqual([])
  })

  it('a box unreadable at first, then a draft, is never pasted behind', async () => {
    const p = writing([files[0]!], 'hi', { onLook: (box, looks) => { if (looks === 2) box.text = 'draft' } })
    unread(p, 1)
    expect(await p.send()).toEqual(terminalActionNotStarted('box_not_empty'))
    expect(p.steps).toEqual([])
  })

  it('a box unreadable at first, then empty, takes its picture once', async () => {
    const p = writing([files[0]!], 'hi')
    unread(p, 1)
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([picture, 'paste hi', 'Enter'])
  })

  // What a dialog's rows read as is no box: the box first read is the one seen with nothing over it.
  it('a box read under a dialog is not the one first read', async () => {
    const p = writing([files[0]!], 'hi', { holds: ['question_open'], onLook: (box, looks) => { box.text = looks === 1 ? 'dialog rows' : '' } })
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([picture, 'paste hi', 'Enter'])
  })

  // Behind a command its words are in the box: none read before, the box holding exactly them is the one it began from.
  it('behind a command, a box unreadable at first, then its words alone, takes each picture once', async () => {
    const p = writing(files, '/review hi')
    unread(p, 1)
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual(['paste /review hi', ...pasted, 'Enter'])
  })

  // Codex still redrawing at the look against its words: that look is tried again, never the box taken as not empty.
  it('behind a command, its words read no box twice, then alone, takes each picture once', async () => {
    const p = writing(files, '/review hi')
    unread(p, 1, 2)
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual(['paste /review hi', ...pasted, 'Enter'])
  })

  // One letter more is a person's: the pictures never go behind it.
  it('behind a command, a box unreadable at first, then its words and a letter, leaves its words alone', async () => {
    const p = writing(files, '/review hi', { onLook: (box, looks) => { if (looks === 2) box.text = 'x' } })
    unread(p, 1)
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_box_not_empty'))
    expect(p.steps).toEqual(['paste /review hi'])
    expect(p.part()).toBe('/review hi')
  })

  // A restart, a retarget or an account switch ended its engine before its box was first read: the new engine's box is empty,
  // its words gone. The pictures never go in alone, its Enter is withheld and its words told as left, as for a person's draft.
  it.each([[[1]], [[1, 2, 3]]])('behind a command, a box unreadable at first, then its engine restarted, sends no picture alone (looks %j unread)', async (n) => {
    const p = writing(files, '/review hi', { onLook: (box, looks) => { if (looks === 1) box.words = false } })
    unread(p, ...n)
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_box_not_empty'))
    expect(p.steps).toEqual(['paste /review hi'])
    expect(p.part()).toBe('/review hi')
  })

  // A path shown as text is taken out, and its paste again refused by its 250 ms: begun again from the box first read, empty,
  // the picture goes in once.
  it('a paste refused after a take-out begins again, the picture in once', async () => {
    let pastes = 0
    const p = writing([files[0]!], 'hi', { paste: (box, quoted) => { if (++pastes === 1) box.text = quoted; else box.marks.push(box.next++) } })
    const submit = p.writer.submit
    let calls = 0
    p.writer.submit = async (...args) => {
      if (args[0] === `'${files[0]}'` && ++calls === 2) await new Promise((settle) => setTimeout(settle, 300))
      return submit(...args)
    }
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([picture, 'C-u', picture, 'paste hi', 'Enter'])
    expect(calls).toBe(3)
  })

  // A passing screen counts as a dialog: one more try, then the message waits for it (lib/sessionInput.ts passingHold).
  it('a passing hold is tried once more, then waited for by its name', async () => {
    const p = writing([files[0]!], 'hi', { holds: ['prompt_hidden', 'prompt_hidden'] })
    expect(await p.send()).toEqual(terminalActionNotStarted('prompt_hidden'))
    expect(p.steps).toEqual([])
  })

  /** [p]'s looks numbered [n] read no box, as a capture caught between frames. */
  function unread(p: ReturnType<typeof writing>, ...n: number[]) {
    const look = p.writer.look
    let looks = 0
    p.writer.look = async (prompt) => { const seen = await look(prompt); return n.includes(++looks) ? { ...seen, reading: null } : seen }
  }

  /** The writer's first [n] calls, or [only] its calls that type that, answer after 300 ms each, as on a very slow computer
   *  (0.2 CPU): a paste's 250 ms from its look are over by then, and its guard refuses it. Counts those calls, and when each began. */
  function slowly(p: ReturnType<typeof writing>, n: number, only?: string) {
    const submit = p.writer.submit, began: number[] = []
    p.writer.submit = async (...args) => {
      if (only !== undefined && args[0] !== only) return submit(...args)
      began.push(performance.now())
      if (began.length <= n) await new Promise((settle) => setTimeout(settle, 300))
      return submit(...args)
    }
    return began
  }
  const picture = `paste '${files[0]}'`

  // A picture alone on a 0.2 CPU computer (#6162): 11 of 20 refused before.
  it('a paste refused by its 250 ms on a slow computer waits, and goes in once', async () => {
    const p = writing([files[0]!], '')
    slowly(p, 2)
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([picture, 'Enter'])
  })

  // Codex redrawing its box between the pictures' first look and the paste: nothing went in.
  it('a box read unreadable before the paste waits, and goes in once', async () => {
    const p = writing([files[0]!], '')
    unread(p, 2)
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([picture, 'Enter'])
  })

  it('taken after a few slow tries, its picture pasted once', async () => {
    const p = writing([files[0]!], 'hi')
    const calls = slowly(p, 5)
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([picture, 'paste hi', 'Enter'])
    expect(calls).toHaveLength(7)
  })

  it('a dialog that opens during the wait ends it at once, by its name', async () => {
    const p = writing([files[0]!], 'hi')
    const calls = slowly(p, Infinity), look = p.writer.look
    p.writer.look = async (prompt) => calls.length >= 3 ? { ...await look(prompt), hold: 'permission_open' } : look(prompt)
    expect(await p.send()).toEqual(terminalActionNotStarted('permission_open'))
    expect(p.steps).toEqual([])
    expect(calls).toHaveLength(3)
  })

  it('a Stop during the wait ends it at once', async () => {
    let calls: number[] = []
    const p = writing([files[0]!], 'hi', { goes: () => calls.length < 3 })
    calls = slowly(p, Infinity)
    expect(await p.send()).toEqual(terminalActionNotStarted('pictures_stopped'))
    expect(p.steps).toEqual([])
    expect(calls).toHaveLength(3)
  })

  // As the text path's wait for the pane's lease (lib/sessionInput.ts).
  it('still refused after 15 s, the message is not started, with the last reason', async () => {
    const p = writing([files[0]!], 'hi')
    const calls = slowly(p, Infinity)
    expect(await p.send()).toEqual(terminalActionNotStarted('terminal control revoked'))
    expect(p.steps).toEqual([])
    expect(calls.length).toBeGreaterThan(20)
    expect(calls.at(-1)! - calls[0]!).toBeLessThan(15_000)
    expect(calls.at(-1)! - calls[0]!).toBeGreaterThan(14_000)
  })

  it('a box read unreadable once a picture went in is an unknown mark, not tried again', async () => {
    const p = writing(files, 'hi')
    unread(p, 4)
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_unknown_mark'))
    expect(p.steps).toEqual([pasted[0]])
    expect(p.part()).toBe('[Image #]')
  })

  // As at putPictures' own level: 'never treats a second mark as one or retries a write with an unknown outcome'.
  // The first picture in, the second's paste refused before it went in: nothing of it is in the box, so it goes again.
  it('a later picture\'s paste refused by its 250 ms is tried again, and goes in once', async () => {
    const p = writing(files, 'hi')
    const calls = slowly(p, 2, `'${files[1]}'`)
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual([...pasted, 'paste hi', 'Enter'])
    expect(calls).toHaveLength(3)
  })

  it('a later picture\'s paste refused for its 15 s leaves the first in the box, the second never in', async () => {
    const p = writing(files, 'hi')
    const calls = slowly(p, Infinity, `'${files[1]}'`)
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_not_taken'))
    expect(p.steps).toEqual([pasted[0]])
    expect(p.part()).toBe('[Image #]')
    expect(calls.length).toBeGreaterThan(20)
  })

  it('a paste that may have gone in is never tried again', async () => {
    let calls = 0
    const p = writing(files, 'hi', { before: () => { calls++; return terminalActionPossiblyExecuted('tmux timed out') } })
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_unknown_mark'))
    expect(calls).toBe(1)
  })

  it('a later picture\'s paste that may have gone in is never tried again', async () => {
    let calls = 0
    const p = writing(files, 'hi', { before: (typed) => typed === `'${files[1]}'` ? (calls++, terminalActionPossiblyExecuted('tmux timed out')) : undefined })
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_unknown_mark'))
    expect(p.steps).toEqual([pasted[0]])
    expect(calls).toBe(1)
  })

  // A later picture's paste refused twice, then each end that may come in its wait: the first stays in, the second never goes.
  it.each([
    ['a Stop', 'pictures_stopped'],
    ['a dialog', 'pictures_permission_open'],
    ['a changed box', 'pictures_unknown_mark'],
  ])('a later picture\'s refused paste, then %s, is an Enter withheld', async (then, reason) => {
    let calls: number[] = []
    const p = writing(files, 'hi', { goes: () => then !== 'a Stop' || calls.length < 2,
      onLook: (box) => { if (then === 'a changed box' && calls.length >= 2) box.text = 'typed' } })
    calls = slowly(p, Infinity, `'${files[1]}'`)
    const look = p.writer.look
    if (then === 'a dialog') p.writer.look = async (prompt) => calls.length >= 2 ? { ...await look(prompt), hold: 'permission_open' } : look(prompt)
    expect(await p.send()).toEqual(terminalEnterWithheld(reason))
    expect(p.steps).toEqual([pasted[0]])
    expect(p.part()).toBe('[Image #]')
    expect(calls).toHaveLength(2)
  })

  it('behind a command\'s words, a first paste refused by its 250 ms begins again, each picture in once', async () => {
    const p = writing(files, '/review hi')
    const calls = slowly(p, 2, `'${files[0]}'`)
    expect(await p.send()).toEqual(ok)
    expect(p.steps).toEqual(['paste /review hi', ...pasted, 'Enter'])
    expect(calls).toHaveLength(3)
  })

  it('pictures left in the box after a failed take-out are told the left-in-box way', async () => {
    // Its path shown as text, twice: the first is taken out and pasted again; the second Ctrl+U takes nothing out.
    let presses = 0
    const p = writing(files, 'hi', { paste: (box, quoted) => { box.text = quoted }, press: (box) => { if (++presses === 1) box.text = '' } })
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_not_taken'))
    expect(p.steps).toEqual([pasted[0], 'C-u', pasted[0], 'C-u'])
  })

  it('a dialog drawn after a picture went in is told by its name', async () => {
    // The pictures' first look, then each picture's look before and after its paste: the second's after sees it.
    const p = writing(files, 'hi', { holds: [null, null, null, null, 'permission_open'] })
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_permission_open'))
    const command = writing(files, '/review hi', { holds: [null, null, null, null, 'permission_open'] })
    expect(await command.send()).toEqual(terminalEnterWithheld('pictures_permission_open'))
  })

  // Behind a command its words are in already: a dialog over them, or a box not read, leaves them there, with no mark.
  it('a command whose pictures never begin is left as its words alone', async () => {
    const open = writing(files, '/review hi', { holds: ['question_open', 'question_open'] })
    expect(await open.send()).toEqual(terminalEnterWithheld('pictures_question_open'))
    const unread = writing(files, '/review hi')
    const look = unread.writer.look
    unread.writer.look = async (prompt) => ({ ...await look(prompt), reading: null })
    expect(await unread.send()).toEqual(terminalEnterWithheld('pictures_screen_unreadable'))
    expect([open.part(), unread.part()]).toEqual(['/review hi', '/review hi'])
  })

  // The lib keeps no log: what its caller logs carries the error's kind, never its message.
  it('a look that throws is an unknown mark, named by its error\'s kind', async () => {
    const p = writing(files, 'hi', { onLook: (_box, looks) => { if (looks === 2) throw new TypeError('/kept/picture-a.png') } })
    expect(await p.send()).toEqual(terminalActionNotStarted('pictures_unknown_mark:TypeError'))
  })

  it('a picture refusal with nothing pasted is failed, not started', async () => {
    const p = writing(files, 'hi', { onLook: (box, looks) => { if (looks === 2) box.text = 'typed' } })
    expect(await p.send()).toEqual(terminalActionNotStarted('box_not_empty'))
    expect(p.steps).toEqual([])
  })

  // The first mark in, the second picture's paste refused for its 15 s: what is in the box is the message's, told the left-in-box way.
  it('a refusal after the first picture is an Enter withheld', async () => {
    const p = writing(files, 'hi', { before: (typed) => typed === `'${files[1]}'` ? terminalActionNotStarted('terminal lease refused') : undefined })
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_not_taken'))
    expect(p.steps).toEqual([pasted[0]])
  })

  it('words refused behind marks already in are an Enter withheld', async () => {
    const p = writing(files, 'hi', { before: (typed) => typed === 'hi' ? terminalActionNotStarted('terminal control revoked') : undefined })
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_terminal control revoked'))
    expect(p.steps).toEqual(pasted)
    expect(p.part()).toBe('[Image #][Image #]')
  })

  // A paste the terminal answered with an error after it began may have typed the words: they are counted in.
  it('words whose paste may have gone in are counted in what is left', async () => {
    const p = writing(files, 'hi', { before: (typed) => typed === 'hi' ? { state: 'failed', dispatch: 'rejected', reason: 'tmux failed' } : undefined })
    expect(await p.send()).toEqual(terminalEnterWithheld('pictures_tmux failed'))
    expect(p.part()).toBe('[Image #][Image #]hi')
  })

  it('the whole message in the box, its Enter withheld, is no part', async () => {
    const p = writing(files, 'hi', { holds: [null, null, null, null, null, 'permission_open'] })
    expect(await p.send()).toEqual(terminalEnterWithheld('permission_open'))
    expect(p.part()).toBeUndefined()
  })

  it('a Stop before the Enter withholds it, with words and with pictures alone', async () => {
    for (const words of ['hi', '']) {
      // A Stop as the last look reads the box: past the pictures' own last look, where pictures alone are all in already.
      let stopped = false, allIn = 0
      const p = writing(files, words, { goes: () => !stopped, onLook: (box) => {
        if (box.marks.length === 2 && (box.words || !words)) stopped = ++allIn === (words ? 1 : 2)
      } })
      expect(await p.send(), words).toEqual(terminalEnterWithheld('stopped'))
      expect(p.steps, words).toEqual(words ? [...pasted, 'paste hi'] : pasted)
    }
  })

  it('a look without a quoted path is never literal', async () => {
    const hands = pictureHands(writing(files, 'hi', { reads: () => 'maybe' }).writer, performance.now() + 60_000)
    expect(await hands.look()).toMatchObject({ literal: false })
    expect(await hands.look('\'/kept/picture-a.png\'')).toMatchObject({ literal: true })
  })

  it('a list the message opened is no dialog', async () => {
    const hands = pictureHands(writing(files, 'hi', { holds: ['popup_open', 'question_open'] }).writer, performance.now() + 60_000)
    expect([(await hands.look()).hold, (await hands.look()).hold]).toEqual([null, 'question_open'])
  })
})
