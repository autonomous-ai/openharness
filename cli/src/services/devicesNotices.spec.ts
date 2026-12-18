import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Asker } from '../core/api.js'
import type { NeedCard, PinAnswer, ReplyPin } from '../cable/notices.js'
import { NOTICE_NAME_MAX, NOTICE_REPLY_MAX_BYTES, type NoticeAnswer, type NoticeAnswerOutcome, type NoticePostCard } from '../cable/noticeFrames.js'
import { NOTICE_POST_WAIT_MS, NoticePosts } from '../cable/noticePosts.js'
import { NoticeSyncs } from '../cable/noticeSyncs.js'
import type { SendOutcome } from '../cable/cableSession.js'
import { answerNotice, deviceNoticeRequests, laneAsks, NOTICE_SELF_WAIT_MS, postCard, type DeviceNoticesDeps } from './devicesNotices.js'
import { FLEET_UNAVAILABLE, type LaneAnswer } from './fleet.js'

const SELF = 'machine-self'
const B = 'machine-b'
const C = 'machine-c'
const AGENT = '3f2a9c1e-7b4d-4e8a-9c2b-1d5e6f7a8b9c'
const ID = '0a1b2c3d'

const own: Asker = { local: false, owner: true, accountOwner: true, machine: { machineId: B, label: 'B' } }
const from = (machineId: string): Asker => ({ ...own, machine: { machineId, label: null } })
const card = (over: Partial<NoticePostCard> = {}): NoticePostCard =>
  ({ id: ID, kind: 'waiting', line: 'Waiting · Merge it?', sound: true, agent: { id: AGENT, name: 'api', engine: 'claude', pane: true }, ...over })
const post = (over: Record<string, unknown> = {}) => ({ kind: 'post', machineId: B, restored: false, cards: [card()], ...over })

/** The handlers over a computer whose list holds B, C (unpinned) and itself, with each dep recorded. */
function setup(over: Partial<DeviceNoticesDeps> = {}) {
  let at = 0
  const logs: string[] = []
  const deps: DeviceNoticesDeps = {
    self: () => SELF,
    listed: (machineId) => [B, C, SELF].includes(machineId),
    linked: (machineId) => machineId === B,
    posted: vi.fn(() => ({ taken: [ID], limited: [], dial: true })),
    synced: vi.fn(() => ({ post: { kind: 'post' as const, machineId: SELF, restored: true, cards: [], rows: [] }, gone: [ID], goneRows: [] })),
    closed: vi.fn(() => 1),
    answered: vi.fn(async () => ({ outcome: 'sent' as const })),
    viewed: vi.fn(async () => {}),
    now: () => at,
    log: (line) => { logs.push(line) },
    ...over,
  }
  return { deps, requests: deviceNoticeRequests(deps), logs, at: (ms: number) => { at = ms } }
}

const never = new AbortController().signal

describe('deviceNoticeRequests', () => {
  it.each<[string, Asker]>([
    ['local', { local: true, owner: true }],
    ['guest', { local: false, owner: false, accountOwner: false, guest: 'acct-2', machine: { machineId: B, label: null } }],
    ['not_owner', { local: false, owner: true, machine: { machineId: B, label: null } }],
    ['no_machine', { local: false, owner: true, accountOwner: true }],
    ['self', from(SELF)],
    ['unlisted', from('machine-z')],
    ['unpinned', from(C)],
  ])('refuses a frame of kind %s with NOT_ALLOWED, logged once', async (kind, asker) => {
    const { deps, requests, logs } = setup()
    for (let round = 0; round < 2; round++) {
      expect(await requests.notice_post(post(), asker, never)).toEqual({ error: 'NOT_ALLOWED' })
      expect(await requests.notice_answer({ id: ID, reply: 'Yes' }, asker, never)).toEqual({ error: 'NOT_ALLOWED' })
      expect(await requests.notice_close({ machineId: B, ids: [ID] }, asker, never)).toEqual({ error: 'NOT_ALLOWED' })
    }
    expect(logs).toEqual([`[device] notice · refused · ${kind}`])
    for (const dep of [deps.posted, deps.synced, deps.closed, deps.answered]) expect(dep).not.toHaveBeenCalled()
  })

  it('takes a post from a linked machine of the account', async () => {
    const { deps, requests, logs } = setup()
    expect(await requests.notice_post({ ...post(), requestId: 'r1' }, own, never)).toEqual({ taken: [ID], limited: [], dial: true })
    expect(deps.posted).toHaveBeenCalledWith(B, { kind: 'post', machineId: B, restored: false, cards: [card()], rows: [] })
    expect(logs).toEqual([])
  })

  it('answers a sync from a linked machine of the account', async () => {
    const { deps, requests } = setup()
    expect(await requests.notice_post({ kind: 'sync', machineId: B, held: [ID] }, own, never))
      .toEqual({ ok: true, post: { kind: 'post', machineId: SELF, restored: true, cards: [], rows: [] }, gone: [ID], goneRows: [] })
    expect(deps.synced).toHaveBeenCalledWith(B, { kind: 'sync', machineId: B, held: [ID], heldRows: [] })
    expect(deps.posted).not.toHaveBeenCalled()
  })

  // A devices process woken by a sync knows this computer's machine id only once the core's view lands: a sync answered
  // before it named its cards' computer '', and its host could hold none of them.
  it('waits for this computer\'s machine id before it answers a request that came before it', async () => {
    let self = ''
    let land!: () => void
    const viewed = vi.fn(() => new Promise<void>((resolve) => { land = () => { self = SELF; resolve() } }))
    const synced = vi.fn(() => ({ post: { kind: 'post' as const, machineId: self, restored: true, cards: [], rows: [] }, gone: [], goneRows: [] }))
    const { requests } = setup({ self: () => self, viewed, synced })
    const answered = requests.notice_post({ kind: 'sync', machineId: B, held: [] }, own, never)
    expect(synced).not.toHaveBeenCalled()
    land()
    expect(await answered).toEqual({ ok: true, post: { kind: 'post', machineId: SELF, restored: true, cards: [], rows: [] }, gone: [], goneRows: [] })
    expect(viewed).toHaveBeenCalledTimes(1)
    // Known, nothing is waited for or read again.
    expect(await requests.notice_close({ machineId: B, ids: [ID] }, own, never)).toEqual({ closed: 1 })
    expect(viewed).toHaveBeenCalledTimes(1)
  })

  it('answers NOT_READY, never with no machine id, when it is still not known after its wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { deps, requests, logs } = setup({ self: () => '', viewed: () => new Promise<void>(() => {}) })
      let answer: unknown
      void Promise.resolve(requests.notice_post({ kind: 'sync', machineId: B, held: [] }, own, never)).then((said) => { answer = said })
      await vi.advanceTimersByTimeAsync(NOTICE_SELF_WAIT_MS - 1)
      expect(answer).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(answer).toEqual({ error: 'NOT_READY' })
      const later = [requests.notice_answer({ id: ID, reply: 'Yes' }, own, never), requests.notice_close({ machineId: B, ids: [ID] }, own, never)]
      await vi.advanceTimersByTimeAsync(NOTICE_SELF_WAIT_MS)
      expect(await Promise.all(later)).toEqual([{ error: 'NOT_READY' }, { error: 'NOT_READY' }])
      for (const dep of [deps.posted, deps.synced, deps.closed, deps.answered]) expect(dep).not.toHaveBeenCalled()
      expect(logs).toEqual(['[device] notice · not ready'])
    } finally { vi.useRealTimers() }
  })

  it('closes the cards its home names', async () => {
    const { deps, requests } = setup()
    expect(await requests.notice_close({ machineId: B, ids: [ID, '0a1b2c3e'] }, own, never)).toEqual({ closed: 1 })
    expect(deps.closed).toHaveBeenCalledWith(B, [ID, '0a1b2c3e'])
  })

  it('answers BAD_REQUEST to a frame past its bounds, or naming another machine, logged once a kind', async () => {
    const { deps, requests, logs } = setup()
    const ids = Array.from({ length: 41 }, (_, k) => k.toString(16).padStart(8, '0'))
    for (const [type, payload] of [
      ['notice_post', post({ cards: [card({ line: 'x'.repeat(240) })] })],
      ['notice_post', post({ kind: 'sync', held: ids })],
      ['notice_post', post({ machineId: C })],
      ['notice_close', { machineId: B, ids }],
      ['notice_close', { machineId: C, ids: [ID] }],
      ['notice_answer', { id: ID, reply: 'x'.repeat(NOTICE_REPLY_MAX_BYTES + 1) }],
      ['notice_answer', { id: ID, reply: 'Yes', close: true }],
    ] as const) {
      expect(await requests[type](payload, own, never), `${type} ${JSON.stringify(payload).slice(0, 60)}`).toEqual({ error: 'BAD_REQUEST' })
    }
    expect(logs).toEqual(['[device] notice · refused · malformed', '[device] notice · refused · mismatch'])
    for (const dep of [deps.posted, deps.synced, deps.closed, deps.answered]) expect(dep).not.toHaveBeenCalled()
  })

  // The lane asks once more after a session refusal the relay could forge (fleet.ts laneAsk), and the host reads that
  // second answer: the words go once, and both are answered as the first was.
  it('sends a host\'s Reply on a card once, answering the same again as the first, within the time a host waits for it', async () => {
    let send!: (outcome: NoticeAnswerOutcome) => void
    const answered = vi.fn(() => new Promise<NoticeAnswerOutcome>((resolve) => { send = resolve }))
    const { requests, at } = setup({ answered })
    const reply = { id: ID, reply: 'Yes' }
    const first = requests.notice_answer(reply, own, never)
    const again = requests.notice_answer(reply, own, never)
    send({ outcome: 'sent' })
    expect(await first).toEqual({ outcome: 'sent' })
    expect(await again).toEqual({ outcome: 'sent' })
    at(NOTICE_POST_WAIT_MS - 1)
    expect(await requests.notice_answer(reply, own, never)).toEqual({ outcome: 'sent' })
    expect(answered).toHaveBeenCalledTimes(1)
    expect(answered).toHaveBeenCalledWith(B, reply)
    // Past it, the card's own state answers: a card replied to is gone.
    at(NOTICE_POST_WAIT_MS)
    void requests.notice_answer(reply, own, never)
    expect(answered).toHaveBeenCalledTimes(2)
  })

  it('closes a card once for a host\'s ✕ sent twice', async () => {
    const answered = vi.fn(async (): Promise<NoticeAnswerOutcome> => ({ outcome: 'closed' }))
    const { requests } = setup({ answered })
    const close = { id: ID, close: true }
    expect(await requests.notice_answer(close, own, never)).toEqual({ outcome: 'closed' })
    expect(await requests.notice_answer(close, own, never)).toEqual({ outcome: 'closed' })
    expect(answered).toHaveBeenCalledTimes(1)
  })

  // A ✕ is no Reply sent again: within the wait after a Reply on the card it is applied, not told the Reply's outcome.
  it('applies a ✕ that comes within the wait after a Reply on the same card', async () => {
    let send!: (outcome: NoticeAnswerOutcome) => void
    const answered = vi.fn((_from: string, answer: NoticeAnswer): Promise<NoticeAnswerOutcome> =>
      'close' in answer ? Promise.resolve({ outcome: 'closed' }) : new Promise((resolve) => { send = resolve }))
    const { requests } = setup({ answered })
    const reply = requests.notice_answer({ id: ID, reply: 'Yes' }, own, never)
    const close = requests.notice_answer({ id: ID, close: true }, own, never)
    send({ outcome: 'sent' })
    expect(await reply).toEqual({ outcome: 'sent' })
    expect(await close).toEqual({ outcome: 'closed' })
    expect(answered).toHaveBeenLastCalledWith(B, { id: ID, close: true })
  })

  it('forgets an answer not sent, so the person may try again, and keeps one that failed as it went', async () => {
    const outcomes: Array<() => Promise<NoticeAnswerOutcome>> = [
      async () => ({ outcome: 'not sent', message: 'api did not answer.' }),
      async () => { throw new Error('lost') },
    ]
    const answered = vi.fn(() => outcomes.shift()!())
    const { requests } = setup({ answered })
    const reply = { id: ID, reply: 'Yes' }
    expect(await requests.notice_answer(reply, own, never)).toEqual({ outcome: 'not sent', message: 'api did not answer.' })
    // A throw may have sent the words (cable/replySends.ts): never sent again.
    await expect(requests.notice_answer(reply, own, never)).rejects.toThrow('lost')
    await expect(requests.notice_answer(reply, own, never)).rejects.toThrow('lost')
    expect(answered).toHaveBeenCalledTimes(2)
  })

  it('answers each host and each card on its own, keeping forty answers at most', async () => {
    const answered = vi.fn(async (): Promise<NoticeAnswerOutcome> => ({ outcome: 'sent' }))
    const { requests } = setup({ answered, linked: () => true })
    const ids = Array.from({ length: 41 }, (_, k) => k.toString(16).padStart(8, '0'))
    for (const id of ids) await requests.notice_answer({ id, reply: 'Yes' }, own, never)
    await requests.notice_answer({ id: ids[1], reply: 'Yes' }, from(C), never)
    expect(answered).toHaveBeenCalledTimes(42)
    // The oldest went for the forty-first, the next for C's answer, and the third is still kept.
    await requests.notice_answer({ id: ids[2], reply: 'Yes' }, own, never)
    expect(answered).toHaveBeenCalledTimes(42)
    await requests.notice_answer({ id: ids[1], reply: 'Yes' }, own, never)
    await requests.notice_answer({ id: ids[0], reply: 'Yes' }, own, never)
    expect(answered).toHaveBeenCalledTimes(44)
  })
})

describe('answerNotice', () => {
  const pin: ReplyPin = { id: ID, agentId: AGENT, engine: 'claude', session: 'claude:s1', line: 'Waiting · Merge it?', at: 1 }
  const open: NeedCard = { id: ID, agentId: AGENT, line: 'Waiting · Merge it?', kind: 'waiting', host: 'harness', at: 1 }
  function desk(pinned: PinAnswer = { ok: true, pin }, sent: SendOutcome = { ok: true }, cards: NeedCard[] = [open]) {
    const notices = { open: vi.fn(() => cards), pin: vi.fn(() => pinned), ignored: vi.fn(() => true) }
    const replies = { voice: vi.fn(async () => sent) }
    return { notices, replies, answer: (answer: NoticeAnswer) => answerNotice(notices, replies, answer) }
  }

  // The host drops its row on `closed`: a card gone here is never tried again there (final review).
  it('answers closed for a card it no longer holds, sending nothing', async () => {
    const { notices, replies, answer } = desk(undefined, undefined, [])
    expect(await answer({ id: ID, reply: 'Yes' })).toEqual({ outcome: 'closed' })
    expect(await answer({ id: ID, close: true })).toEqual({ outcome: 'closed' })
    expect(notices.ignored).not.toHaveBeenCalled()
    expect(replies.voice).not.toHaveBeenCalled()
  })

  // A pick is on a linked computer's menu row (#5683), never on a card: under a card's id it still pins and sends nothing.
  it('answers closed to a pick, sending nothing', async () => {
    const { notices, replies, answer } = desk()
    expect(await answer({ id: ID, pick: 'wait' })).toEqual({ outcome: 'closed' })
    expect(notices.pin).not.toHaveBeenCalled()
    expect(notices.ignored).not.toHaveBeenCalled()
    expect(replies.voice).not.toHaveBeenCalled()
  })

  it('closes a card for a ✕', async () => {
    const { notices, replies, answer } = desk()
    expect(await answer({ id: ID, close: true })).toEqual({ outcome: 'closed' })
    expect(notices.ignored).toHaveBeenCalledWith(ID)
    expect(replies.voice).not.toHaveBeenCalled()
  })

  it.each<[string, SendOutcome, NoticeAnswerOutcome]>([
    ['sent', { ok: true }, { outcome: 'sent' }],
    ['held for a busy agent', { ok: true, queued: true }, { outcome: 'held' }],
    ['not sent', { ok: false, message: 'api did not answer.' }, { outcome: 'not sent', message: 'api did not answer.' }],
    ['not sent with no words', { ok: false }, { outcome: 'not sent' }],
  ])('sends a Reply as a press here does, and says how it went: %s', async (_, sent, outcome) => {
    const { notices, replies, answer } = desk(undefined, sent)
    expect(await answer({ id: ID, reply: 'Yes' })).toEqual(outcome)
    expect(notices.pin).toHaveBeenCalledWith(ID, AGENT)
    expect(replies.voice).toHaveBeenCalledWith(pin, 'Yes')
  })

  // A card held here that takes no Reply (a proceeding one, one from no session): it stays, so it is not closed there.
  it.each<[PinAnswer, string]>([
    [{ ok: false, why: 'gone' }, 'Answered elsewhere.'],
    [{ ok: false, why: 'sending' }, 'Still sending.'],
  ])('sends nothing for a card it cannot pin: %j', async (pinned, message) => {
    const { replies, answer } = desk(pinned)
    expect(await answer({ id: ID, reply: 'Yes' })).toEqual({ outcome: 'not sent', message })
    expect(replies.voice).not.toHaveBeenCalled()
  })
})

describe('laneAsks', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const lane = (answer: LaneAnswer) => ({ laneAsk: vi.fn(async () => answer) })

  it('gives the far side\'s answer, and fails a refusal with its code', async () => {
    const ok = lane({ ok: true, answer: { taken: [ID] } })
    expect(await laneAsks(ok)(B, 'notice_post', { kind: 'post' }, 15_000)).toEqual({ taken: [ID] })
    expect(ok.laneAsk).toHaveBeenCalledWith(B, 'notice_post', { kind: 'post' }, 15_000)
    await expect(laneAsks(lane({ ok: false, error: 'NOT_ALLOWED' }))(B, 'notice_close', {}, 15_000)).rejects.toThrow('NOT_ALLOWED')
    await expect(laneAsks(null)(B, 'notice_close', {}, 15_000)).rejects.toThrow(FLEET_UNAVAILABLE)
  })

  it('reaches a post and a sync as their failure: the host missed, the refusal logged by its kind', async () => {
    const ask = laneAsks(lane({ ok: false, error: 'NOT_ALLOWED' }))
    const logs: string[] = []
    const posts = new NoticePosts({
      hosts: () => [{ machineId: B, name: 'Studio' }], noDial: () => {}, ask, open: () => [], self: () => SELF, now: () => 0,
      setTimer: (ms, run) => { const timer = setTimeout(run, ms); return { cancel: () => clearTimeout(timer) } },
      log: (line) => { logs.push(line) },
    })
    expect(await posts.post(card())).toEqual({ taken: false, limited: false, missed: ['Studio'] })
    const syncs = new NoticeSyncs({
      machines: () => [{ machineId: B, name: 'Studio' }], dialHere: () => true, held: () => [],
      ask: (machineId, payload, timeoutMs) => ask(machineId, 'notice_post', payload, timeoutMs),
      apply: vi.fn(), self: () => SELF, now: () => 0, log: (line) => { logs.push(line) },
    })
    syncs.attached()
    await vi.advanceTimersByTimeAsync(0)
    expect(logs).toEqual(['[device] notice · post · NOT_ALLOWED', '[device] notice · sync · not_allowed'])
  })
})

describe('postCard', () => {
  const need: NeedCard = { id: ID, agentId: AGENT, line: 'Waiting · Merge it?', kind: 'waiting', host: 'harness', engine: 'codex', at: 1 }

  it('carries a card open here as a host reads it', () => {
    expect(postCard({ ...need, full: 'Waiting · Merge it? The tests pass.' }, 'api', false)).toEqual({
      id: ID, kind: 'waiting', line: 'Waiting · Merge it?', full: 'Waiting · Merge it? The tests pass.', sound: false,
      agent: { id: AGENT, name: 'api', engine: 'codex', pane: true },
    })
    expect(postCard({ ...need, host: 'herdr', engine: undefined }, undefined, true)).toEqual({
      id: ID, kind: 'waiting', line: 'Waiting · Merge it?', sound: true, agent: { id: AGENT, name: 'An agent', pane: false },
    })
  })

  // A host refuses a longer name with the whole post (noticeFrames.ts).
  it('cuts the agent\'s name to what a host takes', () => {
    const long = 'ạ'.repeat(NOTICE_NAME_MAX + 1)
    expect(postCard(need, long, false).agent.name).toBe('ạ'.repeat(NOTICE_NAME_MAX))
  })
})
