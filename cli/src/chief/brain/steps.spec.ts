import { describe, expect, it } from 'vitest'
import type { Decision, Trace } from '../types.js'
import { chained, decisionStep } from './steps.js'

const names: Record<string, string> = { s: 'Site', d: 'Docs' }
const nameOf = (id: string): string => names[id]
const open: Decision = { id: 'd1', t: '2026-12-29T03:00:00Z', kind: 'ship', agent: 's', machine: 'm', message: 4, question: 'Open the beta?', options: ['Yes, open it', 'No'], facts: [], spoken: 'Open the beta?', pick: 1, why: 'x', by: 'm' }

describe('what became of a decision, in plain words', () => {
  it.each([
    ['said', { ...open, how: 'said', call: 0, sent: [{ agent: 's', ok: true }] }, open, 'They decided for Site: "Yes, open it"', /Site has it.*Chief would have picked "No"/s],
    ['their own words', { ...open, how: 'said', call: null, words: 'only for the US', sent: [{ agent: 's', ok: true, held: true }] }, open, 'They decided for Site: "only for the US"', /none of the options.*when its turn ends/s],
    ['typed', { ...open, how: 'typed', words: 'go' }, open, 'They answered Site at the keyboard: "go"', /Think says later which/],
    ['put off', { ...open, how: 'later', until: '2026-12-29T05:00:00Z' }, open, /^Put off until 29 Dec \d\d:\d\d: Open the beta\?$/, /off the light/],
    ['back', open, { ...open, how: 'later', until: '2026-12-29T05:00:00Z' }, 'Back after it was put off: Open the beta?', /its time has come/],
    ['not delivered', { ...open, call: 0, words: 'yes', sent: [{ agent: 's', ok: false }] }, open, 'Answered, and Site did not take it: "Yes, open it"', /still waits/],
    ['one agent less', open, { ...open, also: [{ agent: 'd', message: 2 }] }, 'Site still waits: Open the beta?', /has its answer/],
  ] as Array<[string, Decision, Decision, string | RegExp, RegExp | undefined]>)('%s', (_, now, before, title, code) => {
    const step = decisionStep(now, before, nameOf)!
    if (typeof title === 'string') expect(step.title).toBe(title); else expect(step.title).toMatch(title)
    if (code) expect(step.code!.join('\n')).toMatch(code)
  })

  it('leaves what Think did to Think, which writes that itself', () => {
    const typed: Decision = { ...open, how: 'typed', words: 'go' }
    for (const [now, before] of [[open, undefined], [{ ...open, how: 'moved_on' }, open], [{ ...typed, call: 0 }, typed], [{ ...open, also: [{ agent: 'd', message: 2 }] }, open], [{ ...typed, outcome: 'It is live.' }, typed]] as Array<[Decision, Decision | undefined]>) expect(decisionStep(now, before, nameOf)).toBeUndefined()
  })

  it('says why the store closed or opened one by itself', () => {
    expect(decisionStep({ ...open, how: 'moved_on' }, open, nameOf, 'another agent answered it')).toEqual({ title: 'No longer waits: Open the beta?', code: ['another agent answered it'] })
    expect(decisionStep(open, undefined, nameOf, 'this one still waits')).toEqual({ title: 'Opened for Site: Open the beta?', code: ['this one still waits'] })
  })
})

it('keeps the last step of each decision, also of one that is added to', () => {
  let count = 0
  const write: Trace = (step) => step.id ?? `s${++count}`
  const { trace, last } = chained(Object.assign(write, { words: (step: string) => () => { count = Number(step.slice(1)) } }))
  // Whoever watches is told through it too.
  expect(trace.words!('s0')).toBeTypeOf('function')
  const a = trace({ kind: 'decision', title: 'opened', decision: 'd1' })
  expect(last('d1')).toBe(a)
  const b = trace({ kind: 'sent', title: 'sending', decision: 'd1' })
  trace({ kind: 'touch', title: 'other' })
  trace({ id: a, title: 'opened, and joined' })
  expect(last('d1')).toBe(a)
  trace({ id: b, title: 'took it' })
  expect(last('d1')).toBe(b)
  expect(last('d2')).toBeUndefined()
})
