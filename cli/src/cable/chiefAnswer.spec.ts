import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { redact } from '../chief/listen/redact.js'
import { KEYS } from '../chief/listen/testing/keys.js'
import { askedDigest, digest } from '../chief/shared/saw.js'
import type { About } from '../chief/types.js'
import { ChiefAnswers, KEPT_MAX, KEPT_MS, WITHIN_MS, type ChiefAnswersDeps, type Place, type PlaceSaid } from './chiefAnswer.js'
import type { OpenQuestion } from './chiefQuestion.js'
import { REASONS, type Became } from './chiefSend.js'

afterEach(() => { vi.useRealTimers() })

const TEA = { key: 'Tea?', q: 'Tea?', options: ['Yes', 'No'], multi: false, canText: true }
const asks = (requestId: string, more: Partial<OpenQuestion> = {}): OpenQuestion => ({ requestId, permission: false, questions: [TEA], ...more })
const from = (who: PlaceSaid['from'], text: string): PlaceSaid => ({ from: who, words: digest(text) })
/** Its conversation: it asked in words, and rests. */
const PLACE = { conversation: 's1', said: [from('to', 'Build it.'), from('agent', 'Built. Shall I open it?')], turn: '7', rests: true } satisfies Place
const IN_WORDS: About = { conversation: 's1', asked: digest('Built. Shall I open it?'), read: [digest('Build it.'), digest('Built. Shall I open it?')] }
const ON_SCREEN: About = { conversation: 's1', screen: { id: 'q1', words: askedDigest('Tea?', ['Yes', 'No']) }, read: [digest('Build it.')] }
const SENT: Became = { ok: true, held: false }

function setup(over: Partial<ChiefAnswersDeps> = {}, at: { place?: Place; open?: OpenQuestion } = {}) {
  const now = { place: at.place ?? PLACE, open: at.open }, log: string[] = [], file = over.file ?? join(mkdtempSync(join(tmpdir(), 'chief-answers-')), 'chief-answers.json')
  const deps = {
    file, refresh: async () => {}, place: vi.fn(async () => now.place as Place | undefined), question: () => now.open, asked: vi.fn(async () => now.open), asksOutside: () => undefined,
    answer: vi.fn<ChiefAnswersDeps['answer']>(async () => SENT), words: vi.fn<ChiefAnswersDeps['words']>(async () => SENT), stop: vi.fn<ChiefAnswersDeps['stop']>(async () => ({ stop: 'over' })),
    now: Date.now, log: (line: string) => { log.push(line) }, ...over,
  }
  return { now, deps, log, file, gate: new ChiefAnswers(deps) }
}
let n = 0
const yes = (about?: About, more: object = {}) => ({ id: `s${++n}`, agentId: 'a1', text: 'Yes', ...(about && { about }), ...more })
const over = (what: string) => ({ ok: false, over: what, reason: expect.any(String) })

describe('a word to stop', () => {
  const stop = (more: object = {}) => yes(undefined, { text: 'Please stop.', stops: true, ...more })
  it.each<[string, Awaited<ReturnType<ChiefAnswersDeps['stop']>>, Became, Became]>([
    ['it has stopped', { stop: 'over' }, SENT, { ...SENT, stop: 'over' }],
    ['it has stopped, and its box takes no words', { stop: 'over' }, { ok: false, reason: REASONS.draft }, { ok: false, reason: REASONS.draft, stop: 'over' }],
    ['it did not stop', { stop: 'on' }, { ok: true, held: true, follow: 'held' }, { ok: true, held: true, follow: 'held', stop: 'on' }],
    ['nobody knows', {}, SENT, SENT],
    ['another app holds the words', { inApp: 'Cursor' }, { ok: true, held: true, follow: 'held' }, { ok: true, held: true, follow: 'held', inApp: 'Cursor' }],
    ['another app took them', { inApp: 'Cursor' }, SENT, SENT],
  ])('interrupts first, and the words come behind it: %s', async (_name, stopped, became, want) => {
    const went: string[] = []
    const words = vi.fn<ChiefAnswersDeps['words']>(async () => { went.push('words'); return became }), { gate } = setup({ stop: async () => { went.push('stop'); return stopped }, words })
    expect(await gate.take(stop())).toEqual(want)
    expect(went).toEqual(['stop', 'words'])
    // Held and sent again later, they stop nothing that began since.
    expect(words.mock.calls[0]![0]).not.toHaveProperty('stops')
  })
  it('stops nothing where its agent waits on a question, and so does no other word', async () => {
    const asking = setup({}, { open: asks('q1') })
    expect(await asking.gate.take(stop())).toEqual({ ok: false, reason: REASONS.question })
    expect(asking.deps.stop).not.toHaveBeenCalled()
    const other = setup()
    await other.gate.take(yes())
    expect(other.deps.stop).not.toHaveBeenCalled()
  })
  it('asked for twice under one id interrupts once', async () => {
    const { deps, gate } = setup(), one = stop()
    await gate.take(one); await gate.take(one)
    expect(deps.stop).toHaveBeenCalledOnce()
  })
  it('goes as another computer sends it, and only as that', async () => {
    const { deps, gate } = setup()
    expect(await gate.heard({ send: stop() })).toEqual({ became: { ...SENT, stop: 'over' } })
    expect(await gate.heard({ send: stop({ stops: 'yes' }) })).toEqual({ error: 'BAD_REQUEST' })
    expect(deps.stop).toHaveBeenCalledOnce()
  })
})

describe('a yes is for one question', () => {
  it('asked in words: it goes while its agent stands where Chief had read it', async () => {
    const { deps, gate } = setup()
    expect(await gate.take(yes(IN_WORDS))).toEqual(SENT)
    expect(deps.words).toHaveBeenCalledOnce()
  })

  it.each<[string, Partial<Place>, string]>([
    ['somebody wrote to it since', { said: [...PLACE.said, from('to', 'Not yet.')] }, 'closed'],
    ['somebody wrote to it, and it went on', { said: [...PLACE.said, from('to', 'Not yet.'), from('agent', 'Waiting then.')] }, 'closed'],
    ['it is in another conversation', { conversation: 's2', said: [] }, 'closed'],
    ['it ended another turn', { said: [...PLACE.said, from('program', 'The run is over.'), from('agent', 'Shall I delete the old one?')] }, 'changed'],
    ['it asks the same in other words after another turn', { said: [...PLACE.said, from('program', 'The run is over.'), from('agent', 'Open it now?')] }, 'changed'],
    ['nothing that Chief had read is there', { said: undefined }, 'changed'],
  ])('and nothing is typed once %s', async (_name, more, what) => {
    const { deps, gate } = setup({}, { place: { ...PLACE, ...more } })
    expect(await gate.take(yes(IN_WORDS))).toEqual(over(what))
    expect(deps.words).not.toHaveBeenCalled()
  })

  // Chief asked its agent something, and it asked for the same choice in other words: Chief had read both, and the choice goes (2027-01-01).
  it.each<[string, PlaceSaid[], string[], boolean]>([
    ['in other words, which Chief had read', [from('to', 'How long?'), from('agent', 'Still your pick: open it?')], ['How long?', 'Still your pick: open it?'], true],
    ['in the very same words, which Chief had not read yet', [from('to', 'How long?'), from('agent', 'Built. Shall I open it?')], [], true],
    ['in other words, which Chief had not read', [from('agent', 'Still your pick: open it?')], [], false],
  ])('it asks once more since, %s', async (_name, since, read, goes) => {
    const { gate } = setup({}, { place: { ...PLACE, said: [...PLACE.said, ...since] } })
    expect(await gate.take(yes({ ...IN_WORDS, read: [...IN_WORDS.read, ...read.map(digest)] }))).toEqual(goes ? SENT : over('changed'))
  })

  it('to one that Chief sees is another goes nowhere, be that in the very same words', async () => {
    const asked = askedDigest('Tea?', ['Yes', 'No'])
    for (const about of [{ ...ON_SCREEN, screen: { words: asked } }, { ...ON_SCREEN, screen: undefined, asked }] as About[]) {
      const same = { open: asks('q2'), place: { ...PLACE, asks: asked, asksOf: 'Tea?' } }
      const { deps, gate } = setup({}, same)
      expect(await gate.take(yes({ ...about, isOther: true }))).toMatchObject({ ok: false, over: 'changed' })
      expect(deps.answer).not.toHaveBeenCalled()
      expect(deps.words).not.toHaveBeenCalled()
      expect(await setup({}, same).gate.take(yes(about))).toEqual(SENT)
    }
  })
  it('is known with the choice that its engine alone adds on the screen, and without', async () => {
    const { deps, gate } = setup({}, { open: asks('q2', { questions: [{ ...TEA, options: ['Yes', 'No', 'None of the above'] }] }) })
    expect(await gate.take(yes({ ...ON_SCREEN, screen: { words: askedDigest('Tea?', ['Yes', 'No']) } }))).toEqual(SENT)
    expect(deps.answer).toHaveBeenCalledTimes(1)
  })

  describe('whose words say what they answer, with the choice beside them', () => {
    const FULL = 'Yes\n\nThat is my answer to "Tea?"', CHOSEN: About = { ...ON_SCREEN, option: 'Yes' }
    it('is picked on the screen where it stands there', async () => {
      const { deps, gate } = setup({}, { open: asks('q1') })
      expect(await gate.take(yes(CHOSEN, { text: FULL }))).toEqual(SENT)
      expect(deps.answer).toHaveBeenCalledWith('a1', expect.objectContaining({ answers: { 'Tea?': 'Yes' }, selectedLabels: { 'Tea?': ['Yes'] } }))
    })
    it('goes whole where they said more, and never a choice that is not there', async () => {
      for (const about of [ON_SCREEN, { ...CHOSEN, option: 'Only green' }]) {
        const { deps, gate } = setup({}, { open: asks('q1') })
        await gate.take(yes(about, { text: FULL }))
        expect(deps.answer).toHaveBeenCalledWith('a1', expect.objectContaining({ freeTextKeys: ['Tea?'] }))
      }
    })
    it('is picked where it has a key in it, that Chief read without', async () => {
      const label = `Use ${KEYS[0]![1]}`, { deps, gate } = setup({}, { open: asks('q1', { questions: [{ ...TEA, options: [label, 'No'] }] }) })
      await gate.take(yes({ ...ON_SCREEN, option: redact(label) }, { text: FULL }))
      expect(deps.answer).toHaveBeenCalledWith('a1', expect.objectContaining({ answers: { 'Tea?': label } }))
    })
    it('reaches one that works on beside another question as words, which say what they answer', async () => {
      const { deps, gate } = setup({}, { open: asks('q2', { queued: true, questions: [{ ...TEA, key: 'Coffee?', q: 'Coffee?' }] }), place: { ...PLACE, rests: false } })
      expect(await gate.take(yes({ ...IN_WORDS, option: 'Yes' }, { text: FULL }))).toEqual(SENT)
      expect(deps.answer).not.toHaveBeenCalled()
      expect(deps.words).toHaveBeenCalledWith(expect.objectContaining({ text: FULL }))
    })
  })

  describe('of which the conversation is not known, as a line from before does not say it', () => {
    const OLD = { ...IN_WORDS, conversation: '' }
    it('is read back to the message that asked, and not only to the newest that Chief had read', async () => {
      const { deps, gate } = setup()
      await gate.take(yes({ ...OLD, read: [OLD.asked!, digest('Something later.')] }))
      expect(deps.place).toHaveBeenCalledWith('a1', [OLD.asked])
    })
    it('goes where the message that asked stands in the one it is in', async () => {
      expect(await setup().gate.take(yes(OLD))).toEqual(SENT)
    })
    it.each<[string, About, Partial<Place>]>([
      ['that message stands not there', OLD, { said: [from('agent', 'Hello.')] }],
      ['nobody knows which message asked', { conversation: '', read: OLD.read }, {}],
    ])('and never where %s, which says not that it is closed: of a long turn the end alone is read', async (_name, about, more) => {
      const { deps, gate } = setup({}, { place: { ...PLACE, ...more } })
      expect(await gate.take(yes(about))).toEqual(over('changed'))
      expect(deps.words).not.toHaveBeenCalled()
    })
  })

  it.each<[string, Partial<Place>]>([
    ['what it says in passing', { said: [...PLACE.said, from('agent', 'The build is green, now the docs.')], rests: false }],
    ['a program\'s prompt that it has not answered', { said: [...PLACE.said, from('program', 'The run is over.')] }],
  ])('%s changes nothing', async (_name, more) => {
    expect(await setup({}, { place: { ...PLACE, ...more } }).gate.take(yes(IN_WORDS))).toEqual(SENT)
  })

  it('where its conversation cannot be read, nothing holds a yes, and it is not sent', async () => {
    for (const place of [async () => undefined, async () => { throw new Error('no way there') }]) {
      const { deps, gate } = setup({ place })
      expect(await gate.take(yes(IN_WORDS))).toEqual({ ok: false, reason: REASONS.unread })
      expect(deps.words).not.toHaveBeenCalled()
    }
    // Nor was it where its agents could not be read.
    expect(await setup({ refresh: async () => { throw new Error('no way there') } }).gate.take(yes())).toEqual({ ok: false, reason: REASONS.refused })
  })

  it('on a screen: it answers that question, by its id', async () => {
    const { deps, gate } = setup({}, { open: asks('q1') })
    expect(await gate.take(yes(ON_SCREEN))).toEqual(SENT)
    expect(vi.mocked(deps.answer).mock.calls[0]![1]).toMatchObject({ requestId: 'q1', answers: { 'Tea?': 'Yes' } })
    expect(deps.words).not.toHaveBeenCalled()
  })

  // A resize, or a daemon that started again: the same words and choices under a new id.
  it('and the same question drawn again under another id is the same', async () => {
    const { deps, gate } = setup({}, { open: asks('q2') })
    expect(await gate.take(yes(ON_SCREEN))).toEqual(SENT)
    expect(vi.mocked(deps.answer).mock.calls[0]![1]).toMatchObject({ requestId: 'q2' })
  })

  it('and one that Chief had read in the conversation, before its screen, is the one its turn stands at', async () => {
    const about: About = { conversation: 's1', asked: digest('Tea?\n- Yes\n- No'), read: [digest('Tea?\n- Yes\n- No')] }
    const { deps, gate } = setup({}, { open: asks('q1'), place: { ...PLACE, said: [from('agent', 'Tea?\n- Yes\n- No')], rests: false, asks: digest('Tea?\n- Yes\n- No'), asksOf: 'Tea?' } })
    expect(await gate.take(yes(about))).toEqual(SENT)
    expect(deps.answer).toHaveBeenCalledOnce()
    // It was answered at the keyboard as its screen was read, and another stands there by now.
    const next = setup({}, { open: asks('q2', { questions: [{ ...TEA, key: 'Coffee?', q: 'Coffee?' }] }), place: { ...PLACE, said: [from('agent', 'Tea?\n- Yes\n- No')], rests: false, asks: about.asked, asksOf: 'Tea?' } })
    expect(await next.gate.take(yes(about))).toEqual(over('changed'))
    expect(next.deps.answer).not.toHaveBeenCalled()
  })

  it.each<[string, About, OpenQuestion | undefined, string]>([
    ['another stands there', ON_SCREEN, asks('q2', { questions: [{ ...TEA, key: 'Coffee?', q: 'Coffee?' }] }), 'changed'],
    ['its choices are others', ON_SCREEN, asks('q2', { questions: [{ ...TEA, options: ['No', 'Yes'] }] }), 'changed'],
    ['it is gone', ON_SCREEN, undefined, 'closed'],
    ['one stands there, and theirs was asked in words', IN_WORDS, asks('q1'), 'changed'],
  ])('and nothing is typed once %s', async (_name, about, open, what) => {
    const { deps, gate } = setup({}, { open })
    expect(await gate.take(yes(about))).toEqual(over(what))
    expect(deps.answer).not.toHaveBeenCalled()
    expect(deps.words).not.toHaveBeenCalled()
  })

  it('that goes in the moment it is answered is closed: the words are no new prompt', async () => {
    const { deps, gate } = setup({ answer: async () => undefined }, { open: asks('q1') })
    expect(await gate.take(yes(ON_SCREEN))).toEqual(over('closed'))
    expect(deps.words).not.toHaveBeenCalled()
  })

  it.each(['Which port?', 'Reply yes to delete the old branch.', 'The rest is done.'])('goes nowhere once its agent ended with words they had not heard: %s', async (last) => {
    const { deps, gate } = setup({}, { place: { ...PLACE, said: [...PLACE.said, from('agent', last)] } })
    expect(await gate.take(yes(IN_WORDS))).toEqual(over('changed'))
    expect(deps.words).not.toHaveBeenCalled()
  })

  it('that was given before it asked something else is to that no more, on a screen that does not say whether it rests too', async () => {
    for (const rests of [true, undefined]) {
      const { deps, gate } = setup({}, { place: { ...PLACE, said: [...PLACE.said, from('agent', 'The docs are done. Shall I send them out?')], rests } })
      expect(await gate.take(yes(IN_WORDS))).toEqual(over('changed'))
      expect(deps.words).not.toHaveBeenCalled()
    }
  })

  it('is not sent where it cannot be noted: another process would say that it never went', async () => {
    const { deps, gate } = setup({ file: join(tmpdir(), 'no-such-folder', randomUUID(), 'x\0y') })
    expect(await gate.take(yes(IN_WORDS))).toEqual({ ok: false, reason: REASONS.refused })
    expect(deps.words).not.toHaveBeenCalled()
  })

  it('and a permission that stands there gets none', async () => {
    const { deps, gate } = setup({}, { open: asks('p1', { permission: true }) })
    for (const about of [ON_SCREEN, IN_WORDS]) expect(await gate.take(yes(about))).toEqual({ ok: false, reason: REASONS.permission })
    expect(deps.answer).not.toHaveBeenCalled()
    expect(deps.words).not.toHaveBeenCalled()
  })

  it('asked beside its work, it holds up no words to what it said', async () => {
    const { deps, gate } = setup({}, { open: asks('q1', { queued: true }), place: { ...PLACE, rests: false } })
    expect(await gate.take(yes(IN_WORDS))).toEqual(SENT)
    expect(deps.words).toHaveBeenCalledOnce()
  })
})

describe('an agent in another app that asks there', () => {
  it('takes no answer and no order: the person is told where to answer it, and nothing is waited for', async () => {
    const { deps, gate } = setup({ asksOutside: () => 'Docs in iTerm needs you. Open it to answer.', place: async () => undefined })
    for (const about of [undefined, IN_WORDS, { ...IN_WORDS, screen: { id: 'q1', words: 'ab' } }]) {
      expect(await gate.take(yes(about))).toEqual({ ok: false, reason: 'Docs in iTerm needs you. Open it to answer.' })
    }
    for (const never of [deps.words, deps.answer, deps.asked]) expect(never).not.toHaveBeenCalled()
  })
})

describe('an order', () => {
  it('goes as words, and never as the answer to what stands on the screen', async () => {
    const free = setup()
    expect(await free.gate.take(yes())).toEqual(SENT)
    const { deps, gate } = setup({}, { open: asks('q1') })
    expect(await gate.take(yes())).toEqual({ ok: false, reason: REASONS.question })
    expect(deps.answer).not.toHaveBeenCalled()
    expect(deps.words).not.toHaveBeenCalled()
  })
})

// Chief's own, in the mode Auto (chief/decide/auto.ts).
describe('what Chief answers for them', () => {
  const own = (about: About) => yes(about, { rests: true as const })
  it('goes as words to one that rests, and is held to that question as theirs is', async () => {
    const { deps, gate } = setup()
    expect(await gate.take(own(IN_WORDS))).toEqual(SENT)
    expect(deps.words).toHaveBeenCalledWith(expect.objectContaining({ rests: true }))
    const since = setup({}, { place: { ...PLACE, said: [...PLACE.said, from('to', 'Not yet.')] } })
    expect(await since.gate.take(own(IN_WORDS))).toEqual(over('closed'))
  })
  it.each<[string, Partial<Place>]>([['is at work', { rests: false }], ['has a screen that does not say', { rests: undefined }]])('and waits for none that %s', async (_name, more) => {
    const { deps, gate } = setup({}, { place: { ...PLACE, ...more } })
    expect(await gate.take(own(IN_WORDS))).toEqual({ ok: false, reason: REASONS.busy })
    expect(deps.words).not.toHaveBeenCalled()
  })
  it('never answers what asks on a screen, be it that very question', async () => {
    const { deps, gate } = setup({}, { open: asks('q1') })
    expect(await gate.take(own(ON_SCREEN))).toEqual({ ok: false, reason: REASONS.question })
    const beside = setup({}, { open: asks('q2', { queued: true, questions: [{ ...TEA, key: 'Coffee?', q: 'Coffee?' }] }) })
    expect(await beside.gate.take(own(IN_WORDS))).toEqual({ ok: false, reason: REASONS.question })
    for (const one of [deps, beside.deps]) { expect(one.answer).not.toHaveBeenCalled(); expect(one.words).not.toHaveBeenCalled() }
  })
  it('comes after no answer of their own', async () => {
    const { deps, gate } = setup()
    expect(await gate.take(yes(IN_WORDS))).toEqual(SENT)
    expect(await gate.take(own(IN_WORDS))).toEqual(over('answered'))
    expect(deps.words).toHaveBeenCalledOnce()
  })
})

describe('it is taken once', () => {
  it.each([['in words', IN_WORDS, undefined], ['on a screen', ON_SCREEN, asks('q1')]] as const)('at two Pros at once, %s, a hundred times: typed once each', async (_name, about, open) => {
    for (let i = 0; i < 100; i++) {
      const { deps, gate } = setup({}, { open })
      const both = await Promise.all([gate.take(yes(about)), gate.take(yes(about))])
      expect(both).toEqual([SENT, over('answered')])
      expect(vi.mocked(deps.words).mock.calls.length + vi.mocked(deps.answer).mock.calls.length).toBe(1)
    }
  })

  it('also where the second has read past it, and where only the decision says that it is the same', async () => {
    const { deps, now, gate } = setup()
    await gate.take(yes(IN_WORDS, { decision: 'd1-aaa' }))
    now.place = { ...PLACE, said: [...PLACE.said, from('to', 'Yes')] }
    expect(await gate.take(yes(IN_WORDS))).toEqual(over('answered'))
    const idea = setup()
    expect(await idea.gate.take(yes(undefined, { decision: 'd2-aaa' }))).toEqual(SENT)
    expect(await idea.gate.take(yes(undefined, { decision: 'd2-aaa' }))).toEqual(over('answered'))
    expect(deps.words).toHaveBeenCalledOnce()
    expect(idea.deps.words).toHaveBeenCalledOnce()
  })

  it('the same send twice types once, and gets the same answer', async () => {
    const { deps, gate } = setup(), one = yes(IN_WORDS)
    expect(await Promise.all([gate.take(one), gate.take(one)])).toEqual([SENT, SENT])
    expect(await gate.take(one)).toEqual(SENT)
    expect(deps.words).toHaveBeenCalledOnce()
  })

  it('what its agent refused may be answered again', async () => {
    const { deps, gate } = setup()
    vi.mocked(deps.words).mockResolvedValueOnce({ ok: false, reason: REASONS.draft })
    expect(await gate.take(yes(IN_WORDS))).toEqual({ ok: false, reason: REASONS.draft })
    expect(await gate.take(yes(IN_WORDS))).toEqual(SENT)
  })

  it('asked again word for word in a later turn, it may be answered again', async () => {
    const { now, gate } = setup()
    await gate.take(yes(IN_WORDS))
    now.place = { ...PLACE, said: [...PLACE.said, from('to', 'Yes'), from('agent', 'Built. Shall I open it?')], turn: '8' }
    expect(await gate.take(yes({ ...IN_WORDS, read: [digest('Built. Shall I open it?')] }))).toEqual(SENT)
  })

  it('asked again word for word in the same turn, on its screen, it may be answered again, and the first is not', async () => {
    const { deps, now, gate } = setup({}, { open: asks('q1'), place: { ...PLACE, rests: false } })
    expect(await gate.take(yes(ON_SCREEN))).toEqual(SENT)
    now.open = asks('q2')
    expect(await gate.take(yes(ON_SCREEN))).toEqual(over('answered'))
    expect(await gate.take(yes({ ...ON_SCREEN, screen: { ...ON_SCREEN.screen!, id: 'q2' } }))).toEqual(SENT)
    expect(deps.answer).toHaveBeenCalledTimes(2)
  })

  it('one that is held for its turn to end is its answer, whatever it says meanwhile', async () => {
    const { deps, now, gate } = setup({}, { place: { ...PLACE, rests: false } })
    vi.mocked(deps.words).mockResolvedValue({ ok: true, held: true })
    expect(await gate.take(yes(IN_WORDS))).toMatchObject({ held: true })
    now.place = { ...PLACE, said: [...PLACE.said, from('agent', 'Now the docs.')], rests: false }
    expect(await gate.take(yes(IN_WORDS))).toEqual(over('answered'))
    expect(deps.words).toHaveBeenCalledOnce()
  })

  it('of two at once the second goes where the first was refused', async () => {
    const { deps, gate } = setup()
    vi.mocked(deps.words).mockResolvedValueOnce({ ok: false, reason: REASONS.draft })
    expect(await Promise.all([gate.take(yes(IN_WORDS)), gate.take(yes(IN_WORDS))])).toEqual([{ ok: false, reason: REASONS.draft }, SENT])
  })

  it('one that waits to be known holds up no other words for that agent, and a clock set back holds up none', async () => {
    vi.useFakeTimers()
    const { deps, gate } = setup()
    vi.mocked(deps.words).mockResolvedValueOnce({ ok: false, reason: REASONS.unknown, unknown: true })
    await gate.take(yes(IN_WORDS))
    vi.setSystemTime(Date.now() - 3_600_000)
    const again = gate.take(yes(IN_WORDS))
    expect(await gate.take(yes(undefined, { text: 'Stop.' }))).toEqual(SENT)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await again).toEqual({ ok: false, reason: REASONS.unknown, unknown: true })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('held words may still be typed as its agent comes to rest: another goes only half a minute after that', async () => {
    vi.useFakeTimers()
    for (const held of [{ ok: true, held: true }, { ok: true, held: false, follow: 'taken' }] as Became[]) {
      const { deps, now, gate } = setup({}, { place: { ...PLACE, rests: false } })
      vi.mocked(deps.words).mockResolvedValueOnce(held)
      await gate.take(yes(IN_WORDS))
      vi.advanceTimersByTime(600_000)
      now.place = { ...PLACE, grewAt: Date.now() } as never
      expect(await gate.take(yes(IN_WORDS))).toEqual(over('answered'))
      vi.advanceTimersByTime(30_000)
      expect(await gate.take(yes(IN_WORDS))).toEqual(SENT)
    }
  })

  it('nobody knows whether it arrived: it is typed again only once its agent has rested without it', async () => {
    vi.useFakeTimers()
    const { deps, now, gate } = setup()
    vi.mocked(deps.words).mockResolvedValueOnce({ ok: false, reason: REASONS.unknown, unknown: true })
    expect(await gate.take(yes(IN_WORDS))).toMatchObject({ unknown: true })
    now.place = { ...PLACE, rests: false }
    vi.advanceTimersByTime(60_000)
    expect(await gate.take(yes(IN_WORDS))).toEqual({ ok: false, reason: REASONS.unknown, unknown: true })
    now.place = PLACE
    expect(await gate.take(yes(IN_WORDS))).toEqual(SENT)
    expect(deps.words).toHaveBeenCalledTimes(2)
  })

  it.each([['in words', IN_WORDS, undefined], ['on a screen', ON_SCREEN, asks('q1')]] as const)('a process that ended between the note and the key, %s: not typed again by itself, and once they say it again and its agent took none for half a minute', async (_name, about, open) => {
    vi.useFakeTimers()
    const never = vi.fn(() => new Promise<Became>(() => {})), at = { open, place: { ...PLACE, rests: !open } }
    const first = setup({ words: never, answer: never }, at), one = yes(about)
    void first.gate.take(one)
    await vi.advanceTimersByTimeAsync(0)
    expect(never).toHaveBeenCalledOnce()
    const { deps, gate } = setup({ file: first.file }, at)
    expect(await gate.take(one)).toEqual({ ok: false, reason: REASONS.unknown, unknown: true })
    const again = gate.take(yes(about))
    await vi.advanceTimersByTimeAsync(29_000)
    expect([deps.words, deps.answer].flatMap((typed) => vi.mocked(typed as never as () => void).mock.calls)).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await again).toEqual(SENT)
  })

  it('and none goes where its agent has it after all', async () => {
    vi.useFakeTimers()
    const { deps, now, gate } = setup()
    vi.mocked(deps.words).mockResolvedValueOnce({ ok: false, reason: REASONS.unknown, unknown: true })
    await gate.take(yes(IN_WORDS))
    const again = gate.take(yes(IN_WORDS))
    now.place = { ...PLACE, said: [...PLACE.said, from('to', 'Yes')], turn: '8', rests: false }
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await again).toEqual(over('answered'))
    expect(deps.words).toHaveBeenCalledOnce()
  })
})

describe('what became of a send', () => {
  it('is waited for so long, and then asked for by its id', async () => {
    vi.useFakeTimers()
    let done!: (became: Became) => void
    const { gate } = setup({ words: () => new Promise((resolve) => { done = resolve }) }), one = yes(IN_WORDS)
    const first = gate.heard({ send: one })
    await vi.advanceTimersByTimeAsync(WITHIN_MS)
    expect(await first).toEqual({ pending: true })
    const second = gate.heard({ became: one.id })
    done(SENT)
    await vi.advanceTimersByTimeAsync(0)
    expect(await second).toEqual({ became: SENT })
  })

  it('that never came is nothing, and typed no more when it comes late', async () => {
    const { deps, gate } = setup(), one = yes(IN_WORDS)
    expect(await gate.heard({ became: one.id })).toEqual({ became: { ok: false, reason: REASONS.refused } })
    expect(await gate.heard({ send: one })).toEqual({ became: { ok: false, reason: REASONS.refused } })
    expect(deps.words).not.toHaveBeenCalled()
  })

  it.each([[{}], [{ send: { id: 's', agentId: 'a1' } }], [{ send: { id: 's', agentId: 'a1', text: 'x', about: { conversation: 's1' } } }], [{ became: 7 }], [{ send: { id: 's'.repeat(99), agentId: 'a1', text: 'x' } }]])('%j is no request', async (payload) => {
    expect(await setup().gate.heard(payload)).toEqual({ error: 'BAD_REQUEST' })
  })
})

describe('what is kept', () => {
  it('are digests, for a day and so many, for this account alone, and none of it in a log', async () => {
    vi.useFakeTimers()
    const { file, gate, log } = setup({ words: async () => ({ ok: false, reason: 'It takes only one of its own answers: Kvass.' }) })
    for (let i = 0; i < KEPT_MAX + 5; i++) await gate.take({ id: `k${i}`, agentId: `agent-${i}`, text: 'Kvass please', decision: 'd7-aaa' })
    const kept = readFileSync(file, 'utf8')
    expect(JSON.parse(kept).sends).toHaveLength(KEPT_MAX)
    for (const word of ['Kvass', 'agent-', 'd7-aaa']) expect(kept).not.toContain(word)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(log.join('\n')).not.toMatch(/Kvass|agent-|d7-aaa|[0-9a-f]{12}/)
    vi.advanceTimersByTime(KEPT_MS + 1)
    await gate.take(yes(IN_WORDS))
    expect(JSON.parse(readFileSync(file, 'utf8')).sends).toHaveLength(1)
    gate.forget(Date.now())
    expect(JSON.parse(readFileSync(file, 'utf8')).sends).toEqual([])
  })
})
