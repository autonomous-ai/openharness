/** The shortest unbroken run of 20 ms frames taken for speech, 160 ms: a tap is loud but fades sooner. */
const SPEECH_FRAMES = 8
/** A frame of speech has an RMS over this, and over twice the room's when that is higher. */
const SPEECH_RMS = 300
const OVER_ROOM = 2
/** The room is the frame this far of the way up from the quietest: a short recording is mostly the word itself. */
const ROOM_SHARE = 0.1
/** A voice is as loud as a fifth of a second of it is, in the loudest second: a "No." is that long, and a bang or keys beside the Pro are not. */
const SECOND_FRAMES = 50, STEP_FRAMES = 10, LOUD_FRAMES = 10

/**
 * How loud one capture was: the peak and RMS of 16-bit little-endian mono PCM, in sample units (0..32768), the share of
 * its samples at full scale, per mille, whether the dial's own voice gate heard it, and whether it held speech.
 *
 * Numbers only, so a log can say whether a turn the transcriber answered with nothing was silence, noise or
 * speech without keeping a sample of the audio (OPENHARNES-18: every turn spoken while the dial followed a hidden
 * built-in harness came back empty, and nothing in the log said what the dial had actually recorded).
 *
 * The clip share is counted because the round dial's mic runs at the ES7210's top gain and loud speech saturates: a
 * peak of 32767 cannot tell one touched sample from a flat-topped clip, and this share, from hosts in the field, shows
 * whether a later firmware gain change worked.
 *
 * Summed piece by piece: a long recording is uploaded in segments while the person talks, so no single buffer holds
 * all of it.
 */
export class VoiceLevel {
  private peak = 0
  private squares = 0
  private samples = 0
  private clipped = 0
  // `heard` is the firmware's voice_gate_feed (devices/harness-device/firmware/main/voice_buffer.c), so the daemon and
  // the dial say by one rule whether the gate heard a recording: a 10 ms block is loud when its mean |sample| is over
  // 600, and the recording is heard once 320 ms of loud blocks run unbroken (2026-11-25: an empty transcript mixed a
  // press with nothing said with loud speech the transcriber returned empty). The block under way carries across add()
  // calls, as segments are cut at any sample.
  private readonly block: number
  private readonly needed: number
  private blockSum = 0
  private blockSamples = 0
  private loudSamples = 0
  private heard = false
  // `speech` parts from the gate, which wants 320 ms with no 10 ms dip under a fixed mean: short words, words between
  // pauses and a quiet voice miss it, and were dropped or never tried again (#6372). It asks half the run, of 20 ms
  // frames, over a bar the recording's own room sets, so it is judged in read(), once the room is known. Each whole
  // frame's RMS is kept, in order: a recording is at most 615 s at 16 kHz, about 30,750 numbers,
  // and twice that at the lowest rate, 8 kHz. The frame under way carries
  // across add() calls as the block does.
  private readonly frame: number
  private frameSquares = 0
  private frameSamples = 0
  private readonly frameRms: number[] = []

  constructor(rate: number) {
    this.block = Math.floor(rate / 100)
    this.needed = Math.floor(rate * 320 / 1000)
    this.frame = Math.floor(rate / 50)
  }

  /** 16-bit LE mono; whole samples, but the last call may end in half a sample, which is ignored. */
  add(pcm: Buffer): void {
    const samples = Math.floor(pcm.length / 2)
    for (let i = 0; i < samples; i++) {
      const s = pcm.readInt16LE(i * 2)
      const a = Math.abs(s)
      if (a > this.peak) this.peak = a
      this.squares += s * s
      this.frameSquares += s * s
      if (++this.frameSamples === this.frame) this.endFrame()
      if (s >= 32767 || s <= -32768) this.clipped++
      if (!this.heard) this.gate(a)
    }
    this.samples += samples
  }

  /** [clip] is per mille, to two decimals. [loud]: how loud the voice in it was, however long nobody spoke before or after. */
  read(): { peak: number; rms: number; clip: number; heard: boolean; speech: boolean; loud: number } {
    if (this.samples === 0) return { peak: 0, rms: 0, clip: 0, heard: false, speech: false, loud: 0 }
    return {
      peak: this.peak,
      rms: Math.round(Math.sqrt(this.squares / this.samples)),
      clip: Math.round(this.clipped * 100_000 / this.samples) / 100,
      heard: this.heard,
      speech: this.heard || this.spoke(),
      loud: Math.round(this.loudest()),
    }
  }

  private loudest(): number {
    let most = 0
    for (let from = 0; from < this.frameRms.length; from += STEP_FRAMES) {
      most = Math.max(most, this.frameRms.slice(from, from + SECOND_FRAMES).sort((a, b) => b - a)[LOUD_FRAMES - 1] ?? 0)
    }
    return most
  }

  private endFrame(): void {
    this.frameRms.push(Math.sqrt(this.frameSquares / this.frame))
    this.frameSquares = 0
    this.frameSamples = 0
  }

  private spoke(): boolean {
    const room = [...this.frameRms].sort((a, b) => a - b)[Math.floor(ROOM_SHARE * this.frameRms.length)] ?? 0
    const bar = Math.max(SPEECH_RMS, OVER_ROOM * room)
    let run = 0
    return this.frameRms.some(rms => (run = rms > bar ? run + 1 : 0) >= SPEECH_FRAMES)
  }

  private gate(a: number): void {
    this.blockSum += a
    if (++this.blockSamples < this.block) return
    // The firmware's integer mean.
    if (Math.floor(this.blockSum / this.block) > 600) this.loudSamples += this.block
    else this.loudSamples = 0
    if (this.loudSamples >= this.needed) this.heard = true
    this.blockSum = 0
    this.blockSamples = 0
  }
}
