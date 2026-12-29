// The Eye's module in the devices process (docs/plans/2026-12-11-eye-host-design.md): it ties one Eye's link, its line
// and its files together, answers `harness eye` on the devices' listener, and says what local windows show of the Eye.
//
// Who asks is the core's record of the agent on the asker's pane, proven by its parents (#5214,
// docs/plans/2026-12-11-eye-every-engine-design.md): the command sends its pane and parents, and the core names the
// agent whose pane it is, as it does for `harness browser`. The threat model is the host design's fact 1, unchanged:
// the OS account is the boundary, and the parents are the client's own list; what stays the caller's alone is its
// file, whose path goes back only on the stream that asked.
import { join } from 'node:path'
import type { AgentView } from '../../core/api.js'
import { engineName } from '../../lib/agentNames.js'
import { engineLab } from '../../lib/engineLabs.js'
import { errorKind } from '../../lib/log.js'
import { REFUSED, type ListenerHandler, type ListenerStream, type ListenerStreamHandler } from '../../services/devicesListener.js'
import { createEyeFiles } from './eyeFiles.js'
import { createEyeLink, type EyeLink, type EyeLinkDeps } from './eyeLink.js'
import { createEyeQueue, type EyeAsker, type EyeCaller, type EyeTicket } from './eyeQueue.js'
import { EYE_ASK_STREAMS, EYE_ID, EYE_LISTEN_S, EYE_WHY, eyeCaller, eyeText, type EyeActivity, type EyeAskLine,
  type EyeDone, type EyeKind, type EyeMessage, type EyeWhyOf } from './eyeWire.js'

type EyeState = Omit<Extract<EyeMessage, { t: 'eye.state' }>, 't'>

export interface EyeStatus {
  id: string
  state: { plugged: boolean } & EyeState
  activity: EyeActivity[]
}

export interface EyeDeps {
  dataDir: string
  /** core.agents.advertised(): the devices' copy of the core's view. */
  agents(): AgentView[]
  /** core.agents.displayName. */
  displayName(agent: AgentView): string
  /** core.agents.ofPane: the live agent of [pane], held to [ancestors], and whether it is a guest's. Never rejects. */
  ofPane(pane: string, ancestors: number[]): Promise<{ agentId: string; guest: boolean } | null>
  /** Reads the view again; at most 1 s is waited for it. */
  refresh?(): Promise<void>
  log(line: string): void
  /** status() changed: at most once per 250 ms, and only when it did. */
  changed(): void
  /** The fleet's own store, so one writer keeps dial-ports.json. */
  verdicts?: EyeLinkDeps['verdicts']
}

export interface Eye {
  /** Handed to the fleet as its EyeDock. */
  dock: Pick<EyeLink, 'seen' | 'judged' | 'forget'>
  handlers: { eyeAsk: ListenerStreamHandler; eyeShow: ListenerHandler }
  /** Undefined until an Eye greets since the module started. Never an ask, a path, a show's text or a byte of data. */
  status(): EyeStatus | undefined
  /** Every ask ends with exit 5, the Eye stops the one it runs, the link closes and the folder is emptied. */
  stop(): Promise<void>
}

/** The command's longest body, a show of 60 ✓ from a pty host's longest pane (49 characters) with 32 ten-digit parents,
 *  is 633 bytes; the longest ask is 509. */
const BODY_MAX_BYTES = 1024
const PER_SECOND = 2
const REFRESH_MS = 1_000
const SHOW_GAP_MS = 2_000
const CHANGED_MS = 250
/** The command reads a name of at most 64 UTF-16 units with no control character (eye/command.ts). */
const NAME_MAX = 64
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
const ASK_FIELDS = new Set(['type', 'key', 'kind', 'secs', 'pane', 'ancestors'])
const SHOW_FIELDS = new Set(['type', 'text', 'pane', 'ancestors'])
/** What the Eye has said of itself since it greeted: nothing yet. */
const UNSAID: EyeState = { on: false, lens: 'unknown', aimed: false }

interface Caller { pane: string; ancestors: number[] }
interface Request extends Caller { key: string; kind: EyeKind; secs?: number }

/** Only the fields the command sends, each as it sends it: anything else is not `harness eye`. */
function callerOf(message: Record<string, unknown>, fields: ReadonlySet<string>): Caller | null {
  return Object.keys(message).every((field) => fields.has(field)) ? eyeCaller(message.pane, message.ancestors) : null
}

function requestOf(message: Record<string, unknown>): Request | null {
  const caller = callerOf(message, ASK_FIELDS)
  const { key, kind, secs } = message
  if (!caller || typeof key !== 'string' || !EYE_ID.test(key)) return null
  if (kind === 'look' && secs === undefined) return { ...caller, key, kind }
  return kind === 'listen' && Number.isInteger(secs) && (secs as number) >= EYE_LISTEN_S.min && (secs as number) <= EYE_LISTEN_S.max
    ? { ...caller, key, kind, secs: secs as number }
    : null
}

/** The agent's name as the Eye's screen and Activity show it: no control character, cut at 64, never half an emoji. */
function shownName(name: string): string {
  const cut = name.replace(CONTROL, '').slice(0, NAME_MAX)
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut
}

interface Out extends EyeCaller {
  /** The done line it was given. */
  given: EyeDone | undefined
}

/** One stream's lines: written one at a time as the connection takes them, the done line last. */
function outOf(stream: ListenerStream): Out {
  const lines: EyeAskLine[] = []
  const pump = (): void => {
    while (lines.length > 0 && stream.write(lines[0])) lines.shift()
    if (lines.length === 0 && out.given) stream.finish(out.given)
  }
  const out: Out = {
    given: undefined,
    line(line) {
      lines.push(line)
      pump()
    },
    done(done) {
      out.given = done
      pump()
    },
  }
  stream.onWritable(pump)
  return out
}

/** One ask by its stream key: what it asked, the stream it answers on now, and its ticket once its caller was found. */
interface Entry { request: Request; out: Out; ticket: EyeTicket | null }

const sameRequest = (one: Request, other: Request): boolean => one.pane === other.pane
  && one.ancestors.length === other.ancestors.length && one.ancestors.every((pid, index) => pid === other.ancestors[index])
  && one.kind === other.kind && one.secs === other.secs

export function createEye(deps: EyeDeps): Eye {
  const files = createEyeFiles({ dir: join(deps.dataDir, 'eye'), log: deps.log })
  const asks = new Map<string, Entry>()
  /** Each agent's last line shown, for its 2 s; only those under 2 s old are kept. */
  const shownAt = new Map<string, number>()
  let id: string | undefined
  let plugged = false
  let state = UNSAID
  /** The ask of the last eye.look: the one running while the line says it captures. */
  let looking: string | undefined
  let stopped = false
  let said: string | undefined
  let quietUntil = -Infinity
  let changeTimer: NodeJS.Timeout | undefined

  const status = (): EyeStatus | undefined =>
    id === undefined ? undefined : { id, state: { plugged, ...state }, activity: queue.activity() }

  // At most one `changed` per 250 ms: an Eye that changes often costs every window one frame a quarter second.
  function touch(): void {
    if (stopped || changeTimer) return
    const wait = quietUntil - performance.now()
    if (wait <= 0) return tell()
    changeTimer = setTimeout(() => {
      changeTimer = undefined
      tell()
    }, wait)
    changeTimer.unref()
  }

  function tell(): void {
    const now = JSON.stringify(status())
    if (now === said) return
    said = now
    quietUntil = performance.now() + CHANGED_MS
    deps.changed()
  }

  const queue = createEyeQueue({
    send(message) {
      if (message.t === 'eye.look') looking = message.ask
      link.send(message)
    },
    files,
    log: deps.log,
    changed: touch,
  })

  const link = createEyeLink({
    log: deps.log,
    verdicts: deps.verdicts,
    heard(message) {
      if (message.t === 'eye.state') state = { on: message.on, lens: message.lens, aimed: message.aimed }
      queue.heard(message)
      if (message.t === 'eye.state') touch()
    },
    data: (kind, bytes) => queue.data(kind, bytes),
    up(next) {
      if (next !== undefined) id = next
      plugged = next !== undefined
      // A new boot says its state again; until it does, the last one's is not this one's.
      state = UNSAID
      queue.up(plugged)
      touch()
    },
  })

  /** The agent the core names on the caller's pane, found in the view, or the refusal's words (each exit 5). */
  async function askerOf({ pane, ancestors }: Caller): Promise<EyeAsker | { why: EyeWhyOf<5> }> {
    const owner = await deps.ofPane(pane, ancestors)
    if (!owner) return { why: EYE_WHY.notAgent }
    // A guest's agent runs on this computer for another account: the Eye's captures are this computer's owner's.
    if (owner.guest) return { why: EYE_WHY.guest }
    // The view is read again first: an agent started a moment ago is not in the devices' copy yet.
    if (deps.refresh) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([
        // A read that fails leaves the copy as it was: the caller is looked for there all the same.
        deps.refresh().catch(() => {}),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, REFRESH_MS) }),
      ])
      clearTimeout(timer)
    }
    const agent = deps.agents().find((own) => own.agentId === owner.agentId)
    if (!agent) return { why: EYE_WHY.notAgent }
    // Only the list's names reach the Eye and Activity: the terminal, or an engine this Harness does not know, has none.
    const lab = engineLab(agent.engine)
    if (lab === undefined) return { why: EYE_WHY.unnamed }
    return { agentId: agent.agentId, agent: shownName(deps.displayName(agent)), engine: engineName(agent.engine), lab }
  }

  async function enter(entry: Entry, request: Request): Promise<void> {
    const asker = await askerOf(request)
    // Its caller went while the view was read: nothing is asked for no one.
    if (asks.get(request.key) !== entry) return
    if ('why' in asker) return entry.out.done({ done: 5, why: asker.why })
    entry.ticket = queue.ask(asker, request.kind === 'listen' ? { kind: 'listen', secs: request.secs } : { kind: 'look' }, entry.out)
  }

  /** The stream [out] of [key] ended: its ask goes with it, unless its done line was taken or a newer stream has it. */
  function left(key: string, entry: Entry, out: Out, why: unknown): void {
    // A newer stream of the key took the ask over (the listener ends this one 'replaced' right after its open).
    if (entry.out !== out) return
    asks.delete(key)
    if (why !== 'finished') entry.ticket?.cancel()
  }

  const eyeAsk: ListenerStreamHandler = {
    maxBytes: BODY_MAX_BYTES,
    perSecond: PER_SECOND,
    keyed: {
      key: ({ key }) => (typeof key === 'string' && EYE_ID.test(key) ? key : REFUSED),
      limit: EYE_ASK_STREAMS,
    },
    open(message, stream) {
      // The timer that deletes files stops while the computer sleeps: a request is a moment it is awake.
      files.sweep()
      const request = requestOf(message)
      if (!request) return REFUSED
      const known = asks.get(request.key)
      // A key is the command's own: another caller or request with it takes nothing, and leaves its stream as it is.
      if (known && !sameRequest(known.request, request)) return REFUSED
      const out = outOf(stream)
      const entry: Entry = known ?? { request, out, ticket: null }
      if (known) {
        // The same command again (its connection broke, it asked once more): its ask answers here, done once.
        const before = known.out
        known.out = out
        if (known.ticket) known.ticket.rebind(out)
        else if (before.given) out.done(before.given)
      } else {
        asks.set(request.key, entry)
        // An unhandled rejection ends the devices process, and every dial with it: this ask ends alone.
        enter(entry, request).catch((error: unknown) => {
          deps.log(`[eye] ask · failed (${errorKind(error)})`)
          entry.out.done({ done: 5, why: EYE_WHY.noEye })
        })
      }
      stream.ended.addEventListener('abort', () => left(request.key, entry, out, stream.ended.reason), { once: true })
    },
  }

  const eyeShow: ListenerHandler = {
    maxBytes: BODY_MAX_BYTES,
    perSecond: PER_SECOND,
    async handle(message) {
      files.sweep()
      const caller = callerOf(message, SHOW_FIELDS)
      const { text } = message
      if (!caller || typeof text !== 'string' || eyeText(text) !== text) return REFUSED
      const asker = await askerOf(caller)
      if ('why' in asker) return { done: 5, why: asker.why } satisfies EyeDone
      if (!plugged) return { done: 5, why: EYE_WHY.noEye } satisfies EyeDone
      const now = performance.now()
      for (const [agentId, at] of shownAt) if (now - at >= SHOW_GAP_MS) shownAt.delete(agentId)
      // While a look or listen runs, the screen names its asker: no one else's line goes over it.
      const why = queue.capturing() ? EYE_WHY.busy : shownAt.has(asker.agentId) ? EYE_WHY.showGap : undefined
      if (why) {
        deps.log('[eye] show · limited')
        return { done: 6, why } satisfies EyeDone
      }
      shownAt.set(asker.agentId, now)
      link.send({ t: 'eye.show', agent: asker.agent, text })
      deps.log('[eye] show · shown')
      return { done: 0 }
    },
  }

  return {
    dock: {
      seen(ports, open) {
        // The fleet's scan, every 2 s while awake: a file past its time after a sleep goes at the first.
        files.sweep()
        link.seen(ports, open)
      },
      judged: (port) => link.judged(port),
      forget: (port) => link.forget(port),
    },
    handlers: { eyeAsk, eyeShow },
    status,
    async stop() {
      stopped = true
      clearTimeout(changeTimer)
      // The Eye stops a look or listen that no one will take, and its red dot goes off with it.
      if (queue.capturing() && looking) link.send({ t: 'eye.close', ask: looking, why: 'cancelled' })
      queue.up(false)
      await link.stop()
      files.stop()
    },
  }
}
