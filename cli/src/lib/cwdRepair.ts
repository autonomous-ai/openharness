/**
 * Put rows back in the folder their transcript belongs to, for an engine that keeps transcripts by the folder
 * they began in (Claude Code: `projectFolder` in its discovery contract, engines/discoveries.ts).
 *
 * Until `register` stopped taking the hook's cwd on every prompt (registry.ts), a Claude row's `cwd`
 * followed the session's shell into whatever subfolder, sibling repo or temp dir the agent last
 * `cd`'d — and a resume, restore or restart then `cd`'d there too. The rows written in that time are
 * still on disk, in the live registry and in the stopped-agents archive, and a daemon that comes up on
 * the corrected code would still relaunch them in the wrong place. So it puts them right first, before
 * `restoreAgents` recreates a single pane.
 *
 * The proof is the transcript's own location (engines/kit/projectFolder.ts): a row whose cwd does not round-trip to
 * the project directory its transcript lives in is moved to the folder the transcript names. A row whose
 * transcript names no such folder (renamed since; a bridge file with no cwd line) is left alone and said
 * so, once per boot. Cheap and idempotent — only mismatching rows read a transcript, and a repaired row
 * matches next time — so it runs on every start rather than behind a version marker the daemon does not
 * keep.
 *
 * A folder is asked whether it is there before anything resolves it, all at once (lib/folderCheck.ts): on Windows a
 * `realpathSync` of a folder on a computer that does not answer holds the core's start for about 43 s. A row is moved
 * only from a folder that answers, or one whose stat failed with ENOENT: any other error (UNKNOWN on a local drive,
 * EACCES, EPERM), a file, or a computer that does not answer proves nothing, and the row stays until a start that does.
 */
import { basename, dirname } from 'node:path'
import type { RegisteredSession } from './registry.js'
import { transcriptProject } from '../engines/discoveries.js'
import { folders, type FolderFinding } from './folderCheck.js'

export interface CwdRepairDeps {
  registry: {
    list(): RegisteredSession[]
    byAgent(agentId: string): RegisteredSession | undefined
    setCwd(agentId: string, cwd: string): boolean
    transaction<T>(apply: () => T | Promise<T>): Promise<T>
  }
  stoppedAgents: {
    list(): RegisteredSession[]
    patch(agentId: string, patch: { cwd: string }): boolean
  }
  log: (message: string) => void
  checkFolder?: (path: string) => Promise<FolderFinding>
}

export interface CwdRepairSummary { registry: number; archived: number }

/** Whether a folder's answer can move its row: one that answers, or one whose stat failed with ENOENT. A folder that was
 *  not asked (undefined) never can. */
const proves = (answer: FolderFinding | undefined): boolean => answer === 'folder' || answer === 'gone'

/** Whether the repair needs to know if a row's folder is there: its folder's name is not its transcript's project
 *  folder, or it is a transcript-less fork that may move with its source. */
function asks(row: RegisteredSession): boolean {
  const project = transcriptProject(row.engine)
  if (!project || !row.cwd) return false
  if (!row.transcriptPath) return Boolean(row.forkedFrom?.agentId)
  return project.isProjectTranscript(row.transcriptPath) && project.directoryOf(row.cwd) !== basename(dirname(row.transcriptPath))
}

/** The folder a row should be in, or null when the row is fine or nothing can prove otherwise. A folder not in
 *  [answers] (a row whose folder changed, or that came, after they were asked) is left as is until a start asks it:
 *  resolved unasked, it is a call on a computer that may not answer. With no [answers], every folder answers. */
export function repairedCwd(row: RegisteredSession, log: (message: string) => void, answers?: ReadonlyMap<string, FolderFinding>): string | null {
  const project = transcriptProject(row.engine)
  if (!project || !row.cwd || !row.transcriptPath || !project.isProjectTranscript(row.transcriptPath)) return null
  if (project.directoryOf(row.cwd) === basename(dirname(row.transcriptPath))) return null
  const answer = answers ? answers.get(row.cwd) ?? 'not-answering' : 'folder'
  // Nothing tells its folder from a link to the transcript's: never moved on a guess.
  if (!proves(answer)) return null
  // Only a folder that answers is resolved: a gone one is moved, as its failed `realpathSync` was. One that answers and
  // cannot be resolved but for ENOENT may be the transcript's, through a link: not moved either.
  if (answer === 'folder' && project.belongs(row.cwd, row.transcriptPath) !== false) return null
  const folder = project.cwdOf(row.transcriptPath)
  if (!folder) {
    log(`[repair] ${row.agentId.slice(0, 8)} cwd is not its transcript's project folder, and the transcript names no matching folder — left as is`)
    return null
  }
  return folder === row.cwd ? null : folder
}

export async function repairProjectCwds(deps: CwdRepairDeps): Promise<CwdRepairSummary> {
  const summary: CwdRepairSummary = { registry: 0, archived: 0 }
  const check = deps.checkFolder ?? ((path: string) => folders.checkGone(path))
  const asked = new Set([...deps.registry.list(), ...deps.stoppedAgents.list()].filter(asks).map((row) => row.cwd!))
  const answers = new Map(await Promise.all([...asked].map(async (folder) => [folder, await check(folder)] as const)))
  // Folders proved so far, by agent: what a transcript-less fork (its history lives in the source's
  // file, not one of its own) inherits from the row it was forked from.
  const proved = new Map<string, string>()
  const forks: RegisteredSession[] = []
  const inherit = (row: RegisteredSession): string | null => {
    const source = row.forkedFrom?.agentId
    if (!source || row.transcriptPath || !transcriptProject(row.engine) || !row.cwd) return null
    // Its own folder may be where it belongs: it follows only from one that answers or is gone, as a drifted row moves.
    if (!proves(answers.get(row.cwd))) return null
    const folder = proved.get(source)
    return folder && folder !== row.cwd ? folder : null
  }

  await deps.registry.transaction(() => {
    for (const row of deps.registry.list()) {
      const folder = repairedCwd(row, deps.log, answers)
      if (!folder) { if (row.forkedFrom && !row.transcriptPath) forks.push(row); continue }
      if (deps.registry.setCwd(row.agentId, folder)) {
        summary.registry++
        proved.set(row.agentId, folder)
        deps.log(`[repair] ${row.agentId.slice(0, 8)} cwd repaired (transcript project folder)`)
      }
    }
  })
  for (const row of deps.stoppedAgents.list()) {
    const folder = repairedCwd(row, deps.log, answers)
    if (!folder) { if (row.forkedFrom && !row.transcriptPath) forks.push(row); continue }
    if (deps.stoppedAgents.patch(row.agentId, { cwd: folder })) {
      summary.archived++
      proved.set(row.agentId, folder)
      deps.log(`[repair] ${row.agentId.slice(0, 8)} (saved) cwd repaired (transcript project folder)`)
    }
  }
  // Forks last, once every source that could be proved has been: a fork only moves with its source.
  for (const row of forks) {
    const folder = inherit(row)
    if (!folder) continue
    const live = deps.registry.byAgent(row.agentId)
    const done = live ? deps.registry.setCwd(row.agentId, folder) : deps.stoppedAgents.patch(row.agentId, { cwd: folder })
    if (!done) continue
    if (live) summary.registry++; else summary.archived++
    deps.log(`[repair] ${row.agentId.slice(0, 8)}${live ? '' : ' (saved)'} cwd repaired (forked from ${row.forkedFrom!.agentId.slice(0, 8)})`)
  }
  return summary
}
