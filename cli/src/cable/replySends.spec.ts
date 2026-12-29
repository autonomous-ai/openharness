import { describe, expect, it } from 'vitest'
import { composeNotice, NOTICE_FULL, NOTICE_HOUR_MAX, NOTICE_HOUR_MS } from '../lib/dialNotice.js'
import type { SendOutcome } from './cableSession.js'
import type { SendKind } from './hosts/types.js'
import { replyQuote } from './noticeReply.js'
import type { NoticeRules } from './noticeRules.js'
import { cardId, Notices, type ReplyPin, type StoredNotice } from './notices.js'
import type { DeviceTell } from './outsideHolds.js'
import { ReplySends, type ReplySendsDeps } from './replySends.js'

const NOW = 1_800_000_000_000
const MIN = 60_000
const ASK = 'Waiting · Merge it? · Suggest: merge'
const ASK_2 = 'Waiting · Deploy it?'
const CHANGED = { ok: false, message: 'Not sent. Its session changed.' }
const NOT_SENT = { ok: false, message: 'Not sent. Try again.' }
const SENDING = { ok: false, message: 'Still sending.' }
const ELSEWHERE = { ok: false, message: 'Answered elsewhere.' }
/** The rules as they ship, and with Clarify on. */
const OFF: NoticeRules = { clarify: false }
const ON: NoticeRules = { clarify: true }

/** The desk as it really is, with the agents that ring it, and a route whose every answer the test gives: outside Harness
 *  `a` is Claude Code's, `b` Codex's and `n` a caller with no session; `h` is Claude Code's in a Harness pane, and `o`
 *  rings from h's session before any list holds it there. */
function rig(rules = OFF, restored: StoredNotice[] = []) {
  const state = { clock: NOW, uuids: 0, listThrows: false, endThrows: false }
  /** Whether a Clarify's turn can be told for an agent, asked each time. */
  let takes: () => boolean = () => true
  /** The sentence the agent's source answers its voice with, asked each time; none, as for a route that reaches it. */
  let refuses: (agentId: string) => string | undefined = () => undefined
  /** The wait for a route that may still come for the agent, asked each time; none, as for a route that will not. */
  let soon: (agentId: string) => Promise<unknown> | undefined = () => undefined
  /** What was asked of the desk, the list and the route, in order. */
  const steps: string[] = []
  /** Each card that went, and why. */
  const ends: string[][] = []
  const sent: Array<[agentId: string, text: string, what: SendKind]> = []
  /** The device each send named, told later of words held for a busy agent. */
  const tells: Array<DeviceTell | undefined> = []
  /** The cards the desk asked on the dials, so rang, by their ids. */
  const rang: string[] = []
  /** Each quota row a Voice's words reached, as [agentId, id] (#5343). */
  const quotas: Array<[agentId: string, id: string]> = []
  /** The sends it has yet to answer, oldest first, unless [route] answers by itself. */
  const owed: Array<(outcome: SendOutcome) => void> = []
  let route: (() => SendOutcome | Promise<SendOutcome>) | undefined
  const listed = new Map<string, { session?: string; live: boolean; name: string }>([
    ['a', { session: 'claude:S1', live: true, name: 'api' }], ['b', { session: 'codex:T1', live: true, name: 'web' }],
    ['h', { session: 'claude:H1', live: true, name: 'docs' }],
  ])
  const keys: Record<string, string[]> = { a: ['claude:S1'], b: ['codex:T1'], h: ['claude:H1'], n: [], o: ['claude:H1'] }
  const notices = new Notices({
    connected: () => true,
    resolve: ({ sessionId }) => sessionId === 'o'
      ? { agentId: 'o', keys: keys.o, host: '', who: { name: 'docs', engine: 'claude', machine: 'Mac' } }
      : { agentId: sessionId!, keys: keys[sessionId!], host: sessionId === 'h' ? 'harness' : 'ghostty' },
    held: () => false,
    clarifying: () => false,
    ask: (_, id) => { rang.push(cardId(id)) },
    close: () => {},
    uuid: () => `${String(++state.uuids).padStart(8, '0')}-1111-4111-8111-111111111111`,
    now: () => state.clock,
    clock: () => state.clock,
    changed: () => {},
    count: () => {},
    restored,
    log: () => {},
    redraw: () => {},
    hold: () => {},
    after: () => () => {},
    closed: (agentId, { id }, end) => {
      ends.push([agentId, id, end])
      if (state.endThrows) throw new Error('the end')
    },
    moved: () => {},
    away: () => {},
  })
  /** What a press asked of the desk, every call by its name, in order. */
  const asked: string[] = []
  const watched = new Proxy(notices, {
    get: (of, name: keyof ReplySendsDeps['notices']) => (...given: [id: string, agentId: string]) => {
      asked.push(name)
      // Its looks at a card change nothing.
      if (name !== 'card' && name !== 'pin') steps.push(name)
      const told = (of[name] as (...args: string[]) => unknown).apply(of, given)
      if (name !== 'claim' || !told) return told
      return () => {
        steps.push('release')
        ;(told as () => void)()
      }
    },
  })
  const sends = new ReplySends({
    notices: watched,
    rules,
    used: () => { steps.push('used') },
    takesClarify: (agentId) => {
      steps.push(`takes ${agentId}`)
      return takes()
    },
    refusal: (agentId) => refuses(agentId),
    routeSoon: (agentId) => {
      steps.push('soon')
      return soon(agentId)
    },
    listed: (agentId) => {
      steps.push('listed')
      if (state.listThrows) throw new Error('the list')
      return listed.get(agentId)
    },
    send: (agentId, text, what, tell) => {
      steps.push('send')
      sent.push([agentId, text, what])
      tells.push(tell)
      return route ? route() : new Promise((answer) => { owed.push(answer) })
    },
    clock: () => state.clock,
    quotaReplied: (agentId, id) => {
      steps.push('quotaReplied')
      quotas.push([agentId, id])
    },
  })
  /** A notice of [agentId] now, with the whole text [full] when the line cut it, and what the desk says of it. */
  const again = (agentId = 'a', line = ASK, full?: string) =>
    notices.notify({
      text: line, ...(full !== undefined && { full }), engine: agentId === 'b' ? 'codex' : 'claude', sessionId: agentId,
    })
  /** A card of [agentId], a minute after the last one: its id. */
  const ring = (agentId = 'a', line = ASK, full?: string): string => {
    state.clock += MIN
    return again(agentId, line, full).card!.id
  }
  /** A notice of [agentId] now, of a line no card of it holds: whether its card rang or the limits made it quiet. */
  const sounds = (agentId = 'a', line = ASK_2): 'rang' | 'quiet' => {
    const { result, card, same } = again(agentId, line)
    if (result !== 'shown' || !card || same) throw new Error(`no new card: ${result}`)
    return rang.includes(card.id) ? 'rang' : 'quiet'
  }
  return {
    notices, sends, state, steps, asked, ends, sent, tells, listed, ring, again, sounds, quotas,
    /** What a press on that card answers, as its recording begins. */
    pin: (id: string, agentId = 'a'): ReplyPin => {
      const pinned = notices.pin(id, agentId)
      if (!pinned.ok) throw new Error(`no pin: ${pinned.why}`)
      return pinned.pin
    },
    cards: (agentId = 'a') => notices.list({ agentId, keys: [] }).map(({ id }) => id),
    /** The route answers the oldest send it still owes one. */
    answer: (outcome: SendOutcome) => owed.shift()!(outcome),
    /** From here the route answers by itself. */
    routed: (run: NonNullable<typeof route>) => { route = run },
    /** From here that says whether a Clarify's turn can be told, each time it is asked. */
    taking: (run: typeof takes) => { takes = run },
    /** From here that is the sentence the agent's source answers its voice with. */
    refusing: (run: typeof refuses) => { refuses = run },
    /** From here that is the wait for a route that may still come. */
    awaiting: (run: typeof soon) => { soon = run },
  }
}

/** Whether [voice] has answered by now, with every answer the route gave already told. */
const settled = async (voice: Promise<unknown>): Promise<boolean> => {
  let done = false
  voice.then(() => { done = true }, () => { done = true })
  await new Promise((next) => setImmediate(next))
  return done
}

// Diego, 2026-11-30 (docs/plans/2026-11-30-notice-reply-design.md, "The pin" and "Two cards, two dials, two presses"): a
// Voice that answers a card goes to the session that rang it and to no other, once, and its card goes when the words
// reached it and not on a guess.
describe('a Voice that answers a card', () => {
  it('is the words, then the pinned notice quoted, for its agent alone', async () => {
    const { sends, ring, pin, sent, routed, state } = rig()
    routed(() => ({ ok: true }))
    const pinned = pin(ring())
    state.clock += 5 * MIN
    expect(await sends.voice(pinned, 'Yes, merge it')).toEqual({ ok: true })
    expect(sent).toEqual([['a',
      'Yes, merge it\n\nMy reply to your dial notice 00000001, asked 5 min ago:\n> "Waiting · Merge it? · Suggest: merge"',
      'card']])
  })

  it('goes to Codex the same way', async () => {
    const { sends, ring, pin, sent, routed } = rig()
    routed(() => ({ ok: true }))
    expect(await sends.voice(pin(ring('b', 'The tests pass'), 'b'), 'Good')).toEqual({ ok: true })
    expect(sent).toEqual([['b', 'Good\n\nMy reply to your dial notice 00000001, asked just now:\n> "The tests pass"', 'card']])
  })

  // Anything between the list's answer and the route could put another session behind the agent.
  it('claims its card, asks the list once and calls the route, all in the call\'s own tick', async () => {
    const { sends, ring, pin, steps, answer } = rig()
    const voice = sends.voice(pin(ring()), 'Yes')
    expect(steps).toEqual(['claim', 'listed', 'send'])
    answer({ ok: true })
    await voice
    // The card goes before its claim does, so no press comes between the two.
    expect(steps).toEqual(['claim', 'listed', 'send', 'replied', 'release'])
  })

  it('that reached its agent takes that card alone, answered by voice', async () => {
    const { sends, ring, pin, notices, ends, cards, answer } = rig()
    const first = ring()
    const second = ring('a', ASK_2)
    const voice = sends.voice(pin(second), 'Yes')
    expect(cards()).toEqual([first, second])
    answer({ ok: true })
    expect(await voice).toEqual({ ok: true })
    expect(cards()).toEqual([first])
    expect(ends).toEqual([['a', second, 'replied']])
    expect(notices.closes().voice).toBe(1)
  })

  describe('goes to the session that rang, or to none', () => {
    it.each<[string, { session?: string; live: boolean; name: string } | undefined]>([
      ['another session of its engine', { session: 'claude:S2', live: true, name: 'api' }],
      ['one whose id only starts the same', { session: 'claude:S10', live: true, name: 'api' }],
      ['one that differs in case alone', { session: 'claude:s1', live: true, name: 'api' }],
      ['the same id of another engine', { session: 'codex:S1', live: true, name: 'api' }],
      ['an id with no engine', { session: 'S1', live: true, name: 'api' }],
      ['no session known', { live: true, name: 'api' }],
      ['that session, ended', { session: 'claude:S1', live: false, name: 'api' }],
      ['another session, ended', { session: 'claude:S2', live: false, name: 'api' }],
      ['no agent', undefined],
    ])('%s is behind the agent id by then: nothing is sent, and the card stays', async (_, now) => {
      const { sends, ring, pin, notices, listed, steps, sent, ends, cards } = rig()
      const id = ring()
      const pinned = pin(id)
      if (now) listed.set('a', now)
      else listed.delete('a')
      expect(await sends.voice(pinned, 'Yes')).toEqual(CHANGED)
      expect(sent).toEqual([])
      expect(steps).toEqual(['claim', 'listed', 'release'])
      expect(ends).toEqual([])
      expect(cards()).toEqual([id])
      expect(notices.pin(id, 'a')).toEqual({ ok: true, pin: pinned })
    })

    it('a press after it went back to its session goes', async () => {
      const { sends, ring, pin, listed, sent, routed } = rig()
      routed(() => ({ ok: true }))
      const pinned = pin(ring())
      listed.set('a', { session: 'claude:S2', live: true, name: 'api' })
      expect(await sends.voice(pinned, 'Yes')).toEqual(CHANGED)
      listed.set('a', { session: 'claude:S1', live: true, name: 'api' })
      expect(await sends.voice(pinned, 'Yes')).toEqual({ ok: true })
      expect(sent.map(([agentId]) => agentId)).toEqual(['a'])
    })

    // The list is asked for the agent the card rang from: one that is on it, for another session, is nobody's answer.
    it('a session listed under another agent id is not its', async () => {
      const { sends, ring, pin, listed, sent } = rig()
      const pinned = pin(ring())
      listed.set('a', { session: 'claude:S2', live: true, name: 'api' })
      listed.set('b', { session: 'claude:S1', live: true, name: 'api' })
      expect(await sends.voice(pinned, 'Yes')).toEqual(CHANGED)
      expect(sent).toEqual([])
    })

    // What comes later cannot take the words back: they went to the session that rang.
    it('another session once the words are on their way changes nothing, and nothing asks again', async () => {
      const { sends, ring, pin, listed, steps, ends, answer } = rig()
      const id = ring()
      const voice = sends.voice(pin(id), 'Yes')
      listed.set('a', { session: 'claude:S2', live: true, name: 'api' })
      answer({ ok: true })
      expect(await voice).toEqual({ ok: true })
      expect(steps.filter((step) => step === 'listed')).toHaveLength(1)
      expect(ends).toEqual([['a', id, 'replied']])
    })
  })

  describe('is one send a card', () => {
    it('a second press while the first is on its way is told so, and sends nothing', async () => {
      const { sends, ring, pin, steps, sent, cards, answer } = rig()
      const id = ring()
      const [one, other] = [pin(id), pin(id)]
      const first = sends.voice(one, 'Yes')
      steps.length = 0
      expect(await sends.voice(other, 'No')).toEqual(SENDING)
      // It had no claim, so it lets go of none: a third is told the same.
      expect(await sends.voice(other, 'Wait')).toEqual(SENDING)
      expect(steps).toEqual(['claim', 'claim'])
      answer({ ok: true })
      expect(await first).toEqual({ ok: true })
      expect(sent.map(([, text]) => text.split('\n')[0])).toEqual(['Yes'])
      expect(cards()).toEqual([])
    })

    // Two dials that recorded at once: the later one's words are the person's too, and go as pinned.
    it('a press whose card the first one closed goes once the first has answered', async () => {
      const { sends, ring, pin, sent, ends, answer } = rig()
      const id = ring()
      const [one, other] = [pin(id), pin(id)]
      const first = sends.voice(one, 'Yes')
      answer({ ok: true })
      await first
      const second = sends.voice(other, 'And tag it')
      answer({ ok: true })
      expect(await second).toEqual({ ok: true })
      expect(sent.map(([, text]) => text.split('\n')[0])).toEqual(['Yes', 'And tag it'])
      expect(ends).toEqual([['a', id, 'replied']])
    })

    it('two presses of a card gone are not on their way at once', async () => {
      const { sends, ring, pin, notices, sent, answer } = rig()
      const id = ring()
      const [one, other] = [pin(id), pin(id)]
      notices.done({ agentId: 'a', keys: [] }, id)
      const first = sends.voice(one, 'Yes')
      expect(await sends.voice(other, 'No')).toEqual(SENDING)
      answer({ ok: true })
      expect(await first).toEqual({ ok: true })
      expect(sent).toHaveLength(1)
    })

    it('a press on that agent\'s other card, or on another agent\'s, goes meanwhile', async () => {
      const { sends, ring, pin, sent, ends, answer } = rig()
      const [first, second, third] = [ring(), ring('a', ASK_2), ring('b')]
      const voices = [sends.voice(pin(first), 'One'), sends.voice(pin(second), 'Two'), sends.voice(pin(third, 'b'), 'Three')]
      expect(sent.map(([agentId, text]) => [agentId, text.split('\n')[0]])).toEqual([['a', 'One'], ['a', 'Two'], ['b', 'Three']])
      for (let n = 0; n < 3; n += 1) answer({ ok: true })
      expect(await Promise.all(voices)).toEqual([{ ok: true }, { ok: true }, { ok: true }])
      expect(ends).toEqual([['a', first, 'replied'], ['a', second, 'replied'], ['b', third, 'replied']])
    })

    it('a route that never answers holds its card, however long', async () => {
      const { sends, ring, pin, notices, state, sent, cards } = rig()
      const id = ring()
      const pinned = pin(id)
      const voice = sends.voice(pinned, 'Yes')
      state.clock += 60 * MIN
      expect(await settled(voice)).toBe(false)
      expect(notices.pin(id, 'a')).toEqual({ ok: false, why: 'sending' })
      expect(await sends.voice(pinned, 'Again')).toEqual(SENDING)
      expect(sent).toHaveLength(1)
      expect(cards()).toEqual([id])
    })
  })

  // Held for a busy agent outside a pane, they are sent once its turn ends (#5177): the card goes as for words that
  // reached it, and the dial that spoke is named to be told later.
  it('queued goes as reached, and names the dial that spoke', async () => {
    const { sends, ring, pin, tells, ends, cards, routed } = rig()
    routed(() => ({ ok: true, queued: true }))
    const id = ring()
    const tell = { device: 'dial-1', say: () => {} }
    expect(await sends.voice(pin(id), 'Yes', tell)).toEqual({ ok: true, queued: true })
    expect([tells, ends, cards()]).toEqual([[tell], [['a', id, 'replied']], []])
  })

  describe('that did not reach its agent keeps its card', () => {
    // The route's whole answer is the dial's. Codex's queue that timed out is one of them: the words may be queued, and
    // nothing is closed on a guess (P16).
    const REFUSALS: ReadonlyArray<[string, SendOutcome]> = [
      ['busy', { ok: false, machine: '', reason: 'api is busy. Say it when it is done.', message: 'api is busy. Say it when it is done.' }],
      ['a queue that timed out', { ok: false, machine: '', reason: 'api did not answer.', message: 'api did not answer.' }],
      ['no sentence of its own', { ok: false, machine: 'Mac', reason: 'it runs outside Harness' }],
    ]

    it.each(REFUSALS)('%s', async (_, refusal) => {
      const { sends, ring, pin, notices, steps, ends, cards, answer } = rig()
      const id = ring()
      const pinned = pin(id)
      const voice = sends.voice(pinned, 'Yes')
      answer(refusal)
      expect(await voice).toStrictEqual(refusal)
      expect(steps).toEqual(['claim', 'listed', 'send', 'release'])
      expect(ends).toEqual([])
      expect(cards()).toEqual([id])
      expect(notices.pin(id, 'a')).toEqual({ ok: true, pin: pinned })
    })

    it.each(REFUSALS)('%s, answered at once', async (_, refusal) => {
      const { sends, ring, pin, ends, cards, routed } = rig()
      routed(() => refusal)
      const id = ring()
      expect(await sends.voice(pin(id), 'Yes')).toStrictEqual(refusal)
      expect(ends).toEqual([])
      expect(cards()).toEqual([id])
    })

    it('a press after a refusal goes', async () => {
      const { sends, ring, pin, sent, cards, answer } = rig()
      const pinned = pin(ring())
      const first = sends.voice(pinned, 'Yes')
      answer({ ok: false, message: 'api is busy. Say it when it is done.' })
      await first
      const second = sends.voice(pinned, 'Yes')
      answer({ ok: true })
      expect(await second).toEqual({ ok: true })
      expect(sent).toHaveLength(2)
      expect(cards()).toEqual([])
    })

    // The cable says what a throw means (cableSession.ts): the words may have gone.
    it.each<[string, () => SendOutcome | Promise<SendOutcome>]>([
      ['the route throws at once', () => { throw new Error('broken') }],
      ['the route fails later', () => Promise.reject(new Error('broken'))],
    ])('%s', async (_, broken) => {
      const { sends, ring, pin, ends, cards, routed } = rig()
      const id = ring()
      const pinned = pin(id)
      routed(broken)
      await expect(sends.voice(pinned, 'Yes')).rejects.toThrow('broken')
      expect(ends).toEqual([])
      expect(cards()).toEqual([id])
      routed(() => ({ ok: true }))
      expect(await sends.voice(pinned, 'Yes')).toEqual({ ok: true })
      expect(cards()).toEqual([])
    })

    it('a list that throws sends nothing and lets go', async () => {
      const { sends, ring, pin, state, sent, cards, notices } = rig()
      const id = ring()
      const pinned = pin(id)
      state.listThrows = true
      await expect(sends.voice(pinned, 'Yes')).rejects.toThrow('the list')
      expect(sent).toEqual([])
      expect(cards()).toEqual([id])
      expect(notices.pin(id, 'a')).toEqual({ ok: true, pin: pinned })
    })
  })

  describe('whose card went meanwhile is still sent, as pinned', () => {
    it('before the words went: the agent\'s next card stays', async () => {
      const { sends, ring, pin, notices, sent, ends, cards, answer } = rig()
      const first = ring()
      const pinned = pin(first)
      notices.done({ agentId: 'a', keys: [] }, first)
      const next = ring('a', ASK_2)
      const voice = sends.voice(pinned, 'Yes')
      answer({ ok: true })
      expect(await voice).toEqual({ ok: true })
      expect(sent).toEqual([['a',
        'Yes\n\nMy reply to your dial notice 00000001, asked 1 min ago:\n> "Waiting · Merge it? · Suggest: merge"', 'card']])
      expect(ends).toEqual([['a', first, 'done']])
      expect(cards()).toEqual([next])
    })

    // Its conversation cleared (`/clear`): its agent's leaving keeps its card (Ken, 2026-12-07), a plain one too
    // (docs/plans/2026-12-08-dial-needs-list-design.md).
    it('while they were on their way: it has its own end, and no second one', async () => {
      const { sends, ring, pin, notices, ends, answer } = rig()
      const id = ring()
      const voice = sends.voice(pin(id), 'Yes')
      notices.cleared({ agentId: 'a', keys: ['claude:S1'] })
      answer({ ok: true })
      expect(await voice).toEqual({ ok: true })
      expect(ends).toEqual([['a', id, 'cleared']])
      expect(notices.closes().voice).toBe(0)
      // And its claim is let go of, as a card's that was there.
      expect(notices.claim(id)).toBeTypeOf('function')
    })
  })

  it('lets go of its card also when the card\'s end throws', async () => {
    const { sends, ring, pin, notices, state, answer } = rig()
    const id = ring()
    const voice = sends.voice(pin(id), 'Yes')
    state.endThrows = true
    answer({ ok: true })
    await voice.catch(() => {})
    expect(notices.claim(id)).toBeTypeOf('function')
  })

  // The quote alone would start a turn the person said nothing in. What was not heard is told as any voice's is.
  it.each([['', 'nothing'], [' ', 'a space'], ['\n\t', 'blank lines'], ['  ', 'blanks of another kind']])(
    'of %j (%s) is not sent, and claims nothing', async (words) => {
      const { sends, ring, pin, steps, cards } = rig()
      const id = ring()
      expect(await sends.voice(pin(id), words)).toEqual({ ok: false, message: "Didn't catch that" })
      expect(steps).toEqual([])
      expect(cards()).toEqual([id])
    })
})

// Diego, 2026-11-30: Clarify asks the agent that rang to say its notice again, and answers nothing. It is written and off,
// and these are the two sides of the one line that says so.
describe('a Clarify on a card', () => {
  const CLARIFY = 'Your dial notice below did not give me enough to decide. Ask me that question again here, in full: what is '
    + 'going on, why you need me, each option and what it leads to, and what you suggest and why. You may read to get this '
    + 'right. This is not an answer: for this ask, do not choose, start, continue or change anything. Do not ring my dial '
    + 'this turn: I will answer here. That card is closed; leave your other cards open. Then end your turn.'
  const PROCEEDING = 'Proceeding · Ship it · Doing: the tests'
  /** Sent, and the agent whose app comes forward. */
  const REACHED = { ok: true, agentId: 'a' }
  const BUSY: SendOutcome = { ok: false, machine: '', reason: 'api is busy. Say it when it is done.', message: 'api is busy. Say it when it is done.' }

  describe('off, as it ships', () => {
    it.each<[string, string, string]>([
      ['a waiting', 'a', ASK], ['a plain', 'a', 'The tests pass'], ['a proceeding', 'a', PROCEEDING], ['a Codex', 'b', ASK],
      ['a Harness pane\'s', 'h', ASK], ['a sessionless', 'n', ASK],
    ])('%s card: it is refused, and nothing is claimed, sent, closed or counted', async (_, agentId, line) => {
      const { notices, sends, ring, sounds, steps, sent, ends, cards, routed, state } = rig()
      routed(() => ({ ok: true }))
      const id = ring(agentId, line)
      const before = notices.pin(id, agentId)
      const closes = notices.closes()
      expect(await sends.clarify(id)).toStrictEqual(NOT_SENT)
      expect([steps, sent, ends]).toEqual([[], [], []])
      expect(cards(agentId)).toEqual([id])
      expect(notices.pin(id, agentId)).toEqual(before)
      expect(notices.closes()).toEqual(closes)
      // Nor is its agent's next ring let past the limits: within its minute it is quiet.
      state.clock += MIN - 1
      expect(sounds(agentId)).toBe('quiet')
    })

    it('a card that is none, or whose answer is on its way: it is refused the same', async () => {
      const { sends, ring, pin, steps, answer } = rig()
      const id = ring()
      const voice = sends.voice(pin(id), 'Yes')
      steps.length = 0
      for (const each of [id, 'ffffffff', '', 'w0000001']) expect(await sends.clarify(each)).toEqual(NOT_SENT)
      expect(steps).toEqual([])
      answer({ ok: true })
      expect(await voice).toEqual({ ok: true })
    })
  })

  describe('on', () => {
    it('is the fixed text, then the notice quoted as the desk holds it, for its agent alone', async () => {
      const { sends, ring, sent, routed, state } = rig(ON)
      routed(() => ({ ok: true }))
      ring('b')
      const id = ring()
      state.clock += 5 * MIN
      expect(await sends.clarify(id)).toEqual(REACHED)
      expect(sent).toEqual([['a',
        `${CLARIFY}\n\nYour dial notice 00000002, asked 5 min ago:\n> "Waiting · Merge it? · Suggest: merge"`, 'clarify']])
    })

    // Anything between the list's answer and the route could put another session behind the agent. Diego, 2026-12-03: it
    // goes at once, whatever its agent does, and waits for no rest: one with a background task never rests. Behind a turn,
    // it is queued as the words a person types in its chat are.
    it('counts the press, claims its card, asks the list once and calls the route, all in the call\'s own tick', async () => {
      const { sends, ring, steps, sent, ends, cards, answer, state } = rig(ON)
      const id = ring()
      state.clock += MIN
      const clarify = sends.clarify(id)
      expect(steps).toEqual(['used', 'claim', 'listed', 'takes a', 'send'])
      answer({ ok: true })
      expect(await clarify).toEqual(REACHED)
      // The card goes before its claim does.
      expect(steps).toEqual(['used', 'claim', 'listed', 'takes a', 'send', 'clarified', 'release'])
      expect(sent).toEqual([['a',
        `${CLARIFY}\n\nYour dial notice 00000001, asked 1 min ago:\n> "Waiting · Merge it? · Suggest: merge"`, 'clarify']])
      expect([ends, cards()]).toEqual([[['a', id, 'clarified']], []])
    })

    it('queued goes as reached, and names the dial that pressed', async () => {
      const { sends, ring, tells, ends, cards, routed } = rig(ON)
      routed(() => ({ ok: true, queued: true }))
      const id = ring()
      const tell = { device: 'dial-1', say: () => {} }
      expect(await sends.clarify(id, tell)).toEqual(REACHED)
      expect([tells, ends, cards()]).toEqual([[tell], [['a', id, 'clarified']], []])
    })

    it('that reached its agent takes that card alone, and answers nothing', async () => {
      const { sends, ring, notices, ends, cards, answer } = rig(ON)
      const [first, second] = [ring(), ring('a', ASK_2)]
      const clarify = sends.clarify(first)
      await settled(clarify)
      expect(cards()).toEqual([first, second])
      answer({ ok: true })
      expect(await clarify).toEqual(REACHED)
      expect(cards()).toEqual([second])
      expect(ends).toEqual([['a', first, 'clarified']])
      expect(notices.closes()).toMatchObject({ clarify: 1, voice: 0, done: 0, typed: 0 })
    })

    // Its app comes forward, so it is the agent the words went to. A Voice brings none.
    it('names the agent it reached, and no refusal and no Voice names one', async () => {
      const { sends, ring, pin, listed, answer, routed } = rig(ON)
      const id = ring()
      const clarify = sends.clarify(id)
      await settled(clarify)
      // Another session behind its id by then: the words are on their way to the one that rang.
      listed.set('a', { session: 'claude:S2', live: true, name: 'api' })
      answer({ ok: true })
      expect(await clarify).toStrictEqual({ ok: true, agentId: 'a' })
      routed(() => BUSY)
      const refusals = [await sends.clarify(id), await sends.clarify(ring('a', ASK_2))]
      listed.set('a', { session: 'claude:S1', live: true, name: 'api' })
      refusals.push(await sends.clarify(ring('a', 'Waiting · Tag it?')))
      expect(refusals).toStrictEqual([ELSEWHERE, CHANGED, BUSY])
      routed(() => ({ ok: true }))
      expect(await sends.voice(pin(ring('a', 'Waiting · Announce it?')), 'Yes')).toStrictEqual({ ok: true })
    })

    // Codex as Claude Code (Diego, 2026-12-08): whether its turn can be told is its route's to say.
    it('a Codex card has it: its Clarify goes to the route, and takes its card', async () => {
      const { sends, ring, steps, sent, ends, cards, routed } = rig(ON)
      routed(() => ({ ok: true }))
      const id = ring('b')
      expect(await sends.clarify(id)).toStrictEqual({ ok: true, agentId: 'b' })
      expect(steps).toEqual(['used', 'claim', 'listed', 'takes b', 'send', 'clarified', 'release'])
      expect(sent.map(([agentId, , what]) => [agentId, what])).toEqual([['b', 'clarify']])
      expect(sent[0][1]).toContain(CLARIFY)
      expect([ends, cards('b')]).toEqual([[['b', id, 'clarified']], []])
    })

    it.each<[string, string, string]>([
      ['a proceeding', 'a', PROCEEDING], ['a sessionless', 'n', ASK],
    ])('%s card has none: nothing is sent, and the card stays', async (_, agentId, line) => {
      const { sends, ring, steps, sent, ends, cards } = rig(ON)
      const id = ring(agentId, line)
      expect(await sends.clarify(id)).toEqual(ELSEWHERE)
      expect(steps).toEqual(['used', 'claim', 'release'])
      expect([sent, ends]).toEqual([[], []])
      expect(cards(agentId)).toEqual([id])
    })

    // A Harness pane's words now go by the core's delivery, which tells whether they reached it (#4829): its card's Clarify
    // and Voice go on to the route as an outside one's do.
    it('a Harness pane\'s card has both: its Clarify and its Voice go to the route, and each takes its card', async () => {
      const { sends, ring, pin, sent, ends, cards, routed } = rig(ON)
      routed(() => ({ ok: true }))
      const first = ring('h')
      expect(await sends.clarify(first)).toStrictEqual({ ok: true, agentId: 'h' })
      const second = ring('h', ASK_2)
      expect(await sends.voice(pin(second, 'h'), 'Yes')).toStrictEqual({ ok: true })
      expect(sent.map(([agentId, , what]) => [agentId, what])).toEqual([['h', 'clarify'], ['h', 'card']])
      expect(sent[0][1]).toContain(CLARIFY)
      expect(sent[1][1]).toContain('Yes')
      expect(ends).toEqual([['h', first, 'clarified'], ['h', second, 'replied']])
      expect(cards('h')).toEqual([])
    })

    it('a card that went, or never was, has none', async () => {
      const { sends, ring, notices, steps, sent } = rig(ON)
      const id = ring()
      notices.done({ agentId: 'a', keys: [] }, id)
      ring('a', ASK_2)
      for (const each of [id, 'ffffffff', '']) expect(await sends.clarify(each)).toEqual(ELSEWHERE)
      expect(steps.filter((step) => step === 'listed')).toEqual([])
      expect(sent).toEqual([])
    })

    it('a restored card whose agent is not listed yet has none, and has one from then', async () => {
      const { sends, notices, sent, routed } = rig(ON, [
        { agentId: 'a', keys: ['claude:S1'], id: 'shown:0a1b2c3d-1111-4111-8111-111111111111', line: ASK, host: 'ghostty', at: NOW - MIN }])
      routed(() => ({ ok: true }))
      expect(await sends.clarify('0a1b2c3d')).toEqual(ELSEWHERE)
      expect(sent).toEqual([])
      notices.look(false, () => [{ agentId: 'a', session: 'claude:S1', panes: [] }])
      expect(await sends.clarify('0a1b2c3d')).toEqual(REACHED)
      expect(sent.map(([agentId]) => agentId)).toEqual(['a'])
    })

    const OTHERS: Array<[string, { session?: string; live: boolean; name: string } | undefined]> = [
      ['another session of its engine', { session: 'claude:S2', live: true, name: 'api' }], ['no session known', { live: true, name: 'api' }],
      ['that session, ended', { session: 'claude:S1', live: false, name: 'api' }], ['no agent', undefined],
    ]
    it.each(OTHERS)('%s is behind the agent id by then: nothing is sent, no limit moves, and the card stays', async (_, now) => {
      const { sends, ring, sounds, listed, steps, sent, ends, cards, state } = rig(ON)
      const id = ring()
      if (now) listed.set('a', now)
      else listed.delete('a')
      expect(await sends.clarify(id)).toEqual(CHANGED)
      expect(steps).toEqual(['used', 'claim', 'listed', 'release'])
      expect([sent, ends]).toEqual([[], []])
      expect(cards()).toEqual([id])
      state.clock += MIN - 1
      expect(sounds()).toBe('quiet')
    })

    it.each<[string, SendOutcome]>([
      ['busy', BUSY], ['with no sentence', { ok: false, machine: 'Mac', reason: 'it runs outside Harness' }],
    ])('refused by its route, %s: the dial gets its whole answer, no limit moves, and the card stays', async (_, refusal) => {
      const { sends, ring, sounds, steps, ends, cards, answer, state, notices } = rig(ON)
      const id = ring()
      const pinned = notices.pin(id, 'a')
      const clarify = sends.clarify(id)
      await settled(clarify)
      answer(refusal)
      expect(await clarify).toStrictEqual(refusal)
      expect(steps).toEqual(['used', 'claim', 'listed', 'takes a', 'send', 'release'])
      expect(ends).toEqual([])
      expect(cards()).toEqual([id])
      expect(notices.pin(id, 'a')).toEqual(pinned)
      state.clock += MIN - 1
      expect(sounds()).toBe('quiet')
    })

    // The cable says what a throw means (cableSession.ts): it may have gone.
    it.each<[string, () => SendOutcome | Promise<SendOutcome>]>([
      ['throws at once', () => { throw new Error('broken') }], ['fails later', () => Promise.reject(new Error('broken'))],
    ])('its route %s: the card stays, no limit moves, and a press after it goes', async (_, broken) => {
      const { sends, ring, sounds, steps, ends, cards, routed, state, notices } = rig(ON)
      const id = ring()
      routed(broken)
      await expect(sends.clarify(id)).rejects.toThrow('broken')
      expect(steps).toEqual(['used', 'claim', 'listed', 'takes a', 'send', 'release'])
      expect(ends).toEqual([])
      expect(cards()).toEqual([id])
      state.clock += MIN - 1
      expect(sounds()).toBe('quiet')
      notices.done({ agentId: 'a', keys: [] }, cards()[1])
      routed(() => ({ ok: true }))
      expect(await sends.clarify(id)).toEqual(REACHED)
      expect(cards()).toEqual([])
    })

    it('lets go of its card also when the card\'s end throws', async () => {
      const { sends, ring, notices, state, steps, answer } = rig(ON)
      const id = ring()
      const clarify = sends.clarify(id)
      await settled(clarify)
      state.endThrows = true
      answer({ ok: true })
      await expect(clarify).rejects.toThrow('the end')
      expect(steps).toEqual(['used', 'claim', 'listed', 'takes a', 'send', 'clarified', 'release'])
      expect(notices.claim(id)).toBeTypeOf('function')
    })

    describe('is one send a card', () => {
      it('pressed twice at once: one goes and the other is told; after it, that the card was answered', async () => {
        const { sends, ring, steps, sent, ends, answer } = rig(ON)
        const id = ring()
        const first = sends.clarify(id)
        expect(await sends.clarify(id)).toEqual(SENDING)
        // It had no claim, so it lets go of none: a third is told the same.
        expect(await sends.clarify(id)).toEqual(SENDING)
        expect(steps.filter((step) => step === 'used' || step === 'claim')).toEqual(['used', 'claim', 'used', 'claim', 'used', 'claim'])
        expect(steps.filter((step) => step !== 'used' && step !== 'claim')).toEqual(['listed', 'takes a', 'send'])
        answer({ ok: true })
        expect(await first).toEqual(REACHED)
        expect(await sends.clarify(id)).toEqual(ELSEWHERE)
        expect(sent).toHaveLength(1)
        expect(ends).toEqual([['a', id, 'clarified']])
      })

      it('pressed while a Voice on it is on its way is told so, its card there or gone', async () => {
        const { sends, ring, pin, notices, sent, ends, answer } = rig(ON)
        const id = ring()
        const voice = sends.voice(pin(id), 'Yes')
        expect(await sends.clarify(id)).toEqual(SENDING)
        notices.done({ agentId: 'a', keys: [] }, id)
        expect(await sends.clarify(id)).toEqual(SENDING)
        answer({ ok: true })
        expect(await voice).toEqual({ ok: true })
        expect(await sends.clarify(id)).toEqual(ELSEWHERE)
        expect(sent.map(([, , what]) => what)).toEqual(['card'])
        expect(ends).toEqual([['a', id, 'done']])
      })

      // Those words are the person's answer, and go as pinned.
      it('holds back a Voice on it while it is on its way, and that Voice goes after', async () => {
        const { sends, ring, pin, sent, answer } = rig(ON)
        const id = ring()
        const pinned = pin(id)
        const clarify = sends.clarify(id)
        expect(await sends.voice(pinned, 'Yes')).toEqual(SENDING)
        await settled(clarify)
        answer({ ok: true })
        await clarify
        const voice = sends.voice(pinned, 'Yes')
        answer({ ok: true })
        expect(await voice).toEqual({ ok: true })
        expect(sent.map(([, , what]) => what)).toEqual(['clarify', 'card'])
      })

      it('on one card leaves that agent\'s other card to its own press', async () => {
        const { sends, ring, ends, answer } = rig(ON)
        const [first, second] = [ring(), ring('a', ASK_2)]
        const presses = [sends.clarify(first), sends.clarify(second)]
        await settled(presses[0])
        answer({ ok: true })
        answer(BUSY)
        expect(await Promise.all(presses)).toEqual([REACHED, BUSY])
        expect(ends).toEqual([['a', first, 'clarified']])
      })
    })

    it('whose card went while it was on its way: it has its own end, and no second one', async () => {
      const { sends, ring, notices, ends, answer } = rig(ON)
      const id = ring()
      const clarify = sends.clarify(id)
      await settled(clarify)
      notices.done({ agentId: 'a', keys: [] }, id)
      answer({ ok: true })
      expect(await clarify).toEqual(REACHED)
      expect(ends).toEqual([['a', id, 'done']])
      expect(notices.closes().clarify).toBe(0)
    })

    it('a press asks the desk for the card, its pin and its claim, and ends it, and no more', async () => {
      const { sends, ring, steps, asked, routed } = rig(ON)
      routed(() => ({ ok: true }))
      expect(await sends.clarify(ring())).toEqual(REACHED)
      expect(asked).toEqual(['card', 'pin', 'claim', 'clarified'])
      expect(steps).toEqual(['used', 'claim', 'listed', 'takes a', 'send', 'clarified', 'release'])
    })

    // Its button was never offered: herdr's own row, a terminal whose plugin was never heard, a press from an old list. Its
    // turn could not be told, so its words are not sent.
    describe('to an agent whose turn could not be told', () => {
      it('is refused: it waits for nothing, nothing is sent, no limit moves, and the card stays', async () => {
        const { sends, ring, sounds, notices, steps, sent, ends, cards, routed, taking, state } = rig(ON)
        routed(() => ({ ok: true }))
        taking(() => false)
        const id = ring()
        const pinned = notices.pin(id, 'a')
        expect(await sends.clarify(id)).toStrictEqual(NOT_SENT)
        expect(steps).toEqual(['used', 'claim', 'listed', 'takes a', 'release'])
        expect([sent, ends, cards()]).toEqual([[], [], [id]])
        expect(notices.pin(id, 'a')).toEqual(pinned)
        state.clock += MIN - 1
        expect(sounds()).toBe('quiet')
      })

      it.each(OTHERS)('%s is behind the agent id: that is what it is told', async (_, now) => {
        const { sends, ring, listed, sent, cards, taking } = rig(ON)
        taking(() => false)
        const id = ring()
        if (now) listed.set('a', now)
        else listed.delete('a')
        expect(await sends.clarify(id)).toEqual(CHANGED)
        expect([sent, cards()]).toEqual([[], [id]])
      })

      it('a Voice asks none of it, and goes', async () => {
        const { sends, ring, pin, steps, routed, taking } = rig(ON)
        routed(() => ({ ok: true }))
        taking(() => false)
        expect(await sends.voice(pin(ring()), 'Yes')).toEqual({ ok: true })
        expect(steps).toEqual(['claim', 'listed', 'send', 'replied', 'release'])
      })
    })

    // Diego, 2026-12-01: the agent asks again in its own app, so what it rings next is a ring like any other: the limits
    // still decide whether it sounds (docs/plans/2026-12-08-dial-needs-list-design.md).
    describe('a Clarify that reached excuses nobody', () => {
      type Rig = ReturnType<typeof rig>
      /** Codex rings [n] times, a minute apart, each card closed again so it holds none: whether each sounded. */
      const others = ({ state, sounds, notices }: Rig, n: number) => Array.from({ length: n }, (_, i) => {
        state.clock += MIN
        const sound = sounds('b', `Waiting · Question ${i}`)
        notices.done({ agentId: 'b', keys: [] }, 'all')
        return sound
      })
      const rang = (n: number): string[] => Array(n).fill('rang')
      const clarified = async ({ sends, routed }: Rig, id: string) => {
        routed(() => ({ ok: true }))
        expect(await sends.clarify(id)).toEqual(REACHED)
      }

      it('the same line in its minute is quiet', async () => {
        const all = rig(ON)
        await clarified(all, all.ring())
        all.state.clock += MIN - 1
        expect(all.sounds('a', ASK)).toBe('quiet')
      })

      // A route that types answers seconds after its agent started, which may ring by then: its card is still open, so the
      // same line is that card, and another line is a card of its own, quiet in the minute.
      it('a ring while the route has yet to answer is its card, or quiet', async () => {
        const { sends, ring, again, sounds, cards, answer } = rig(ON)
        const id = ring()
        const clarify = sends.clarify(id)
        await settled(clarify)
        expect(again()).toEqual({ result: 'shown', card: { id, kind: 'waiting' }, same: true })
        expect(sounds()).toBe('quiet')
        expect(cards()).toEqual([id, expect.any(String)])
        answer({ ok: true })
        expect(await clarify).toEqual(REACHED)
      })

      it('the same line is quiet after its minute too, until its ten', async () => {
        const all = rig(ON)
        await clarified(all, all.ring())
        all.state.clock += 10 * MIN - 1
        expect(all.sounds('a', ASK)).toBe('quiet')
        all.notices.done({ agentId: 'a', keys: [] }, 'all')
        all.state.clock += 1
        expect(all.sounds('a', ASK)).toBe('rang')
      })

      it('another line after the minute is quiet with the hour spent', async () => {
        const all = rig(ON)
        expect(others(all, NOTICE_HOUR_MAX - 1)).toEqual(rang(NOTICE_HOUR_MAX - 1))
        await clarified(all, all.ring())
        all.state.clock += MIN
        expect(all.sounds()).toBe('quiet')
      })

      it('another line after the minute, with the hour left, rings and takes one of the twenty', async () => {
        const all = rig(ON)
        await clarified(all, all.ring())
        all.state.clock += MIN
        expect(all.sounds()).toBe('rang')
        expect(others(all, NOTICE_HOUR_MAX - 1)).toEqual([...rang(NOTICE_HOUR_MAX - 2), 'quiet'])
        // Each is counted from its own time.
        all.state.clock = NOW + MIN + NOTICE_HOUR_MS
        expect(all.sounds('b', 'Waiting · The last')).toBe('rang')
      })
    })
  })
})

// #4829: Claude Code with no route has Reply on its card, so that the press answers what its voice would, and sends nothing.
// #6175: a Harness agent's card filed as from outside Harness, as the devices' copy of the core's agents did not hold its
// session yet, moves to that agent once a list does.
describe('a press on a card that moved to its agent', () => {
  const H = [{ agentId: 'h', session: 'claude:H1', panes: [] }]

  it('a Voice begun on a dial that still names the id it was filed under goes to its agent', async () => {
    const { notices, sends, sent, ends, ring, pin, routed } = rig()
    const id = ring('o')
    notices.look(true, () => H)
    routed(() => ({ ok: true }))
    expect(await sends.voice(pin(id, 'o'), 'Yes, merge it')).toEqual({ ok: true })
    expect(sent.map(([agentId, , what]) => [agentId, what])).toEqual([['h', 'card']])
    expect(ends).toEqual([['h', id, 'replied']])
  })

  it('a Clarify on it goes to that agent, and names it', async () => {
    const { notices, sends, sent, ring, routed } = rig(ON)
    const id = ring('o')
    notices.look(true, () => H)
    routed(() => ({ ok: true }))
    expect(await sends.clarify(id)).toEqual({ ok: true, agentId: 'h' })
    expect(sent.map(([agentId, , what]) => [agentId, what])).toEqual([['h', 'clarify']])
  })
})

describe('a press on a card no route reaches', () => {
  const PLUGIN_OFF = 'For voice, run: harness device claude enable'

  it('a Voice answers that sentence, sends nothing and keeps the card', async () => {
    const { sends, ring, pin, notices, steps, sent, ends, cards, routed, refusing } = rig()
    routed(() => ({ ok: true }))
    refusing((agentId) => agentId === 'a' ? PLUGIN_OFF : undefined)
    const id = ring()
    const pinned = pin(id)
    expect(await sends.voice(pinned, 'Yes')).toEqual({ ok: false, message: PLUGIN_OFF })
    expect(steps).toEqual(['claim', 'listed', 'soon', 'release'])
    expect([sent, ends, cards()]).toEqual([[], [], [id]])
    expect(notices.pin(id, 'a')).toEqual({ ok: true, pin: pinned })
  })

  it('a Clarify there answers the same', async () => {
    const { sends, ring, notices, steps, sent, ends, cards, routed, refusing } = rig(ON)
    routed(() => ({ ok: true }))
    refusing(() => PLUGIN_OFF)
    const id = ring()
    const pinned = notices.pin(id, 'a')
    expect(await sends.clarify(id)).toEqual({ ok: false, message: PLUGIN_OFF })
    expect(steps).toEqual(['used', 'claim', 'listed', 'soon', 'release'])
    expect([sent, ends, cards()]).toEqual([[], [], [id]])
    expect(notices.pin(id, 'a')).toEqual(pinned)
  })

  it('a session changed is told first', async () => {
    const { sends, ring, pin, listed, sent, refusing, steps } = rig()
    refusing(() => PLUGIN_OFF)
    const pinned = pin(ring())
    listed.set('a', { session: 'claude:S2', live: true, name: 'api' })
    expect(await sends.voice(pinned, 'Yes')).toEqual(CHANGED)
    expect(sent).toEqual([])
    expect(steps).not.toContain('soon')
  })

  // A route that may still come, Claude Code's mod after the devices started (observed.ts routeSoon), is waited for before
  // the sentence is said: a press 135 ms after a restart was told to enable a plugin that was on (#4829). Everything is
  // asked again after the wait, in the tick of the send: another session may stand behind the agent by then.
  describe('with a route that may still come', () => {
    /** A wait the test ends: [polled] answers it. */
    const waiter = () => {
      const wait: { polled?: (came: boolean) => void } = {}
      return { wait, run: () => new Promise<boolean>((resolve) => { wait.polled = resolve }) }
    }

    it('a Voice waits for it, then goes by it and closes the card', async () => {
      const { sends, ring, pin, steps, sent, cards, routed, refusing, awaiting } = rig()
      routed(() => ({ ok: true }))
      let sentence: string | undefined = PLUGIN_OFF
      refusing(() => sentence)
      const { wait, run } = waiter()
      awaiting(run)
      const id = ring()
      const voice = sends.voice(pin(id), 'Yes')
      expect(await settled(voice)).toBe(false)
      expect(sent).toEqual([])
      sentence = undefined
      wait.polled!(true)
      expect(await voice).toEqual({ ok: true })
      expect(steps).toEqual(['claim', 'listed', 'soon', 'listed', 'send', 'replied', 'release'])
      expect([sent.map(([agentId, , what]) => [agentId, what]), cards()]).toEqual([[['a', 'card']], []])
    })

    it('a Clarify waits the same', async () => {
      const { sends, ring, sent, steps, routed, refusing, awaiting } = rig(ON)
      routed(() => ({ ok: true }))
      let sentence: string | undefined = PLUGIN_OFF
      refusing(() => sentence)
      const { wait, run } = waiter()
      awaiting(run)
      const clarify = sends.clarify(ring())
      expect(await settled(clarify)).toBe(false)
      sentence = undefined
      wait.polled!(true)
      expect(await clarify).toEqual({ ok: true, agentId: 'a' })
      expect(steps).toEqual(['used', 'claim', 'listed', 'soon', 'listed', 'takes a', 'send', 'clarified', 'release'])
      expect(sent.map(([, , what]) => what)).toEqual(['clarify'])
    })

    it('one that did not come leaves the sentence, said once the wait is over, and is not waited for twice', async () => {
      const { sends, ring, pin, steps, sent, cards, routed, refusing, awaiting } = rig()
      routed(() => ({ ok: true }))
      refusing(() => PLUGIN_OFF)
      const { wait, run } = waiter()
      awaiting(run)
      const id = ring()
      const voice = sends.voice(pin(id), 'Yes')
      expect(await settled(voice)).toBe(false)
      wait.polled!(false)
      expect(await voice).toEqual({ ok: false, message: PLUGIN_OFF })
      expect(steps).toEqual(['claim', 'listed', 'soon', 'listed', 'release'])
      expect([sent, cards()]).toEqual([[], [id]])
    })

    it('a press meanwhile is told it is still sending', async () => {
      const { sends, ring, pin, routed, refusing, awaiting } = rig()
      routed(() => ({ ok: true }))
      refusing(() => PLUGIN_OFF)
      const { wait, run } = waiter()
      awaiting(run)
      const pinned = pin(ring())
      const first = sends.voice(pinned, 'Yes')
      expect(await sends.voice(pinned, 'Yes')).toEqual(SENDING)
      wait.polled!(false)
      expect(await first).toEqual({ ok: false, message: PLUGIN_OFF })
    })

    it('a session that changed in the wait takes nothing', async () => {
      const { sends, ring, pin, listed, sent, cards, routed, refusing, awaiting } = rig()
      routed(() => ({ ok: true }))
      let sentence: string | undefined = PLUGIN_OFF
      refusing(() => sentence)
      const { wait, run } = waiter()
      awaiting(run)
      const id = ring()
      const voice = sends.voice(pin(id), 'Yes')
      await settled(voice)
      listed.set('a', { session: 'claude:S2', live: true, name: 'api' })
      sentence = undefined
      wait.polled!(true)
      expect(await voice).toEqual(CHANGED)
      expect([sent, cards()]).toEqual([[], [id]])
    })

    // The hot path: a press a route reaches asks for no wait.
    it('a route that reaches it is not waited for', async () => {
      const { sends, ring, pin, steps, routed, awaiting } = rig()
      routed(() => ({ ok: true }))
      awaiting(() => { throw new Error('asked') })
      expect(await sends.voice(pin(ring()), 'Yes')).toEqual({ ok: true })
      expect(steps).not.toContain('soon')
    })
  })
})

// docs/plans/2026-12-02-notice-long-design.md, "The desk": a press quotes, through its pin, the whole text the person read
// on the dial, and the line of a card that has none.
describe('the notice a press quotes', () => {
  const QUESTION = 'Merge the release branch now, or wait for the nightly tests to finish first? '.repeat(4)
  /** What the command sends for that question: the line, and the whole text it cut. */
  const LINE = composeNotice(QUESTION, 'merge', 'waiting')
  const FULL = composeNotice(QUESTION, 'merge', 'waiting', NOTICE_FULL)
  /** The last line of each text sent: its quote. */
  const quotes = (sent: ReturnType<typeof rig>['sent']) => sent.map(([, text]) => text.split('\n').at(-1))

  it('Reply quotes the card\'s whole text', async () => {
    const { sends, ring, pin, sent, routed } = rig(ON)
    routed(() => ({ ok: true }))
    expect(await sends.voice(pin(ring('a', LINE, FULL)), 'Yes')).toEqual({ ok: true })
    expect(sent).toEqual([['a', `Yes\n\nMy reply to your dial notice 00000001, asked just now:\n${replyQuote(FULL)}`, 'card']])
  })

  it('Clarify quotes it', async () => {
    const { sends, ring, sent, routed } = rig(ON)
    routed(() => ({ ok: true }))
    expect(await sends.clarify(ring('a', LINE, FULL))).toEqual({ ok: true, agentId: 'a' })
    expect(quotes(sent)).toEqual([replyQuote(FULL)])
  })

  // Review Focus 5: an older CLI sends no whole text, and an older daemon's file keeps none.
  it('a card from an older CLI, or restored from an older file, quotes its line', async () => {
    const { sends, ring, pin, notices, sent, routed } = rig(ON, [
      { agentId: 'a', keys: ['claude:S1'], id: 'shown:0a1b2c3d-1111-4111-8111-111111111111', line: LINE, host: 'ghostty', at: NOW - MIN }])
    routed(() => ({ ok: true }))
    notices.look(false, () => [{ agentId: 'a', session: 'claude:S1', panes: [] }])
    expect(await sends.clarify('0a1b2c3d')).toEqual({ ok: true, agentId: 'a' })
    expect(await sends.voice(pin(ring('a', LINE)), 'Yes')).toEqual({ ok: true })
    expect(quotes(sent)).toEqual([replyQuote(LINE), replyQuote(LINE)])
  })
})

// #5343, D5: a quota stop's row asked the person nothing, so the words go as they are, by a card's route, once; its row goes
// when they reached the agent and on nothing less.
describe('a Voice on a quota row', () => {
  const WORDS = 'Carry on with the migration'
  const QPIN: ReplyPin = {
    id: 'u0a1b2c3d', agentId: 'a', engine: 'claude', session: 'claude:S1', line: 'Usage limit reached · Resets 15:40', at: NOW, quota: true,
  }

  it('sends the words as they are, and its row goes once they reached', async () => {
    const { sends, sent, tells, quotas, steps, asked, routed } = rig()
    routed(() => ({ ok: true }))
    expect(await sends.voice(QPIN, WORDS)).toEqual({ ok: true })
    expect(sent).toEqual([[QPIN.agentId, WORDS, 'card']])
    expect(tells).toEqual([undefined])
    expect(quotas).toEqual([[QPIN.agentId, 'u0a1b2c3d']])
    expect(steps).toEqual(['claim', 'listed', 'send', 'quotaReplied', 'release'])
    expect(asked).not.toContain('replied')
  })

  it('one send at a time', async () => {
    const { sends, sent, quotas, answer } = rig()
    const first = sends.voice(QPIN, WORDS)
    expect(await sends.voice(QPIN, 'Again')).toEqual(SENDING)
    answer({ ok: true })
    expect(await first).toEqual({ ok: true })
    expect(sent).toHaveLength(1)
    expect(quotas).toHaveLength(1)
  })

  // #5331: a pane holding a question or a menu types nothing, and the dial says where to act; the row stays.
  it('held in its pane, it keeps its row', async () => {
    const held = { ok: false, message: 'Not sent. Answer on the computer.' }
    const { sends, quotas, routed } = rig()
    routed(() => held)
    expect(await sends.voice(QPIN, WORDS)).toEqual(held)
    expect(quotas).toEqual([])
  })

  it('another session behind its agent takes nothing', async () => {
    const { sends, listed, sent, quotas } = rig()
    listed.set('a', { session: 'claude:S2', live: true, name: 'api' })
    expect(await sends.voice(QPIN, WORDS)).toEqual(CHANGED)
    expect(sent).toEqual([])
    expect(quotas).toEqual([])
  })
})
