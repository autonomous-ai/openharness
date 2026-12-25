import { readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { submission as claude } from '../claude/submission.js'
import { submission as codex } from '../codex/submission.js'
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
