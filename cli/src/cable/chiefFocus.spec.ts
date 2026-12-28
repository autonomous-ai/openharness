import { describe, expect, it } from 'vitest'
import { ChiefFocus, returnCue, speakFocus, type Focus } from './chiefFocus.js'

const shared: Focus = {
  key: 'failure',
  kind: 'ci',
  agent: 'worker-id',
  name: 'Atlas',
  line: 'Checkout tests failed on Linux.',
  group: 3,
}

describe('the decision queue', () => {
  const label = (s: string) => s
  const card = (i: number, text = 'Ship it?') => ({
    id: String(i), agentId: 'a' + i, text, engine: 'codex', where: 'Mac', kind: 'card', act: 'v', at: i, takes: true,
  } as const)

  it('keeps at most a thousand distinct outstanding decisions on the board and in walkthroughs', () => {
    const focus = new ChiefFocus()
    const rows = Array.from({ length: 1001 }, (_, i) => card(i))
    focus.update([card(0), ...rows], label, label)
    expect(focus.active).toHaveLength(1000)
    expect(focus.active.at(-1)?.agent).toBe('a999')
    expect(focus.questions(rows, label, label, '')).toHaveLength(1000)
  })

  it('groups shared checks on a desk without tabs and leaves a vanished preferred choice alone', () => {
    const focus = new ChiefFocus()
    focus.prefer('removed')
    focus.update([card(1, 'Checkout tests failed.'), card(2, 'Checkout tests failed.')], label, label)
    expect(focus.current).toMatchObject({ group: 2, agent: 'a1' })
  })

  it('keeps unassigned failures separate and a stated priority ahead of an older model choice', () => {
    const focus = new ChiefFocus(() => [{ id: 'empty' }])
    const rows = [card(1, 'Tests failed'), card(2, 'Tests failed'), card(3, 'Ship checkout?')]
    focus.update(rows, label, label)
    expect(focus.current?.group).toBe(1)
    focus.prefer(focus.active[1].key)
    focus.update(rows, label, label, true, 'checkout')
    expect(focus.current?.agent).toBe('a3')
  })
})

describe('shared check cue', () => {
  it('recommends a division of work without naming either worker or teaching commands', () => {
    const cue = speakFocus(shared, [shared], true)
    expect(cue).toBe('3 agents hit the same failure. I’d have one fix it and another review.')
    expect(cue.split(/\s+/).length).toBeLessThanOrEqual(15)
  })

  it('keeps the original cue without a ready plan', () => {
    const cue = '3 agents report the same failure. I’d have one investigate first.'
    expect(speakFocus(shared, [shared])).toBe(cue)
    expect(speakFocus(shared, [shared], false)).toBe(cue)
  })

  it('never offers a plan for a single failure or a live GitHub report', () => {
    const single = { ...shared, group: 1 }
    expect(speakFocus(single, [single], true)).toBe('A check failed. I’d isolate the first failure before releasing.')
    expect(speakFocus({ ...shared, source: 'live' }, [shared], true)).toBe(
      'GitHub reports failing checks. I’d hold the affected changes.',
    )
  })
})

describe('return briefing', () => {
  const question: Focus = {
    ...shared,
    kind: 'question',
    line: 'Run the Linux tests now?',
    group: 1,
    draft: true,
    row: {
      id: 'q1',
      agentId: shared.agent,
      engine: 'codex',
      text: 'Run the Linux tests now?',
      at: 1,
      takes: true,
      where: 'Mac',
      kind: 'card',
      act: 'v',
    },
  }

  it('puts the decision first without reading the question aloud', () => {
    expect(returnCue(question, 4, 1)).toBe('4 turns finished, 1 decision pending. I’d answer the question first.')
  })

  it('prioritizes the failed check whether or not it has a card', () => {
    expect(returnCue({ ...shared, group: 1 }, 4, 1)).toBe(
      '4 turns finished, 1 decision pending. I’d start with the failed check.',
    )
    expect(returnCue({ ...shared, row: question.row, draft: true }, 0, 1)).toBe(
      '1 decision pending. I’d start with the failed check.',
    )
  })

  it('keeps stopped work distinct from failing checks', () => {
    expect(returnCue({ ...shared, kind: 'failed' }, 1, 0)).toBe(
      '1 turn finished. I’d check where work stopped before retrying.',
    )
  })

  it('does not promise a spoken reply for a decision that needs review', () => {
    expect(returnCue({ ...question, draft: false }, 0, 2)).toBe('2 decisions pending. I’d answer the question first.')
  })

  it('never speaks workspace text, even from a watched check', () => {
    expect(returnCue({ ...shared, source: 'watch' }, 0, 0)).toBe('I’d start with the failed check.')
  })

  it('uses only the available counts without a current card', () => {
    expect(returnCue(undefined, 0, 1)).toBe('1 decision pending.')
    expect(returnCue(undefined, 4, 0)).toBe('4 turns finished.')
    expect(returnCue(undefined, 0, 0)).toBe('')
  })

  it('keeps alerts and return cues about the work, even when the person cannot reply by voice', () => {
    const limits: Focus = { ...shared, kind: 'limit' }
    const alerts: Focus[] = [
      question,
      { ...question, draft: false },
      limits,
      { ...limits, source: 'live', line: '0% left.' },
      { ...shared, kind: 'failed' },
      { ...shared, kind: 'result' },
    ]
    for (const item of alerts) {
      for (const text of [speakFocus(item, [item]), speakFocus(item, [item, item]), returnCue(item, 1, 1)]) {
        expect(text).not.toMatch(/Atlas|Linux|checkout|tap|screen|who needs me|check live|say “/i)
      }
    }
  })
})
