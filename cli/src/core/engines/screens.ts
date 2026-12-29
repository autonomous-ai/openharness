import { sessionBinding as identity } from './sessionBinding.js'
import type { PaneAsk, ScreenReading } from '../../engines/facets/screen.js'
import type { AgentEngine } from '../../engines/types.js'
import { screenCapture } from '../../engines/worker/screenProtocol.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { ScreenReader } from '../../lib/screenReader.js'
import type { ScreenTransport } from './screenTransport.js'
import { EngineReadError } from '../../engines/worker/protocol.js'

export interface ScreenDeps {
  handles(engine: AgentEngine): boolean
  transport: Pick<ScreenTransport, 'read'>
  resolve(id: string): RegisteredSession | undefined
  /** A screen no worker reads: Claude Code's and Codex's in an inline host, now; the other engines' once their
   *  readers are loaded (engines/inProcess.ts `inProcessScreen`). `undefined` reads as unreadable. */
  inline(engine: AgentEngine, capture: string | null, waiting?: readonly string[] | null, cols?: number): ScreenReading | undefined | Promise<ScreenReading | undefined>
  /** The commands the engine's own record says wait for the person, or null when it can't say. */
  waiting?(session: RegisteredSession): Promise<string[] | null>
}

export function createScreens(deps: ScreenDeps) {
  const reading = async (session: RegisteredSession, capture: string | null, cols?: number, waiting?: string[]): Promise<ScreenReading | null> => {
    if (capture !== null && !screenCapture(capture)) return null
    const key = identity(session), engine = session.engine, agentId = session.agentId
    if (!agentId || identity(deps.resolve(agentId)) !== key) return null
    try {
      const answer = deps.handles(engine) ? capture === null ? null : await deps.transport.read(engine, capture, cols)
        : await deps.inline(engine, capture, waiting, cols)
      return identity(deps.resolve(agentId)) === key && answer ? answer : null
    } catch { return null }
  }
  const read: ScreenReader = (session, capture) => reading(session, capture)
  return {
    read,
    /** The question watcher's read: a question, the dialog the person waits on (#5479) and a question queued while
     *  the turn goes on (#5520), from one reading. [cols]: how wide its pane is, where the terminal said it. */
    async question(session: RegisteredSession, capture: string, cols?: number): Promise<PaneAsk> {
      let screen = await reading(session, capture, cols)
      // A command the reader can't know whole from the screen alone: it reads again beside what the engine's record says waits.
      if (screen?.question?.kind === 'question' && screen.question.whole === false && !deps.handles(session.engine)) {
        const waiting = await deps.waiting?.(session).catch(() => null)
        if (waiting?.length) screen = await reading(session, capture, cols, waiting)
      }
      if (!screen) throw new EngineReadError('ENGINE_UNAVAILABLE')
      return { question: screen.question, dialog: screen.dialog, ...(screen.queued && { queued: screen.queued }), ...(screen.chose !== undefined && { chose: screen.chose }) }
    },
  }
}
