/**
 * What agy's code says of a message Harness typed: which key comes after its Enter, and whether its box still holds it. Read
 * off real screens of 1.6.3 (`__fixtures__/`); `screen` makes the ones that were not captured.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AGY_SUBMISSION } from './contract.js'
import { agyBox } from './pane.js'
import { agySubmission, submission } from './submission.js'

const fixture = (name: string): string => {
  const [, what, size] = /^(.*)-(\d+x\d+)$/.exec(name)!
  return readFileSync(new URL(`./__fixtures__/${what}-1.6.3-${size}.txt`, import.meta.url), 'utf8')
}
const plain = (line: string) => line.replace(/\u001b\[[0-9;:]*m/g, '').trimEnd()
/** The capture [name] with the rows of its queue, or of its box, written over, and the box's rules drawn [columns] wide. */
const screen = (name: string, { queue, box, columns }: { queue?: string[]; box?: string[]; columns?: number }): string => {
  const rows = fixture(name).split('\n')
  const isRule = (row: string) => /^─{8,}$/.test(plain(row))
  const bottom = rows.findLastIndex(isRule)
  const top = rows.findLastIndex((row, index) => index < bottom && isRule(row))
  expect(top).toBeGreaterThan(0)
  if (columns) rows[top] = rows[bottom] = '─'.repeat(columns)
  if (box) rows.splice(top + 1, bottom - top - 1, ...box)
  if (queue) {
    const last = rows.findLastIndex((row, index) => index < top && plain(row).startsWith('▸ '))
    expect(last).toBe(top - 1)
    const first = rows.slice(0, top).findLastIndex((row) => !plain(row).startsWith('▸ ')) + 1
    rows.splice(first, top - first, ...queue)
  }
  return rows.join('\n')
}
const KEY = '(alt+m to send immediately)'
const lines = (first: string, count: number) => [first, ...Array.from({ length: count - 1 }, (_, index) => `line ${index + 2}`)].join('\n')

const SHORT = 'wait for the deploy'
const LINES = lines('line 1 of a long message with words to fill it', 31)
const WIDE = `one long row ${Array.from({ length: 200 }, (_, index) => `word${index}`).join(' ')}`
const TEAMMATE = '[m1abc from Teammate-ab12 · Claude Code]\nthe build is green'
const WRAPPED = 'half a thought that is long enough to wrap onto a second row of this narrow pane, and a third one'

/** Screens whose queue is one row, the message typed. */
const OURS: [what: string, capture: string, text: string][] = [
  ['its row whole', fixture('working-queued-110x32'), 'Note typed what is this?'],
  ['its row whole, the message ending in newlines the paste leaves out', fixture('working-queued-110x32'), 'Note typed what is this?\n\n'],
  ['its row cut inside its words', fixture('working-queued-42x21'), SHORT],
  ['a longer message cut', fixture('working-queued-long-42x21'), 'then run the whole suite again and tell me what fails'],
  ['several lines, the first one shown', screen('working-two-queued-110x40', { queue: [`▸ one small note about the work at hand and.... ${KEY}`] }),
    'one small note about the work at hand and.\nmore of it'],
  ['31 lines', fixture('working-queued-lines-110x34'), LINES],
  ['31 lines, the first one cut', fixture('working-queued-lines-42x24'), LINES],
  ['one long row', fixture('working-queued-wide-110x34'), WIDE],
  ['a teammate\'s two lines', fixture('working-queued-two-110x34'), TEAMMATE],
  ['its own words ending in dots', screen('working-queued-110x32', { queue: [`▸ hold on... ${KEY}`] }), 'hold on...'],
  ['one short word, whole', screen('working-queued-110x32', { queue: [`▸ ok ${KEY}`] }), 'ok'],
  // A wide character takes two columns, so the cut ends one short of the pane's edge.
  ['wide characters cut', screen('working-queued-42x21', { queue: [`▸ 请等待部... ${KEY}`] }), '请等待部署完成再继续'],
]

describe('the key after a message\'s Enter', () => {
  const mac = agySubmission({ platform: 'darwin' })
  const windows = agySubmission({ platform: 'win32' })

  it.each(OURS)('%s: Alt+M', (_, capture, text) => {
    expect(mac.nextKey!(capture, text)).toBe('alt-m')
  })

  it.each(OURS)('%s: never Alt+M on Windows', (_, capture, text) => {
    expect(windows.nextKey!(capture, text)).toBeNull()
  })

  const row = (text: string, name = 'working-queued-110x32') => screen(name, { queue: [`▸ ${text} ${KEY}`] })
  it.each<[string, string, string]>([
    // Another's row, which looks like ours.
    ['a row that is not ours', fixture('working-queued-110x32'), SHORT],
    ['a person\'s draft in front of ours', row(`and then ${SHORT}`), SHORT],
    ['more typed behind ours', row(`${SHORT} please`), SHORT],
    ['a whole row that ours only starts with', row('wait for'), SHORT],
    ['a whole row that is only the first line of ours', row(SHORT), `${SHORT}\nand tell me`],
    ['the first line of another, room left on its row for more of ours', row('please fix the build...'), 'please fix the build of the app'],
    ['the first line of another, ours of several lines', row('please fix...'), 'please fix the build\nand the tests'],
    ['31 lines, the first one another', fixture('working-queued-lines-110x34'), lines('line 1 of another message', 31)],
    ['31 lines, the first one cut and another', fixture('working-queued-lines-42x24'), lines('line 10', 31)],
    ['one long row, another', fixture('working-queued-wide-110x34'), WIDE.replace('word7', 'word')],
    ['a teammate\'s, another\'s id', fixture('working-queued-two-110x34'), TEAMMATE.replace('m1abc', 'm2abc')],
    // Too little of a row to say whose it is.
    ['a row cut to nothing', row('...'), SHORT],
    ['a row cut to nothing, ours only dots', row('...'), '...'],
    ['a row cut to a few letters', screen('working-queued-42x21', { columns: 40, queue: [`▸ please ... ${KEY}`] }), 'please fix the build'],
    ['an empty row', row(''), SHORT],
    ['an empty row, ours only spaces', row(''), '   '],
    ['a message of nothing', fixture('working-queued-110x32'), ''],
    // agy's label of a folded paste, never seen in its queue.
    ['a folded label for a row', row('[Pasted text #1 +31 lines]'), LINES],
    // The key it can't be told, or is another.
    ['no key named', fixture('working-queued-30x18'), SHORT],
    ['another key named', screen('working-queued-110x32', { queue: [`▸ ${SHORT} (ctrl+alt+shift+f12 to send immediately)`] }), SHORT],
    // Not alone in the queue: the key would send the other's too.
    ['the person\'s message first', screen('working-two-queued-110x40', { queue: ['▸ mine', `▸ ${SHORT} ${KEY}`] }), SHORT],
    ['two rows both as ours', fixture('working-two-queued-110x40'), 'one small note about the work at hand and.\nmore of it'],
    ['a row of a shape not known behind ours', screen('working-queued-110x32', { queue: [`▸ ${SHORT} ${KEY}`, '  more'] }), SHORT],
    // A pane too short for all agy draws shows the end of it alone.
    ['the row over ours off the pane\'s top', fixture('working-two-queued-110x40').replace(/^[^]*\n(?=.*▸ )/, ''), 'one small note about the work at hand and.\nmore of it'],
    // Nothing of ours waits.
    ['sent already, its row still there', fixture('working-sent-now-42x21'), 'then run the whole suite again and tell me what fails'],
    ['read already', fixture('working-sent-now-110x40'), 'Note now first\nsecond line'],
    ['no queue', fixture('working-tool-110x32'), SHORT],
    ['idle', fixture('idle-first-110x32'), SHORT],
    ['idle, a message of nothing', fixture('idle-first-110x32'), ''],
    // The box holds something: ours before agy took its Enter, or the person's. The key was measured with an empty box alone.
    ['ours queued, something typed since', screen('working-queued-110x32', { box: ['> also'] }), 'Note typed what is this?'],
    ['ours queued, the same still in the box', screen('working-queued-110x32', { box: ['> Note typed what is this?'] }), 'Note typed what is this?'],
    ['ours in the box, idle', fixture('draft-wrapped-60x24'), WRAPPED],
    ['ours in the box, working', fixture('working-draft-60x24'), 'typed while it works'],
    ['a folded label in the box', fixture('working-draft-long-110x40'), LINES],
    // No box of agy's.
    ['a question', fixture('question-110x32'), SHORT],
    ['a permission', fixture('permission-110x32'), SHORT],
    ['the trust question', fixture('trust-110x32'), SHORT],
    ['shell mode', fixture('shell-draft-110x52'), 'ls -la'],
    ['agy gone', fixture('ended-killed-90x26'), SHORT],
    ['an empty capture', '', SHORT],
  ])('%s: none', (_, capture, text) => {
    expect(mac.nextKey!(capture, text)).toBeNull()
    expect(windows.nextKey!(capture, text)).toBeNull()
  })

  it('shell mode\'s own words are never taken for ours', () => {
    const shell = screen('draft-42x18', { box: [`! ${SHORT}`] })
    expect(mac.nextKey!(shell, SHORT)).toBeNull()
    expect(submission.read(shell, SHORT).box).toBe('unreadable')
  })

  it('answers for this computer unless told another', () => {
    const [, capture, text] = OURS[0]
    expect(submission.nextKey!(capture, text)).toBe(process.platform === 'win32' ? null : 'alt-m')
  })
})

describe('what agy\'s box holds of a message', () => {
  const OWN = { box: 'own', draft: true, nativeDraft: 'pending', composer: true }
  const MAYBE = { box: 'maybe', draft: false, nativeDraft: 'unreadable', composer: true }
  const EMPTY = { box: 'empty', draft: false, nativeDraft: 'clear', composer: true }
  const OTHER = { box: 'other', draft: false, nativeDraft: 'clear', composer: true }
  const UNREADABLE = { box: 'unreadable', draft: false, nativeDraft: 'unreadable', composer: false }
  const label = (text: string) => screen('draft-long-110x40', { box: [`> [Pasted text #2 ${text}]`] })

  it.each<[string, string, string, object]>([
    ['exactly it', fixture('working-draft-60x24'), 'typed while it works', { ...OWN, exact: true }],
    ['exactly it, wrapped, how wide the pane is not said', fixture('draft-wrapped-60x24'), `${WRAPPED}\n`, OWN],
    ['a folded paste of as many lines', fixture('draft-long-110x40'), LINES, MAYBE],
    ['the same in a turn', fixture('working-draft-long-110x40'), `${LINES}\n`, MAYBE],
    ['a folded paste of nine lines', fixture('draft-nine-rows-80x12'), lines('line 1', 9), MAYBE],
    ['a folded paste of other lines', fixture('draft-long-110x40'), lines('line 1', 30), OTHER],
    ['a folded row of as many characters', label('1188 chars'), 'a'.repeat(1188), MAYBE],
    ['a folded row of other characters', label('1188 chars'), 'a'.repeat(1187), OTHER],
    // Measured: 1,203 whole characters in 2,643 bytes read `1203 chars`; one of two UTF-16 units counts as one, too.
    ['a folded row, its whole characters counted', label('1000 chars'), 'ế'.repeat(1000), MAYBE],
    ['a folded row of another\'s characters, as many as its bytes', label('3000 chars'), 'ế'.repeat(1000), OTHER],
    ['a folded row of emoji, each counted once', label('1000 chars'), '🚀'.repeat(1000), MAYBE],
    ['a folded row of emoji, not by their halves', label('2000 chars'), '🚀'.repeat(1000), OTHER],
    // A message whose end opens the list is typed with one space after it, which a folded paste keeps.
    ['a folded row whose end opens the list, its space counted', label('1305 chars'), `${'a'.repeat(1299)} @sam`, MAYBE],
    ['a folded row whose end opens the list, without its space', label('1304 chars'), `${'a'.repeat(1299)} @sam`, OTHER],
    ['a folded row whose end opens none, a space too many', label('1001 chars'), 'a'.repeat(1000), OTHER],
    ['a folded paste whose end opens the list', fixture('draft-long-110x40'), `${LINES} @sam`, MAYBE],
    ['a folded paste with words behind it', screen('draft-long-110x40', { box: ['> [Pasted text #1 +31 lines] also'] }), LINES, OTHER],
    // A box that scrolled says so in its first row.
    ['two rows of it, none said to be over them', screen('draft-42x18', { box: ['> line 2', '  line 3'] }), lines('line 1', 9), OTHER],
    ['two rows, not of it', fixture('draft-two-lines-110x32'), SHORT, OTHER],
    ['it with more typed behind', screen('draft-42x18', { box: [`> ${SHORT} also`] }), SHORT, OTHER],
    ['it with more typed before', screen('draft-42x18', { box: [`> also ${SHORT}`] }), SHORT, OTHER],
    ['one row of it', screen('draft-42x18', { box: ['> line 2'] }), lines('line 1', 9), OTHER],
    ['another\'s words', fixture('draft-42x18'), SHORT, OTHER],
    ['another\'s words, against nothing', fixture('draft-42x18'), '', OTHER],
    ['nothing', fixture('idle-first-110x32'), SHORT, EMPTY],
    ['nothing, against nothing', fixture('idle-first-110x32'), '', EMPTY],
    ['nothing, it is queued', fixture('working-queued-110x32'), 'Note typed what is this?', EMPTY],
    ['no box, a question', fixture('question-110x32'), SHORT, UNREADABLE],
  ])('%s', (_, capture, prompt, reading) => {
    expect(submission.read(capture, prompt)).toEqual(reading)
  })

  // To the letter (#6394): what its rows leave open, a blank or a line break that differs, is never it.
  it('it to the letter: as agy wraps it in a pane that wide, and nothing that only reads alike', () => {
    const exact = (capture: string, prompt: string, columns?: number) => submission.read(capture, prompt, columns).exact === true
    const wrapped = fixture('draft-wrapped-60x24')
    expect(exact(wrapped, WRAPPED, 60)).toBe(true)
    for (const columns of [undefined, 50, 80]) expect(exact(wrapped, WRAPPED, columns), String(columns)).toBe(false)
    const words = WRAPPED.split(' ')
    for (const near of [WRAPPED.replace(' ', '  '), WRAPPED.replace(' ', '\n'), WRAPPED.replace(' ', ''), words.slice(0, -1).join(' '), WRAPPED + WRAPPED, `${WRAPPED}s`]) {
      expect(exact(wrapped, near, 60), near).toBe(false)
    }
    const two = fixture('draft-two-lines-110x32'), shown = agyBox(two)!
    const lines = 'text' in shown ? shown.text.split('\n').map((row) => row.trim()) : []
    expect(lines).toHaveLength(2)
    expect(exact(two, lines.join('\n'), 110)).toBe(true)
    expect(exact(two, lines.join(' '), 110)).toBe(false)
    // A blank before them, and a hint that reads like them.
    expect(exact(screen('draft-42x18', { box: [`>  ${SHORT}`] }), SHORT, 42)).toBe(false)
    expect(exact(screen('draft-42x18', { box: [`\u001b[94m> \u001b[90m${SHORT}\u001b[39m`] }), SHORT, 42)).toBe(false)
    expect(exact(screen('draft-42x18', { box: [`\u001b[94m>\u001b[39m ${SHORT}`] }), SHORT, 42)).toBe(true)
    // A label for the words is no reading of them, nor is an empty box.
    expect(exact(fixture('draft-long-110x40'), LINES, 110)).toBe(false)
    expect(exact(fixture('idle-first-110x32'), '', 110)).toBe(false)
  })

  it('a turn\'s prompt is the whole of what agy recorded', () => {
    expect(submission.echo('a\nb')).toEqual({ start: 0, end: 3 })
  })
})

describe('what a box shorter than its text holds of a message', () => {
  const [ONE, TWO] = ['[m1abc234 from Teammate-ab12 · Claude Code]\nWhich port does the daemon serve?', '[m2def567 from Teammate-cd34 · Codex]\nAnd which one does the app use?']
  const MANY = ['[m1abc234 from Teammate-ab12 · Claude Code]', ...Array.from({ length: 30 }, (_, index) => `row ${index + 2} of a long message with some words to fill it`)].join('\n')
  const WORDS = `one long row ${Array.from({ length: 160 }, (_, index) => `word${index}`).join(' ')}`
  const holds = (capture: string, message: string) => submission.read(capture, message).box
  const marker = (above: number) => `\u001b[94m>\u001b[39m \u001b[90m↑ ${above} more lines\u001b[39m`
  /** Made: a box [columns] wide that shows [rows] under agy's own row for the [above] over them. */
  const tall = (above: number, rows: string[], columns = 42) => screen('draft-42x18', { columns, box: [marker(above), ...rows.map((row) => `  ${row}`)] })
  /** Made from the capture [name]: its box scrolled by [above] rows, or its own scrolled box with [change] made to its rows. */
  const redrawn = (name: string, change: (rows: string[]) => string[]) => {
    const rows = fixture(name).split('\n')
    const bottom = rows.findLastIndex((row) => /^─{8,}$/.test(plain(row)))
    const top = rows.findLastIndex((row, index) => index < bottom && /^─{8,}$/.test(plain(row)))
    return screen(name, { box: change(rows.slice(top + 1, bottom)) })
  }
  const scrolled = (name: string, above: number) => redrawn(name, (rows) => [marker(above), ...rows.slice(above)])

  const TALL: [name: string, message: string][] = [
    ['stopped-many-lines-110x40', MANY], ['stopped-many-lines-80x24', MANY], ['stopped-wide-80x24', WORDS], ['stopped-wide-42x24', WORDS],
  ]
  it.each(TALL)('%s: its last rows and the count of those over them are its own', (name, message) => {
    expect(submission.read(fixture(name), message)).toEqual({ box: 'own', draft: true, nativeDraft: 'pending', composer: true })
    expect(holds(fixture(name), `${message}\n`)).toBe('own')
  })

  it.each(TALL)('%s: a count one off is another\'s, or ours with the person\'s words above it', (name, message) => {
    const above = Number(/↑ (\d+) more lines/.exec(fixture(name))![1])
    for (const other of [above - 1, above + 1]) expect(holds(redrawn(name, ([, ...rows]) => [marker(other), ...rows]), message), String(other)).toBe('other')
  })

  it.each(TALL)('%s: words behind ours, a row more or less, or an edit in a row shown', (name, message) => {
    const above = Number(/↑ (\d+) more lines/.exec(fixture(name))![1])
    const changed: [string, (rows: string[]) => string[]][] = [
      ['a row behind', ([, , ...rows]) => [marker(above + 1), ...rows, '  and mine']],
      ['a word behind', (rows) => [...rows.slice(0, -1), `${rows.at(-1)!.trimEnd()} mine`]],
      ['a blank row behind', ([, , ...rows]) => [marker(above + 1), ...rows, '']],
      ['its last row gone', (rows) => rows.slice(0, -1)],
      ['a letter changed', (rows) => rows.map((row, index) => index === 3 ? row.replace('wo', 'wa') : row)],
      ['a space added', (rows) => rows.map((row, index) => index === 3 ? row.replace(' wo', '  wo') : row)],
    ]
    for (const [what, change] of changed) expect(holds(redrawn(name, change), message), what).toBe('other')
  })

  it.each(TALL)('%s: agy\'s row written by a person proves nothing', (name, message) => {
    expect(holds(redrawn(name, ([first, ...rows]) => [plain(first), ...rows]), message)).toBe('other')
  })

  it('a box that shows nothing under that row is not told by its count', () => {
    expect(holds(tall(9, []), lines('line 1', 9))).toBe('other')
  })

  // Each proves a clause of agy's wrapping that no other does. What was typed for each is beside them.
  const TYPED = Object.entries(JSON.parse(readFileSync(new URL('./__fixtures__/stopped-typed.json', import.meta.url), 'utf8')) as Record<string, string>)
  it.each(TYPED)('%s: its rows are where agy breaks them', (name, message) => {
    expect(submission.read(fixture(name), message)).toEqual({ box: 'own', draft: true, nativeDraft: 'pending', composer: true })
    const fewer = message.split(/(?<=[ ，。])/).slice(12).join('')
    for (const other of [`one row more\n${message}`, fewer, message.replace(/\S+$/, 'another')]) expect(holds(fixture(name), other)).toBe('other')
  })

  // Every row agy drew of these, whole: scrolled, so that its breaks are asked.
  it.each([
    ['stopped-wide-110x40', WORDS],
    ['draft-long-row-60x30', 'one long row without a break, '.repeat(24).trim()],
  ])('%s: a row holds the words that fit, at another width', (name, message) => {
    for (const above of [1, 5, 9]) expect(holds(scrolled(name, above), message), String(above)).toBe('own')
  })

  it('several messages that came back, joined by a newline, and neither one alone', () => {
    const [name, both] = ['stopped-two-110x40', `${ONE}\n${TWO}`]
    expect(holds(fixture(name), both)).toBe('own')
    expect(holds(scrolled(name, 2), both)).toBe('own')
    for (const alone of [ONE, TWO]) for (const capture of [fixture(name), scrolled(name, 1), scrolled(name, 2)]) expect(holds(capture, alone), alone).toBe('other')
  })

  it.each(['stopped-theirs-then-one-110x40', 'stopped-one-then-theirs-110x40'])('%s: the person\'s words with ours', (name) => {
    expect(holds(fixture(name), ONE)).toBe('other')
    expect(holds(scrolled(name, 1), ONE)).toBe('other')
  })

  it('a message whose end opens the list, without the space typed after it', () => {
    expect(holds(fixture('stopped-at-110x40'), 'thanks @sam')).toBe('own')
    expect(holds(tall(2, ['line 3', 'line 4 @sam']), `${lines('line 1', 4)} @sam`)).toBe('own')
  })

  // 42 columns: 39 for the text.
  const FILL = 'one two three four five six seven' // 33 columns
  it.each<[string, string[], string]>([
    ['a word with its space up to the last column', ['line 2', `${FILL} full`, 'then'], `line 1\nline 2\n${FILL} full then`],
    ['a word whose space has no column left', ['line 2', FILL, 'fulls then'], `line 1\nline 2\n${FILL} fulls then`],
    ['a line\'s last word, which needs no space', ['line 2', `${FILL} fulls`], `line 1\nline 2\n${FILL} fulls`],
    ['a line\'s last word, too long', ['line 2', FILL, 'fuller'], `line 1\nline 2\n${FILL} fuller`],
    ['a blank row', ['line 2', '', 'line 4'], 'line 1\nline 2\n\nline 4'],
    ['wide spaces, which break and take two columns', ['line 2', `${FILL}　ab`, 'cd　请等待'], `line 1\nline 2\n${FILL}　ab　cd　请等待`],
    ['a word longer than a row, behind a space', ['', '部'.repeat(19), '部部 then'], `line 1\n ${'部'.repeat(21)} then`],
    ['a hard space, which does not break', ['line 2', FILL, '10 000 rows'], `line 1\nline 2\n${FILL} 10\u00a0000 rows`],
  ])('%s', (_, rows, message) => {
    expect(holds(tall(1, rows), message)).toBe('own')
    expect(holds(tall(2, rows), message)).toBe('other')
  })

  it.each([
    ['a thin space', 'a\u2009b'], ['a narrow hard space', 'a\u202fb'], ['letters of a script never tried', 'ทดสอบ'], ['another', 'مرحبا'],
    ['a sign drawn as an emoji or not', '⚠'], ['an emoji newer than the widths known', '🫩'], ['a letter that is not drawn', 'a\u200bb'], ['half a flag', '🇻'],
  ])('%s in a line longer than a row: not told for sure, whatever the count; in a short one it takes no row more', (_, sign) => {
    const rows = ['line 2', 'line 3']
    for (const above of [1, 2, 9]) expect(holds(tall(above, rows), `${FILL} ${sign} then\n${rows.join('\n')}`), String(above)).toBe('maybe')
    expect(holds(tall(2, rows), `${sign} then\n1\n${rows.join('\n')}`)).toBe('own')
    expect(holds(tall(2, [...rows, 'and mine']), `${FILL} ${sign} then\n${rows.join('\n')}`)).toBe('other')
  })

  it('a tab is four spaces, in a box that holds the whole text too', () => {
    const own = { box: 'own', draft: true, nativeDraft: 'pending', composer: true }
    expect(submission.read(screen('draft-42x18', { box: ['> if ready:', '      go    on'] }), 'if ready:\n\tgo\ton')).toEqual(own)
    expect(submission.read(tall(1, ['if ready:', '    go    on']), 'line 1\nif ready:\n\tgo\ton')).toEqual(own)
  })

  // Far over a pass and under one that begins again at each row.
  it.each([['28,000 lines', 'một dòng dài hơn một hàng của ô nhập này\n'.repeat(28_000)], ['28 KB in one word', '👩‍💻'.repeat(2_600)]])('%s are read in one pass', (_, message) => {
    const before = process.cpuUsage()
    expect(holds(tall(1, [message.slice(-10).trim()]), message)).toBe('other')
    const { user, system } = process.cpuUsage(before)
    expect((user + system) / 1_000).toBeLessThan(5_000)
  })
})

it('agy takes typing in a turn, and names the key after an Enter', () => {
  expect(AGY_SUBMISSION).toEqual({ typesWhileBusy: true, verifyMs: 8_000, busyInput: { mode: 'native_input' }, keyAfterEnter: true, opensList: expect.any(RegExp) })
  expect(submission.policy).toBe(AGY_SUBMISSION)
})

describe('a message whose end opens agy\'s list of files', () => {
  const opens = (text: string) => AGY_SUBMISSION.opensList!.test(text)

  // These ends, and those below that do not, were typed into a real agy 1.6.3 (for notes/, another folder's name).
  it.each(['@', '@not', '.@not', '-@not', '_@not', '/@not', ':@not', ',@not', '[@not', "'@not", '`@not', '=@not', '…@not', '“@not', '(@not', '"@not',
    '@@not', '@docs/@not', '(see @not)', '@not.', '@not,', '@not?', '**@not**', '<@not>'])('%s does, alone, after words and on a last line', (end) => {
    for (const text of [end, `thanks ${end}`, `thanks\n${end}`]) expect(opens(text), text).toBe(true)
  })

  it.each(['1@not', 'ế@not', '@x@not', 'a.b@not', 'joe@not', 'joe@', '/not', './not', 'notes/', '#not', '!not', '@not ', '@not now', '@not\nnow', '/model ', ''])(
    '%j does not', (end) => {
      for (const text of [end, `thanks ${end}`]) expect(opens(text), text).toBe(false)
    })

  // 28 KB is the longest paste known to submit. The bound is far over a pass (about 1 ms) and under one begun again at each `@`.
  it.each(['@', 'a', '@a'])('is told in one pass of 28 KB of %j, a space after it or none', (of) => {
    const long = of.repeat(28 * 1024 / of.length)
    for (const text of [long, `${long} `, `@${long}`, `@${long} `]) {
      const before = process.cpuUsage()
      opens(text)
      const { user, system } = process.cpuUsage(before)
      expect((user + system) / 1_000).toBeLessThan(200)
    }
  })
})

it('a screen made here is one agy\'s reader reads as drawn', () => {
  expect(agyBox(screen('working-queued-42x21', { columns: 40, queue: [`▸ please ... ${KEY}`] })))
    .toEqual({ text: '', queue: [{ text: 'please ...', key: 'alt+m' }] })
  expect(agyBox(screen('working-queued-110x32', { queue: [`▸ ${SHORT} ${KEY}`, '  more'] }))?.queue).toHaveLength(2)
})
