import { describe, expect, it, vi } from 'vitest'
import { isVietnamese, OTHER_MS, VoiceEars } from './voiceEars.js'
import type { VoiceStream } from './voiceStream.js'

describe('Vietnamese, as a recognizer writes it', () => {
  it.each([
    'Ừ.', 'Không.', 'Xong.', 'Xong chưa?', 'Khoan.', 'Cho đi.', 'Để mai.', 'Thôi, theo em.', 'Nhờ dóc in lại bảng giá.', 'Web mobile sao rồi?', 'Den mac mini còn 9 GB.', 'Bảng giá có mấy trang?', 'Trang web page xong rồi, publish được.',
    'Approve luôn, đúng không?',
  ])('is: %s', (text) => { expect(isVietnamese(text)).toBe(true) })

  // What came of English in a stream for Vietnamese: marks here and there, and words that are none.
  it.each(['', '...', 'Yes.', 'What do they need from us?', 'How long do you usuly take?', 'Read mebacory list.', 'Tell them to ra ft towardsign for', 'What did you Just chào share.', 'Stop.'])('is not: %s', (text) => {
    expect(isVietnamese(text)).toBe(false)
  })

  it('has names of agents in it that say nothing of the language', () => {
    expect([isVietnamese('Harbor xong.'), isVietnamese('Harbor xong.', new Set(['harbor']))]).toEqual([false, true])
  })
})

/** One stream as the ears drive it: what it has so far, and what it ends with. */
function streamOf(ends: string | Error | null, { soFar = '', spoken = 900, waits = true }: { soFar?: string | null; spoken?: number; waits?: boolean } = {}) {
  let end = (_: string): void => {}
  return {
    waits, push: vi.fn(), abort: vi.fn(), wentOn: vi.fn(), paused: vi.fn(), isSure: vi.fn(() => soFar !== ''), again: vi.fn(async () => ({ text: 'again', end: 'answered' as const })),
    finish: vi.fn((_isVoice?: boolean) => ends instanceof Error ? Promise.reject(ends) : ends === null ? new Promise<string>((resolve) => { end = resolve }) : Promise.resolve(ends)),
    ends: (text: string) => end(text), soFar: () => soFar === null ? undefined : { text: soFar, isFinal: true }, spokenFrom: () => spoken, spokenAfter: () => soFar?.length ?? 0, unsure: () => [soFar], level: () => ({ heard: true }),
    mayHaveSpoken: () => 1_000, counts: () => ({ segments: 1, early: 0, retries: 0 }), speaks: () => true, isNear: () => false,
  }
}
function earsOf(own: ReturnType<typeof streamOf>, other: ReturnType<typeof streamOf>) {
  const logged: string[] = [], waits: Array<{ fire: () => void; ms: number }> = []
  const ears = new VoiceEars({ own: own as unknown as VoiceStream, other: other as unknown as VoiceStream, terms: ['Night Harbor', 'Docs'], log: (line) => logged.push(line),
    timer: { set: (fire, ms) => { const wait = { fire, ms }; waits.push(wait); return wait }, clear: (wait) => { waits.splice(waits.indexOf(wait as never), 1) } } })
  return { ears, logged, waits }
}

describe('two streams for what is said to Chief', () => {
  it.each([
    ['a Vietnamese sentence, whatever English is made of it', 'Nhờ dóc in lại bảng giá.', 'Now you\'re doc in light bang yeah and more.', 'own'],
    ['a short yes', 'Ừ.', 'Um, uh.', 'own'],
    ['one with a name in it alone', 'Harbor xong.', 'Harbor song and dance.', 'own'],
    ['English of which its own has nothing', '', 'What do they need from us?', 'other'],
    ['English of which its own has wrong words', 'What do they nid?', 'What do they need from us?', 'other'],
    ['what is the same in both', 'Yes.', 'Yes.', 'own'],
    ['what the other has not', 'Stop.', '', 'own'],
    ['nothing in either', '', '', 'own'],
  ])('%s', async (_name, first, second, taken) => {
    const own = streamOf(first, { soFar: first }), other = streamOf(second, { soFar: second }), { ears, logged, waits } = earsOf(own, other), words = taken === 'own' ? first : second
    // While they speak, and at the end.
    expect([ears.soFar()?.text, ears.unsure(), ears.spokenAfter()]).toEqual([words, [words], words.length])
    await expect(ears.finish(true)).resolves.toBe(words)
    expect([ears.soFar()?.text, ears.unsure(), waits]).toEqual([words, [words], []])
    expect([own.finish, other.finish].map(({ mock }) => mock.calls)).toEqual([[[true]], [[true]]])
    expect(other.abort).toHaveBeenCalledTimes(taken === 'own' ? 1 : 0)
    expect(logged).toEqual([`cable: voice ears · own=${first.length} other=${taken === 'own' && first !== 'Yes.' && first !== 'Stop.' ? 0 : second.length} taken=${taken}`])
  })

  // It is taken back in the end, and until then Chief may think about the English.
  it('takes English for theirs while its own has one word of a whole sentence, and is not sure of it before the end', async () => {
    const own = streamOf('', { soFar: 'Hào' }), other = streamOf('What is new?', { soFar: 'What is new?' }), { ears } = earsOf(own, other)
    expect(ears.soFar()).toEqual({ text: 'What is new?', isFinal: false })
    await expect(ears.finish()).resolves.toBe('What is new?')
    expect(ears.soFar()).toEqual({ text: 'What is new?', isFinal: true })
    // Half of a Vietnamese sentence stays that: a third transcriber is asked for all of it, as ever.
    const half = earsOf(streamOf('Hào', { soFar: 'Hào' }), streamOf('How long is it?', { soFar: 'How long is it?' })).ears
    await expect(half.finish()).resolves.toBe('Hào')
    expect(half.soFar()).toEqual({ text: 'Hào', isFinal: true })
  })

  it('waits for no English where its own has their words', async () => {
    const { ears } = earsOf(streamOf('Để mai.'), streamOf(null))
    await expect(ears.finish()).resolves.toBe('Để mai.')
  })

  it('waits a moment for the other where its own has none, and no longer', async () => {
    const late = streamOf(null), { ears, waits } = earsOf(streamOf(''), late), done = ears.finish()
    await vi.waitFor(() => expect(waits.map(({ ms }) => ms)).toEqual([OTHER_MS]))
    late.ends('What is new?')
    await expect(done).resolves.toBe('What is new?')
    const never = streamOf(null), second = earsOf(streamOf('What nu'), never), over = second.ears.finish()
    await vi.waitFor(() => expect(second.waits).toHaveLength(1))
    second.waits[0]!.fire()
    await expect(over).resolves.toBe('What nu')
    expect(never.abort).toHaveBeenCalledOnce()
  })

  it('goes on with its own where the other fails, and sends it no more', async () => {
    const broken = streamOf('never asked', { waits: false }), first = earsOf(streamOf('What nu'), broken)
    first.ears.push(Buffer.alloc(2))
    expect([broken.push.mock.calls.length, broken.abort.mock.calls.length, first.ears.waits]).toEqual([0, 1, true])
    await expect(first.ears.finish()).resolves.toBe('What nu')
    expect(broken.finish).not.toHaveBeenCalled()
    await expect(earsOf(streamOf('What nu'), streamOf(new Error('down'))).ears.finish()).resolves.toBe('What nu')
  })

  it('fails as its own does: a day\'s voice that is spent is said', async () => {
    await expect(earsOf(streamOf(new Error('spent')), streamOf('What is new?')).ears.finish()).rejects.toThrow('spent')
  })

  it('has its own words so far where that one went over to today\'s path', () => {
    expect(earsOf(streamOf('', { soFar: null }), streamOf('', { soFar: 'What is new?' })).ears.soFar()).toBeUndefined()
  })

  it('asks a third transcriber through its own, and only for what neither is sure of', async () => {
    const own = streamOf(''), other = streamOf('', { soFar: 'What is new?' }), { ears } = earsOf(own, other)
    ears.paused()
    ears.wentOn()
    expect([(own.paused.mock.calls[0] as unknown as [() => boolean])[0](), own.wentOn.mock.calls.length, other.paused.mock.calls.length]).toEqual([true, 1, 0])
    await expect(ears.again(2_500, true)).resolves.toEqual({ text: 'again', end: 'answered' })
    expect([own.again.mock.calls, other.again.mock.calls]).toEqual([[[2_500, true]], []])
  })

  it('gives both the same sound, asks one of them about it, and ends both', () => {
    const own = streamOf(''), other = streamOf(''), { ears } = earsOf(own, other), sound = Buffer.alloc(4)
    ears.push(sound)
    ears.abort()
    expect([own, other].map((one) => [one.push.mock.calls, one.abort.mock.calls.length])).toEqual([[[[sound]], 1], [[[sound]], 1]])
    expect([ears.level(), ears.spokenFrom(0), ears.mayHaveSpoken(), ears.counts(), ears.speaks(0), ears.isNear(0)]).toEqual([{ heard: true }, 900, 1_000, { segments: 1, early: 0, retries: 0 }, true, false])
  })
})
