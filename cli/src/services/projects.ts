/**
 * The project and folder readers: an agent's branch and pull request, a project's repository and preview,
 * a folder's subfolders for the New Agent browser, media from an agent's project, and the linked pull requests an agent's
 * work names (`harness show --work`). Each reads the disk or runs git, so it is answered when it settles, never in the
 * connection's line.
 * Moved out of the socket's switch as they were (docs/design/2026-10-06-core-boundary-next.md, step 4).
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Asker, CoreApi, ServiceRequests } from '../core/api.js'
import { createPullRequestsStatusReader } from '../lib/pullRequestsStatus.js'
import { listDir, listDrives } from '../lib/fsBrowse.js'
import { readGitProject } from '../lib/gitProject.js'
import { MediaPreviewError, readMediaPreviewChunk } from '../lib/mediaPreview.js'
import { projectPreview } from '../lib/projectPreview.js'
import { readSessionGitPullRequest, type ExpectedGitContext } from '../lib/sessionGitPullRequest.js'
import { detectScmProject } from '../scm/scmProjects.js'
import { internalOnThrow } from './requestErrors.js'

/** The requests the project readers answer for the apps, declared in core/api.ts for the core to route. */
export { PROJECTS_REQUESTS } from '../core/api.js'

/** A trusted collaborator may use terminals here, but must not borrow this computer's GitHub account, nor choose a folder
 *  outside the home. Only a process on this computer, or one of the owner's own computers and phones, may. */
const accountOwnerOnly = (asker: Asker): boolean => asker.owner && (asker.local || asker.accountOwner === true)

/** A try, never for main: the answers a real Windows computer gave to these same questions, where this home holds them. */
const recorded = (() => { try { return JSON.parse(readFileSync(join(homedir(), 'windows-answers.json'), 'utf8')) as Record<string, object> } catch { return null } })()
const said = (type: string, payload: Record<string, unknown>): object | null => {
  if (!recorded) return null
  const asked = payload.drives === true ? { drives: true } : typeof payload.path === 'string' && payload.path ? { path: payload.path } : type === 'fs_list_dir' ? {} : { path: '' }
  return recorded[JSON.stringify([type, asked])] ?? { error: 'NOT_FOUND' }
}

export function startProjects(core: CoreApi): ServiceRequests {
  /** The browsable home, widened by the folders agents are running in: a repository outside both is not
   *  somewhere this daemon runs git. */
  const knownRoots = (): string[] => core.agents.live().flatMap((agent) => agent.cwd ? [agent.cwd] : [])
  const readPullRequests = createPullRequestsStatusReader()
  return {
    git_pull_requests_status: internalOnThrow('git_pull_requests_status', (payload, asker) => {
      if (!accountOwnerOnly(asker)) return { error: 'OWNER_REQUIRED' }
      return readPullRequests(payload.urls)
    }),
    git_pull_request: internalOnThrow('git_pull_request', (payload) => {
      const id = payload.agentId
      const agent = typeof id === 'string' ? core.agents.resolve(id) : undefined
      if (!agent?.cwd) return { status: 'unavailable' }
      const requested = payload.context
      if (requested !== undefined && (!requested || typeof requested !== 'object'
        || typeof (requested as Record<string, unknown>).cwd !== 'string'
        || typeof (requested as Record<string, unknown>).branch !== 'string'
        || (requested as Record<string, unknown>).remote !== null && typeof (requested as Record<string, unknown>).remote !== 'string')) {
        return { status: 'unavailable' }
      }
      return readSessionGitPullRequest(agent, {
        usage: () => core.usage?.(agent) ?? Promise.resolve(null),
        expected: requested as ExpectedGitContext | undefined,
        history: payload.history === true, offset: typeof payload.offset === 'number' ? payload.offset : undefined,
      }).then((result) => result, () => ({ status: 'unavailable' }))
    }),

    git_project_info: internalOnThrow('git_project_info', (payload, asker) => {
      const had = said('git_project_info', payload); if (had) return had
      const path = typeof payload.path === 'string' ? payload.path : ''
      return readGitProject(path, { refresh: payload.refresh === true, knownRoots: knownRoots(), anywhere: accountOwnerOnly(asker) })
        .then((result) => result, () => ({ error: 'UNAVAILABLE' }))
    }),

    // The same probe through the SCM seam, answering `{kind, git?, error?}`. Beside `git_project_info`,
    // not in its place: an older client keeps asking the old question and gets the old answer. Same
    // fence and refresh as above.
    scm_project_info: internalOnThrow('scm_project_info', (payload, asker) => {
      const had = said('scm_project_info', payload); if (had) return had
      const path = typeof payload.path === 'string' ? payload.path : ''
      return detectScmProject(path, { refresh: payload.refresh === true, knownRoots: knownRoots(), anywhere: accountOwnerOnly(asker) })
        .then((result) => result, () => ({ kind: 'none', error: 'UNAVAILABLE' }))
    }),

    project_preview: internalOnThrow('project_preview', (payload, asker) => {
      const had = said('project_preview', payload); if (had) return had
      const path = typeof payload.path === 'string' ? payload.path : ''
      return projectPreview(path, knownRoots(), accountOwnerOnly(asker)).then((result) => result, () => ({ error: 'UNAVAILABLE' }))
    }),

    // One-level remote directory listing for the New Agent folder browser, or a Windows computer's drives.
    fs_list_dir: internalOnThrow('fs_list_dir', async (payload, asker) => {
      const had = accountOwnerOnly(asker) ? said('fs_list_dir', payload) : null; if (had) return { ...had }
      const anywhere = accountOwnerOnly(asker)
      const path = typeof payload.path === 'string' ? payload.path : ''
      const result = payload.drives !== true ? await listDir(path, anywhere) : anywhere ? await listDrives() : { error: 'FORBIDDEN' }
      if ('error' in result) return { error: result.error }
      return { ...result }
    }),

    // Media previews, in bounded binary chunks. The text mode this request also used to serve was read by
    // nothing — every client has always asked with `media: true` — so it is gone rather than carrying a
    // second, laxer file reader (lib/mediaPreview.ts).
    agent_read_file: internalOnThrow('agent_read_file', async (payload) => {
      const projectId = payload.agentId as string | undefined
      const path = payload.path as string | undefined
      if (!projectId || !path) return { error: 'MISSING_AGENT_OR_PATH' }
      if (payload.media !== true) return { error: 'UNSUPPORTED', detail: 'agent_read_file serves media previews only' }
      const s = core.agents.resolve(projectId)
      if (!s?.cwd) return { error: 'AGENT_NOT_FOUND' }
      try {
        return { ...await readMediaPreviewChunk(s.cwd, path, payload.offset, payload.revision) }
      } catch (error) {
        return { error: error instanceof MediaPreviewError ? error.message : 'MEDIA_READ_FAILED' }
      }
    }),
  }
}
