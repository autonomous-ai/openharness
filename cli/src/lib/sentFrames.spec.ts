import { describe, expect, it } from 'vitest'
import { SENT_FRAMES_MAX, SENT_FRAMES_MAX_BYTES, SentFrames, unconfirmedMessages } from './sentFrames.js'

const screen = (text: string) => Buffer.from(text)
const texts = (frames: Array<string | Buffer>) => frames.map(String)

describe('the frames a link has not had confirmed', () => {
  it('keeps only the newest, as many as are not confirmed', () => {
    const sent = new SentFrames('binary')
    for (const text of ['a', 'b', 'c']) sent.add(text, true, 2)
    expect(texts(sent.take(2).frames)).toEqual(['b', 'c'])
    expect(sent.take(2).frames).toEqual([]) // handed over once
  })

  it('a message nothing is to be sent again of is counted, not kept', () => {
    const sent = new SentFrames('binary')
    sent.add('a', true, 1)
    sent.add('probe', false, 2)
    sent.add('b', true, 3)
    expect(texts(sent.take(3).frames)).toEqual(['a', 'b'])
    sent.add('c', true, 1)
    sent.add('probe', false, 2)
    expect(texts(sent.take(1).frames)).toEqual([])
  })

  it('a count that cannot be read keeps nothing, and sends nothing again', () => {
    const sent = new SentFrames('binary')
    sent.add('a', true, 1)
    sent.add('b', true, null)
    expect(sent.held).toBe(0)
    expect(sent.take(2)).toEqual({ frames: [], leftOut: 0 })
    sent.add('c', true, 1)
    expect(sent.take(null)).toEqual({ frames: [], leftOut: 0 })
  })

  it.each([
    ['binary', 'words', 'screen'],
    ['words', 'screen', 'words'],
  ] as const)('at its bound in frames, %s go first, the oldest first', (first, kept, gone) => {
    const sent = new SentFrames(first)
    let count = 0
    for (let n = 0; n < 10; n++) { sent.add(`words ${n}`, true, ++count); sent.add(screen(`screen ${n}`), true, ++count) }
    while (count < SENT_FRAMES_MAX + 3) sent.add(first === 'binary' ? screen('later') : 'later', true, ++count)
    expect(sent.held).toBe(SENT_FRAMES_MAX)
    const { frames, leftOut } = sent.take(count)
    expect(leftOut).toBe(3)
    const all = texts(frames)
    expect(all.filter((text) => text.startsWith(kept))).toHaveLength(10)
    expect(all.filter((text) => text.startsWith(gone))).toEqual([3, 4, 5, 6, 7, 8, 9].map((n) => `${gone} ${n}`))
  })

  it('at its bound in bytes too, and with none of the first kind left the oldest of the other goes', () => {
    const sent = new SentFrames('binary')
    const big = 'x'.repeat(SENT_FRAMES_MAX_BYTES.binary / 4)
    for (let n = 1; n <= 5; n++) sent.add(`${n}${big}`, true, n)
    expect(sent.bytes).toBeLessThanOrEqual(SENT_FRAMES_MAX_BYTES.binary)
    expect(texts(sent.take(5).frames).map((text) => text[0])).toEqual(['3', '4', '5'])
  })

  it('one left out for room that arrived after all is not counted as left out', () => {
    const sent = new SentFrames('binary')
    let count = 0
    while (count < SENT_FRAMES_MAX + 2) sent.add(screen('s'), true, ++count)
    expect(sent.take(count - 1).leftOut).toBe(1)
  })

  it('forgets on demand', () => {
    const sent = new SentFrames('binary')
    sent.add('a', true, 1)
    sent.clear()
    expect([sent.held, sent.bytes, sent.take(1).frames]).toEqual([0, 0, []])
  })
})

describe('how many messages of a channel are not confirmed', () => {
  const peer = (sctp: unknown, dataChannelQueue: unknown = []) => ({ sctpTransport: { sctp, dataChannelQueue } })
  const queues = (first: number | null, next: number, waiting = 0) => peer(
    { sentQueue: first === null ? [] : [{ streamSeqNum: first }], outboundQueue: [], outboundStreamSeq: { 1: next } },
    Array(waiting).fill(0))

  it('counts from the oldest message with a part not confirmed, over the end of its numbers too', () => {
    expect(unconfirmedMessages(queues(null, 7), 1)).toBe(0)
    expect(unconfirmedMessages(queues(4, 7), 1)).toBe(3)
    expect(unconfirmedMessages(queues(4, 7, 2), 1)).toBe(5)
    expect(unconfirmedMessages(queues(65_534, 1), 1)).toBe(3)
  })

  it.each([
    ['no peer', null], ['no transport', {}], ['no queues', peer({})], ['a queue that is no list', peer({ sentQueue: 3, outboundQueue: [], outboundStreamSeq: { 1: 2 } })],
    ['no list of waiting ones', { sctpTransport: { sctp: { sentQueue: [], outboundQueue: [], outboundStreamSeq: { 1: 2 } } } }],
    ['a message with no number', peer({ sentQueue: [{}], outboundQueue: [], outboundStreamSeq: { 1: 2 } })],
    ['no next number', peer({ sentQueue: [{ streamSeqNum: 1 }], outboundQueue: [], outboundStreamSeq: {} })],
    ['a field that throws', { get sctpTransport() { throw new Error('gone') } }],
  ])('%s: not known, and never a throw', (_name, pc) => {
    expect(unconfirmedMessages(pc, 1)).toBeNull()
  })
})
