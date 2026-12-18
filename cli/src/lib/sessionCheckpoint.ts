/** Disk checkpoints made only when closing a session, never by a resource sampler. */
import { constants, existsSync, readdirSync, type Stats } from 'node:fs'
import { lstat, open, rename, rm, type FileHandle } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { env } from '../config/env.js'
import { engineKeepsTranscriptFile, type RegisteredSession } from './registry.js'
import { controlTranscriptEvidence } from '../engines/transcriptBindings.js'
import { IdentityReadUnavailable } from '../engines/kit/identityScan.js'
import { nativeFileKey } from '../engines/kit/nativePaths.js'
import { hostPlatform } from '../engines/kit/windowsFiles.js'
import { atomicWriteJson, readPrivateStateFile, requireWindowsStateFile, secureStateDirectory } from './secureState.js'
import { readStorePages, utf8Bytes, type PageColumn } from './sqlitePage.js'
import { sqliteReadAll, type SqliteRow } from './sqliteRead.js'
import { hermesDbPath } from '../engines/hermes/contract.js'
import { OPENCLAW_COLUMNS } from '../engines/openclaw/contract.js'
import { openclawSessionDb } from './openclawStore.js'
import { findResumedTranscript } from './sessionRepair.js'

/**
 * Whether a saved checkpoint file, [info] its lstat, can be reused as it is: a plain file with no second name. On
 * POSIX it must be private (0600). NTFS reports no such mode (#4919: every write bit is set), so on Windows it is
 * trusted by where it is: inside the state roots, reached through no link that leaves them.
 */
export function reusableCheckpointFile(path: string, info: Stats | null, platform: NodeJS.Platform = hostPlatform()): boolean {
  if (!info?.isFile() || info.nlink !== 1) return false
  if (platform !== 'win32') return (info.mode & 0o777) === 0o600
  try { requireWindowsStateFile(path); return true } catch { return false }
}

export class SessionCheckpointError extends Error {
  readonly code = 'HISTORY_NOT_SAVED'
}

/** A column of the paged table `t`, by its name. */
const column = (name: string): PageColumn => ({ as: name, sql: `t."${name.replace(/"/g, '""')}"` })

/** How a conversation table is read: every column, or these, with their size. */
type Paged = true | { columns: PageColumn[]; size: string }

/**
 * A conversation table's rows of this session, read in pages bounded by bytes (#4188): read whole against the 32 MiB
 * reply limit, a longer conversation could not be checkpointed, so its session could not be closed. A page follows the
 * table's primary key (its rowid when it declares none), so a row added between pages is still read. Each row holds
 * exactly the selected columns, in their order. Null when a page is not answered or a row is over the row cap: a
 * checkpoint holds every row or none.
 */
async function pagedRows(database: string, table: string, where: string, sessionId: string, paged: Paged): Promise<SqliteRow[] | null> {
  const declared = await sqliteReadAll(database, 'SELECT name, pk FROM pragma_table_xinfo(?) WHERE hidden <> 1 ORDER BY cid', [table])
  if (!declared.ok || !declared.rows.length) return null
  const pk = declared.rows.filter((row) => Number(row.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk)).map((row) => String(row.name))
  const selected = paged === true ? declared.rows.map((row) => column(String(row.name))) : paged.columns
  const read = await readStorePages(database, { table, where, params: [sessionId],
    key: pk.length ? pk.map(column) : [{ as: 'rowid', sql: 't.rowid' }],
    columns: selected.filter((c) => !pk.includes(c.as)), ...(paged !== true && { size: paged.size }) })
  if (!read.ok || read.rows.some((row) => Number(row.page_big))) return null
  return read.rows.map((row) => Object.fromEntries(selected.map((c) => [c.as, row[c.as]])))
}

/** Native SQLite files can have live WAL writers. Export this conversation's rows through a
 * read-only connection; never copy an incomplete .db or replace an engine's shared store. Null for an OpenClaw key its
 * Gateway never wrote: there is nothing to save, and OpenClaw keeps its own store (OPENCLAW_STORE_KEPT). */
async function databaseHistory(s: RegisteredSession): Promise<Record<string, unknown> | null> {
  let database: string
  /** Table and filter; a conversation table is paged, the others hold one row. */
  let selections: [string, string, Paged?][]
  switch (s.engine) {
    case 'opencode': case 'kilo':
      database = s.engine === 'opencode' ? join(env.OPENCODE_DATA_DIR, 'opencode.db') : join(env.KILO_DATA_DIR, 'kilo.db')
      selections = [['session', 'id = ?'], ['message', 'session_id = ?', true],
        ['part', 'message_id IN (SELECT id FROM message WHERE session_id = ?)', true]]
      break
    case 'hermes':
      database = hermesDbPath(s.hermesHome ?? env.HERMES_HOME)
      selections = [['sessions', 'id = ?'], ['messages', 'session_id = ?', true]]
      break
    case 'devin':
      database = join(env.DEVIN_HOME, 'sessions.db')
      selections = [['sessions', 'id = ?'], ['message_nodes', 'session_id = ?', true]]
      break
    case 'openclaw': {
      const found = await openclawSessionDb(s.sessionId, { pid: s.processIdentity?.pid ?? 0, stateDir: s.openclawStateDir })
      if (!found) throw new SessionCheckpointError('Could not read the saved conversation. The session has not been closed.')
      if (!existsSync(found)) return null
      database = found
      // Every window the key has had, with each row as the reader reads it. A compressed row is kept as hex: JSON has
      // no bytes. It is sized as twice its blob: sizing the hex itself would read every blob.
      const events = OPENCLAW_COLUMNS.transcript_events
      const columns = events.map((name) => name === 'event_zstd' ? { as: 'event_zstd_hex', sql: 'hex(t.event_zstd)' } : column(name))
      const size = events.map((name) => name === 'event_zstd' ? '2 * coalesce(length(t.event_zstd), 0)' : `coalesce(${utf8Bytes(column(name).sql)}, 0)`).join(' + ')
      selections = [['session_nodes', 'session_key = ?'], ['session_windows', 'session_key = ?'],
        ['transcript_events', 'session_id IN (SELECT session_id FROM session_windows WHERE session_key = ?)', { columns, size }]]
      break
    }
    default: throw new SessionCheckpointError('This engine has no supported history checkpoint yet. The session is still open.')
  }
  // OpenCode 2 keeps a conversation in `session_v2` and `session_message`; the v1 tables stay in the same file with
  // only older conversations, so a v2 one read there was "not found" and could never be closed (2026-10-14). Read the
  // v2 tables when they hold this session, as purgeAgentService does.
  if (s.engine === 'opencode') {
    const v2 = await sqliteReadAll(database, "SELECT name FROM sqlite_master WHERE type='table' AND name='session_v2';")
    const held = v2.ok && v2.rows.length ? await sqliteReadAll(database, 'SELECT id FROM session_v2 WHERE id = ?;', [s.sessionId]) : null
    if (!v2.ok || (held && !held.ok)) throw new SessionCheckpointError('Could not read the saved conversation. The session has not been closed.')
    if (held?.rows.length) selections = [['session_v2', 'id = ?'], ['session_message', 'session_id = ?', true]]
  }
  const tables: Record<string, unknown[]> = {}
  for (const [table, where, paged] of selections) {
    const rows = paged ? await pagedRows(database, table, where, s.sessionId, paged)
      : await sqliteReadAll(database, `SELECT * FROM ${table} WHERE ${where};`, [s.sessionId]).then((read) => read.ok ? read.rows : null)
    if (s.engine === 'openclaw' && table === selections[0][0] && rows?.length === 0) return null
    if (!rows || (table === selections[0][0] && rows.length !== 1)) {
      throw new SessionCheckpointError('Could not read the saved conversation. The session has not been closed.')
    }
    tables[table] = rows
  }
  return { database, tables }
}

type Checkpoint = {
  version: 1
  agentId: string
  sessionId: string
  engine: string
  codexHome: string | null
  savedAt: number
  source: string | null
  sourceSize?: number
  sourceMtime?: number
  sourceInode?: number
  sourceKey?: string
  sourceCtime?: string
  file: string
  bytes: number
}

export class SessionCheckpointStore {
  /** Which Codex's each file in the folder is, by its name: '' for another engine's, and for one that cannot be read.
   *  The name is a hash of it, so it never changes. A purge asks several times, and reading 3000 took over 100 ms. */
  private readonly owners = new Map<string, string>()

  constructor(private readonly directory = join(env.ADAPTER_DATA_DIR, 'session-checkpoints')) {}

  /** Without the home: an agent carried into another home of its engine keeps its one checkpoint (#5661). Earlier
   *  releases put the row's home in it. */
  private key(s: RegisteredSession, home: string | null = null): string {
    return createHash('sha256').update(JSON.stringify([s.agentId, s.engine, home, s.sessionId])).digest('hex')
  }

  private manifest(key: string): Checkpoint | null {
    try { return JSON.parse(readPrivateStateFile(join(this.directory, `${key}.json`), 16384)) as Checkpoint } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      return null
    }
  }

  /** This conversation's files under the keys its row has: this release's, and an earlier one's for a row with a home.
   *  The monitor asks for every harness each minute, so nothing else is looked at. */
  files(s: RegisteredSession): string[] {
    if (!existsSync(this.directory)) return []
    secureStateDirectory(this.directory, false)
    return this.ownKeys(s).flatMap(key => this.filesUnder(key, s))
  }

  /** Exact files for this conversation only; no workspace or directory removal. Only Codex's key ever held a home: what
   *  an earlier release saved of one that has left that home is found by what the file says, in the whole folder. */
  deletionFiles(s: RegisteredSession): string[] {
    const files = this.files(s), own = this.ownKeys(s), owner = JSON.stringify([s.agentId, s.sessionId])
    if (s.engine !== 'codex' || !existsSync(this.directory)) return files
    const names = new Set(readdirSync(this.directory))
    for (const name of this.owners.keys()) if (!names.has(name)) this.owners.delete(name)
    for (const name of names) {
      const [, key, screen] = /^([a-f0-9]{64})(\.screen)?\.json$/.exec(name) ?? []
      // A screen goes with its manifest. One alone is a save that failed between the two.
      if (!key || own.includes(key) || (screen && names.has(`${key}.json`))) continue
      if (!this.owners.has(name)) this.owners.set(name, this.ownerOf(name, screen ? undefined : 16384))
      if (this.owners.get(name) === owner) files.push(...this.filesUnder(key, s))
    }
    return files
  }

  private ownKeys(s: RegisteredSession): string[] {
    return [...new Set([this.key(s), this.key(s, s.codexHome ?? null)])]
  }

  private ownerOf(name: string, maximum?: number): string {
    try {
      const saved = JSON.parse(readPrivateStateFile(join(this.directory, name), maximum)) as Checkpoint
      // A screen names no engine.
      return (saved.engine ?? 'codex') === 'codex' ? JSON.stringify([saved.agentId, saved.sessionId]) : ''
    } catch { return '' }
  }

  /** The manifest last: it is what finds the others when a purge stops in between. */
  private filesUnder(key: string, s: RegisteredSession): string[] {
    const present = (...names: string[]) => names.map(name => join(this.directory, name)).filter(existsSync)
    const saved = this.manifest(key), screen = `${key}.screen.json`
    if (!saved) return present(screen)
    if (saved.version !== 1 || saved.agentId !== s.agentId || saved.sessionId !== s.sessionId
      || saved.engine !== s.engine || !previousFileSafe(saved.file) || !saved.file.startsWith(key + '-')) {
      throw new Error('The saved checkpoint does not match this harness.')
    }
    return present(screen, saved.file, `${key}.json`)
  }

  /** What a save replaced, once its own manifest is there. Under an earlier release's key ([from] is not [key]) the
   *  draft is kept when this save had none, and the manifest goes last, so a purge finds what could not be removed. */
  private async removeReplaced(previous: Checkpoint, from: string, key: string): Promise<void> {
    if (!previousFileSafe(previous.file)) return
    if (from !== key) {
      const screen = join(this.directory, `${from}.screen.json`), kept = join(this.directory, `${key}.screen.json`)
      if (existsSync(screen) && !existsSync(kept)) await rename(screen, kept)
      await rm(screen, { force: true })
    }
    await rm(join(this.directory, previous.file), { force: true })
    if (from !== key) await rm(join(this.directory, `${from}.json`), { force: true })
  }

  async save(s: RegisteredSession, options: { screen?: string | null } = {}): Promise<void> {
    secureStateDirectory(dirname(this.directory))
    secureStateDirectory(this.directory)
    const key = this.key(s)
    const manifest = join(this.directory, `${key}.json`)
    const file = `${key}-${randomUUID()}.history`
    const temporary = join(this.directory, `${file}.tmp`)
    const destination = join(this.directory, file)
    let committed = false
    let previous: Checkpoint | null = null, previousKey = key
    try {
      previous = this.manifest(key)
      if (!previous && s.codexHome) {
        previousKey = this.key(s, s.codexHome)
        previous = this.manifest(previousKey)
      }
      let source = s.transcriptPath ?? (s.engine === 'pi' && s.sessionId
        ? await findResumedTranscript('pi', s.sessionId, { cwd: s.cwd ?? undefined }) : null)
      const authority = s.sessionId && source && engineKeepsTranscriptFile(s.engine)
        ? controlTranscriptEvidence(s.engine, s.sessionId, source, s.codexHome ?? undefined, s.cwd) : undefined
      if (authority) source = authority.path
      const saveScreen = () => { if (options.screen != null && s.sessionId) {
        // Save even when the native transcript is unchanged: a newly typed draft
        // belongs to the terminal, not to that transcript. Never submit it.
        atomicWriteJson(join(this.directory, `${key}.screen.json`), { version: 1, agentId: s.agentId,
          sessionId: s.sessionId, savedAt: Date.now(), screen: options.screen }, 'trust')
      } }
      const checkpoint: Checkpoint = { version: 1, agentId: s.agentId, sessionId: s.sessionId,
        engine: s.engine, codexHome: s.codexHome ?? null, savedAt: Date.now(), source: null, file, bytes: 0 }
      // Pi announces a session ID before it writes any history. In particular,
      // missing credentials can leave it here indefinitely. Preserve the screen
      // just as for an unbound chat; a known transcript, or one backed up before, must still save.
      // A resumed chat is not evidence of history: one stopped before its first reply resumes with an
      // ID, no path and no file, and refusing it left the window impossible to close.
      const unwrittenPi = s.engine === 'pi' && !source && !previous?.source
      if (!s.sessionId || s.engine === 'terminal' || unwrittenPi) {
        // A shell or unused chat has no native conversation. Save its terminal
        // instead; the close service owns the activity check and confirmation.
        if (options.screen == null) {
          if (previous?.version === 1 && previous.sessionId === s.sessionId && previousFileSafe(previous.file)
            && (await lstat(join(this.directory, previous.file)).catch(() => null))?.isFile()) return
          throw new SessionCheckpointError('Could not save this terminal before closing it. Keep it open and try again.')
        }
        atomicWriteJson(temporary, { version: 1, agentId: s.agentId, sessionId: s.sessionId, engine: s.engine, cwd: s.cwd,
          savedAt: checkpoint.savedAt, screen: options.screen }, 'trust')
      } else if (engineKeepsTranscriptFile(s.engine)) {
        if (!source) {
          throw new SessionCheckpointError('The conversation file is unavailable. The session has not been closed.')
        }
        // copyFile reopens a pathname in another thread. An ancestor could briefly
        // point elsewhere, copying B while both surrounding path checks still see A.
        // Read from the exact descriptor our native evidence confirms, with bounded memory.
        // A saved path may be a legitimate alias. The opened descriptor must match
        // the proven physical file before we copy a byte, including after ancestor swaps.
        const input = await open(source, constants.O_RDONLY | constants.O_NONBLOCK)
          .catch(() => { throw new IdentityReadUnavailable('the source transcript could not be opened') })
        let reuseCheckpoint = false
        try {
          let before = await input.stat({ bigint: true }).catch(() => { throw new IdentityReadUnavailable('the source transcript could not be inspected') })
          authority!.verify(nativeFileKey(before))
          if (!before.isFile() || !Number.isSafeInteger(Number(before.size))) throw new IdentityReadUnavailable('the source transcript has an unconfirmed type or size')
          if (before.size === 0n) throw new SessionCheckpointError('This conversation is still being saved. Keep it open and try again shortly.')
          const previousPath = previous?.file && previousFileSafe(previous.file) ? join(this.directory, previous.file) : null
          const previousFile = previousPath ? await lstat(previousPath).catch(() => null) : null
          before = await input.stat({ bigint: true }).catch(() => { throw new IdentityReadUnavailable('the source transcript became unreadable') })
          authority!.verify(nativeFileKey(before))
          // Older manifests did not bind a copied descriptor. Rebuild those once;
          // subsequent quiet exits can reuse this exact, completely saved incarnation. One under an earlier release's
          // key is rebuilt once too: reused there, it would be left behind when the row changes home.
          if (previous?.version === 1 && previousKey === key && previous.source === source && previous.sourceKey === nativeFileKey(before)
            && previous.sourceSize === Number(before.size) && previous.sourceCtime === String(before.ctimeNs)
            && previousPath && reusableCheckpointFile(previousPath, previousFile) && previousFile?.size === Number(before.size)) {
            authority!.verify(nativeFileKey(before))
            reuseCheckpoint = true
          } else {
            await copyCheckpointDescriptor(input, temporary, Number(before.size))
            const after = await input.stat({ bigint: true }).catch(() => { throw new IdentityReadUnavailable('the source transcript became unreadable') })
            authority!.verify(nativeFileKey(after))
            if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
              throw new IdentityReadUnavailable('the conversation changed while saving; waiting for a stable copy')
            }
            Object.assign(checkpoint, { source, sourceSize: Number(after.size), sourceMtime: Number(after.mtimeMs),
              sourceInode: Number(after.ino), sourceKey: nativeFileKey(after), sourceCtime: String(after.ctimeNs) })
          }
        } finally { await input.close().catch(() => { throw new IdentityReadUnavailable('the source transcript could not be closed') }) }
        if (reuseCheckpoint) { authority!.verify(); saveScreen(); return }
      } else {
        const history = await databaseHistory(s)
        if (!history) return
        const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
        // not a state file: a new O_EXCL temporary, renamed into place; the plan's follow-up moves it to the helper
        try { await handle.writeFile(JSON.stringify({ version: 1, sessionId: s.sessionId, engine: s.engine, ...history })) }
        finally { await handle.close() }
      }
      const handle = await open(temporary, constants.O_RDWR | constants.O_NOFOLLOW)
      try {
        const copied = await handle.stat()
        if (!copied.isFile() || copied.nlink !== 1) throw new Error('unsafe checkpoint')
        checkpoint.bytes = copied.size
        await handle.sync()
      } finally { await handle.close() }
      await rename(temporary, destination)
      authority?.verify()
      saveScreen()
      // Publish only after data is durable. A failed save keeps the preceding checkpoint intact.
      atomicWriteJson(manifest, checkpoint, 'trust')
      committed = true
      if (previous) await this.removeReplaced(previous, previousKey, key).catch(() => {})
    } catch (error) {
      if (error instanceof SessionCheckpointError || (error as { code?: unknown } | null)?.code === 'IDENTITY_UNAVAILABLE') throw error
      throw new SessionCheckpointError('Could not back up this conversation to disk. Check free space and try again; its existing history is kept.')
    } finally {
      await rm(temporary, { force: true }).catch(() => {})
      if (!committed) await rm(destination, { force: true }).catch(() => {})
    }
  }
}

/** A finite snapshot length and one reusable chunk; no transcript-sized JS buffer. */
async function copyCheckpointDescriptor(input: FileHandle, path: string, size: number): Promise<void> {
  const output = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try {
    const buffer = Buffer.alloc(Math.min(size, 128 * 1024))
    let position = 0
    while (position < size) {
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, size - position), position)
        .catch(() => { throw new IdentityReadUnavailable('the source transcript became unreadable') })
      if (!bytesRead) throw new IdentityReadUnavailable('the conversation changed while saving; waiting for a stable copy')
      let written = 0
      while (written < bytesRead) {
        const { bytesWritten } = await output.write(buffer, written, bytesRead - written, position + written)
        if (!bytesWritten) throw new Error('checkpoint write made no progress')
        written += bytesWritten
      }
      position += bytesRead
    }
  } finally { await output.close() }
}

const previousFileSafe = (file: string): boolean => /^[a-f0-9]{64}-[a-f0-9-]{36}\.history$/.test(file)

export const sessionCheckpoints = new SessionCheckpointStore()
