/**
 * `maskPaneView`: a pane's question is read with each key masked, so every client the core shapes it for shows
 * `[secret]`. Every secret here is fake, joined at run time.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { PaneView, QuestionRow, QuestionView } from '../engines/facets/screen.js'
import { maskPaneView } from './paneQuestionMask.js'
import { stripAnsi } from '../engines/kit/pane.js'
import { screenFor } from '../engines/screens.js'

const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const OTHER_KEY = fake('sk-', 'Other0Key'.repeat(3))
const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))

const row = (number: string, label: string, extra: Partial<QuestionRow> = {}): QuestionRow => ({ number, label, checked: false, ...extra })
const question = (rows: QuestionRow[], extra: Partial<QuestionView> = {}): QuestionView =>
  ({ kind: 'question', question: 'Which one?', rows, multi: false, typeRow: null, ...extra })
const labels = (view: ReturnType<typeof maskPaneView>) => (view?.kind === 'question' ? view.rows.map((r) => r.label) : [])
/** Read off a pane with nothing else on it: no run broken at its edge. */
const mask = (view: PaneView, place: number | null = null) => maskPaneView(view, '', place)

describe('maskPaneView', () => {
  it('masks the question, the labels and the free-text row', () => {
    const view = mask(question([row('1', `Use ${KEY}`), row('2', 'No')], {
      question: `Deploy with ${KEY}?`, typeRow: row('3', `Type ${KEY}`),
    }))
    if (view?.kind !== 'question') throw new Error('not a question')
    expect(view.question).toBe('Deploy with [secret]?')
    expect(labels(view)).toEqual(['Use [secret]', 'No'])
    expect(view.typeRow?.label).toBe('Type [secret]')
    expect(leaks(JSON.stringify(view), KEY)).toBe(false)
  })

  it('leaves numbers, checks, walks and the whole dialog as they are', () => {
    const dialog = `$ export OPENAI_API_KEY=${KEY}\n1. Yes\n2. No`
    const view = mask(question([row('1', `Yes ${KEY}`, { checked: true, walk: 'down' }), row('2', 'No')], {
      permission: true, enterSubmits: true, multi: true, dialog,
    }))
    if (view?.kind !== 'question') throw new Error('not a question')
    expect(view.rows).toEqual([row('1', 'Yes [secret]', { checked: true, walk: 'down' }), row('2', 'No')])
    // The approval's id and the pair's floor rest on the whole dialog as painted (spec Decision 8).
    expect(view.dialog).toBe(dialog)
    expect(view).toMatchObject({ permission: true, enterSubmits: true, multi: true })
  })

  it('leaves a review view and no view as they are', () => {
    const review = { kind: 'review' as const, submitRow: '1' }
    expect(mask(review)).toBe(review)
    expect(mask(null)).toBeNull()
  })

  it('two options that mask to the same words get their row numbers', () => {
    const view = mask(question([row('1', `Use ${KEY}`), row('2', `Use ${OTHER_KEY}`), row('3', 'No')]))
    expect(labels(view)).toEqual(['(1) Use [secret]', '(2) Use [secret]', 'No'])
  })

  it('options that differ only in case or a trailing dot after masking are numbered too', () => {
    const view = mask(question([row('1', `Use ${KEY}.`), row('2', `use ${OTHER_KEY}`)]))
    expect(labels(view)).toEqual(['(1) Use [secret].', '(2) use [secret]'])
  })

  it('two options the same before masking stay as they are', () => {
    const view = mask(question([row('1', `Use ${KEY}`), row('2', `Use ${KEY}`)]))
    expect(labels(view)).toEqual(['Use [secret]', 'Use [secret]'])
  })

  it('numbers an option by its own row number, as the pane shows it', () => {
    const view = mask(question([row('2', `Use ${KEY}`), row('3', `Use ${OTHER_KEY}`)], {
      typeRow: row('4', 'Type something.'),
    }))
    if (view?.kind !== 'question') throw new Error('not a question')
    expect(labels(view)).toEqual(['(2) Use [secret]', '(3) Use [secret]'])
    expect(view.typeRow?.label).toBe('Type something.')
  })

  it('numbers a row the pane walks to, which shows no number, by its place from 1', () => {
    const view = mask(question([row('0', `Allow ${KEY}`, { walk: 'right' }), row('1', `Allow ${OTHER_KEY}`, { walk: 'right' })]))
    expect(labels(view)).toEqual(['(1) Allow [secret]', '(2) Allow [secret]'])
  })

  it('two long options that read the same up to the dial\'s 80-byte cut are numbered', () => {
    const tail = 'with oat milk and no sugar, served hot in the tall blue mug'
    const view = mask(question([row('1', `Use ${KEY} ${tail} by the door`), row('2', `Use ${OTHER_KEY} ${tail} by the window`)]))
    expect(labels(view)).toEqual([`(1) Use [secret] ${tail} by the door`, `(2) Use [secret] ${tail} by the window`])
  })

  it('an option whose masked label starts with another\'s is numbered', () => {
    const view = mask(question([row('1', `Use ${KEY}`), row('2', `Use ${OTHER_KEY} today`), row('3', 'No')]))
    expect(labels(view)).toEqual(['(1) Use [secret]', '(2) Use [secret] today', 'No'])
  })

  it('options that start alike before masking stay as they are', () => {
    const view = mask(question([row('1', 'Yes'), row('2', `Yes, and don't ask again for: curl ${KEY}`), row('3', 'No')]))
    expect(labels(view)).toEqual(['Yes', 'Yes, and don\'t ask again for: curl [secret]', 'No'])
  })

  it('a question whose words hold a key gains its tab\'s place', () => {
    const view = mask(question([row('1', 'Yes')], { question: `Use ${KEY}?` }), 2)
    expect(view?.kind === 'question' && view.question).toBe('(2) Use [secret]?')
  })

  it('a question with no key, or with no tab, gains no place', () => {
    expect(mask(question([row('1', 'Yes')], { question: 'Deploy now?' }), 2)).toMatchObject({ question: 'Deploy now?' })
    expect(mask(question([row('1', 'Yes')], { question: `Use ${KEY}?` }))).toMatchObject({ question: 'Use [secret]?' })
  })

  it('reads a label as the core does: its copy of norm is the same as the core\'s', () => {
    // Neither copy is exported, and the core's files are not changed for a test: the functions are compared as written.
    const norm = (file: string) => {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8')
      const found = /^function norm\(value: string\): string \{\n[\s\S]*?\n\}$/m.exec(source)
      expect(found, file).not.toBeNull()
      return found![0]
    }
    const mine = norm('./paneQuestionMask.ts')
    expect(norm('./questionController.ts')).toBe(mine)
    expect(norm('../engines/kit/questionPane.ts')).toBe(mine)
  })
})

/**
 * An option the reading joined over lines the pane wrapped (engines/kit/questionPane.ts `readRow`, #5529): a key the pane
 * broke at a join is cut there, and only the option's own lines are looked at for a break.
 */
describe('maskPaneView on an option read over lines the pane wrapped', () => {
  const DIALOG = ['', '❯ 1. ROW', 'TAIL', '  2. Keep it', '', 'Enter to select · Esc to cancel']
  const pane = (rule: number, rowLine: string, tail: string) =>
    ['─'.repeat(rule), 'Which key?', ...DIALOG].join('\n').replace('❯ 1. ROW', rowLine).replace('TAIL', tail)
  const SHORT_KEY = fake('sk-proj-', 'Ab3dEf6hIj9lMn2pQr5t')
  const rowLine = `❯ 1. Use the old key in the vault, ${SHORT_KEY.slice(0, 5)}`
  const joined = question([row('1', `Use the old key in the vault, ${SHORT_KEY.slice(0, 5)} ${SHORT_KEY.slice(5)}`), row('2', 'Keep it')])

  it('cuts a key broken across a line that fills the pane, however short its first piece', () => {
    expect(rowLine).toHaveLength(40)
    const view = maskPaneView(joined, pane(40, rowLine, `     ${SHORT_KEY.slice(5)}`), null)
    expect(leaks(JSON.stringify(view), SHORT_KEY)).toBe(false)
    expect(labels(view)).toEqual(['Use the old key in the vault,…', 'Keep it'])
  })

  it('cuts a key broken at an engine\'s right margin, short of the pane\'s edge', () => {
    const view = maskPaneView(joined, pane(42, rowLine, `     ${SHORT_KEY.slice(5)}`), null)
    expect(leaks(JSON.stringify(view), SHORT_KEY)).toBe(false)
    expect(labels(view)).toEqual(['Use the old key in the vault,…', 'Keep it'])
  })

  // Claude Code 2.1.339's fullscreen dialog, which draws no rule: its widest line is a wrap that ends at its 58th column
  // (`get slower under load and the table needs a nightly`), here made row 2's first line.
  it('keeps the whole label of an option whose first line ends at the widest line on screen', () => {
    const words = '\u001b[38;5;246mget slower under load and the table needs a nightly'
    const capture = readFileSync(new URL('../engines/claude/__fixtures__/question-4opt-2.1.339-60x24.txt', import.meta.url), 'utf8')
      .replace(`       ${words}`, `    2. ${words}`)
    expect(Math.max(...stripAnsi(capture).split('\n').map((line) => line.trimEnd().length))).toBe(stripAnsi(`    2. ${words}`).length)
    const label = 'get slower under load and the table needs a nightly vacuum to keep its size down.'
    expect(labels(maskPaneView(question([row('2', label)]), capture, null))).toEqual([label])
  })

  it('leaves an option whole that holds the words of a question the pane wrapped', () => {
    const capture = ['─'.repeat(40), 'Should the cache live in the database', 'layer for now?', '', '❯ 1. Put it in the database layer',
      '  2. Keep it in memory', '', 'Enter to select · Esc to cancel'].join('\n')
    const view = maskPaneView(question([row('1', 'Put it in the database layer'), row('2', 'Keep it in memory')], { question: 'layer for now?' }), capture, null)
    expect(labels(view)).toEqual(['Put it in the database layer', 'Keep it in memory'])
  })

  // A minified bundle on one line, as `tmux capture-pane -J` keeps it: wider than any row, and broken at its end.
  it('leaves an option whole that holds the words of a long line above the dialog', () => {
    const capture = [`${'a=1;b=function(){return(c)}'.repeat(2300)} loadModules`, 'first', '', 'Which one?', '',
      '❯ 1. Call loadModules first', '  2. Skip it', '', 'Enter to select · Esc to cancel'].join('\n')
    const view = maskPaneView(question([row('1', 'Call loadModules first'), row('2', 'Skip it')]), capture, null)
    expect(labels(view)).toEqual(['Call loadModules first', 'Skip it'])
  })
})

/**
 * A card's rows are read as one text (#6253): in a command, in a choice and in a question's own text.
 */
describe('a card\'s rows are read as one text', () => {
  const LETTERS = 'MadeUpValue1MadeUpValue2MadeUpValue3Made'
  const VALUES = [16, 20, 24, 40].map((length) => LETTERS.slice(0, length))
  const HEAD = fake('ey', 'JhbGciOiJIUzI1NiJ9')
  const SHAPES: Array<[string, (value: string) => string]> = [
    ['words 1', (value) => `Authorization: Bearer ${value}`], ['words 2', (value) => `Authorization: Basic ${value}`],
    ['words 3', (value) => `Authorization: token ${value}`], ['words 4', (value) => `Authorization: ${value}`],
    ['words 5', (value) => `Bearer ${value}`], ['an address', (value) => `https://me:${value}@example.invalid/a`],
    ['words 6', (value) => `Bearer ${HEAD}.eyJzdWIi${value.slice(0, 3)}.${value.slice(3)}`],
    ['words with an end', (value) => fake('-----BEGIN RSA ', `PRIVATE KEY----- made up ${value} words -----END RSA `, 'PRIVATE KEY-----')],
    ['words with no end', (value) => fake('-----BEGIN ', `PRIVATE KEY----- made up ${value} words`)],
  ]
  /** [text] over rows of [room]: broken at a blank, which the next row starts with ([carried]) or no row shows, and a word
   *  longer than a row wherever that is full. */
  const wrap = (text: string, room: number, carried: boolean) => {
    const rows: string[] = []
    let row = ''
    for (const word of text.split(/(?= )/)) {
      if (row && row.length + word.length > room && !(carried && word.length > room)) { rows.push(row); row = '' }
      for (const letter of carried || row ? word : word.trimStart()) {
        if (row.length === room) { rows.push(row); row = '' }
        row += letter
      }
    }
    return [...rows, row]
  }
  /** Every way a pane 36 to 120 wide, or a break at one blank or two, puts [text] over rows: each its pane's width and its rows. */
  const broken = (text: string, carried: boolean): Array<[number, string[]]> => {
    const blanks = [...text.matchAll(/ /g)].map((blank) => blank.index)
    const at = (cuts: number[]) => [...text].map((letter, i) => cuts.includes(i) ? `\n${carried ? ' ' : ''}` : letter).join('').split('\n')
    return [...Array.from({ length: 85 }, (_, i): [number, string[]] => [i + 36, wrap(text, i + 32, carried)]),
      ...blanks.flatMap((one) => blanks.filter((two) => two >= one).map((two): [number, string[]] => [200, at([one, two])]))]
  }
  const claudeCommand = (width: number, rows: string[]) => ['\u2500'.repeat(width), ' Bash command', ' Look', '\u254c'.repeat(width),
    ...(rows.length > 1 ? rows.map((words) => ` \u2502 ${words}`) : [` ${rows[0]}`]), '\u254c'.repeat(width), ' This command requires approval', '',
    ' Do you want to proceed?', ' \u276f 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n')
  const codexCommand = (_width: number, rows: string[]) => ['  Would you like to run the following command?', '', '  Environment: local', '',
    ...rows.map((words, i) => `${i ? '  ' : '  $ '}${words}`), '', '\u203a 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)', '',
    '  Press enter to confirm or esc to cancel'].join('\n')
  const codexQuestion = (asks: string[], choice: string[]) => ['  Question 1/1 (1 unanswered)', ...asks.map((words) => `  ${words}`), '',
    ...choice.map((words, i) => `${i ? '       ' : '  \u203a 1. '}${words}`), '    2. No', '', '  enter to submit answer', '  esc to interrupt'].join('\n')
  const shown = (engine: 'claude' | 'codex', pane: string, cols?: number) => {
    const view = screenFor(engine).inspect(pane, cols).question
    if (view?.kind !== 'question') throw new Error('no question read')
    return { view, text: [view.question, view.command ?? '', ...labels(view)].join('\n') }
  }
  const parts = (value: string) => Array.from({ length: value.length - 7 }, (_, i) => value.slice(i, i + 8))

  it.each(SHAPES)('%s, in a command', (_what, words) => {
    for (const value of VALUES) {
      const command = `curl -H '${words(value)}' https://example.invalid/a/b-c`
      for (const [engine, draw] of [['claude', claudeCommand], ['codex', codexCommand]] as const) {
        for (const [width, rows] of broken(command, engine === 'claude')) {
          const { view, text } = shown(engine, draw(width, rows))
          expect(parts(value.slice(3)).filter((part) => text.includes(part)), `${engine} ${width}\n${rows.join('\n')}`).toEqual([])
          expect(view.whole, `${engine} ${width}`).not.toBe(true)
        }
      }
    }
  })

  it.each(SHAPES)('%s, in a question\'s own text and in a choice', (_what, words) => {
    for (const value of VALUES) {
      for (const [width, rows] of broken(`Which garden bed goes with ${words(value)} now?`, false)) {
        for (const pane of [codexQuestion(rows, ['Yes']), codexQuestion(['Which one?'], rows)]) {
          expect(parts(value.slice(3)).filter((part) => shown('codex', pane).text.includes(part)), `${width}\n${pane}`).toEqual([])
        }
      }
    }
  })

  describe('a run that ends where a full row does, the next row other words', () => {
    const RUN = fake('MadeUp1Words2Fix3Both4', '/Rich5Jugs6Kqvz7yx')
    const words = (before: number) => `tool ${LETTERS.toLowerCase().slice(0, before)} ${RUN} text/plans/garden-beds-and-paths.md`
    const none = (engine: 'claude' | 'codex', pane: string) => {
      const { view, text } = shown(engine, pane)
      expect(parts(RUN).filter((part) => text.includes(part)), pane).toEqual([])
      expect(view.whole).not.toBe(true)
    }

    it('in a command', () => {
      for (let before = 1; before <= 24; before++) {
        for (const room of [32, 33]) none('claude', claudeCommand(36, wrap(words(before), room, true)))
      }
    })

    it('in a choice', () => {
      for (let before = 1; before <= 24; before++) {
        const rows = wrap(words(before), 30, false)
        // Over the question, a line longer than the pane by a few letters, as a joined line of its history is.
        none('claude', ['made up words '.repeat(9).slice(0, 39) + 's', '', '\u2500'.repeat(36), '  Ask \u00b7 Beds', '', '  Which one?', '',
          ...rows.map((row, i) => `${i ? '     ' : '\u276f 1. '}${row}`), '  2. No', '  3. Type something.', '\u2500'.repeat(36), '  4. Chat about this', '',
          'Enter to select \u00b7 \u2191/\u2193 to', 'navigate \u00b7 Esc to cancel'].join('\n'))
      }
    })
  })

  // A full row that ends in a `.` ends as a sentence does: the rows beside it say that it doesn't.
  const WORDS = 'and-still-more-words'
  it.each<[string, string[]]>([
    ['its words end the first', ['curl -H \'Authorization: Bearer e', `${HEAD.slice(1)}.eyJzdWIiOiB.`, `${LETTERS.slice(0, 24)}' text/a`]],
    ['its end says what it is', ['git clone docs https://me:ab', 'made-up-words-and-more-of-them1.', `${LETTERS.slice(0, 12)}@a.invalid`]],
    ['its words on two', ['curl --header \'Authorization:', 'token', 'made-up-words-and-more-of-them1.', `${WORDS}' text/a`]],
  ])('over three rows, in a command: %s', (_what, rows) => {
    const { view, text } = shown('claude', claudeCommand(36, rows))
    expect([...parts(LETTERS), ...parts(WORDS)].filter((part) => text.includes(part)), text).toEqual([])
    expect(view.whole).not.toBe(true)
  })

  // A break is the command's own wherever it stands, and nothing of it is hidden: the card stays whole.
  it.each([
    ['first', ['', 'touch aaaa']], ['twice first', ['', '', 'touch aaaa']], ['between', ['touch aaaa', '', 'touch bbbb']],
    ['last', ['touch aaaa', '']], ['first and last', ['', 'touch aaaa', '']],
  ])('a line break %s in a command', (_what, rows) => {
    const command = rows.join('\n')
    const view = question([row('1', 'Yes'), row('2', 'No')], { permission: true, question: `Approve Bash: ${command}`, command, whole: true })
    expect(maskPaneView(view, claudeCommand(80, rows), null)).toMatchObject({ command, whole: true, rows: [{ label: 'Yes' }, { label: 'No' }] })
    // A key under it is hidden as under any other row.
    const kept = maskPaneView({ ...view, command: `${command}\necho ${KEY}`, question: `Approve Bash: ${command}\necho ${KEY}` }, claudeCommand(80, [...rows, `echo ${KEY}`]), null)
    expect(kept).toMatchObject({ command: `${command}\necho [secret]` })
    expect(kept).not.toMatchObject({ whole: true })
  })

  it('over three lines, in a question\'s own text', () => {
    const { text } = shown('codex', codexQuestion(['Which bed goes with https://', 'me:made-up-words.', `${WORDS}@example.invalid now?`], ['Yes']))
    expect(parts(WORDS).filter((part) => text.includes(part)), text).toEqual([])
  })

  // A line the pane wrapped itself is read as one, wider than the pane: its real width says where a row ends.
  describe('a long run over rows, under a line wider than the pane', () => {
    const LONG = Array.from({ length: 12 }, (_, i) => `MadeUpValue${i}`).join('')
    const RUNS: Array<[string, string]> = [
      ['of three parts', `${HEAD}.eyJzdWIi${LONG}.${LONG.slice(0, 43)}`], ['in an address', `https://me:${LONG}@example.invalid/a`],
    ]
    const inset = (words: string, width: number, first: string, rest: string) =>
      wrap(words, width - 2 - rest.length, false).map((row, i) => `${i ? rest : first}${row}`)
    const PANES: Array<[string, 'claude' | 'codex', (run: string, width: number) => string]> = [
      ['Codex\'s command', 'codex', (run, width) => [...inset('Would you like to run the following command?', width, '  ', '  '), '', '  Environment: local', '',
        ...inset(`$ tool --go ${run} text/a.md`, width, '  ', '  '), '', ...inset('Yes, proceed (y)', width, '\u203a 1. ', '     '),
        ...inset('No, and tell Codex what to do differently (esc)', width, '  2. ', '     '), '',
        ...inset('Press enter to confirm or esc to cancel', width, '  ', '  ')].join('\n')],
      ['Claude Code\'s command', 'claude', (run, width) => claudeCommand(width, wrap(`tool --go ${run} text/a.md`, width - 4, true))],
      ['a choice', 'claude', (run, width) => ['\u2500'.repeat(width), '  Ask \u00b7 Beds', '', '  Which one?', '', ...inset(`Use ${run} now`, width, '\u276f 1. ', '     '),
        '  2. No', '  3. Type something.', '\u2500'.repeat(width), '  4. Chat about this', '', 'Enter to select \u00b7 \u2191/\u2193 to', 'navigate \u00b7 Esc to cancel'].join('\n')],
      ['a question', 'codex', (run, width) => codexQuestion(wrap(`Which bed goes with ${run} now?`, width - 4, false), ['Yes'])],
    ]

    it.each(PANES.flatMap(([what, engine, draw]) => RUNS.map(([which, run]) => [what, which, engine, draw, run] as const)))('%s, %s', (_what, _which, engine, draw, run) => {
      for (const width of [36, 42, 48, 60, 80]) {
        for (const more of [0, 1, 20, 400]) {
          const pane = `${'made up words '.repeat(40).slice(0, width + more - 1)}s\n\n${draw(run, width)}`
          const { view, text } = shown(engine, pane, width)
          expect(parts(LONG).filter((part) => text.includes(part)), `${width} and ${more}\n${pane}`).toEqual([])
          expect(view.whole).not.toBe(true)
        }
      }
    })

    // Its rows still end where the narrower pane had them.
    it.each(RUNS.flatMap(([which, run]) => PANES.slice(0, 2).map(([what, engine, draw]) => [what, which, engine, draw, run] as const)))('%s, %s, its pane made wider and not drawn since', (_what, _which, engine, draw, run) => {
      for (const width of [36, 42, 48, 60, 80]) {
        for (const cols of [width + 10, 200, undefined]) {
          const pane = `${'made up words '.repeat(40)}\n\n${draw(run, width)}`, { view, text } = shown(engine, pane, cols)
          expect(parts(LONG).filter((part) => text.includes(part)), `${width}, ${cols}\n${pane}`).toEqual([])
          expect(view.whole).not.toBe(true)
        }
      }
    })
  })

  it.each(['claude', 'codex'] as const)('every capture of %s reads by its own width as by none', (engine) => {
    const folder = new URL(`../engines/${engine}/__fixtures__/`, import.meta.url), names = readdirSync(folder).filter((name) => name.endsWith('.txt'))
    expect(names.length).toBeGreaterThan(100)
    for (const name of names) {
      const pane = readFileSync(new URL(name, folder), 'utf8'), widest = Math.max(1, ...stripAnsi(pane).split('\n').map((line) => line.length))
      // Only how a permission of Codex's is known at another width says how wide its pane is (#6255).
      const read = screenFor(engine).inspect(pane, widest)
      const question = engine === 'codex' && read.question?.kind === 'question' ? { ...read.question, drawn: undefined } : read.question
      expect({ ...read, question }, name).toEqual(screenFor(engine).inspect(pane))
    }
  })

  it.each([['Claude Code', 'claude'], ['Codex', 'codex']] as const)('%s\'s command with a letter written as its number, its last word said above it too: no row of it is taken from there', (_what, engine) => {
    const run = Array.from({ length: 5 }, (_, i) => `Made!Up${i}.Row$Of*`).join('')
    for (const letter of ['\u2764\ufe0f', 'a\u00ad', 'a\u00a0']) {
      for (let width = 40; width <= 80; width++) {
        const rows = [`if tool --go https://me:${run}@example.invalid/b; then`, `  tool -m "${letter} garden beds"; fi`]
          .flatMap((line) => line.match(new RegExp(`.{1,${width - 4}}`, 'gu'))!)
        const pane = `  if true; then\n    ls\n  fi\n\n${engine === 'claude' ? claudeCommand(width, rows) : codexCommand(width, rows)}`
        expect(parts(run).filter((part) => shown(engine, pane, width).text.includes(part)), `${width}\n${pane}`).toEqual([])
      }
    }
  })

  it.each([['Claude Code', 'claude'], ['Codex', 'codex']] as const)('%s\'s command: a run in an address is one however long it is', (_what, engine) => {
    for (const length of [12, 16, 40]) {
      const run = Array.from({ length }, (_, i) => `Made!Up${i}.Row$Of*`).join('')
      for (const width of [42, 60, 100]) {
        const rows = ['tool --go', ...wrap(`https://me:${run}@example.invalid/a text/a.md`, width - 4, true)]
        const pane = engine === 'claude' ? claudeCommand(width, rows) : codexCommand(width, rows)
        for (const cols of [width, 200, undefined]) {
          const { view, text } = shown(engine, pane, cols)
          expect(parts(run).filter((part) => text.includes(part)), `${length} at ${width}, ${cols}`).toEqual([])
          expect(view.whole).toBe(false)
        }
      }
    }
  })

  it('a command whose lines can\'t be told on the pane: any row may fill it, and one at its edge is cut as ever', () => {
    const run = Array.from({ length: 5 }, (_, i) => `Made!Up${i}.Row$Of*`).join(''), word = 'MadeUpValue'.repeat(6)
    // The words `<U+00A0>`, which a card also writes for a letter.
    const pane = (rows: string[]) => codexCommand(46, [...rows, 'echo "<U+00A0>"'])
    const address = pane([`https://me:${run.slice(0, 33)}`, run.slice(33, 77), `${run.slice(77)}@example.invalid/a`])
    for (const cols of [46, 120]) expect(parts(run).filter((part) => shown('codex', address, cols).text.includes(part)), String(cols)).toEqual([])
    expect(shown('codex', pane([`tool ${word.slice(0, 39)}`, word.slice(39)]), 46).view.command).toMatch(/^tool\u2026\n\u2026/)
  })

  it('a command\'s rows stand in their order: a short last one is not a row over it that ends as it does', () => {
    const run = Array.from({ length: 8 }, (_, i) => `Made!Up${i}.Row$Of*`).join(''), rows = [`${run.slice(0, 27)}b`, `${run.slice(28, 66)}b`, `${run.slice(66, 104)}b`]
    const pane = codexCommand(41, ['tool', `https://me:${rows[0]}`, rows[1], rows[2], `${run.slice(104)}@example.invalid/`, 'b'])
    expect(rows.flatMap(parts).filter((part) => shown('codex', pane, 41).text.includes(part)), pane).toEqual([])
  })

  it('a command\'s line wider than the pane says nothing of where its other rows end', () => {
    const run = Array.from({ length: 8 }, (_, i) => `Made!Up${i}.Row$Of*`).join('')
    const pane = codexCommand(42, ['echo made up words, a line its terminal wrapped itself and gives as one', `https://me:${run.slice(0, 29)}`,
      run.slice(29, 69), run.slice(69, 109), `${run.slice(109)}@example.invalid/a`])
    expect(parts(run).filter((part) => shown('codex', pane, 42).text.includes(part)), pane).toEqual([])
  })

  it.each(['text/a.md', '1. text/a.md'])('a command\'s row is its own, not the row of a choice that ends as it does and goes on with %s', (last) => {
    const run = Array.from({ length: 6 }, (_, i) => `Made!Up${i}.Row$Of*`).join(''), [one, two, end] = [run.slice(0, 32), run.slice(32, 74), run.slice(74)]
    const pane = [...codexCommand(46, ['tool --go', `https://me:${one}`, two, `${end}@example.invalid/a ${last}`]).split('\n').slice(0, -3),
      '  2. Yes, and don\'t ask again for commands', '     that start with `tool --go', `     'https://me:${one.slice(0, 24)}`, `     ${one.slice(24)}${two.slice(0, 12)}`, `     ${two.slice(12)}`,
      `     ${end}@example.invalid/a'`, `     ${last}\` (p)`, '  3. No, and tell Codex what to do', '     differently (esc)', '', '  Press enter to confirm or esc to cancel'].join('\n')
    const { view, text } = shown('codex', pane, 46)
    expect(parts(run).filter((part) => text.includes(part)), pane).toEqual([])
    expect(view.whole).toBe(false)
  })

  // A choice whose long run, of no shape the mask knows, goes on in the row under it.
  const CHOICE = ['  Which one?', '', ...`Use ${'MadeUpValue'.repeat(12)} now`.match(/.{1,53}/g)!.map((words, i) => `${i ? '     ' : '\u276f 1. '}${words}`),
    '  2. Skip it', '', 'Enter to select \u00b7 Esc to cancel'].join('\n')

  it('a width wider than every line changes nothing', () => {
    for (const pane of [codexCommand(100, ['npm test -- --made-up-words-of-a-run', 'text/a.md']), CHOICE]) {
      const { view, text } = shown('codex', pane, 200)
      expect({ view: { ...view, drawn: undefined }, text }).toEqual(shown('codex', pane))
    }
    expect(labels(shown('codex', CHOICE, 200).view)).toEqual(['Use\u2026', 'Skip it'])
  })

  it('the other engines\' reader goes by it too', () => {
    for (const engine of ['codex', 'opencode', 'commandcode'] as const) {
      expect(labels(screenFor(engine).inspect(`${'made up words '.repeat(20)}\n\n${CHOICE}`, 58).question), engine).toEqual(['Use\u2026', 'Skip it'])
    }
  })

  it('a command\'s lines of one word each, none as wide as the pane, are as they are', () => {
    const LISTS = [['cat > deps.txt <<EOF', 'react', 'vue3', 'D3', 'express', 'zod4', 'next13', 'webpack5', 'jQuery3', 'mobx6', 'EOF'],
      ['cat <<EOF', 'Express4', 'webpack5', 'jQuery35', 'mobx6dev', 'zod4Next', 'D3charts', 'EOF']]
    for (const rows of LISTS) expect(shown('codex', codexCommand(100, rows)).view.command).toBe(rows.join('\n'))
  })

  // As Codex 0.180.0 draws an address: a terminal link, each of its rows' parts a link of its own to the whole of it.
  const ESC = '\u001b'
  const linked = (address: string, end: string) => (part: string) => `${ESC}]8;;${address}${end}${part}${ESC}]8;;${end}`
  const linkedPane = (width: number, run: string, end: string) => {
    const address = `https://me:${run}@example.invalid/a`, link = linked(address, end), cut = width - 2
    const first = '  2. Yes, and don\'t ask again for commands that start with `tool --go '
    // The choice's row ends where its address may break, at a sign, or where the pane does.
    const [head, ...rest] = width > 100 ? [address.slice(0, 45), address.slice(45)] : ['', ...address.match(new RegExp(`.{1,${width - 6}}`, 'g'))!]
    return ['  Would you like to run the following command?', '', '  Environment: local', '', '  $ tool --go',
      ...address.match(new RegExp(`.{1,${cut}}`, 'g'))!.map((part, i, all) => `  ${link(part)}${i + 1 === all.length ? ' text/a.md' : ''}`), '',
      '\u203a 1. Yes, proceed (y)', `${first}${head && link(head)}`,
      ...rest.map((part, i) => `     ${link(part)}${i + 1 === rest.length ? ' text/a.md` (p)' : ''}`),
      '  3. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'].join('\n')
  }

  it.each([[72, `${ESC}\\`], [72, '\u0007'], [120, `${ESC}\\`], [120, '\u0007']])('a card of %i columns whose address is a link is read by its letters', (width, end) => {
    const run = Array.from({ length: 6 }, (_, i) => `Made!Up${i}.Row$Of*`).join('')
    const pane = linkedPane(width, run, end)
    for (const cols of [width, undefined]) {
      const { view, text } = shown('codex', pane, cols)
      expect(text).not.toMatch(/[\u0007\u001b]|\]8;/)
      expect(parts(run).filter((part) => text.includes(part)), text).toEqual([])
      expect(labels(view)).toHaveLength(3)
    }
  })

  it('a link in a question or a choice is its letters', () => {
    const link = linked('https://example.invalid/docs', `${ESC}\\`)('the docs')
    const { view, text } = shown('codex', codexQuestion([`Shall I read ${link} now?`], [`Yes, ${link}`]))
    expect([view.question, ...labels(view)]).toEqual(['Shall I read the docs now?', 'Yes, the docs', 'No'])
    expect(text).not.toContain(ESC)
  })

  it('a question over two lines of plain words reads as before', () => {
    expect(shown('codex', codexQuestion(['Which of the garden beds is the one', 'for the beans?'], ['Yes'])).view.question).toBe('for the beans?')
  })
})

// Claude Code's choice `Yes, and don't ask again for <commands> commands in <folder>`, broken before its `in` (#6258): its
// own word there is as long as a piece of a key.
describe('a choice of Claude Code broken before its folder', () => {
  const capture = (size: string) =>
    readFileSync(new URL(`../engines/claude/__fixtures__/permission-two-commands-2.1.358-${size}.txt`, import.meta.url), 'utf8')
  const read = (pane: string, cols: number) => {
    const { question } = screenFor('claude').inspect(pane, cols)
    if (question?.kind !== 'question') throw new Error('not a question')
    return question
  }
  const PANE = capture('80x40'), AGAIN = 'rm -rf old-beds and touch notes.txt commands'

  it('is read whole at 80 columns', () => {
    const view = read(PANE, 80)
    expect(view).toMatchObject({ whole: true, question: 'Approve Bash command: rm -rf old-beds && touch notes.txt' })
    expect(view.rows.map(({ label, onComputer }) => [label, onComputer ?? false])).toEqual([['Yes', false],
      ['Yes, and don\'t ask again for rm -rf old-beds and touch notes.txt commands in /work/garden-notes1/projects/projects/shed', false],
      ['Yes, and switch to auto mode \u00b7 auto mode handles these prompts for you', false], ['No', false]])
  })

  it.each([
    ['a run that ends in the word', 'rm -rf old-beds and touch notes MadeUp0Valuecommands', 'in /work'],
    ['the word with a sign before it', 'rm -rf old-beds and touch notes.txt then =commands', 'in /work'],
    ['a line under it that names no folder', AGAIN, 'inMadeUp0Value/work'],
    ['a line under it of other words', AGAIN, 'in work'],
  ])('%s is cut there as before', (_what, words, under) => {
    const pane = PANE.replace(AGAIN, words).replace('in /work', under)
    expect(pane).not.toBe(PANE)
    const view = read(pane, 80)
    expect(view.whole).toBe(false)
    expect(view.rows[1].label).toMatch(/\u2026$/)
    expect(view.rows[1].label).not.toMatch(/commands|MadeUp0/)
  })

  const PHONE = capture('42x39')
  const said = (view: QuestionView) => view.rows.map(({ label, onComputer }) => `${onComputer ? '# ' : ''}${label}`)

  // A phone's width breaks the folder inside its name: that choice alone is the computer's, cut before the folder.
  it('is the computer\'s alone where its folder breaks inside the name, and Yes and No stay', () => {
    const view = read(PHONE, 42)
    expect(view).toMatchObject({ whole: true, question: 'Approve Bash command: mkdir beds && touch notes.txt' })
    expect(said(view)).toEqual(['Yes', '# Yes, and don\'t ask again for mkdir beds * and touch notes.txt commands in\u2026',
      'Yes, and switch to auto mode \u00b7 auto mode handles these prompts for you', 'No'])
  })

  it.each([
    ['broken after a dot', PHONE.replace('projects/pr\n      ojects/shed', 'projects/v1.\n      2/the-long-shed')],
    ['broken at a blank of its own', PHONE.replace('projects/pr\n      ojects/shed', 'projects\n      of/the-long-shed')],
    ['its last row full to the edge', PHONE.replace('/projects/pr\n      ojects/shed', '/proj/sheds')],
    ['too little of it on the row before', PHONE.replace('beds * and touch notes.txt commands\n      in /work/garden-notes1/projects/pr\n      ojects/shed',
      'beds * and touch a.txt commands in /wo\n      rk/garden-notes1/projects/the-shed')],
    ['on one row with its words, full to the edge', PHONE.replace(/ {3}2\. Yes[^]*?ojects\/shed/, '   2. Yes, and don\'t ask again for ls commands in /work/shed')
      .replace('auto\n      mode handles these ', 'auto mode handles these\n      ')
      .replace(/([\u2500\u254c])\1+/g, (rule, one: string) => one.repeat(61))],
  ])('is the computer\'s alone with its folder %s', (_what, pane) => {
    expect(pane).not.toBe(PHONE)
    const view = read(pane, pane.includes('\u2500'.repeat(61)) ? 61 : 42)
    expect(view.whole).toBe(true)
    expect(said(view)).toEqual(['Yes', expect.stringMatching(/^# Yes, and don't ask again for .* commands in\u2026$/), expect.stringMatching(/^Yes, and switch/), 'No'])
  })

  it.each([
    ['a command cut in its box', PHONE.replace(' mkdir beds && touch notes.txt\n', ' mkdir beds && touch made-up-long-notes/am\n ong-the-beds.txt\n')],
    ['a command that reads as the choice, cut', PHONE.replace(' mkdir beds && touch notes.txt\n',
      ' echo "2. Yes, and don\'t ask again for ls\n commands in /work/garden-notes1/projects/p\n rojects/shed"; touch /made/up/long/fold\n er/notes.txt\n')],
    ['a break in the words before the folder', PHONE.replace('beds * and touch notes.txt commands', 'beds * and touch MadeUp0Value/made\n      up.txt commands')],
  ])('%s keeps No alone', (_what, pane) => {
    expect(pane).not.toBe(PHONE)
    const view = read(pane, 42)
    expect(view.whole).toBe(false)
    expect(view.rows.filter((r) => !r.onComputer).map((r) => r.label)).toEqual(['No'])
  })

  it('a key in the folder is shown in no part', () => {
    const pane = PHONE.replace('projects/pr\n      ojects/shed', `${KEY.slice(0, 11)}\n      ${KEY.slice(11)}`)
    expect(pane).not.toBe(PHONE)
    const view = read(pane, 42)
    expect(leaks(JSON.stringify(view.rows), KEY)).toBe(false)
    expect(view.rows[1].onComputer).toBe(true)
  })

  it('another choice that ends in the word is cut there as before', () => {
    const view = read(PANE.replace('Yes, and don\'t ask again for rm', 'Yes, and always say yes to rm -r'), 80)
    expect(view.rows[1].label).not.toContain('commands')
    expect(view.whole).toBe(false)
  })
})
