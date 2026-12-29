/**
 * One Chief on every computer of the person's, as the devices process takes part in it (chief/shared/share.ts): its code is
 * read at the first Pro with Chief, at the first word of another computer's Chief, and at the start of a computer that has
 * a copy of what Chief remembers. What comes before the code is there waits for it, in its order.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chiefFolder } from '../chief/folder.js'
import type { Share } from '../chief/shared/share.js'
import type { ChiefLine } from '../chief/types.js'
import type { WatchDesk } from '../chief/watch/remote.js'
import type { MachineListCache } from '../device/machineList.js'
import { linkedMachines } from '../lib/accountDial.js'
import { errorKind } from '../lib/log.js'

/** How long a person who says forget waits for the list of their computers. The one known from before does past that. */
const LIST_MS = 3_000
const LIST_FRESH_MS = 45_000

export interface ChiefSharingDeps {
  dataDir: string
  /** This computer's id in the account, empty while nobody is signed in or it is not known yet. */
  self(): string
  machines: Pick<MachineListCache, 'list' | 'find' | 'refresh'>
  linked(machineId: string): boolean
  /** One sealed request to another computer. */
  ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
  /** A line on Chief's stream. */
  tell(line: ChiefLine): boolean
  /** Runs [body] with Chief's process stopped (cable/chiefPro.ts). */
  without<T>(body: () => Promise<T>): Promise<T>
  /** Whether the lane is needed may have changed (`isWaiting`). */
  changed(): void
  /** How loud a Pro is to speak, as the person asked for at another computer, or here (cable/chiefVolume.ts). */
  volume(pro: string, level: number): void
  /** They took the talk that was on here over at another computer (cable/chiefPro.ts). */
  over(): void
  log(line: string): void
}

/** `later`: the names of those that could not be told yet, and are as soon as they are back. */
export type Forgotten = { ok: true; later: string[] } | { ok: false }

export interface ChiefSharing {
  /** The devices start. */
  resume(): void
  proCame(): void
  /** The last one here was unplugged. */
  proWent(): void
  chiefCame(): void
  chiefWent(): void
  wrote(to?: string): void
  /** The person asked here for another loudness of a Pro's. */
  setVolume(pro: string, level: number): void
  /** They did something at this computer: at a Pro, or it was unlocked. */
  acted(): void
  /** A talk with Chief is on here, or is over. */
  talks(on: boolean): void
  /** Whether Chief may begin one here. */
  mayBegin(): boolean
  /** Whether the person's words for a decision may go from here. */
  take(id: string): Promise<boolean>
  forget(): Promise<Forgotten>
  /** What a computer of the account's asks: [from] was checked to be one. */
  heard(from: string, payload: unknown): Promise<Record<string, unknown>>
  /** The list of computers was read. */
  listed(): void
  back(machineId: string): void
  /** It answers on the lane. */
  alive(machineId: string): void
  gone(machineId: string): void
  /** Whether the lane is to be held for this, with no dial here or elsewhere. */
  isWaiting(): boolean
  stop(): void
}

export function createChiefSharing(deps: ChiefSharingDeps): ChiefSharing {
  let loading: Promise<Share> | undefined, share: Share | undefined
  const lost = new Set<string>()
  const folder = (): string | null => chiefFolder(deps.self(), deps.dataDir)
  const load = (): Promise<Share> => loading ??= import('../chief/shared/share.js').then(({ Share }) => share = new Share({
    folder, self: deps.self, tell: deps.tell, without: deps.without, ask: deps.ask, changed: deps.changed, volume: deps.volume, over: deps.over, log: deps.log,
    computers: () => {
      const { machines, source } = deps.machines.list()
      return source === 'signed-out' ? null : linkedMachines(machines, deps.linked).map(({ machineId }) => ({ id: machineId, isOn: deps.machines.find(machineId)?.state !== 'offline' }))
    },
  }))
  /** For the person who watches this computer's Chief from another (chief/watch/remote.ts): read at the first question. */
  let desk: Promise<WatchDesk> | undefined
  const loadDesk = (): Promise<WatchDesk> => desk ??= import('../chief/watch/remote.js').then(({ createWatchDesk }) => createWatchDesk(folder, (line) => deps.log(`[chief] watch: ${line}`)))
  const failed = (error: unknown): void => deps.log(`[chief] share: ${errorKind(error)}`)
  /** In the order they came, also those that came while the code was read. */
  const run = (what: (share: Share) => void): void => { load().then(what).catch(failed) }
  const there = (what: (share: Share) => void): void => { if (loading) run(what) }

  return {
    resume() {
      const at = folder()
      if (at && existsSync(join(at, 'book.json'))) run((share) => share.resume())
    },
    proCame: () => run((share) => share.proCame()),
    proWent: () => there((share) => share.proWent()),
    chiefCame: () => run((share) => share.chiefCame()),
    chiefWent: () => there((share) => share.chiefWent()),
    wrote: (to) => run((share) => share.wrote(to)),
    setVolume: (pro, level) => run((share) => { share.setVolume(pro, level).catch(failed) }),
    acted: () => there((share) => share.acted()),
    talks: (on) => there((share) => share.talks(on)),
    // With no sharing it is one computer.
    mayBegin: () => share?.mayBegin ?? true,
    // A fault of the sharing stops no answer of the person's.
    take: async (id) => {
      try { return await (await load()).take(id) } catch (error) {
        failed(error)
        return true
      }
    },
    async forget() {
      try {
        const listed = Promise.race([deps.machines.refresh({ maxAgeMs: LIST_FRESH_MS }), new Promise((late) => { setTimeout(late, LIST_MS).unref() })])
        const later = await (await load()).forget(listed)
        return { ok: true, later: later.map((id) => deps.machines.find(id)?.name ?? 'Another computer') }
      } catch (error) {
        deps.log(`[chief] forget: not done · ${errorKind(error)}`)
        return { ok: false }
      }
    },
    heard: async (from, payload) => {
      if (typeof payload === 'object' && payload !== null && 'watch' in payload) return (await loadDesk()).heard(payload.watch)
      return (await load()).heard(from, payload)
    },
    listed: () => there((share) => share.listed()),
    back(machineId) {
      lost.delete(machineId)
      there((share) => share.back(machineId))
    },
    alive(machineId) { if (lost.delete(machineId)) there((share) => share.back(machineId)) },
    gone(machineId) {
      lost.add(machineId)
      there((share) => share.gone(machineId))
    },
    isWaiting: () => share?.isWaiting ?? false,
    stop() {
      there((share) => share.stop())
      void desk?.then((one) => one.close()).catch(() => {})
    },
  }
}
