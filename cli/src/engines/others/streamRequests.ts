/**
 * The other engines' live streams on their worker's link (engines/others/streams.ts): open one, act on one, and the one
 * wait the core holds for all of them (engines/worker/otherStreamProtocol.ts). Each answer is checked and bounded by the core
 * as well (core/engines/otherStreams.ts); these check what the core sends, and answer only the core's own call.
 */
import type { ServiceRequests } from '../../core/api.js'
import { TranscriptRefused } from '../kit/transcriptOpen.js'
import { isOtherEngine } from '../otherEngines.js'
import { liveStamp } from '../worker/liveProtocol.js'
import { record } from '../worker/protocol.js'
import { readerPath } from '../worker/readerChecks.js'
import { createReplyParts, type ReplyParts } from './readerRequests.js'
import {
  STREAM_ANSWER_BYTES, STREAM_OP, STREAM_OPEN, STREAM_STORE, STREAMS_MAX, STREAM_VERSION, STREAMS_WAIT, STREAMS_WAIT_MS, type StreamFrame, type StreamOp,
} from '../worker/otherStreamProtocol.js'
import type { OtherStreams, StreamOpen } from './streams.js'
import { env } from '../../config/env.js'
import { errorKind } from '../../lib/log.js'
import { hermesDbPath } from '../hermes/contract.js'
import { openclawSessionDb } from '../../lib/openclawStore.js'

const OPS: readonly StreamOp[] = ['close', 'abort', 'cancel', 'open', 'drain', 'tail', 'task', 'pane', 'release', 'forget', 'waiting']
/** What is wrong with the transcript itself: the core answers each its own way. Anything else is this worker's failure. */
const OPEN_ERRORS = ['ENGINE_TRANSCRIPT_CHANGED', 'ENGINE_TRANSCRIPT_REFUSED']
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200
/** A byte of a transcript, when one is named. */
const byte = (value: unknown): value is number | undefined => value === undefined || (Number.isSafeInteger(value) && (value as number) >= 0)
/** What a Task hook's input may hold: Cursor's own, as its hook sent it, bounded. */
const TASK_INPUT_BYTES = 256 * 1024

function openOf(payload: Record<string, unknown>): StreamOpen | null {
  const s = payload.session, resume = payload.resume, { end, abandonAt } = payload
  if (!id(payload.token) || !record(s) || !id(s.agentId) || !id(s.sessionId) || typeof s.engine !== 'string' || !isOtherEngine(s.engine)
    || (s.transcriptPath !== null && !readerPath(s.transcriptPath)) || (s.store !== null && !readerPath(s.store))
    || typeof payload.live !== 'boolean' || typeof payload.held !== 'boolean' || !byte(end) || !byte(abandonAt)
    || (resume !== undefined && !(record(resume) && typeof resume.turnOpen === 'boolean'
      && byte(resume.offset) && (resume.stamp === undefined || liveStamp(resume.stamp))))) return null
  return { token: payload.token, live: payload.live, held: payload.held,
    ...(end !== undefined ? { end } : {}), ...(abandonAt !== undefined ? { abandonAt } : {}),
    session: { agentId: s.agentId, sessionId: s.sessionId, engine: s.engine, transcriptPath: s.transcriptPath as string | null, store: s.store as string | null },
    ...(resume !== undefined ? { resume: resume as StreamOpen['resume'] } : {}) }
}

export interface OtherStreamRequestDeps {
  streams: OtherStreams
  /** The replies kept in parts, shared with the reads' (engines/others/readerRequests.ts). */
  parts?: ReplyParts
  waitMs?: number
  answerBytes?: number
}

export function otherStreamRequests(deps: OtherStreamRequestDeps): ServiceRequests {
  const { streams } = deps
  const parts = deps.parts ?? createReplyParts()
  const waitMs = deps.waitMs ?? STREAMS_WAIT_MS
  const answerBytes = deps.answerBytes ?? STREAM_ANSWER_BYTES
  const failure = (code: string) => ({ version: STREAM_VERSION, error: code })
  const fromCore = (payload: Record<string, unknown>, asker: Parameters<ServiceRequests[string]>[1]): boolean =>
    asker.owner && asker.local && asker.connection === undefined && payload.version === STREAM_VERSION
  const answer = (value: Record<string, unknown>) => parts.send({ version: STREAM_VERSION, answer: value })
  /** One wait at a time: the core's next one ends the last, answered with nothing. */
  let waiting: { done: (answer: Record<string, unknown>) => void } | null = null
  const pages = (): Record<string, unknown> => {
    const out: Array<{ token: string; frames: StreamFrame[] }> = []
    let bytes = 0
    // Every stream's oldest frames first, until the answer is full: one frame larger than that goes alone.
    for (const stream of streams.pending()) {
      const frames: StreamFrame[] = []
      for (const entry of stream.outbox) {
        if (bytes && bytes + entry.bytes > answerBytes) break
        frames.push(entry.frame); bytes += entry.bytes
      }
      if (frames.length) out.push({ token: stream.token, frames })
      if (bytes >= answerBytes) break
    }
    return { pages: out, lost: streams.ack({}) }
  }
  // What one read made goes in one answer: the frames its lines made at once, before anything else runs, together.
  let flushing = false
  streams.onMade(() => {
    if (!waiting || flushing) return
    flushing = true
    queueMicrotask(() => {
      flushing = false
      const held = waiting
      if (!held || (!streams.pending().length && !streams.lost())) return
      waiting = null
      held.done(pages())
    })
  })

  return {
    [STREAM_STORE]: async (payload, asker) => {
      const session = payload.session
      if (!fromCore(payload, asker) || !record(session) || !id(session.sessionId)
        || !['hermes', 'openclaw'].includes(session.engine as string)
        || ![session.hermesHome, session.openclawStateDir].every(path => path === undefined || path === null || readerPath(path))
        || (session.pid !== undefined && !(Number.isSafeInteger(session.pid) && (session.pid as number) >= 0))) return failure('ENGINE_INVALID_REQUEST')
      try {
        if (session.engine === 'hermes') {
          const { findHermesHomeForSession, sameHermesHome } = await import('../hermes/home.js')
          if (session.hermesHome) return answer({ store: hermesDbPath(session.hermesHome as string) })
          // `hermesHome: null` means the default home on every Hermes path. #4342 moved this lookup here and answered the
          // default home too, so the core recorded it on an attach during a stop and the stop's identity check refused the
          // Close (#4361). Only a profile home the row did not know is news to the core.
          const found = await findHermesHomeForSession(session.sessionId)
          const store = hermesDbPath(found ?? env.HERMES_HOME)
          return answer(found && !sameHermesHome(found, env.HERMES_HOME) ? { store, home: found } : { store })
        }
        return answer({ store: await openclawSessionDb(session.sessionId, { pid: session.pid as number ?? 0, stateDir: session.openclawStateDir as string | null | undefined }) })
      } catch (error) {
        console.warn(`[engine-others] store lookup unavailable · ${errorKind(error)}`)
        return failure('ENGINE_UNAVAILABLE')
      }
    },
    [STREAM_OPEN]: async (payload, asker, closed) => {
      if (!fromCore(payload, asker)) return failure('ENGINE_INVALID_REQUEST')
      const ask = openOf(payload)
      if (!ask) return failure('ENGINE_INVALID_REQUEST')
      if (closed?.aborted) return failure('ENGINE_UNAVAILABLE')
      const aborted = () => streams.forget(ask.token)
      closed?.addEventListener('abort', aborted, { once: true })
      let opened
      try { opened = await streams.open(ask) } catch (error) {
        const code = error instanceof Error && error.message === 'ENGINE_TRANSCRIPT_TOO_LARGE' ? 'LIVE_TRANSCRIPT_TOO_LARGE' : 'LIVE_OPEN_FAILED'
        // A refused one is said once, by the core, with the hold it ends in.
        if (!(error instanceof TranscriptRefused)) console.warn(`[engine ${ask.session.engine}] ${code}`)
        streams.forget(ask.token)
        return failure(error instanceof Error && OPEN_ERRORS.includes(error.message) ? error.message : 'ENGINE_UNAVAILABLE')
      } finally { closed?.removeEventListener('abort', aborted) }
      // A core that went while this opened has nobody to follow it for.
      if (closed?.aborted) { streams.forget(ask.token); return failure('ENGINE_UNAVAILABLE') }
      return opened ? answer(opened as unknown as Record<string, unknown>) : failure('ENGINE_UNAVAILABLE')
    },
    [STREAM_OP]: async (payload, asker) => {
      if (!fromCore(payload, asker) || typeof payload.op !== 'string' || !OPS.includes(payload.op as StreamOp)) return failure('ENGINE_INVALID_REQUEST')
      const op = payload.op as StreamOp
      // A drain with no stream named is of every stream: the core's reconciliation, which reads every transcript.
      if (op === 'drain' && payload.token === undefined) {
        await Promise.all(streams.all().map(stream => streams.drain(stream).catch(() => undefined)))
        return answer({ frames: [] })
      }
      if (!id(payload.token)) return failure('ENGINE_INVALID_REQUEST')
      if (op === 'forget') { streams.forget(payload.token); return answer({ frames: [] }) }
      const stream = streams.stream(payload.token)
      if (!stream) return failure('ENGINE_STREAM_GONE')
      const reply: Record<string, unknown> = {}
      switch (op) {
        case 'close': case 'abort': case 'cancel': {
          // A close about a turn the stream has since moved past is stale: the turn the core asked about is over.
          if (payload.identity !== undefined && payload.identity !== stream.turn().identity) { reply.closed = false; reply.events = []; break }
          const events = streams.close(stream, { abort: op === 'abort', cancel: op === 'cancel', error: payload.error === true, stop: payload.stop === true })
          reply.closed = true
          reply.events = events
          break
        }
        case 'open': {
          if (payload.text !== undefined && (typeof payload.text !== 'string' || payload.text.length > 1024 * 1024)) return failure('ENGINE_INVALID_REQUEST')
          reply.events = streams.openTurn(stream, payload.text as string | undefined)
          break
        }
        case 'drain': await streams.drain(stream); break
        case 'tail': {
          if (!readerPath(payload.path) || typeof payload.fromStart !== 'boolean') return failure('ENGINE_INVALID_REQUEST')
          await streams.tail(stream, payload.path, payload.fromStart)
          break
        }
        case 'task': {
          if (!id(payload.toolUseId) || Buffer.byteLength(JSON.stringify(payload.input ?? null)) > TASK_INPUT_BYTES) return failure('ENGINE_INVALID_REQUEST')
          streams.task(stream, payload.toolUseId, payload.input)
          break
        }
        case 'pane': {
          const reading = payload.reading
          if (!record(reading) || typeof reading.ready !== 'boolean' || typeof reading.gatewayLost !== 'boolean' || typeof reading.running !== 'boolean') {
            return failure('ENGINE_INVALID_REQUEST')
          }
          reply.quietFor = streams.pane(stream, { ready: reading.ready, gatewayLost: reading.gatewayLost, running: reading.running })
          break
        }
        case 'waiting': reply.waiting = await streams.waiting(stream, typeof payload.rows === 'number' ? payload.rows : null); break
        default: await streams.release(stream)
      }
      // What the stream made before this op is the core's to take first, in order.
      return answer({ ...reply, frames: stream.frames(), turn: stream.turn() })
    },
    [STREAMS_WAIT]: (payload, asker, closed) => {
      if (!fromCore(payload, asker) || !record(payload.acks) || Object.keys(payload.acks).length > STREAMS_MAX) return failure('ENGINE_INVALID_REQUEST')
      const acks: Record<string, number> = {}
      for (const [token, serial] of Object.entries(payload.acks)) {
        if (!id(token) || !Number.isSafeInteger(serial) || (serial as number) < 0) return failure('ENGINE_INVALID_REQUEST')
        acks[token] = serial as number
      }
      if (closed?.aborted) return answer({ pages: [], lost: [] })
      const gone = streams.ack(acks)
      waiting?.done({ pages: [], lost: [] })
      waiting = null
      if (gone.length || streams.pending().length) {
        const now = pages()
        return parts.send({ version: STREAM_VERSION, answer: { ...now, lost: [...gone, ...(now.lost as string[])] } })
      }
      return new Promise((resolve) => {
        const done = (value: Record<string, unknown>): void => {
          clearTimeout(timer)
          closed?.removeEventListener('abort', aborted)
          resolve(parts.send({ version: STREAM_VERSION, answer: value }))
        }
        const self = { done }
        const aborted = (): void => { if (waiting === self) waiting = null; done({ pages: [], lost: [] }) }
        const timer = setTimeout(() => { if (waiting === self) waiting = null; done({ pages: [], lost: [] }) }, waitMs)
        timer.unref?.()
        closed?.addEventListener('abort', aborted, { once: true })
        waiting = self
      })
    },
  }
}
