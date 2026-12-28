import { readdirSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { submission as claude } from '../claude/submission.js'
import { composerRows as codexRows } from '../codex/composer.js'
import { submission as codex } from '../codex/submission.js'
import type { SubmissionReading } from '../facets/submission.js'
import { submissionReading } from '../worker/submissionProtocol.js'
import { splitPictures, withPictures } from './submission.js'
import { scrolledBack } from '../../testing/paneShapes.js'

const fixture = (engine: string, name: string): string => readFileSync(new URL(`../${engine}/__fixtures__/${name}`, import.meta.url), 'utf8')
/** The draft typed into Claude Code's capped-draft-2.1.339 captures, about 1500 characters: their box shows its end. */
const capped = `${'Please review the retry change in the uploader, then run the tests for the queue and tell me which ones fail; kiểm tra lại giúp em phần thử lại → rồi báo kết quả. '.repeat(9)}Please review the retry change in`
const rule = '─'.repeat(60)
const claudeBox = (...rows: string[]): string => ['● Done.', '', rule, `❯ ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  ? for shortcuts'].join('\n')
const codexBox = (...rows: string[]): string => ['• Done.', '', rule, `\u001b[1m›\u001b[22m ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  gpt-5.2 default · ~/work'].join('\n')
const boxes = { claude: claudeBox, codex: codexBox }
const holding = (reading: { draft: boolean, nativeDraft: string, box: string }) => ({ draft: reading.draft, nativeDraft: reading.nativeDraft, box: reading.box })
const engines = { claude, codex }

/**
 * Claude Code's box wraps a prompt at its words, its rows two columns in from either edge of the pane (2.1.339's capped
 * drafts: 56 columns at 60, 96 at 100), the space it breaks at not drawn. Read to the letter only where every row break is a
 * newline of the prompt's or a wrap its own words make at that width (#6252).
 */
describe('claude: a prompt its box wraps, to the letter', () => {
  const exact = (capture: string, prompt: string) => claude.read(capture, prompt).exact === true
  const drawn = (width: number, ...rows: string[]): string => {
    const edge = '─'.repeat(width)
    return ['● Done.', '', edge, `❯ ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), edge, '  ? for shortcuts'].join('\n')
  }
  const short = 'Zorvel plinth quaddle mest ombrin flarnish vetch?'
  const long = 'Plimber the quaddle of zorvel, then fennick every ombrin vetch and tarble the mest; snorvel which flarnish gribbets plinth and quorm the dribble back.'

  it('at 42 columns, a phone\'s', () => {
    expect(exact(drawn(42, 'Zorvel plinth quaddle mest ombrin', 'flarnish vetch?'), short)).toBe(true)
    // With a newline of its own too.
    expect(exact(drawn(42, 'Zorvel plinth', 'quaddle mest ombrin flarnish vetch?'), 'Zorvel plinth\nquaddle mest ombrin flarnish vetch?')).toBe(true)
  })

  it('at 100 columns', () => {
    expect(exact(drawn(100, 'Plimber the quaddle of zorvel, then fennick every ombrin vetch and tarble the mest; snorvel',
      'which flarnish gribbets plinth and quorm the dribble back.'), long)).toBe(true)
  })

  it('a word longer than a row, broken where the row is full', () => {
    const word = 'z'.repeat(50)
    expect(exact(drawn(42, 'z'.repeat(38), 'z'.repeat(12)), word)).toBe(true)
    expect(exact(drawn(42, 'z'.repeat(37), 'z'.repeat(13)), word)).toBe(false)
  })

  it('is not them where a row breaks short of its width, at a space or inside a word', () => {
    // A newline where the prompt has a space, its next word fitting the row.
    expect(exact(drawn(42, 'Zorvel plinth quaddle mest', 'ombrin flarnish vetch?'), short)).toBe(false)
    expect(exact(drawn(42, 'Zorvel plinth quaddle mest omb', 'rin flarnish vetch?'), short)).toBe(false)
    // Drawn at a width its words would wrap elsewhere at.
    expect(exact(drawn(60, 'Zorvel plinth quaddle mest ombrin', 'flarnish vetch?'), short)).toBe(false)
    // A letter more, or one less, or a space lost at the break.
    expect(exact(drawn(42, 'Zorvel plinth quaddle mest ombrin', 'flarnish vetch?x'), short)).toBe(false)
    expect(exact(drawn(42, 'Zorvel plinth quaddle mest ombrin', 'flarnish vetch'), short)).toBe(false)
    expect(exact(drawn(42, 'Zorvel plinth quaddle mest ombrin', 'flarnish vetch?'), 'Zorvel plinth quaddle mest ombrinflarnish vetch?')).toBe(false)
  })

  // Only a box shown whole: rows hidden above a capped one may be anything, and its first shown row is indented as the rest.
  it('is never them in a box capped above its rows', () => {
    const edge = '─'.repeat(42)
    const capture = ['● Done.', '', `─── ↑ 3 more ${'─'.repeat(29)}`, '  zorvel plinth', '  quaddle mest', edge, '  ? for shortcuts'].join('\n')
    expect(claude.read(capture, '  zorvel plinth\nquaddle mest').exact).toBeUndefined()
  })

  // Only a letter a terminal may draw two columns wide is given a column more: one a row of `ể` fits is no reason to wrap.
  it('is not them where a row of one-column letters had room for the next word', () => {
    expect(exact(drawn(42, 'kiểm tra lại giúp em phần → rồi', 'báo'), 'kiểm tra lại giúp em phần → rồi báo')).toBe(false)
    expect(exact(drawn(42, 'kiểm tra lại giúp em phần thử lại rồi', 'báo'), 'kiểm tra lại giúp em phần thử lại rồi báo')).toBe(true)
  })

  // Named limits: the box's rows as drawn are all there is. A space doubled at a wrap, a space after the last letter, and a
  // newline typed where the words wrap anyway draw the very rows the prompt does, so the box reads as the prompt. Each needs a
  // key typed in the pane outside Harness's windows, which Harness does not see.
  it('reads as them, drawn the same: a space doubled at a wrap, a space at the end, a newline where they wrap', () => {
    const rows = drawn(42, 'Zorvel plinth quaddle mest ombrin', 'flarnish vetch?')
    for (const held of ['Zorvel plinth quaddle mest ombrin  flarnish vetch?', 'Zorvel plinth quaddle mest ombrin flarnish vetch? ',
      'Zorvel plinth quaddle mest ombrin\nflarnish vetch?']) {
      expect(held).not.toBe(short)
      expect(exact(rows, short)).toBe(true)
    }
  })

  // Real rows: 2.1.339's capped draft at 60 and 100 columns, its rule above them drawn as an uncapped box's, its first row the `❯`'s.
  it.each(['60x40', '100x27'])('as Claude Code 2.1.339 wrapped them at %s', (size) => {
    const lines = fixture('claude', `capped-draft-2.1.339-${size}.txt`).split('\n')
    const top = lines.findIndex((line) => line.includes('↑'))
    const width = Number(size.split('x')[0])
    lines[top] = '─'.repeat(width)
    lines[top + 1] = `❯ ${stripVTControlCharacters(lines[top + 1]).slice(2)}`
    // The draft's end the box shows: as many letters from its end as its rows hold.
    const bottom = lines.findIndex((line, i) => i > top && line.includes('─'))
    let letters = stripVTControlCharacters(lines.slice(top + 1, bottom).join('')).replace(/[\s❯]+/g, '').length, from = capped.length
    while (letters) if (!/\s/.test(capped[--from])) letters--
    const shown = capped.slice(from)
    expect(claude.read(lines.join('\n'), shown)).toMatchObject({ box: 'own', exact: true })
    expect(exact(lines.join('\n'), `${shown}x`)).toBe(false)
  })
})

// In shell mode the same words would run as a command (#6394).
it('claude: the words of its shell mode are never a prompt, and are one in its own box', () => {
  const read = (name: string) => claude.read(fixture('claude', name), 'ls -la')
  expect(read('shell-draft-2.1.358-80x24.txt')).toMatchObject({ box: 'unreadable', pictures: null })
  expect(read('shell-draft-2.1.358-80x24.txt').exact).toBeUndefined()
  expect(read('draft-shell-words-2.1.358-80x24.txt')).toMatchObject({ box: 'own', exact: true })
})

// What a message is typed behind as ever, after a restart too: letters it happens to hold, and Claude Code's label for as many
// lines, which the same paste opens (#6394). Never where the box may hold more than it shows.
it('a box that shows a part of the prompt alone, or Claude Code\'s label for it, is a draft; what may be the whole prompt is not said to be', () => {
  const lines = 'Fix the login page:\nkeep the old link\nshow the error under the field\nand run the tests'
  const label = fixture('claude', 'pasted-lines-2.1.358-80x24.txt'), short = fixture('claude', 'draft-shell-words-2.1.358-80x24.txt')
  expect(claude.read(label, lines)).toMatchObject({ box: 'maybe', unsure: 'draft' })
  expect(claude.read(fixture('claude', 'pasted-lines-again-2.1.358-80x24.txt'), lines)).toMatchObject({ box: 'own', exact: true })
  expect(claude.read(label, `${lines}\nand more`)).toMatchObject({ box: 'other' })
  expect(claude.read(short, 'run ls -la there')).toMatchObject({ box: 'maybe', unsure: 'draft' })
  expect(claude.read(short, 'ls  -la').unsure).toBeUndefined()
  const cut = fixture('claude', 'capped-draft-2.1.339-100x27.txt'), rows = stripVTControlCharacters(cut).split('\n'), top = rows.findIndex((row) => /↑ \d+ more/.test(row))
  const shown = rows.slice(top + 1, rows.findIndex((row, i) => i > top && row.startsWith('───'))).map((row) => row.trim()).join(' ')
  expect(claude.read(cut, `so ${shown}`)).toMatchObject({ box: 'maybe' })
  expect(claude.read(cut, `so ${shown}`).unsure).toBeUndefined()
  const box = (text: string) => `${short.slice(0, short.lastIndexOf('ls -la'))}${text}${short.slice(short.lastIndexOf('ls -la') + 'ls -la'.length)}`
  // A label in the middle, or a mark, stands for what is not in sight.
  expect(claude.read(box('Fix the [...Truncated text #1 +2 lines...] the tests'), lines)).toMatchObject({ box: 'maybe' })
  expect(claude.read(box('Fix the [...Truncated text #1 +2 lines...] the tests'), lines).unsure).toBeUndefined()
  expect(claude.read(box('[Image #1]'), '[Image #1] look').unsure).toBeUndefined()
  // A box scrolled to its top, more of it below.
  const again = fixture('claude', 'pasted-lines-again-2.1.358-80x24.txt').split('\n'), end = again.findLastIndex((row) => stripVTControlCharacters(row).startsWith('───'))
  const scrolled = claude.read(again.with(end, `──── ↓ 12 more ${'─'.repeat(64)}`).join('\n'), `${lines}\nand twelve more`)
  expect([scrolled.box, scrolled.unsure]).toEqual(['maybe', undefined])
})

// Codex 0.180 shades its box and rules it no more: a blank row of the shade stands under the words, and the pane's width says
// where they wrap (#6394).
describe('codex: a shaded box, to the letter', () => {
  const SENT = 'From lead: the cleanup leaves workers running.\n\nSee 3f2a9c1, cli/src/workers.ts.\n\nAnswer with harness send lead.'
  const exact = (capture: string, prompt: string, columns?: number) => codex.read(capture, prompt, columns).exact === true
  const one = fixture('codex', 'codex-0.180.0-draft-40x24.txt'), many = fixture('codex', 'codex-0.180.0-draft-paragraphs-40x24.txt')
  it.each([['with the shade kept to the pane\'s edge', (capture: string) => capture], ['as tmux leaves off a row\'s blanks', (capture: string) => capture.replace(/ +$/gm, '')]] as const)('%s', (_how, cut) => {
    expect(exact(cut(one), 'fix the login bug')).toBe(true)
    for (const near of ['fix the login bug\n', 'fix the  login bug', 'fix the login bugs', 'fix the login', 'fix the login bugfix the login bug']) expect(exact(cut(one), near, 40), near).toBe(false)
    expect(exact(cut(many), SENT, 40)).toBe(true)
    for (const columns of [undefined, 50, 80]) expect(exact(cut(many), SENT, columns), String(columns)).toBe(false)
    for (const near of [SENT.replace('the cleanup', 'the  cleanup'), SENT.replace('the cleanup', 'thecleanup'), SENT.replace('\n\n', '\n'), SENT.replace('\n\n', ' '), `${SENT}\n`]) expect(exact(cut(many), near, 40), near).toBe(false)
  })
  // With neither shade nor rule (0.172, 0.174 on Windows) nothing says where the box ends but its footer's one row.
  it('never with neither shade nor rule, and more than a footer\'s row under it', () => {
    const bare = (...rows: string[]) => ['• Done.', '', '\u001b[1m›\u001b[22m hello', '', ...rows].join('\n')
    expect(exact(bare('  gpt-5.2 default · ~/work'), 'hello', 60)).toBe(true)
    for (const foot of ['  ? for shortcuts', '  gpt-5.2 default · ~/work']) expect(exact(bare('  1. foo · bar', '', foot), 'hello', 60), foot).toBe(false)
  })
  it.each([0, 3])('a pane told %d columns wide says nothing of a wrap', (columns) => {
    expect(exact(many, SENT, columns)).toBe(false)
  })
  it('its hint is none', () => {
    const hint = fixture('codex', 'codex-0.180.0-titled-40x24.txt')
    expect(codex.read(hint, 'Ask Codex to do anything', 40)).toMatchObject({ box: 'empty', draft: false })
    expect(exact(hint, 'Ask Codex to do anything', 40)).toBe(false)
  })
})

/** What the box holds against the words Harness typed into it (#5716): its Enter is pressed later on `own` alone. */
describe.each(['claude', 'codex'] as const)('%s: the box against the words typed', (engine) => {
  const read = (capture: string, prompt: string) => engines[engine].read(capture, prompt).box
  const box = boxes[engine]

  it('is its own when it holds exactly them, wrapped or in paragraphs', () => {
    expect(read(box('fix the login bug'), 'fix the login bug')).toBe('own')
    expect(read(box('fix the login', 'bug, then run every te', 'st'), 'fix the login bug, then run every test')).toBe('own')
    expect(read(box('first', '', 'second'), 'first\n\nsecond\n')).toBe('own')
  })

  it('is the person\'s once anything was typed before, after or over them', () => {
    for (const draft of ['my draft fix the login bug', 'fix the login bug please', 'something else']) {
      expect(read(box(draft), 'fix the login bug')).toBe('other')
    }
  })

  it('could be its own when it shows a part of them', () => {
    expect(read(box('then run every test'), 'fix the login bug, then run every test')).toBe('maybe')
  })

  // Only words read to the letter are cleared from the box (#6252): the reading above leaves every space out, as rows wrap anywhere.
  it('is exactly them only to the letter, every space where it was typed', () => {
    const exact = (capture: string, prompt: string) => engines[engine].read(capture, prompt).exact === true
    expect(exact(box('fix the login bug'), 'fix the login bug')).toBe(true)
    expect(exact(box('fix the login', 'bug'), 'fix the login\nbug')).toBe(true)
    for (const shown of [box('fix the  login bug'), box(' fix the login bug'), box('fix the loginbug'), box('fix the login', 'bug'), box()]) {
      expect(exact(shown, 'fix the login bug')).toBe(false)
    }
    expect(exact(box('fix the login bug'), 'fix the login bug ')).toBe(false)
    expect(exact('no box here', 'no box here')).toBe(false)
  })

  // A suggestion drawn in an empty box reads like words typed there; Enter on it sends none, or what nobody asked (#6394).
  it('is never exactly them where they are drawn as a hint, over two rows too, or in part', () => {
    const exact = (capture: string, prompt: string) => engines[engine].read(capture, prompt).exact === true
    for (const hint of [box('\u001b[2mfix the login bug\u001b[22m'), box('\u001b[7mf\u001b[0;2mix the login bug\u001b[0m'), box('fix the \u001b[2mlogin bug\u001b[0m')]) {
      expect(exact(hint, 'fix the login bug')).toBe(false)
    }
    for (const hint of [box('\u001b[2mfix the login', 'bug\u001b[22m'), box('\u001b[7mf\u001b[0;2mix the login\u001b[0m', '\u001b[2mbug\u001b[0m')]) {
      expect(exact(hint, 'fix the login\nbug')).toBe(false)
    }
  })

  it('is empty with nothing typed', () => {
    expect(read(box(), 'fix the login bug')).toBe('empty')
    expect(read(box('\u001b[2mTry "fix the tests"\u001b[22m'), 'fix the login bug')).toBe('empty')
  })

  it('is unreadable with no box drawn', () => {
    expect(read('• Working', 'fix the login bug')).toBe('unreadable')
    expect(read('', 'fix the login bug')).toBe('unreadable')
  })

  it('never reads a prompt with no words as its own', () => {
    expect(read(box('a draft'), ' \n')).toBe('other')
  })
})

// Nobody typed it, and it changes as they open or select something else (real screens: lib/__fixtures__/claude-ide-chip-*).
describe('what a connected IDE has open, drawn first in Claude Code\'s box', () => {
  const idle = readFileSync(new URL('../../lib/__fixtures__/claude-ide-chip-idle.txt', import.meta.url), 'utf8')
  const beside = (text: string, prompt = text) => holding(claude.read(idle.replace('[⧉ In .env]', `[⧉ In .env] ${text}`), prompt))
  const own = { draft: true, nativeDraft: 'pending', box: 'own' }

  it('is no part of the words typed behind it', () => {
    expect(beside('fix the login bug')).toEqual(own)
    expect(holding(claude.read(claudeBox('[⧉ In .env] [⧉ 3 lines selected] fix the', 'login bug'), 'fix the login bug'))).toEqual(own)
    expect(beside('[Pasted text #1 +4 lines]', 'one\ntwo\nthree\nfour\nfive').box).toBe('maybe')
    expect(beside('', 'fix the login bug')).toEqual({ draft: false, nativeDraft: 'clear', box: 'empty' })
    expect(holding(claude.read(claudeBox('[⧉ In a-long-', 'name.md]'), 'fix the login bug'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'empty' })
  })

  it('leaves the person\'s own words theirs', () => {
    expect(beside('something else', 'fix the login bug')).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
    expect(beside('fix the login bug please', 'fix the login bug').box).toBe('other')
  })

  // As real screens draw it: a long name cut in its middle, over two rows, or the words all on the row under it.
  const LABELLED = ['long-80x24', 'long-40x24', 'long-28x24', 'brackets-80x24', 'brackets-28x24', 'space-80x24', 'space-28x24']
  const drawn = (name: string, what: string) => fixture('claude', `ide-${name.replace(/-(\d+x\d+)$/, `-${what}-2.1.358-$1`)}.txt`)
  it.each(LABELLED)('is no part of the words, nor of an empty box: %s', (name) => {
    const words = (prompt: string) => holding(claude.read(drawn(name, 'words'), prompt))
    expect(words('fix the login bug')).toEqual(own)
    expect(words('fix the login')).toMatchObject({ box: 'other' })
    expect(holding(claude.read(drawn(name, 'box-empty'), 'fix the login bug'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'empty' })
  })

  it('is no part of words over which a permission is drawn, wrapped by a narrow pane or not', () => {
    for (const size of ['80x24', '40x24']) {
      const read = (prompt: string) => holding(claude.read(fixture('claude', `ide-permission-draft-2.1.358-${size}.txt`), prompt))
      expect(read('half a made-up sentence')).toEqual(own)
      expect(read('half a made-up').box).toBe('other')
    }
  })

  // A box too full for its first row shows the label's second one alone: whose the words are can't be told.
  it('is not taken for the person\'s words where a full box shows its end alone', () => {
    const full = (...rows: string[]) => ['● Done.', '', '─── ↑ 1 more ───────────────', ...rows.map((row) => `  ${row}`), '─'.repeat(28), '  ? for shortcuts'].join('\n')
    expect(claude.read(full('d-name.md] fix the login', 'bug'), 'fix the login bug').box).toBe('maybe')
    expect(claude.read(full('d-name.md] fix the login', 'bug please'), 'fix the login bug').box).toBe('other')
    expect(claude.read(claudeBox('d-name.md] fix the login', 'bug'), 'fix the login bug').box).toBe('other')
    // A label takes two rows at most, so its end is on the first in sight, words behind it: these are the person's own.
    expect(claude.read(full('198,', '199,', ']'), 'fix the login bug').box).toBe('other')
    expect(claude.read(full('199]').replace('● Done.', '❯ an earlier ask'), 'fix the login bug').box).toBe('other')
    expect(claude.read(full('my own words here', 'more of them] fix the login', 'bug'), 'fix the login bug').box).toBe('other')
  })

  // Copied from a screen, say.
  it('is a part of a message that begins so itself', () => {
    expect(holding(claude.read(claudeBox('[⧉ In .env] fix the login bug'), '[⧉ In .env] fix the login bug'))).toEqual(own)
  })
})

describe('a folded message', () => {
  const lines = ['one', 'two', 'three', 'four', 'five'].join('\n')

  it('is its own in Codex when the label alone counts its characters', () => {
    const prompt = `${'words é😀 '.repeat(200)}end`
    expect(codex.read(codexBox(`[Pasted Content ${[...prompt].length} chars]`), prompt).box).toBe('own')
    expect(codex.read(codexBox(`[Pasted Content ${[...prompt].length + 1} chars]`), prompt).box).toBe('other')
    expect(codex.read(codexBox(`[Pasted Content ${[...prompt].length} chars] and more`), prompt).box).toBe('other')
  })

  it('is still a draft in Codex, its label its own', () => {
    const prompt = `${'words é😀 '.repeat(200)}end`
    expect(holding(codex.read(codexBox(`[Pasted Content ${[...prompt].length} chars]`), prompt))).toEqual({ draft: true, nativeDraft: 'pending', box: 'own' })
  })

  // Codex sets the label where the paste went in: after the person's words, as a message typed behind them is.
  it('is still a draft in Codex after the person\'s words, its label its own', () => {
    const prompt = `${'words é😀 '.repeat(200)}end`, count = [...prompt].length
    expect(holding(codex.read(codexBox(`my note [Pasted Content ${count}`, 'chars]'), prompt))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
    expect(holding(codex.read(codexBox(`my note [Pasted Content ${count + 1} chars]`), prompt))).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
  })

  it('could be its own in Claude Code when the label alone counts its lines, never surely', () => {
    expect(claude.read(claudeBox('[Pasted text #1 +4 lines]'), lines).box).toBe('maybe')
    expect(claude.read(claudeBox('[Pasted text #2]'), 'x'.repeat(900)).box).toBe('maybe')
    expect(claude.read(claudeBox('[Pasted text #1 +5 lines]'), lines).box).toBe('other')
    expect(claude.read(claudeBox('[Pasted text #1]'), lines).box).toBe('other')
    expect(claude.read(claudeBox('[Pasted text #1 +4 lines] and more'), lines).box).toBe('other')
  })

  it('could be its own in Claude Code when only its middle is folded', () => {
    const prompt = `the start of it ${'middle '.repeat(3000)} the end of it`
    expect(claude.read(claudeBox('the start of it [...Truncated text #1 +80 lines...] the end of it'), prompt).box).toBe('maybe')
    expect(claude.read(claudeBox('my own start [...Truncated text #1 +80 lines...] the end of it'), prompt).box).toBe('other')
  })
})

describe('real screens', () => {
  it.each([
    ['claude', 'multiline-draft-dialog-words-2.1.339-100x30.txt', 'please look at the deploy script before tomorrow\nit asks Do you want to proceed? before each step\nand the last line says Do you want to allow it'],
    ['codex', 'codex-0.178.0-draft-100x30.txt', 'fix the login bug'],
    ['codex', 'codex-0.175.0-draft-100x30.txt', 'fix the login bug'],
    ['codex', 'codex-0.178.0-draft-paragraphs-100x30.txt', 'From lead: the cleanup leaves workers running.\n\nSee 3f2a9c1, cli/src/workers.ts.\n\nAnswer with harness send lead.'],
  ] as const)('%s %s holds its whole draft', (engine, name, prompt) => {
    expect(engines[engine].read(fixture(engine, name), prompt).box).toBe('own')
    expect(engines[engine].read(fixture(engine, name), `${prompt} now`).box).toBe('maybe')
    expect(engines[engine].read(fixture(engine, name), 'another message').box).toBe('other')
  })

  it.each(['codex-0.172.0-idle-100x30.txt', 'codex-0.175.0-idle-100x30.txt', 'codex-0.177.4-idle-100x30.txt', 'codex-0.178.0-idle-100x30.txt'])('codex %s is empty', (name) => {
    expect(codex.read(fixture('codex', name), 'fix the login bug').box).toBe('empty')
  })

  it('a draft Claude Code caps shows a part of it', () => {
    const drawn = fixture('claude', 'capped-draft-2.1.339-60x40.txt')
    expect(claude.read(drawn, capped).box).toBe('maybe')
    expect(claude.read(drawn, 'another message').box).toBe('other')
  })
})

/** [capture] with its footer's model row, the last row naming `<tmp>/work` (the first is the header), ending in the thread's
 *  title as Codex 0.175+ draws it; unchanged with no such row. */
const titled = (capture: string, title: string): string => {
  const lines = capture.split('\n'), at = lines.findLastIndex((line) => line.includes('<tmp>/work'))
  if (at <= lines.findIndex((line) => line.includes('<tmp>/work'))) return capture
  return lines.with(at, `${lines[at]}\u001b[38;5;247m · \u001b[38;5;183m${title}\u001b[39m`).join('\n')
}

/** Codex shows a thread's title under its box, and a new thread's title is its first prompt (#6110): an empty box read whole
 *  from its `›` down held the message, and a message Codex took was refused. */
describe('words under the box are not in it', () => {
  it.each(['stop-idle-0.175.0-80x24.txt', 'stop-idle-0.180.0-80x24.txt'])('codex %s, its prompt only as the thread title', (name) => {
    expect(holding(codex.read(fixture('codex', name), 'hello'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'empty' })
  })

  // 0.178.0's plain idle screen draws no model row, so its harness-flags one stands for it.
  it.each(['codex-0.172.0-idle-100x30.txt', 'codex-0.175.0-idle-100x30.txt', 'codex-0.175.0-idle-harness-flags-100x30.txt',
    'codex-0.177.4-idle-100x30.txt', 'codex-0.177.4-idle-harness-flags-100x30.txt', 'codex-0.178.0-idle-harness-flags-100x30.txt',
  ])('codex %s with a first prompt as its title', (name) => {
    const prompt = 'first message: say ANSWER-ONE', drawn = titled(fixture('codex', name), prompt)
    expect(drawn).not.toBe(fixture('codex', name))
    expect(holding(codex.read(drawn, prompt))).toEqual({ draft: false, nativeDraft: 'clear', box: 'empty' })
  })

  it.each(['codex-0.172.0-idle-100x30.txt', 'codex-0.178.0-idle-100x30.txt'])('codex %s: its placeholder is not a draft', (name) => {
    expect(holding(codex.read(fixture('codex', name), 'Ask Codex to do anything'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'empty' })
  })

  it('claude: its mode line under the box', () => {
    expect(holding(claude.read(fixture('claude', 'renamed-session-2.1.317-120.txt'), '⏵⏵ auto mode on (shift+tab to cycle)')))
      .toEqual({ draft: false, nativeDraft: 'clear', box: 'empty' })
  })
})

describe('a draft in the box is still one', () => {
  it.each([
    ['codex', 'codex-0.175.0-draft-100x30.txt', 'fix the login bug'],
    ['codex', 'codex-0.177.4-draft-100x30.txt', 'fix the login bug'],
    ['codex', 'codex-0.178.0-draft-100x30.txt', 'fix the login bug'],
    ['codex', 'codex-0.178.0-draft-paragraphs-100x30.txt', 'From lead: the cleanup leaves workers running.\n\nSee 3f2a9c1, cli/src/workers.ts.\n\nAnswer with harness send lead.'],
    ['claude', 'multiline-draft-dialog-words-2.1.339-100x30.txt', 'please look at the deploy script before tomorrow\nit asks Do you want to proceed? before each step\nand the last line says Do you want to allow it'],
  ] as const)('%s %s', (engine, name, prompt) => {
    expect(engines[engine].read(fixture(engine, name), prompt)).toMatchObject({ draft: true, nativeDraft: 'pending' })
  })

  it.each(['claude', 'codex'] as const)('%s: with the person\'s words before it', (engine) => {
    expect(holding(engines[engine].read(boxes[engine]('my draft fix the login bug'), 'fix the login bug'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
  })

  // Its rows wrap anywhere, inside a word too, as the box is read.
  it.each(['claude', 'codex'] as const)('%s: wrapped inside a word', (engine) => {
    expect(holding(engines[engine].read(boxes[engine]('fix the login', 'bug, then run every te', 'st'), 'fix the login bug, then run every test')))
      .toEqual({ draft: true, nativeDraft: 'pending', box: 'own' })
    expect(holding(engines[engine].read(boxes[engine]('my draft fix the lo', 'gin bug'), 'fix the login bug'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
  })

  // A box read to show the message's start may hold the rest under where the reader ended it: Codex's unruled box ends at its
  // first blank row when a numbered list follows it, and a box whose rule is off screen at its first blank row too.
  const paragraphs = 'From lead: the cleanup leaves workers running.\n\nSee 3f2a9c1, cli/src/workers.ts.\n\nAnswer with harness send lead.'
  const listed = 'Please do these:\n\n1. fix the login bug\n2. run the tests'
  it.each([
    ['codex-0.178.0-draft-paragraphs scrolled back 2 rows', scrolledBack(fixture('codex', 'codex-0.178.0-draft-paragraphs-100x30.txt'), 2), paragraphs],
    // Its draft typed in paragraphs: Codex draws each further row two columns in.
    ['codex-0.172.0-draft with a numbered list', fixture('codex', 'codex-0.172.0-draft-100x30.txt').replace('fix the login bug', listed.replaceAll('\n', '\n  ')), listed],
  ])('%s: read in part, it is read as before', (_how, capture, prompt) => {
    expect(holding(codex.read(capture, prompt))).toEqual({ draft: true, nativeDraft: 'pending', box: 'maybe' })
  })

  // Words before it, the person's on its first row or a teammate's put back on a row above (core/input.ts types a message after
  // both), in a box read to its first blank row: the message starts in its rows and runs on under them.
  const d172 = fixture('codex', 'codex-0.172.0-draft-100x30.txt'), p178 = fixture('codex', 'codex-0.178.0-draft-paragraphs-100x30.txt')
  it.each([
    ['the person\'s words on its first row, 0.172.0 over a numbered list', d172.replace('fix the login bug', `my note: ${listed.replaceAll('\n', '\n  ')}`), listed],
    ['a teammate\'s words put back above it, 0.172.0 over a numbered list', d172.replace('fix the login bug', `put back\n  ${listed.replaceAll('\n', '\n  ')}`), listed],
    ['the person\'s words on its first row, 0.178.0 scrolled back 2 rows', scrolledBack(p178.replace('From lead', 'my note: From lead'), 2), paragraphs],
    ['a teammate\'s words put back above it, 0.178.0 scrolled back 2 rows', scrolledBack(p178.replace('From lead', 'put back\n  From lead'), 2), paragraphs],
  ])('codex, %s: read in part, it is still a draft', (_how, capture, prompt) => {
    expect(holding(codex.read(capture, prompt))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
  })

  // The screen under a box read in part is read from the box's own first row: a `→`, `›` or `❯` in a row under it started the
  // pane's last-marker reading there. And the message may start under a blank row the reader ended the box at, after the
  // person's words. Both were told sent with no Enter while they waited in the box.
  const arrows = 'Please do these:\n\n1. fix the login → retry bug\n2. run the tests', marked = paragraphs.replace('See 3f2a9c1', 'See › 3f2a9c1')
  const short = 'Do these:\n1. fix the login bug'
  it.each([
    ['a row with → in it, 0.172.0 over a numbered list', d172.replace('fix the login bug', arrows.replaceAll('\n', '\n  ')), arrows, 'maybe'],
    ['a row with › in it, 0.178.0 scrolled back 2 rows', scrolledBack(p178.replace('See 3f2a9c1', 'See › 3f2a9c1'), 2), marked, 'maybe'],
    ['the person\'s words and a blank row before it, 0.172.0 over a numbered list', d172.replace('fix the login bug', `my note\n\n${short}`.replaceAll('\n', '\n  ')), short, 'other'],
    ['the person\'s words and a blank row before it, 0.178.0 scrolled back 2 rows', scrolledBack(p178.replace('From lead', 'my note\n\n  From lead'), 2), paragraphs, 'other'],
  ])('codex, %s: read on under the box, it is still a draft', (_how, capture, prompt, box) => {
    expect(holding(codex.read(capture, prompt))).toEqual({ draft: true, nativeDraft: 'pending', box })
  })

  // A box whose end its reader sees, its shade's here (0.180.0 at 40 columns), is never read on under it: the footer's title.
  it('codex: the person\'s numbered words in a shaded box, the message only as the thread title shows it, are not the message', () => {
    const drawn = fixture('codex', 'codex-0.180.0-titled-40x24.txt'), placeholder = '\u001b[2mAsk Codex to do anything', at = drawn.lastIndexOf(placeholder)
    const typing = `${drawn.slice(0, at)}my list:\n\n  1. fix the login bug${drawn.slice(at + placeholder.length)}`
    expect(holding(codex.read(typing, 'hello'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
  })

  // Codex 0.174 and 0.175 on Windows draw their box with neither a rule nor a shade, the thread's title in the footer under it:
  // read on under the box, the title was the message, and the person's words got Enters.
  it.each([
    ['async-question-answered-0.174.0-windows-100x30.txt', 'my list:\n\n  1. fix the login bug'],
    ['async-question-answered-0.175.0-windows-100x30.txt', 'my list:\n\n  1. fix the login bug'],
    ['async-question-answered-0.175.0-windows-100x30.txt', 'my note\n\n  press enter to confirm'],
  ])('codex %s: the person\'s words in an unruled, unshaded box, the message only as the thread title shows it, are not the message', (name, words) => {
    const drawn = fixture('codex', name), typing = drawn.replace('\u001b[2mAsk Codex to do anything', words)
    expect(typing).not.toBe(drawn)
    expect(holding(codex.read(typing, 'start'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
  })

  // An unruled, unshaded box (0.172.0, 0.175.0 on Windows) with its footer off the capture: its last rows are the draft's, not
  // the footer under a blank row, and the message's end was cut off it, told sent with no Enter.
  const windows = fixture('codex', 'async-question-answered-0.175.0-windows-100x30.txt').replace('\u001b[2mAsk Codex to do anything', paragraphs.replaceAll('\n', '\n  '))
  it.each([
    ['0.172.0 in paragraphs, scrolled back 1 row', scrolledBack(d172.replace('fix the login bug', paragraphs.replaceAll('\n', '\n  ')), 1), paragraphs, 'maybe'],
    ['0.175.0 on Windows in paragraphs, scrolled back 2 rows', scrolledBack(windows, 2), paragraphs, 'maybe'],
    ['0.175.0 on Windows in paragraphs after the person\'s words, scrolled back 2 rows', scrolledBack(windows.replace('From lead', 'my note: From lead'), 2), paragraphs, 'other'],
    ['0.172.0 after the person\'s words and a blank row, scrolled back 1 row', scrolledBack(d172.replace('fix the login bug', 'my note\n\n  fix the login bug'), 1), 'fix the login bug', 'other'],
  ])('codex, %s: read on to the capture\'s end, it is still a draft', (_how, capture, prompt, box) => {
    expect(holding(codex.read(capture, prompt))).toEqual({ draft: true, nativeDraft: 'pending', box })
  })

  it.each([
    ['a word of it', 'run', 'clear'],
    ['its start', 'please', 'clear'],
    // Its end could be the rest of it in a box capped above it, as Claude Code caps one: never told sent on that alone.
    ['its end', 'tests', 'unreadable'],
  ])('codex: the person\'s words in its box, %s, the message only as the thread title shows it, are not the message', (_how, words, nativeDraft) => {
    const prompt = 'please run the tests', idle = fixture('codex', 'codex-0.178.0-idle-harness-flags-100x30.txt')
    const typing = titled(idle.replace('\u001b[2mAsk Codex to do anything', words), prompt)
    expect(typing).not.toBe(idle)
    expect(holding(codex.read(typing, prompt))).toEqual({ draft: false, nativeDraft, box: 'maybe' })
  })
})

/**
 * A box the reader cannot read is not an empty one: each reads as it did before the box's own rows were read alone, never
 * `empty`, so no message is told sent on it. Where no capture of the shape was taken, it is made from a real one (paneShapes).
 */
describe('a box that cannot be read', () => {
  const idle = fixture('codex', 'stop-idle-0.180.0-80x24.txt')
  type Case = readonly [string, 'claude' | 'codex', string, string, { draft: boolean, nativeDraft: string, box: string }]
  const unsure = { draft: true, nativeDraft: 'pending', box: 'unreadable' }
  const reads = (engine: 'claude' | 'codex', capture: string, prompt: string, before: Case[4]) => {
    const reading = holding(engines[engine].read(capture, prompt))
    expect(reading).toEqual(before)
    expect(reading.box).not.toBe('empty')
  }

  it.each<Case>([
    ['no box drawn', 'codex', '• Working', 'hello', { draft: false, nativeDraft: 'unreadable', box: 'unreadable' }],
    ['no box drawn', 'claude', '• Working', 'hello', { draft: false, nativeDraft: 'unreadable', box: 'unreadable' }],
    ['nothing on screen', 'codex', '', 'hello', { draft: false, nativeDraft: 'unreadable', box: 'unreadable' }],
    ['nothing on screen', 'claude', '', 'hello', { draft: false, nativeDraft: 'unreadable', box: 'unreadable' }],
    // A capture without its colours: Codex's box is found by its bold `›`.
    ['stop-idle-0.180.0 uncoloured', 'codex', stripVTControlCharacters(idle), 'hello', unsure],
    ['its message above, no box yet', 'claude', '❯ hello\n\n⏺ Working…', 'hello', unsure],
  ])('unreadable: %s, %s', (_how, engine, capture, prompt, before) => reads(engine, capture, prompt, before))

  // Its last 4 rows not in the capture: the box and the footer under it are not read.
  it.each<Case>([
    // The sent message's own row is read as the box, as it was.
    ['stop-idle-0.180.0', 'codex', scrolledBack(idle, 4), 'hello', { draft: true, nativeDraft: 'pending', box: 'own' }],
    ['renamed-session-2.1.317-120', 'claude', scrolledBack(fixture('claude', 'renamed-session-2.1.317-120.txt'), 4), '/rename my-renamed-buddy', unsure],
  ])('scrolled away: %s, %s', (_how, engine, capture, prompt, before) => reads(engine, capture, prompt, before))

  // Claude Code caps a tall draft's box (2.1.339): its last rows alone show, its `❯` row above them out of the box.
  it('capped above its rows: capped-draft-2.1.339-60x40, claude', () => {
    reads('claude', fixture('claude', 'capped-draft-2.1.339-60x40.txt'), capped, { draft: false, nativeDraft: 'unreadable', box: 'maybe' })
  })

  it.each<Case>([
    ['stop-approval-0.180.0', 'codex', fixture('codex', 'stop-approval-0.180.0-80x24.txt'), 'DO:exec_command', unsure],
    ['permission', 'claude', readFileSync(new URL('../../lib/__fixtures__/permission-claude.txt', import.meta.url), 'utf8'),
      'Run this exact command with Bash, nothing else: curl -s https://api.coingecko.com/api/v3/simple/price?ids=bitcoin', unsure],
    ['trust-2.1.351', 'claude', fixture('claude', 'trust-2.1.351-100x30.txt'), 'trust this folder', unsure],
  ])('covered by a dialog: %s, %s', (_how, engine, capture, prompt, before) => reads(engine, capture, prompt, before))

})

/** Pictures in the box (#6162). The real screens are read in claude/pictures.spec.ts and codex/pictures.spec.ts. */
describe.each(['claude', 'codex'] as const)('%s: pictures against the box', (engine) => {
  const read = (capture: string, prompt: string) => engines[engine].read(capture, prompt)
  const box = boxes[engine]

  it('recognizes the literal quoted path alone across 43 columns', () => {
    const path = String.raw`'/Users/Me/O'\''Brien/paste-drops/picture-12345678-a picture.png'`
    const drawn = box(path.slice(0, 41), path.slice(41)).replaceAll(rule, '─'.repeat(43))
    const literal = read(drawn, path)
    expect(literal).toMatchObject({ box: 'own', draft: true, nativeDraft: 'pending', pictures: { marks: [], rest: expect.stringMatching(/^[0-9a-f]{16}$/) } })
    expect(read(drawn, path.replace('a picture', 'another picture')).box).toBe('other')
    expect(read(box(`my draft ${path}`), path).box).toBe('other')
    expect(read(box(`[Image #1]${path}`), path)).toMatchObject({ box: 'other', pictures: { marks: [1], rest: literal.pictures!.rest } })
  })

  it('reads a command\'s box, its words before the marks of its pictures, as its own (#6162)', () => {
    expect(read(box('/review this [Image #1]'), '/review this[Image #]')).toMatchObject({ box: 'own', draft: true, pictures: { marks: [1] } })
    expect(read(box('/review [Image #1][Image #2]'), '/review[Image #][Image #]')).toMatchObject({ box: 'own', draft: true })
    expect(read(box('/review this'), '/review this[Image #]').box).not.toBe('own')
    expect(read(box('/review this [Image #1] and more'), '/review this[Image #]').box).toBe('other')
    expect(read(box('[Image #1] /review this'), '/review this[Image #]').box).toBe('other')
    // Words that are no command still need their pictures first.
    expect(read(box('review this [Image #1]'), '[Image #]review this').box).toBe('other')
  })

  it('reads every recorded screen as an answer that may cross to the core', () => {
    const names = readdirSync(new URL(`../${engine}/__fixtures__/`, import.meta.url)).filter((name) => name.endsWith('.txt'))
    expect(names.length).toBeGreaterThan(100)
    for (const name of names) expect(submissionReading(read(fixture(engine, name), 'hello')), name).toBe(true)
  })

  it('tells what else the box holds without a word of it, its spaces aside', () => {
    const rest = (...rows: string[]) => read(box(...rows), '').pictures!.rest
    expect(rest('my own draft')).toMatch(/^[0-9a-f]{16}$/)
    expect(rest('my own', 'draft')).toBe(rest('my own draft'))
    expect(rest('my own [Image #3] draft')).toBe(rest('my own draft'))
    expect(rest('my own drafts')).not.toBe(rest('my own draft'))
  })

  it('counts 64 marks, and tells none where more stand: a part would be taken for all', () => {
    const marks = (count: number) => Array.from({ length: count }, (_, n) => `[Image #${n + 1}]`).join('')
    expect(read(box(marks(64)), '').pictures?.marks).toHaveLength(64)
    expect(read(box(marks(65)), '').pictures).toBeNull()
    expect(read(box(marks(65)), '[Image #]'.repeat(65))).toMatchObject({ box: 'other', draft: false })
  })

  it('is still a draft behind the person\'s words, which make the box theirs', () => {
    expect(holding(read(box('my note [Image #1][Image #2]run it'), '[Image #][Image #]run it'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
    expect(holding(read(box('my note [Image #1][Image #2]run it'), '[Image #1][Image #3]run it'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
    // One of the person's before ours: the last two and the words are ours, the box is not ours alone.
    expect(holding(read(box('[Image #1][Image #2][Image #3]run it'), '[Image #][Image #]run it'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
  })

  it('could be its own while its words are not all there, and is not without its marks', () => {
    expect(read(box('[Image #1][Image #2]'), '[Image #][Image #]run it').box).toBe('maybe')
    expect(read(box('run it'), '[Image #][Image #]run it').box).toBe('other')
    expect(read(box(), '[Image #][Image #]run it')).toMatchObject({ box: 'empty', pictures: { marks: [], rest: '' } })
  })

  it('reads a message without pictures as before where its words look like the end of a mark', () => {
    expect(holding(read(box('3]'), 'see item 3] first'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'maybe' })
  })

  // Words copied from a conversation, no picture of ours: typed and compared as text, folded into one label with the rest.
  it('reads a text that begins with a numbered mark as it did', () => {
    const text = `[Image #1] ${'is what you sent me before. '.repeat(45)}end`, label = engine === 'codex' ? `[Pasted Content ${text.length} chars]` : '[Pasted text #1]'
    expect(read(box(label), text).box).toBe(engine === 'codex' ? 'own' : 'maybe')
    expect(read(box(label), text.replace('#1', '#')).box).toBe('other')
    expect(holding(read(box('[Image #1] is what'), '[Image #1] is what'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'own' })
  })

  // Ours has no number until the box gives it one; a person can write a mark so, or with a number no agent gives.
  it.each(['[Image #] is how it looks', '[Image #1][Image #1234567890123456] is how it looks'])('reads a text that is in the box as typed as its own: %s', (text) => {
    expect(holding(read(box(text), text))).toEqual({ draft: true, nativeDraft: 'pending', box: 'own' })
  })

  // The box shows all it holds, so its mark alone is not the end of a longer text.
  it('tells the mark a text begins with from its end', () => {
    expect(holding(read(box('[Image #1]'), '[Image #1] is what'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'maybe' })
  })

  // Its Enter would send that picture too. Nor is it gone: it stands there, and is told neither sent nor out of the box.
  it.each<[string, string, string[]]>([
    ['alone', '[Image #1]', ['[Image #1][Image #2]']],
    ['two of ours', '[Image #1][Image #2]', ['[Image #1][Image #2][Image #3]']],
    ['not numbered yet', '[Image #]run it', ['[Image #1]run it[Image #2]']],
    ['behind its words', '[Image #1]run it', ['[Image #1]run it [Image #2]']],
    ['behind words added to its own', '[Image #1]run it', ['[Image #1]run it, and this: [Image #2] too']],
    ['on the next row, broken inside', '[Image #1]run it', ['[Image #1]run it [Ima', 'ge #2]']],
    ['with a draft before it', '[Image #2]run it', ['see [Image #1] and [Image #2]run it[Image #3]']],
    ['behind a mark written in its words', '[Image #1]as in [Image #9]', ['[Image #1]as in [Image #9][Image #2]']],
    ['behind a text that begins with a mark, as typed', '[Image #] is how it looks', ['[Image #] is how it looks[Image #2]']],
  ])('is no draft to send with another picture behind it, nor gone: %s', (_what, prompt, rows) => {
    expect(holding(read(box(...rows), prompt))).toEqual({ draft: false, nativeDraft: 'unreadable', box: 'other' })
  })

  // A command's words come first, its marks behind them (#6162): the last look before its Enter reads them so too.
  it('is still a draft as a command\'s words, then its marks, behind what the box held, and no draft with another picture behind', () => {
    expect(holding(read(box('[Image #1] /review this [Image #2]'), '/review this[Image #]'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
    expect(holding(read(box('[Image #1] /review [Image #2][Image #3]'), '/review[Image #][Image #]'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
    expect(holding(read(box('/review this [Image #1][Image #2]'), '/review this[Image #]'))).toEqual({ draft: false, nativeDraft: 'unreadable', box: 'other' })
    expect(holding(read(box('/review this [Image #1] [Image #2]'), '/review this[Image #][Image #]'))).toMatchObject({ draft: true, nativeDraft: 'pending' })
  })

  it('is no draft as words that are no command, then the marks; a command without pictures reads as before', () => {
    expect(read(box('[Image #1] review this [Image #2]'), '[Image #]review this')).toMatchObject({ draft: false, box: 'other' })
    expect(read(box('review this [Image #1]'), '[Image #]review this')).toMatchObject({ draft: false, box: 'other' })
    expect(holding(read(box('/review this [Image #1]'), '/review this'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
    expect(holding(read(box('/review this'), '/review this'))).toEqual({ draft: true, nativeDraft: 'pending', box: 'own' })
  })

  it.each<[string, string, string]>([
    ['another picture before it', '[Image #1]run it', 'see [Image #7][Image #1]run it'],
    ['a mark written in its words', '[Image #1]as in [Image #9]', 'see [Image #1]as in [Image #9]'],
    ['words added behind it', '[Image #1]run it', '[Image #1]run it, please'],
    ['a folded paste behind it', '[Image #1]run it', '[Image #1]run it[Pasted text #2 +5 lines]'],
    ['no pictures of its own, one behind it', 'run it', 'run it[Image #1]'],
    ['no pictures of its own but a mark in its words, one behind it', 'as in [Image #9]', 'as in [Image #9][Image #1]'],
  ])('is still a draft: %s', (_what, prompt, row) => {
    expect(holding(read(box(row), prompt))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
  })
})

// A box capped above shows a long message's end alone: Claude Code's `↑ 1 more` rule. Its end is never told sent on that alone.
describe('Claude Code: the end of a message with pictures in a box capped above', () => {
  const capped = (...rows: string[]) => ['● Done.', '', '─── ↑ 1 more ───────────────', ...rows.map((row) => `  ${row}`), '─'.repeat(28), '  ? for shortcuts'].join('\n')
  const words = 'review the retry change in the uploader, then run the tests for the queue'
  const read = (rows: string[], prompt: string) => holding(claude.read(capped(...rows), prompt))

  it('is unreadable as a command\'s end, then its marks (#6162)', () => {
    expect(read(['then run the tests for', 'the queue [Image #1]'], `/${words}[Image #]`)).toEqual({ draft: false, nativeDraft: 'unreadable', box: 'maybe' })
    expect(read(['the tests for the queue', '[Image #1][Image #2]'], `/${words}[Image #][Image #]`)).toEqual({ draft: false, nativeDraft: 'unreadable', box: 'maybe' })
    expect(read(['then run the tests for', 'the queue [Image #1] [Image #2]'], `/${words}[Image #]`)).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
  })

  it('reads words that are no command, and a message without pictures, as before', () => {
    expect(read(['then run the tests for', 'the queue [Image #1]'], `[Image #]${words}`)).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
    expect(read(['then run the tests for', 'the queue'], `[Image #]${words}`)).toEqual({ draft: false, nativeDraft: 'unreadable', box: 'maybe' })
    expect(read(['then run the tests for', 'the queue'], `/${words}`)).toEqual({ draft: false, nativeDraft: 'unreadable', box: 'maybe' })
    expect(read(['then run the tests for', 'the queue [Image #1]'], `/${words}`)).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
  })
})

describe('Codex: another picture behind a message with pictures', () => {
  const long = 'a made-up line of fifty letters, one after another. '.repeat(24).trim()
  const label = (text: string) => `[Pasted Content ${text.length} chars]`
  const waits = { draft: false, nativeDraft: 'unreadable', box: 'other' }

  it('stands behind the label of its words, or of a text that begins with a mark', () => {
    expect(holding(codex.read(codexBox(`[Image #1]${label(long)}`), `[Image #1]${long}`))).toEqual({ draft: true, nativeDraft: 'pending', box: 'own' })
    expect(holding(codex.read(codexBox(`[Image #1]${label(long)}[Image #2]`), `[Image #1]${long}`))).toEqual(waits)
    const text = `[Image #1] ${long}`
    expect(holding(codex.read(codexBox(`${label(text)}[Image #2]`), text))).toEqual(waits)
    expect(holding(codex.read(codexBox(`${label(long)}[Image #2]`), long))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
  })

  it('stands in the rows under a box read in part', () => {
    const words = 'Please do these:\n\n1. fix the login bug\n2. run the tests', drawn = fixture('codex', 'codex-0.172.0-draft-100x30.txt')
    const shows = (text: string) => drawn.replace('fix the login bug', text.replaceAll('\n', '\n  '))
    expect(codex.read(shows(`[Image #1]${words}`), `[Image #1]${words}`)).toMatchObject({ draft: true, nativeDraft: 'pending' })
    expect(codex.read(shows(`[Image #1]${words}[Image #2]`), `[Image #1]${words}`)).toMatchObject({ draft: false, nativeDraft: 'unreadable' })
    // A command's words, then its marks (#6162).
    const command = `/review ${words}`
    expect(codex.read(shows(`${command} [Image #1]`), `${command}[Image #]`)).toMatchObject({ draft: true, nativeDraft: 'pending' })
    expect(codex.read(shows(`${command} [Image #1][Image #2]`), `${command}[Image #]`)).toMatchObject({ draft: false, nativeDraft: 'unreadable' })
  })
})

// The words may speak of the pictures by their marks, and begin with one: Codex counts that one in its label.
describe('Codex\'s label for words that begin with a mark of their own, behind the pictures', () => {
  const words = `[Image #1] [Image #2] ${'are what I mean, one after another. '.repeat(40)}end`
  const label = (count: number) => `[Pasted Content ${count} chars]`

  it.each([['not numbered yet', '[Image #][Image #]' + words], ['by their numbers', `[Image #1][Image #2]${words}`]])('is its own: %s', (_how, prompt) => {
    expect(holding(codex.read(codexBox(`[Image #1][Image #2]${label(words.length)}`), prompt))).toEqual({ draft: true, nativeDraft: 'pending', box: 'own' })
    expect(holding(codex.read(codexBox(`my note [Image #1][Image #2]${label(words.length)}`), prompt))).toEqual({ draft: true, nativeDraft: 'pending', box: 'other' })
  })

  it('is not with a picture gone, or another count of letters', () => {
    const prompt = `[Image #1][Image #2]${words}`
    expect(holding(codex.read(codexBox(`[Image #1]${label(words.length)}`), prompt))).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
    expect(holding(codex.read(codexBox(`[Image #1][Image #2]${label(words.length + 1)}`), prompt))).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
  })
})

/** Codex gives no sign that its box goes on over the pane's top but the footer it no longer has room for (#6162). */
describe('Codex\'s box taller than the pane', () => {
  const LONG = 'a made-up line of fifty letters, one after another. '.repeat(24).trim().slice(0, 780).trim()
  it('is read as before for a message without pictures', () => {
    const tall = fixture('codex', 'pictures-two-tall-0.180.0-40x24.txt')
    expect(holding(codex.read(tall, `${LONG} the last`))).toEqual({ draft: false, nativeDraft: 'unreadable', box: 'maybe' })
    // Rows of it are out of sight, so it is not said to be a part of the prompt alone (#6394).
    expect(codex.read(tall, `${LONG} the last`).unsure).toBeUndefined()
    expect(holding(codex.read(tall, 'another message'))).toEqual({ draft: false, nativeDraft: 'clear', box: 'other' })
  })

  // Where the marks begin right over the pane's top, their last ones or the end of one are still in sight.
  it.each<[string, string, SubmissionReading['box'], SubmissionReading['nativeDraft']]>([
    ['the last mark', '[Image #2]', 'maybe', 'unreadable'], ['the end of one', 'ge #2]', 'maybe', 'unreadable'], ['its last sign', ']', 'maybe', 'unreadable'],
    ['the end of one, then one', '#1][Image #2]', 'maybe', 'unreadable'], ['another mark', '[Image #3]', 'other', 'clear'],
    ['all of it, behind a mark of the person\'s', '[Image #1][Image #1][Image #2]', 'other', 'pending'],
  ])('reads a message with pictures by what is in sight: %s', (_what, first, reads, nativeDraft) => {
    const tall = fixture('codex', 'pictures-two-tall-0.180.0-40x24.txt').split('\n')
    const top = tall.findLastIndex((row) => stripVTControlCharacters(row).startsWith('› after another.'))
    const words = stripVTControlCharacters(tall.slice(top).join('\n')).replace(/^› /, '').split('\n').map((row) => row.trim()).join(' ').trim()
    const capture = tall.with(top, tall[top]!.replace('after another.', `${first}after another.`)).join('\n')
    expect(top).toBeGreaterThanOrEqual(0)
    expect(codex.read(capture, `[Image #1][Image #2]${words}`)).toMatchObject({ box: reads, draft: nativeDraft === 'pending', nativeDraft, pictures: null })
  })

  it('is told from any other by nothing drawn under it: no recorded box but that one', () => {
    const shown = readdirSync(new URL('../codex/__fixtures__/', import.meta.url)).filter((name) => name.endsWith('.txt'))
      .flatMap((name) => { const box = codexRows(fixture('codex', name)); return box ? [{ name, cut: box.cut }] : [] })
    expect(shown.length).toBeGreaterThan(100)
    expect(shown.filter(({ cut }) => cut).map(({ name }) => name)).toEqual(['pictures-two-tall-0.180.0-40x24.txt'])
  })
})

describe('the words of a message with pictures', () => {
  it('begin with a mark for each, and are split from them again', () => {
    expect(withPictures(2, 'run it')).toBe('[Image #][Image #]run it')
    expect(withPictures(0, 'run it')).toBe('run it')
    // An engine reads a command only at the start of its box: its pictures go behind its words. A path is no command.
    expect(withPictures(1, '/review this')).toBe('/review this[Image #]')
    expect(withPictures(2, '$skill')).toBe('$skill[Image #][Image #]')
    expect(withPictures(1, '/data/pasted/file-3f9a1c07-logo.png')).toBe('[Image #]/data/pasted/file-3f9a1c07-logo.png')
    expect(splitPictures('[Image #][Image #]run it')).toEqual({ marks: ['[Image #]', '[Image #]'], words: 'run it' })
    expect(splitPictures('[Image #3] [Image #12]\n run it')).toEqual({ marks: ['[Image #3]', '[Image #12]'], words: 'run it' })
    expect(splitPictures(' see [Image #3]')).toEqual({ marks: [], words: ' see [Image #3]' })
  })
})

/**
 * A narrow pane is read as its app drew it: Harness's capture joins wrapped rows (`capture-pane -J`, the pty host's `join`),
 * so the reader gets Codex's and Claude Code's own 40-column layout, its box whole, and reads it as a wide one.
 */
describe('a narrow pane', () => {
  const empty = { draft: false, nativeDraft: 'clear', box: 'empty' }, own = { draft: true, nativeDraft: 'pending', box: 'own' }
  it.each([
    ['codex', 'codex-0.180.0-titled-40x24.txt', 'hello', empty],
    ['codex', 'codex-0.177.4-titled-40x24.txt', 'hello', empty],
    ['codex', 'codex-0.180.0-draft-40x24.txt', 'fix the login bug', own],
    ['codex', 'codex-0.180.0-draft-paragraphs-40x24.txt', 'From lead: the cleanup leaves workers running.\n\nSee 3f2a9c1, cli/src/workers.ts.\n\nAnswer with harness send lead.', own],
    ['claude', 'renamed-session-2.1.358-40x24.txt', 'auto mode on', empty],
    ['claude', 'multiline-draft-2.1.358-40x24.txt', 'please look at the deploy script\nand then run every test', own],
  ] as const)('%s %s', (engine, name, prompt, reading) => {
    expect(holding(engines[engine].read(fixture(engine, name), prompt))).toEqual(reading)
  })
})
