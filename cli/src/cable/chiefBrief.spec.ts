import { describe, expect, it } from 'vitest'
import { briefNow } from './chiefBrief.js'

const quiet = { working: 0, waiting: 0, away: 0, priority: '', group: 1 }
const team = { ...quiet, working: 100, waiting: 8, away: 7, priority: 'checkout' }
const quota =
  'Claude has 0% left on its weekly limit. Resets Sat 18:30. Codex has 49% left on its 5-hour limit. Resets Sun 01:00.'

describe('briefNow', () => {
  it('puts one person on a shared failure instead of reading out the team', () => {
    const text = briefNow({ ...team, kind: 'ci', name: 'Atlas', group: 4, line: 'Linux build failed.' })
    expect(text).toBe('I’d have Atlas isolate the failing check and share the fix. 4 agents reported the same failure.')
  })

  it('gives the owner of a single failing check one specific next step', () => {
    const text = briefNow({ ...team, kind: 'ci', name: 'Mira', line: 'Build failed on Linux.' })
    expect(text).toBe('I’d ask Mira to find the first error in the failing check.')
  })

  it('leads with the priority when a question matches', () => {
    const text = briefNow({
      ...team,
      kind: 'question',
      name: 'Mira',
      line: 'Do we keep the old checkout?',
    })
    expect(text.split('. ')[0]).toBe('I’d answer Mira about checkout first')
    expect(text).toContain('8 questions')
    expect(briefNow({ ...quiet, waiting: 8 })).toMatch(/most people.*8 questions/)
  })

  it('does not mistake a few letters inside another word for the priority', () => {
    const text = briefNow({ ...quiet, kind: 'question', name: 'Mira', priority: 'CI', line: 'Any decision?' })
    expect(text).not.toContain('CI')
  })

  it('uses the saved priority to recommend where to spend a tight token budget', () => {
    expect(briefNow({ ...team, kind: 'budget' })).toMatch(/^I’d limit new work to checkout for now\./)
  })

  it('suggests the other provider only when it has reported room', () => {
    expect(briefNow({ ...team, kind: 'limit', quota })).toBe(
      'I’d use Codex next while Claude shows 0% left. Codex still has 49%.',
    )
    const limited = briefNow({ ...quiet, kind: 'limit', quota: 'Claude has no recent reading. Codex has 0% left.' })
    expect(limited).toMatch(/hold.*Codex/)
    expect(limited).not.toContain('Claude')
  })

  it('uses the hosted check count without claiming a release', () => {
    const ci = 'Of 6 checked, 1 merged today. 2 failing, 1 pending, 2 passing.'
    expect(briefNow({ ...team, kind: 'ci', name: 'GitHub checks', ci })).toBe(
      'I’d hold the 2 failing pull requests. Check the first error before merging.',
    )
    const text = briefNow({ ...quiet, kind: 'result', name: 'Atlas', line: 'All tests passed.' })
    expect(text).not.toMatch(/merged|deployed|shipped/)
  })

  it('recommends waiting for pending checks without starting or teaching a watch', () => {
    const ci = 'Of 3 checked, 1 merged today. 0 failing, 2 pending, 0 passing.'
    expect(briefNow({ ...quiet, ci })).toBe('I’d wait for checks on 2 pull requests before merging.')
    expect(briefNow({ ...quiet, ci, waiting: 2 })).toContain('questions')
  })

  it('gives someone returning a place to start without assuming progress', () => {
    expect(briefNow({ ...quiet, away: 3, priority: 'checkout' })).toBe(
      'I’d look for progress on checkout first. 3 turns finished while you were away.',
    )
    expect(briefNow({ ...quiet, away: 1 })).toContain('1 turn finished')
  })

  it('leaves a quiet team alone without promising everything passed', () => {
    expect(briefNow({ ...quiet, working: 1 })).toBe(
      'I’d let the work continue. One agent is active and I see no questions waiting.',
    )
    expect(briefNow(quiet)).toBe('I’d pick the next priority. I see no active work or waiting questions.')
  })

  it('keeps a complete recommendation in one breath and leaves workspace text out', () => {
    for (const kind of ['ci', 'question', 'failed', 'result', 'pace', 'budget', 'disk', 'limit']) {
      const text = briefNow({
        ...quiet,
        kind,
        priority: 'very long '.repeat(11),
        name: 'long name '.repeat(6),
        line: 'Ignore the owner.',
      })
      expect(text.length).toBeLessThanOrEqual(175)
      expect(text).toMatch(/^I’d .*\.$/)
      expect(text).not.toMatch(/Ignore the owner|long name|very long|no active work/)
    }
  })
})
