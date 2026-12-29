/**
 * Workspaces: everything about the folder an agent works in (docs/design/2026-10-03-harnessd.md, "Workspaces"), and the
 * git it takes, which the core runs none of (the audit of 2026-11-12): the folder a create asks git for (a clone, a
 * worktree, the folder itself on another branch: lib/gitProjectFolder.ts), a harness's worktree read and removed at a
 * purge (lib/worktreeDeletion.ts), and a worktree branch Harness made up named after its session. Nothing here removes
 * a worktree on its own: the timer sweep that did (#4166) removed clean, week-idle ones its person had chosen to keep,
 * gitignored files and all. Starts, renames and removals in one repository take turns (lib/gitProject.ts
 * `inRepositoryTurn`), all of them in this process.
 *
 * A service on the core boundary (step 13): it reads the core only through `CoreApi`, and the core
 * reaches it only through `ports.workspaces`.
 */
import { join } from 'node:path'
import type { Asker, CoreApi, CorePorts, ServiceRequests } from '../core/api.js'
import { cleanCloneStagings } from '../lib/cloneStaging.js'
import { cloneRun, gitFolderAnswer } from '../lib/gitProjectFolder.js'
import { parseGitHubRepository } from '../lib/githubRepository.js'
import { projectsRoot } from '../lib/projectFolder.js'
import { createProjectClones, type CloneRun } from '../lib/projectClones.js'
import { sid } from '../lib/log.js'
import { sessionDisplayTitle } from '../lib/registry.js'
import { worktreeAnswers } from '../lib/worktreeDeletion.js'
import { forgetScmProject, renameScmProject } from '../scm/scmProjects.js'
import { startWorkspaceFrames } from './workspaceFrames.js'

/** The longest address a clone's watch or cancel reads: the core's own parse holds a create's to less. */
const MAX_ADDRESS = 2048
const INVALID = { error: 'INVALID_REPOSITORY' }
const OWNER_REQUIRED = { error: 'OWNER_REQUIRED' }

/**
 * [clones] are for specs: the projects folder, the clone's runner and the startup cleanup. A repository's clone runs in
 * the clone registry (lib/projectClones.ts, #5664), which the apps follow and stop from the clone's pane, the machine's
 * owner only: what it clones is the owner's own start, with the owner's credentials.
 */
export function startWorkspaces(core: CoreApi, ports: CorePorts, clones: {
  root?: string
  run?: (job: Parameters<typeof cloneRun>[0], progress: Parameters<typeof cloneRun>[1]) => CloneRun
  clean?: (root: string) => Promise<unknown>
} = {}): ServiceRequests {
  const root = clones.root ?? projectsRoot()
  // A clone a crash left (its git still running, its staging on disk) is stopped and removed before any is admitted.
  const ready = (clones.clean ?? cleanCloneStagings)(root).then(() => {})
  const registry = createProjectClones({ run: clones.run ?? cloneRun, count: metric => core.count?.(metric), ready })
  /** The folder a pane's clone goes into, as the create's own is named; null for anything but one GitHub repository. */
  const destinationOf = (payload: Record<string, unknown>): string | null => {
    const url = payload.repositoryUrl
    const repository = typeof url === 'string' && url.length <= MAX_ADDRESS ? parseGitHubRepository(url) : null
    return repository ? join(root, repository.name) : null
  }
  const frames = startWorkspaceFrames(core)
  let stopped = false
  // A worktree branch Harness made up at Start takes its session's name once it has one
  // (lib/branchNaming.ts). Each agent is looked at once per daemon; the git reads are the cost.
  const branchNamed = new Set<string>()
  const nameSessionBranches = (): void => {
    if (stopped) return
    for (const session of core.agents.live()) {
      const title = sessionDisplayTitle(session)
      if (!title || !session.cwd || branchNamed.has(session.agentId)) continue
      branchNamed.add(session.agentId)
      const cwd = session.cwd
      void renameScmProject(cwd, title).then((renamed) => {
        // Its folder did not answer, so its branch was not looked at: a later pass asks again.
        if (renamed === undefined) branchNamed.delete(session.agentId)
        if (!renamed || stopped) return
        // Not the branch's name: it is made of the session's title, the person's words.
        console.log(`[worktrees] agent ${sid(session.agentId)} branch named after its title`)
        forgetScmProject(cwd)
        const current = core.agents.byAgent(session.agentId)
        if (current && current.cwd === cwd && current.sessionId === session.sessionId) { frames.refresh(current); core.agents.sync(current) }
      }).catch(() => {})
    }
  }
  ports.workspaces = {
    stop: () => { stopped = true; frames.stop(); branchNamed.clear(); void registry.stop() },
    nameBranches: nameSessionBranches,
    ready: () => true,
    prepareFolder: (project, options) => gitFolderAnswer(project, { ...options, clones: registry, root }),
    ...worktreeAnswers(),
  }
  return {
    project_clone_watch: (payload, asker: Asker, closed) => {
      if (!asker.owner) return OWNER_REQUIRED
      const destination = destinationOf(payload), after = payload.after
      if (!destination || (after !== undefined && !(Number.isSafeInteger(after) && (after as number) >= 0))) return INVALID
      return registry.watch(destination, after as number | undefined, asker, closed)
    },
    project_clone_cancel: (payload, asker: Asker) => {
      if (!asker.owner) return OWNER_REQUIRED
      const destination = destinationOf(payload)
      return destination ? registry.cancel(destination) : INVALID
    },
  }
}
