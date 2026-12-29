/**
 * Whether each engine worker is linked to the core right now, and a bounded wait for one to be. A read
 * refused because its worker restarted under it (`ENGINE_STALE_REPLY`, `ENGINE_UNAVAILABLE`) can wait here for
 * the new link and be made again: a read is idempotent. A write is never retried this way: a model change waits here
 * before it starts, and one that lost the link under it (`lost`) says so (lib/runtimeControl.ts).
 */
import { readerEngine, READER_SERVICES } from '../../engines/worker/protocol.js'

export function createEngineLinks() {
  const linked = new Set<string>()
  const losses = new Map<string, number>()
  const waiting = new Map<string, Array<() => void>>()
  const lose = (service: string): void => { losses.set(service, (losses.get(service) ?? 0) + 1) }
  return {
    connected(service: string): void {
      // A newer connection can replace a live one, with no disconnect said (core/serviceLinks.ts `accept`).
      if (linked.has(service)) lose(service)
      linked.add(service)
      for (const wake of waiting.get(service)?.splice(0) ?? []) wake()
    },
    disconnected(service: string): void { linked.delete(service); lose(service) },
    /** How many times the engine's worker lost its link: 0 for one that never linked, or an engine with none. */
    lost: (engine: string): number => readerEngine(engine) ? losses.get(READER_SERVICES[engine]) ?? 0 : 0,
    /** Once the engine's worker is linked, or after `ms`, whichever comes first: whether it is linked. */
    ready(engine: string, ms: number): Promise<boolean> {
      if (!readerEngine(engine) || linked.has(READER_SERVICES[engine])) return Promise.resolve(true)
      const service = READER_SERVICES[engine]
      return new Promise<boolean>(resolve => {
        const timer = setTimeout(wake, ms)
        function wake() { clearTimeout(timer); resolve(linked.has(service)) }
        waiting.set(service, [...waiting.get(service) ?? [], wake])
      })
    },
  }
}

export type EngineLinks = ReturnType<typeof createEngineLinks>
