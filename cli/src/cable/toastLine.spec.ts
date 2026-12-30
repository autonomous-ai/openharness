import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { APP_IDS, hostDisplayName } from './hosts/hostDetect.js'
import { TOAST_LINES, TOAST_NAME_MAX, toastText, type ToastKind, type ToastLine } from './toastLine.js'

// The Pro's width test reads this file and measures each line in its own font (#5364): one line per kind, at its worst.
const FIXTURE = fileURLToPath(new URL('../../../devices/harness-pro/firmware/test/toast_lines.txt', import.meta.url))
const OUTSIDE = 'PROVIDER-WORDS-5364 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/x.js:42:13) sk-live-abc123\n'
  .repeat(30).slice(0, 2000)

describe('the toast lines (#5364)', () => {
  // The P1 table, as data: a kind is its words, so no caller writes one.
  it('every kind has its listed words, and the list holds nothing else', () => {
    expect(TOAST_LINES).toEqual({
      answer_here: 'Answer it on your computer.',
      model_in_app: 'Change its model in {app}.',
      stop_in_app: 'Stop it in {app}.',
      answer_in_app: 'Answer it in {app}.',
      open_in_its_app: 'Open it in its app.',
      not_opened: '{app} did not open it.',
      fork_after_turn: "Fork after {name}'s turn.",
      fork_gone: 'That agent is gone.',
      fork_failed: 'Could not fork. Try again.',
      fork_never: 'This agent can\'t be forked.',
      queued: 'Queued for {name}.',
      replaced: 'Replaced by your newer words.',
      gone: 'Not sent: {name} is gone.',
      sent: 'Sent to {name}.',
      stayed_busy: 'Not sent: {name} stayed busy.',
      no_answer: 'Not sent: {name} did not answer.',
      not_stopped: "{name} didn't stop.",
      refused: 'Not sent: {app} refused it.',
      rex_remote_control: 'Rex: turn on Remote Control',
      on_machine: 'On {name}',
      model_busy: 'Not changed: {name} is busy.',
      model_failed: 'Could not change it.',
      voice_lost: 'Voice not sent. Say it again.',
      withheld: 'Not sent. Words wait in its prompt.',
    })
  })

  it('{app} is an app\'s name from the fixed table, whatever id it is given', () => {
    expect(toastText({ kind: 'stop_in_app', app: 'orca' })).toBe('Stop it in Orca.')
    expect(toastText({ kind: 'refused', app: 'codex' })).toBe('Not sent: ChatGPT refused it.')
    // An id the table does not hold, even outside words, is the unknown terminal's name.
    expect(toastText({ kind: 'model_in_app', app: OUTSIDE })).toBe('Change its model in Terminal.')
  })

  // 11: the largest cut at which every line fits with 11 of the Pro's widest glyph ("@") and the "..." it draws for "…"
  // (582 px of the Pro's 600; the Max's pill holds 31 of its widest), measured by the Pro's and the Max's width tests on toast_lines.txt (#5364).
  it('{name} is the agent\'s name, cut to 11 characters and "…"', () => {
    expect(TOAST_NAME_MAX).toBe(11)
    expect(toastText({ kind: 'sent', name: 'api' })).toBe('Sent to api.')
    expect(toastText({ kind: 'sent', name: 'a'.repeat(11) })).toBe(`Sent to ${'a'.repeat(11)}.`)
    expect(toastText({ kind: 'sent', name: 'a'.repeat(12) })).toBe(`Sent to ${'a'.repeat(11)}….`)
    expect(toastText({ kind: 'queued', name: OUTSIDE })).toBe(`Queued for ${OUTSIDE.slice(0, 11)}….`)
  })

  it('the cut counts code points and never splits a surrogate pair', () => {
    // 11 code points in 12 UTF-16 units: not cut.
    expect(toastText({ kind: 'sent', name: `${'a'.repeat(10)}😀` })).toBe(`Sent to ${'a'.repeat(10)}😀.`)
    // The emoji is the 11th code point: kept whole, and the rest cut.
    expect(toastText({ kind: 'sent', name: `${'a'.repeat(10)}😀😀b` })).toBe(`Sent to ${'a'.repeat(10)}😀….`)
    // An emoji past the cut is dropped whole: no lone half of it is left.
    const shown = toastText({ kind: 'sent', name: `${'a'.repeat(11)}😀` })
    expect(shown).toBe(`Sent to ${'a'.repeat(11)}….`)
    expect(shown).not.toMatch(/[\uD800-\uDFFF]/)
  })

  // A pane's app with a setting only the person can change (#5345) is told by a toast like every other: its kind is a host's
  // PaneLineKind, its words are here (#5364).
  it('a pane\'s line is a toast of the list', () => {
    expect(toastText({ kind: 'rex_remote_control' })).toBe('Rex: turn on Remote Control')
  })

  it('a name\'s own "$" patterns stay as they are', () => {
    expect(toastText({ kind: 'gone', name: "$& $' $` $$" })).toBe("Not sent: $& $' $` $$ is gone.")
  })

  it('takes a typed line, never free text (checked by npm run typecheck)', () => {
    // Never run: each call is a type error, and a line that compiled would fail the typecheck as an unused expect-error.
    const typeOnly = () => {
      // @ts-expect-error free text is no toast line
      toastText('Not sent: whatever the adapter said')
      // @ts-expect-error a kind that names an app takes its id
      toastText({ kind: 'stop_in_app' })
      // @ts-expect-error a fixed line takes no words
      toastText({ kind: 'fork_failed', name: OUTSIDE })
    }
    expect(typeOnly).toBeTypeOf('function')
  })
})

/** Each kind at its worst cases: once for every name hostDisplayName gives (its table's and the unknown id's "Terminal"),
 *  as the widest in pixels is not the longest in letters, and a name at its cap in a wide letter. A kind that names no app
 *  is one line. */
function worstCases(): string[] {
  const apps = [...new Map([...APP_IDS, 'not-a-host'].map((id) => [hostDisplayName(id), id])).values()]
  const name = 'W'.repeat(TOAST_NAME_MAX + 1)
  return (Object.keys(TOAST_LINES) as ToastKind[]).flatMap((kind) =>
    (TOAST_LINES[kind].includes('{app}') ? apps : [''])
      .map((app) => toastText({ kind, app, name } as ToastLine)))
}

it('the Pro\'s committed worst cases are this list\'s (#5364)', () => {
  const want = `# Every toast line at its worst case (cli/src/cable/toastLine.ts). Regenerate: UPDATE_TOAST_FIXTURE=1 npx vitest run src/cable/toastLine.spec.ts\n${worstCases().join('\n')}\n`
  if (process.env.UPDATE_TOAST_FIXTURE === '1') writeFileSync(FIXTURE, want)
  const have = readFileSync(FIXTURE, 'utf8')
  expect(have, `${FIXTURE} differs from the toast list: regenerate it in cli/ with UPDATE_TOAST_FIXTURE=1 npx vitest run src/cable/toastLine.spec.ts`).toBe(want)
})
