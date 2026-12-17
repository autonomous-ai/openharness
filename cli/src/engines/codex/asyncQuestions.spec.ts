import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { QueuedReading } from '../facets/screen.js'
import { stripAnsi } from '../kit/questionPane.js'
import { QUEUED_OF, QUEUED_OPTIONS, QUEUED_SENT, QUEUED_SUBMITTED, QUEUED_TEXT } from '../worker/screenProtocol.js'
import { isQueuedView, readQueued } from './asyncQuestions.js'
import { composerState } from './composer.js'
import { paneModal, questionPane, screen } from './screen.js'

/**
 * Codex queues a `request_user_input_async` question under its working line while the turn goes on (#5520). These are
 * real 0.175.0 and 0.174.0 captures on the local stub (__fixtures__/README.md): the two versions draw the same, a view
 * left on the last question has no `N of M` line, and Codex closes the view itself after the last answer. The
 * `-windows-` ones are the same steps through ConPTY: keys spelled `shift+←`, no rules round the composer, and the
 * working line can end `· Running hook`.
 */
const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/async-question-${name}.txt`, import.meta.url), 'utf8')
/** A capture with its escapes stripped, as the reader reads it: an edit to its words then meets no escape mid-line. */
const plain = (name: string) => stripAnsi(fixture(name))
/** Plain, with no line's trailing spaces, as the reader reads it: an edit can then anchor on a line's end. */
const bare = (name: string) => plain(name).split('\n').map((row) => row.trimEnd()).join('\n')
const CAPTURES = readdirSync(new URL('./__fixtures__/', import.meta.url))
  .flatMap((file) => /^async-question-(.+)\.txt$/.exec(file)?.[1] ?? [])
  .sort()

const DB = 'Which database should I use?'
const SHIP = 'Ship it today?'
const DB_OPTIONS = ['Postgres', 'SQLite', 'MySQL', 'Other']
const SHIP_OPTIONS = ['Yes', 'No', 'Other']
const NONE: QueuedReading = { line: null, message: false, view: null, submitted: [], sent: [] }
const line = (submitted: string[] = []): QueuedReading => ({ ...NONE, line: { key: 'S-Left' }, submitted })
const view = (title: string, of: { k: number; n: number } | null = null, submitted: string[] = [],
  mainPrompt: 'S-Right' | null = 'S-Right'): QueuedReading =>
  ({ ...NONE, view: { title, options: title === DB ? DB_OPTIONS : SHIP_OPTIONS, of, mainPrompt }, submitted })
const submitted = (...titles: string[]): QueuedReading => ({ ...NONE, submitted: titles })

/** What each capture shows of the queued block, as the pane draws it. */
const READINGS: Record<string, QueuedReading | undefined> = {
  'answered-0.174.0-100x30': submitted(DB),
  'answered-0.175.0-100x30': submitted(DB),
  'answered-0.175.0-80x24': submitted(DB),
  'answered-0.174.0-windows-100x30': submitted(DB),
  'answered-0.175.0-windows-100x30': submitted(DB),
  'answered-both-0.175.0-100x30': submitted(SHIP, DB),
  'answered-both-in-order-0.174.0-100x30': submitted(DB, SHIP),
  'answered-both-in-order-0.175.0-100x30': submitted(DB, SHIP),
  'answered-first-view-left-on-second-0.174.0-100x30': view(SHIP, null, [DB]),
  'answered-first-view-left-on-second-0.175.0-100x30': view(SHIP, null, [DB]),
  'answered-first-view-left-on-second-0.175.0-windows-100x30': view(SHIP, null, [DB]),
  // 0.174.0 on Windows sent the first answer to the model at once (`↪ Re: …` above the working line): no title waits
  // under `Messages to be submitted…`, and the view, left on the other question, has lost its `1 of 2`.
  'answered-first-delivered-view-on-second-0.174.0-windows-100x30': { ...view(SHIP), sent: [DB] },
  'answered-second-view-left-on-first-0.175.0-100x30': view(DB, null, [SHIP]),
  'back-to-queued-line-0.174.0-100x30': line([DB]),
  'back-to-queued-line-0.175.0-100x30': line([DB]),
  'back-to-queued-line-0.175.0-windows-100x30': line([DB]),
  'back-to-queued-line-two-calls-0.175.0-100x30': line(),
  'draft-answered-0.175.0-100x30': submitted(DB),
  'draft-opened-0.175.0-100x30': view(DB),
  'draft-queued-0.175.0-100x30': line(),
  'interrupted-0.175.0-100x30': undefined,
  'interrupted-0.175.0-80x24': undefined,
  'interrupted-0.174.0-windows-100x30': undefined,
  'interrupted-0.175.0-windows-100x30': undefined,
  'opened-0.174.0-100x30': view(DB),
  'opened-0.175.0-100x30': view(DB),
  'opened-0.175.0-80x24': view(DB),
  'opened-0.174.0-windows-100x30': view(DB),
  'opened-0.175.0-windows-100x30': view(DB),
  // Review Focus 1: `1 of 2`'s footer `⇧← next question` is never the queued line's key.
  'opened-1-of-2-0.174.0-100x30': view(DB, { k: 1, n: 2 }),
  'opened-1-of-2-0.175.0-100x30': view(DB, { k: 1, n: 2 }),
  'opened-1-of-2-0.175.0-80x24': view(DB, { k: 1, n: 2 }),
  'opened-1-of-2-0.175.0-windows-100x30': view(DB, { k: 1, n: 2 }),
  // Its working line ends `· Running hook`: the hook still runs as the view opens.
  'opened-1-of-2-0.174.0-windows-100x30': view(DB, { k: 1, n: 2 }),
  // Review Focus 1: `2 of 2`'s footer `⇧→ prev question` is never the `main prompt` key.
  'opened-2-of-2-0.175.0-100x30': view(SHIP, { k: 2, n: 2 }, [], null),
  'opened-other-0.175.0-100x30': view(DB),
  'opened-second-0.174.0-100x30': view(SHIP, null, [DB]),
  'opened-second-0.175.0-100x30': view(SHIP, null, [DB]),
  'opened-two-calls-1-of-2-0.175.0-100x30': view(DB, { k: 1, n: 2 }),
  'queued-0.174.0-100x30': line(),
  'queued-0.175.0-100x30': line(),
  'queued-0.175.0-80x24': line(),
  'queued-0.174.0-windows-100x30': line(),
  'queued-0.175.0-windows-100x30': line(),
  // Codex counts down the last 20 s of a 30 s timer on the queued line (`· 20s` to `· 1s`), then draws it plain again:
  // the question still waits, and nothing is sent or dropped as it ends (0.175.0 to 0.178.0 in runs, 0.174.0 by its source).
  'queued-countdown-20s-0.175.0-100x30': line(),
  'queued-countdown-12s-0.175.0-100x30': line(),
  'queued-countdown-9s-0.175.0-100x30': line(),
  'queued-countdown-9s-0.175.0-80x24': line(),
  'queued-countdown-9s-0.178.0-100x30': line(),
  'queued-countdown-1s-0.175.0-100x30': line(),
  'queued-countdown-ended-0.175.0-100x30': line(),
  'queued-two-in-one-call-countdown-0.175.0-100x30': line(),
  'queued-two-in-one-call-background-terminal-countdown-9s-0.175.0-80x24': line(),
  'queued-two-in-one-call-background-terminal-countdown-9s-0.178.0-80x24': line(),
  'queued-two-in-one-call-background-terminal-countdown-1s-0.175.0-80x24': line(),
  // Opened during the countdown: the view as ever, and the line back plain, its timer stopped by the opening.
  'opened-during-countdown-0.175.0-100x30': view(DB),
  'opened-1-of-2-during-countdown-0.175.0-100x30': view(DB, { k: 1, n: 2 }),
  'back-to-queued-line-countdown-stopped-0.175.0-100x30': line(),
  'answered-during-countdown-0.175.0-100x30': submitted(DB),
  'queued-message-0.175.0-100x30': { ...NONE, message: true },
  'queued-message-cleared-0.175.0-100x30': undefined,
  'queued-message-edited-0.175.0-100x30': undefined,
  'queued-two-calls-0.175.0-100x30': line(),
  'queued-two-in-one-call-0.174.0-100x30': line(),
  'queued-two-in-one-call-0.175.0-100x30': line(),
  'queued-two-in-one-call-0.175.0-80x24': line(),
  // Codex runs a command: its working line ends `· 1 background terminal running · /ps to …`, cut at the pane's edge.
  'queued-two-in-one-call-background-terminal-0.175.0-80x24': line(),
  'queued-two-in-one-call-background-terminal-minutes-0.175.0-80x24': line(),
  'queued-two-in-one-call-0.174.0-windows-100x30': line(),
  // Its working line ends `· Running hook`.
  'queued-two-in-one-call-0.175.0-windows-100x30': line(),
  'released-0.175.0-100x30': undefined,
  'released-0.175.0-80x24': undefined,
  // A hint whose key Harness cannot name (`⌥↑ to answer`): the line shows, and no key is pressed for it.
  'remapped-queued-0.175.0-100x30': { ...NONE, line: { key: null } },
  'remapped-skip-opened-0.175.0-100x30': view(DB),
  'skipped-second-two-calls-0.175.0-100x30': view(DB),
  'steer-0.175.0-100x30': undefined,
  'turn-ended-0.175.0-100x30': undefined,
}

/** The captures whose queued view is open over the composer: it reads `absent`. Every other capture draws its
 *  composer, which reads `ready`, framed by Codex 0.174+'s rules or not (#5572). */
const COMPOSER_ABSENT = new Set([
  'answered-first-delivered-view-on-second-0.174.0-windows-100x30',
  'answered-first-view-left-on-second-0.174.0-100x30',
  'answered-first-view-left-on-second-0.175.0-100x30',
  'answered-first-view-left-on-second-0.175.0-windows-100x30',
  'answered-second-view-left-on-first-0.175.0-100x30',
  'draft-opened-0.175.0-100x30',
  'opened-0.174.0-100x30',
  'opened-0.174.0-windows-100x30',
  'opened-0.175.0-100x30',
  'opened-0.175.0-80x24',
  'opened-0.175.0-windows-100x30',
  'opened-during-countdown-0.175.0-100x30',
  'opened-1-of-2-0.174.0-100x30',
  'opened-1-of-2-0.174.0-windows-100x30',
  'opened-1-of-2-during-countdown-0.175.0-100x30',
  'opened-1-of-2-0.175.0-100x30',
  'opened-1-of-2-0.175.0-80x24',
  'opened-1-of-2-0.175.0-windows-100x30',
  'opened-2-of-2-0.175.0-100x30',
  'opened-other-0.175.0-100x30',
  'opened-second-0.174.0-100x30',
  'opened-second-0.175.0-100x30',
  'opened-two-calls-1-of-2-0.175.0-100x30',
  'remapped-skip-opened-0.175.0-100x30',
  'skipped-second-two-calls-0.175.0-100x30',
])

/** `title` as the pane wraps it at `width` columns, two in: at the last space that fits, or mid-word. */
function wrapped(title: string, width: number, midWord: boolean): string[] {
  const cut = midWord ? width : title.lastIndexOf(' ', width)
  return [`  ${title.slice(0, cut).trimEnd()}`, `  ${title.slice(cut).trimStart()}`]
}

describe('a question queued while Codex works (#5520)', () => {
  it('reads every capture in the table, and the table holds every capture', () => {
    expect(CAPTURES).toEqual(Object.keys(READINGS).sort())
  })

  it.each(CAPTURES)('%s reads as the pane shows it', (name) => {
    const capture = fixture(name)
    expect(readQueued(capture)).toEqual(READINGS[name])
    expect(screen.inspect(capture).queued).toEqual(READINGS[name])
    expect(isQueuedView(capture)).toBe(!!READINGS[name]?.view)
  })

  it.each(CAPTURES)('%s is never a stopping question', (name) => {
    const capture = fixture(name)
    expect(questionPane(capture)).toBeNull()
    expect(screen.inspect(capture).question).toBeNull()
  })

  it.each(CAPTURES)('%s keeps the composer and dialog readings it had before the queued reader', (name) => {
    // Recorded on the base before any change: no dialog, and the composer `absent` under the opened view alone
    // (COMPOSER_ABSENT). The composer is read by its bold, so a capture saved as text, with no escapes, has none to
    // read: the background-terminal ones.
    const capture = fixture(name)
    if (capture.includes('\x1b')) expect(composerState(capture)).toBe(COMPOSER_ABSENT.has(name) ? 'absent' : 'ready')
    expect(paneModal(capture)).toBeNull()
  })

  it.each(['shift+←', 'shift + ←'])('reads the queued line\'s key spelled %s as Shift+Left', (spelling) => {
    expect(readQueued(plain('queued-0.175.0-100x30').replace('⇧←', spelling))).toEqual(line())
  })

  it.each(['shift+→', 'shift + →'])('reads the main prompt key spelled %s as Shift+Right', (spelling) => {
    expect(readQueued(plain('opened-0.175.0-100x30').replace('⇧→', spelling))).toEqual(view(DB))
  })

  it('reads a main prompt key Harness cannot name as none', () => {
    expect(readQueued(plain('opened-0.175.0-100x30').replace('⇧→ main prompt', '⌥m main prompt')))
      .toEqual(view(DB, null, [], null))
  })

  it('reads the working line while Codex runs several hooks (`· Running hooks`, in the 0.175.0 binary)', () => {
    const capture = plain('queued-two-in-one-call-0.175.0-windows-100x30')
    expect(capture).toContain('to interrupt) · Running hook\n')
    expect(readQueued(capture.replace('· Running hook\n', '· Running hooks\n'))).toEqual(line())
  })

  // Cut at the pane's edge anywhere: one column wider than the working line, Codex draws `)…`.
  it.each([
    ' · 1 background terminal running · /ps to view · /stop to close',
    ' · 2 background terminals running · /ps to view · /stop to close',
    ' · 1 background terminal running · /ps to vie…',
    ' · 1 backgr…',
    ' ·…',
    ' …',
    '…',
  ])('reads the working line with Codex\'s status after it, whole or cut: `)%s`', (status) => {
    const capture = bare('queued-0.175.0-100x30')
    expect(capture).toContain('esc to interrupt)\n')
    expect(readQueued(capture.replace('esc to interrupt)\n', `esc to interrupt)${status}\n`))).toEqual(line())
  })

  it('reads a view whose footer shows none of its own segments as the queued view, never a stopping question too', () => {
    // A pane too narrow for the footer's other hints: the view is still the one under the queued header.
    const capture = bare('opened-0.175.0-100x30').replace('  enter submit   ⌃] skip   ⇧→ main prompt', '  enter submit')
    expect(readQueued(capture)).toEqual(view(DB, null, [], null))
    expect(isQueuedView(capture)).toBe(true)
    expect(questionPane(capture)).toBeNull()
    expect(screen.inspect(capture).question).toBeNull()
  })

  it('reads nothing when the working line is gone: a layout no capture shows fails closed', () => {
    const capture = plain('queued-0.175.0-100x30').split('\n').filter((row) => !row.includes('Working (')).join('\n')
    expect(readQueued(capture)).toBeUndefined()
  })

  it('reads nothing when a line no capture shows sits in the block', () => {
    expect(readQueued(plain('queued-0.175.0-100x30').replace('? 1 question', '? 1 question, maybe'))).toBeUndefined()
  })

  // Inside the opened view and under either header, every line is one the captures show, each header once.
  it.each([
    ['a line between the view\'s title and its rows', 'opened-0.175.0-100x30', (c: string) => c.replace(`  ${DB}\n`, `  ${DB}\n\n  Pick one\n`)],
    ['a line over the view\'s title', 'opened-0.175.0-100x30', (c: string) => c.replace(`  ${DB}\n`, `  Pick one\n\n  ${DB}\n`)],
    ['a line among the view\'s rows', 'opened-0.175.0-100x30', (c: string) => c.replace('2. SQLite', '2. SQLite\n  Pick one')],
    ['a line between the view\'s rows and its footer', 'opened-0.175.0-100x30', (c: string) => c.replace('4. Other', '4. Other\n\n  Pick one')],
    ['`k of N` apart from its title', 'opened-1-of-2-0.175.0-100x30', (c: string) => c.replace(/( {2}1 of 2)\n/, '$1\n\n')],
    ['the rows numbered from 2', 'opened-0.175.0-100x30', (c: string) => c.replace('› 1. Postgres', '› 2. Postgres')],
    ['the submitted header worded otherwise', 'answered-0.175.0-100x30', (c: string) => c.replace('and send immediately)', 'and send it now)')],
    ['a line wrapped under the submitted header past its end', 'answered-0.175.0-80x24', (c: string) => c.replace('  immediately)\n', '  immediately)\n  and more\n')],
    ['the queued header twice', 'queued-0.175.0-100x30', (c: string) => c.replace('• Queued follow-up inputs\n', '• Queued follow-up inputs\n• Queued follow-up inputs\n')],
    ['the submitted header twice', 'answered-0.175.0-100x30', (c: string) => c.replace(/(• Messages to be submitted[^\n]*\n)/, '$1$1')],
    ['the submitted header under the queued one', 'back-to-queued-line-0.175.0-100x30', (c: string) => c
      .replace(/(• Messages to be submitted[^\n]*\n(?:.*\n)*?)(• Queued follow-up inputs\n(?:.*\n)*?)(\n─)/, '$2$1$3')],
    ['a countdown worded otherwise', 'queued-countdown-9s-0.175.0-100x30', (c: string) => c.replace('? 1 question · 9s', '? 1 question · 9 s')],
    ['a countdown in minutes', 'queued-countdown-9s-0.175.0-100x30', (c: string) => c.replace('? 1 question · 9s', '? 1 question · 1m 9s')],
    ['the queued line twice', 'queued-0.175.0-100x30', (c: string) => c.replace(/( {2}\? 1 question\n {4}⇧← to answer\n)/, '$1$1')],
  ])('reads nothing with %s', (_name, name, edit) => {
    const capture = edit(bare(name))
    expect(capture).not.toBe(bare(name))
    expect(readQueued(capture)).toBeUndefined()
  })

  describe('a title the pane wraps (Review Focus 3)', () => {
    const title = 'Which database should I use for the new billing service, given the load we expect over the next year?'.padEnd(120, '!')
    const opened = (rows: string[]) => plain('opened-0.175.0-80x24').replace(`  ${DB}`, rows.join('\n'))

    it('joins a title wrapped at a space', () => {
      expect(title).toHaveLength(120)
      expect(readQueued(opened(wrapped(title, 78, false)))?.view?.title).toBe(title)
    })

    it('never reads a title broken mid-word as the whole one', () => {
      const read = readQueued(opened(wrapped(title, 78, true)))?.view?.title
      expect(read).toBeTruthy()
      expect(read).not.toBe(title)
    })
  })

  it('joins an option the pane wraps onto the next line, under its label', () => {
    const label = 'SQLite, a single file beside the service that needs no server of its own and no one to run it'
    const cut = label.lastIndexOf(' ', 80 - 7)
    const capture = bare('opened-0.175.0-80x24').replace('    2. SQLite', `    2. ${label.slice(0, cut)}\n       ${label.slice(cut + 1)}`)
    expect(readQueued(capture)?.view?.options).toEqual(['Postgres', label, 'MySQL', 'Other'])
  })

  it('joins a submitted title the pane wraps', () => {
    const title = 'Which database should I use for the new billing service, given the load we expect over the next year?'
    const cut = title.lastIndexOf(' ', 70)
    const capture = plain('answered-0.175.0-80x24')
      .replace(`  ↳ > ${DB}`, [`  ↳ > ${title.slice(0, cut)}`, `    ${title.slice(cut + 1)}`].join('\n'))
    expect(readQueued(capture)).toEqual(submitted(title))
  })

  it('masks a key in a title and an option as the hook masks them', () => {
    const key = `sk-${'a1B2c3D4'.repeat(3)}`
    const capture = plain('opened-0.175.0-100x30').replace(`  ${DB}`, `  Use ${key}?`).replace('2. SQLite', `2. ${key}`)
    expect(readQueued(capture)?.view).toMatchObject({ title: 'Use [secret]?', options: ['Postgres', '[secret]', 'MySQL', 'Other'] })
  })

  describe('the titles Codex sent to the model at once (`↪ Re: <title>` above the working line)', () => {
    const DELIVERED = 'answered-first-delivered-view-on-second-0.174.0-windows-100x30'
    /** The delivered capture with its queued block gone: the answer sent, nothing else waiting. */
    const alone = () => bare(DELIVERED).replace(/\n• Queued follow-up inputs\n[^]*$/, '\n')
    const sentAs = (...titles: string[]) => (capture: string) =>
      capture.replace(`↪ Re: ${DB}\n\n  SQLite\n`, titles.map((title) => `↪ Re: ${title}\n\n  SQLite\n\n`).join(''))

    it('reads them alone, with no block, as the answer that went in', () => {
      expect(readQueued(alone())).toEqual({ ...NONE, sent: [DB] })
    })

    it('reads them oldest first, and only the newest the core takes', () => {
      expect(readQueued(sentAs(DB, SHIP)(alone()))).toEqual({ ...NONE, sent: [DB, SHIP] })
      const many = Array.from({ length: QUEUED_SENT + 1 }, (_, i) => `Question ${i}?`)
      expect(readQueued(sentAs(...many)(alone()))).toEqual({ ...NONE, sent: many.slice(1) })
    })

    it('reads only this turn\'s: none from over the prompt that started it, or a steer since', () => {
      expect(readQueued(alone().replace(/(\n◦ Working)/, '\n› steer text\n$1'))).toBeUndefined()
    })

    it('reads none the captures never show: one with a line right under it', () => {
      expect(readQueued(alone().replace(`↪ Re: ${DB}\n\n`, `↪ Re: ${DB}\n  and more\n\n`))).toBeUndefined()
    })

    it('reads none with a working line gone, as after the turn', () => {
      expect(readQueued(alone().replace(/◦ Working[^\n]*\n/, ''))).toBeUndefined()
    })

    it('masks a key in one as the hook masks it', () => {
      const key = `sk-${'a1B2c3D4'.repeat(3)}`
      expect(readQueued(alone().replace(`↪ Re: ${DB}`, `↪ Re: Use ${key}?`))?.sent).toEqual(['Use [secret]?'])
    })
  })

  describe('the bounds the core takes (engines/worker/screenProtocol.ts)', () => {
    const titles = (count: number) => bare('answered-0.175.0-100x30').replace(`  ↳ > ${DB}`, Array(count).fill(`  ↳ > ${DB}`).join('\n'))
    const options = (count: number) => bare('opened-0.175.0-100x30').replace(/ {2}› 1\. Postgres\n(?: {4}\d\. .*\n)+/,
      Array.from({ length: count }, (_, i) => `  ${i ? ' ' : '›'} ${i + 1}. Option ${i + 1}\n`).join(''))
    const titled = (title: string) => bare('opened-0.175.0-100x30').replace(`  ${DB}\n`, `  ${title}\n`)
    const counted = (k: number, n: number) => bare('opened-1-of-2-0.175.0-100x30').replace('  1 of 2\n', `  ${k} of ${n}\n`)

    it('reads them up to the bounds', () => {
      expect(readQueued(titles(QUEUED_SUBMITTED))).toEqual(submitted(...Array<string>(QUEUED_SUBMITTED).fill(DB)))
      expect(readQueued(options(QUEUED_OPTIONS))?.view?.options).toHaveLength(QUEUED_OPTIONS)
      expect(readQueued(titled('x'.repeat(QUEUED_TEXT)))?.view?.title).toHaveLength(QUEUED_TEXT)
      expect(readQueued(counted(QUEUED_OF, QUEUED_OF))?.view?.of).toEqual({ k: QUEUED_OF, n: QUEUED_OF })
    })

    it.each([
      ['submitted titles', () => titles(QUEUED_SUBMITTED + 1)],
      ['options', () => options(QUEUED_OPTIONS + 1)],
      ['a title\'s characters', () => titled('x'.repeat(QUEUED_TEXT + 1))],
      ['a sent title\'s characters', () => bare('answered-first-delivered-view-on-second-0.174.0-windows-100x30')
        .replace(`↪ Re: ${DB}`, `↪ Re: ${'x'.repeat(QUEUED_TEXT + 1)}`)],
      ['an option\'s characters', () => bare('opened-0.175.0-100x30').replace('2. SQLite', `2. ${'x'.repeat(QUEUED_TEXT + 1)}`)],
      ['the questions counted', () => counted(1, QUEUED_OF + 1)],
      ['the place counted', () => counted(3, 2)],
      ['a place before the first', () => counted(0, 2)],
    ])('reads nothing one past them: %s', (_name, capture) => {
      expect(readQueued(capture())).toBeUndefined()
    })

    it('reads nothing with a control character in a title', () => {
      expect(readQueued(titled('Ship\u0007 it?'))).toBeUndefined()
    })
  })
})
