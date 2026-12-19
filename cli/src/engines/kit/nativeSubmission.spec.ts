import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { submission as claude } from '../claude/submission.js'
import { submission as codex } from '../codex/submission.js'

const fixture = (engine: string, name: string): string => readFileSync(new URL(`../${engine}/__fixtures__/${name}`, import.meta.url), 'utf8')
const rule = '─'.repeat(60)
const claudeBox = (...rows: string[]): string => ['● Done.', '', rule, `❯ ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  ? for shortcuts'].join('\n')
const codexBox = (...rows: string[]): string => ['• Done.', '', rule, `\u001b[1m›\u001b[22m ${rows[0] ?? ''}`, ...rows.slice(1).map((row) => `  ${row}`), rule, '  gpt-5.2 default · ~/work'].join('\n')
const boxes = { claude: claudeBox, codex: codexBox }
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

describe('a folded message', () => {
  const lines = ['one', 'two', 'three', 'four', 'five'].join('\n')

  it('is its own in Codex when the label alone counts its characters', () => {
    const prompt = `${'words é😀 '.repeat(200)}end`
    expect(codex.read(codexBox(`[Pasted Content ${[...prompt].length} chars]`), prompt).box).toBe('own')
    expect(codex.read(codexBox(`[Pasted Content ${[...prompt].length + 1} chars]`), prompt).box).toBe('other')
    expect(codex.read(codexBox(`[Pasted Content ${[...prompt].length} chars] and more`), prompt).box).toBe('other')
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
    const prompt = 'Please review the retry change in the uploader, then run the tests for the queue and tell me which ones fail; kiểm tra lại giúp em phần thử lại → rồi báo kết quả. '.repeat(12)
    expect(claude.read(drawn, prompt).box).toBe('maybe')
    expect(claude.read(drawn, 'another message').box).toBe('other')
  })
})
