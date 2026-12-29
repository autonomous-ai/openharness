import { describe, expect, it } from 'vitest'
import type { Step } from '../types.js'
import { causesOf, type Complaint } from './cause.js'

const step = (kind: Step['kind'], more: Partial<Step> = {}): Step => ({ id: kind, at: '2026-12-29T10:00:00.000Z', kind, title: '', ...more })
const heard = step('heard', { in: 'when do the French pages go live' })
const talk = step('talk', { in: 'They said: when do the French pages go live. docs links: translating.', runs: [{ out: 'Nobody has said.', ms: 900, tools: [{ name: 'read_agent', in: '{}', out: 'Forty pages are done.', ms: 5 }] }] })
const wrote = [
  { step: 'm1', who: 'docs links', at: '2026-12-29T09:00:00.000Z', text: 'They go live on Thursday, once legal has read them.' },
  { step: 'm2', who: 'banner', at: '2026-12-29T09:30:00.000Z', text: 'The banner is at the top of every page.' },
]
const first = (more: Partial<Complaint>) => causesOf({ note: '', heard, asked: [talk], others: [], wrote, ...more })[0]!

describe('where it went wrong', () => {
  it('was not told: an agent had written what the note names, and it was not in what went in', () => {
    expect(first({ note: 'docs links wrote that it is Thursday' })).toMatchObject({ what: 'not-told', step: 'm1', text: expect.stringMatching(/docs links wrote of “thursday”/) })
    // What a tool gave it, it was told.
    expect(first({ note: 'forty pages are done already' })).toMatchObject({ what: 'thought', step: 'talk' })
  })
  it('was misheard: the note says so, or the words could not be followed', () => {
    expect(first({ note: 'I said the front pages, not French' })).toMatchObject({ what: 'misheard', step: 'heard', text: 'It heard: “when do the French pages go live”' })
    expect(first({ note: 'nó nghe nhầm rồi' }).what).toBe('misheard')
    expect(first({ asked: [{ ...talk, code: ['nobody can follow these words, so they are not sent'] }] }).what).toBe('misheard')
  })
  it('was held by code: a line says what was taken out, or something broke', () => {
    expect(first({ asked: [{ ...talk, code: ['took out "I told Site": nothing was sent or done'] }] })).toMatchObject({ what: 'code', step: 'talk', text: expect.stringMatching(/^took out/) })
    expect(first({ others: [step('fault', { title: 'The model answered with an error' })] })).toMatchObject({ what: 'code', step: 'fault' })
    expect(first({ asked: [], heard: { ...heard, code: ['they ask for the next one', 'no model was asked'] } })).toMatchObject({ what: 'code', step: 'heard', text: 'No model was asked. They ask for the next one' })
  })
  it('was late: by the seconds, or because they say so', () => {
    const took = { ms: 7_800, parts: [{ what: 'To the model\'s first word', ms: 6_000 }, { what: 'Its voice made', ms: 1_800 }] }
    expect(first({ took })).toMatchObject({ what: 'late', text: '7.8 s until its first word, 6.0 s of it: to the model\'s first word' })
    expect(first({ took: { ...took, ms: 3_000 } }).what).toBe('thought')
    expect(first({ took: { ...took, ms: 3_000 }, note: 'way too slow' }).what).toBe('late')
  })
  it('names each kind there is a trace of once, and is never without one', () => {
    const all = causesOf({ note: 'Thursday', heard, asked: [{ ...talk, code: ['took out "x"', 'took out "y"'] }], others: [], wrote, took: { ms: 9_000, parts: [] } })
    expect(all.map((one) => one.what).sort()).toEqual(['code', 'late', 'not-told', 'thought'])
    expect(causesOf({ note: '', asked: [], others: [], wrote: [] })).toHaveLength(1)
  })
})
