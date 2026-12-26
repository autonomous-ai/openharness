import { readdirSync, readFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { MessageHold, PersonDialog } from '../facets/screen.js'
import { screen } from './screen.js'

/**
 * Claude Code 2.1.351's own screens that wait on the person (#5622): real captures at 100x30, 80x24 and 60x20
 * (__fixtures__/README.md). Each names its kind and holds every message, and is no question: its rows are the person's,
 * never offered as a Reply. A narrow pane wraps a title and a short one cuts it, so each is read from any two of its own
 * lines; and only the kind's code leaves the reader, never a word of the screen.
 */
const sizes = (screenName: string, dialog: PersonDialog, hold: MessageHold, title: RegExp, version = '2.1.351', shapes = ['100x30', '80x24', '60x20']) =>
  shapes.map(size => [`${screenName}-${version}-${size}.txt`, dialog, hold, title] as [string, PersonDialog, MessageHold, RegExp])
/** 2.1.358's, with the 28 columns that wrap its rows (#6250). */
const SHAPES_358 = ['220x50', '80x24', '28x60']

/** Screens no capture reached (#5622): built from the 2.1.351 binary's own strings (__fixtures__/README.md), with a
 *  person's values as `<account>`, `<model>`, `<setting>`, `<host>` and `N`. The account dialog at 2.1.351 has no title
 *  among its strings, so its first line stands in for one. Auto mode's classifier billing notice (#5640) reads as
 *  `credits`: continuing turns on usage credits. */
const FROM_SOURCE: Array<[file: string, dialog: PersonDialog, hold: MessageHold, title: RegExp]> = [
  ['org-settings-2.1.351-from-source.txt', 'org_settings', 'org_settings_open', /^\s*Managed settings require approval/],
  ['resume-2.1.351-from-source.txt', 'resume', 'resume_open', /^\s*Continue this conversation\?/],
  ['credits-2.1.351-from-source.txt', 'credits', 'credits_open', /^\s*\S+ now runs on usage credits\. Switch models\?/],
  ['account-2.1.351-from-source.txt', 'account', 'account_open', /^\s*Started as\b/],
  ['auto-mode-billing-notice-2.1.351-from-source.txt', 'credits', 'credits_open', /^\s*Auto mode switched to its built-in safety check\b/],
]

const FORM = /^\s*MCP server “[^”]*” requests your\b/
const ELICITATION: Array<[name: string, title: RegExp, sizes: string[]]> = [
  ['form-text', FORM, ['80x24', '40x24']],
  ['form-text-typed', FORM, ['80x24']],
  ['form-text-required', FORM, ['80x24']],
  ['form-text-on-accept', FORM, ['80x24']],
  ['form-text-on-decline', FORM, ['80x24']],
  ['form-choice', FORM, ['80x24', '40x24']],
  ['form-choice-expanded', FORM, ['80x24', '40x24']],
  ['form-choice-picked', FORM, ['80x24']],
  ['url', /^\s*MCP server “[^”]*” wants to open a\b/, ['80x24', '40x24']],
  ['url-waiting', /^\s*MCP server “[^”]*” — waiting for\b/, ['80x24', '40x24']],
]

const SCREENS: Array<[file: string, dialog: PersonDialog, hold: MessageHold, title: RegExp]> = [
  ...sizes('bypass-warning', 'bypass', 'bypass_open', /^\s*WARNING: Claude Code running in Bypass Permissions mode/),
  ...sizes('apikey-approve', 'api_key', 'api_key_open', /^\s*Detected a custom API key in your environment/),
  ...sizes('fullscreen-offer', 'renderer', 'renderer_open', /^\s*Try the new fullscreen renderer\?/),
  // A third trust check, beside the folder and a `.mcp.json`'s servers: files a CLAUDE.md imports from outside the folder.
  ...sizes('claudemd-external-imports', 'trust', 'trust_open', /^\s*Allow external CLAUDE\.md file imports\?/),
  ...sizes('bypass-warning', 'bypass', 'bypass_open', /^\s*WARNING: Claude Code\b/, '2.1.358', SHAPES_358),
  ...sizes('apikey-approve', 'api_key', 'api_key_open', /^\s*Detected a custom\b/, '2.1.358', SHAPES_358),
  ...sizes('claudemd-external-imports', 'trust', 'trust_open', /^\s*Allow external CLAUDE\.md\b/, '2.1.358', SHAPES_358),
  // Mid-session: a message another session sent, held for the person; an MCP server's form and its URL to open.
  ...sizes('cross-session-held', 'held_message', 'held_message_open', /^\s*Held message from another session/),
  ...sizes('mcp-elicitation-form', 'mcp_input', 'mcp_input_open', /^\s*MCP server “[^”]*” requests your input/),
  ...sizes('mcp-elicitation-url', 'mcp_input', 'mcp_input_open', /^\s*MCP server “[^”]*” wants to open a URL/),
  // 2.1.358's, at 80 and 40 columns, where the title wraps: each step of a form, and the URL's wait for the server after
  // its Accept (#6154). The caret on Decline and that wait were told to nobody.
  ...ELICITATION.flatMap(([name, title, sizes]) =>
    sizes.map(size => [`mcp-elicitation-${name}-2.1.358-${size}.txt`, 'mcp_input', 'mcp_input_open', title] as [string, PersonDialog, MessageHold, RegExp])),
  // Auto mode's safety check unreachable, as through a gateway that does not pass it: captured at 100x30 only.
  ['auto-mode-cant-check-2.1.351-100x30.txt', 'auto_mode', 'auto_mode_open', /^\s*Auto mode can't check actions in this session/],
  ...FROM_SOURCE,
]

const dir = new URL('./__fixtures__/', import.meta.url)
const own = (name: string) => readFileSync(new URL(name, dir), 'utf8')
const plain = (line: string) => stripVTControlCharacters(line).replace(/ /g, ' ')
const prefixes = [...new Set(SCREENS.map(([file]) => file.replace(/-2\.1\.\d+-.*$/, '-')))]

const expectWaiting = (capture: string, dialog: PersonDialog, hold: MessageHold) => {
  expect(screen.inspect(capture)).toMatchObject({
    dialog, messageHold: hold, teamHold: 'team_waiting_user', question: null, pane: { dialog: true, idle: false },
  })
}

// Claude Code's permission or question over a draft in its box (2.1.358, #6173): no row marked, keys go into the box, and
// over the box's top rule, in the dialog's footer's place, `Send or clear your message to answer · ctrl+s to stash`. Read
// as a dialog of its own, it rings Needs you and holds every message; the box cleared, the dialog is read again as itself.
// Nothing of the box leaves the reader: its kind alone.
describe('Claude Code\'s permission or question over a draft', () => {
  const DRAFT = ['permission-2.1.358-160x50', 'permission-2.1.358-100x30', 'permission-2.1.358-80x24', 'permission-2.1.358-40x24',
    'question-2.1.358-160x50', 'question-2.1.358-80x24', 'question-2.1.358-40x24',
    // A notice on the row between that sentence and the box, the sentence cut to one row on a narrow pane (#6218): read
    // as no dialog, a message from an app was typed onto the draft and sent with it, the permission still waiting.
    'permission-effort-2.1.358-80x24', 'permission-effort-2.1.358-50x24', 'permission-effort-2.1.358-40x24', 'permission-effort-2.1.358-30x24',
    // Narrower still, cut within `message` (#6222).
    'permission-effort-2.1.358-28x24', 'permission-effort-2.1.358-24x24',
    'question-effort-2.1.358-80x24', 'question-effort-2.1.358-40x24', 'permission-ultracode-2.1.358-80x24', 'permission-ultracode-2.1.358-40x24',
    'permission-notice-2.1.358-80x24', 'permission-notice-2.1.358-40x24', 'permission-tall-2.1.358-80x24',
    // Other dialogs: a notebook's cell, an edit whose foot is out of sight, a tool of a server, a question's tabs.
    'permission-notebook-2.1.358-80x24', 'permission-edit-2.1.358-80x13', 'permission-mcp-2.1.358-80x24', 'question-tabs-2.1.358-80x24',
    // An MCP server's form or URL to open, whose sentence ends on one key more (#6222).
    'form-2.1.358-80x24', 'form-effort-2.1.358-80x24', 'form-effort-2.1.358-64x24', 'form-effort-2.1.358-40x24', 'form-effort-2.1.358-28x24',
    'url-effort-2.1.358-80x24', 'url-effort-2.1.358-40x24',
    // The draft says the same words itself.
    'typed-both-asked-2.1.358-80x24', 'typed-rows-asked-2.1.358-80x24']
  const draft = (name: string) => own(`draft-${name}.txt`)

  it.each(DRAFT)('reads draft-%s as the dialog over a draft, held, and no question', (name) => {
    expectWaiting(draft(name), 'draft', 'draft_open')
    expect(JSON.stringify(screen.inspect(draft(name)))).not.toContain('made-up sentence')
  })

  it.each([
    ['permission-cleared-2.1.358-80x24', 'permission_open'], ['question-cleared-2.1.358-80x24', 'question_open'],
  ] as const)('reads draft-%s, the box cleared, as its own %s', (name, hold) => {
    expect(screen.inspect(draft(name))).toMatchObject({ dialog: null, messageHold: hold })
  })

  it.each(['form', 'url'])('reads draft-%s, the box cleared, as the server\'s own', (name) => {
    expectWaiting(draft(`${name}-cleared-2.1.358-80x24`), 'mcp_input', 'mcp_input_open')
  })
  // Its longer ending counts whole or cut, under a dialog alone.
  it.each<[string, (rows: string[], at: number) => string[]]>([
    ['another key at its end', (rows, at) => rows.with(at, rows[at]!.replace('esc to decline', 'esc to leave'))],
    ['a word more', (rows, at) => rows.with(at, rows[at]!.replace('esc to decline', 'esc to decline now'))],
    ['no dialog over it', (rows, at) => rows.map((row, index) => (index < at && /^─{6}/.test(plain(row)) ? '' : row))],
  ])('does not read a form\'s sentence with %s', (_what, change) => {
    const form = draft('form-effort-2.1.358-80x24').split('\n'), changed = change(form, form.findIndex((row) => plain(row).includes('esc to decline')))
    expect(changed).not.toEqual(form)
    expect(screen.inspect(changed.join('\n')).dialog).toBeNull()
  })

  // It is read by the rows at the box alone, so what the dialog's heading holds changes nothing: a count of what waits, or
  // an agent's name in two columns on a narrow pane (#6172). The box cleared, the heading says both again.
  it.each([
    ['a count', 'permission-2.1.358-80x24', [`${' Bash command'.padEnd(73)}1 of 2`]],
    ['a count, narrow', 'permission-2.1.358-40x24', [`${' Bash command'.padEnd(33)}1 of 2`]],
    ['a name in two columns', 'permission-2.1.358-40x24', [' Bash        · from the worker', ' command     agent']],
  ])('reads it over a draft with %s on its heading as it does without', (_what, name, heading) => {
    const headed = (screen: string) => {
      const rows = draft(screen).split('\n'), at = rows.findLastIndex((row) => plain(row).trimEnd() === ' Bash command')
      expect(at).toBeGreaterThan(0)
      return rows.toSpliced(at, heading.length, ...heading).join('\n')
    }
    expect(screen.inspect(headed(name))).toEqual(screen.inspect(draft(name)))
    if (name.endsWith('80x24')) expect(screen.inspect(headed('permission-cleared-2.1.358-80x24'))).toMatchObject({ messageHold: 'permission_open', question: { waiting: 2 } })
  })

  // Only Claude Code's own rows say it, in its colours, one blank row over the box's top rule: the same words the agent
  // wrote, or the person typed, are not it.
  const rows = draft('permission-2.1.358-80x24').split('\n')
  const footer = rows.findIndex((row) => plain(row).includes('Send or clear your message to answer'))
  const rule = footer + 2
  const WORDS = '  Send or clear your message to answer · ctrl+s to stash'
  it('finds the footer, a blank row, then the box', () => {
    expect([plain(rows[footer + 1]!).trim(), /^─{3,}\s*$/.test(plain(rows[rule]!)), /^❯/.test(plain(rows[rule + 1]!))]).toEqual(['', true, true])
  })
  it.each([
    // The agent's reply quoting it: its words drawn in no colour of Claude Code's.
    ['in the agent\'s reply over the box', [...rows.slice(0, footer), '● It says:', WORDS, ...rows.slice(footer + 1)]],
    ['without its colours', [...rows.slice(0, footer), plain(rows[footer]!), ...rows.slice(footer + 1)]],
    // The person's own draft saying it, in the box under its `❯` row.
    ['in the draft', [...rows.slice(0, footer), '', ...rows.slice(footer + 1, rule + 2), WORDS, ...rows.slice(rule + 2)]],
    ['two blank rows over the rule', [...rows.slice(0, footer + 1), '', ...rows.slice(footer + 1)]],
    ['with other words after it', [...rows.slice(0, footer), `${rows[footer]}\u001b[39m \u001b[38;5;248mall`, ...rows.slice(footer + 1)]],
    ['drawn at the edge', [...rows.slice(0, footer), rows[footer]!.replace('\u001b[39m  ', '\u001b[39m'), ...rows.slice(footer + 1)]],
  ])('reads the words %s as no dialog over a draft', (_how, changed) => {
    expect(changed.join('\n')).not.toBe(rows.join('\n'))
    expect(screen.inspect(changed.join('\n')).dialog).not.toBe('draft')
  })

  // The footer stands over a box with text in it: the agent's words in a colour of their own, a code span, over an empty
  // box are no dialog, and hold no message.
  it('reads the footer\'s words in a code span over an empty box as no dialog, holding nothing', () => {
    const empty = [...rows.slice(0, footer), '● It says:', `  \u001b[38;5;153m${WORDS.trim()}\u001b[39m`, '', rows[rule]!,
      '\u001b[38;5;248m❯\u00a0\u001b[39m\u001b[7m \u001b[0m', ...rows.slice(rule + 2)]
    const read = screen.inspect(empty.join('\n'))
    expect(read.dialog).not.toBe('draft')
    expect(read.messageHold).not.toBe('draft_open')
  })

  // An ending Claude Code offers for typed words is dim, as its placeholder is: the words before it are still a draft.
  it('reads a dialog over words with a dim end as over a draft', () => {
    const dim = rows.with(rule + 1, `${rows[rule + 1]}\u001b[0;2mand more\u001b[0m`)
    expectWaiting(dim.join('\n'), 'draft', 'draft_open')
  })

  it.each(['one-2.1.358-80x24', 'one-2.1.358-40x24', 'two-2.1.358-80x24', 'two-2.1.358-40x24'])('reads it over pictures alone: %s', (name) => {
    expectWaiting(own(`pictures-permission-over-${name}.txt`), 'draft', 'draft_open')
  })

  // The row right over the box is Claude Code's for its notices: each level as `/effort` sets it, a hint, or nothing. What it
  // says is never asked, so a level no one has seen yet hides no permission.
  describe('whatever its notice row says', () => {
    const noted = draft('permission-effort-2.1.358-80x24').split('\n')
    const notice = noted.findIndex((row) => plain(row).trim() === '◐ medium · /effort')
    const says = (words: string) => noted.with(notice, `\u001b[39m${' '.repeat(Math.max(2, 78 - words.length))}\u001b[38;5;248m${words}`).join('\n')
    it.each(['○ low · /effort', '◐ medium · /effort', '● high · /effort', '◉ xhigh · /effort', '◈ max · /effort', '◈ max · ultracode · /effort',
      '✶ some level of tomorrow · /effort', 'ctrl+y to paste deleted text', ''])('reads it over `%s`', (words) => {
      expect(notice).toBeGreaterThan(0)
      expectWaiting(says(words), 'draft', 'draft_open')
    })

    it.each([
      ['two rows between it and the box', [...noted.slice(0, notice), noted[notice]!, ...noted.slice(notice)]],
      ['the sentence cut before `clear`', noted.with(notice - 1, '\u001b[39m  \u001b[38;5;248mSend or …')],
      ['another sentence, cut', noted.with(notice - 1, '\u001b[39m  \u001b[38;5;248mSend or clear your messages …')],
      ['words behind the cut', noted.with(notice - 1, '\u001b[39m  \u001b[38;5;248mSend or clear your message … now')],
    ])('reads no dialog over a draft: %s', (_what, changed) => {
      expect(screen.inspect(changed.join('\n')).dialog).not.toBe('draft')
    })
  })

  // Claude Code draws its dialog's rules from the pane's edge, and sets every row of a reply in by two columns, its `●` alone
  // at the edge: a reply that writes the whole dialog, coloured or not, is none. Real screens, the draft in the box.
  describe('a reply that says it all', () => {
    const REPLIES = ['plain-2.1.358-80x24', 'spans-2.1.358-80x24', 'fence-2.1.358-80x24', 'end-2.1.358-80x24', 'end-2.1.358-40x24']
    const reply = (name: string) => draft(`reply-${name}`).split('\n')
    it.each(REPLIES)('is no dialog: %s', (name) => {
      expect(screen.inspect(reply(name).join('\n'))).toMatchObject({ dialog: null, messageHold: null })
    })

    // Its last row right over the box, where Claude Code keeps `✻ Baked for 1s` between: the nearest a reply could come. In
    // code spans it has the sentence, its colour and the one row, all but the edge.
    it.each(REPLIES.flatMap((name) => [[name, 'a notice'], [name, 'its own effort line'], [name, 'nothing']]))('is none right over the box either: %s, %s on the row', (name, between) => {
      const drawn = reply(name)
      const from = drawn.findIndex((row) => plain(row).includes('Send or clear your message'))
      const box = drawn.findLastIndex((row, index) => /^─{3,}\s*$/.test(plain(row)) && plain(drawn[index + 1] ?? '').startsWith('❯'))
      const last = plain(drawn[from + 1]!).includes('ctrl+s') ? from + 1 : from
      const own = drawn.slice(last + 1).find((row) => plain(row).includes('/effort'))!
      const row = { 'a notice': drawn[box - 1]!, 'its own effort line': own, nothing: '' }[between]!
      expect(from).toBeGreaterThan(0)
      expect(box).toBeGreaterThan(last)
      expect(screen.inspect([...drawn.slice(0, last + 1), row, ...drawn.slice(box)].join('\n'))).toMatchObject({ dialog: null, messageHold: null })
    })
  })

  // An older one frames the cell (2.1.209; 2.1.358 rules it off), its frame the nearest at the edge. Its real rows over a real
  // sentence, notice row and box.
  describe('a dialog that ends in a frame', () => {
    const noted = draft('permission-effort-2.1.358-80x24').split('\n')
    const foot = noted.findIndex((row) => plain(row).includes('Send or clear your message'))
    const shown = own('permission-notebook-2.1.209-100x40.txt').split('\n')
    const middle = shown.findIndex((row) => /^│ {2}2 \+print\(2\)/.test(plain(row))), bottom = shown.findIndex((row) => /^╰─+╯\s*$/.test(plain(row)))
    const last = shown.findIndex((row) => /^ +3\. No/.test(plain(row)))
    const over = (rows: string[], notice = noted[foot + 1]!) => [...rows, noted[foot]!, notice, ...noted.slice(foot + 2)].join('\n')
    it.each<[string, string[]]>([
      ['whole', shown.slice(0, last + 1)],
      ['its frame\'s bottom row the first in sight', shown.slice(bottom, last + 1)],
      ['cut at its foot, the frame open', [...shown.slice(0, middle + 1), ' ↓ 7 more lines']],
      ['only the middle of the frame in sight', [shown[middle]!, ' ↓ 7 more lines']],
    ])('reads it over a draft: %s', (_what, rows) => {
      expect(foot).toBeGreaterThan(0)
      expect(middle).toBeGreaterThan(0)
      expect(bottom).toBeGreaterThan(middle)
      expect(last).toBeGreaterThan(bottom)
      expectWaiting(over(rows), 'draft', 'draft_open')
      expectWaiting(over(rows, ''), 'draft', 'draft_open')
    })

    // As a reply sets its rows in, or a start-up notice (`▎`) stands at the edge.
    it.each<[string, string[]]>([
      ['a frame in by two columns', shown.slice(bottom, last + 1).map((row) => `  ${row}`)],
      ['a frame\'s row left open', ['│ made-up words']],
      ['a start-up notice', ['▎ made-up words']],
    ])('reads no dialog under %s', (_what, rows) => {
      expect(screen.inspect(over(rows)).dialog).not.toBe('draft')
    })
  })

  // Its top out of sight, it is known by its mark or by the rule under its command: with neither, nothing says it is a dialog.
  it('reads a dialog taller than the pane by its mark, or by a rule of its own', () => {
    const tall = draft('permission-tall-2.1.358-80x24').split('\n')
    const mark = tall.findIndex((row) => plain(row).trim() === '↑ 35 more lines'), dashed = tall.findLastIndex((row) => /^╌{6,}/.test(plain(row)))
    expect(dashed).toBeGreaterThan(0)
    expect(mark).toBeGreaterThan(dashed)
    const read = (rows: string[]) => screen.inspect(rows.join('\n')).dialog
    expect(read(tall.slice(dashed + 1))).toBe('draft')
    expect(read(tall.toSpliced(mark, 1))).toBe('draft')
    expect(read(tall.toSpliced(mark, 1).slice(dashed + 1))).not.toBe('draft')
    // As a reply could write it, in by two columns.
    expect(read(tall.with(mark, ` ${tall[mark]}`).slice(dashed + 1))).not.toBe('draft')
  })

  // Made from the capture. An MCP server's form says more in that sentence: told as the others are (#6222), whatever its notice
  // row says and wherever a narrow pane cuts it.
  it('reads an MCP server\'s form over a draft by the same rows', () => {
    const form = own('draft-mcp-form-2.1.358-80x24.txt').split('\n'), foot = form.findIndex((row) => plain(row).includes('Send or clear your message'))
    const says = (words: string, notice = form[foot + 1]!) => screen.inspect(form.with(foot, `\u001b[39m  \u001b[38;5;248m${words}`).with(foot + 1, notice).join('\n'))
    const whole = `${WORDS.trim()} · esc to decline`, effort = `\u001b[39m${' '.repeat(60)}\u001b[38;5;248m◐ medium · /effort`
    expect(foot).toBeGreaterThan(0)
    for (const read of [says(whole), says(whole, effort), says(`${whole.slice(0, -4)}…`, effort), says(`${WORDS.trim().slice(0, -3)}…`, effort)]) {
      expect(read).toMatchObject({ dialog: 'draft', messageHold: 'draft_open' })
      expect(read.turn).toBeUndefined()
    }
    // With no rule at the pane's edge over it, as a reply sets its rows in, it is none.
    const reply = form.map((row, index) => index < foot && /^─{6,}/.test(plain(row)) ? '● made-up words' : row).join('\n')
    expect(screen.inspect(reply)).toMatchObject({ dialog: null })
    expect(screen.inspect(reply).turn?.drawn).not.toBe(true)
  })

  // A plan to approve is not drawn at all while a draft stands in the box: one sentence over the notice row says that it waits
  // (#6222). Read as no dialog, its hook's wait was taken back, and a message from an app was sent with the draft.
  describe('a plan that waits behind it', () => {
    const PLAN = ['plan-2.1.358-80x24', 'plan-effort-2.1.358-160x50', 'plan-effort-2.1.358-80x24', 'plan-effort-2.1.358-40x24', 'plan-effort-2.1.358-28x24',
      'plan-effort-2.1.358-24x24', 'plan-two-rows-2.1.358-80x24',
      // A message queued before it, and a conversation longer than the pane: no blank row over the sentence.
      'plan-queued-2.1.358-80x24', 'plan-long-2.1.358-80x24',
      // A mod's band between the sentence and the notice row, of one row and as tall as Claude Code draws one.
      'plan-band-2.1.358-80x24', 'plan-band-tall-2.1.358-80x24', 'plan-band-tall-2.1.358-40x24']
    it.each(PLAN)('reads draft-%s as the dialog over a draft, held, and no question', (name) => {
      expectWaiting(draft(name), 'draft', 'draft_open')
      expect(JSON.stringify(screen.inspect(draft(name)))).not.toContain('made-up sentence')
    })

    it.each(['cleared', 'sent'])('reads the plan itself once the draft is %s', (how) => {
      expect(screen.inspect(draft(`plan-${how}-2.1.358-80x24`))).toMatchObject({ dialog: null, messageHold: 'permission_open', question: { permission: true } })
    })

    // A reply's rows are set in by two, the person's words stand in the box, and a band is drawn at any time.
    it.each(['reply-line-plain', 'reply-line-span', 'typed-line', 'typed-line-rows', 'band', 'band-working'])('is not said by %s', (name) => {
      expect(screen.inspect(draft(`${name}-2.1.358-80x24`))).toMatchObject({ dialog: null, messageHold: null })
    })

    const drawn = draft('plan-effort-2.1.358-80x24').split('\n')
    const first = drawn.findIndex((row) => plain(row).startsWith('Claude has a question for you.'))
    it.each<[string, (row: string) => string]>([
      ['set in by two, as a reply is', (row) => `  ${row}`],
      ['behind a reply\'s mark', (row) => (row.includes('Claude has') ? `● ${row}` : row)],
      // Claude Code has this one too, for what stops no turn.
      ['of a suggestion', (row) => row.replace('a question', 'a suggestion')],
      ['with a word more', (row) => row.replace('typing.', 'typing. Now')],
      ['cut short', (row) => row.replace('typing.', '')],
    ])('is not said by the sentence %s', (_what, change) => {
      expect(first).toBeGreaterThan(0)
      const changed = drawn.with(first, change(drawn[first]!)).with(first + 1, change(drawn[first + 1]!))
      expect(changed).not.toEqual(drawn)
      expect(screen.inspect(changed.join('\n'))).toMatchObject({ dialog: null, messageHold: null })
    })
    it('is not said over an empty box', () => {
      const box = drawn.findIndex((row) => plain(row).startsWith('❯ half'))
      expect(screen.inspect(drawn.with(box, '\u001b[38;5;248m❯\u00a0\u001b[39m\u001b[7m \u001b[0m').join('\n')).dialog).toBeNull()
    })
    // With an IDE connected (#6246): its label alone is no draft, so nothing waits behind it, over one row or two.
    it.each(['80x24', '40x24', '28x24'])('is not said over the label of what an IDE has open: %s', (size) => {
      const said = draft(`plan-effort-2.1.358-${size}`).split('\n'), empty = own(`ide-long-box-empty-2.1.358-${size}.txt`).split('\n')
      const box = (rows: string[]) => rows.findLastIndex((row) => plain(row).startsWith('❯')) - 1
      expect(plain(empty[box(empty) + 1]!)).toContain('[⧉ In made-up')
      expect(screen.inspect([...said.slice(0, box(said)), ...empty.slice(box(empty))].join('\n'))).toMatchObject({ dialog: null, messageHold: null, pane: { draft: false } })
    })
    // What stands over the box, a band with it, takes half of the pane at most.
    it('is not said higher than half the pane', () => {
      const [head, tail] = [drawn.slice(0, first + 2), drawn.slice(first + 2)]
      expect(screen.inspect([...head, ...Array.from({ length: 20 }, () => ''), ...tail].join('\n')).dialog).toBeNull()
    })
  })

  // Beside the label of what an IDE has open it is a draft as any; with the label alone Claude Code draws the dialog itself.
  it.each(['80x24', '40x24'])('reads a plan and a permission beside an IDE\'s label: %s', (size) => {
    for (const asked of ['plan', 'permission']) {
      const over = own(`ide-${asked}-draft-2.1.358-${size}.txt`)
      expectWaiting(over, 'draft', 'draft_open')
      expect(JSON.stringify(screen.inspect(over))).not.toMatch(/notes|made-up/)
      expect(screen.inspect(own(`ide-${asked}-box-empty-2.1.358-${size}.txt`))).toMatchObject({ dialog: null, messageHold: 'permission_open', question: { permission: true } })
    }
  })

  it.each(['typed-both-2.1.358-80x24', 'typed-rows-2.1.358-80x24'])('reads the same words typed into an idle box as a draft: %s', (name) => {
    expect(screen.inspect(draft(name))).toMatchObject({ dialog: null, messageHold: null, pane: { draft: true } })
  })

  // A draft taller than the box, capped (`─── ↑ N more ───`, no `❯` row): a real capped box under the real footer.
  it('reads a dialog over a capped draft as over a draft', () => {
    const capped = own('capped-draft-2.1.339-100x27.txt').split('\n')
    const top = capped.findIndex((row) => /^─{3,} ↑ \d+ more ─{3,}/.test(plain(row).trimEnd()))
    expect(top).toBeGreaterThan(0)
    expectWaiting([...rows.slice(0, rule), ...capped.slice(top)].join('\n'), 'draft', 'draft_open')
  })
})

// Claude Code's own view scrolled up over its permission or question (2.1.358, #6144): the dialog is below the edge, and its
// last row says it waits, in Claude Code's own colours over that row's middle. A wheel in the pane, the dial's stroke, the
// phone's or the Desktop's scroll do it. Read as a dialog of its own, it rings Needs you and holds every message; back at the
// bottom, the permission or question is read again as itself.
describe('Claude Code\'s view scrolled up over its dialog', () => {
  const SCROLLED = ['permission-up-2.1.358-80x24', 'permission-up-2.1.358-100x30', 'permission-up-2.1.358-43x40',
    'permission-pageup-2.1.358-100x30', 'permission-pageup-2.1.358-43x40', 'permission-pageup-first-2.1.358-80x24',
    'question-up-2.1.358-80x24', 'question-up-2.1.358-100x30', 'question-pageup-2.1.358-80x24',
    'permission-up-light-2.1.358-80x24', 'permission-up-truecolor-2.1.358-80x24', 'permission-up-light-truecolor-2.1.358-80x24',
    // Drawn over one of the person's own message rows, on that row's background, with no escape of its own (Builder04).
    'permission-up-own-message-2.1.358-80x24']
  const scrolled = (name: string) => own(`scrolled-${name}.txt`)

  it.each(SCROLLED)('reads scrolled-%s as the scrolled dialog, held, and no question', (name) => {
    expectWaiting(scrolled(name), 'scrolled', 'scrolled_open')
  })

  // Another theme or terminal draws other colours (Builder07): a light one's 256, Windows's true colour, in one code or two.
  it.each([
    ['a light theme\'s', '\u001b[38;5;16m\u001b[48;5;254m'],
    ['true colour', '\u001b[38;2;255;255;255m\u001b[48;2;55;55;55m'],
    ['true colour in one code', '\u001b[38;2;255;255;255;48;2;55;55;55m'],
    ['a background alone', '\u001b[48;2;55;55;55m'],
    // A black foreground after the background is no reset (Builder07): a light true-colour theme over an own message row.
    ['a light true colour theme\'s black', '\u001b[48;2;240;240;240m\u001b[38;2;0;0;0m'],
    ['a light theme\'s 256 black', '\u001b[48;5;255m\u001b[38;5;0m'],
    ['one code\'s reset, then its', '\u001b[0;48;5;236;38;5;231m'],
  ])('reads the line in %s colours as the scrolled dialog', (_how, colours) => {
    const capture = scrolled('permission-up-2.1.358-80x24').replaceAll('\u001b[38;5;231m\u001b[48;5;236m', colours)
    expect(capture).not.toBe(scrolled('permission-up-2.1.358-80x24'))
    expectWaiting(capture, 'scrolled', 'scrolled_open')
  })

  // The same permission redrawn after a scroll, its rows padded with spaces to the pane's width: the same mark, so one id.
  it('marks a permission redrawn with its rows padded as the one first drawn', () => {
    const first = screen.inspect(own('permission-first-drawn-2.1.358-80x24.txt')).question
    const redrawn = screen.inspect(own('permission-redrawn-2.1.358-80x24.txt')).question
    expect(first?.kind === 'question' && first.mark).toBeTruthy()
    expect(redrawn).toEqual(first)
  })

  // A teammate's message waits there as at any dialog, and says so: no one types in that pane (Builder04's tries).
  it.each(SCROLLED)('holds a teammate\'s message at scrolled-%s as at a dialog', (name) => {
    expect(screen.inspect(scrolled(name)).teamHold).toBe('team_waiting_user')
  })

  it.each([
    ['permission-bottom-2.1.358-80x24', 'permission_open'], ['permission-bottom-2.1.358-100x30', 'permission_open'],
    ['question-bottom-2.1.358-80x24', 'question_open'], ['question-bottom-2.1.358-100x30', 'question_open'],
  ] as const)('reads scrolled-%s, back at the bottom, as its own %s', (name, hold) => {
    expect(screen.inspect(scrolled(name))).toMatchObject({ dialog: null, messageHold: hold })
  })

  // Only Claude Code's own row says it: the same words the agent wrote, without its colours or not on the last row, are
  // the conversation's.
  it.each([
    ['without its colours', (rows: string[]) => rows.map(plain)],
    ['above the last row', (rows: string[]) => [...rows.filter(Boolean), '  and a row of the conversation under them']],
    // The model's words with the colour codes in them: Claude Code drops the escape and draws the rest as letters (Builder09).
    ['with its colour codes drawn as letters', (rows: string[]) => {
      const kept = rows.filter(Boolean)
      return [...kept.slice(0, -1), '  [38;5;231m[48;5;236m Waiting for your answer (click) ↓ ']
    }],
    // A background set earlier on the row, then reset: the words draw on none.
    ['after a reset with more after it', (rows: string[]) => {
      const kept = rows.filter(Boolean)
      return [...kept.slice(0, -1), '\u001b[48;5;236m a row \u001b[0;1m Waiting for your answer (click) ↓ ']
    }],
    ['after a background is reset', (rows: string[]) => {
      const kept = rows.filter(Boolean)
      return [...kept.slice(0, -1), '\u001b[48;5;236m a row \u001b[49m Waiting for your answer (click) ↓ ']
    }],
  ])('reads the words %s as no dialog', (_how, change) => {
    const rows = change(scrolled('permission-up-2.1.358-80x24').split('\n'))
    expect(screen.inspect(rows.join('\n'))).toMatchObject({ dialog: null, messageHold: 'prompt_hidden' })
  })
})

describe('the screens Claude Code waits on the person at', () => {
  it('reads every capture of these screens here', () => {
    expect(SCREENS.map(([file]) => file).sort())
      .toEqual(readdirSync(dir).filter(name => prefixes.some(prefix => name.startsWith(prefix))).sort())
  })

  it.each(SCREENS)('reads %s as the %s dialog, held, and no question', (file, dialog, hold) => {
    expectWaiting(own(file), dialog, hold)
  })

  it.each(SCREENS)('reads %s with its title cut off as the same dialog', (file, dialog, hold, title) => {
    const lines = own(file).split('\n')
    const cut = lines.filter(line => !title.test(plain(line)))
    expect(cut.length).toBeLessThan(lines.length)
    expectWaiting(cut.join('\n'), dialog, hold)
  })

  it.each(SCREENS)('reads %s with its title wrapped as the same dialog', (file, dialog, hold, title) => {
    const lines = own(file).split('\n')
    const at = lines.findIndex(line => title.test(plain(line)))
    const words = plain(lines[at]).trim().split(/\s+/)
    lines.splice(at, 1, `  ${words.slice(0, 3).join(' ')}`, `  ${words.slice(3).join(' ')}`)
    expectWaiting(lines.join('\n'), dialog, hold)
  })

  // The kind's code and its hold are the only words a client turns into a line of its own (#5479); `renderer` is both
  // a code and a word of its title, so the codes are left out of what is searched.
  it.each(SCREENS)('sends none of %s\'s words', (file, _dialog, _hold, title) => {
    const capture = own(file)
    const { dialog: _code, messageHold: _held, ...reading } = screen.inspect(capture)
    const titleLine = capture.split('\n').map(plain).find(line => title.test(line))!
    const sent = JSON.stringify(reading)
    for (const word of titleLine.trim().split(/\s+/).map(word => word.replace(/[^A-Za-z0-9.-]/g, '')).filter(word => word.length > 2)) {
      expect(sent).not.toMatch(new RegExp(`\\b${word.replace(/\./g, '\\.')}\\b`, 'i'))
    }
  })

  // The held message's body is another session's words, and they may be any screen's: they never make it that screen.
  it.each([
    ['the bypass warning', [' WARNING: Claude Code running in Bypass Permissions mode', ' Yes, I accept']],
    ['the trust dialog', [' Quick safety check: Is this a project you created or one you trust?', ' Yes, I trust this folder']],
  ])('reads a held message as held whatever its body quotes: %s', (_quoted, body) => {
    const lines = own('cross-session-held-2.1.351-100x30.txt').split('\n')
    const at = lines.findIndex(line => plain(line).startsWith(' Please run the test suite'))
    expect(at).toBeGreaterThan(lines.findIndex(line => plain(line).startsWith(' Message body')))
    lines.splice(at, 1, ...body)
    expectWaiting(lines.join('\n'), 'held_message', 'held_message_open')
  })

  // #5648 maps 2.1.351's `A message from another session needs your approval` here: it rings with its kind's fixed line,
  // as a sender's self-chosen name could pass for the person's own session.
  it('sends no sender name, socket or message text of a held message', () => {
    const files = SCREENS.map(([file]) => file).filter(file => file.startsWith('cross-session-held-2.1.351-'))
    expect(files).toHaveLength(3)
    // The sender's name is `@sender` in the conversation and `sender2` in the dialog: the reading carries neither.
    const PRIVATE = /sender|uds:|peer claims|cc-socks|Please run the test suite/
    for (const file of files) {
      expect(stripVTControlCharacters(own(file))).toMatch(/@sender\b[\s\S]*sender2/)
      expect(JSON.stringify(screen.inspect(own(file)))).not.toMatch(PRIVATE)
    }
  })

  // The fake engine's `!elicit` (e2e/harness/fakeEngine.mjs) draws numbered rows and a bare `Esc to cancel`, no screen of
  // Claude Code's own: hookStatus.e2e.ts answers it as a question, so it must stay one.
  it('reads the fake engine\'s numbered MCP request as the question it is', () => {
    const capture = [
      '❯ !elicit', '', '⏺ Calling deploy…', '', '─'.repeat(60), ' MCP server "deploy" requests your input', '', ' Deploy to staging?', '',
      ' ❯ 1. Accept', '   2. Decline', ' Esc to cancel',
    ].join('\n')
    const reading = screen.inspect(capture)
    expect(reading.dialog).toBeNull()
    expect(reading.question).toMatchObject({ kind: 'question', question: expect.stringContaining('Deploy to staging?') })
  })

  // A costly resume and the switch to usage credits both speak of a usage limit's cost: neither reads as the other, and
  // no one of these screens' lines counts toward another's.
  it('reads each from-source screen as its own kind and no other', () => {
    const kinds = FROM_SOURCE.map(([file]) => screen.inspect(own(file)).dialog)
    expect(kinds).toEqual(FROM_SOURCE.map(([, dialog]) => dialog))
    const titles = FROM_SOURCE.map(([file, , , title]) => own(file).split('\n').map(plain).find(line => title.test(line))!)
    for (const [at, one] of titles.entries()) {
      for (const other of titles.filter((_, index) => index !== at)) {
        expect(screen.inspect(['', '─'.repeat(100), one, '', other].join('\n')).dialog, `${one} / ${other}`).toBeNull()
      }
    }
  })

  it('sends no part of the API key screen\'s key line', () => {
    for (const file of SCREENS.map(([file]) => file).filter(file => file.startsWith('apikey-approve-'))) {
      const sent = JSON.stringify(screen.inspect(own(file)))
      expect(sent).not.toContain('ANTHROPIC_API_KEY')
      expect(sent).not.toMatch(/x{4,}/)
    }
  })
})
