import { describe, expect, it } from 'vitest'
import type { SendOutcome } from './cableSession.js'
import type { SendKind } from './hosts/types.js'
import { Notices, type ReplyPin } from './notices.js'
import { ReplySends } from './replySends.js'

const NOW = 1_800_000_000_000
const MIN = 60_000
const ASK = 'Waiting · Merge it? · Suggest: merge'
const ASK_2 = 'Waiting · Deploy it?'
const CHANGED = { ok: false, message: 'Not sent. Its session changed.' }
const SENDING = { ok: false, message: 'Still sending.' }

/** The desk as it really is, with two agents outside Harness that ring it, and a route whose every answer the test gives:
 *  `a` is Claude Code's, `b` Codex's. */
function rig() {
  const state = { clock: NOW, uuids: 0, listThrows: false, endThrows: false }
  /** What was asked of the desk, the list and the route, in order. */
  const steps: string[] = []
  /** Each card that went, and why. */
  const ends: string[][] = []
  const sent: Array<[agentId: string, text: string, what: SendKind]> = []
  /** The sends it has yet to answer, oldest first, unless [route] answers by itself. */
  const owed: Array<(outcome: SendOutcome) => void> = []
  let route: (() => SendOutcome | Promise<SendOutcome>) | undefined
  const listed = new Map<string, { session?: string; live: boolean }>([
    ['a', { session: 'claude:S1', live: true }], ['b', { session: 'codex:T1', live: true }],
  ])
  const keys: Record<string, string[]> = { a: ['claude:S1'], b: ['codex:T1'] }
  const notices = new Notices({
    connected: () => true,
    needs: () => true,
    resolve: ({ sessionId }) => ({ agentId: sessionId!, keys: keys[sessionId!], host: 'ghostty' }),
    held: () => false,
    present: () => false,
    ask: () => {},
    close: () => {},
    uuid: () => `${String(++state.uuids).padStart(8, '0')}-1111-4111-8111-111111111111`,
    now: () => state.clock,
    clock: () => state.clock,
    changed: () => {},
    count: () => {},
    restored: [],
    log: () => {},
    redraw: () => {},
    hold: () => {},
    after: () => () => {},
    closed: (agentId, { id }, end) => {
      ends.push([agentId, id, end])
      if (state.endThrows) throw new Error('the end')
    },
  })
  const sends = new ReplySends({
    notices: {
      claim: (id) => {
        steps.push('claim')
        const release = notices.claim(id)
        return release && (() => {
          steps.push('release')
          release()
        })
      },
      replied: (id) => {
        steps.push('replied')
        return notices.replied(id)
      },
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
  /** A card of [agentId], a minute after the last one: its id. */
  const ring = (agentId = 'a', line = ASK): string => {
    state.clock += MIN
    return notices.notify({ text: line, engine: agentId === 'b' ? 'codex' : 'claude', sessionId: agentId }).card!.id
  }
  return {
    notices, sends, state, steps, ends, sent, listed, ring,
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
    it.each<[string, { session?: string; live: boolean } | undefined]>([
      ['another session of its engine', { session: 'claude:S2', live: true }],
      ['one whose id only starts the same', { session: 'claude:S10', live: true }],
      ['one that differs in case alone', { session: 'claude:s1', live: true }],
      ['the same id of another engine', { session: 'codex:S1', live: true }],
      ['an id with no engine', { session: 'S1', live: true }],
      ['no session known', { live: true }],
      ['that session, ended', { session: 'claude:S1', live: false }],
      ['another session, ended', { session: 'claude:S2', live: false }],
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
      listed.set('a', { session: 'claude:S2', live: true })
      expect(await sends.voice(pinned, 'Yes')).toEqual(CHANGED)
      listed.set('a', { session: 'claude:S1', live: true })
      expect(await sends.voice(pinned, 'Yes')).toEqual({ ok: true })
      expect(sent.map(([agentId]) => agentId)).toEqual(['a'])
    })

    // The list is asked for the agent the card rang from: one that is on it, for another session, is nobody's answer.
    it('a session listed under another agent id is not its', async () => {
      const { sends, ring, pin, listed, sent } = rig()
      const pinned = pin(ring())
      listed.set('a', { session: 'claude:S2', live: true })
      listed.set('b', { session: 'claude:S1', live: true })
      expect(await sends.voice(pinned, 'Yes')).toEqual(CHANGED)
      expect(sent).toEqual([])
    })

    // What comes later cannot take the words back: they went to the session that rang.
    it('another session once the words are on their way changes nothing, and nothing asks again', async () => {
      const { sends, ring, pin, listed, steps, ends, answer } = rig()
      const id = ring()
      const voice = sends.voice(pin(id), 'Yes')
      listed.set('a', { session: 'claude:S2', live: true })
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
