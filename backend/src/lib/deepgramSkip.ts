// When the batch voice route (routes/voice.ts) stops asking Deepgram first (#6077). With Deepgram down, every clip would
// wait out its fault, up to 20 s, before the fallback is asked. So a timeout, or three other faults in a row, sends
// clips to the fallback first for 60 s; then one clip at a time tries Deepgram, and its answer ends the skip.
//
// Kept per process, as Deepgram is judged by this process's own calls: a restart starts with it up. And one per model,
// as one can be down while the other answers: vi's uploads go to a model of their own. No user and no text is kept or
// logged.
import { DeepgramError, type DeepgramWavModel } from './deepgramWav.js'
import { logger } from '../utils/logger.js'

/** How long clips skip Deepgram before one tries it again. */
const SKIP_MS = 60_000
/** A fault that comes back at once costs little wait, so it takes three; a timeout costs 20 s, so one is enough. */
const FAULTS = 3
/** The faults that start a skip came within this. */
const FAULTS_WITHIN_MS = 60_000

/** Whether a fault says Deepgram is down, for everyone. Any other 4xx and an unreadable answer can be about the clip
 *  itself, and one person's broken uploads must not move everyone off Deepgram: they count for nothing and reset
 *  nothing. */
function counts(err: unknown): err is DeepgramError {
  return err instanceof DeepgramError && /^(timeout|network|key|401|402|403|429|5\d\d)$/.test(err.code)
}

/** Where a clip the fallback takes goes first: `open` Deepgram, as always; `skip` the fallback; `trial` Deepgram, the
 *  one clip that tries it while the others skip. */
export type DeepgramPlace = 'open' | 'skip' | 'trial'

export interface DeepgramSkip {
  /** This clip's place. A `trial` must then go through watch(), which gives its place back. */
  place(): DeepgramPlace
  /** Runs one Deepgram call, any clip's, and learns from how it ends. */
  watch<T>(place: DeepgramPlace, call: () => Promise<T>): Promise<T>
}

/** One model's skip: only that model's calls go through it. */
export function createDeepgramSkip(model: DeepgramWavModel, now: () => number = () => performance.now()): DeepgramSkip {
  /** When the last counted faults with no answer between them came, FAULTS of them at most. */
  let faults: number[] = []
  let lastAnswerAt = -Infinity
  let skipping: { since: number; until: number; skipped: number; trialOut: boolean } | undefined

  function answered(): void {
    faults = []
    lastAnswerAt = now()
    if (!skipping) return
    logger.info('voice-stt deepgram skip ended', {
      model, ms: Math.round(now() - skipping.since), skipped: skipping.skipped,
    })
    skipping = undefined
  }

  function faulted(code: string, place: DeepgramPlace): void {
    const at = now()
    if (skipping) {
      // Only the trial's says it is still down now: another's call may have begun before the skip did.
      if (place === 'trial') skipping.until = at + SKIP_MS
      return
    }
    faults = [...faults.filter((earlier) => at - earlier <= FAULTS_WITHIN_MS), at]
    if (code !== 'timeout' && faults.length < FAULTS) return
    skipping = { since: at, until: at + SKIP_MS, skipped: 0, trialOut: false }
    logger.warn('voice-stt deepgram skip started', { model, cause: code })
  }

  return {
    place() {
      if (!skipping) return 'open'
      if (now() >= skipping.until && !skipping.trialOut) {
        skipping.trialOut = true
        return 'trial'
      }
      skipping.skipped++
      return 'skip'
    },
    async watch(place, call) {
      const began = now()
      try {
        const answer = await call()
        answered()
        return answer
      } catch (err) {
        // Deepgram has answered since an older call began: that call's fault says nothing of it now.
        if (counts(err) && began >= lastAnswerAt) faulted(err.code, place)
        throw err
      } finally {
        if (place === 'trial' && skipping) skipping.trialOut = false
      }
    },
  }
}
