import { describe, expect, it, vi } from 'vitest'

import { redact } from '../chief/listen/redact.js'
import { KEYS } from '../chief/listen/testing/keys.js'
import { ON_SCREEN_MAX, type OpenQuestion } from './chiefQuestion.js'
import { createChiefSend, REASONS, SEND_MS, type ChiefSendDeps, type Sent } from './chiefSend.js'

function setup(over: Partial<ChiefSendDeps> = {}) {
  const logged: string[] = []
  const deps = {
    refresh: vi.fn(async () => {}),
    outside: vi.fn<ChiefSendDeps['outside']>(() => undefined),
    question: vi.fn<ChiefSendDeps['question']>(() => undefined),
    asked: vi.fn<ChiefSendDeps['asked']>(async () => undefined),
    answer: vi.fn<ChiefSendDeps['answer']>(async () => ({ ok: true, held: false })),
    pane: vi.fn<ChiefSendDeps['pane']>(() => undefined),
    elsewhere: vi.fn<ChiefSendDeps['elsewhere']>(async () => ({ ok: true, held: false })),
    follow: vi.fn<ChiefSendDeps['follow']>(() => 'h1'),
    ended: vi.fn<ChiefSendDeps['ended']>(),
    taken: vi.fn(),
    log: (line: string) => { logged.push(line.replace(/ · \d+ms$/, ' · ms')) },
    ...over,
  }
  return { deps, logged, send: createChiefSend(deps) }
}
const TO = { agentId: 'a1', text: 'Open it to everyone.' }

describe('what became of words Chief sends', () => {
  it('goes by where the agent is, read afresh, and by one way alone', async () => {
    const order: string[] = []
    const { deps, send } = setup({ refresh: async () => { order.push('refresh') }, outside: () => { order.push('outside'); return undefined },
      pane: async () => { order.push('pane'); return { end: 'reached' } } })
    expect(await send(TO)).toEqual({ ok: true, held: false })
    expect(order).toEqual(['refresh', 'outside', 'pane'])
    expect(deps.elsewhere).not.toHaveBeenCalled()

    const app = setup({ outside: vi.fn(() => ({ ok: true as const })) })
    await app.send(TO)
    expect(app.deps.outside).toHaveBeenCalledWith('a1', TO.text, expect.any(Function))
    expect(app.deps.pane).not.toHaveBeenCalled()

    const far = setup()
    await far.send({ ...TO, machine: 'm2' })
    expect(far.deps.elsewhere).toHaveBeenCalledWith({ ...TO, machine: 'm2' })
  })

  it('Chief\'s own go only while that agent rests: its way is told so, and what asks on its screen is never answered by them', async () => {
    const OWN = { ...TO, rests: true as const }, near = setup({ pane: vi.fn(async () => ({ end: 'reached' as const })) }), far = setup()
    expect(await near.send(OWN)).toEqual({ ok: true, held: false })
    expect(near.deps.pane).toHaveBeenCalledWith('a1', TO.text, true)
    await far.send({ ...OWN, machine: 'm2' })
    expect(far.deps.elsewhere).toHaveBeenCalledWith({ ...OWN, machine: 'm2' })
    const app = setup({ outside: vi.fn(() => ({ ok: false as const, message: REASONS.busy })) })
    expect(await app.send(OWN)).toEqual({ ok: false, reason: REASONS.busy })
    expect(app.deps.outside).toHaveBeenCalledWith('a1', TO.text, expect.any(Function), true)
    const open = { requestId: 'q1', questions: [{ question: 'Open it?', options: [{ label: 'Open it to everyone.' }, { label: 'No' }] }] } as unknown as OpenQuestion
    for (const over of [{ question: () => open }, { pane: async () => ({ end: 'refused' as const, reason: 'question_open' }), asked: async () => open }]) {
      const { deps, send } = setup(over)
      expect(await send(OWN)).toEqual({ ok: false, reason: REASONS.question })
      expect(deps.answer).not.toHaveBeenCalled()
    }
    for (const reason of ['not_resting', 'cancelled']) expect(await setup({ pane: async () => ({ end: 'refused', reason }) }).send(OWN)).toEqual({ ok: false, reason: REASONS.busy })
  })

  it.each<[string, Partial<ChiefSendDeps>, Sent]>([
    ['taken in a pane', { pane: async () => ({ end: 'reached' }) }, { ok: true, held: false }],
    ['held by the core', { pane: async () => ({ end: 'queued' }) }, { ok: true, held: true, id: 'h1' }],
    ['never answered', { pane: async () => ({ end: 'unknown' }) }, { ok: false, reason: REASONS.unknown, unknown: true, id: 'h1' }],
    ['behind a question', { pane: async () => ({ end: 'refused', reason: 'question_open' }) }, { ok: false, reason: REASONS.question }],
    ['behind a question of a session it resumes', { pane: async () => ({ end: 'refused', reason: 'resume_open' }) }, { ok: false, reason: REASONS.question }],
    ['behind a permission', { pane: async () => ({ end: 'refused', reason: 'permission_open' }) }, { ok: false, reason: REASONS.permission }],
    ['behind a menu', { pane: async () => ({ end: 'refused', reason: 'menu_open' }) }, { ok: false, reason: REASONS.screen }],
    ['behind a draft', { pane: async () => ({ end: 'refused', reason: 'draft_open' }) }, { ok: false, reason: REASONS.draft }],
    ['typed, its Enter withheld', { pane: async () => ({ end: 'refused', reason: 'enter_withheld' }) }, { ok: false, reason: REASONS.draft }],
    ['behind words left in its box', { pane: async () => ({ end: 'refused', reason: 'left_in_box_unreadable' }) }, { ok: false, reason: REASONS.draft }],
    ['on a screen nobody could read', { pane: async () => ({ end: 'refused', reason: 'screen_unreadable' }) }, { ok: false, reason: REASONS.refused }],
    ['to an agent that is gone', { pane: async () => ({ end: 'refused', reason: 'agent_gone' }) }, { ok: false, reason: REASONS.gone }],
    ['to one whose engine went', { pane: async () => ({ end: 'refused', reason: 'runtime_gone_pre_paste' }) }, { ok: false, reason: REASONS.gone }],
    ['to one that was stopped', { pane: async () => ({ end: 'refused', reason: 'stopped' }) }, { ok: false, reason: REASONS.gone }],
    ['past what waits for it', { pane: async () => ({ end: 'refused', reason: 'queue_full' }) }, { ok: false, reason: REASONS.full }],
    ['refused for no reason given', { pane: async () => ({ end: 'refused' }) }, { ok: false, reason: REASONS.refused }],
    ['taken in another app', { outside: () => ({ ok: true }) }, { ok: true, held: false }],
    ['held for another app\'s turn to end', { outside: async () => ({ ok: true, queued: true }) }, { ok: true, held: true, id: 'h1' }],
    ['refused by another app, in its words', { outside: async () => ({ ok: false, message: 'Type in Orca for chats.', reason: 'x' }) }, { ok: false, reason: 'Type in Orca for chats.' }],
    ['refused by it with a reason alone', { outside: () => ({ ok: false, reason: 'it runs outside Harness' }) }, { ok: false, reason: 'it runs outside Harness' }],
    ['refused by it with no word', { outside: () => ({ ok: false }) }, { ok: false, reason: REASONS.refused }],
    ['refused far away', { elsewhere: async () => ({ ok: false, reason: 'studio is off.' }) }, { ok: false, reason: 'studio is off.' }],
  ])('%s', async (_name, over, want) => {
    const { deps, logged, send } = setup(over)
    expect(await send(TO)).toEqual(want)
    // The green light, and Live's order, only for words an agent took.
    expect(vi.mocked(deps.taken).mock.calls).toEqual(want.ok && !want.held ? [[TO]] : [])
    // By a fixed word, never what an app or a computer said of itself.
    const why = want.ok ? '' : Object.entries(REASONS).find(([, reason]) => reason === want.reason)?.[0] ?? 'other'
    expect(logged).toEqual([`[chief] send · ${want.ok ? (want.held ? 'held' : 'taken') : `refused · ${why}`} · ms`])
  })
})

describe('words that are not there yet', () => {
  const follow = () => vi.fn<ChiefSendDeps['follow']>(() => 'h1')

  it('are followed to their end from when they were sent, wherever the agent is, and told by the id in the answer', async () => {
    const far = follow(), before = Date.now()
    expect(await setup({ follow: far, elsewhere: async () => ({ ok: true, held: true }) }).send({ ...TO, machine: 'm2' })).toEqual({ ok: true, held: true, id: 'h1' })
    expect(far.mock.calls).toEqual([[{ ...TO, machine: 'm2' }, { at: expect.any(Number), said: 'held' }]])
    expect(far.mock.calls[0]![1].at).toBeGreaterThanOrEqual(before)
    const nobody = follow()
    await setup({ follow: nobody, pane: async () => ({ end: 'unknown' }) }).send(TO)
    expect(nobody.mock.calls[0]![1]).toMatchObject({ said: 'unknown' })
  })

  it('in an app outside Harness have their end from that app', async () => {
    const app = follow(), ended = vi.fn<ChiefSendDeps['ended']>()
    let tell!: Parameters<ChiefSendDeps['outside']>[2]
    await setup({ follow: app, ended, outside: (_agentId, _text, told) => { tell = told; tell({ ok: false, reason: 'too soon to be ours' }); return { ok: true, queued: true } } }).send(TO)
    expect(app.mock.calls).toEqual([[TO, { at: expect.any(Number), said: 'held', isOutside: true }]])
    tell({ ok: true })
    expect(ended.mock.calls).toEqual([['h1', { ok: true }]])
  })

  it('in the box of an agent at work count as taken, and are followed all the same: an end to its turn loses them', async () => {
    const mid = follow(), taken = follow()
    expect(await setup({ follow: mid, pane: async () => ({ end: 'reached', reason: 'typed_mid_turn' }) }).send(TO)).toEqual({ ok: true, held: false })
    expect(mid.mock.calls).toEqual([[TO, { at: expect.any(Number), said: 'taken' }]])
    await setup({ follow: taken, pane: async () => ({ end: 'reached' }) }).send(TO)
    expect(taken).not.toHaveBeenCalled()
  })

  it('are none when they answered a question on its screen: no conversation shows that', async () => {
    const asks: OpenQuestion = { requestId: 'q', permission: false, questions: [{ key: 'Tea?', q: 'Tea?', options: ['Yes', 'No'], multi: false, canText: true }] }
    for (const over of [{ question: () => asks }, { pane: async () => ({ end: 'refused' as const, reason: 'question_open' }), asked: async () => asks }]) {
      const answered = follow()
      expect(await setup({ ...over, follow: answered, answer: async () => ({ ok: false, reason: REASONS.unknown }) }).send({ ...TO, text: 'Yes' })).toEqual({ ok: false, reason: REASONS.unknown, unknown: true })
      expect(answered).not.toHaveBeenCalled()
    }
  })
})

describe('a delivery that nobody answers', () => {
  it('is over while the light still thinks: it may have arrived', async () => {
    vi.useFakeTimers()
    const { deps, logged, send } = setup({ elsewhere: () => new Promise(() => {}) })
    const sent = send(TO)
    let answer: Sent | undefined
    void sent.then((one) => { answer = one })
    // The words to hear and the answer to say have to fit in the Pro's minute with it.
    await vi.advanceTimersByTimeAsync(SEND_MS - 1)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toEqual({ ok: false, reason: REASONS.unknown, unknown: true, id: 'h1' })
    expect(SEND_MS).toBeLessThanOrEqual(45_000)
    expect(deps.taken).not.toHaveBeenCalled()
    expect(logged).toEqual(['[chief] send · refused · unknown · ms'])
    // One that is answered leaves no timer behind.
    await setup().send(TO)
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  })
})

describe('an agent with a question open on its screen', () => {
  const question = { requestId: 'q', permission: false, questions: [{ key: 'Tea?', q: 'Tea?', options: ['Yes', 'No'], multi: false, canText: true }] }
  const asks = (more: Partial<OpenQuestion> = {}, over: Partial<ChiefSendDeps> = {}) =>
    setup({ question: () => ({ ...question, ...more }), pane: vi.fn(async () => ({ end: 'reached' as const })), ...over })

  it('is answered, and not typed into beside it', async () => {
    const { deps, send } = asks()
    expect(await send({ agentId: 'a1', text: 'yes' })).toEqual({ ok: true, held: false })
    expect(deps.answer).toHaveBeenCalledWith('a1', expect.objectContaining({ requestId: 'q', answers: { 'Tea?': 'Yes' }, allowPermissions: false }))
    expect(deps.pane).not.toHaveBeenCalled()
    expect(deps.taken).toHaveBeenCalledWith({ agentId: 'a1', text: 'yes' })
    const refused = asks({}, { answer: async () => ({ ok: false, reason: 'Answer it on the computer.' }) })
    expect(await refused.send(TO)).toEqual({ ok: false, reason: 'Answer it on the computer.' })
    expect(refused.deps.pane).not.toHaveBeenCalled()
  })

  // What it asks may change between Chief's look and the pick.
  describe('and an answer to a question', () => {
    const full = { agentId: 'a1', text: 'Yes\n\nThat is my answer to "Milk?"', decision: 'd1-abc' }
    it.each([
      ['by its id', { id: 'q', text: 'Tea, please?', option: 'Yes' }],
      ['by its words, as the conversation has another id', { id: 'toolu_1', text: ' Tea?\n', option: 'Yes' }],
    ])('is picked where it is that very one, %s', async (_name, it) => {
      const { deps, send } = asks()
      expect(await send({ ...full, question: it })).toEqual({ ok: true, held: false })
      expect(deps.answer).toHaveBeenCalledWith('a1', expect.objectContaining({ answers: { 'Tea?': 'Yes' }, selectedLabels: { 'Tea?': ['Yes'] } }))
    })
    it('is typed whole into that one where it is more than a choice', async () => {
      const { deps, send } = asks()
      await send({ ...full, question: { id: 'q', text: 'Tea?' } })
      expect(deps.answer).toHaveBeenCalledWith('a1', expect.objectContaining({ freeTextKeys: ['Tea?'] }))
    })
    it.each([
      ['to another', { id: 'q0', text: 'Milk?', option: 'Yes' }],
      ['that was on no screen', undefined],
    ])('%s is neither picked nor typed there', async (_name, it) => {
      for (const over of [{}, { question: () => undefined, asked: async () => question, pane: vi.fn(async () => ({ end: 'refused' as const, reason: 'question_open' })) }]) {
        const { deps, send } = asks({}, over)
        expect(await send({ ...full, ...(it && { question: it }) })).toEqual({ ok: false, reason: REASONS.question })
        expect(deps.answer).not.toHaveBeenCalled()
      }
      // An agent that works on beside its question reads it as words, which say what they answer.
      const beside = asks({ queued: true })
      expect(await beside.send({ ...full, ...(it && { question: it }) })).toEqual({ ok: true, held: false })
      expect([vi.mocked(beside.deps.answer).mock.calls, vi.mocked(beside.deps.pane).mock.calls]).toEqual([[], [['a1', full.text]]])
    })
    it('says that it is answered at the keyboard, where it is', async () => {
      const several = asks({ questions: [...question.questions, ...question.questions] })
      expect(await several.send(full)).toEqual({ ok: false, reason: 'It asks several things at once on its screen. That is answered at the keyboard.' })
    })
    it('is not picked in one of the same words that has no such choice', async () => {
      const { deps, send } = asks()
      expect(await send({ ...full, question: { id: 'toolu_1', text: 'Tea?', option: 'Only green' } })).toEqual({ ok: false, reason: REASONS.question })
      expect(deps.answer).not.toHaveBeenCalled()
    })
    it('is picked in one with a key in it, that Chief read without', async () => {
      const q = `Use ${KEYS[0]![1]}?`, withKey = asks({ questions: [{ ...question.questions[0]!, q }] })
      expect(await withKey.send({ ...full, question: { id: 'toolu_1', text: redact(q), option: 'Yes' } })).toEqual({ ok: true, held: false })
    })
    it('is picked in a long one that was sent cut', async () => {
      const q = `Tea? ${'and so on '.repeat(150)}`, long = asks({ questions: [{ ...question.questions[0]!, q }] })
      expect(await long.send({ ...full, question: { id: 'toolu_1', text: q.slice(0, ON_SCREEN_MAX), option: 'Yes' } })).toEqual({ ok: true, held: false })
      expect(await long.send({ ...full, question: { id: 'toolu_1', text: 'Tea?', option: 'Yes' } })).toEqual({ ok: false, reason: REASONS.question })
    })
    it('never goes as the choice alone once the question is gone', async () => {
      const { deps, send } = asks({}, { answer: async () => undefined })
      await send({ ...full, question: { id: 'q', text: 'Tea?', option: 'Yes' } })
      expect(deps.pane).toHaveBeenCalledWith('a1', full.text)
    })
  })

  it('that was answered elsewhere meanwhile gets the words as words', async () => {
    const { deps, send } = asks({}, { answer: async () => undefined })
    expect(await send(TO)).toEqual({ ok: true, held: false })
    expect(deps.pane).toHaveBeenCalledWith('a1', TO.text)
  })

  it('that takes no such answer is not typed into, but where it works on beside the question', async () => {
    const only = { questions: [{ key: 'Tea?', q: 'Tea?', options: ['Yes', 'None of the above'], multi: false }] }
    const { deps, send } = asks(only)
    expect(await send(TO)).toEqual({ ok: false, reason: 'It takes only one of its own answers on its screen: Yes, None of the above.' })
    expect([vi.mocked(deps.answer).mock.calls, vi.mocked(deps.pane).mock.calls]).toEqual([[], []])
    const queued = asks({ ...only, queued: true })
    expect(await queued.send(TO)).toEqual({ ok: true, held: false })
    expect(queued.deps.pane).toHaveBeenCalledWith('a1', TO.text)
  })

  it.each<[string, Partial<ChiefSendDeps>]>([
    ['in a pane here', { pane: vi.fn(async () => ({ end: 'refused' as const, reason: 'question_open' })) }],
    ['on another computer', { elsewhere: async () => ({ ok: false, reason: REASONS.question }) }],
  ])('%s, that the devices have not heard of yet, is waited for a moment and answered', async (_name, over) => {
    // Chief reads it in the conversation about a second before they do on its screen.
    const { deps, send } = setup({ ...over, asked: vi.fn(async () => question) })
    expect(await send({ agentId: 'a1', text: 'yes' })).toEqual({ ok: true, held: false })
    expect(deps.asked).toHaveBeenCalledWith('a1')
    expect(deps.answer).toHaveBeenCalledWith('a1', expect.objectContaining({ answers: { 'Tea?': 'Yes' } }))
    const permit = setup({ ...over, asked: async () => ({ ...question, permission: true }) })
    expect(await permit.send(TO)).toEqual({ ok: false, reason: REASONS.permission })
    // Gone again before it was answered, or never heard of: what its screen said stands.
    for (const never of [{ asked: async () => question, answer: async () => undefined }, { asked: async () => undefined }]) {
      expect(await setup({ ...over, ...never }).send(TO)).toEqual({ ok: false, reason: REASONS.question })
    }
    expect(permit.deps.answer).not.toHaveBeenCalled()
  })

  it('that was known and is none any more is not waited for', async () => {
    const { deps, send } = asks({}, { answer: async () => undefined, pane: async () => ({ end: 'refused', reason: 'question_open' }) })
    expect(await send(TO)).toEqual({ ok: false, reason: REASONS.question })
    expect(deps.asked).not.toHaveBeenCalled()
  })

  it('is never answered when it asks for permission: its own screen refuses the words', async () => {
    const { deps, send } = asks({ permission: true }, { pane: async () => ({ end: 'refused', reason: 'permission_open' }) })
    expect(await send({ agentId: 'a1', text: 'Yes' })).toEqual({ ok: false, reason: REASONS.permission })
    expect(deps.answer).not.toHaveBeenCalled()
  })
})
