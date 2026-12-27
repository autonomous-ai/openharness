import { createHash } from 'node:crypto'
import { watchPrompts, type Times } from './chiefPrompts.js'
import type { PlayerSession } from './playerLibrary.js'

const LIMIT = 64
export type PromptSource = { session?: string; cwd?: string; since?: number }
type Tile = { digest: string; machine: string; engine: string } & PromptSource
const valid = (at: number, now: number) => Number.isSafeInteger(at) && at > 0 && at <= now

// Personal sends persist by digest. Typed prompts stay in their own app's history.
export class ChiefKeys {
  private readonly recent = new Map<string, { at: number }>()
  private readonly prompts = new Map<string, Times>()
  private readonly stop: Array<() => void> = []
  private roster?: Map<string, Tile>
  offline = new Set<string>()

  constructor(
    private readonly changed: () => void,
    private readonly send: (ids: string[]) => void,
  ) {}

  listen(home: string, log: (line: string) => void) {
    if (this.stop.length) return
    for (const engine of ['claude', 'codex'] as const) {
      this.stop.push(
        watchPrompts(
          home,
          engine,
          (times) => {
            this.prompts.set(engine, times)
            this.show()
          },
          log,
        ),
      )
    }
  }

  restore(saved?: unknown) {
    this.recent.clear()
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return
    for (const [digest, v] of Object.entries(saved)) {
      if (/^[a-f0-9]{32}$/.test(digest) && valid(v?.at, Date.now())) this.recent.set(digest, { at: v.at })
    }
    this.prune(Date.now())
  }

  private prune(now: number) {
    const before = this.recent.size
    for (const [key, v] of this.recent) {
      if (!valid(v.at, now) || now - v.at >= 30 * 86400000) this.recent.delete(key)
    }
    if (this.recent.size > LIMIT) {
      const oldest = [...this.recent].sort((a, b) => a[1].at - b[1].at)
      for (const [key] of oldest.slice(0, -LIMIT)) this.recent.delete(key)
    }
    if (this.recent.size !== before) this.changed()
  }

  snapshot() {
    return Object.fromEntries(this.recent)
  }

  library(sessions: PlayerSession[], bindings?: ReadonlyMap<string, PromptSource>) {
    const roster = new Map<string, Tile>()
    const seen = new Set<string>()
    for (const { id, machineId, engine, status } of sessions.slice(0, 1000)) {
      if (seen.has(id)) {
        roster.delete(id)
        continue
      }
      seen.add(id)
      if (!id || id === '@chief' || Buffer.byteLength(id) >= 48 || /[\x00-\x1f\x7f]/.test(id)) continue
      if (status === 'offline' || /^(terminal|shell|cmd)$/i.test(engine)) continue
      const old = this.roster?.get(id)
      const digest =
        old && old.machine === machineId
          ? old.digest
          : createHash('sha256')
              .update(JSON.stringify([machineId, id]))
              .digest('hex')
              .slice(0, 32)
      roster.set(id, { digest, machine: machineId, engine, ...bindings?.get(id) })
    }
    this.roster = roster
    this.show()
  }

  talked(ids: string[]) {
    const at = Date.now()
    let learned = false
    for (const id of ids) {
      const tile = this.roster?.get(id)
      if (!tile || this.offline.has(tile.machine)) continue
      this.recent.set(tile.digest, { at })
      learned = true
    }
    if (learned) {
      this.changed()
      this.show()
    }
  }

  show() {
    if (!this.roster) return
    const now = Date.now()
    this.prune(now)
    const observed = new Map<string, number>()
    const unbound = new Map<string, { id: string; since: number }>()
    const exact = new Set<string>()
    for (const [id, tile] of this.roster) {
      if (tile.session) exact.add(tile.engine + ':' + tile.session)
      else if (tile.cwd && tile.since) unbound.set(tile.engine + ':' + tile.cwd, { id, since: tile.since })
    }
    const matched = new Map<string, number>()
    for (const [engine, times] of this.prompts) {
      for (const [session, p] of times) {
        observed.set(p.id, p.at)
        if (!p.cwd || this.roster.has(p.id) || exact.has(engine + ':' + session)) continue
        const candidate = unbound.get(engine + ':' + p.cwd)
        if (!candidate || p.at < candidate.since) continue
        // Two possible threads in the same directory are ambiguous, even if one is newer.
        matched.set(candidate.id, matched.has(candidate.id) ? 0 : p.at)
      }
    }
    const ranked = []
    for (const [id, tile] of this.roster) {
      if (this.offline.has(tile.machine)) continue
      const typed = tile.session ? this.prompts.get(tile.engine)?.get(tile.session)?.at : observed.get(id) ?? matched.get(id)
      const at = Math.max(this.recent.get(tile.digest)?.at ?? 0, typed ?? 0)
      if (valid(at, now)) ranked.push({ id, at })
    }
    // A filtered tab can consist entirely of people beyond the first nine. Rank the full device roster.
    ranked.sort((a, b) => b.at - a.at)
    this.send(ranked.slice(0, 100).map((tile) => tile.id))
  }

  close() {
    for (const stop of this.stop.splice(0)) stop()
    this.prompts.clear()
    this.roster = undefined
    this.offline.clear()
  }
}
