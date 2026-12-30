/** A restart's read, in the engine's own worker (#6038): the launch words the conversation's file gives its restart. */
import type { ServiceRequests } from '../../core/api.js'
import type { ReaderEngine } from './protocol.js'
import { restartAnswer, restartAsk, RESTART_CAPABILITIES, RESTART_IN_FLIGHT, RESTART_READ, RESTART_REPLY_BYTES,
  RESTART_VERSION, restartWait, type RestartAnswer, type RestartAsk } from './restartProtocol.js'
import { snapshotRequests } from './snapshotRequests.js'

type RestartReader = (ask: RestartAsk, until: number) => Promise<RestartAnswer | null>
const loadReader: Record<ReaderEngine, () => Promise<RestartReader>> = {
  claude: async () => (await import('../claude/restartProfile.js')).claudeRestartArgs,
  codex: async () => (await import('../codex/restartProfile.js')).codexRestartArgs,
}
export interface RestartRequestDeps { load?: () => Promise<RestartReader>; recycle?: () => void }

/** The ask without the link's own fields, the version and the routing id, and without the core's wait. */
const askOf = ({ version: _version, requestId: _requestId, waitMs: _waitMs, ...ask }: Record<string, unknown>) => ask

export function engineRestartRequests(engine: ReaderEngine, deps: RestartRequestDeps = {}): ServiceRequests {
  return snapshotRequests<RestartReader>({
    engine, version: RESTART_VERSION, capabilities: RESTART_CAPABILITIES, capability: 'restart',
    // The core waits RESTART_WAIT_MS from its ask and goes on. A read still running at 10 s is stuck in the file system: recycle the
    // worker rather than hold its slot.
    inFlight: RESTART_IN_FLIGHT, waitMs: 10_000, replyBytes: RESTART_REPLY_BYTES,
    load: deps.load ?? loadReader[engine], recycle: deps.recycle ?? (() => process.exit(1)),
    methods: {
      [RESTART_READ]: {
        fields: ['sessionId', 'transcriptPath', 'cliVersion', 'launchMode', 'kept', 'waitMs'],
        accepts: payload => restartAsk(engine, askOf(payload)) && restartWait(payload.waitMs) > 0,
        // The reader stops walking when the core stops waiting, as the ask told it, on the monotonic clock.
        answer: (read, payload) => read(askOf(payload) as unknown as RestartAsk, performance.now() + restartWait(payload.waitMs)),
        valid: answer => restartAnswer(engine, answer),
      },
    },
  })
}
