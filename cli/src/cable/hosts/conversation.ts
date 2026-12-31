/**
 * Whether an agent outside Harness is the person's own, asked for one conversation: it is left out (a script's run, another
 * agent's, one of Harness's own), told of by its state alone, or told of with where its words may be read. In doubt its state
 * alone.
 *
 * A hook or a finder may name any path. A file or a store is read where its real path lies in one of this engine's own homes, it
 * is this user's, its head has the id that was told, and nothing in it marks a run nobody is at. Of a file its head alone is read,
 * and of a store the conversation's row. Where an engine marks a script's run in nothing it writes, a terminal that holds its
 * process tells. What is not written yet, or can't be read now, is to be asked for again.
 */
import { realpath, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isAnothers, mayOthersWrite } from '../../chief/listen/own/owner.js'
import { adoption as claudeAdoption } from '../../engines/claude/adoption.js'
import { CODEX_PERSONS_CLIENTS } from '../../engines/codex/adoption.js'
import { HEADLESS_SOURCES } from '../../engines/codex/headless.js'
import { HERMES_HOMES, HERMES_SOURCE, hermesDbPath } from '../../engines/hermes/contract.js'
import { readStoreHomes } from '../../engines/kit/storeHomes.js'
import { openTranscript, TranscriptRefused, transcriptRealpath, transcriptStat } from '../../engines/kit/transcriptOpen.js'
import { OPENCLAW_KEY, openclawAgentDb } from '../../engines/openclaw/contract.js'
import { PROCESS_ENGINES } from '../../engines/types.js'
import { errorKind } from '../../lib/log.js'
import { copilotOrigin, workspaceYaml } from '../../lib/sessionSearch/externals/copilot.js'
import { cursorBucket, parseCursorMeta } from '../../lib/sessionSearch/externals/cursor.js'
import { hermesKind, hermesRow } from '../../lib/sessionSearch/externals/hermes.js'
import type { ExternalPaths } from '../../lib/sessionSearch/externals/index.js'
import { rowsOf, type SqlRead, tableColumns } from '../../lib/sessionSearch/externals/opencode.js'
import { piLayout } from '../../lib/sessionSearch/externals/pi.js'
import { absoluteFolder, folderKey, parseLine, record, text, within } from '../../lib/sessionSearch/externals/support.js'
import { sqliteReadAll, type SqliteRow } from '../../lib/sqliteRead.js'
import { EXTENSION_TAB } from './hostDetect.js'
import type { ObservedPlaces } from './observedPlaces.js'

export interface OutsideAgent {
  engine: string
  /** The conversation's id, as its engine has it. */
  session: string
  /** Its file or its store, where a hook or a finder named one. */
  path?: string
  store?: string
  folder?: string
  /** Whether a terminal holds its process and a person is at it (personsRun.ts). */
  hasTerminal: boolean
}

export interface Verdict {
  /** Null: it is left out. With neither a file nor a store, its state is told and none of its words. The file is the real one: a
   *  link in its place that changes later is not followed. */
  told: { folder: string; path?: string; store?: string } | null
  /** It was begun in an app or an editor, whose agents run in no terminal: by what its engine wrote. */
  isInApp?: true
  /** It may be told otherwise once more of it is written. */
  again?: true
}

export interface ConversationsDeps {
  paths: ExternalPaths
  places: { claude: Pick<ObservedPlaces['claude'], 'roots'>; codex: ObservedPlaces['codex'] }
  /** Harness's own data folder: what runs in it is Harness's. */
  dataDir: string
  log: (line: string) => void
}

/** Whose a conversation is by what its engine wrote: `either` where a script's run looks the same, `unknown` by a mark not known
 *  here. */
type Whose = 'person' | 'nobody' | 'either' | 'unknown'
interface Found {
  whose: Whose
  isInApp?: boolean
  folder?: string | null
  /** What would tell more is not written yet. */
  again?: true
}
interface Store { home: string; db: string }

/** A first line can hold an engine's whole instructions, and a first prompt what was pasted into it. */
const HEAD_MAX = 4 * 1024 * 1024
/** Claude Code's comes with the first prompt, after its pictures. */
const CLAUDE_HEAD_MAX = Math.max(...claudeAdoption.head.windows)
const CHUNK = 64 * 1024
/** Conversations that were counted already, at most. */
const COUNTED_MAX = 200
/** How often a Hermes conversation that went on under another id is followed back, at most. */
const HERMES_BACK_MAX = 64

/** Why no words are read: a kind the log counts, or none for what is only not written yet. */
class NotRead extends Error {
  constructor(readonly kind: string | null, readonly again = false) { super('CONVERSATION_NOT_READ') }
}
const unwritten = (): NotRead => new NotRead(null, true)
/** An account's home may be known only later. */
const outside = (): NotRead => new NotRead('outside its home', true)
const isMissing = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code!)

/** The real path of [path] in one of [homes]. A home that others may write to is none: what lies in it may be theirs. */
async function inHome(path: string, homes: readonly string[]): Promise<string> {
  if (!isAbsolute(path)) throw new NotRead('told by no whole path')
  const real = await transcriptRealpath(path)
  for (const home of homes) {
    const root = await realpath(home).catch(() => null)
    if (root === null || real === root || !within(root, real)) continue
    const info = await stat(root, { bigint: true })
    if (isAnothers(info)) throw new NotRead('another user\'s')
    if (process.getuid !== undefined && await mayOthersWrite(info)) throw new NotRead('in a home others write to')
    return real
  }
  throw outside()
}

async function opened<T>(real: string, read: (file: FileHandle) => Promise<T>): Promise<T> {
  const file = await openTranscript(real)
  try {
    if (isAnothers(await file.stat({ bigint: true }))) throw new NotRead('another user\'s')
    return await read(file)
  } finally {
    await file.close()
  }
}

/** What [pick] has of the first whole line it has anything of. No more than a line is held. */
async function firstOf<T>(file: FileHandle, pick: (line: string) => T | undefined, max = HEAD_MAX): Promise<T> {
  let begun: Buffer[] = []
  for (let at = 0; at < max;) {
    const { bytesRead, buffer } = await file.read(Buffer.alloc(CHUNK), 0, CHUNK, at)
    if (bytesRead === 0) throw unwritten()
    at += bytesRead
    const chunk = buffer.subarray(0, bytesRead)
    let from = 0
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
      const picked = pick(Buffer.concat([...begun, chunk.subarray(from, end)]).toString('utf8'))
      if (picked !== undefined) return picked
      begun = []
      from = end + 1
    }
    begun.push(chunk.subarray(from))
  }
  throw new NotRead('with no head at its start')
}

const firstRow = (file: FileHandle): Promise<Record<string, unknown>> =>
  firstOf(file, (line) => line.trim() ? record(parseLine(line)) ?? {} : undefined)

/** A short file beside a conversation's; null while there is none. */
async function beside(path: string, homes: readonly string[]): Promise<string | null> {
  try {
    return await opened(await inHome(path, homes), async (file) => {
      const size = Math.min((await file.stat()).size, HEAD_MAX)
      const { bytesRead, buffer } = await file.read(Buffer.alloc(size), 0, size, 0)
      return buffer.toString('utf8', 0, bytesRead)
    })
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}
/** Its record, which is asked for again while half of it is written. */
async function recordBeside(path: string, homes: readonly string[]): Promise<Record<string, unknown> | null> {
  const words = await beside(path, homes)
  if (words === null) return null
  const row = record(parseLine(words))
  if (!row) throw unwritten()
  return row
}

function isTold(id: unknown, { session }: OutsideAgent): void {
  if (id !== session) throw new NotRead('another conversation\'s')
}

/** A file's head: what it is known by, and whose. [homes] are where this engine keeps its files. */
type HeadOf = (file: FileHandle, real: string, agent: OutsideAgent, homes: readonly string[]) => Promise<Found>

/** The apps a person types in, by Claude Code's own name for what started it. */
const CLAUDE_PERSONS: ReadonlySet<unknown> = new Set(['cli', 'claude-desktop', EXTENSION_TAB])

const claudeHead: HeadOf = async (file, _real, agent) => {
  const row = await firstOf(file, (line) => {
    const row = line.includes('"entrypoint"') ? record(parseLine(line)) : null
    return typeof row?.entrypoint === 'string' ? row : undefined
  }, CLAUDE_HEAD_MAX)
  // A sub-agent's rows have the id of the conversation it runs in.
  if (row.isSidechain === true) return { whose: 'nobody' }
  isTold(row.sessionId, agent)
  if (/^(?:sdk-|mcp$)/.test(text(row.entrypoint))) return { whose: 'nobody' }
  return { whose: CLAUDE_PERSONS.has(row.entrypoint) ? 'person' : 'unknown', isInApp: row.entrypoint !== 'cli', folder: absoluteFolder(row.cwd) }
}

const codexHead: HeadOf = async (file, _real, agent) => {
  const row = await firstRow(file)
  const head = row.type === 'session_meta' ? record(row.payload) : null
  if (record(head?.source)?.subagent !== undefined) return { whose: 'nobody' }
  isTold(head?.id, agent)
  const source = text(head?.source)
  if (HEADLESS_SOURCES.has(source)) return { whose: 'nobody' }
  // `vscode` is all that Codex's own server runs, for whichever client: a program may be one.
  const client = Object.entries(CODEX_PERSONS_CLIENTS).find(([name]) => source === 'vscode' && name === text(head?.originator))?.[1]
  return { whose: source === 'cli' || client ? 'person' : 'unknown', isInApp: client !== undefined && client !== 'terminal', folder: absoluteFolder(head?.cwd) }
}

const cursorHead = ({ cursorConfigDir }: ExternalPaths): HeadOf => async (_file, real, agent) => {
  if (basename(dirname(real)) === 'subagents') return { whose: 'nobody' }
  // Its rows have neither an id nor a folder.
  isTold(basename(real, '.jsonl'), agent)
  const folder = absoluteFolder(agent.folder)
  const chats = join(cursorConfigDir, 'chats')
  for (const one of folder ? new Set([folder, await folderKey(folder)]) : []) {
    const meta = parseCursorMeta(await recordBeside(join(chats, cursorBucket(one), agent.session, 'meta.json'), [chats]))
    if (meta) return { whose: meta.isSubagent ? 'nobody' : 'either', folder: meta.cwd }
  }
  throw unwritten()
}

const grokHead: HeadOf = async (_file, real, agent, homes) => {
  const summary = await recordBeside(join(dirname(real), 'summary.json'), homes)
  const context = await recordBeside(join(dirname(real), 'prompt_context.json'), homes)
  if (!summary || !context) throw unwritten()
  const isAgents = context.audience === 'subagent' || text(summary.session_kind).startsWith('subagent')
  if (isAgents || context.is_non_interactive === true || summary.hidden === true) return { whose: 'nobody' }
  const info = record(summary.info)
  isTold(text(info?.id) || basename(dirname(real)), agent)
  return { whose: 'person', folder: absoluteFolder(info?.cwd) ?? absoluteFolder(context.working_directory) }
}

const copilotHead: HeadOf = async (file, real, agent, homes) => {
  const row = await firstRow(file)
  const start = row.type === 'session.start' ? record(row.data) : null
  isTold(start?.sessionId, agent)
  const begunIn = absoluteFolder(record(start?.context)?.cwd)
  const words = await beside(join(dirname(real), 'workspace.yaml'), homes)
  if (words === null) return { whose: 'unknown', folder: begunIn, again: true }
  const workspace = workspaceYaml(words)
  const origin = copilotOrigin(workspace.get('client_name') ?? '')
  if (start?.detachedFromSpawningParentSessionId || workspace.get('mc_task_id') || !origin) return { whose: 'nobody' }
  return { whose: origin === 'editor' ? 'person' : 'either', isInApp: origin === 'editor', folder: absoluteFolder(workspace.get('cwd')) ?? begunIn }
}

const commandcodeHead: HeadOf = async (file, real, agent, homes) => {
  const row = await firstRow(file)
  // An older file has no head until it is opened again, and is written anew then.
  if (row.type !== 'session' || !(Number(row.version) >= 3)) throw unwritten()
  isTold(row.id, agent)
  const meta = await recordBeside(real.replace(/\.jsonl$/, '.meta.json'), homes)
  const folder = absoluteFolder(row.cwd)
  // That record alone marks a script's run.
  if (!meta) return { whose: 'unknown', folder, again: true }
  return { whose: meta.entrypoint === 'print' ? 'nobody' : 'person', folder }
}

const piHead: HeadOf = async (file, _real, agent) => {
  // Pi passes over a broken line itself.
  const row = await firstOf(file, (line) => record(parseLine(line)) ?? undefined)
  isTold(row.type === 'session' ? row.id : undefined, agent)
  return { whose: 'either', folder: absoluteFolder(row.cwd) }
}

const museHead: HeadOf = async (file, real, agent) => {
  if (basename(dirname(dirname(real))) === 'subagent') return { whose: 'nobody' }
  // What it may do comes before its head, since 1.4.
  const row = await firstOf(file, (line) => {
    const row = record(parseLine(line)) ?? {}
    return row.retained_frame === undefined ? row : undefined
  })
  const payload = record(row.payload)
  isTold(payload?.kind === 'metadata' ? record(row.stream)?.id : undefined, agent)
  return { whose: 'either', folder: absoluteFolder(record(payload?.record)?.workspace_root) }
}

const agyHead = ({ agyHome }: ExternalPaths): HeadOf => async (_file, real, agent) => {
  isTold(basename(dirname(dirname(dirname(real)))), agent)
  // A lock is made for a conversation, and none for a sub-agent's.
  const lock = await stat(join(agyHome, 'presence', `${agent.session}.lock`)).catch((error: unknown) => {
    if (isMissing(error)) return null
    throw error
  })
  if (!lock) return { whose: 'nobody', again: true }
  // A script's run opens no folder, so none has it as its last. A person's stays there while a script goes on with it.
  const last = await recordBeside(join(agyHome, 'cache', 'last_conversations.json'), [agyHome])
  const [folder] = Object.entries(last ?? {}).find(([, id]) => id === agent.session) ?? []
  return folder === undefined ? { whose: 'either', again: true } : { whose: 'either', folder: absoluteFolder(folder) }
}

const read: SqlRead = (db, sql, params = []) => sqliteReadAll(db, sql, params, { maxValueBytes: HEAD_MAX })

/** A table's row by its id, of [names] those the store has: versions of an engine differ in them. */
async function rowOf(
  db: string, table: string, has: ReadonlySet<string> | undefined, names: readonly string[], id: string,
): Promise<SqliteRow | null> {
  if (!has?.has('id')) return null
  const columns = names.map((name) => has.has(name) ? name : `NULL AS ${name}`).join(', ')
  const rows = await rowsOf(read, db, `SELECT ${columns} FROM ${table} WHERE id = ?`, [id])
  return rows?.[0] ?? null
}
async function columnsOf(db: string, ...tables: string[]): Promise<Map<string, Set<string>>> {
  const columns = await tableColumns(read, db, tables)
  if (!columns) throw new NotRead('in a store with no reader here')
  return columns
}

/** What a store has of a conversation; null while it has no row of it. */
type RowOf = (db: string, session: string) => Promise<Found | null>

/** A run with nobody at it may not ask. */
function mayNotAsk(permission: unknown): boolean {
  const rules = parseLine(text(permission))
  return Array.isArray(rules) && rules.some((rule) => record(rule)?.permission === 'question' && record(rule)?.action === 'deny')
}

const opencodeRow: RowOf = async (db, session) => {
  const columns = await columnsOf(db, 'session_v2', 'session')
  const names = ['parent_id', 'directory', 'permission']
  const old = await rowOf(db, 'session', columns.get('session'), names, session)
  // OpenCode 2 marks a script's run in nothing; its first version's row of one it took over still does.
  const isSecond = columns.has('session_v2')
  const row = isSecond ? await rowOf(db, 'session_v2', columns.get('session_v2'), names, session) : old
  if (!row) return null
  const isNobodys = row.parent_id !== null || mayNotAsk(row.permission) || mayNotAsk(old?.permission)
  return { whose: isNobodys ? 'nobody' : isSecond ? 'either' : 'person', folder: absoluteFolder(row.directory) }
}

const hermesFound: RowOf = async (db, session) => {
  const has = (await columnsOf(db, 'sessions')).get('sessions')
  const names = [
    'source', 'created_source', 'model_config', 'parent_session_id', 'started_at', 'ended_at', 'end_reason', 'cwd', 'git_repo_root',
  ]
  const configOf = (row: SqliteRow | null): Record<string, unknown> | null => record(parseLine(text(row?.model_config)))
  const last = await rowOf(db, 'sessions', has, names, session)
  if (!last) return null
  const folder = absoluteFolder(last.cwd) ?? absoluteFolder(configOf(last)?.cwd) ?? absoluteFolder(last.git_repo_root)
  let whose: Whose = 'person'
  // One that grew too long goes on under another id: whose it is, its first tells.
  for (let row = last, back = 0; back < HERMES_BACK_MAX; back++) {
    // Its newer versions have one source for all that runs here, and beside it what made it, once that is known.
    const { source: here, pending } = HERMES_SOURCE.surface!
    const source = text(row.source === here ? row.created_source : row.source)
    if (row.source === here && pending.includes(source)) return null
    const config = configOf(row)
    const parent = await rowOf(db, 'sessions', has, names, text(row.parent_session_id))
    const kind = hermesKind(hermesRow({
      parent: row.parent_session_id, started: row.started_at, branched: config?._branched_from,
      parent_end: parent?.end_reason, parent_ended: parent?.ended_at,
    }))
    const isAgents = kind === 'child' || [config, configOf(parent)].some((one) => one?._delegate_from !== undefined)
    if (isAgents || !['cli', 'tui', 'acp'].includes(source)) return { whose: 'nobody' }
    // A one-shot is `cli` too, and an editor's may be a program's.
    if (source !== 'tui') whose = 'either'
    if (kind === 'head' || !parent) return { whose, folder }
    row = parent
  }
  return { whose: 'unknown', folder }
}

const devinRow: RowOf = async (db, session) => {
  const row = await rowOf(db, 'sessions', (await columnsOf(db, 'sessions')).get('sessions'), ['working_directory', 'hidden'], session)
  return row && { whose: row.hidden ? 'nobody' : 'either', folder: absoluteFolder(row.working_directory) }
}

const OPENCLAW_SQL = 'SELECT n.created_via AS via, (SELECT CASE WHEN json_valid(e.event_json) THEN json_extract(e.event_json, \'$.cwd\') END'
  + ' FROM transcript_events e WHERE e.session_id = n.current_session_id AND e.seq = 0) AS cwd FROM session_nodes n WHERE n.session_key = ?'

const openclawRow: RowOf = async (db, session) => {
  const row = (await rowsOf(read, db, OPENCLAW_SQL, [session]))?.[0]
  if (!row) return null
  const via = text(row.via)
  if (['spawn', 'cron', 'internal'].includes(via)) return { whose: 'nobody' }
  // `operator` is whoever may use its Gateway, a script of this user's too. Others write in a channel, and a program makes the
  // rest. `/` is the Gateway's own folder.
  const whose = ['', 'operator', 'talk'].includes(via) ? 'either' : 'unknown'
  return { whose, folder: row.cwd === '/' ? null : absoluteFolder(row.cwd) }
}

/** Each engine that keeps its conversations in files: where, and how one's head is read. */
async function filesOf(engine: string, { paths, places }: ConversationsDeps): Promise<{ homes: string[]; head: HeadOf } | null> {
  switch (engine) {
    case 'claude': return { homes: places.claude.roots(), head: claudeHead }
    case 'codex': return { homes: places.codex.roots().map((home) => join(home, 'sessions')), head: codexHead }
    case 'cursor': return { homes: [join(paths.cursorDataDir, 'projects')], head: cursorHead(paths) }
    case 'grok': return { homes: [join(paths.grokHome, 'sessions')], head: grokHead }
    case 'copilot': return { homes: [join(paths.copilotHome, 'session-state')], head: copilotHead }
    case 'commandcode': return { homes: [join(paths.commandcodeHome, 'projects')], head: commandcodeHead }
    case 'pi': {
      // A Pi that began before its person moved them still writes to its own folder.
      const moved = await piLayout({ agentDir: paths.piAgentDir, sessionDir: paths.piSessionDir })
      return { homes: [join(paths.piAgentDir, 'sessions'), ...(moved ? [moved.dir] : [])], head: piHead }
    }
    case 'muse': return { homes: [join(paths.museHome, 'sessions')], head: museHead }
    case 'agy': return { homes: [join(paths.agyHome, 'brain')], head: agyHead(paths) }
    default: return null
  }
}

/** Each engine that keeps them in a store: the stores that may have this one, and how its row is read. */
async function storesOf(
  { engine, session }: OutsideAgent, { paths }: ConversationsDeps,
): Promise<{ stores: Store[]; row: RowOf } | null> {
  switch (engine) {
    case 'opencode': return { stores: [{ home: dirname(paths.opencodeDb), db: paths.opencodeDb }], row: opencodeRow }
    case 'kilo': return { stores: [{ home: dirname(paths.kiloDb), db: paths.kiloDb }], row: opencodeRow }
    case 'devin': return { stores: [{ home: paths.devinHome, db: join(paths.devinHome, 'sessions.db') }], row: devinRow }
    case 'hermes': {
      const { homes } = await readStoreHomes(HERMES_HOMES, paths.hermesRoot)
      return { stores: homes.map((home) => ({ home, db: hermesDbPath(home) })), row: hermesFound }
    }
    case 'openclaw': {
      const home = paths.openclawStateDir
      const of = OPENCLAW_KEY.exec(session)?.[1]
      return { stores: of ? [{ home, db: openclawAgentDb(home, of) }] : [], row: openclawRow }
    }
    default: return null
  }
}

/** The real path of a store of this user's in its home; null while there is none. It is asked by name: one more close of a file
 *  that SQLite has open in this process would drop its locks. */
async function storeAt({ home, db }: Store): Promise<string | null> {
  try {
    const real = await inHome(db, [home])
    if (isAnothers(await transcriptStat(real, process.platform, { bigint: true }))) throw new NotRead('another user\'s')
    return real
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

type Read = Found & { path?: string; store?: string }

/** What its engine wrote of the conversation, and where; null where nothing of it can be read here. */
async function lookAt(agent: OutsideAgent, deps: ConversationsDeps): Promise<Read | null> {
  const files = await filesOf(agent.engine, deps)
  if (files) {
    if (agent.path === undefined) return null
    const real = await inHome(agent.path, files.homes)
    return { ...await opened(real, (file) => files.head(file, real, agent, files.homes)), path: real }
  }
  const kept = await storesOf(agent, deps)
  if (!kept) return null
  const told = agent.store === undefined ? null : await folderKey(agent.store)
  let isOne = told === null
  for (const one of kept.stores) {
    if (told !== null && told !== await folderKey(one.db)) continue
    isOne = true
    const store = await storeAt(one)
    if (store === null) continue
    const found = await kept.row(store, agent.session)
    if (found) return { ...found, store }
  }
  throw isOne ? unwritten() : outside()
}

/** Asks whose a conversation is. What was not read is logged by its count and its kind. */
export function conversations(deps: ConversationsDeps): (agent: OutsideAgent) => Promise<Verdict> {
  const counts = new Map<string, number>()
  const counted = new Set<string>()
  /** Each conversation once a kind, and a line each time their number has doubled. */
  const count = ({ engine, session }: OutsideAgent, kind: string): void => {
    const key = `${kind} ${engine} ${session}`
    if (counted.has(key)) return
    counted.add(key)
    if (counted.size > COUNTED_MAX) counted.delete(counted.values().next().value!)
    const n = (counts.get(kind) ?? 0) + 1
    counts.set(kind, n)
    if (Number.isInteger(Math.log2(n))) deps.log(`[device] outside conversations not read: ${n} ${kind}`)
  }
  const isHarness = async (folder: string): Promise<boolean> =>
    within(deps.dataDir, folder) || within(await folderKey(deps.dataDir), await folderKey(folder))

  return async (agent) => {
    if (!(PROCESS_ENGINES as readonly string[]).includes(agent.engine)) return { told: null }
    const told = absoluteFolder(agent.folder)
    if (told && await isHarness(told)) return { told: null }
    let found: Read | null = null
    let again: { again?: true } = {}
    try {
      found = await lookAt(agent, deps)
    } catch (error) {
      if (error instanceof TranscriptRefused) count(agent, 'no regular file')
      else if (error instanceof NotRead) {
        if (error.again) again = { again: true }
        if (error.kind !== null) count(agent, error.kind)
      } else {
        again = { again: true }
        if (!isMissing(error)) count(agent, `not opened (${errorKind(error)})`)
      }
    }
    if (found?.folder && await isHarness(found.folder)) return { told: null }
    if (found?.again) again = { again: true }
    if (found?.whose === 'nobody') return { told: null, ...again }
    const folder = told ?? found?.folder
    if (!folder) return { told: null, ...again }
    if (!found) return { told: { folder }, ...again }
    if (found.whose === 'unknown' || (found.whose === 'either' && !agent.hasTerminal)) {
      if (!found.again) count(agent, found.whose === 'unknown' ? 'with an unknown mark' : 'maybe a script\'s')
      return { told: { folder }, ...again }
    }
    const { path, store } = found
    return { told: { folder, ...(path !== undefined && { path }), ...(store !== undefined && { store }) }, ...(found.isInApp && { isInApp: true as const }) }
  }
}
