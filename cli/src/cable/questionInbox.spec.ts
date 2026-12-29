import { describe, expect, it, vi } from 'vitest'
import { CABLE_MAX_PAYLOAD } from './cableFrame.js'
import { QuestionInbox, SHOWN_ONLY_PREFIX, type AnswerReceipt, type ReviewedAnswer } from './questionInbox.js'

const question = () => [{ key: 'scope', q: 'Which scope?', options: ['This file', 'Whole project'], multi: false }]
const summaryOnly = (q: string) => [{ key: '', q, options: [], multi: false }]
function read(inbox: QuestionInbox, id = 'a') {
  const state = inbox.read(id)
  expect(state.ok).toBe(true)
  if (!state.ok) throw new Error(state.error)
  return state
}
// #6367: an update waits for a spoken answer nobody has submitted yet.
describe('the spoken answer that waits', () => {
  const spoken = () => [{ ...question()[0], canText: true }]
  function inboxWith() {
    const changed = vi.fn(), inbox = new QuestionInbox(changed)
    inbox.set('a', 'qa', spoken())
    const { token } = read(inbox), draft = inbox.draft({ agentId: 'a', token, index: 0 }, 'Only the parser.')
    if (!draft.ok) throw new Error(draft.error)
    return { inbox, changed, token, draftId: draft.draftId }
  }
  it('counts from its recording, and goes with its question', () => {
    const { inbox, changed } = inboxWith()
    expect(inbox.waitingSince()).toBeGreaterThan(0)
    changed.mockClear()
    inbox.close('a', 'qa')
    expect(changed).toHaveBeenCalled()
    expect(inbox.waitingSince()).toBeUndefined()
  })
  it('goes when another question takes its place', () => {
    const { inbox } = inboxWith()
    inbox.set('a', 'qb', spoken())
    expect(inbox.waitingSince()).toBeUndefined()
  })
  it('counts again when its send was refused before anything was handed on', async () => {
    const { inbox, token, draftId } = inboxWith()
    expect(await inbox.submit('a', token, [0], async () => ({ ok: false, error: 'Offline.', unsent: true }), [draftId])).toMatchObject({ ok: false })
    expect(inbox.waitingSince()).toBeGreaterThan(0)
    expect(await inbox.submit('a', token, [0], async () => ({ ok: true }), [draftId])).toEqual({ ok: true })
    expect(inbox.waitingSince()).toBeUndefined()
  })
  it('an answer picked and not spoken never counts', async () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'qa', spoken())
    expect(inbox.waitingSince()).toBeUndefined()
    const sent = inbox.submit('a', read(inbox).token, [1], async () => ({ ok: true }))
    expect(inbox.waitingSince()).toBeUndefined()
    await sent
  })
})
describe('QuestionInbox', () => {
  it('retains separate agents and immutable contents without resetting on reannounce', () => {
    const inbox = new QuestionInbox(), source = question()
    inbox.set('a', 'qa', source)
    const a = read(inbox)
    source[0].options[0] = 'changed'
    inbox.set('b', 'qb', question())
    inbox.set('a', 'qa', question())
    expect(read(inbox).token).toBe(a.token)
    expect(read(inbox).questions[0].options[0]).toBe('This file')
    expect(read(inbox, 'b').token).not.toBe(a.token)
    inbox.close('a', 'old')
    expect(read(inbox).token).toBe(a.token)
    inbox.close('a', 'qa')
    expect(inbox.read('a').ok).toBe(false)
  })
  it('refuses replaced tokens, invalid masks and missing choices without input', async () => {
    const inbox = new QuestionInbox(), send = vi.fn(async () => ({ ok: true as const }))
    inbox.set('a', 'q', question()); const old = read(inbox)
    const changed = question(); changed[0].options[1] = 'Everything'
    inbox.set('a', 'q', changed); const current = read(inbox)
    expect(current.token).not.toBe(old.token)
    for (const [token, masks] of [[old.token, [1]], [current.token, []], [current.token, [0]],
      [current.token, [3]], [current.token, [4]], [current.token, [1.2]]] as const) {
      expect((await inbox.submit('a', token, masks, send)).ok).toBe(false)
    }
    expect(send).not.toHaveBeenCalled()
  })
  it('delivers the exact reviewed labels once, including commas, and retains the receipt', async () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'q', [{ key: 'pick', q: 'Pick formats', options: ['CSV, UTF-8', 'JSON', 'XML'], multi: true }])
    const send = vi.fn(async (_answer: ReviewedAnswer) => ({ ok: true as const })), token = read(inbox).token
    const one = inbox.submit('a', token, [3], send), duplicate = inbox.submit('a', token, [4], send)
    expect(duplicate).toBe(one)
    expect(await one).toEqual({ ok: true })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toMatchObject({ requestId: 'q', selections: { pick: ['CSV, UTF-8', 'JSON'] } })
    expect(read(inbox).submitted).toBe(true)
    await inbox.submit('a', token, [1], send)
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('does not retry uncertain input or send after a question closes while queued', async () => {
    const inbox = new QuestionInbox(), send = vi.fn(async () => { throw new Error('lost receipt') })
    inbox.set('a', 'q', question()); let token = read(inbox).token
    const first = await inbox.submit('a', token, [1], send)
    expect(first.ok).toBe(false)
    expect(await inbox.submit('a', token, [1], send)).toEqual(first)
    expect(send).toHaveBeenCalledTimes(1)
    inbox.set('a', 'q2', question()); token = read(inbox).token
    const queued = inbox.submit('a', token, [1], send)
    inbox.close('a', 'q2')
    expect((await queued).ok).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
  })
  // #5598: refused before anything was sent (its machine could not be reached), the answer was kept as the receipt, and
  // the dial could not answer that question again once the machine was back. One refused after sending is kept.
  it('a refusal before sending is no answer, and is answered again; one after sending is kept', async () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'q', question()); const { token } = read(inbox)
    const unavailable = 'That machine is unavailable. Check its connection.'
    const send = vi.fn(async (_answer: ReviewedAnswer): Promise<AnswerReceipt> =>
      ({ ok: false, error: unavailable, unsent: true }))
    // The dial is told the refusal in its words alone.
    expect(await inbox.submit('a', token, [1], send)).toEqual({ ok: false, error: unavailable })
    expect(read(inbox).submitted).toBe(false)
    send.mockResolvedValueOnce({ ok: true, pending: true })
    expect(await inbox.submit('a', token, [2], send)).toEqual({ ok: true, pending: true })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0]).toMatchObject({ selections: { scope: ['Whole project'] } })
    expect(read(inbox).submitted).toBe(true)
    // After sending: the agent had it and said no, so it is kept and never sent again.
    inbox.set('b', 'q', question()); const b = read(inbox, 'b').token
    const after = vi.fn(async (): Promise<AnswerReceipt> =>
      ({ ok: false, error: 'Could not confirm the answer. Check the terminal.' }))
    const first = await inbox.submit('b', b, [1], after)
    expect(await inbox.submit('b', b, [1], after)).toEqual(first)
    expect(after).toHaveBeenCalledTimes(1)
  })
  it('bounds the pending set', () => {
    const inbox = new QuestionInbox()
    for (let i = 0; i < 65; i++) inbox.set(`agent-${i}`, 'q', question())
    expect(inbox.read('agent-0').ok).toBe(false)
    expect(inbox.read('agent-64').ok).toBe(true)
  })
  it('keeps the questions each agent asked last as they came, but none over a frame', () => {
    const inbox = new QuestionInbox(), source = question()
    inbox.set('a', 'qa', source)
    source[0].options[0] = 'changed'
    expect(inbox.asked('a', 'qa')).toEqual(question())
    expect(inbox.asked('a', 'old')).toBeUndefined()
    // The dial never read one over a frame, so no answer is in its words: 64 agents' worth were held for nothing.
    inbox.set('a', 'qb', [{ ...question()[0], options: ['x'.repeat(CABLE_MAX_PAYLOAD)] }])
    expect(inbox.asked('a', 'qb')).toBeUndefined()
    expect(() => inbox.set('a', 'qd', [{ ...question()[0], size: BigInt(1) }])).not.toThrow()
    expect(inbox.asked('a', 'qd')).toBeUndefined()
    inbox.set('a', 'qc', question())
    inbox.close('a', 'qc')
    expect(inbox.asked('a', 'qc')).toBeUndefined()
  })
  it('asks each question once until the dial loses it, and a drawer that carries one holds it as asked', () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'qa', question()); inbox.set('b', 'qb', question()); inbox.set('c', 'qc', question())
    expect(inbox.ask('a', 'qa')).toBe(true)
    expect(inbox.ask('a', 'qa')).toBe(false)
    expect(inbox.ask('a', 'old')).toBe(false)
    // A drawer naming b's question as a row puts it on the dial, asked or not; a's, which it does not name, is gone.
    inbox.forget(new Set(['b']))
    expect(inbox.ask('b', 'qb')).toBe(false)
    expect(inbox.ask('a', 'qa')).toBe(true)
    expect(inbox.ask('c', 'qc')).toBe(true)
    inbox.forget()
    expect(['a', 'b', 'c'].map((id) => inbox.ask(id, `q${id}`))).toEqual([true, true, true])
  })
  const notice = [{ key: 'notice', q: 'Tests pass.', options: ['In Terminal'] }]
  it('a held question is read, never asked, though the dial loses its questions', () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'shown:n1', notice, true)
    const state = read(inbox)
    expect(state.id).toBe('shown:n1')
    expect(state.questions[0].q).toBe('Tests pass.')
    expect(inbox.ask('a', 'shown:n1')).toBe(false)
    inbox.forget()
    inbox.forget(new Set())
    expect(inbox.ask('a', 'shown:n1')).toBe(false)
    inbox.set('a', 'shown:n1', notice)
    expect(inbox.ask('a', 'shown:n1')).toBe(false)
    const shown = [expect.objectContaining({ q: 'Tests pass.' })]
    expect(inbox.open()).toEqual([{ agentId: 'a', id: 'shown:n1', questions: shown, original: shown, held: true }])
  })
  it('a later question of the agent replaces a held one and is asked; a close under the held id removes it', () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'shown:n1', notice, true)
    inbox.set('a', 'q2', question())
    expect(inbox.ask('a', 'q2')).toBe(true)
    expect(inbox.open()[0]).not.toHaveProperty('held')
    const fresh = new QuestionInbox()
    fresh.set('a', 'shown:n1', notice, true)
    expect(fresh.close('a', 'shown:n1')).toBe(true)
    expect(fresh.read('a').ok).toBe(false)
  })
  it('remembers what the dial was told, by a ring or a drawer row, until the dial loses everything', () => {
    const inbox = new QuestionInbox()
    for (const agent of ['a', 'b', 'c']) inbox.set(agent, `q${agent}`, question())
    expect(inbox.told('a', 'qa')).toBe(false)
    expect(inbox.refile('a', 'qa')).toBe(false)   // never told: it is rung, not filed
    expect(inbox.ask('a', 'qa')).toBe(true)       // a ring tells it
    expect(inbox.told('a', 'qa')).toBe(true)
    expect(inbox.told('a', 'old')).toBe(false)    // not the open one
    expect(inbox.refile('a', 'qa')).toBe(false)   // the dial holds it
    inbox.forget(new Set(['b']))                  // a drawer that carries b's row and not a's
    expect(inbox.told('b', 'qb')).toBe(true)      // shown as a row: told, with no ring
    expect(inbox.refile('b', 'qb')).toBe(false)   // and the dial holds it
    expect(inbox.told('a', 'qa')).toBe(true)      // a replace never clears it
    expect(inbox.told('c', 'qc')).toBe(false)
    expect(inbox.refile('a', 'old')).toBe(false)
    expect(inbox.refile('a', 'qa')).toBe(true)    // back on the dial as a row
    expect(inbox.refile('a', 'qa')).toBe(false)
    expect(inbox.ask('a', 'qa')).toBe(false)
    inbox.forget()                                // a greeting: its RAM is gone
    expect(['a', 'b', 'c'].map((agent) => inbox.told(agent, `q${agent}`))).toEqual([false, false, false])
    expect(['a', 'b', 'c'].map((agent) => inbox.ask(agent, `q${agent}`))).toEqual([true, true, true])
    inbox.set('a', 'qa2', question())             // a new question id: a new entry, neither mark
    expect(inbox.told('a', 'qa2')).toBe(false)
    expect(inbox.ask('a', 'qa2')).toBe(true)
  })
  it('a held question was told, as it rang before: it goes back on the dial as a row, never as a ring', () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'shown:n1', notice, true)
    expect(inbox.told('a', 'shown:n1')).toBe(true)
    expect(inbox.ask('a', 'shown:n1')).toBe(false)
    expect(inbox.refile('a', 'shown:n1')).toBe(true)
  })
})

describe('rehold', () => {
  const notice = [{ key: 'notice', q: 'Tests pass.', options: ['In Terminal'] }]
  it('holds a question the dial was told, once, as a row it holds: never asked again, though the dial loses it', () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'shown:n1', notice)
    expect(inbox.ask('a', 'shown:n1')).toBe(true)
    expect(inbox.rehold('a', 'shown:n1')).toBe(true)
    expect(inbox.held('a', 'shown:n1')).toBe(true)
    expect(inbox.told('a', 'shown:n1')).toBe(true)
    expect(inbox.refile('a', 'shown:n1')).toBe(false)   // asked: the drawer that follows carries it
    expect(inbox.rehold('a', 'shown:n1')).toBe(false)
    inbox.forget()
    expect(inbox.ask('a', 'shown:n1')).toBe(false)
  })
  it('holds nothing the dial was never told, another id, nor a question already held', () => {
    const inbox = new QuestionInbox()
    expect(inbox.rehold('a', 'shown:n1')).toBe(false)   // no entry
    inbox.set('a', 'shown:n1', notice)
    expect(inbox.rehold('a', 'shown:n1')).toBe(false)   // never told: it is rung
    expect(inbox.held('a', 'shown:n1')).toBe(false)
    expect(inbox.ask('a', 'shown:n1')).toBe(true)
    expect(inbox.rehold('a', 'shown:n2')).toBe(false)   // not the open one
    expect(inbox.held('a', 'shown:n1')).toBe(false)
    inbox.set('b', 'shown:n3', notice, true)            // restored: held from the start
    expect(inbox.rehold('b', 'shown:n3')).toBe(false)
  })
})

describe('a question the dial cannot answer', () => {
  const one = question()[0]

  it('is kept as its summary, whatever made the inbox refuse it', () => {
    const refused: Array<[string, unknown, string]> = [
      ['five questions', Array.from({ length: 5 }, (_, i) => ({ ...one, key: `k${i}` })), 'Which scope?'],
      ['seven options', [{ ...one, options: ['1', '2', '3', '4', '5', '6', '7'] }], 'Which scope?'],
      ['no options', [{ ...one, options: [] }], 'Which scope?'],
      ['a duplicate key', [one, one], 'Which scope?'],
      ['over 6500 bytes', [{ ...one, q: `Approve  this\n\nplan? ${'x'.repeat(7000)}` }], `Approve this plan? ${'x'.repeat(220)}`],
      ['a BigInt beside its words', [{ ...one, options: [], size: BigInt(1) }], 'Which scope?'],
      ['a BigInt for text', [{ ...one, q: BigInt(7), options: [] }], 'Needs your answer'],
      ['no words', [{ ...one, q: ' \n ', options: [] }], 'Needs your answer'],
      ['no text', [{ key: 'k' }], 'Needs your answer'],
      ['a number for text', [{ ...one, q: 7, options: [] }], 'Needs your answer'],
      ['an empty list', [], 'Needs your answer'],
      ['not a list', 'approve?', 'Needs your answer'],
      ['a null question', [null], 'Needs your answer'],
    ]
    for (const [why, raw, words] of refused) {
      const inbox = new QuestionInbox()
      inbox.set('a', 'q', raw)
      expect(read(inbox).questions, why).toEqual(summaryOnly(words))
      expect(inbox.open(), why)
        .toEqual([{ agentId: 'a', id: 'q', questions: summaryOnly(words), original: summaryOnly(words) }])
    }
  })

  it('is kept under the bound an answerable one has: an id past it keeps nothing, not even the summary', () => {
    // 8 kB of id; and 1400 control characters, 1.4 kB as they came but 8.4 kB as JSON writes them, past a frame.
    for (const id of ['x'.repeat(8000), '\u0001'.repeat(1400)]) {
      const inbox = new QuestionInbox()
      inbox.set('a', 'q', question())
      expect(read(inbox).questions).toEqual(question())
      for (const raw of [[{ ...one, options: [] }], question()]) {
        inbox.set('a', id, raw)
        expect(inbox.read('a').ok).toBe(false)              // the earlier question is replaced, by nothing
        expect(inbox.open()).toEqual([])
      }
      inbox.set('a', id, [{ ...one, options: [] }], true)
      expect(inbox.open()).toEqual([])
      expect(inbox.close('a', id)).toBe(true)
    }
  })

  it('is readable and refuses every answer', async () => {
    const inbox = new QuestionInbox(), send = vi.fn(async () => ({ ok: true as const }))
    inbox.set('a', 'q', [{ ...one, options: [] }])
    const { token } = read(inbox), pin = { agentId: 'a', token, index: 0 }
    for (const [masks, drafts] of [[[1], undefined], [[0], undefined], [[0], ['draft']], [[], undefined]] as const)
      expect((await inbox.submit('a', token, masks, send, drafts)).ok).toBe(false)
    expect(inbox.canSpeak(pin)).toBe(false)
    expect(inbox.draft(pin, 'Yes').ok).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('is the same entry when delivered again or as its own summary, and is replaced or closed like any other', () => {
    const inbox = new QuestionInbox(), plan = [{ ...one, q: `Approve? ${'x'.repeat(7000)}` }]
    inbox.set('a', 'q', plan)
    const first = read(inbox)
    expect(first.questions).toEqual(summaryOnly(`Approve? ${'x'.repeat(230)}`))
    expect(inbox.ask('a', 'q')).toBe(true)
    inbox.set('a', 'q', plan)
    inbox.set('a', 'q', first.questions)                       // the fleet hands a dial beside this one `open()`'s questions
    expect(read(inbox).token).toBe(first.token)
    expect(inbox.ask('a', 'q')).toBe(false)                    // the same entry, still asked
    inbox.set('a', 'q', question())                            // the same id, answerable now: a new entry
    const answerable = read(inbox)
    expect(answerable.token).not.toBe(first.token)
    expect(answerable.questions).toEqual(question())
    inbox.set('a', 'q', question())                            // unchanged: the same entry, still as it came
    expect(read(inbox).token).toBe(answerable.token)
    inbox.set('a', 'q2', plan)
    expect(inbox.close('a', 'q')).toBe(false)
    expect(inbox.close('a', 'q2')).toBe(true)
    expect(inbox.open()).toEqual([])
  })

  it('counts against the 64 entries, and an empty agent or id keeps, evicts and changes nothing', () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'q', question())
    const before = inbox.open()
    for (const [agent, id] of [['', 'q'], ['a', ''], ['', '']]) inbox.set(agent, id, question())
    inbox.set('a', '', [])
    expect(inbox.open()).toEqual(before)                       // a's open question is as it was
    expect(inbox.asked('a', 'q')).toEqual(question())          // and so are the words it was asked in
    expect(inbox.close('a', 'q')).toBe(true)
    for (let i = 0; i < 65; i++) inbox.set(`agent-${i}`, 'q', [])
    expect(inbox.read('agent-0').ok).toBe(false)
    expect(inbox.open()).toHaveLength(64)
    const full = new QuestionInbox()
    for (let i = 0; i < 64; i++) full.set(`agent-${i}`, 'q', question())
    full.set('', 'q', question())
    expect(full.read('agent-0').ok).toBe(true)                 // not evicted for a question nobody can close
  })
})

describe('a pane question holding a key', () => {
  // Fake secrets are joined at run time, so no line of source holds a whole token for a secret scanner to flag.
  const fake = (...parts: string[]) => parts.join('')
  const KEY = fake('sk-', 'F4keKey0'.repeat(4))
  const KEY2 = fake('sk-', 'S3condK3y'.repeat(3))
  const asking = (key: string) => [{ key: `k ${key}`, q: `Use ${key}?`, options: [`use ${key}`, 'skip'], multi: false }]
  const Q = asking(KEY)
  const M = [{ key: 'k [secret]', q: 'Use [secret]?', options: ['use [secret]', 'skip'], multi: false }]
  const sender = () => vi.fn(async (_answer: ReviewedAnswer) => ({ ok: true as const }))

  it('is read and opened masked, and opened in its original words too', () => {
    const inbox = new QuestionInbox()
    inbox.set('a', 'q', Q)
    expect(read(inbox).questions).toEqual(M)
    expect(inbox.open()).toEqual([{ agentId: 'a', id: 'q', questions: M, original: Q }])
  })

  it('a reviewed answer goes back in the original words', async () => {
    const inbox = new QuestionInbox(), send = sender()
    inbox.set('a', 'q', Q)
    expect(await inbox.submit('a', read(inbox).token, [1], send)).toEqual({ ok: true })
    expect(send.mock.calls[0][0]).toEqual({ agentId: 'a', requestId: 'q', questions: Q,
      answers: { [`k ${KEY}`]: `use ${KEY}` }, selections: { [`k ${KEY}`]: [`use ${KEY}`] } })
  })

  it('a spoken draft is sent as typed, under the original key', async () => {
    const inbox = new QuestionInbox(), send = sender()
    inbox.set('a', 'q', [{ ...Q[0], canText: true }])
    const { token } = read(inbox)
    const draft = inbox.draft({ agentId: 'a', token, index: 0 }, 'my words')
    if (!draft.ok) throw new Error(draft.error)
    expect(await inbox.submit('a', token, [0], send, [draft.draftId])).toEqual({ ok: true })
    expect(send.mock.calls[0][0]).toMatchObject({ answers: { [`k ${KEY}`]: 'my words' }, freeTextKeys: [`k ${KEY}`] })
  })

  it('two questions whose keys mask the same are answered by position, each under its own key', async () => {
    const inbox = new QuestionInbox(), send = sender()
    inbox.set('a', 'q', [KEY, KEY2].map((key) => ({ key, q: 'Which?', options: ['a', 'b'], multi: false })))
    expect(read(inbox).questions.map(({ key }) => key)).toEqual(['[secret]', '[secret]'])
    expect(await inbox.submit('a', read(inbox).token, [1, 2], send)).toEqual({ ok: true })
    expect(send.mock.calls[0][0].selections).toEqual({ [KEY]: ['a'], [KEY2]: ['b'] })
  })

  it('the same id asked again with another key is a new entry, answered in the new words', async () => {
    const inbox = new QuestionInbox(), send = sender()
    inbox.set('a', 'q', Q)
    const first = read(inbox)
    inbox.set('a', 'q', asking(KEY2))
    const again = read(inbox)
    expect(again.token).not.toBe(first.token)
    expect(again.questions).toEqual(first.questions)
    inbox.set('a', 'q', asking(KEY2))                          // unchanged: the same entry
    expect(read(inbox).token).toBe(again.token)
    expect(await inbox.submit('a', again.token, [1], send)).toEqual({ ok: true })
    expect(send.mock.calls[0][0].selections).toEqual({ [`k ${KEY2}`]: [`use ${KEY2}`] })
  })

  it('a question too large is the summary of its masked words, with no key in either form', () => {
    // The key runs from byte 220 to 263 of the folded words, across the summary's 239-byte cut.
    const LONG_KEY = fake('sk-', 'F4keKey0'.repeat(5))
    const inbox = new QuestionInbox(), q = `${'x '.repeat(110)}${LONG_KEY} ${'y'.repeat(7000)}`
    inbox.set('a', 'q', [{ key: 'k', q, options: ['yes'], multi: false }])
    expect(read(inbox).questions[0].q).toContain('[secret]')
    expect(JSON.stringify(inbox.open())).not.toContain('sk-')
    expect(inbox.open()[0].original).toEqual(inbox.open()[0].questions)
  })

  it('a question past the bound as asked is its summary, though it would fit masked', async () => {
    const pem = fake('-----BEGIN ', 'PRIVATE KEY-----\n', 'F4ke'.repeat(1750), '\n-----END ', 'PRIVATE KEY-----')
    const inbox = new QuestionInbox(), send = sender()
    inbox.set('a', 'q', [{ key: 'k', q: 'Use this key?', options: [pem, 'skip'], multi: false }])
    expect(read(inbox).questions).toEqual(summaryOnly('Use this key?'))
    expect((await inbox.submit('a', read(inbox).token, [2], send)).ok).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('a shown-only question is kept in its own words', () => {
    // As random as a token of its length gets: in a pane question it is masked.
    const TOKEN = 'Zq8vR2xK9mP4tL7wB3nY6cF1hJ5gD0sA'
    const inbox = new QuestionInbox()
    inbox.set('a', `${SHOWN_ONLY_PREFIX}n1`, [{ key: 'notice', q: TOKEN, options: ['In Terminal'], multi: false }])
    inbox.set('b', 'q', [{ key: 'k', q: TOKEN, options: ['Yes'], multi: false }])
    expect(read(inbox).questions[0].q).toBe(TOKEN)
    expect(read(inbox, 'b').questions[0].q).toBe('[secret]')
  })
})

describe('spoken answer drafts', () => {
  const spoken = () => [{ ...question()[0], canText: true }]
  it('keeps a full draft inert until its exact id is explicitly submitted', async () => {
    const inbox = new QuestionInbox(), send = vi.fn(async (_a: ReviewedAnswer) => ({ ok: true as const }))
    inbox.set('a', 'q', spoken()); const token = read(inbox).token
    const pin = { agentId: 'a', token, index: 0 }
    expect(inbox.canSpeak(pin)).toBe(true)
    const draft = inbox.draft(pin, 'This file, but leave the tests alone.')
    if (!draft.ok) throw new Error(draft.error)
    expect(send).not.toHaveBeenCalled()
    for (const [masks, drafts] of [[[1], [draft.draftId]], [[0], ['wrong']], [[0], []]] as const)
      expect((await inbox.submit('a', token, masks, send, drafts)).ok).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(await inbox.submit('a', token, [0], send, [draft.draftId])).toEqual({ ok: true })
    expect(send.mock.calls[0][0]).toMatchObject({ answers: { scope: draft.text }, freeTextKeys: ['scope'] })
    await inbox.submit('a', token, [0], send, [draft.draftId])
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('rejects superseded drafts, closed questions, unsupported speech and incomplete text', async () => {
    const inbox = new QuestionInbox(), send = vi.fn(async () => ({ ok: true as const }))
    inbox.set('a', 'q', spoken()); const token = read(inbox).token, pin = { agentId: 'a', token, index: 0 }
    for (const text of ['', 'x'.repeat(1201), 'x\u001b[31m', 'x\tEnter']) expect(inbox.draft(pin, text).ok).toBe(false)
    const first = inbox.draft(pin, 'First'), second = inbox.draft(pin, 'Second')
    if (!first.ok || !second.ok) throw new Error('draft')
    expect((await inbox.submit('a', token, [0], send, [first.draftId])).ok).toBe(false)
    inbox.close('a', 'q')
    expect(inbox.draft(pin, 'Late').ok).toBe(false)
    expect((await inbox.submit('a', token, [0], send, [second.draftId])).ok).toBe(false)
    for (const q of [question()[0], { ...spoken()[0], multi: true }]) {
      inbox.set('a', 'q2', [q])
      expect(inbox.canSpeak({ ...pin, token: read(inbox).token })).toBe(false)
    }
    expect(send).not.toHaveBeenCalled()
  })
})

describe('a question that rang before the restart (#6157)', () => {
  it('is told, refiled and never asked', () => {
    const inbox = new QuestionInbox()
    inbox.set('h1', 'req-1', question())
    // Another id, or another agent: nothing changes.
    inbox.rang('h1', 'req-2')
    inbox.rang('h2', 'req-1')
    expect(inbox.told('h1', 'req-1')).toBe(false)
    inbox.rang('h1', 'req-1')
    expect(inbox.told('h1', 'req-1')).toBe(true)
    // giveQuestion's rule: told, it is refiled, and so never asked.
    expect(inbox.refile('h1', 'req-1')).toBe(true)
    expect(inbox.ask('h1', 'req-1')).toBe(false)
  })

  it('changes nothing once it was asked', () => {
    const inbox = new QuestionInbox()
    inbox.set('h1', 'req-1', question())
    expect(inbox.ask('h1', 'req-1')).toBe(true)
    inbox.rang('h1', 'req-1')
    expect(inbox.refile('h1', 'req-1')).toBe(false)
  })
})
