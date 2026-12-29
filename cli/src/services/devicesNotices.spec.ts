import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Asker } from '../core/api.js'
import type { NeedCard, PinAnswer, ReplyPin } from '../cable/notices.js'
import { NOTICE_NAME_MAX, NOTICE_REPLY_MAX_BYTES, type NoticeAnswer, type NoticeAnswerOutcome, type NoticePostCard } from '../cable/noticeFrames.js'
import { NOTICE_POST_WAIT_MS, NoticePosts, rowKindOf } from '../cable/noticePosts.js'
import { NoticeSyncs } from '../cable/noticeSyncs.js'
import type { SendOutcome } from '../cable/cableSession.js'
import type { RowKind } from '../cable/noticeFrames.js'
import { Needs } from '../cable/needs.js'
import { HELD_LINES } from '../cable/paneDelivery.js'
import {
  answerNotice, answerRow, deviceNoticeRequests, laneAsks, NOTICE_SELF_WAIT_MS, postAgent, postCard, type DeviceNoticesDeps, type RowPresses,
} from './devicesNotices.js'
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
const ROW = 'u0a1b2c3d'
const MENU = 'q0a1b2c3d'
const row = { id: ROW, kind: 'quota', line: 'Usage limit · resets 3:50pm', where: 'Harness', act: 'v', sound: true,
  agent: { id: AGENT, name: 'api', engine: 'claude', pane: true } }

/** The handlers over a computer whose list holds B, C (unpinned) and itself, with each dep recorded. */
function setup(over: Partial<DeviceNoticesDeps> = {}) {
  let at = 0
  const logs: string[] = []
  const deps: DeviceNoticesDeps = {
    self: () => SELF,
    listed: (machineId) => [B, C, SELF].includes(machineId),
    unlisted: vi.fn(),
    linked: (machineId) => machineId === B,
    posted: vi.fn(() => ({ taken: [ID], limited: [], dial: true })),
    synced: vi.fn(() => ({ post: { kind: 'post' as const, machineId: SELF, restored: true, cards: [], rows: [] }, gone: [ID], goneRows: [] })),
    closed: vi.fn(() => 1),
    answered: vi.fn(async () => ({ outcome: 'sent' as const })),
    chief: vi.fn(async () => ({ chief: {} })),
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
    expect(deps.synced).toHaveBeenCalledWith(B, { kind: 'sync', machineId: B, held: [ID] })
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

  // A linked computer's own Needs you rows (#5683) take the cards' two paths: a post that carries them, and a close that
  // names them.
  it('takes a post of rows alone, and closes the rows their home names', async () => {
    const { deps, requests } = setup()
    expect(await requests.notice_post(post({ cards: [], rows: [row] }), own, never)).toEqual({ taken: [ID], limited: [], dial: true })
    expect(deps.posted).toHaveBeenCalledWith(B, { kind: 'post', machineId: B, restored: false, cards: [], rows: [row] })
    expect(await requests.notice_close({ machineId: B, ids: [ROW, ID] }, own, never)).toEqual({ closed: 1 })
    expect(deps.closed).toHaveBeenCalledWith(B, [ROW, ID])
  })

  it('takes a post but for its rows of a later CLI\'s kinds, said once a frame in fixed words', async () => {
    const { deps, requests, logs } = setup()
    const later = { ...row, id: 'x0a1b2c3d', kind: 'later', line: 'words of a later CLI' }
    const rows = [later, row, { ...later, id: 'x0a1b2c3e' }]
    expect(await requests.notice_post(post({ rows }), own, never)).toEqual({ taken: [ID], limited: [], dial: true })
    expect(deps.posted).toHaveBeenCalledWith(B, expect.objectContaining({ cards: [card()], rows: [row] }))
    expect(logs).toEqual(['[device] notice · row · unknown kind'])
    await requests.notice_post(post({ rows }), own, never)
    expect(logs).toHaveLength(2)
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

  // A row's id, unlike a card's, outlives what it asked: a wait keeps it through its prompts, a queued question through the
  // ones that follow it, a pane dialog asked again has it again. A ✕ on it is not the last one sent again.
  describe('a ✕ on a row', () => {
    /** This computer's rows behind the requests, every ✕ it clears counted. */
    function rowsHere() {
      let made = 0
      const needs = new Needs({
        cards: () => [], remote: () => [], remoteRows: () => [], listed: () => true, voice: () => true, clarify: () => false,
        zone: () => ({ h24: false, offsetMin: () => 0 }), place: () => 'Ghostty', engineOf: () => 'claude', claimed: () => false, now: () => 0, clock: () => 0,
        uuid: () => `${(++made).toString(16).padStart(8, '0')}-`, rules: { clarify: false },
        times: { knows: () => false, opened: (_key, _what, at) => at, moved: () => {}, closed: () => {} },
      })
      const ignore = vi.fn<RowPresses['ignore']>((id, kind) => needs.ignore(id, kind === 'wait' ? 'wait' : 'pane'))
      const presses: RowPresses = {
        open: (id) => {
          const open = needs.rows(true).find((each) => each.id === id)
          const kind = open && rowKindOf(open)
          return kind && { kind, agentId: open.agentId }
        },
        pin: needs.quotaPin.bind(needs), pick: () => false, ignore,
      }
      const { requests } = setup({ answered: (_from, answer) => answerRow(presses, { voice: vi.fn() }, answer) })
      const ids = () => needs.rows(true).map(({ id }) => id)
      return { needs, ignore, ids, close: (id: string) => requests.notice_answer({ id, close: true }, own, never) }
    }
    const prompt = (needs: Needs, n: number) => needs.waits(new Map([[AGENT, { text: `Run ${n}`, prompt: n }]]), false, false, new Set())

    it.each<[string, (needs: Needs, n: number) => void]>([
      ['a wait\'s next prompt', prompt],
      ['a queued question that follows', (needs, n) => { needs.pane(AGENT, `request-${n}`, `Question ${n}`, 'question', { follows: true }) }],
      ['a pane dialog asked again', (needs) => { needs.paneClosed(AGENT); needs.pane(AGENT, 'request-1', 'A dialog', 'dialog') }],
    ])('clears it each time it is back under its id: %s', async (_, ask) => {
      const { needs, ids, close } = rowsHere()
      ask(needs, 1)
      const [id] = ids()
      expect(await close(id)).toEqual({ outcome: 'closed' })
      expect(ids()).toEqual([])
      ask(needs, 2)
      expect(ids()).toEqual([id])
      expect(await close(id)).toEqual({ outcome: 'closed' })
      expect(ids()).toEqual([])
    })

    // The lane's second ask of one ✕ (fleet.ts laneAsk): the row is gone as the first is read, so it finds none.
    it('clears it once when one ✕ comes twice, answering both closed', async () => {
      const { needs, ignore, ids, close } = rowsHere()
      prompt(needs, 1)
      const [id] = ids()
      expect(await Promise.all([close(id), close(id)])).toEqual([{ outcome: 'closed' }, { outcome: 'closed' }])
      expect(await close(id)).toEqual({ outcome: 'closed' })
      expect(ignore).toHaveBeenCalledTimes(1)
      expect(ids()).toEqual([])
    })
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

  // The lane's second ask of a pick (fleet.ts laneAsk) picks once: the menu's choice is typed into the pane once.
  it('picks once for a host\'s pick sent twice while the first waits', async () => {
    let pick!: (outcome: NoticeAnswerOutcome) => void
    const answered = vi.fn(() => new Promise<NoticeAnswerOutcome>((resolve) => { pick = resolve }))
    const { requests } = setup({ answered })
    const first = requests.notice_answer({ id: MENU, pick: 'wait' }, own, never)
    const again = requests.notice_answer({ id: MENU, pick: 'wait' }, own, never)
    pick({ outcome: 'sent' })
    expect(await Promise.all([first, again])).toEqual([{ outcome: 'sent' }, { outcome: 'sent' }])
    expect(answered).toHaveBeenCalledTimes(1)
  })

  // Upgrade types nothing, so a choice after it on the same row is the first typed (cable/needs.ts pick).
  it('applies another choice picked on the same row', async () => {
    const answered = vi.fn(async (): Promise<NoticeAnswerOutcome> => ({ outcome: 'sent' }))
    const { requests } = setup({ answered })
    await requests.notice_answer({ id: MENU, pick: 'upgrade' }, own, never)
    await requests.notice_answer({ id: MENU, pick: 'stop' }, own, never)
    expect(answered.mock.calls).toEqual([[B, { id: MENU, pick: 'upgrade' }], [B, { id: MENU, pick: 'stop' }]])
  })

  // A pick is no Reply sent again, nor a ✕: within the wait after either on the same row, it is applied, and the others
  // after it are too.
  it('keeps a pick apart from a Reply and a ✕ on the same row', async () => {
    // Each still on its way: one kept would answer the next.
    const answered = vi.fn((_from: string, _answer: NoticeAnswer) => new Promise<NoticeAnswerOutcome>(() => {}))
    const { requests } = setup({ answered })
    void requests.notice_answer({ id: MENU, reply: 'Yes' }, own, never)
    void requests.notice_answer({ id: MENU, pick: 'stop' }, own, never)
    void requests.notice_answer({ id: MENU, close: true }, own, never)
    expect(answered.mock.calls.map(([, answer]) => answer))
      .toEqual([{ id: MENU, reply: 'Yes' }, { id: MENU, pick: 'stop' }, { id: MENU, close: true }])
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
    return { notices, replies, answer: (answer: Parameters<typeof answerNotice>[2]) => answerNotice(notices, replies, answer) }
  }

  // The host drops its row on `closed`: a card gone here is never tried again there (final review).
  it('answers closed for a card it no longer holds, sending nothing', async () => {
    const { notices, replies, answer } = desk(undefined, undefined, [])
    expect(await answer({ id: ID, reply: 'Yes' })).toEqual({ outcome: 'closed' })
    expect(await answer({ id: ID, close: true })).toEqual({ outcome: 'closed' })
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

describe('answerRow', () => {
  const pin: ReplyPin = { id: ROW, agentId: AGENT, engine: 'claude', session: 'claude:s1', line: 'Usage limit · resets 3:50pm', at: 1, quota: true }
  /** This computer's rows, holding one of [kind] under every id, or none. */
  function desk(kind: RowKind | null, { pinned = { ok: true, pin }, picked = true, sent = { ok: true } }:
    { pinned?: PinAnswer; picked?: boolean; sent?: SendOutcome } = {}) {
    const rows = {
      open: vi.fn<RowPresses['open']>(() => kind === null ? undefined : { kind, agentId: AGENT }),
      pin: vi.fn<RowPresses['pin']>(() => pinned), pick: vi.fn<RowPresses['pick']>(() => picked), ignore: vi.fn<RowPresses['ignore']>(() => true),
    }
    const replies = { voice: vi.fn(async () => sent) }
    const pressed = () => [rows.pin, rows.pick, rows.ignore, replies.voice].filter((press) => press.mock.calls.length > 0)
    return { rows, replies, pressed, answer: (answer: NoticeAnswer) => answerRow(rows, replies, answer) }
  }

  // The host drops its row on `closed`: a row gone here is never tried again there.
  it.each<NoticeAnswer>([{ id: ROW, reply: 'Yes' }, { id: ROW, close: true }, { id: MENU, pick: 'wait' }])(
    'answers closed for a row it no longer holds, pressing nothing: %j', async (press) => {
      const { rows, pressed, answer } = desk(null)
      expect(await answer(press)).toEqual({ outcome: 'closed' })
      expect(rows.open).toHaveBeenCalledWith(press.id)
      expect(pressed()).toEqual([])
    })

  it.each<RowKind>(['wait', 'question', 'menu', 'dialog', 'quota', 'stopped'])('clears a %s row for a ✕, as a dial\'s ✕ here', async (kind) => {
    const { rows, replies, answer } = desk(kind)
    expect(await answer({ id: ROW, close: true })).toEqual({ outcome: 'closed' })
    expect(rows.ignore).toHaveBeenCalledWith(ROW, kind)
    expect(replies.voice).not.toHaveBeenCalled()
  })

  // Cleared already (a dial's ✕ here came first): the row is no longer the person's to answer, so the host drops it.
  it('answers closed for a ✕ on a row cleared already', async () => {
    const { rows, answer } = desk('stopped')
    rows.ignore.mockReturnValue(false)
    expect(await answer({ id: ROW, close: true })).toEqual({ outcome: 'closed' })
  })

  it.each<[string, SendOutcome, NoticeAnswerOutcome]>([
    ['sent', { ok: true }, { outcome: 'sent' }],
    ['held for a busy agent', { ok: true, queued: true }, { outcome: 'held' }],
    ['not sent', { ok: false, message: 'api did not answer.' }, { outcome: 'not sent', message: 'api did not answer.' }],
  ])('sends a Reply on a quota row as a press here does, and says how it went: %s', async (_, sent, outcome) => {
    const { rows, replies, answer } = desk('quota', { sent })
    expect(await answer({ id: ROW, reply: 'Go on' })).toEqual(outcome)
    expect(rows.pin).toHaveBeenCalledWith(ROW, AGENT)
    expect(replies.voice).toHaveBeenCalledWith(pin, 'Go on')
  })

  // A quota row that takes no Reply now (its stop named no session, or an answer to it is on its way): it stays.
  it.each<[PinAnswer, string]>([
    [{ ok: false, why: 'gone' }, 'Answered elsewhere.'],
    [{ ok: false, why: 'sending' }, 'Still sending.'],
  ])('sends nothing for a quota row it cannot pin: %j', async (pinned, message) => {
    const { replies, answer } = desk('quota', { pinned })
    expect(await answer({ id: ROW, reply: 'Go on' })).toEqual({ outcome: 'not sent', message })
    expect(replies.voice).not.toHaveBeenCalled()
  })

  it.each<[boolean, NoticeAnswerOutcome]>([[true, { outcome: 'sent' }], [false, { outcome: 'not sent' }]])(
    'picks the menu\'s choice as a dial\'s Send here: taken %s', async (picked, outcome) => {
      const { rows, replies, answer } = desk('menu', { picked })
      expect(await answer({ id: MENU, pick: 'upgrade' })).toEqual(outcome)
      expect(rows.pick).toHaveBeenCalledWith(MENU, 'upgrade')
      expect(replies.voice).not.toHaveBeenCalled()
    })

  // The answer rule (#5640): a dial elsewhere answers a quota row's Reply, the menu's pick and a ✕, and nothing else.
  it.each<[RowKind, NoticeAnswer]>([
    ...(['wait', 'question', 'menu', 'dialog', 'stopped'] as const).map((kind): [RowKind, NoticeAnswer] => [kind, { id: ROW, reply: 'Yes' }]),
    ...(['wait', 'question', 'dialog', 'quota', 'stopped'] as const).map((kind): [RowKind, NoticeAnswer] => [kind, { id: ROW, pick: 'wait' }]),
  ])('presses nothing on a %s row for %j', async (kind, press) => {
    const { pressed, answer } = desk(kind)
    expect(await answer(press)).toEqual({ outcome: 'not sent', message: HELD_LINES.question })
    expect(pressed()).toEqual([])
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
      log: (line) => { logs.push(line) }, syncRows: () => ({ rows: [], gone: [] }),
    })
    expect(await posts.post(card())).toEqual({ taken: false, limited: false, missed: ['Studio'] })
    const syncs = new NoticeSyncs({
      machines: () => [{ machineId: B, name: 'Studio' }], dialHere: () => true, held: () => [], heldRows: () => [],
      ask: (machineId, payload, timeoutMs) => ask(machineId, 'notice_post', payload, timeoutMs),
      apply: vi.fn(), self: () => SELF, now: () => 0, log: (line) => { logs.push(line) },
    })
    syncs.attached()
    await vi.advanceTimersByTimeAsync(0)
    expect(logs).toEqual(['[device] notice · post · NOT_ALLOWED', '[device] notice · sync · not_allowed'])
  })
})

describe('a computer that is not in the list', () => {
  it('has the list read, for the next time it asks; one that is refused for another reason does not', async () => {
    const listed = new Set([B, C]), { deps, requests } = setup({ listed: (id) => listed.has(id), linked: () => true })
    expect(await requests.notice_post(post(), from(C), never)).not.toEqual({ error: 'NOT_ALLOWED' })
    expect(deps.unlisted).not.toHaveBeenCalled()
    expect(await requests.notice_post(post({ machineId: 'machine-z' }), from('machine-z'), never)).toEqual({ error: 'NOT_ALLOWED' })
    expect(await requests.notice_post(post(), { local: true, owner: true }, never)).toEqual({ error: 'NOT_ALLOWED' })
    expect(deps.unlisted).toHaveBeenCalledOnce()
    listed.add('machine-z')
    expect(await requests.notice_post(post({ machineId: 'machine-z' }), from('machine-z'), never)).not.toEqual({ error: 'NOT_ALLOWED' })
  })
})

describe('what another computer\'s Chief says', () => {
  it('goes to this one\'s from a computer of the account alone, and is no card', async () => {
    const { deps, requests } = setup()
    const said = { me: 'aaaaaaaa' }
    expect(await requests.notice_post({ chief: said }, from(B), never)).toEqual({ chief: {} })
    expect(deps.chief).toHaveBeenCalledWith(B, said)
    for (const asker of [from(C), from(SELF), { ...own, accountOwner: false }, { local: true, owner: true }]) expect(await requests.notice_post({ chief: said }, asker, never)).toEqual({ error: 'NOT_ALLOWED' })
    expect(deps.chief).toHaveBeenCalledOnce()
    expect(deps.posted).not.toHaveBeenCalled()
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

describe('postAgent', () => {
  // A host refuses a longer name with the whole post (noticeFrames.ts), its rows with it.
  it('cuts a 70-letter name to 64', () => {
    expect(postAgent(AGENT, 'a'.repeat(70), 'claude', true)).toEqual({ id: AGENT, name: 'a'.repeat(64), engine: 'claude', pane: true })
  })

  // A host refuses an engine it does not take with the whole post: a row's agent may run any engine (needs.ts NeedRow).
  it('names only the engines a host takes, and an agent with no name', () => {
    expect(postAgent(AGENT, undefined, 'codex', false)).toEqual({ id: AGENT, name: 'An agent', engine: 'codex', pane: false })
    expect(postAgent(AGENT, 'api', 'opencode', true)).toEqual({ id: AGENT, name: 'api', pane: true })
    expect(postAgent(AGENT, 'api', undefined, true)).toEqual({ id: AGENT, name: 'api', pane: true })
  })
})
