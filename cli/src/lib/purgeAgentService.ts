/** Permanent, individually reviewed deletion. Project folders are never deletion targets. */
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, lstatSync, realpathSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { env } from '../config/env.js'
import { hermesDbPath } from '../engines/hermes/contract.js'
import { OPENCLAW_STORE_KEPT } from '../engines/openclaw/contract.js'
import { engineName } from './agentNames.js'
import { errorKind } from './log.js'
import { AgentCreationReceiptError } from './agentCreationReceipt.js'
import type { RegisteredSession } from './registry.js'
import { engineKeepsTranscriptFile, transcriptEvidence, transcriptLocations, transcriptNamedFor } from '../engines/transcriptBindings.js'
import { nativeFileKey } from '../engines/kit/nativePaths.js'
import { windowsShape } from '../engines/kit/transcriptOpen.js'
import { nativeUnavailable } from '../engines/kit/nativeEvidence.js'
import { IdentityReadUnavailable } from '../engines/kit/identityScan.js'
import { nativeHistoryEvidence, nativeHistoryFile, type NativeHistoryProof } from './nativeHistoryEvidence.js'
import { sqliteReadAll } from './sqliteRead.js'
import type { StoppedAgentStore } from './stoppedAgents.js'
import type { SessionCheckpointStore } from './sessionCheckpoint.js'
import type { StopAgentOptions } from './stopAgentService.js'
import { unusedChat } from './closeAgentService.js'
import type { WorkspacesPort } from '../core/api.js'
import type { WorkspaceTarget, WorktreeReview } from './worktreeDeletion.js'

const exec = promisify(execFile)
/** [withProcess] false for a harness reviewed before its engine's process was known: the one it gains is the engine
 *  its launch started, not a replacement (stopAgentService.ts `starting`). */
const identity = (s: RegisteredSession, withProcess = true) => JSON.stringify([s.agentId, s.engine, s.sessionId,
  s.registeredAt, s.boundAt, s.cwd, s.codexHome, s.hermesHome, s.transcriptPath, withProcess ? s.processIdentity : undefined, s.runtimes])
/** A launch under way whose engine cannot be stopped yet (its conversation unreadable for its first seconds). */
const STILL_STARTING = 'This harness is still starting. Try again in a moment.'
const conversation = (s: RegisteredSession) => JSON.stringify([s.engine, s.codexHome, s.hermesHome, s.sessionId])
const fail = (message: string): never => { throw new Error(message) }
/** The harness as a review of its folder reads it (lib/worktreeDeletion.ts). */
const targetOf = (s: RegisteredSession): WorkspaceTarget => ({ cwd: s.cwd ?? null, transcriptPath: s.transcriptPath ?? null, codexHome: s.codexHome ?? null, hermesHome: s.hermesHome ?? null })
type File = { path: string; dev: bigint; ino: bigint; bytes: number }
type History = { file?: File; missingFile?: string; database?: string; databaseFile?: File; statements?: string[];
  bytes: number | null; verify?: (openedFileKey?: string) => void;
  prepareWorkspaceRemoval?: NativeHistoryProof['prepareWorkspaceRemoval']
  /** An engine's own store Harness does not erase, and why: the delete still goes ahead and says so. */
  kept?: { what: 'engine-store'; reason: string } }
const lit = (value: string) => "'" + value.replace(/'/g, "''") + "'"

type KeptKind = 'refs' | 'dependents' | 'no-file' | 'rest' | 'unverified' | 'shared'
/** The engine's conversation Harness cannot safely erase is kept untouched, and the delete still takes the harness out
 *  of Harness, saying what stayed and where to delete it (Ken, 2026-12-08, #4901: refusing left 8 harnesses that could
 *  never be deleted). `rest` names the folder where the engine's other files of an erased conversation stay;
 *  `unverified`, a proof that could not be made, names the transcript where the record has one; `shared` is still
 *  another harness's, so it is deleted with that one, not here. */
function keptReason(s: Pick<RegisteredSession, 'engine'>, kind: KeptKind, where?: string): NonNullable<History['kept']> {
  const engine = engineName(s.engine)
  if (kind === 'rest') return { what: 'engine-store', reason: `${engine}'s other files of this conversation are kept in ${where}.` }
  if (kind === 'unverified' && where) return { what: 'engine-store', reason: `${engine}'s conversation is kept: Harness could not verify ${where}.` }
  if (kind === 'shared') return { what: 'engine-store', reason: `${engine}'s conversation is kept: another harness uses it.` }
  const why = { refs: `other ${engine} data refers to it`, dependents: `other ${engine} conversations depend on it`,
    'no-file': 'Harness does not know its file', unverified: 'Harness could not verify it' }[kind]
  return { what: 'engine-store', reason: `${engine}'s conversation is kept: ${why}. Delete it in ${engine}.` }
}

/** Antigravity keeps a conversation in a folder of its own, `brain/<id>/`: its transcript two folders below it
 *  (`.system_generated/logs/`), its other files (task.md and the like) beside them. Only the transcript is Harness's to
 *  erase, and the delete names the folder that stays (#4901). A layout whose transcript sits right in its
 *  conversation's folder says nothing. */
function restOf(s: RegisteredSession, path: string): Pick<History, 'kept'> {
  const rule = Object.hasOwn(transcriptLocations, s.engine) ? transcriptLocations[s.engine as keyof typeof transcriptLocations] : null
  if (rule?.kind !== 'direct' || rule.file.length < 2) return {}
  const folder = rule.file.reduce(at => dirname(at), path)
  return existsSync(folder) ? { kept: keptReason(s, 'rest', folder) } : {}
}

function file(path: string): File {
  const info = lstatSync(path, { bigint: true })
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n
    || (process.getuid && info.uid !== BigInt(process.getuid()))) fail('The session data is not a private regular file. Nothing was deleted.')
  return { path: realpathSync(path), dev: info.dev, ino: info.ino,
    bytes: Number.isFinite(Number(info.blocks)) ? Number(info.blocks) * 512 : Number(info.size) }
}

/** Every conversation the harness had: its current session key and each it moved off (`/new`). */
const keysOf = (s: RegisteredSession): string[] => [s.sessionId, ...(s.earlierSessionIds ?? [])]
/** The checkpoints of every conversation the harness had. */
const checkpointsOf = (s: RegisteredSession, checkpoints: SessionCheckpointStore): string[] =>
  keysOf(s).flatMap(sessionId => checkpoints.deletionFiles({ ...s, sessionId }))

/** Known native history layouts only. A shared database is never removed or vacuumed. */
export async function inspectNativeHistory(s: RegisteredSession, platform: NodeJS.Platform = process.platform): Promise<History> {
  // OpenClaw's store is its own: Harness neither reads nor writes it, and the person deletes its session with OpenClaw.
  if (s.engine === 'openclaw') return { bytes: 0, kept: { what: 'engine-store', reason: OPENCLAW_STORE_KEPT } }
  if (!s.sessionId || s.engine === 'terminal') return { bytes: 0 }
  if (engineKeepsTranscriptFile(s.engine)) {
    const path = s.transcriptPath
    if (!path) return { bytes: 0, kept: keptReason(s, 'no-file') }
    const engine = s.engine, profile = s.codexHome ?? undefined, cwd = s.cwd, id = s.sessionId
    if (!transcriptNamedFor(engine, id, path, platform)) return fail('The conversation file does not match this harness. Nothing was deleted.')
    // An interrupted deletion can leave checkpoints after the native file has gone, and the transcript's folder can
    // be gone too (#4901): absence is proven from the nearest folder that exists.
    // Review the remaining files again, but never delete a newly recreated native file.
    const missing = () => {
      const proof = transcriptEvidence(engine, path, profile, 'gone')
      if (!proof.valid || !proof.absent) return nativeUnavailable('the reviewed missing conversation is no longer confirmed absent')
      proof.verify()
      return proof.absent
    }
    // existsSync cannot distinguish an absent file from unavailable ancestry. The native proof must, and it refuses a
    // Windows path that is not on a drive without looking it up.
    if (!windowsShape(path, platform) && !existsSync(path)) {
      const before = missing()
      return { missingFile: before.path, bytes: 0, verify: () => {
        const after = missing()
        if (after.path !== before.path || after.anchor !== before.anchor) nativeUnavailable('the missing conversation parent changed since review')
      }, ...restOf(s, path) }
    }
    const proof = nativeHistoryEvidence(engine, id, path, profile, cwd)
    const target = nativeHistoryFile(proof.path)
    // The proof follows directory links (a linked home is common), and an engine whose transcript names no
    // conversation inside it (Antigravity, Copilot, Grok, Cursor) is proven by its path's name alone: a `brain/<id>`
    // linked to another conversation's folder erased that one's transcript (#4901). The erase unlinks this resolved
    // path, and keeps the file if it resolves anew to any other, so it must be named for this conversation too. It is
    // spelled as the walk kept each step, never case-folded, so an unlinked transcript matches as its recorded path did.
    if (!transcriptNamedFor(engine, id, target.path, platform)) return fail('The conversation file does not match this harness. Nothing was deleted.')
    proof.verify(nativeFileKey(target))
    return { file: target, bytes: target.bytes, verify: proof.verify, prepareWorkspaceRemoval: proof.prepareWorkspaceRemoval, ...restOf(s, path) }
  }
  let database: string, sessionTable: string, children: [string, string][]
  const id = lit(s.sessionId)
  switch (s.engine) {
    case 'opencode': case 'kilo':
      database = s.engine === 'opencode' ? join(env.OPENCODE_DATA_DIR, 'opencode.db') : join(env.KILO_DATA_DIR, 'kilo.db')
      sessionTable = 'session'
      children = [['part', `message_id IN (SELECT id FROM message WHERE session_id = ${id})`], ['message', `session_id = ${id}`]]
      break
    case 'hermes':
      database = hermesDbPath(s.hermesHome ?? env.HERMES_HOME)
      sessionTable = 'sessions'; children = [['messages', `session_id = ${id}`]]
      break
    case 'devin':
      database = join(env.DEVIN_HOME, 'sessions.db')
      sessionTable = 'sessions'; children = [['message_nodes', `session_id = ${id}`]]
      break
    default: return fail('This engine does not support verified history deletion yet.')
  }
  const databaseFile = file(database)
  const query = async (sql: string) => {
    const result = await sqliteReadAll(database, sql)
    if (!result.ok) return fail('The engine history could not be verified. Nothing was deleted.')
    return result.rows
  }
  if (s.engine === 'opencode' && (await query("SELECT name FROM sqlite_master WHERE type='table' AND name='session_v2'")).length
    && (await query(`SELECT id FROM session_v2 WHERE id = ${id}`)).length) {
    sessionTable = 'session_v2'
    // OpenCode 2 keeps a conversation's parts, attachment links, instructions, inbox and schedules beside its messages
    // (2.2.6, 2026-11-19): with only session_message here every delete was refused as "Other engine data". Parts and
    // attachment links go before the messages they name. A blob's bytes stay: other conversations may link the same one.
    // A table this release does not have holds nothing to delete; any other table naming these is still refused below.
    const present = new Set((await query("SELECT name FROM sqlite_master WHERE type='table'")).map(t => String(t.name)))
    children = ['session_part', 'blob_ref', 'session_message', 'instruction_entry', 'instruction_state', 'session_inbox', 'schedule']
      .filter(table => table === 'session_message' || present.has(table))
      .map(table => [table, `session_id = ${id}`])
  }
  await query(`SELECT id FROM ${sessionTable} WHERE id = ${id}`)
  // The binding, only for a purge of a store-backed engine's history: the monitor's process imports this module.
  const { builtinSqlite } = await import('./sqliteBuiltin.js')
  if (!builtinSqlite()) await exec('sqlite3', ['--version'], { timeout: 2500, maxBuffer: 4096 })
  const allowedTables = new Set([sessionTable, ...children.map(([table]) => table)])
  // A trigger or a table Harness does not know would change or lose data beyond the conversation: none of the store
  // is touched.
  if ((await query("SELECT name, tbl_name FROM sqlite_master WHERE type='trigger'")).some(t => allowedTables.has(String(t.tbl_name)))) {
    return { bytes: 0, kept: keptReason(s, 'refs') }
  }
  for (const table of await query("SELECT name FROM sqlite_master WHERE type='table'")) {
    const name = String(table.name)
    if (allowedTables.has(name)) continue
    const references = await query(`PRAGMA foreign_key_list("${name.replace(/"/g, '""')}")`)
    if (references.some(r => allowedTables.has(String(r.table)))) return { bytes: 0, kept: keptReason(s, 'refs') }
  }
  // A native session can parent other conversations. Keep it rather than cascade into them.
  const columns = await query(`PRAGMA table_info(${sessionTable})`)
  const schemaVersion = Number((await query('PRAGMA schema_version'))[0]?.schema_version)
  if (!Number.isInteger(schemaVersion)) return fail('The engine history schema could not be verified.')
  const guards: string[] = [`INSERT INTO purge_guard SELECT 0 FROM pragma_schema_version WHERE schema_version <> ${schemaVersion};`]
  // OpenCode 2's fork_session_id too: a fork may still read its source's history up to its fork_boundary.
  for (const parent of ['parent_id', 'parent_session_id', 'fork_session_id']) if (columns.some(c => c.name === parent)) {
    const predicate = `${parent} = ${id} AND id <> ${id}`
    if ((await query(`SELECT id FROM ${sessionTable} WHERE ${predicate} LIMIT 1`)).length) return { bytes: 0, kept: keptReason(s, 'dependents') }
    guards.push(`INSERT INTO purge_guard SELECT 0 FROM ${sessionTable} WHERE ${predicate};`)
  }
  // Prepare every required table before asking to stop anything. Unknown schemas fail closed.
  for (const [table, where] of children) await query(`SELECT 1 FROM ${table} WHERE ${where} LIMIT 1`)
  let bytes = 0
  for (const [table, where] of [[sessionTable, `id = ${id}`], ...children]) {
    const fields = await query(`PRAGMA table_info(${table})`)
    const lengths = fields.map(c => `length(CAST(COALESCE("${String(c.name).replace(/"/g, '""')}", '') AS BLOB))`).join(' + ')
    const size = await query(`SELECT COALESCE(SUM(${lengths}), 0) AS bytes FROM ${table} WHERE ${where}`)
    bytes += Number(size[0]?.bytes ?? 0)
  }
  return { database, databaseFile, bytes, statements: [
    'CREATE TEMP TABLE purge_guard (ok INTEGER CHECK(ok = 1));', ...guards,
    ...children.map(([table, where]) => `DELETE FROM ${table} WHERE ${where};`),
    `DELETE FROM ${sessionTable} WHERE id = ${id};`,
  ] }
}

export async function eraseNativeHistory(history: History): Promise<number> {
  history.verify?.()
  if (history.missingFile && existsSync(history.missingFile)) fail('The conversation file was recreated. Review deletion again.')
  if (history.file) {
    const current = nativeHistoryFile(history.file.path)
    if (current.path !== history.file.path || current.dev !== history.file.dev || current.ino !== history.file.ino) {
      return nativeUnavailable('the reviewed conversation file changed before deletion')
    }
    history.verify?.(nativeFileKey(current))
    // The logical review path can be an alias. Recheck the fixed unlink route as well:
    // moving the original file and retargeting that alias must not lend its identity to a replacement.
    current.verify()
    unlinkSync(history.file.path)
    return current.bytes
  }
  if (history.database) {
    const current = file(history.database)
    if (current.dev !== history.databaseFile?.dev || current.ino !== history.databaseFile?.ino) fail('The engine history store changed. Review deletion again.')
    const sql = ['PRAGMA busy_timeout=1000;', 'PRAGMA foreign_keys=ON;', 'BEGIN IMMEDIATE;', ...history.statements!, 'COMMIT;'].join('\n')
    const Database = (await import('./sqliteBuiltin.js')).builtinSqlite()
    if (Database) {
      const db = new Database(history.database, { readOnly: false })
      try { db.exec(sql) } finally { db.close() }
    } else {
      // -bail rolls back on a schema, constraint or lock failure. Never vacuum a shared store.
      await exec('sqlite3', ['-batch', '-bail', history.database, sql], { timeout: 15_000, maxBuffer: 4096 })
    }
  }
  return 0
}

export async function sessionDataBytes(s: RegisteredSession, checkpoints: SessionCheckpointStore): Promise<number | null> {
  try {
    const history = await inspectNativeHistory(s)
    if (history.bytes == null) return null
    return history.bytes + keysOf(s).flatMap(sessionId => checkpoints.files({ ...s, sessionId })).reduce((n, path) => n + file(path).bytes, 0)
  } catch { return null }
}

export interface PurgeRequest {
  agentId: string; sessionId: string | null; createdAt: number; mode: 'inspect' | 'delete'; reviewId?: string
  includeWorktree?: boolean; choices?: { sessionData: boolean; worktreeData: boolean }; path?: string; discardChanges?: boolean
}
export type WorktreeRequest = Omit<PurgeRequest, 'mode'> & { mode: 'describe' | 'inspect' | 'delete'; path?: string; discardChanges?: boolean }
export interface PurgeDeps {
  live(id: string): RegisteredSession | undefined
  sessions(): RegisteredSession[]
  /** A harness's worktree, read, reviewed and removed by the workspaces service, which runs the git (core/api.ts
   *  `WorkspacesPort`): the core runs none. Read at each call, as the service may be off or back. */
  worktrees(): Pick<WorkspacesPort, 'describeWorkspace' | 'reviewWorktree' | 'removeWorktree'>
  stopped: StoppedAgentStore
  checkpoints: SessionCheckpointStore
  stop(id: string, options: StopAgentOptions): Promise<void>
  restarting(id: string): boolean
  /** The harness is gone from Harness. [conversations]: its session keys no other harness here has as its own or as one
   *  it moved off, whose recaps, saved names and search entries go with it; another harness's stay with that one. */
  deleted(session: RegisteredSession, conversations: string[]): void | Promise<void>
  /** Erases what another process keeps of the harness (its told lines, which the agent cleanup holds), before anything
   *  of it is deleted here: that process may be down, and a delete refused for it after the conversation had gone left a
   *  harness with no conversation that would not delete (the review of 2026-11-13). Rejecting refuses the delete with
   *  nothing deleted. Only where session data is deleted. */
  eraseFirst?(session: RegisteredSession): Promise<void>
  /** Erases what else Harness keeps of the harness (its creation requests), after its conversation and before
   *  [deleted]. Rejecting refuses the delete and keeps the archive, so the delete can be asked again. */
  eraseRecords?(session: RegisteredSession): Promise<void>
  /** A fresh read of the pane says the engine is waiting at a screen it draws before any conversation (the reading's
   *  `beforeConversation`, #5640). */
  atFolderTrust?(session: RegisteredSession): Promise<boolean>
  /** A fresh read of the pane says nothing is running, nothing is asked and the composer is empty (`teamHold` null, not busy). */
  atEmptyComposer?(session: RegisteredSession): Promise<boolean>
  inspect?: typeof inspectNativeHistory
  erase?: typeof eraseNativeHistory
  now?: () => number
}

/**
 * A Claude Code or Codex row a daemon restart (or a resume of a saved agent that had none) put back, that has never shown
 * a conversation. `resumeOnly` only says that Enter must not start a fresh conversation (registry.ts:103); it carries no
 * conversation of its own. This row has no id (`sessionId`), no transcript, was never bound (`boundAt`), and no hook has
 * reached it since its process started: `resumePendingAgent` zeroes `lastHookAt` (registry.ts:1725) and registering a hook
 * sets it (registry.ts:2046), so a prompt submitted in this pane would have moved it. A pending admission (`admissionHold`, a
 * hook that arrived but is not yet confirmed) or an external resume counts as evidence, not as absence.
 */
export function restoredWithoutConversation(s: RegisteredSession): boolean {
  return (s.engine === 'claude' || s.engine === 'codex') && s.resumeOnly === true && s.lastHookAt === 0
    && !s.sessionId && !s.transcriptPath && s.boundAt == null && !s.admissionHold && !s.externalResume
    && (s.launch == null || s.launch.state === 'ready')
}

export class PurgeAgentService {
  private readonly reviews = new Map<string, { session: RegisteredSession; signature: string; expires: number;
    history: History | null; worktree?: WorktreeReview; includesWorktree: boolean }>()
  private readonly jobs = new Set<string>()
  private readonly worktreeJobs = new Map<string, string>()
  private readonly worktreeReviews = new Map<string, { session: RegisteredSession; signature: string; expires: number; worktree: WorktreeReview }>()
  constructor(private readonly deps: PurgeDeps) {}
  busy(id: string): boolean { return this.jobs.has(id) }
  blocksFolder(cwd: string | null | undefined): boolean {
    // With no job nothing can block, and the folder is not touched: it may be on a computer that does not answer.
    if (!cwd || this.worktreeJobs.size === 0) return false
    let path: string
    try { path = realpathSync(cwd) } catch { path = resolve(cwd) }
    return [...this.worktreeJobs.values()].some(root => path === root || path.startsWith(root + sep) || root.startsWith(path + sep))
  }

  async worktreeRequest(request: WorktreeRequest): Promise<Record<string, unknown>> {
    let stopped = false
    try {
      if (this.busy(request.agentId)) throw new Error('Wait for the current harness operation to finish.')
      const now = this.deps.now?.() ?? Date.now()
      for (const [id, review] of this.worktreeReviews) if (review.expires <= now) this.worktreeReviews.delete(id)
      const current = this.current(request)
      if (request.mode === 'describe') {
        const signature = identity(current)
        const workspace = await this.deps.worktrees().describeWorkspace(targetOf(current), this.others(current))
          ?? { kind: 'unavailable', path: current.cwd ?? null, canDelete: false, reason: 'The working folder could not be verified. Reopen Inspect to try again.' }
        if (identity(this.current(request)) !== signature) throw new Error('The harness changed. Reopen Inspect to check its workspace again.')
        return { workspace }
      }
      if (request.mode === 'inspect') {
        const signature = identity(current), worktree = await this.review(current)
        if (identity(this.current(request)) !== signature) throw new Error('The harness changed. Review its worktree again.')
        const reviewId = randomUUID()
        if (this.worktreeReviews.size >= 64) this.worktreeReviews.delete(this.worktreeReviews.keys().next().value!)
        this.worktreeReviews.set(reviewId, { session: { ...current }, signature, worktree, expires: now + 120_000 })
        return { reviewId, worktree }
      }
      const review = this.worktreeReviews.get(request.reviewId ?? '')
      this.worktreeReviews.delete(request.reviewId ?? '')
      if (!review || review.signature !== identity(current) || request.path !== review.worktree.path) {
        throw new Error('Confirm the reviewed worktree path before deleting it.')
      }
      if (review.worktree.dirty && request.discardChanges !== true) throw new Error('Confirm discarding uncommitted files before deleting this worktree.')
      this.jobs.add(request.agentId)
      this.worktreeJobs.set(request.agentId, review.worktree.path)
      try {
        // Asked before anything changes: with workspaces down, or the worktree no longer what was reviewed, the harness
        // keeps running and nothing is removed.
        await this.unchanged(review.worktree, current)
        if (this.deps.live(request.agentId)) await this.deps.stop(request.agentId, { current: () => {
          const live = this.deps.live(request.agentId)
          return !!live && identity(live) === review.signature
        } })
        if (this.deps.live(request.agentId)) throw new Error('The harness did not stop. Its worktree was kept.')
        stopped = true
        const saved = this.current(request), reservation = this.deps.stopped.beginResume(request.agentId)
        if (!reservation) throw new Error('Another operation is using this harness. Its worktree was kept.')
        try { await this.remove(review.worktree, saved, request.discardChanges === true) }
        finally { this.deps.stopped.finishResume(request.agentId, reservation) }
        return { deleted: true, path: review.worktree.path, historyKept: true, branchKept: true }
      } finally { this.jobs.delete(request.agentId); this.worktreeJobs.delete(request.agentId) }
    } catch (error) {
      return { error: 'WORKTREE_DELETE_REFUSED', stopped, detail: (error instanceof Error ? error.message : 'The worktree could not be deleted.')
        + (stopped ? ' The harness is stopped. Review its worktree again before retrying.' : '') }
    }
  }

  /** The folders every other harness here works in, live or stopped: a worktree one of them is in is kept. */
  private others(s: RegisteredSession): string[] {
    return [...new Set(this.deps.sessions().flatMap(other => other.agentId !== s.agentId && other.cwd ? [other.cwd] : []))]
  }

  /** The harness's worktree, reviewed by workspaces; why not, thrown in its words. */
  private async review(s: RegisteredSession): Promise<WorktreeReview> {
    const answer = await this.deps.worktrees().reviewWorktree(targetOf(s), this.others(s))
    return answer.ok ? answer.review : fail(answer.reason)
  }

  /** The reviewed worktree is still exactly what was reviewed: asked of workspaces before the first step that changes
   *  anything (a stop), so a delete it cannot finish is refused with the harness running and nothing removed. */
  private async unchanged(reviewed: WorktreeReview, s: RegisteredSession): Promise<void> {
    const now = await this.review(s)
    if (now.path !== reviewed.path || now.dev !== reviewed.dev || now.ino !== reviewed.ino || now.signature !== reviewed.signature) {
      fail('The worktree or its changes changed. Review it again before deleting.')
    }
  }

  private async remove(review: WorktreeReview, s: RegisteredSession, discardChanges: boolean): Promise<void> {
    const removed = await this.deps.worktrees().removeWorktree(review, targetOf(s), this.others(s), discardChanges)
    if (!removed.ok) fail(removed.reason)
  }

  /**
   * An engine waiting at its folder-trust question has opened no conversation, and cannot before it is answered. Stop
   * is told so, as Close tells it of a chat it saw empty: otherwise a Codex with no bound conversation is held while
   * the shared server runs ("Cannot confirm which conversation is open"), and where the process cannot be read its
   * conversation is held too, so two agents started into an untrusted folder could not be deleted
   * (2026-10-22). Anything that ever bound a conversation is not this, whatever the screen shows.
   */
  private async unstartedChat(live: RegisteredSession | undefined): Promise<Pick<StopAgentOptions, 'withoutConversation' | 'confirmUnusedConversation'>> {
    const shows = (session: RegisteredSession): Promise<boolean> => this.showsNoConversation(session)
    if (!live || !await shows(live)) return {}
    return { withoutConversation: () => {}, confirmUnusedConversation: async captured => await shows(captured) }
  }

  /** The row and a fresh read of its pane agree that no conversation was ever started. */
  private async showsNoConversation(session: RegisteredSession): Promise<boolean> {
    if (unusedChat(session)) return await this.deps.atFolderTrust?.(session) === true
    return restoredWithoutConversation(session) && await this.deps.atEmptyComposer?.(session) === true
  }

  private current(request: Pick<PurgeRequest, 'agentId' | 'sessionId' | 'createdAt'>): RegisteredSession {
    const s = this.deps.live(request.agentId) ?? this.deps.stopped.get(request.agentId)
    if (!s || (s.sessionId || null) !== request.sessionId || s.registeredAt !== request.createdAt) return fail('This harness changed. Refresh and review deletion again.')
    if (s.dsh === 'autonomous/harness-monitor') return fail('This harness cannot be deleted from this monitor.')
    if (this.deps.restarting(s.agentId)) return fail('Wait for the current harness operation to finish, then try again.')
    return s
  }

  /** The session keys every other harness here has, live or stopped, as its own or as one it moved off (`/new`). */
  private sharedKeys(s: RegisteredSession): Set<string> {
    return new Set(this.deps.sessions().flatMap(other => other.agentId === s.agentId ? [] : keysOf(other)))
  }

  /** The engine's part, kept when another harness here has this conversation: erasing it would take that harness's
   *  conversation too. The delete still takes this harness out of Harness (#4901: refusing it left it there for good). */
  private shared(s: RegisteredSession): History | null {
    return s.sessionId && this.sharedKeys(s).has(s.sessionId) ? { bytes: 0, kept: keptReason(s, 'shared') } : null
  }

  /** The engine's review of its conversation. A proof it cannot make keeps that conversation instead of refusing the
   *  delete, which takes the harness out of Harness all the same (Ken, 2026-12-08, #4901). */
  private async engineHistory(s: RegisteredSession): Promise<History> {
    try { return await (this.deps.inspect ?? inspectNativeHistory)(s) }
    catch (error) { return this.keptInstead(s, errorKind(error)) }
  }

  /** The engine's part, kept untouched for the rest of this delete: a proof of it failed, or its record changed
   *  (`kind`: the failure's kind, or `changed`). */
  private keptInstead(s: RegisteredSession, kind: string): History {
    console.warn(`[purge] ${s.engine} conversation kept · ${kind}`)
    return { bytes: 0, kept: keptReason(s, 'unverified', engineKeepsTranscriptFile(s.engine) ? s.transcriptPath ?? undefined : undefined) }
  }

  /** [history] while [proof], by default its own, still holds; otherwise kept. A passing failure (an EIO, the
   *  engine-homes catalog rewritten) keeps it too: a doubtful proof never erases, and nothing is held for a retry
   *  (PM, 2026-12-08). */
  private proven(s: RegisteredSession, history: History, proof: () => void = () => history.verify?.()): History {
    try { proof(); return history } catch (error) { return this.keptInstead(s, errorKind(error)) }
  }

  async request(request: PurgeRequest): Promise<Record<string, unknown>> {
    let stopped = false, worktreeDeleted = false, sessionDeleted = false
    let reviewedId: string | undefined, retainReview = false, historyErased = false
    const sessionData = request.choices ? request.choices.sessionData === true : true
    const worktreeData = request.choices?.worktreeData === true
    try {
      if (this.busy(request.agentId)) return { error: 'DELETE_IN_PROGRESS', detail: 'This harness is already being deleted.' }
      const now = this.deps.now?.() ?? Date.now()
      for (const [id, review] of this.reviews) if (review.expires <= now) this.reviews.delete(id)
      const current = this.current(request)
      if (request.mode === 'inspect') {
        if (this.reviews.size >= 64) return fail('There are too many unexpired deletion reviews. Wait for one to finish or expire before reviewing another.')
        const signature = identity(current)
        // The engine's review never refuses (engineHistory, shared): only Harness's own part can make session data unavailable.
        let history: History | null = this.shared(current) ?? await this.engineHistory(current), checkpointFiles: File[] = [], historyReason = ''
        try {
          checkpointFiles = checkpointsOf(current, this.deps.checkpoints).map(file)
        } catch (error) {
          if (!request.includeWorktree) throw error
          history = null
          historyReason = error instanceof Error ? error.message : 'Session data could not be verified.'
        }
        let worktree: WorktreeReview | undefined, worktreeReason = ''
        if (request.includeWorktree) {
          try { worktree = await this.review(current) }
          catch (error) { worktreeReason = error instanceof Error ? error.message : 'The worktree could not be verified.' }
        }
        if (identity(this.current(request), !!current.processIdentity) !== signature) return fail('The harness changed while checking its data. Try again.')
        const sessionBytes = history?.bytes == null ? null : history.bytes + checkpointFiles.reduce((n, f) => n + f.bytes, 0)
        const paths = history ? [history.file?.path ?? history.missingFile ?? history.database, ...checkpointFiles.map(f => f.path)].filter(Boolean) : []
        const reviewId = randomUUID()
        if (this.reviews.size >= 64) return fail('There are too many unexpired deletion reviews. Wait for one to finish or expire before reviewing another.')
        this.reviews.set(reviewId, { session: { ...current }, signature, history, worktree, includesWorktree: request.includeWorktree === true, expires: now + 120_000 })
        return { reviewId, sessionBytes, sessionPaths: paths,
          sharedStore: !!history?.database, workspaceKept: true, workspacePath: current.cwd,
          ...(request.includeWorktree ? { choices: {
            sessionData: { available: history !== null, bytes: sessionBytes, paths, sharedStore: !!history?.database, reason: historyReason },
            worktreeData: { available: !!worktree, path: worktree?.path ?? current.cwd, bytes: worktree?.bytes ?? null,
              mainPath: worktree?.main, branch: worktree?.branch, dirty: worktree?.dirty ?? false, changes: worktree?.changes ?? [], reason: worktreeReason },
          } } : {}) }
      }
      const review = this.reviews.get(request.reviewId ?? '')
      const withProcess = !!review?.session.processIdentity
      if (!review || review.signature !== identity(current, withProcess)) return fail('The deletion review expired or changed. Review this harness again.')
      reviewedId = request.reviewId
      if (!sessionData && !worktreeData) return fail('Select session data, worktree data, or both.')
      if (sessionData && !review.history) return fail('Session data was not verified. Review this harness again.')
      if (worktreeData && (!review.includesWorktree || !review.worktree || request.path !== review.worktree.path)) {
        return fail('Only the reviewed worktree folder can be deleted. Review it again.')
      }
      if (worktreeData && review.worktree?.dirty && !request.discardChanges) return fail('Confirm discarding the listed uncommitted files before deleting this worktree.')
      // The engine's part of this delete, null when the person keeps the session data: the review's, proven again before
      // the stop, after the reservation and at the erase. A proof that fails, or a saved record that changed, keeps it
      // untouched for the rest of the delete, which still takes the harness out of Harness (Ken, 2026-12-08, #4901:
      // holding the delete until a proof came back left 102 Claude Code harnesses that could never be deleted).
      let engine = sessionData ? this.proven(current, review.history!) : null
      this.jobs.add(request.agentId)
      if (worktreeData) this.worktreeJobs.set(request.agentId, review.worktree!.path)
      try {
        // Before anything changes, as for a worktree alone (`worktreeRequest`).
        if (worktreeData) await this.unchanged(review.worktree!, current)
        if (this.deps.live(request.agentId)) {
          await this.deps.stop(request.agentId, { current: () => {
            const live = this.deps.live(request.agentId)
            return !!live && identity(live, withProcess) === review.signature
          }, ...await this.unstartedChat(this.deps.live(request.agentId)) }).catch((error: unknown) => {
            // A launch still under way is stopped as a close stops it; one whose engine cannot be read yet is not.
            if (review.session.launch?.state === 'starting' && this.deps.live(request.agentId)
              // AgentStopError by its code: the monitor's process imports this module, not the stop service.
              && (error instanceof IdentityReadUnavailable || (error as { code?: unknown } | null)?.code === 'STOP_UNCONFIRMED')) fail(STILL_STARTING)
            throw error
          })
        }
        if (this.deps.live(request.agentId)) return fail('The harness did not stop. No session data was deleted.')
        stopped = true
        const saved = this.current(request)
        const savedIdentity = identity(saved)
        if (engine && (conversation(saved) !== conversation(review.session) || saved.transcriptPath !== review.session.transcriptPath)) {
          engine = this.keptInstead(saved, 'changed')
        }
        // Stop has saved its final archive. Reserve it while asynchronous native DB deletion runs.
        const reservation = this.deps.stopped.beginResume(request.agentId)
        if (!reservation) return fail('Another operation is using this saved harness. Nothing was deleted.')
        try {
          const files = sessionData ? checkpointsOf(saved, this.deps.checkpoints).map(file) : []
          if (engine) engine = this.proven(saved, engine)
          if (sessionData) await this.deps.eraseFirst?.(saved)
          if (worktreeData) {
            let removedWorkspace: (() => void) | undefined
            try { removedWorkspace = engine?.prepareWorkspaceRemoval?.(review.worktree!) }
            catch (error) { engine = this.keptInstead(saved, errorKind(error)) }
            await this.remove(review.worktree!, saved, request.discardChanges === true)
            worktreeDeleted = true
            if (engine && removedWorkspace) engine = this.proven(saved, engine, removedWorkspace)
          }
          let freedBytes = 0
          if (engine) {
            if (identity(this.current(request)) !== savedIdentity) engine = this.keptInstead(saved, 'changed')
            // Asked again right before the erase, the first step that touches the engine's part: another harness may
            // have taken the conversation since the review, during the stop or the worktree's removal.
            engine = this.shared(saved) ?? engine
            // A throw from the unlink or the store's transaction changes nothing: the conversation stays as it is.
            try { freedBytes = await (this.deps.erase ?? eraseNativeHistory)(engine) }
            catch (error) { engine = this.keptInstead(saved, errorKind(error)) }
            historyErased = true
            for (const target of files) {
              const current = file(target.path)
              if (current.dev !== target.dev || current.ino !== target.ino) return fail('Saved session data changed. Some data may already have been deleted; refresh to check.')
              unlinkSync(target.path); freedBytes += current.bytes
            }
            await this.deps.eraseRecords?.(saved).catch((error: unknown) => {
              // A receipt's error is its code; the person reads what was not erased, and what to do.
              if (!(error instanceof AgentCreationReceiptError)) throw error
              fail(`Harness could not erase this harness's saved launch request.${error.detail ? ` ${error.detail}` : ''} Try deleting it again.`)
            })
            // Read last, so a harness that took one of its conversations meanwhile keeps that one's records.
            const others = this.sharedKeys(saved)
            await this.deps.deleted(saved, keysOf(saved).filter(key => key && !others.has(key)))
            this.deps.stopped.remove(request.agentId)
            sessionDeleted = true
          }
          return { deleted: true, sessionDeleted, worktreeDeleted, freedBytes,
            sharedStore: !!engine?.database, workspaceKept: !worktreeDeleted, historyKept: !sessionData, branchKept: true,
            ...(sessionDeleted && engine?.kept ? { kept: [engine.kept] } : {}) }
        } finally { this.deps.stopped.finishResume(request.agentId, reservation) }
      } finally { this.jobs.delete(request.agentId); this.worktreeJobs.delete(request.agentId) }
    } catch (error) {
      if (error instanceof IdentityReadUnavailable && !historyErased) {
        retainReview = true
        return { error: 'IDENTITY_UNAVAILABLE', retryable: true, stopped, worktreeDeleted, sessionDeleted, detail: error.message }
      }
      return { error: 'DELETE_REFUSED', stopped, worktreeDeleted, sessionDeleted,
        detail: (error instanceof Error ? error.message : 'Could not delete this harness.')
          + (worktreeDeleted ? ' The worktree was deleted.' : '')
          + (sessionDeleted ? ' Session data was deleted.' : worktreeDeleted && sessionData ? ' Session data deletion did not finish.' : '')
          + (stopped ? ' The harness is stopped; refresh before trying again.' : '') }
    } finally { if (reviewedId && !retainReview) this.reviews.delete(reviewedId) }
  }
}
