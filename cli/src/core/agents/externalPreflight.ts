/** Verify a resumable launch before asking an external terminal to quit. */
import { engineHooks } from '../../engines/hooks.js'
import { hooksHeldDetail } from '../../engines/kit/hooksHeldDetail.js'
import { buildEngineCommandArgv, refusePermissionFlagIfUnsupported } from '../../lib/engineLaunch.js'
import { checkFolder, checkFolderAgain } from '../../lib/folderCheck.js'
import { folderNotAnswering, workspaceMissing } from '../../lib/workspaceCheck.js'
import { windowsLaunchRefusal } from '../../lib/windows/launch.js'
import type { ExternalResumeDeps } from './externalResume.js'
import type { LaunchOverridesDeps } from '../../lib/launchOverrides.js'

export function createExternalPreflight(deps: {
  native?: LaunchOverridesDeps['native']
  blocksFolder(cwd: string): boolean | undefined
  hooksDisabled: boolean
  hookPort: number
  installOpencodePlugin(port: number): Promise<boolean>
}): ExternalResumeDeps['preflight'] {
  return async (row, session, owner = () => true, fresh = false) => {
    // Asked first: a synchronous call on a folder whose computer does not answer holds the core's thread for its timeout.
    // The retry loop's passes, every 2 s, from memory; the pass a person's adoption started with a call, as theirs.
    const notAnswering = await folderNotAnswering(session.cwd, fresh ? checkFolderAgain : checkFolder)
    if (notAnswering) return notAnswering
    const missing = workspaceMissing(session.cwd)
    if (missing) return missing
    if (deps.blocksFolder(session.cwd)) return { detail: 'Waiting for the workspace operation to finish.' }
    const changed = { detail: 'Waiting for the original external-resume request’s authority.' }
    if (!owner()) return changed
    const inspected = await deps.native?.(row.engine, row, { id: row.agentId, current: owner })
    if (!owner()) return changed
    if (inspected && !inspected.ok) return inspected
    const native = inspected?.ok ? inspected.launch : undefined
    const current = () => owner() && native?.current() !== false
    const refused = await refusePermissionFlagIfUnsupported(row.engine, row, undefined, native)
    if (!current()) return changed
    if (refused) return refused
    if (native && !await native.prepareHooks(deps.hooksDisabled ? 0 : deps.hookPort, owner)) return { detail: hooksHeldDetail(row.engine, 'Waiting to confirm the external conversation’s native hooks.') }
    if (!native && row.engine === 'opencode' && !deps.hooksDisabled && !await deps.installOpencodePlugin(deps.hookPort)) {
      return { detail: 'Waiting for OpenCode’s launch support to become available.' }
    }
    if (!native && row.codexHome && !deps.hooksDisabled && !await engineHooks.codex.installIn(deps.hookPort, row.codexHome)) {
      return { detail: hooksHeldDetail('codex', 'Waiting to confirm Codex’s hooks in the selected profile.') }
    }
    if (!current()) return changed
    // Windows refuses a batch-file engine whose arguments cmd.exe would read (lib/windows/launch.ts): held, saying why.
    try {
      buildEngineCommandArgv(row.engine, { ...(native ? { native } : {}), cwd: session.cwd, resumeSessionId: session.sessionId,
        bypassPermission: row.bypassPermission, permissionMode: row.permissionMode, extraArgs: session.launchArgs })
    } catch (error) { return { detail: windowsLaunchRefusal(error).detail } }
    return native ? { current } : null
  }
}
