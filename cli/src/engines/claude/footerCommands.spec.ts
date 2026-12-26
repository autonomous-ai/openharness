/**
 * How many commands Claude Code's own footer says still run once its turn is over (#6127), read where the process table
 * can't tell: on Windows. On real screens of 2.1.357 (`__fixtures__/background-*`); a screen made from one says so.
 */
import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screenLines } from '../kit/composer.js'
import { backgroundCommands } from './activity.js'
import { screen } from './screen.js'

vi.mock('../kit/composer.js', async (original) => {
  const kit = await original<typeof import('../kit/composer.js')>()
  return { ...kit, screenLines: vi.fn(kit.screenLines) }
})

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/background-${name}.txt`, import.meta.url), 'utf8')
const SHELL = fixture('shell-2.1.357-130x40'), NONE = fixture('none-2.1.357-130x40')
const plain = (row: string) => stripVTControlCharacters(row).trimEnd()
/** [capture] with [change] made to its rows; `at` is the last row that matches. */
const redrawn = (capture: string, change: (rows: string[], at: (row: RegExp) => number) => void): string => {
  const rows = capture.split('\n')
  change(rows, (row) => {
    const found = rows.findLastIndex((line) => row.test(plain(line)))
    expect(found, String(row)).toBeGreaterThanOrEqual(0)
    return found
  })
  return rows.join('\n')
}
const FOOTER = /^ {2}[⏵⏸]/, BOX = /^❯$/
const withFooter = (row: string, capture = SHELL) => redrawn(capture, (rows, at) => { rows[at(FOOTER)] = row })
/** [rows] at the end of the answer, over the box. */
const saying = (capture: string, ...rows: string[]) => redrawn(capture, (lines, at) => { lines.splice(at(/^● Done\.$/) + 1, 0, ...rows) })

describe('the commands Claude Code\'s footer says still run', () => {
  it.each([
    ['shell-2.1.357-130x40', 1], ['shell-2.1.357-42x24', 1],
    // Its sub-agent ended its own turn to wait for a shell; the list under the footer says so too, and is not counted.
    ['subagent-waiting-2.1.357-130x40', 1],
    ['shell-monitor-2.1.357-130x40', 2], ['shell-monitor-2.1.357-42x24', 2],
  ])('%s: %i', (name, count) => {
    expect(screen.inspect(fixture(name))).toMatchObject({ background: count, busy: false })
  })

  // A shell beside a sub-agent at work is `2 background tasks`, cut to `2 backgroun` at 34 columns.
  it.each([
    'none-2.1.357-130x40', 'subagent-2.1.357-130x40', 'shell-subagent-2.1.357-130x40', 'shell-subagent-2.1.357-34x24',
  ])('%s: says none', (name) => {
    expect('background' in screen.inspect(fixture(name))).toBe(false)
  })

  it.each([
    ['  ⏵⏵ auto mode on · 2 shells · ← for agents · ↓ to manage', 2],
    ['  ⏵⏵ auto mode on · 1 monitor · ↓ to manage', 1],
    ['  ⏵⏵ auto mode on · 2 shells, 3 monitors · ↓ to manage', 5],
    ['  ⏵⏵ auto mode on · 100 shells · ↓ to manage', 100],
    ['  ⏵⏵ auto mode on · 100 shells, 1 monitor', 101],
    ['  ⏸ manual mode on · 1 shell', 1],
    ['  ? for shortcuts · 1 shell', 1],
  ])('%s', (row, count) => {
    expect(screen.inspect(withFooter(row)).background).toBe(count)
  })

  it.each([
    ['a word it doesn\'t know', '  ⏵⏵ auto mode on · 1 worker · ← for agents'],
    ['a count cut at the pane\'s edge', '  ⏵⏵ bypass permissions on · 1 sh…'],
    ['its second count cut there', '  ⏵⏵ bypass permissions on · 1 shell, 1 mon…'],
    ['a shell beside a word it doesn\'t know', '  ⏵⏵ auto mode on · 1 shell, 1 worker · ↓ to manage'],
    ['a shell and a sub-agent at work', '  ⏵⏵ auto mode on · 2 background tasks · ↓ to manage'],
    ['words that only hold a count', '  ⏵⏵ auto mode on · 1 shell command · ↓ to manage'],
    ['a row that is not its footer', '  1 shell · 2 monitors'],
  ])('says none from %s', (_what, row) => {
    expect(screen.inspect(withFooter(row)).background).toBeUndefined()
  })

  // Every look at an idle Claude Code comes here, and most have nothing left running.
  it('takes no screen apart that names no shell and no monitor', () => {
    vi.mocked(screenLines).mockClear()
    expect(backgroundCommands(NONE)).toBe(0)
    expect(screenLines).not.toHaveBeenCalled()
    expect(backgroundCommands(SHELL)).toBe(1)
    expect(screenLines).toHaveBeenCalled()
  })

  // Made from the capture with no command left.
  it('counts nothing outside its own footer', () => {
    const row = '  ⏵⏵ auto mode on · 1 shell · ↓ to manage', rule = '─'.repeat(130)
    const count = (capture: string) => screen.inspect(capture).background
    expect(count(saying(NONE, row))).toBeUndefined()
    // Its whole box quoted, as an answer draws it.
    expect(count(saying(NONE, ...[rule, '❯ ', rule, row].map((line) => `  ${line}`)))).toBeUndefined()
    expect(count(redrawn(NONE, (rows, at) => { rows.splice(at(BOX), 1, '❯ why does it say', row) }))).toBeUndefined()
    // The person's own status line, over Claude Code's row, even one drawn like it.
    for (const own of ['  main · 1 shell', '  ⏵⏵ mine · 1 shell']) {
      expect(count(redrawn(NONE, (rows, at) => { rows.splice(at(FOOTER), 0, own) }))).toBeUndefined()
    }
    // Its list of what runs, open in the box's place; and the row with no box over it.
    expect(count(redrawn(SHELL, (rows, at) => { rows.splice(at(BOX), 3, '  w', '  shell', '', '  Status:   running') }))).toBeUndefined()
    expect(count(redrawn(SHELL, (rows, at) => { rows.splice(at(BOX) - 1, 3) }))).toBeUndefined()
  })

  it('counts under a status line of the person\'s, and with a draft in the box', () => {
    expect(screen.inspect(redrawn(SHELL, (rows, at) => { rows.splice(at(FOOTER), 0, '  main · 3 shells') })).background).toBe(1)
    expect(screen.inspect(redrawn(SHELL, (rows, at) => { rows[at(BOX)] = '❯ half a thought' })).background).toBe(1)
  })

  // Made from the capture: an answer's row starts with its `●`, or two columns in.
  it.each([
    ['says that it waits', redrawn(SHELL, (rows, at) => { rows[at(/^✻ /)] = '● Waiting for 1 background agent to finish' })],
    ['ends in a list with a spinner\'s words', saying(SHELL, '  * Building the app…')],
  ])('counts under an answer that %s', (_what, capture) => {
    expect(screen.inspect(capture)).toMatchObject({ background: 1, busy: false })
  })

  it.each(['✻ Cooked for 4s', '✻ Sautéed for 1m 9s · done 3:48 AM', '✻ Baked for 1h 0m 2s ·'])('counts once its turn is over: %s', (row) => {
    expect(screen.inspect(redrawn(SHELL, (rows, at) => { rows[at(/^✻ /)] = row })).background).toBe(1)
  })

  // Made from the capture, with the spinner of Claude Code 2.1.351 (`teammate-network-host-*`): no capture shows a turn at
  // work beside a shell of an earlier one. The blank rows between the conversation and the box at the pane's bottom stay.
  describe('while a turn is at work', () => {
    const SPINNER = '✻ Pondering… (12s · ↓ 15 tokens)'
    const working = (capture: string, spinner: string, ...under: string[]) => redrawn(capture, (rows, at) => { rows.splice(at(/^✻ /), 1, spinner, ...under) })

    it('the captures have what each case replaces', () => {
      expect(screen.inspect(SHELL).busy).toBe(false)
      expect(screen.inspect(working(SHELL, SPINNER)).background).toBeUndefined()
    })

    it.each([
      ['with a draft in the box', redrawn(working(SHELL, SPINNER), (rows, at) => { rows[at(BOX)] = '❯ half a thought' })],
      ['in a tall window', working(SHELL, SPINNER) + '\n'.repeat(60)],
      ['its sub-agents listed under the footer', redrawn(working(SHELL, SPINNER), (rows, at) => {
        rows.splice(at(FOOTER) + 1, 0, '', '  ● main', ...Array.from({ length: 14 }, (_, n) => `  ◯ general-purpose  h${n}`))
      })],
      ['its spinner pushed off by a long list, a draft in the box', withFooter('  ⏵⏵ auto mode on · 1 shell · esc to interrupt',
        redrawn(working(SHELL, SPINNER, ...Array.from({ length: 20 }, (_, n) => `  ◻ step ${n}`)), (rows, at) => { rows[at(BOX)] = '❯ half a thought' }))],
      ['a spinner it doesn\'t know, by its `esc to interrupt`', redrawn(SHELL, (rows, at) => { rows.splice(at(BOX) - 1, 0, '  Compacting · esc to interrupt') })],
      ['a sub-agent still at work', working(SHELL, '✻ Waiting for 1 background agent to finish')],
      ['a name with a path in it', working(SHELL, '✻ Fixing lib/foo.ts… (12s · ↓ 15 tokens)')],
      ['its spinner wrapped in a narrow pane', working(SHELL, '✻ Pondering… (12s · ↓ 15', '  tokens)')],
      ['a quote in the answer over it', working(SHELL, '  > run it again', '', '✻ Pondering… (12s · esc to interrupt)')],
      ['a sub-agent at work, the row wrapped', working(SHELL, '✻ Waiting for 1 background agent', '  to finish')],
      ['sub-agents at work, the row going on', working(SHELL, '✻ Waiting for 2 background agents to finish · 12s')],
      ['a spinner it doesn\'t know, its hint cut', withFooter('  ⏵⏵ auto mode on · 1 shell · esc to inter…')],
      ['a spinner it doesn\'t know, its hint cut short', withFooter('  ⏵⏵ auto mode on · 1 shell · esc t')],
      ['a spinner it doesn\'t know, its hint cut to two letters', withFooter('  ⏵⏵ auto mode on · 1 shell · es')],
      ['a spinner it doesn\'t know, its hint cut to one', withFooter('  ⏵⏵ auto mode on · 1 shell · e…')],
    ])('says none %s', (_what, capture) => {
      expect(screen.inspect(capture).background).toBeUndefined()
    })
  })

  describe('on Windows, where its box is drawn with `>`', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    afterEach(() => { Object.defineProperty(process, 'platform', platform) })

    it('reads the same footer', () => {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const windows = (capture: string) => redrawn(capture, (rows, at) => { const box = at(BOX); rows[box] = rows[box].replace('❯', '>') })
      expect(screen.inspect(windows(SHELL)).background).toBe(1)
      expect(screen.inspect(windows(fixture('shell-2.1.357-42x24'))).background).toBe(1)
      expect(screen.inspect(windows(NONE)).background).toBeUndefined()
    })
  })
})

/**
 * What a Stop reads of Claude Code's own turn (#6216), on real screens of 2.1.358 with a turn running (`__fixtures__/stop-*`);
 * a screen made from one says so. `busy` can't tell it: sub-agents are busy too, and `esc to interrupt` leaves the footer once
 * the box holds a word.
 */
describe('Claude Code\'s own turn, as a Stop reads it', () => {
  const stop = (name: string, size = '80x24') => readFileSync(new URL(`./__fixtures__/stop-${name}-2.1.358-${size}.txt`, import.meta.url), 'utf8')
  const DRAFTED = stop('draft'), spinner = /^[✢✳✶✻✽·] /
  /** [DRAFTED] with its spinner's row drawn as [rows]. */
  const spun = (...rows: string[]) => redrawn(DRAFTED, (lines, at) => { lines.splice(at(spinner), 1, ...rows) })

  it.each(['draft', 'list-closed', 'vim-insert', 'vim-normal', 'scrolled', 'queued', 'queued-next'])('%s: drawn', (name) => {
    expect(screen.inspect(stop(name)).turn).toEqual({ drawn: true })
  })

  it.each(['vim-ended', 'permission-esc', 'subagents-ended'])('%s: over, its box empty', (name) => {
    expect(screen.inspect(stop(name)).turn).toEqual({ drawn: false, empty: true })
  })

  it('over, with words in the box', () => {
    expect(screen.inspect(stop('draft-ended')).turn).toEqual({ drawn: false })
  })

  // Made from the captures. Over is said only on a screen that shows it: no row of its own over the box, a footer whose end is
  // cut, or a wait it doesn't know may each hide a turn at work.
  it.each([
    ['its steps fill a pane that cuts its footer', { drawn: null }, redrawn(stop('vim-ended'), (rows, at) => {
      const box = at(BOX) - 1; rows.splice(0, box, ...Array.from({ length: box }, (_, n) => `  ◻ step ${n}`)); rows[at(FOOTER)] = '  ⏸ manual mode on · 1 shell · ← for ag…' })],
    ['its steps fill the pane, with words in the box', { drawn: null }, redrawn(stop('draft-ended'), (rows, at) => { const box = at(/^❯/) - 1; rows.splice(0, box, ...Array.from({ length: box }, (_, n) => `  ◻ step ${n}`)) })],
    ['no footer of its own', { drawn: null }, redrawn(stop('vim-ended'), (rows, at) => { rows[at(FOOTER)] = '  -- INSERT -- ⏸ manual mode on' })],
    ['a workflow is waited for', undefined, redrawn(stop('subagents'), (rows, at) => { rows[at(/^✻ Waiting/)] = '✻ Waiting for 1 dynamic workflow to finish' })],
    ['its background tasks are', undefined, redrawn(stop('subagents'), (rows, at) => { rows[at(/^✻ Waiting/)] = '✻ Waiting for 2 background tasks to finish' })],
    ['a dialog is open over words in the box', undefined, readFileSync(new URL('./__fixtures__/draft-permission-2.1.358-80x24.txt', import.meta.url), 'utf8')],
  ])('is not told where %s', (_what, turn, capture) => {
    expect(screen.inspect(capture).turn).toEqual(turn)
  })

  // An answer with its first paragraph out has no spinner, and words in the box or insert mode take the hint from the footer.
  it.each([
    ['words in the box', stop('stream-draft')],
    ['words in the box of a narrow pane', stop('stream-draft', '42x24')],
    ['Vim\'s insert mode', stop('stream-vim-insert')],
    // Made from the captures.
    ['words in the box, its first row out of the pane', redrawn(stop('stream-draft'), (rows, at) => { rows.splice(0, at(/^● word1/) + 1) })],
    ['a footer that is cut', redrawn(stop('stream-vim-insert'), (rows, at) => { rows[at(/INSERT/)] = '  ⏸ manual mode on · 1 shell · ← for ag…' })],
    ['sub-agents to manage', redrawn(stop('stream-vim-normal'), (rows, at) => { rows[at(FOOTER)] = '  ⏸ manual mode on · ↓ to manage' })],
  ])('can\'t be told while an answer streams, with %s', (_what, capture) => {
    expect(screen.inspect(capture).turn).toEqual({ drawn: null })
  })

  // Made from the capture: an answer has its bullet in the text's own colour, and its paragraphs two plain columns in.
  it.each([
    ['how long a thing took', [/^● word1/, '\u001b[38;5;231m\u001b[49m●\u001b[39m Brewed for 5s · done']],
    ['a turn that a Stop ended', [/^ {2}word7/, '  \u001b[38;5;153m⎿  Interrupted · What should Claude do instead?\u001b[39m']],
    ['questions that were declined', [/^● word1/, '\u001b[38;5;231m\u001b[49m●\u001b[39m Declined to answer Claude\'s questions:']],
  ] as const)('is not told over by an answer that streams and says %s', (_what, [row, says]) => {
    expect(screen.inspect(redrawn(stop('stream-draft'), (rows, at) => { rows[at(row)] = says })).turn).toEqual({ drawn: null })
  })

  // Stopped before its first word, the first prompt of a conversation goes back into the box, and no row of it is left.
  it('is over with words in the box and nothing said yet under its banner', () => {
    const fresh = readFileSync(new URL('./__fixtures__/multiline-draft-dialog-words-2.1.339-100x30.txt', import.meta.url), 'utf8')
    expect(screen.inspect(fresh).turn).toEqual({ drawn: false })
  })

  // Made from the captures: a message queued under an answer that streams, its rows coloured from the first column.
  it.each([
    ['a command\'s name first', ['❯ /review the diff']],
    ['the words of an end in its second row', ['❯ look at this', '\u001b[38;5;248m  ⎿  Interrupted · What should Claude do instead?\u001b[39m']],
  ])('is not told over under a queued message with %s', (_what, message) => {
    const queued = redrawn(stop('stream-draft'), (rows, at) => {
      rows.splice(at(/^❯\shalf/) - 2, 1, ...message, '\u001b[38;5;248m  ⎿  Queued · ctrl+x ctrl+s to send now\u001b[39m')
    })
    expect(screen.inspect(queued).turn).toEqual({ drawn: null })
  })

  // The same with a command of its own typed before it, whose row and answer are the last there.
  it.each([
    ['is over with words in the box under its own command and what that said', (rows: string[]) => rows, { drawn: false }],
    ['is not told over where that command has said nothing yet', (rows: string[]) => rows.filter((row) => !row.includes('Session renamed to')), { drawn: null }],
    ['is not told over under a message with such a row in its words', (rows: string[]) => rows.map((row) => row.replace('/rename', 'rename')), { drawn: null }],
  ])('%s', (_what, made, turn) => {
    const renamed = readFileSync(new URL('./__fixtures__/capped-draft-renamed-2.1.339-100x27.txt', import.meta.url), 'utf8')
    expect(screen.inspect(made(renamed.split('\n')).join('\n')).turn).toEqual(turn)
  })

  // Made from the capture: a banner's row, say, has that glyph and says nothing of a turn.
  it('is over under a row with its spinner\'s glyph that is no wait', () => {
    expect(screen.inspect(redrawn(stop('stream-vim-ended'), (rows, at) => { rows[at(/^∷ Interrupted/)] = '✻ Welcome to Claude Code' })).turn).toEqual({ drawn: false, empty: true })
  })

  it('is told of the same answer by the hint, and over by the row a Stop leaves', () => {
    expect(screen.inspect(stop('stream-vim-normal')).turn).toEqual({ drawn: true })
    expect(screen.inspect(stop('stream-draft-ended')).turn).toEqual({ drawn: false })
    expect(screen.inspect(stop('stream-vim-ended')).turn).toEqual({ drawn: false, empty: true })
  })

  // Told as a dialog over words (#6222), which a Stop's key goes to by itself, whatever stands over it.
  it('is told by an MCP server\'s form drawn over words in the box, by its own words there alone', () => {
    const form = readFileSync(new URL('./__fixtures__/draft-mcp-form-2.1.358-80x24.txt', import.meta.url), 'utf8')
    expect(screen.inspect(form)).toMatchObject({ messageHold: 'draft_open', teamHold: 'team_waiting_user', question: null, dialog: 'draft', busy: false })
    expect(screen.inspect(form).turn).toBeUndefined()
    // Made from the capture: the same words in no colour, as an agent's are, and with the box empty.
    expect(screen.inspect(form.replace(/\u001b\[38;5;248m(Send or clear)/, '$1')).dialog).toBeNull()
    expect(screen.inspect(form.replace('half a made-up sentence', '')).dialog).toBeNull()
  })

  // Made from the captures. Not told, but no sign of it where one would be: what a Stop goes by after its key.
  it.each([
    ['its footer is cut', redrawn(stop('vim-ended'), (rows, at) => { rows[at(FOOTER)] = '  ⏸ manual mode on · 1 shell · ← for ag…' }), { gone: true }],
    ['its footer reaches the edge', redrawn(stop('vim-ended'), (rows, at) => { rows[at(FOOTER)] = `  ⏸ manual mode on · ${'a'.repeat(54)}` }), { gone: true }],
    ['its view is scrolled up over an empty box', stop('scrolled-ended'), { drawn: null, gone: true }],
    ['the same with a wait it doesn\'t know', redrawn(stop('scrolled-ended'), (rows, at) => { rows[at(/^● Done\.$/)] = '✻ Waiting for 1 dynamic workflow to finish' }), { drawn: null }],
    ['the same with sub-agents to manage', redrawn(stop('scrolled-ended'), (rows, at) => { rows[at(FOOTER)] += ' · ↓ to manage' }), { drawn: null }],
  ])('says its sign is gone where %s', (_what, capture, turn) => {
    expect(screen.inspect(capture).turn).toEqual(turn)
  })

  // Drawn over the box, the list hides the turn, and its hint is gone from the footer: it takes the next key.
  it('a list open over the box is told, and holds a message no more than before', () => {
    expect(screen.inspect(stop('list'))).toMatchObject({ turn: { drawn: null, list: true }, messageHold: null })
  })

  it('sub-agents at work with its own turn over are told apart', () => {
    expect(screen.inspect(stop('subagents')).turn).toEqual({ drawn: false, agents: true, empty: true })
    expect(screen.inspect(fixture('shell-subagent-2.1.357-34x24')).turn).toEqual({ drawn: false, agents: true, empty: true })
    // Made from it: a step drawn right under that row, cut at the edge, is no name of a turn's.
    const step = redrawn(stop('subagents'), (rows, at) => { rows.splice(at(/^✻ Waiting/) + 1, 0, '  ⎿  Look at a thing and at…') })
    expect(screen.inspect(step).turn).toEqual({ drawn: false, agents: true, empty: true })
  })

  // Its Ctrl-C only empties the box then: words on any row of it count, not the first alone.
  it('its box is said to be empty beside them only where it is', () => {
    expect(screen.inspect(stop('subagents-draft')).turn).toEqual({ drawn: false, agents: true })
    expect(screen.inspect(stop('subagents-command')).turn).toEqual({ drawn: false, agents: true })
    const second = redrawn(stop('subagents'), (rows, at) => { rows.splice(at(BOX) + 1, 0, '  half a thought') })
    expect(screen.inspect(second).turn).toEqual({ drawn: false, agents: true })
  })

  // Its placeholder is dim from its first letter on but for the cursor's cell; what is dim after typed words is no placeholder.
  it.each([
    ['its placeholder', '\u001b[39m❯\u00a0\u001b[7m\u001b[39mP\u001b[0;2mress up to edit queued messages\u001b[0m', true],
    ['its placeholder with no cursor drawn', '\u001b[39m❯\u00a0\u001b[2mPress up to edit queued messages\u001b[0m', true],
    ['words with a dim end', '\u001b[39m❯\u00a0half a thought\u001b[7m \u001b[0;2mand more\u001b[0m', false],
    ['words with an italic end', '\u001b[39m❯\u00a0half a thought\u001b[3m and more\u001b[0m', false],
    ['one letter, the cursor after it', '\u001b[39m❯\u00a0a\u001b[7m \u001b[0;2mnd more\u001b[0m', false],
    ['one letter after a cursor\'s cell that ended', '\u001b[39m❯\u00a0\u001b[7m \u001b[27ma\u001b[2mnd more\u001b[0m', false],
    // A connected IDE's label stands before either (#6246).
    ['its placeholder after a label', '\u001b[39m❯\u00a0\u001b[38;5;74m[⧉ In notes.md]\u001b[39m \u001b[7mP\u001b[0;2mress up to edit queued messages\u001b[0m', true],
    ['words with a dim end after a label', '\u001b[39m❯\u00a0\u001b[38;5;74m[⧉ In notes.md]\u001b[39m half a thought\u001b[7m \u001b[0;2mand more\u001b[0m', false],
  ])('tells its placeholder from words beside them: %s', (_what, row, empty) => {
    const box = redrawn(stop('subagents'), (rows, at) => { rows[at(BOX)] = row })
    expect(screen.inspect(box).turn).toEqual({ drawn: false, agents: true, ...(empty && { empty }) })
  })

  it.each(['shell-2.1.357-130x40', 'shell-monitor-2.1.357-130x40', 'none-2.1.357-130x40'])('%s: commands left running are no turn', (name) => {
    expect(screen.inspect(fixture(name)).turn).toEqual({ drawn: false, empty: true })
  })

  // Made from the capture, a draft in the box.
  it.each([
    ['a name with a path in it', spun('✻ Fixing lib/foo.ts… (12s · ↓ 15 tokens)')],
    ['its spinner wrapped in a narrow pane', spun('✻ Fixing the made-up', '  thing… (12s)')],
    ['its spinner over a long list of steps', spun('✻ Fixing lib/foo.ts… (12s)', ...Array.from({ length: 20 }, (_, n) => `  ◻ step ${n}`))],
    ['a tall window', DRAFTED + '\n'.repeat(60)],
    ['a step named like a finished turn', spun('✻ Brewed for 5s · tidying… (4s · ↓ 5 tokens)')],
    ['a step\'s name wrapped onto a row that starts as a step does', spun('✻ Tidying the made-up list of', '  ☐ boxes… (4s)')],
    ['a step named like a wait for sub-agents, wrapped so', spun('✻ Waiting for 1 background agent to finish the', '  ☐ boxes… (4s)')],
    ['a step named like both, wrapped so', spun('✻ Brewed for 5s · tidying the', '  ☐ boxes… (4s)')],
  ])('drawn with a draft in the box: %s', (_what, capture) => {
    expect(screen.inspect(capture).turn).toEqual({ drawn: true })
  })

  it.each([
    ['an answer after an earlier row that reads as a spinner', null, spun('✻ Thinking…', '', '● Done.')],
    ['a finished turn', false, spun('✻ Brewed for 1m 9s · done 8:41 AM · 1 shell', '  still running')],
  ])('not drawn with a draft in the box: %s', (_what, drawn, capture) => {
    expect(screen.inspect(capture).turn).toEqual({ drawn })
  })

  // The row right over the box is Claude Code's for its notices, no part of what stands over it.
  it.each<[string, object]>([
    ['scrolled-draft-notice-2.1.358-80x24', { drawn: null }],
    ['scrolled-draft-notice-2.1.358-44x24', { drawn: null }],
    ['scrolled-draft-hint-2.1.358-80x24', { drawn: null }],
    // A mod's band stands between.
    ['scrolled-draft-band-2.1.358-80x24', { drawn: null }],
    ['idle-draft-hint-2.1.358-44x24', { gone: true }],
    ['idle-draft-hint-2.1.358-32x24', { drawn: false }],
  ])('%s: is told by the rows over a notice, not by the notice', (name, turn) => {
    expect(screen.inspect(readFileSync(new URL(`./__fixtures__/stop-${name}.txt`, import.meta.url), 'utf8')).turn).toEqual(turn)
  })

  // The view scrolled up shows no spinner, and words, vim's insert mode or sub-agents may take the hint from the footer.
  it.each(['scrolled-draft', 'scrolled-draft-idle', 'scrolled-draft-ended'])('%s: can\'t be told', (name) => {
    expect(screen.inspect(stop(name)).turn).toEqual({ drawn: null })
  })

  // Reduced motion draws its spinner as an answer's bullet, but in the spinner's own colour, which no answer can take.
  it('is told by its spinner in reduced motion, and by no answer that reads the same', () => {
    expect(screen.inspect(stop('reduced-motion')).turn).toEqual({ drawn: true })
    const as = (row: string) => screen.inspect(redrawn(stop('reduced-motion'), (rows, at) => { rows[at(/^● Working…/)] = row })).turn
    expect(as('\u001b[38;5;231m\u001b[49m●\u001b[39m Working… (3s · ↓ 5 tokens)')).toEqual({ drawn: null })
    expect(as('\u001b[38;5;231m\u001b[49m●\u001b[39m \u001b[38;5;153mWorking… (3s)\u001b[39m')).toEqual({ drawn: null })
    expect(as('\u001b[38;5;231m\u001b[49m●\u001b[39m Waiting for 1 background agent to finish')).toEqual({ drawn: null })
  })

  it('says nothing where its box is not on the screen, under a permission say', () => {
    expect(screen.inspect(stop('permission')).turn).toBeUndefined()
  })
})
