/**
 * What a Codex thread runs now, as finished launch words for its restart (#6038): `-m <model>`, and
 * `-c model_reasoning_effort="<effort>"` when the thread names one. Codex 0.172.0 and 0.180.0 restore a thread's own model
 * and effort on a resume only when its launch names no model, provider or effort, and a model or an effort alone stops
 * that restore (the #6038 kit, on the stubs). So the answer gives both. A thread on the model's own default (a null
 * effort) gets `-m` alone, so a top-level `model_reasoning_effort` in the home it restarts in applies, not that default:
 * a stated limit (leader, #6038).
 *
 * The rule is the issue's table (comment 7990055176): the later of the last `turn_context` and the last
 * `thread_settings_applied` of this thread. A pick writes the second once the thread has had a turn, a turn writes the
 * first, so the newer is what a resume would run. A subagent writes its own rollout (`session_meta.thread_source:
 * "subagent"`), so the main thread's file holds only its own turns; a `thread_settings_applied` of another thread id
 * counts as none. Words this reader does not know are no record, and it looks further back. It reads the file backwards,
 * its newest READ_BYTES at most, and holds nothing but the walk's line.
 */
import { scanRecordsBackward } from '../../lib/transcriptTail.js'
import { storedLaunchModel } from '../../lib/launchModel.js'
import { transcriptStat } from '../kit/transcriptOpen.js'
import { record, text } from '../kit/runtime.js'
import { READ_BYTES, RECORD_BYTES, type RestartAnswer, type RestartAsk } from '../worker/restartProtocol.js'
import { CODEX_EFFORTS } from './launch.js'

/** Only a line holding one of these is parsed. Inside a JSON string its quotes are escaped, so no text holds one, and the
 *  instructions, tools and messages, most of a rollout's bytes, are passed over unread. */
const MARKERS = ['"type":"turn_context"', '"type":"thread_settings_applied"'].map((marker) => Buffer.from(marker))

/** What one rollout line says the thread runs: its words, or undefined when the line is none this reads. */
function wordsOf(line: Buffer, sessionId: string): string[] | undefined {
  if (!MARKERS.some((marker) => line.includes(marker))) return undefined
  let raw: unknown
  try { raw = JSON.parse(line.toString('utf8')) } catch { return undefined }
  const r = record(raw), payload = record(r?.payload)
  let source: Record<string, unknown> | null = null, effort: unknown
  if (r?.type === 'turn_context' && payload) {
    // 0.172 and 0.180 write `effort`, older rollouts `reasoning_effort`. A turn on the model's own default names neither
    // (or null): that turn runs the model alone.
    source = payload
    effort = payload.effort ?? payload.reasoning_effort ?? null
  } else if (r?.type === 'event_msg' && payload?.type === 'thread_settings_applied' && payload.thread_id === sessionId) {
    // A settings record that leaves the effort out says nothing of it (undefined), unlike one that names its null default.
    source = record(payload.thread_settings)
    effort = source?.reasoning_effort
  }
  const named = text(source?.model)
  const model = named ? storedLaunchModel({ model: named, effort: null })?.model : null
  if (!model || model === 'default') return undefined
  if (effort === null) return ['-m', model]
  if (typeof effort !== 'string' || effort === 'auto' || !CODEX_EFFORTS.has(effort)) return undefined
  return ['-m', model, '-c', `model_reasoning_effort="${effort}"`]
}

/**
 * [ask]'s launch words, or null when its rollout says nothing to pass, cannot be read, changed under the walk, or the walk
 * reached [until], a performance.now() time. [walk] is the core's walk; a test hands its own.
 */
export async function codexRestartArgs(ask: RestartAsk, until: number, walk = scanRecordsBackward): Promise<RestartAnswer | null> {
  let size: number, file: { device: string; inode: string }
  try {
    const info = await transcriptStat(ask.transcriptPath, process.platform, { bigint: true })
    size = Number(info.size)
    file = { device: String(info.dev), inode: String(info.ino) }
  } catch {
    return null
  }
  const floor = Math.max(0, size - READ_BYTES)
  let found: string[] | undefined
  let late = false
  /** Whether the walk ends at the record starting at [offset]: its time is up, or the record starts past the bound and so
   *  does every older one. Asked of a record over RECORD_BYTES too, which the walk passes over unread. */
  const stop = (offset: number): boolean => {
    if (performance.now() >= until) { late = true; return true }
    return offset < floor
  }
  try {
    const whole = await walk(ask.transcriptPath, size, (line, offset) => {
      if (stop(offset)) return true
      found = wordsOf(line, ask.sessionId)
      return !!found
    }, RECORD_BYTES, stop, file)
    if (!whole || late) return null
  } catch {
    return null
  }
  return found ? { args: found, rule: 'thread' } : null
}
