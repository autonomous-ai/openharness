/**
 * The conversations that were written to in the last day, for Chief alone: of the engines whose processes seldom or never name
 * theirs, as the stores of those engines say. Loaded only while Chief listens.
 *
 * What a store has is told by its finder (lib/sessionSearch/externals), asked as this opens and then only after a folder of that
 * store changed. Each store goes by itself: one that fails or never answers keeps no other waiting.
 *
 * A script may have written any of them. So each rests, with no process and no path, but where one process alone can have it (tie).
 * Whether the words of that one are a person's is for outsideList.ts to tell, as of any other.
 */
import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { HERMES_HOMES, hermesDbPath } from '../../engines/hermes/contract.js'
import { readStoreHomes } from '../../engines/kit/storeHomes.js'
import { openclawAgentDb } from '../../engines/openclaw/contract.js'
import { errorKind } from '../../lib/log.js'
import { externalSessionCatalog } from '../../lib/sessionSearch/external.js'
import { cursorBucket } from '../../lib/sessionSearch/externals/cursor.js'
import type { ExternalPaths } from '../../lib/sessionSearch/externals/index.js'
import { piLayout } from '../../lib/sessionSearch/externals/pi.js'
import { entries, folderKey, processCwds, scanMemo } from '../../lib/sessionSearch/externals/support.js'
import type { ExternalProvider, ExternalSession, RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { UNKNOWN_APP } from './hostDetect.js'
import { observedAgentId } from './observed.js'
import { observedTitle } from './observedTitle.js'
import { isProcessOf } from './personsRun.js'
import type { HostAgent } from './types.js'

const DAY_MS = 86_400_000
/** From the start of one list of a store to the next. */
const LIST_MS = 60_000
const ROWS_MOST = 50
/** Of one store, those of its newest conversations. */
const FOLDERS_MOST = 32
/** How long a scan waits for the stores that have not answered yet, and for the folders of the processes. */
const WAIT_MS = 5_000
/** `ps` tells the second in which a process started. */
const STARTED_MS = 1_000

/** A folder in which a change may be one of the store's, and the names there that are its own: none where all are. */
interface Watched { folder: string; names?: readonly string[] }
type Folders = (paths: ExternalPaths, rows: readonly ExternalSession[]) => Promise<Watched[]> | Watched[]

const storeAt = (db: string): Watched => ({ folder: dirname(db), names: [basename(db), `${basename(db)}-wal`] })

/** Each engine whose store is asked, and where it writes: first the folder without which it has kept nothing here. */
const STORES: Partial<Record<string, Folders>> = {
  opencode: ({ opencodeDb }) => [storeAt(opencodeDb)],
  kilo: ({ kiloDb }) => [storeAt(kiloDb)],
  pi: async ({ piAgentDir, piSessionDir }, rows) => {
    const layout = await piLayout({ agentDir: piAgentDir, sessionDir: piSessionDir })
    return layout ? [{ folder: layout.dir }, ...rows.map(({ transcriptPath }) => ({ folder: dirname(transcriptPath!) }))] : []
  },
  hermes: async ({ hermesRoot }) => {
    const { homes } = await readStoreHomes(HERMES_HOMES, hermesRoot)
    return [...homes.map((home) => storeAt(hermesDbPath(home))), { folder: join(hermesRoot, HERMES_HOMES.profiles) }]
  },
  openclaw: async ({ openclawStateDir }) => {
    const agents = join(openclawStateDir, 'agents')
    return [{ folder: agents }, ...(await entries(agents)).map(({ name }) => storeAt(openclawAgentDb(openclawStateDir, name)))]
  },
}
/** Two whose hooks and open files tell elsewhere, and nothing on Windows. */
const WINDOWS_STORES: Partial<Record<string, Folders>> = {
  // Its own list of what was typed, whichever conversation that was in.
  agy: ({ agyHome }) => [{ folder: agyHome, names: ['history.jsonl'] }],
  cursor: ({ cursorConfigDir }, rows) => {
    const chats = join(cursorConfigDir, 'chats')
    return [{ folder: chats }, ...rows.flatMap(({ cwd, sessionId }) => [{ folder: join(chats, cursorBucket(cwd)) }, { folder: join(chats, cursorBucket(cwd), sessionId) }])]
  },
}

export interface RecentDeps {
  paths: ExternalPaths
  /** Every engine's finder, as the scan has them. */
  providers: readonly ExternalProvider[]
  /** Harness's own data folder: what runs in it is Harness's. */
  dataDir: string
  platform: NodeJS.Platform
  /** The conversations of Harness's own agents, those that stopped too. */
  own(): Iterable<{ engine: string; sessionId?: string | null }>
  /** This computer's processes, as the last scan read them. */
  processes(): Promise<readonly RunningProcess[]> | null
  /** One watch (folderWatch.ts), and its stop. */
  watch(folders: readonly string[], changed: (file?: string) => void): () => void
  log: (line: string) => void
  /** Its list may be another. */
  changed(): void
}

export interface Recent {
  list(): HostAgent[]
  /** The file of the agent of that id, where a process is known to have it. */
  transcriptOf(agentId: string): string | undefined
  /** A scan of this computer is in. Ends once its processes were looked at, or after WAIT_MS. */
  scanned(): Promise<void>
  close(): void
}

interface Store {
  engine: ExternalProvider['engine']
  /** The newest first, of any age. */
  rows: readonly ExternalSession[]
  /** The process that has each, by its conversation. */
  ties: ReadonlyMap<string, number>
  first: Promise<void>
  /** Asks for a list where the store came, went or was made anew since the last one. */
  look(): Promise<void>
  close(): void
}

const keyOf = (engine: string, conversation: string): string => `${engine}\0${conversation}`
const processOf = ({ pid, generation }: RunningProcess): string => `${pid} ${generation}`

/** [work], or no more than WAIT_MS of it. */
async function within(work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, WAIT_MS) })])
  clearTimeout(timer)
}

function openStore(provider: ExternalProvider, folders: Folders, deps: RecentDeps): Store {
  const { engine } = provider, memo = scanMemo({ excluded: [deps.dataDir] }), watches = new Map<string, () => void>()
  let timer: NodeJS.Timeout | undefined, beganAt = -Infinity, isReading = false, isOver = false, failed: string | undefined
  /** How many lists are still to come, and which root the watches are of: null for none. */
  let left = 0, root: { folder: string; id: string | null } | undefined

  function ask(times: number): void {
    left = Math.max(left, times)
    if (isOver || isReading || timer || left === 0) return
    const wait = beganAt + LIST_MS - Date.now()
    if (wait <= 0) void read()
    else timer = setTimeout(() => { timer = undefined; void read() }, wait)
  }

  async function read(): Promise<void> {
    left--
    isReading = true
    beganAt = Date.now()
    try {
      store.rows = externalSessionCatalog(await provider.scan(memo.context())).found
      memo.prune()
      failed = undefined
    } catch (error) {
      store.rows = []
      const kind = errorKind(error)
      // One that was locked is asked once more. One that stays so is asked as it changes, like any other.
      if (kind !== failed) {
        deps.log(`[device] recent · ${engine} not read · ${kind}`)
        left = Math.max(left, 1)
      }
      failed = kind
    }
    await hold()
    isReading = false
    if (isOver) return
    deps.changed()
    ask(0)
  }

  const idOf = (folder: string): Promise<string | null> => stat(folder).then(({ ino, birthtimeMs }) => `${ino} ${birthtimeMs}`, () => null)

  /** What was written since the list began is told by the look that each new watch gives a moment later (folderWatch.ts). */
  async function hold(): Promise<void> {
    const all = await folders(deps.paths, store.rows), wanted = new Map<string, Watched>()
    const now = all.length ? { folder: all[0].folder, id: await idOf(all[0].folder) } : undefined
    if (isOver) return
    // A watch on a folder that was made anew is one on the folder that went.
    if (now?.id !== root?.id) drop()
    root = now
    if (root?.id) for (const one of all) if (wanted.size < FOLDERS_MOST && !wanted.has(one.folder)) wanted.set(one.folder, one)
    for (const [folder, stop] of watches) if (!wanted.has(folder)) { stop(); watches.delete(folder) }
    for (const { folder, names } of wanted.values()) if (!watches.has(folder)) {
      // After a change twice: the end of what is being written may come with none that is seen here. A look names no file.
      watches.set(folder, deps.watch([folder], (file) => { if (file === undefined || !names || names.includes(file)) ask(file === undefined ? 1 : 2) }))
    }
  }

  function drop(): void {
    for (const stop of watches.values()) stop()
    watches.clear()
  }

  const store: Store = {
    engine, rows: [], ties: new Map(), first: Promise.resolve(),
    async look() { if (root && !isReading && await idOf(root.folder) !== root.id) ask(1) },
    close() {
      isOver = true
      clearTimeout(timer)
      drop()
    },
  }
  left = 1
  store.first = read()
  return store
}

export function openRecent(deps: RecentDeps): Recent {
  const all = deps.platform === 'win32' ? { ...STORES, ...WINDOWS_STORES } : STORES
  let stores = deps.providers.flatMap((provider) => {
    const folders = all[provider.engine]
    return folders ? [openStore(provider, folders, deps)] : []
  })
  const first = Promise.all(stores.map((store) => store.first))
  let isTying = false
  /** The folder each process of those engines works in. */
  const cwds = new Map<string, string>()

  /** The newest that are not Harness's own. */
  function listed(): Array<{ store: Store; row: ExternalSession }> {
    const now = Date.now(), own = new Set<string>()
    for (const { engine, sessionId } of deps.own()) if (sessionId) own.add(keyOf(engine, sessionId))
    return stores.flatMap((store) => store.rows
      .filter(({ mtime, sessionId, aliases = [] }) => now - mtime < DAY_MS && ![sessionId, ...aliases].some((id) => own.has(keyOf(store.engine, id))))
      .map((row) => ({ store, row }))).sort((a, b) => b.row.mtime - a.row.mtime).slice(0, ROWS_MOST)
  }

  /** Which process has each. It is the only one of its engine in that conversation's folder, it ran before that was last written to, and
   *  no other of that folder was written to since it started: else another may have written it. */
  async function tie(): Promise<void> {
    const recent = listed(), folders = new Map<string, Promise<string>>()
    const table = recent.length ? await deps.processes()?.catch(() => null) : null
    // A list that wasn't read says of none that it ended.
    if (!table?.length) return
    const running = new Map([...new Set(recent.map(({ store }) => store))].map((store) => {
      const its = table.filter((row) => isProcessOf(store.engine, row))
      // One with another right under it is that one's launcher.
      return [store, its.filter(({ pid }) => !its.some(({ ppid }) => ppid === pid))] as const
    }))
    const now = new Map([...running.values()].flat().map((row) => [processOf(row), row.pid]))
    for (const process of cwds.keys()) if (!now.has(process)) cwds.delete(process)
    const unread = [...now].filter(([process]) => !cwds.has(process))
    const found = unread.length ? await processCwds(unread.map(([, pid]) => pid)) : new Map<number, string>()
    for (const [process, pid] of unread) if (found.has(pid)) cwds.set(process, await folderKey(found.get(pid)!))
    const folderOf = ({ cwd }: ExternalSession): Promise<string> => {
      const known = folders.get(cwd) ?? folderKey(cwd)
      folders.set(cwd, known)
      return known
    }
    const ties = new Map(stores.map((store) => [store, new Map<string, number>()]))
    for (const { store, row } of recent) {
      const its = running.get(store)!, folder = await folderOf(row)
      // One whose folder isn't known may be there too.
      const [one, another] = its.filter((process) => (cwds.get(processOf(process)) ?? folder) === folder)
      if (!one?.started || another || !cwds.has(processOf(one)) || row.mtime < one.started + STARTED_MS) continue
      const { started } = one, since = await Promise.all(store.rows.filter(({ mtime }) => mtime >= started).map(folderOf))
      if (since.filter((each) => each === folder).length === 1) ties.get(store)!.set(row.sessionId, one.pid)
    }
    const told = (): string => JSON.stringify(stores.map((store) => [...store.ties])), before = told()
    for (const store of stores) store.ties = ties.get(store)!
    if (told() !== before) deps.changed()
  }

  return {
    list: () => listed().map(({ store: { engine, ties }, row: { sessionId, cwd, title, mtime } }): HostAgent => {
      const pid = ties.get(sessionId)
      return {
        id: observedAgentId(engine, sessionId), engine, sessionId, cwd, name: observedTitle(title) ?? (basename(cwd) || engine), host: UNKNOWN_APP, app: UNKNOWN_APP,
        state: 'idle', lastActivityAt: mtime, unseenDone: false, ...(pid === undefined ? { resting: true } : { callerPid: pid }),
      }
    }),
    transcriptOf: (agentId) => stores.flatMap(({ engine, rows, ties }) => rows.filter(({ sessionId }) => ties.has(sessionId) && observedAgentId(engine, sessionId) === agentId))[0]?.transcriptPath ?? undefined,
    async scanned() {
      for (const store of stores) void store.look()
      await within(first)
      if (isTying) return
      isTying = true
      await within(tie().catch((error: unknown) => deps.log(`[device] recent · processes not read · ${errorKind(error)}`)).finally(() => { isTying = false }))
    },
    close() {
      for (const store of stores) store.close()
      stores = []
    },
  }
}
