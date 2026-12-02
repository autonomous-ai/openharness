import { describe, expect, it } from 'vitest'
import { composeNotice, NOTICE_FULL, NOTICE_HOUR_MAX, NOTICE_HOUR_MS } from '../lib/dialNotice.js'
import type { SendOutcome } from './cableSession.js'
import type { SendKind } from './hosts/types.js'
import { replyQuote } from './noticeReply.js'
import type { NoticeRules } from './noticeRules.js'
import { Notices, type ReplyPin, type StoredNotice } from './notices.js'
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
 *  `a` is Claude Code's, `b` Codex's and `n` a caller with no session; `h` is Claude Code's in a Harness pane. */
function rig(rules = OFF, restored: StoredNotice[] = []) {
  const state = { clock: NOW, uuids: 0, listThrows: false, endThrows: false }
  /** Whether a Clarify's turn can be told for an agent, asked each time. */
  let takes: () => boolean = () => true
  /** What was asked of the desk, the list and the route, in order. */
  const steps: string[] = []
  /** Each card that went, and why. */
  const ends: string[][] = []
  const sent: Array<[agentId: string, text: string, what: SendKind]> = []
  /** The sends it has yet to answer, oldest first, unless [route] answers by itself. */
  const owed: Array<(outcome: SendOutcome) => void> = []
  let route: (() => SendOutcome | Promise<SendOutcome>) | undefined
  /** The waits for an agent to rest not over yet, oldest first, once [working]: until then each agent rests. */
  const resting: Array<{ rests(is: boolean): void; breaks(): void }> = []
  let works = false
  const listed = new Map<string, { session?: string; live: boolean; name: string }>([
    ['a', { session: 'claude:S1', live: true, name: 'api' }], ['b', { session: 'codex:T1', live: true, name: 'web' }],
    ['h', { session: 'claude:H1', live: true, name: 'docs' }],
  ])
  const keys: Record<string, string[]> = { a: ['claude:S1'], b: ['codex:T1'], h: ['claude:H1'], n: [] }
  const notices = new Notices({
    connected: () => true,
    needs: () => true,
    resolve: ({ sessionId }) => ({ agentId: sessionId!, keys: keys[sessionId!], host: sessionId === 'h' ? 'harness' : 'ghostty' }),
    held: () => false,
    clarifying: () => false,
    present: () => false,
    ask: () => {},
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
    rests: (agentId) => {
      steps.push(`rests ${agentId}`)
      if (!works) return Promise.resolve(true)
      return new Promise((resolve, reject) => { resting.push({ rests: resolve, breaks: () => reject(new Error('the wait')) }) })
    },
    listed: (agentId) => {
      steps.push('listed')
      if (state.listThrows) throw new Error('the list')
      return listed.get(agentId)
    },
    send: (agentId, text, what) => {
      steps.push('send')
      sent.push([agentId, text, what])
      return route ? route() : new Promise((answer) => { owed.push(answer) })
    },
    clock: () => state.clock,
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
  return {
    notices, sends, state, steps, asked, ends, sent, listed, ring, again,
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
    /** From here each agent works, until told it rests. */
    working: () => { works = true },
    /** The oldest wait is over: whether its agent rests. */
    rests: (is: boolean) => resting.shift()!.rests(is),
    /** The oldest wait throws. */
    breaks: () => resting.shift()!.breaks(),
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

    it('while they were on their way: it has its own end, and no second one', async () => {
      const { sends, ring, pin, notices, ends, answer } = rig()
      const id = ring()
      const voice = sends.voice(pin(id), 'Yes')
      notices.ended('a')
      answer({ ok: true })
      expect(await voice).toEqual({ ok: true })
      expect(ends).toEqual([['a', id, 'gone']])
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
      const { notices, sends, ring, again, steps, sent, ends, cards, routed, state } = rig()
      routed(() => ({ ok: true }))
      const id = ring(agentId, line)
      const before = notices.pin(id, agentId)
      const closes = notices.closes()
      expect(await sends.clarify(id)).toStrictEqual(NOT_SENT)
      expect([steps, sent, ends]).toEqual([[], [], []])
      expect(cards(agentId)).toEqual([id])
      expect(notices.pin(id, agentId)).toEqual(before)
      expect(notices.closes()).toEqual(closes)
      // Nor is its agent's next ring let past the limits.
      state.clock += MIN - 1
      expect(again(agentId, line).result).toBe('limited')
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

    // Anything between the list's answer and the route could put another session behind the agent.
    it('counts the press, claims its card and asks whether its agent rests, then asks the list once and calls the route in one tick', async () => {
      const { sends, ring, steps, answer, working, rests } = rig(ON)
      working()
      const clarify = sends.clarify(ring())
      expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a'])
      await settled(clarify)
      rests(true)
      steps.length = 0
      // As soon as the list was asked, its route was called too.
      for (let tick = 0; tick < 20 && !steps.length; tick += 1) await undefined
      expect(steps).toEqual(['listed', 'takes a', 'send'])
      answer({ ok: true })
      await clarify
      // The card goes before its claim does.
      expect(steps).toEqual(['listed', 'takes a', 'send', 'clarified', 'release'])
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

    it.each<[string, string, string]>([
      ['a proceeding', 'a', PROCEEDING], ['a Codex', 'b', ASK], ['a Harness pane\'s', 'h', ASK], ['a sessionless', 'n', ASK],
    ])('%s card has none: nothing is sent, and the card stays', async (_, agentId, line) => {
      const { sends, ring, steps, sent, ends, cards } = rig(ON)
      const id = ring(agentId, line)
      expect(await sends.clarify(id)).toEqual(ELSEWHERE)
      expect(steps).toEqual(['used', 'claim', 'release'])
      expect([sent, ends]).toEqual([[], []])
      expect(cards(agentId)).toEqual([id])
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
      const { sends, ring, again, listed, steps, sent, ends, cards, state } = rig(ON)
      const id = ring()
      if (now) listed.set('a', now)
      else listed.delete('a')
      expect(await sends.clarify(id)).toEqual(CHANGED)
      expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a', 'listed', 'release'])
      expect([sent, ends]).toEqual([[], []])
      expect(cards()).toEqual([id])
      state.clock += MIN - 1
      expect(again().result).toBe('limited')
    })

    it.each<[string, SendOutcome]>([
      ['busy', BUSY], ['with no sentence', { ok: false, machine: 'Mac', reason: 'it runs outside Harness' }],
    ])('refused by its route, %s: the dial gets its whole answer, no limit moves, and the card stays', async (_, refusal) => {
      const { sends, ring, again, steps, ends, cards, answer, state, notices } = rig(ON)
      const id = ring()
      const pinned = notices.pin(id, 'a')
      const clarify = sends.clarify(id)
      await settled(clarify)
      answer(refusal)
      expect(await clarify).toStrictEqual(refusal)
      expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a', 'listed', 'takes a', 'send', 'release'])
      expect(ends).toEqual([])
      expect(cards()).toEqual([id])
      expect(notices.pin(id, 'a')).toEqual(pinned)
      state.clock += MIN - 1
      expect(again().result).toBe('limited')
    })

    // The cable says what a throw means (cableSession.ts): it may have gone.
    it.each<[string, () => SendOutcome | Promise<SendOutcome>]>([
      ['throws at once', () => { throw new Error('broken') }], ['fails later', () => Promise.reject(new Error('broken'))],
    ])('its route %s: the card stays, no limit moves, and a press after it goes', async (_, broken) => {
      const { sends, ring, again, steps, ends, cards, routed, state } = rig(ON)
      const id = ring()
      routed(broken)
      await expect(sends.clarify(id)).rejects.toThrow('broken')
      expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a', 'listed', 'takes a', 'send', 'release'])
      expect(ends).toEqual([])
      expect(cards()).toEqual([id])
      state.clock += MIN - 1
      expect(again().result).toBe('limited')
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
      expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a', 'listed', 'takes a', 'send', 'clarified', 'release'])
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
        expect(steps.filter((step) => step !== 'used' && step !== 'claim')).toEqual(['takes a', 'rests a', 'listed', 'takes a', 'send'])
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
      expect(asked).toEqual(['card', 'pin', 'claim', 'card', 'clarified'])
      expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a', 'listed', 'takes a', 'send', 'clarified', 'release'])
    })

    // Its button was never offered: herdr's own row, a terminal whose plugin was never heard, a press from an old list. Its
    // turn could not be told, so its words are not sent.
    describe('to an agent whose turn could not be told', () => {
      it('is refused: it waits for nothing, nothing is sent, no limit moves, and the card stays', async () => {
        const { sends, ring, again, notices, steps, sent, ends, cards, routed, taking, state } = rig(ON)
        routed(() => ({ ok: true }))
        taking(() => false)
        const id = ring()
        const pinned = notices.pin(id, 'a')
        expect(await sends.clarify(id)).toStrictEqual(NOT_SENT)
        expect(steps).toEqual(['used', 'claim', 'takes a', 'listed', 'takes a', 'release'])
        expect([sent, ends, cards()]).toEqual([[], [], [id]])
        expect(notices.pin(id, 'a')).toEqual(pinned)
        state.clock += MIN - 1
        expect(again().result).toBe('limited')
      })

      // Its hooks forgotten while it waits, as where the list dropped it and has it back.
      it.each([true, false])('is refused where that came while it was waited for (it rests: %s), and goes at the next press', async (is) => {
        const { sends, ring, steps, sent, ends, cards, routed, taking, working, rests } = rig(ON)
        routed(() => ({ ok: true }))
        working()
        const id = ring()
        const clarify = sends.clarify(id)
        await settled(clarify)
        taking(() => false)
        steps.length = 0
        rests(is)
        expect(await clarify).toStrictEqual(NOT_SENT)
        expect(steps).toEqual(['listed', 'takes a', 'release'])
        expect([sent, ends, cards()]).toEqual([[], [], [id]])
        taking(() => true)
        const next = sends.clarify(id)
        rests(true)
        expect(await next).toEqual(REACHED)
        expect(cards()).toEqual([])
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

    // Diego, 2026-12-01: a press right after the ring comes while its agent writes its last words, most often. Queued behind
    // a turn its start could not be told from another's, so it goes to an agent at rest, or not at all.
    describe('while its agent works', () => {
      const WORKS = { ok: false, message: 'api is busy. Try again when it is done.' }

      it('waits, its card claimed and nothing sent, and goes once it rests, its age by then', async () => {
        const { sends, ring, notices, steps, sent, ends, cards, routed, working, rests, state } = rig(ON)
        routed(() => ({ ok: true }))
        working()
        const id = ring()
        const clarify = sends.clarify(id)
        state.clock += MIN
        expect(await settled(clarify)).toBe(false)
        expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a'])
        expect([sent, ends, cards()]).toEqual([[], [], [id]])
        expect(notices.pin(id, 'a')).toEqual({ ok: false, why: 'sending' })
        rests(true)
        expect(await clarify).toEqual(REACHED)
        expect(sent).toEqual([['a',
          `${CLARIFY}\n\nYour dial notice 00000001, asked 1 min ago:\n> "Waiting · Merge it? · Suggest: merge"`, 'clarify']])
        expect(ends).toEqual([['a', id, 'clarified']])
      })

      it('that does not rest in time: it is refused in that agent\'s name, nothing is sent, no limit moves, and the card stays', async () => {
        const { sends, ring, again, notices, steps, sent, ends, cards, routed, working, rests, state } = rig(ON)
        routed(() => ({ ok: true }))
        const id = ring()
        const pinned = notices.pin(id, 'a')
        working()
        const clarify = sends.clarify(id)
        rests(false)
        expect(await clarify).toStrictEqual(WORKS)
        expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a', 'listed', 'takes a', 'release'])
        expect([sent, ends, cards()]).toEqual([[], [], [id]])
        expect(notices.pin(id, 'a')).toEqual(pinned)
        state.clock += MIN - 1
        expect(again().result).toBe('limited')
        // And the next press waits again.
        const next = sends.clarify(id)
        rests(true)
        expect(await next).toEqual(REACHED)
        expect(cards()).toEqual([])
      })

      it.each(OTHERS.flatMap(([who, now]) => [true, false].map((is) => [who, is ? 'it rests' : 'the wait ended', now, is] as const)))(
        '%s is behind the agent id as %s: nothing is sent, and the card stays', async (_, __, now, is) => {
          const { sends, ring, listed, steps, sent, ends, cards, routed, working, rests } = rig(ON)
          routed(() => ({ ok: true }))
          working()
          const id = ring()
          const clarify = sends.clarify(id)
          await settled(clarify)
          if (now) listed.set('a', now)
          else listed.delete('a')
          rests(is)
          expect(await clarify).toEqual(CHANGED)
          expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a', 'listed', 'release'])
          expect([sent, ends, cards()]).toEqual([[], [], [id]])
        })

      it.each<[string, boolean, (all: ReturnType<typeof rig>, id: string) => void, string]>([
        ['closed by its agent', true, ({ notices }, id) => { notices.done({ agentId: 'a', keys: [] }, id) }, 'done'],
        ['closed by its agent', false, ({ notices }, id) => { notices.done({ agentId: 'a', keys: [] }, id) }, 'done'],
        ['answered by the person\'s words', true, ({ notices }) => { notices.spoken('a') }, 'spoken'],
        ['gone with its agent', false, ({ notices, listed }) => { listed.delete('a'); notices.ended('a') }, 'gone'],
      ])('its card %s meanwhile (rests: %s): nothing is sent, and it has its own end alone', async (_, is, goes, end) => {
        const all = rig(ON)
        const { sends, ring, steps, sent, ends, routed, working, rests, notices } = all
        routed(() => ({ ok: true }))
        working()
        const id = ring()
        const clarify = sends.clarify(id)
        await settled(clarify)
        goes(all, id)
        rests(is)
        expect(await clarify).toEqual(ELSEWHERE)
        expect(steps).toEqual(['used', 'claim', 'takes a', 'rests a', 'release'])
        expect(sent).toEqual([])
        expect(ends).toEqual([['a', id, end]])
        expect(notices.claim(id)).toBeTypeOf('function')
      })

      it('its agent\'s other card closed meanwhile is none of its own', async () => {
        const { sends, ring, notices, sent, cards, routed, working, rests } = rig(ON)
        routed(() => ({ ok: true }))
        working()
        const [first, second] = [ring(), ring('a', ASK_2)]
        const clarify = sends.clarify(second)
        await settled(clarify)
        notices.done({ agentId: 'a', keys: [] }, first)
        rests(true)
        expect(await clarify).toEqual(REACHED)
        expect(sent).toHaveLength(1)
        expect(cards()).toEqual([])
      })

      it('a second press, and a Voice on that card, are told it is on its way, and neither is sent', async () => {
        const { sends, ring, pin, sent, ends, routed, working, rests } = rig(ON)
        routed(() => ({ ok: true }))
        working()
        const id = ring()
        const pinned = pin(id)
        const clarify = sends.clarify(id)
        await settled(clarify)
        expect([await sends.clarify(id), await sends.voice(pinned, 'Yes')]).toEqual([SENDING, SENDING])
        expect(sent).toEqual([])
        rests(true)
        expect(await clarify).toEqual(REACHED)
        expect(sent.map(([, , what]) => what)).toEqual(['clarify'])
        expect(ends).toEqual([['a', id, 'clarified']])
      })

      it('a Voice on its other card, and on another agent\'s, goes meanwhile and waits for no rest', async () => {
        const { sends, ring, pin, steps, sent, routed, working, rests } = rig(ON)
        routed(() => ({ ok: true }))
        working()
        const [first, second, third] = [ring(), ring('a', ASK_2), ring('b')]
        const clarify = sends.clarify(first)
        expect(await sends.voice(pin(second), 'Yes')).toEqual({ ok: true })
        expect(await sends.voice(pin(third, 'b'), 'Yes')).toEqual({ ok: true })
        expect(steps.filter((step) => step.startsWith('rests'))).toEqual(['rests a'])
        rests(true)
        expect(await clarify).toEqual(REACHED)
        expect(sent.map(([agentId, , what]) => [agentId, what])).toEqual([['a', 'card'], ['b', 'card'], ['a', 'clarify']])
      })

      it('a wait that throws sends nothing and lets go', async () => {
        const { sends, ring, notices, sent, ends, cards, working, breaks } = rig(ON)
        working()
        const id = ring()
        const clarify = sends.clarify(id)
        breaks()
        await expect(clarify).rejects.toThrow('the wait')
        expect([sent, ends, cards()]).toEqual([[], [], [id]])
        expect(notices.claim(id)).toBeTypeOf('function')
      })

      it('its route refuses, as it looks last: its own words are told, and the card stays', async () => {
        const { sends, ring, ends, cards, routed, working, rests } = rig(ON)
        routed(() => BUSY)
        working()
        const id = ring()
        const clarify = sends.clarify(id)
        rests(true)
        expect(await clarify).toStrictEqual(BUSY)
        expect([ends, cards()]).toEqual([[], [id]])
      })

      it('off, is refused at once and waits for nothing', async () => {
        const { sends, ring, steps, working } = rig()
        working()
        expect(await sends.clarify(ring())).toEqual(NOT_SENT)
        expect(steps).toEqual([])
      })
    })

    // Diego, 2026-12-01: the agent asks again in its own app, so what it rings next is a ring like any other.
    describe('a Clarify that reached excuses nobody', () => {
      type Rig = ReturnType<typeof rig>
      /** Codex rings [n] times, a minute apart: what each is answered. */
      const others = ({ state, again }: Rig, n: number) => Array.from({ length: n }, (_, i) => {
        state.clock += MIN
        return again('b', `Waiting · Question ${i}`).result
      })
      const shown = (n: number): string[] => Array(n).fill('shown')
      const clarified = async ({ sends, routed }: Rig, id: string) => {
        routed(() => ({ ok: true }))
        expect(await sends.clarify(id)).toEqual(REACHED)
      }

      it('the same line in its minute is limited', async () => {
        const all = rig(ON)
        await clarified(all, all.ring())
        all.state.clock += MIN - 1
        expect(all.again().result).toBe('limited')
      })

      // A route that types answers seconds after its agent started, which may ring by then.
      it('a ring while the route has yet to answer is limited', async () => {
        const { sends, ring, again, cards, answer } = rig(ON)
        const id = ring()
        const clarify = sends.clarify(id)
        await settled(clarify)
        expect([again().result, again('a', ASK_2).result]).toEqual(['limited', 'limited'])
        expect(cards()).toEqual([id])
        answer({ ok: true })
        expect(await clarify).toEqual(REACHED)
      })

      it('the same line is limited after its minute too, until its ten', async () => {
        const all = rig(ON)
        await clarified(all, all.ring())
        all.state.clock += 10 * MIN - 1
        expect(all.again().result).toBe('limited')
        all.state.clock += 1
        expect(all.again().result).toBe('shown')
      })

      it('another line after the minute is limited with the hour spent', async () => {
        const all = rig(ON)
        expect(others(all, NOTICE_HOUR_MAX - 1)).toEqual(shown(NOTICE_HOUR_MAX - 1))
        await clarified(all, all.ring())
        all.state.clock += MIN
        expect(all.again('a', ASK_2).result).toBe('limited')
      })

      it('another line after the minute, with the hour left, is shown and takes one of the twenty', async () => {
        const all = rig(ON)
        await clarified(all, all.ring())
        all.state.clock += MIN
        expect(all.again('a', ASK_2)).toMatchObject({ result: 'shown', card: { rang: true } })
        expect(others(all, NOTICE_HOUR_MAX - 1)).toEqual([...shown(NOTICE_HOUR_MAX - 2), 'limited'])
        // Each is counted from its own time.
        all.state.clock = NOW + MIN + NOTICE_HOUR_MS
        expect(all.again('b', 'Waiting · The last').result).toBe('shown')
      })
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
