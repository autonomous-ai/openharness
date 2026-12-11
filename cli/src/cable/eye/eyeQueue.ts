// The Eye's line (docs/plans/2026-12-11-eye-host-design.md, The queue): one look or listen at a time, first in first
// out, across every agent on this computer.
//
// There is no consent step (the user's word on #5157), so this is where the host keeps its two guards: it sends
// `eye.look` only for the ask whose turn it is, one at a time and never while the Eye's last `eye.state` says off, and
// it drops any image or sound that is not for that ask. The first event to reach an ask ends it; later ones are dropped.
import { randomBytes } from 'node:crypto'
import { EYE_FILES_MAX } from './eyeFiles.js'
import { EYE_IMAGE_MAX_BYTES, EYE_PCM_BYTES_PER_S, EYE_WHY, type EyeActivity, type EyeAskLine, type EyeDone,
  type EyeHostMessage, type EyeKind, type EyeMessage, type EyeOutcome } from './eyeWire.js'

export interface EyeAsker { agentId: string; agent: string; engine: string; lab: string }
export interface EyeCaller { line(line: EyeAskLine): void; done(done: EyeDone): void }
export interface EyeTicket {
  /** The caller quit before its done line was taken: out of the line, or eye.close {why:'cancelled'}; a file written
   *  for it is removed. */
  cancel(): void
  /** The same stream key came again: later lines and the done line go to `caller` (a command that arrives twice does
   *  its work once), and a done line already given is given again, else the last line, so it is told its place now. */
  rebind(caller: EyeCaller): void
}
export interface EyeQueueDeps {
  /** To the Eye; the link drops it unless the Eye greeted. */
  send(message: EyeHostMessage): void
  files: { write(kind: EyeKind, bytes: Buffer, sha256: string): string | null; remove(path: string): void }
  log(line: string): void
  /** activity() changed. */
  changed(): void
}
export interface EyeQueue {
  /** Null when refused at once; `caller.done` has then been called. */
  ask(asker: EyeAsker, request: { kind: EyeKind; secs?: number }, caller: EyeCaller): EyeTicket | null
  /** Begin and end, eye.fail, and eye.state's `on`. */
  heard(message: EyeMessage): void
  data(kind: 'img' | 'pcm', bytes: Uint8Array): void
  /** The Eye greeted (true): asks are taken, and a turn waits for its eye.state; or it went or restarted (false):
   *  every ask ends with exit 5, `unplugged`, and its state is forgotten. */
  up(greeted: boolean): void
  /** An eye.look is out and its ask has not ended. */
  capturing(): boolean
  /** The last 20, oldest first. */
  activity(): EyeActivity[]
  /** A delivered path: its done line was taken. */
  delivered(path: string): void
}

/** 4 waiting and the current one. The listener lets one stream more through (EYE_ASK_STREAMS) for this to refuse. */
const LINE_MAX = 5
const LINE_WAIT_MS = 5 * 60_000
const LOOK_MS = 15_000
/** A listen gets its seconds and this much more: the Eye sends a sound about 1.8 s after it ends (#5153). */
const LISTEN_MORE_MS = 10_000
const ACTIVITY_MAX = 20
const QUEUE_SHOWN = 4
const UNASKED_LOG_MS = 1_000
const STEP_BYTES = 64 * 1024

/** sha256: an image's, from its begin; a sound's comes in its end, as the Eye hashes it while it records. */
interface Transfer { bytes: number; sha256: string | undefined; chunks: Buffer[]; got: number }

interface Ask {
  id: string
  asker: EyeAsker
  kind: EyeKind
  /** A listen's seconds; undefined for a look. */
  secs: number | undefined
  caller: EyeCaller
  /** The asks live once it joined, itself included: the line's length in its measure. */
  line: number
  askedAt: number
  /** When its turn came; undefined while it waits. */
  turnAt: number | undefined
  /** When its eye.look went out. */
  lookAt: number | undefined
  /** The last `ahead` its caller was told. */
  ahead: number
  /** The last line its caller was told, for a caller that comes again. */
  said: EyeAskLine | undefined
  timer: NodeJS.Timeout | undefined
  transfer: Transfer | undefined
  ended: boolean
  /** The done line it was given, for a caller that comes again. */
  done: EyeDone | undefined
}

export function createEyeQueue(deps: EyeQueueDeps): EyeQueue {
  /** In order; the first is current once its eye.look went out. */
  const live: Ask[] = []
  const entries: EyeActivity[] = []
  /** Paths given in a done line whose stream has not taken them, in the order written. */
  const unread = new Set<string>()
  let greeted = false
  /** The last eye.state's `on`; undefined until the Eye says it after greeting. */
  let on: boolean | undefined
  /** The waiting asks the Eye was last told of. */
  let shown: Ask[] = []
  let unaskedAt = -Infinity

  const capturingAsk = (): Ask | undefined => (live[0]?.lookAt !== undefined ? live[0] : undefined)

  function record(asker: EyeAsker, kind: EyeKind, secs: number | undefined, outcome: EyeOutcome): void {
    entries.push({ at: Date.now(), agent: asker.agent, lab: asker.lab, kind, ...(secs === undefined ? {} : { secs }), outcome })
    if (entries.length > ACTIVITY_MAX) entries.shift()
    deps.changed()
  }

  /** Takes [ask] out of the line for good. `done` is undefined when its caller is gone. */
  function end(ask: Ask, outcome: EyeOutcome, done: EyeDone | undefined, close?: 'cancelled' | 'timeout'): void {
    ask.ended = true
    clearTimeout(ask.timer)
    live.splice(live.indexOf(ask), 1)
    ask.transfer = undefined
    if (close) deps.send({ t: 'eye.close', ask: ask.id, why: close })
    record(ask.asker, ask.kind, ask.secs, outcome)
    const wait = ask.turnAt === undefined ? '' : ` · wait ${Math.floor((ask.turnAt - ask.askedAt) / 1_000)} s`
    deps.log(`[eye] ask · ${ask.kind} · ${outcome} · line ${ask.line}${wait}`)
    if (done) {
      ask.done = done
      ask.caller.done(done)
    }
  }

  /** No whole frame or sound came, or the host refused the one that did: the Eye is told to drop it (close). Or the Eye
   *  said eye.fail frame: it ended the ask itself. */
  function noFrame(ask: Ask, close?: 'timeout'): void {
    end(ask, 'fail-frame', { done: 4, why: ask.kind === 'look' ? EYE_WHY.noPhoto : EYE_WHY.noSound }, close)
  }

  function say(ask: Ask, line: EyeAskLine): void {
    ask.said = line
    ask.caller.line(line)
  }

  function unasked(): void {
    const now = performance.now()
    if (now - unaskedAt < UNASKED_LOG_MS) return
    unaskedAt = now
    deps.log('[eye] unasked data')
  }

  /** The turn, then each waiting caller's place, then the Eye's list of who is next. Runs after every change. */
  function settle(): void {
    while (greeted && on !== undefined && live.length > 0 && live[0].lookAt === undefined) {
      const ask = live[0]
      clearTimeout(ask.timer)
      ask.turnAt = performance.now()
      if (!on) {
        end(ask, 'fail-off', { done: 4, why: EYE_WHY.off })
        continue
      }
      ask.lookAt = ask.turnAt
      const { id, asker: { agent, lab, engine }, kind, secs } = ask
      deps.send(secs === undefined
        ? { t: 'eye.look', ask: id, agent, lab, engine, kind }
        : { t: 'eye.look', ask: id, agent, lab, engine, kind, secs })
      ask.timer = setTimeout(() => {
        if (ask.ended) return
        noFrame(ask, 'timeout')
        settle()
      }, secs === undefined ? LOOK_MS : secs * 1_000 + LISTEN_MORE_MS)
      ask.timer.unref()
      say(ask, { line: 'capturing' })
    }
    // An ask only moves up: those ahead of it leave, and a new one joins behind.
    live.forEach((ask, ahead) => {
      if (ahead === 0 || ask.ahead === ahead) return
      ask.ahead = ahead
      say(ask, { line: 'queued', ahead, current: live[0].asker.agent, kind: live[0].kind })
    })
    const next = live.filter((ask) => ask.lookAt === undefined).slice(0, QUEUE_SHOWN)
    if (next.length !== shown.length || next.some((ask, index) => ask !== shown[index])) {
      shown = next
      deps.send({ t: 'eye.queue', next: next.map(({ asker: { agent, lab } }) => ({ agent, lab })) })
    }
  }

  function begin(message: Extract<EyeMessage, { t: 'eye.frame.begin' | 'eye.sound.begin' }>): void {
    const ask = capturingAsk()
    if (!ask || message.ask !== ask.id || ask.transfer) return unasked()
    const fits = message.t === 'eye.frame.begin'
      ? ask.kind === 'look' && message.bytes <= EYE_IMAGE_MAX_BYTES
      : ask.kind === 'listen' && message.bytes % 2 === 0 && message.bytes >= EYE_PCM_BYTES_PER_S
        && message.bytes <= (ask.secs ?? 0) * EYE_PCM_BYTES_PER_S
    if (!fits) {
      noFrame(ask, 'timeout')
      return settle()
    }
    ask.transfer = { bytes: message.bytes, sha256: message.t === 'eye.frame.begin' ? message.sha256 : undefined, chunks: [], got: 0 }
  }

  function finish(message: Extract<EyeMessage, { t: 'eye.frame.end' | 'eye.sound.end' }>): void {
    const ask = capturingAsk()
    const transfer = ask?.transfer
    if (!ask || !transfer || message.ask !== ask.id || (message.t === 'eye.frame.end') !== (ask.kind === 'look')) {
      return unasked()
    }
    // Fewer bytes than its begin said is no frame: eyeFiles' sha256 check would refuse it too, but this needs no hash.
    const sha256 = message.t === 'eye.sound.end' ? message.sha256 : transfer.sha256!
    const path = transfer.got === transfer.bytes
      ? deps.files.write(ask.kind, Buffer.concat(transfer.chunks, transfer.got), sha256)
      : null
    if (path === null) {
      noFrame(ask, 'timeout')
      return settle()
    }
    const steps = Math.ceil(transfer.bytes / STEP_BYTES)
    deps.log(`[eye] file · ${ask.kind} · ${Math.round(performance.now() - ask.lookAt!)} ms · ${steps} × 64 KiB`)
    unread.add(path)
    // The files keep 20 at most and delete the oldest first, so an older unread path is gone from the disk already.
    if (unread.size > EYE_FILES_MAX) unread.delete(unread.values().next().value!)
    end(ask, 'sent', { done: 0, path })
    settle()
  }

  return {
    ask(asker, request, caller) {
      if (!greeted) {
        caller.done({ done: 5, why: EYE_WHY.noEye })
        return null
      }
      const secs = request.kind === 'listen' ? request.secs : undefined
      const why = live.some((ask) => ask.asker.agentId === asker.agentId) ? EYE_WHY.asked
        : live.length >= LINE_MAX ? EYE_WHY.lineFull : undefined
      if (why) {
        record(asker, request.kind, secs, 'busy')
        deps.log(`[eye] ask · ${request.kind} · busy · line ${live.length}`)
        caller.done({ done: 6, why })
        return null
      }
      const ask: Ask = {
        id: randomBytes(16).toString('hex'), asker, kind: request.kind, secs, caller, line: live.length + 1,
        askedAt: performance.now(), turnAt: undefined, lookAt: undefined, ahead: 0, said: undefined, timer: undefined,
        transfer: undefined, ended: false, done: undefined,
      }
      live.push(ask)
      ask.timer = setTimeout(() => {
        if (ask.ended) return
        end(ask, 'timeout', { done: 6, why: EYE_WHY.noTurn })
        settle()
      }, LINE_WAIT_MS)
      ask.timer.unref()
      settle()
      return {
        cancel() {
          if (ask.done?.done === 0) {
            if (unread.delete(ask.done.path)) deps.files.remove(ask.done.path)
            return
          }
          if (ask.ended) return
          end(ask, 'cancelled', undefined, ask.lookAt === undefined ? undefined : 'cancelled')
          settle()
        },
        rebind(next) {
          ask.caller = next
          if (ask.done) next.done(ask.done)
          else if (ask.said) next.line(ask.said)
        },
      }
    },

    heard(message) {
      switch (message.t) {
        case 'eye.state': {
          on = message.on
          // Off stops every capture: what the Eye still sends for this ask, its eye.fail off too, is unasked from now.
          const ask = capturingAsk()
          if (!on && ask) end(ask, 'fail-off', { done: 4, why: EYE_WHY.off })
          return settle()
        }
        case 'eye.frame.begin':
        case 'eye.sound.begin':
          return begin(message)
        case 'eye.frame.end':
        case 'eye.sound.end':
          return finish(message)
        case 'eye.fail': {
          // A late fail for an ask the host already ended, or for one the Eye was never asked, ends nothing.
          const ask = capturingAsk()
          if (!ask || message.ask !== ask.id) return
          // The Eye's own word that it is off, whether or not its eye.state came first: no eye.look goes out after it.
          if (message.why === 'off') on = false
          if (message.why === 'busy') end(ask, 'busy', { done: 6, why: EYE_WHY.busy })
          // The Eye ended it itself: no eye.close.
          else if (message.why === 'frame') noFrame(ask)
          else end(ask, `fail-${message.why}`, { done: 4, why: EYE_WHY[message.why] })
          return settle()
        }
        default:
          return
      }
    },

    data(kind, bytes) {
      const ask = capturingAsk()
      const transfer = ask?.transfer
      if (!ask || !transfer || (kind === 'img') !== (ask.kind === 'look')) return unasked()
      if (transfer.got + bytes.length > transfer.bytes) {
        noFrame(ask, 'timeout')
        return settle()
      }
      // A copy: the link's decoder may reuse the bytes it hands on.
      transfer.chunks.push(Buffer.from(bytes))
      transfer.got += bytes.length
    },

    up(now) {
      greeted = now
      if (now) return settle()
      on = undefined
      // A new welcome stops whatever the Eye ran and clears its screen, and a gone Eye hears nothing: no eye.close.
      for (const ask of [...live]) end(ask, 'unplugged', { done: 5, why: EYE_WHY.noEye })
      shown = []
    },

    capturing: () => capturingAsk() !== undefined,

    activity: () => [...entries],

    delivered(path) {
      unread.delete(path)
    },
  }
}
