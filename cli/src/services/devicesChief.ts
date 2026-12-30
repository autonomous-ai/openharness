/**
 * One Chief on every computer of the person's, as the devices process takes part in it (chief/shared/share.ts): its code is
 * read at the first Pro with Chief, at the first word of another computer's Chief, and at the start of a computer that has
 * a copy of what Chief remembers. What comes before the code is there waits for it, in its order.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chiefFolder } from '../chief/folder.js'
import type { Chosen, Mind } from '../chief/shared/ownModel.js'
import type { Share, ShareDeps } from '../chief/shared/share.js'
import type { WatchDesk } from '../chief/watch/remote.js'
import type { MachineListCache } from '../device/machineList.js'
import { linkedMachines } from '../lib/accountDial.js'
import { errorKind } from '../lib/log.js'

/** How long a person who says forget waits for the list of their computers. The one known from before does past that. */
const LIST_MS = 3_000
const LIST_FRESH_MS = 45_000

/** As Share is given them, and what tells it of the account's computers. */
export interface ChiefSharingDeps extends Required<Pick<ShareDeps, 'ask' | 'tell' | 'without' | 'forgot' | 'changed' | 'volume' | 'over' | 'quiet' | 'log'>> {
  dataDir: string
  /** This computer's id in the account, empty while nobody is signed in or it is not known yet. */
  self(): string
  machines: Pick<MachineListCache, 'list' | 'find' | 'refresh'>
  linked(machineId: string): boolean
}

/** `later`: the names of those that could not be told yet, and are as soon as they are back. */
export type Forgotten = { ok: true; later: string[] } | { ok: false }

/** Share's own, once its code is there. */
export interface ChiefSharing extends Pick<Share, 'resume' | 'proCame' | 'proWent' | 'chiefCame' | 'chiefWent' | 'wrote' | 'acted' | 'talks' | 'take' | 'heard' | 'listed' | 'back' | 'gone' | 'stop'> {
  setVolume(pro: string, level: number): void
  volumeOf(pro: string): number | undefined
  isQuiet(): boolean
  held(is: boolean): void
  told(until: string): void
  mayBegin(): boolean
  forget(): Promise<Forgotten>
  /** The person set a mind of Chief's to their own model, or back to ours (null). */
  own(mind: Mind, chosen: Chosen | null): Promise<void>
  /** It answers on the lane. */
  alive(machineId: string): void
  /** Whether the lane is to be held for this, with no dial here or elsewhere. */
  isWaiting(): boolean
}

export function createChiefSharing(deps: ChiefSharingDeps): ChiefSharing {
  let loading: Promise<Share> | undefined, share: Share | undefined
  const lost = new Set<string>()
  const folder = (): string | null => chiefFolder(deps.self(), deps.dataDir)
  const load = (): Promise<Share> => loading ??= import('../chief/shared/share.js').then(({ Share }) => share = new Share({
    ...deps, folder,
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
    volumeOf: (pro) => share?.volumeOf(pro),
    setVolume: (pro, level) => run((share) => { share.setVolume(pro, level).catch(failed) }),
    isQuiet: () => share?.isQuiet ?? false,
    held: (is) => run((share) => { share.held(is).catch(failed) }),
    told: (until) => run((share) => { share.told(until).catch(failed) }),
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
    own: async (mind, chosen) => { await (await load()).own(mind, chosen) },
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
