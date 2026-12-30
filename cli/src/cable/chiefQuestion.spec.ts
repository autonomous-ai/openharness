import { describe, expect, it, vi } from 'vitest'

import { answerTo, OpenQuestions, type OpenQuestion } from './chiefQuestion.js'

const KEYBOARD = { reason: 'What it asks on its screen is answered at the keyboard.' }
const asks = (options: string[], more: Record<string, unknown> = {}, q = 'Open the beta?'): OpenQuestion =>
  ({ requestId: 'r1', permission: false, questions: [{ key: q, q, options, multi: false, ...more }] })
/** As Claude Code's own questions come: each has a row to type in. */
const claude = (options: string[]) => asks(options, { canText: true })

describe('the person\'s word as an answer to an agent\'s question', () => {
  it('is the choice they made, to the letter the agent drew it in', () => {
    expect(answerTo(claude(['Yes, to everyone', 'Not yet']), ' yes,  to EVERYONE ')).toEqual({
      requestId: 'r1', answers: { 'Open the beta?': 'Yes, to everyone' }, selectedLabels: { 'Open the beta?': ['Yes, to everyone'] },
      expectedQuestions: [{ key: 'Open the beta?', q: 'Open the beta?', options: ['Yes, to everyone', 'Not yet'], multi: false, canText: true }], allowPermissions: false,
    })
    // The mark on the one its agent would take is no part of it.
    expect(answerTo(claude(['Red (Recommended)', 'Blue']), 'red')).toMatchObject({ answers: { 'Open the beta?': 'Red (Recommended)' } })
  })

  it('is all of their words when they said more than a choice', () => {
    const words = 'Yes, to everyone\n\nWhat I said aloud to Chief: "yes but not Europe yet"'
    const answer = answerTo(claude(['Yes, to everyone', 'Not yet']), words)
    expect(answer).toMatchObject({ answers: { 'Open the beta?': words }, selectedLabels: { 'Open the beta?': [] }, freeTextKeys: ['Open the beta?'] })
  })

  it('is typed as the core takes it: line ends kept, no other control character, and not too long', () => {
    expect(answerTo(claude(['Red', 'Blue']), ' Green,\r\n\tplease\u007f ')).toMatchObject({ answers: { 'Open the beta?': 'Green, \n please' } })
    const fits = 'đ'.repeat(600)
    expect(answerTo(claude(['Red']), fits)).toMatchObject({ freeTextKeys: ['Open the beta?'] })
    expect(answerTo(claude(['Red']), `${fits}!`)).toEqual({ reason: 'That is too long for the answer on its screen. Say it in fewer words.' })
  })

  it('for Codex, whose questions take no text, is a choice or a reason that names them', () => {
    const codex = asks(['Greenhouse', 'South wall', 'None of the above'])
    expect(answerTo(codex, 'greenhouse')).toMatchObject({ answers: { 'Open the beta?': 'Greenhouse' } })
    expect(answerTo(codex, 'Greenhouse, but only until May')).toEqual({ reason: 'It takes only one of its own answers on its screen: Greenhouse, South wall, None of the above.' })
    // One it asked while it works on is its own, whatever its choices.
    expect(answerTo({ ...asks(['Round', 'Square']), queued: true }, 'Round')).toMatchObject({ answers: { 'Open the beta?': 'Round' } })
  })

  // Drawn by the engine, not asked by the agent, and not marked as a permission by the core: each as its screen was
  // recorded (engines/*/__fixtures__).
  it.each<[string, string[]]>([
    ['Allow the fake MCP server to run tool "publish"?', ['Allow', 'Allow for this session', 'Always allow', 'Cancel']],
    ['Approve deploying the reviewed release?', ['Verify and approve (y)', 'Cancel this request (c)']],
    ['Claude wants to exit plan mode', ['Yes, and switch to default (ask each time)', 'No']],
    ['Claude wants these permissions', ['Allow for this session', 'Deny, and tell Claude what to do differently']],
    ['Claude proposes a goal', ['Set this goal']],
    ['Your Claude Code trial has ended.', ['Add funds to continue with usage credits']],
    ['What do you want to do?', ['Stop and wait for limit to reset', 'Wait here, then continue automatically at 3pm', 'Upgrade your plan']],
    ['Resuming it will use about 13% of your 5-hour usage limit.', ['Resume', 'Start a new conversation']],
    ['Make auto mode your default permission mode?', ['Yes, set auto mode as my default permission mode', 'No, keep current mode']],
  ])('is never one to what an engine asks for itself: %s', (q, options) => {
    for (const said of [...options, 'Go ahead.']) expect(answerTo(asks(options, {}, q), said)).toEqual(KEYBOARD)
  })

  it('is none where one answer would not do, or its question cannot be read', () => {
    const one = claude(['Red']).questions[0]
    expect(answerTo({ requestId: 'r1', permission: false, questions: [one, one] }, 'Red')).toEqual({ reason: 'It asks several things at once on its screen. That is answered at the keyboard.' })
    // Claude Code asks which of a folder's servers to trust as one that takes several.
    expect(answerTo(asks(['a', 'b', 'None of the above'], { multi: true, canText: true }), 'a')).toEqual(KEYBOARD)
    for (const question of [undefined, null, 'x', {}, { key: '', q: 'x', options: ['a'], canText: true }, { key: 'x', q: 7, options: ['a'], canText: true },
      { key: 'x', q: 'x', options: 'a', canText: true }, { key: 'x', q: 'x', options: ['a', ''], canText: true }]) {
      expect(answerTo({ requestId: 'r1', permission: false, questions: [question] }, 'a')).toEqual(KEYBOARD)
    }
    expect(answerTo({ requestId: 'r1', permission: false, questions: [] }, 'a')).toEqual(KEYBOARD)
  })
})

describe('what is open on their screens', () => {
  it('is each agent\'s newest, until that very one is closed', () => {
    const open = new OpenQuestions()
    expect(open.of('a')).toBeUndefined()
    open.asked('a', { ...claude(['Red']), requestId: 'one' })
    open.asked('a', { ...claude(['Red']), requestId: 'two' })
    // The close of the one before it may come late.
    open.closed('a', 'one')
    expect(open.of('a')?.requestId).toBe('two')
    open.closed('b', 'two')
    open.closed('a', 'two')
    expect(open.of('a')).toBeUndefined()
  })

  it('tells once that one is over, and not where a newer one stands there', () => {
    const over = vi.fn(), open = new OpenQuestions(over)
    open.asked('a', { ...claude(['Red']), requestId: 'one' })
    open.asked('a', { ...claude(['Red']), requestId: 'two' })
    open.closed('a', 'one')
    expect(over).not.toHaveBeenCalled()
    for (let i = 0; i < 2; i++) open.closed('a', 'two')
    expect(over.mock.calls).toEqual([['a']])
  })

  it('is waited for where nothing is known yet, a few seconds and no more', async () => {
    vi.useFakeTimers()
    const open = new OpenQuestions()
    const [first, second, other] = [open.soon('a'), open.soon('a'), open.soon('b')]
    await vi.advanceTimersByTimeAsync(1_000)
    open.asked('a', claude(['Red']))
    expect([await first, await second].map((question) => question?.requestId)).toEqual(['r1', 'r1'])
    expect((await open.soon('a'))?.requestId).toBe('r1')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await other).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })

  it('is bounded: the agent heard of longest ago goes first', () => {
    const open = new OpenQuestions()
    for (let n = 0; n < 256; n++) open.asked(`a${n}`, claude(['Red']))
    open.asked('a0', claude(['Red']))
    open.asked('new', claude(['Red']))
    expect([open.of('a0'), open.of('a1'), open.of('a2'), open.of('new')].map(Boolean)).toEqual([true, false, true, true])
  })
})
