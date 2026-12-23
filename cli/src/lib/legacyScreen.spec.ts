/**
 * A pane question with a key in it, as one of the engines besides Claude Code and Codex paints it (opencode's, the
 * recorded capture with a key written into it): the reading masks it, so the question every client is shown holds
 * `[secret]`, and an answer to a masked option still keys its own row, never typing the label. Every secret is fake,
 * joined at run time.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { QuestionView } from '../engines/facets/screen.js'
import { legacyScreen } from './legacyScreen.js'
import { AskQuestionController, rowKeys } from './questionController.js'
import type { RegisteredSession } from './registry.js'

const fake = (...parts: string[]) => parts.join('')
const KEY = fake('sk-', 'F4keKey0'.repeat(4))
const OTHER_KEY = fake('sk-', 'Other0Key'.repeat(3))
const leaks = (text: string, key: string) => Array.from({ length: key.length - 5 }, (_, i) => key.slice(i, i + 6)).some((part) => text.includes(part))

const capture = readFileSync(new URL('./__fixtures__/question-opencode.txt', import.meta.url), 'utf8')
/** The capture with each [from] (found once) written over by its [to]. */
function edit(edits: Array<[string, string]>): string {
  return edits.reduce((text, [from, to]) => {
    expect(text.split(from).length - 1, from).toBe(1)
    return text.replace(from, to)
  }, capture)
}
const read = (pane: string): QuestionView => {
  const view = legacyScreen('opencode', pane).question
  if (view?.kind !== 'question') throw new Error('no question read')
  return view
}

// The live question and its first option, each holding a key; and the same capture with its two options each holding one.
const asked = edit([['Bạn muốn chọn size nào?', `Bạn muốn chọn size nào cho ${KEY}?`], ['Size S', `Size S ${KEY}`]])
const alike = edit([['Size S', `Size ${KEY}`], ['Size M', `Size ${OTHER_KEY}`]])

/** A controller over an opencode pane that shows [pane] until a key is sent, then nothing: the dialog took it. */
function answering(pane: string) {
  let shown = pane
  const session = { agentId: 'agent', sessionId: 'session', engine: 'opencode', active: true } as RegisteredSession
  const sendKey = vi.fn(async (_target: string, _key: string) => { shown = ''; return true })
  const sendText = vi.fn(async (_target: string, _text: string) => true)
  const controller = new AskQuestionController({
    getSession: () => session, capture: async () => shown, sendKey, sendText, wait: async () => {},
    readQuestion: (_session, text) => legacyScreen('opencode', text).question,
    questionControlFor: () => undefined,
  })
  return { controller, sendKey, sendText }
}

describe('an opencode pane question with a key in it', () => {
  it('opencode: a question and an option with a key read masked', () => {
    const view = read(asked)
    expect(view.question).toBe('Bạn muốn chọn size nào cho [secret]?')
    expect(view.rows[0].label).toBe('Size S [secret]')
    expect(leaks(view.question, KEY)).toBe(false)
    expect(leaks(view.rows[0].label, KEY)).toBe(false)
  })

  it('answering the masked option keys its row, never typing the label', async () => {
    const view = read(asked)
    const { controller, sendKey, sendText } = answering(asked)
    expect(await controller.answer({ agentId: 'agent', answers: { [view.question]: 'Size S [secret]' } })).toEqual({ ok: true })
    expect(sendKey.mock.calls.map(([, key]) => key)).toEqual(rowKeys('opencode', view.rows[0]))
    expect(sendText).not.toHaveBeenCalled()
  })

  it('two opencode options that mask alike are numbered, and the second keys the second row', async () => {
    const view = read(alike)
    expect(view.rows.slice(0, 2).map((row) => row.label)).toEqual(['(1) Size [secret]', '(2) Size [secret]'])
    const { controller, sendKey, sendText } = answering(alike)
    expect(await controller.answer({ agentId: 'agent', answers: { [view.question]: '(2) Size [secret]' } })).toEqual({ ok: true })
    expect(sendKey.mock.calls.map(([, key]) => key)).toEqual(rowKeys('opencode', view.rows[1]))
    expect(sendText).not.toHaveBeenCalled()
  })
})

/**
 * agy's questions of one call, one a screen, each headed `Question n/m: …` (lib/__fixtures__/question-agy.txt): two that
 * differ only by a key mask to the same words, so each gains its place from that heading, as Codex's do. An engine whose
 * reading shows no place for a question leaves it as it is.
 */
/**
 * Copilot's question in its box (__fixtures__/question-copilot.txt, 200 columns) with option 1 holding a key longer than
 * the box has room for: the box wraps its rest onto a line of its own, and the reading joins the two (#5529).
 */
describe('a boxed option whose key the box wrapped', () => {
  it('copilot: reads the option with no part of the key', () => {
    const box = readFileSync(new URL('./__fixtures__/question-copilot.txt', import.meta.url), 'utf8').split('\n')
    const at = box.findIndex((line) => line.includes('❯ 1. Red'))
    const room = box[at].replace(/\u001b\[[0-9;]*m/g, '').length - 4
    const words = 'Use the token in this repo '
    const pat = fake('github_pat_', 'A1b2C3d4E5f6G7h8'.repeat(12)).slice(0, room - '❯ 1. '.length - words.length + 23)
    const head = `❯ 1. ${words}${pat.slice(0, -23)}`
    expect(head).toHaveLength(room)
    box.splice(at, 1, `│ ${head} │`, `│ ${`     ${pat.slice(-23)}`.padEnd(room)} │`)
    const view = legacyScreen('copilot', box.join('\n')).question
    if (view?.kind !== 'question') throw new Error('no question read')
    expect(leaks(JSON.stringify(view.rows), pat)).toBe(false)
    expect(view.rows[0].label).toMatch(/^Use the token in this repo /)
  })
})

describe('two agy questions that mask to the same words', () => {
  const agy = readFileSync(new URL('./__fixtures__/question-agy.txt', import.meta.url), 'utf8')
  const asking = (heading: string) => {
    const from = 'Question 1/1: Which colour do you prefer?'
    expect(agy.split(from).length - 1).toBe(1)
    return agy.replace(from, heading)
  }
  const readAgy = (pane: string) => legacyScreen('agy', pane).question

  it('reads each with its place', () => {
    expect(readAgy(asking(`Question 1/2: Which colour goes with ${KEY}?`))).toMatchObject({ question: '(1) Which colour goes with [secret]?' })
    expect(readAgy(asking(`Question 2/2: Which colour goes with ${OTHER_KEY}?`))).toMatchObject({ question: '(2) Which colour goes with [secret]?' })
  })

  it('a lone question gains no place', () => {
    expect(readAgy(asking(`Question 1/1: Which colour goes with ${KEY}?`))).toMatchObject({ question: 'Which colour goes with [secret]?' })
  })
})

it('a pane not captured holds a message to agy, as Claude Code\'s and Codex\'s does, and reads as nothing open for the rest', () => {
  for (const engine of ['opencode', 'cursor', 'openclaw', 'agy'] as const) {
    expect(legacyScreen(engine, null), engine).toEqual({ ...legacyScreen('opencode', null), messageHold: engine === 'agy' ? 'screen_unreadable' : null })
  }
})
