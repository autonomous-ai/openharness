/**
 * The stream of the next recording to Chief, open before its microphone is. It takes 0.8 s to open (0.68 to 0.88 in twenty recordings
 * of 2026-12-29), and one short word said in that time was made out late, or by the second transcriber alone. The microphone opens
 * after what Chief says, so one is opened as the Pro has all of that, and as they are listened to on with nothing said, and as a Pro is plugged in.
 */
import type { VoiceRecording } from './voiceSegments.js'

/** The server lets a stream without a sound go after 15 s. */
const WAITS_MS = 13_000

/** [waits]: it takes sound still. */
export type AheadRecording = VoiceRecording & { readonly waits: boolean }

export class VoiceAhead {
  private held?: { key: string; stream: AheadRecording; late: NodeJS.Timeout }

  /** Makes one for a recording of this [key], its language and rate, in place of an older one: it has its whole time to wait. */
  open(key: string, make: () => AheadRecording | undefined): void {
    this.drop()
    const stream = make()
    if (stream) this.held = { key, stream, late: setTimeout(() => this.drop(), WAITS_MS).unref() }
  }

  /** It, for such a recording, unless it failed meanwhile. */
  take(key: string): AheadRecording | undefined {
    const { held } = this
    this.held = undefined
    clearTimeout(held?.late)
    if (held?.key === key && held.stream.waits) return held.stream
    held?.stream.abort()
    return undefined
  }

  drop(): void { this.take('') }
}
