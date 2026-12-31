/**
 * One Chief on every computer of the person's, as the devices process takes part in it (chief/shared/share.ts): its code is
 * read at the first Pro with Chief, at the first word of another computer's Chief, and at the start of a computer that has
 * a copy of what Chief remembers. What comes before the code is there waits for it, in its order.
 */
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Collect, PastPage } from '../chief/decide/collect.js'
import type { Pages } from '../chief/decide/pages.js'
import { chiefFolder } from '../chief/folder.js'
import type { Chosen, Mind } from '../chief/shared/ownModel.js'
import type { Words } from '../chief/shared/words.js'
import type { Share, ShareDeps } from '../chief/shared/share.js'
import type { WatchDesk } from '../chief/watch/remote.js'
import type { MachineListCache } from '../device/machineList.js'
import { linkedMachines } from '../lib/accountDial.js'
import { errorKind } from '../lib/log.js'
import { atomicWriteJson, secureStateDirectory } from '../lib/secureState.js'
import { CHIEF_VOICE_FOLDER } from '../cable/chiefKept.js'
import { PRO_MS } from '../chief/shared/proTime.js'

/** How long a person who says forget waits for the list of their computers. The one known from before does past that. */
const LIST_MS = 3_000
const LIST_FRESH_MS = 45_000

/** As Share is given them, and what tells it of the account's computers. */
export interface ChiefSharingDeps extends Required<Pick<ShareDeps, 'ask' | 'tell' | 'without' | 'forgot' | 'changed' | 'volume' | 'over' | 'quiet' | 'log'>> {
  dataDir: string
  /** Provided at the join with the new reader. A peer's Pro starts Listen alone. */
  listen?(isOn: boolean, alone: boolean): void
  apps?(isOn: boolean): void
  /** This computer's id in the account, empty while nobody is signed in or it is not known yet. */
  self(): string
  machines: Pick<MachineListCache, 'list' | 'find' | 'refresh'>
  linked(machineId: string): boolean
  /** Where sessions of Claude Code and Codex lie here, in every account's folder. */
  places(): { claude: readonly string[]; codex: readonly string[] }
}

/** `later`: the names of those that could not be told yet, and are as soon as they are back. */
export type Forgotten = { ok: true; later: string[] } | { ok: false }

/** Share's own, once its code is there. */
export interface ChiefSharing extends Pick<Share, 'resume' | 'proCame' | 'proWent' | 'chiefCame' | 'chiefWent' | 'wrote' | 'acted' | 'talks' | 'take' | 'heard' | 'listed' | 'back' | 'gone' | 'stop'> {
  setVolume(pro: string, level: number): void
  volumeOf(pro: string): number | undefined
  isQuiet(): boolean
  told(until: string): void
  mayBegin(): boolean
  forget(): Promise<Forgotten>
  /** What the person answered in old sessions on that computer (chief/decide/collect.ts). Null: it does not answer now, or still reads. */
  past(machine: string, ask: Parameters<Collect['page']>[0]): Promise<PastPage | null>
  /** The person set a mind of Chief's to their own model, or back to ours (null). */
  own(mind: Mind, chosen: Chosen | null): Promise<void>
  /** It answers on the lane. */
  alive(machineId: string): void
  /** Whether the lane is to be held for this, with no dial here or elsewhere. */
  isWaiting(): boolean
  wordsWritten(): void
  readsApps(): void
}

export function createChiefSharing(deps: ChiefSharingDeps): ChiefSharing {
  let loading: Promise<Share> | undefined, share: Share | undefined
  const lost = new Set<string>()
  const folder = (): string | null => chiefFolder(deps.self(), deps.dataDir)
  const computers = () => {
    const { machines, source } = deps.machines.list()
    return source === 'signed-out' ? null : linkedMachines(machines, deps.linked).map(({ machineId, name }) => ({
      id: machineId, name, isOn: deps.machines.find(machineId)?.state !== 'offline',
    }))
  }
  let words: Words | undefined, closeStates: (() => void) | undefined, publish: (() => void) | undefined
  let forgot: (() => void) | undefined
  const load = (): Promise<Share> => loading ??= import('../chief/shared/share.js').then(async ({ Share }) => {
    const book = new Share({ ...deps, folder, computers,
      without: (body) => deps.without(async () => {
        const value = await body()
        await words?.forgotAll()
        forgot?.()
        return value
      }),
    })
    if (deps.listen) {
      const { openChiefListen } = await import('./chiefListen.js')
      const listen = openChiefListen({ ...deps, folder, computers, forgotten: () => book.forgotten, turned: deps.listen })
      words = listen.words
      closeStates = listen.close
      publish = listen.publish
      forgot = listen.forgot
    }
    return share = book
  })
  /** For the person who watches this computer's Chief from another (chief/watch/remote.ts): read at the first question. */
  let desk: Promise<WatchDesk> | undefined
  const loadDesk = (): Promise<WatchDesk> => desk ??= import('../chief/watch/remote.js').then(({ createWatchDesk }) => createWatchDesk(folder, (line) => deps.log(`[chief] watch: ${line}`)))
  /** What they answered in old sessions: read at the first question. */
  let pages: Promise<Pages> | undefined, isTalking = false
  const loadPages = (): Promise<Pages> => pages ??= Promise.all([import('../chief/decide/pages.js'), import('../chief/decide/collect.js')]).then(([{ openPages }, { openCollect }]) => openPages({
    self: deps.self, ask: deps.ask, collect: openCollect({ machine: deps.self, places: deps.places, dataDir: deps.dataDir, isTalking: () => isTalking, log: (line) => deps.log(`[chief] ${line}`) }),
  }))
  const failed = (error: unknown): void => deps.log(`[chief] share: ${errorKind(error)}`)
  /** In the order they came, also those that came while the code was read. */
  const run = (what: (share: Share) => void): void => { load().then(what).catch(failed) }
  const there = (what: (share: Share) => void): void => { if (loading) run(what) }

  return {
    resume() {
      const at = folder()
      // Before the account clock the last local greeting was the voice folder's time. Carry it over once, at its original age.
      if (at && deps.listen && !existsSync(join(at, 'pro.json'))) {
        const last = statSync(join(deps.dataDir, CHIEF_VOICE_FOLDER), { throwIfNoEntry: false })?.mtimeMs
        if (last !== undefined && Date.now() - last < PRO_MS) {
          secureStateDirectory(at)
          atomicWriteJson(join(at, 'pro.json'), { [deps.self()]: new Date(last).toISOString() }, 'cache')
        }
      }
      if (at && (existsSync(join(at, 'book.json')) || deps.listen && existsSync(join(at, 'pro.json')))) run((share) => {
        share.resume()
        words?.listed()
      })
    },
    proCame: () => run((share) => { share.proCame(); words?.proCame() }),
    proWent: () => there((share) => { share.proWent(); words?.proWent() }),
    wordsWritten: () => there(() => words?.wrote('words')),
    readsApps() {
      const at = folder()
      if (at) there(() => { if (folder() === at) words?.readsApps() })
    },
    chiefCame: () => run((share) => {
      share.chiefCame()
      // A peer may have answered after Listen read others.json but before its stream opened.
      for (const { id } of words?.machines() ?? []) deps.tell({ words: id })
    }),
    chiefWent: () => there((share) => share.chiefWent()),
    wrote: (to) => run((share) => share.wrote(to)),
    volumeOf: (pro) => share?.volumeOf(pro),
    setVolume: (pro, level) => run((share) => { share.setVolume(pro, level).catch(failed) }),
    isQuiet: () => share?.isQuiet ?? false,
    told: (until) => run((share) => { share.told(until).catch(failed) }),
    acted: () => there((share) => share.acted()),
    talks: (on) => {
      isTalking = on
      there((share) => share.talks(on))
    },
    // With no sharing it is one computer.
    mayBegin: () => share?.mayBegin ?? true,
    // A fault of the sharing stops no answer of the person's.
    take: async (id, forThem) => {
      try { return await (await load()).take(id, forThem) } catch (error) {
        failed(error)
        return !forThem
      }
    },
    async past(machine, ask) {
      try { return await (await loadPages()).page(machine, ask) } catch (error) {
        deps.log(`[chief] past: not read · ${errorKind(error)}`)
        return null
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
      if (typeof payload === 'object' && payload !== null) {
        if ('words' in payload) {
          if (!deps.listen) return { error: 'BAD_REQUEST' }
          // As it starts its list is not read yet: the other asks again, and does not take this one for old.
          if (!computers()?.some(({ id }) => id === from)) return { error: deps.machines.list().source === 'backend' ? 'BAD_REQUEST' : 'NOT_READY' }
          await load()
          return words!.heard(from, payload.words)
        }
        if ('watch' in payload) return (await loadDesk()).heard(payload.watch)
        if ('past' in payload) return (await loadPages()).heard(payload.past)
      }
      return (await load()).heard(from, payload)
    },
    listed: () => there((share) => { share.listed(); words?.listed(); publish?.() }),
    back(machineId) {
      lost.delete(machineId)
      there((share) => { share.back(machineId); words?.back(machineId) })
    },
    alive(machineId) { if (lost.delete(machineId)) there((share) => { share.back(machineId); words?.back(machineId) }) },
    gone(machineId) {
      lost.add(machineId)
      there((share) => share.gone(machineId))
    },
    isWaiting: () => !!(share?.isWaiting || words?.isOn),
    stop() {
      there((share) => { share.stop(); closeStates?.() })
      void desk?.then((one) => one.close()).catch(() => {})
      void pages?.then((one) => one.close()).catch(() => {})
    },
  }
}
