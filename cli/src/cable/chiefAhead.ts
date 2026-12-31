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
    const { made } = this, sound = this.take(), isIt = made !== undefined && `${text} `.startsWith(`${made.text} `)
    if (!isIt) sound?.stop()
    else if (sound && !sound.hasFailed) {
      const stop = (): void => sound.stop(signal.reason as Error)
      signal.addEventListener('abort', stop, { once: true })
      // Asked for at once, so that it is there as the first of it ends. It is told again what it is said in, as a voice of its own.
      const behind = text.slice(made.text.length).trim(), [feeling = ''] = behind.startsWith('[') ? [] : made.text.match(/\[\w+\] /gu)?.slice(-1) ?? []
      const rest = behind ? new Piece(voice, feeling + behind, signal) : undefined
      let hasBegun = false, isDone = false
      try {
        for await (const part of sound.sound()) {
          hasBegun = true
          yield part
        }
        if (hasBegun && rest) {
          let hasMore = false
          try {
            for await (const part of rest.sound()) {
              hasMore = true
              yield part
            }
          } catch (error) {
            if (hasMore || signal.aborted) throw error
          }
          // Once more: they have heard the beginning, and would be left with half an answer.
          if (!hasMore) yield* voice.speak(feeling + behind, signal)
        }
        isDone = hasBegun
      } catch (error) {
        if (hasBegun || signal.aborted) throw error
      } finally {
        signal.removeEventListener('abort', stop)
        if (!isDone) rest?.stop()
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
