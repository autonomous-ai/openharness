import { describe, expect, it } from 'vitest'

import { PITCHES, spoken, TAPS, unspoken, type Family, type Tap } from './__fixtures__/voiceClips.js'
import { isTooFew, isTooMany, lettersOf, VoiceLevel } from './voiceLevel.js'

const pcm = (...samples: number[]) => {
  const b = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => b.writeInt16LE(s, i * 2))
  return b
}

describe('VoiceLevel', () => {
  const level = (...parts: Buffer[]) => {
    const running = new VoiceLevel(16_000)
    for (const part of parts) running.add(part)
    const { peak, rms } = running.read()
    return { peak, rms }
  }

  it('is zero for silence and for no audio at all', () => {
    expect(level(pcm(0, 0, 0))).toEqual({ peak: 0, rms: 0 })
    expect(level(Buffer.alloc(0))).toEqual({ peak: 0, rms: 0 })
    expect(level()).toEqual({ peak: 0, rms: 0 })
  })

  it('reads signed little-endian samples, the loudest negative one included', () => {
    expect(level(pcm(3, -4))).toEqual({ peak: 4, rms: 4 })
    expect(level(pcm(-32768, 0))).toEqual({ peak: 32768, rms: 23170 })
  })

  it('ignores a trailing half sample', () => {
    expect(level(Buffer.concat([pcm(100), Buffer.from([0x7f])]))).toEqual({ peak: 100, rms: 100 })
  })

  it('reads several captures as the one they make together', () => {
    // sqrt((9 + 16 + 10000) / 3) = 57.8
    expect(level(pcm(3, -4), pcm(100))).toEqual({ peak: 100, rms: 58 })
    expect(level(pcm(3, -4, 100))).toEqual({ peak: 100, rms: 58 })
  })
})

// They thought for some seconds before a short "Yes.". By the whole of the recording it was as loud as the room had been until then, and Chief took it for
// somebody across the office (2026-12-30).
describe('VoiceLevel near', () => {
  const tone = (rms: number, ms: number): Buffer => { const pcm = Buffer.alloc(32 * ms); for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(i % 2 ? rms : -rms, i * 2); return pcm }
  it('a colleague is near until they speak themselves, and far from then on, in the part that was the colleague\'s', () => {
    const level = new VoiceLevel(16_000)
    level.add(tone(900, 1_000))
    expect(level.isNear(0, 1_000)).toBe(true)
    level.add(tone(4_000, 1_000))
    expect([level.isNear(0, 1_000), level.isNear(0, 1_200), level.isNear(0)]).toEqual([false, true, true])
    level.add(tone(900, 1_000))
    expect([level.isNear(2_000), level.isNear(1_700)]).toEqual([false, true])
  })
})

describe('VoiceLevel in one breath', () => {
  const tone = (rms: number, ms: number): Buffer => { const pcm = Buffer.alloc(32 * ms); for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(i % 2 ? rms : -rms, i * 2); return pcm }
  /** A word as near as they are until 1,000 ms, a pause, and [rms] for [ms] behind it; it is made out 500 ms later. */
  const follows = (gap: number, rms: number, ms: number): boolean => {
    const level = new VoiceLevel(16_000)
    for (const [loud, long] of [[40, 600], [4_000, 400], [40, gap], [rms, ms], [40, 500]] as const) level.add(tone(loud, long))
    return level.isOneBreath(1_150, 1_000 + gap + ms + 500)
  }
  it.each([[0, 1_500, 400, true], [600, 1_500, 400, true], [900, 1_500, 400, false], [1_600, 1_500, 400, false], [300, 60, 200, true], [1_200, 60, 300, false]])('a pause of %i ms and a voice of %i for %i ms: %s', (gap, rms, ms, is) => {
    expect(follows(gap, rms, ms)).toBe(is)
  })
  it('the end of a word that was told while it sounded is no new voice, and one that had just begun is', () => {
    const level = new VoiceLevel(16_000)
    for (const [loud, ms] of [[40, 600], [4_000, 500], [40, 300], [4_000, 300], [40, 400]] as const) level.add(tone(loud, ms))
    expect([level.isNearAnew(1_000), level.isNearAnew(1_440), level.isNearAnew(1_300), level.isNearAnew(1_700)]).toEqual([true, true, true, false])
    const alone = new VoiceLevel(16_000)
    for (const [loud, ms] of [[40, 600], [4_000, 500], [40, 700]] as const) alone.add(tone(loud, ms))
    expect([alone.isNear(1_000), alone.isNearAnew(1_000)]).toEqual([true, false])
  })
  it.each([[200, 1_500, 600, 0.6, false], [900, 1_500, 600, 0.6, true], [0, 60, 600, 0, false], [900, 60, 600, 0, false], [200, 1_500, 100, 0, false]])('of what is told at once: %i ms behind them a voice of %i for %i ms is %d of it, after a pause %s', (gap, rms, ms, share, isPause) => {
    const level = new VoiceLevel(16_000)
    for (const [loud, long] of [[40, 600], [4_000, 400], [40, gap], [rms, ms], [40, 600]] as const) level.add(tone(loud, long))
    const is = level.behindNear(300, 1_000 + gap + ms + 300)
    expect([Math.round(is.share * 10) / 10, is.isPause]).toEqual([share, isPause])
  })
  it('nor does anything where nobody has spoken', () => { expect(new VoiceLevel(16_000).runsIn(1_630)).toBe(false) })
  it.each([[0, true], [300, true], [680, true], [760, false], [1_500, false]])('what was made out before anybody near had spoken runs into their voice: %i ms between them, %s', (gap, is) => {
    const level = new VoiceLevel(16_000)
    for (const [loud, ms] of [[40, 700], [700, 750]] as const) level.add(tone(loud, ms))
    for (const [loud, ms] of [[40, gap], [1_700, 440], [40, 300]] as const) level.add(tone(loud, ms))
    expect(level.runsIn(1_630)).toBe(is)
  })
  it('nothing follows where nobody near has spoken, or long after', () => {
    const level = new VoiceLevel(16_000)
    expect(level.isOneBreath(0, 1_000)).toBe(false)
    for (const [loud, ms] of [[40, 600], [4_000, 400], [1_500, 4_000]] as const) level.add(tone(loud, ms))
    expect([level.isOneBreath(1_200, 1_800), level.isOneBreath(4_000, 4_600)]).toEqual([true, false])
  })
})

describe('VoiceLevel loud', () => {
  /** What is heard for [ms] as loud as [rms], one after the other. */
  const loud = (...parts: Array<[ms: number, rms: number]>): number => {
    const level = new VoiceLevel(16_000)
    for (const [ms, rms] of parts) {
      const sound = Buffer.alloc(ms * 32)
      for (let i = 0; i < ms * 16; i++) sound.writeInt16LE(i % 2 ? rms : -rms, 2 * i)
      level.add(sound)
    }
    return level.read().loud
  }

  it.each([0, 0.33, 3, 15])('is that of a short word, however long it was quiet before it: %d s', (seconds) => {
    expect(loud([seconds * 1_000, 40], [250, 3_000], [1_050, 40])).toBe(3_000)
  })

  it('is that of the one who is louder, also where somebody further off speaks for longer', () => {
    expect(loud([4_000, 800], [300, 3_000], [4_000, 800])).toBe(3_000)
  })

  it('is not that of a bang, nor of keys beside it', () => {
    expect(loud([3_000, 40], [160, 20_000], [1_000, 40])).toBe(40)
    expect(loud(...Array.from({ length: 24 }, (): Array<[number, number]> => [[220, 40], [30, 9_000]]).flat())).toBe(40)
  })

  it('is none of nothing, or of less than a word', () => {
    expect([loud(), loud([180, 3_000])]).toEqual([0, 0])
  })
})

// Full scale is where the dial's mic saturates: peak alone cannot tell one touched sample from a flat-topped clip.
describe('VoiceLevel clip', () => {
  /** [n] samples of 1000, with [clipped] of them at full scale, alternating +32767 and -32768. */
  const clipping = (n: number, clipped: number) => {
    const every = Math.floor(n / clipped)
    return pcm(...Array.from({ length: n }, (_, i) => i % every ? 1000 : (i / every) % 2 ? -32768 : 32767))
  }
  const clip = (...parts: Buffer[]) => {
    const level = new VoiceLevel(16_000)
    for (const part of parts) level.add(part)
    return level.read().clip
  }

  it('is the share of samples at full scale, per mille', () => {
    expect(clip(clipping(16_000, 16))).toBe(1)
    expect(clip(clipping(16_000, 5))).toBe(0.31)
  })

  it('does not count a sample just under full scale', () => {
    expect(clip(pcm(32766, -32767, 0, 0))).toBe(0)
  })

  it('is zero for a clean recording and for no audio', () => {
    expect(clip(pcm(1000, -1000))).toBe(0)
    expect(clip()).toBe(0)
  })

  it('counts across adds split at an odd sample offset', () => {
    const whole = clipping(16_000, 16)
    expect(clip(whole.subarray(0, 2 * 8001), whole.subarray(2 * 8001))).toBe(1)
  })
})

/** [ms] of alternating ±[amp] at [rate]. */
const tone = (ms: number, amp: number, rate = 16_000) => {
  const samples = Math.round(ms * rate / 1000)
  return pcm(...Array.from({ length: samples }, (_, i) => i % 2 ? -amp : amp))
}

// The dial firmware's own voice gate (voice_buffer.c voice_gate_feed): 10 ms blocks, a block loud when its mean |sample|
// is over 600, heard once 320 ms of loud blocks run unbroken.
describe('VoiceLevel heard', () => {
  const heard = (rate: number, ...parts: Buffer[]) => {
    const level = new VoiceLevel(rate)
    for (const part of parts) level.add(part)
    return level.read().heard
  }

  it('hears 320 ms of loud blocks, not 310 ms', () => {
    expect(heard(16_000, tone(320, 1000))).toBe(true)
    expect(heard(16_000, tone(310, 1000), tone(500, 0))).toBe(false)
  })

  it('a block is loud only when its mean is over 600', () => {
    expect(heard(16_000, tone(400, 600))).toBe(false)
    expect(heard(16_000, tone(400, 601))).toBe(true)
  })

  it('a quiet block between resets the run', () => {
    expect(heard(16_000, tone(200, 1000), tone(10, 0), tone(200, 1000))).toBe(false)
  })

  it('hears a loud run split across two adds at an odd sample offset', () => {
    const run = tone(330, 1000)
    expect(heard(16_000, run.subarray(0, 2 * 2501), run.subarray(2 * 2501))).toBe(true)
  })

  it('a tap is not heard, however loud', () => {
    expect(heard(16_000, tone(1000, 0), tone(100, 32767), tone(1000, 0))).toBe(false)
  })

  it('once heard, stays heard', () => {
    expect(heard(16_000, tone(320, 1000), tone(2000, 0))).toBe(true)
  })

  it('counts its blocks and run at the recording\'s rate', () => {
    expect(heard(48_000, tone(320, 1000, 48_000))).toBe(true)
    expect(heard(48_000, tone(310, 1000, 48_000))).toBe(false)
  })

  it('hears nothing in no audio', () => {
    expect(heard(16_000)).toBe(false)
  })
})

// #6372: words the gate misses, as they are short, quiet or said with pauses.
describe('VoiceLevel speech', () => {
  const read = (rate: number, ...parts: Buffer[]) => {
    const level = new VoiceLevel(rate)
    for (const part of parts) level.add(part)
    return level.read()
  }
  const speech = (...parts: Buffer[]) => read(16_000, ...parts).speech
  const quiet = tone(400, 0)

  it('is an unbroken 160 ms over the bar, not 140 ms', () => {
    expect(speech(quiet, tone(160, 1000), quiet)).toBe(true)
    expect(speech(quiet, tone(140, 1000), quiet)).toBe(false)
    expect(speech(quiet, tone(140, 1000), tone(20, 0), tone(140, 1000), quiet)).toBe(false)
  })

  it('the bar is an RMS of 300, or twice the room\'s when that is higher', () => {
    expect(speech(quiet, tone(160, 300), quiet)).toBe(false)
    expect(speech(quiet, tone(160, 301), quiet)).toBe(true)
    const room = tone(400, 200)
    expect(speech(room, tone(160, 400), room)).toBe(false)
    expect(speech(room, tone(160, 401), room)).toBe(true)
  })

  it('the room is the frame a tenth of the way up from the quietest', () => {
    // 20 frames: the third quietest is the room, so two silent ones do not make it silent, and three do.
    expect(speech(tone(40, 0), tone(200, 200), tone(160, 400))).toBe(false)
    expect(speech(tone(60, 0), tone(180, 200), tone(160, 400))).toBe(true)
  })

  it('a run split across two adds inside a frame is one run', () => {
    const clip = Buffer.concat([quiet, tone(160, 1000), quiet])
    expect(speech(clip.subarray(0, 2 * 7_501), clip.subarray(2 * 7_501))).toBe(true)
  })

  it('counts its frames at the recording\'s rate', () => {
    const around = tone(400, 0, 48_000)
    expect(read(48_000, around, tone(160, 1000, 48_000), around).speech).toBe(true)
    expect(read(48_000, around, tone(140, 1000, 48_000), around).speech).toBe(false)
  })

  it('what the gate heard is speech, with no room to stand over', () => {
    expect(read(16_000, tone(400, 1000))).toMatchObject({ heard: true, speech: true })
  })

  it('a short word is speech the gate does not hear', () => {
    expect(read(16_000, spoken('one syllable', { rms: 1500, room: 110 }))).toMatchObject({ heard: false, speech: true })
  })

  it('no audio, or less than a frame, is no speech', () => {
    expect(speech()).toBe(false)
    expect(speech(tone(10, 1000))).toBe(false)
  })

  const taps = Object.keys(TAPS) as Tap[]
  /** The clips taken for speech, of those of a family at a loudness: two voices, two taps, each room of 110, 270 and 380
   *  the voice stands twice over. */
  const taken = (family: Family, rms: number) => {
    const clips = [110, 270, 380].filter(room => rms >= 2 * room).flatMap(room => PITCHES.flatMap(pitch =>
      taps.map(tap => spoken(family, { rms, room, pitch, tap }))))
    return `${clips.filter(clip => speech(clip)).length} of ${clips.length}`
  }

  // The rule's true numbers, misses included: a change to one of its constants moves them. The gate hears none of these.
  it.each<[Family, Record<number, string>]>([
    ['one syllable', { 700: '6 of 8', 1000: '11 of 12', 1500: '12 of 12', 2400: '12 of 12', 3300: '12 of 12' }],
    ['two syllables', { 700: '4 of 8', 1000: '4 of 12', 1500: '10 of 12', 2400: '12 of 12', 3300: '12 of 12' }],
    ['a hiss at its end', { 700: '2 of 8', 1000: '4 of 12', 1500: '10 of 12', 2400: '12 of 12', 3300: '12 of 12' }],
    ['a sentence with pauses', { 700: '8 of 8', 1000: '12 of 12', 1500: '12 of 12', 2400: '12 of 12', 3300: '12 of 12' }],
  ])('%s, by loudness', (family, want) => {
    expect(Object.fromEntries(Object.keys(want).map(rms => [rms, taken(family, Number(rms))]))).toEqual(want)
  })

  it.each([300, 600, 800, 3000])('%i ms of taps alone, of silence and of a steady fan is no speech', ms => {
    for (const room of [110, 270, 380]) {
      for (const tap of taps) expect(speech(unspoken(ms, room, tap)), `${tap} taps in ${room}`).toBe(false)
      expect(speech(unspoken(ms, room)), `a room of ${room}`).toBe(false)
    }
    expect(speech(tone(ms, 0))).toBe(false)
    // Over the bar's 300, under the gate's mean of 600.
    for (const fan of [500, 700]) expect(speech(unspoken(ms, fan)), `a fan of ${fan}`).toBe(false)
  })
})

/** A voice by syllables of an eighth of a second, each fading into the next, for [ms] at [rms], over a room at [room], with [quiet] ms of that before and after. */
function speaks(ms: number, rms: number, room: number, quiet = 400): Buffer {
  const samples = 16 * (ms + 2 * quiet), clip = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++) {
    const at = i / 16 - quiet, syllable = at < 0 || at >= ms ? 0 : 1.9 * Math.sin(Math.PI * (at % 125) / 125) ** 2
    clip.writeInt16LE(Math.round((syllable * rms * Math.sin(i * 0.12) + room * Math.sin(i * 0.31)) * Math.SQRT2), 2 * i)
  }
  return clip
}

// "The words of a voice as low as 300 reach him whole", on the wire, had come as nothing: what is counted for it is not how long somebody spoke up, but whether there
// was a sound that the words may stand in (2026-12-30).
describe('the sound that words may stand in', () => {
  const sounded = (clip: Buffer) => { const level = new VoiceLevel(16_000); level.add(clip); return level.mayHaveSpoken() }
  const SENTENCE = 'Tell the planner that I moved the meeting to Friday.'
  it.each<[string, number, number, number?]>([
    ['a low voice in a quiet room', 120, 20], ['one below what counts as speaking up', 280, 60], ['a voice in a loud office', 900, 400], ['one as loud as others there', 1_300, 1_000],
    // They tap, speak at once and tap to send: no part of it is the room.
    ['a recording that is their words from end to end', 1_800, 20, 0], ['and that in an office', 1_800, 500, 0],
  ])('is there for %s: nothing of it is dropped', (_name, rms, room, quiet) => {
    expect(isTooMany(SENTENCE, sounded(speaks(3_000, rms, room, quiet)))).toBe(false)
  })
  it.each([20, 100, 270])('is not there in a room at %i with nobody in it, whatever the recognizer writes', (room) => {
    expect(sounded(speaks(0, 0, room, 2_000))).toBe(0)
    expect(isTooMany(SENTENCE, sounded(speaks(0, 0, room, 2_000)))).toBe(true)
  })
  it('and a bang holds no sentence', () => { expect(isTooMany(SENTENCE, sounded(speaks(125, 4_000, 60, 1_500)))).toBe(true) })
  it('is told of a part of it: behind their sentence a knock has less of it than a word in a low voice', () => {
    const behind = (ms: number, rms: number) => { const level = new VoiceLevel(16_000); level.add(Buffer.concat([speaks(2_000, 1_800, 40, 400), speaks(ms, rms, 40, 800)])); return level.mayHaveSpoken(3_300, 4_800) }
    expect(behind(120, 2_000)).toBeLessThan(200)
    for (const rms of [1_800, 600, 250]) expect(behind(300, rms), String(rms)).toBeGreaterThanOrEqual(200)
  })
  it('of a room that is as loud as a voice nothing is known, so nothing is dropped for it', () => { expect(isTooMany(SENTENCE, sounded(speaks(0, 0, 420, 2_000)))).toBe(false) })
})

describe('more words than the loud speech can hold', () => {
  it.each([
    [13, 780, false], [11, 540, false], [19, 840, false], [4, 100, false],
    [32, 320, true], [48, 220, true], [10, 0, false], [11, 0, true],
    [26, 320, false], [27, 320, true], [21, 220, false], [22, 220, true],
  ])('counts %i letters in %i ms, too many is %s', (letters, ms, tooMany) => {
    expect(isTooMany('a'.repeat(letters), ms)).toBe(tooMany)
  })

  it.each(['Yes.', 'Yeah.', 'No.', 'Ừ.', 'Được.', 'Vâng.'])('keeps a short answer even when the meter misses it', (text) => {
    expect(isTooMany(text, 0)).toBe(false)
  })

  const mostIn = (clip: Buffer) => { const level = new VoiceLevel(16_000); level.add(clip); return level.mayHaveSpoken() }
  const mixed = (one: Buffer, other: Buffer) => { const out = Buffer.from(one); for (let i = 0; i + 1 < out.length; i += 2) out.writeInt16LE(Math.max(-32_768, Math.min(32_767, one.readInt16LE(i) + other.readInt16LE(i % other.length))), i); return out }

  it.each([800, 1_200, 1_600, 2_400])('throws no sentence away as the room is loud: a fan of %i under a voice of 2,400', (fan) => {
    const voice = spoken('a sentence with pauses', { rms: 2_400, room: 270 })
    expect(isTooMany('Keep both of them until the count is over, then tell me.', mostIn(mixed(voice, unspoken(voice.length / 32, fan))))).toBe(false)
  })

  it('nor as they begin at the tap and leave no quiet in it', () => {
    expect(isTooMany('How many orders came in?', mostIn(Buffer.alloc(12_800, 7)))).toBe(false)
  })

  it('and still counts nothing in a still room, and little in a bang', () => {
    for (const room of [20, 110, 250]) expect(mostIn(unspoken(2_000, room)), `a room of ${room}`).toBe(0)
    expect(mostIn(Buffer.concat([unspoken(500, 110), Buffer.alloc(6_400, 20), unspoken(1_300, 110)]))).toBe(200)
  })

  it('counts spoken letters, not punctuation or combining marks', () => {
    const text = 'Được rồi, gửi đi nhé.'
    const ms = (lettersOf(text) - 10) * 20
    expect(isTooMany(text.normalize('NFD'), ms)).toBe(false)
    expect(isTooMany(text, ms - 20)).toBe(true)
  })
})

describe('for how long somebody spoke', () => {
  it('is the same whether it is asked for as it goes or once at the end', () => {
    const clip = Buffer.concat([unspoken(700, 270), spoken('a sentence with pauses', { rms: 1_500, room: 270 }), spoken('two syllables', { rms: 3_300, room: 270 }), unspoken(900, 270)])
    const asked = new VoiceLevel(16_000)
    for (let at = 0; at < clip.length; at += 3_200) {
      asked.add(clip.subarray(at, at + 3_200))
      const once = new VoiceLevel(16_000)
      once.add(clip.subarray(0, at + 3_200))
      expect(asked.read()).toEqual(once.read())
    }
  })

  const spokenIn = (clip: Buffer, from = 0) => { const level = new VoiceLevel(16_000); level.add(clip); return level.spokenFrom(from) }

  it('is the words alone, whatever room and pauses are round them', () => {
    for (const room of [110, 270, 380]) for (const pitch of PITCHES) for (const rms of [2_000, 3_300]) {
      expect(spokenIn(spoken('one syllable', { rms, room, pitch })), `${rms} in ${room}`).toBeLessThanOrEqual(280)
      // Nine syllables of 1,520 ms, with 2.3 s of pauses between them.
      const long = spokenIn(spoken('a sentence with pauses', { rms, room, pitch }))
      expect(long).toBeGreaterThan(1_000)
      expect(long).toBeLessThanOrEqual(1_520)
    }
    expect(spokenIn(Buffer.concat([spoken('one syllable', { rms: 3_300, room: 270 }), unspoken(3_000, 270)]), 1_500)).toBe(0)
    expect(spokenIn(unspoken(3_000, 270))).toBe(0)
  })

  it.each([['Yes.', 580, false], ['Yes,', 960, true], ['Ừ.', 360, false], ['Ừ', 1_060, true], ['No, leave it.', 1_120, false], ['', 380, false],
    ['はい。', 700, false], ['了解', 800, false], ['9:30.', 1_400, false], ['Yes, but not today.', 1_420, false]])('"%s" in %i ms: too few is %s', (text, ms, is) => {
    expect(isTooFew(text, ms)).toBe(is)
  })
})
