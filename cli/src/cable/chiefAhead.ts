/**
 * What Chief may say in a moment, made while its model still reads it over (devices/harness-pro/docs/chief.md, `chiefMakes`): a
 * person waits for the longer of the two, and not for both. One text at a time, and nothing of it is told or sent before it is said.
 */
import type { VoiceAccess } from '../chief/types.js'
import { Piece } from './chiefSpeech.js'

/** What is not said by then was not to be said. */
export const AHEAD_MS = 10_000

export class Ahead {
  private made: { text: string; sound: Piece; until: NodeJS.Timeout } | undefined

  constructor(private readonly voice: () => Promise<VoiceAccess | null>) {}

  /** [text] in place of what was made before, which is stopped at the service. None: that alone. */
  makes(text?: string): void {
    const wanted = text?.trim()
    if (wanted === this.made?.text) return
    this.take()?.stop()
    if (!wanted) return
    const { voice } = this
    const sound = new Piece({ async *speak(...asked) { yield* (await voice())?.speak(...asked) ?? [] } }, wanted)
    this.made = { text: wanted, sound, until: setTimeout(() => this.makes(), AHEAD_MS).unref() }
  }

  /** [voice], which is not asked for what is made already. [its]: an agent's own, in which nothing is made ahead. */
  over(voice: VoiceAccess): VoiceAccess {
    return { speak: (text, signal, its) => its === undefined ? this.speak(voice, text, signal) : voice.speak(text, signal, its) }
  }

  private async *speak(voice: VoiceAccess, text: string, signal: AbortSignal): AsyncGenerator<Buffer> {
    const isIt = this.made?.text === text, sound = this.take()
    if (!isIt) sound?.stop()
    else if (sound && !sound.hasFailed) {
      const stop = (): void => sound.stop(signal.reason as Error)
      signal.addEventListener('abort', stop, { once: true })
      let hasBegun = false
      try {
        for await (const part of sound.sound()) {
          hasBegun = true
          yield part
        }
      } catch (error) {
        if (hasBegun || signal.aborted) throw error
      } finally {
        signal.removeEventListener('abort', stop)
      }
      if (hasBegun) return
    }
    // As if nothing had been made.
    yield* voice.speak(text, signal)
  }

  private take(): Piece | undefined {
    const { made } = this
    clearTimeout(made?.until)
    this.made = undefined
    return made?.sound
  }
}
