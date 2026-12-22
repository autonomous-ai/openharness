/**
 * The lists of the folders linked by hand, `claude-profiles.json` and `codex-profiles.json`: their one writer (#5896). A
 * link reads its list, looks at the folder and writes the list whole (lib/claudeProfiles.ts, lib/codexProfiles.ts), so two
 * at once would lose one of them: every link and unlink here, of either list, waits its turn on one chain, its look
 * included. No other process writes them. The models service did, which is no longer maintained; the requests it answered
 * for them keep their names, payloads and answers here, for the Desktops and phones out there.
 *
 * Paths and account names are this computer's owner's: a guest is refused, as the models service refused one.
 */
import { join } from 'node:path'
import type { ServiceRequest, ServiceRequests } from '../core/api.js'
import { accountHome } from '../lib/accountHome.js'
import { profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile, listClaudeProfiles, unlinkClaudeProfile } from '../lib/claudeProfiles.js'
import { linkCodexProfile, listCodexProfiles, realFolder, unlinkCodexProfile } from '../lib/codexProfiles.js'
import { internalOnThrow } from '../services/requestErrors.js'
import type { AccountEngine } from './types.js'

/** What reads and writes the lists, as lib/ has them. */
export interface ProfileListFunctions {
  linkClaude: typeof linkClaudeProfile
  unlinkClaude: typeof unlinkClaudeProfile
  listClaude: typeof listClaudeProfiles
  linkCodex: typeof linkCodexProfile
  unlinkCodex: typeof unlinkCodexProfile
  listCodex: typeof listCodexProfiles
}

export interface ProfileLists {
  /** [path] on [engine]'s list. `path`: as it is listed now. Rejects when the list can't be read or written. */
  link(engine: AccountEngine, path: string): Promise<{ path: string } | { error: 'INVALID_PATH' | 'NOT_FOUND' }>
  /** [path] off [engine]'s list, by the text it is listed as. One that isn't on it is off already. */
  unlink(engine: AccountEngine, path: string): Promise<void>
  /** The apps' requests for the lists. */
  requests: ServiceRequests
}

const LIB: ProfileListFunctions = {
  linkClaude: linkClaudeProfile, unlinkClaude: unlinkClaudeProfile, listClaude: listClaudeProfiles,
  linkCodex: linkCodexProfile, unlinkCodex: unlinkCodexProfile, listCodex: listCodexProfiles,
}

/** [lib]: lib/'s own, but those a test gives. */
export function createProfileLists({ machineId, lib: given = {} }: { machineId: () => string; lib?: Partial<ProfileListFunctions> }): ProfileLists {
  const lib = { ...LIB, ...given }
  let last: Promise<unknown> = Promise.resolve()
  /** One change of a list at a time: each reads what the one before it wrote. */
  function inTurn<T>(change: () => Promise<T>): Promise<T> {
    const done = last.then(change)
    last = done.catch(() => {})
    return done
  }
  const linkClaude = (path: string) => inTurn(() => lib.linkClaude(path, machineId()))
  const linkCodex = (path: string) => inTurn(() => lib.linkCodex(path))
  async function unlink(engine: AccountEngine, path: string): Promise<void> {
    await inTurn(() => engine === 'claude' ? lib.unlinkClaude(path) : lib.unlinkCodex(path))
  }

  /** Each answered as the socket answered it before the models service did: a throw is INTERNAL (services/requestErrors.ts). */
  const owned = (type: string, answer: ServiceRequest): ServiceRequests => ({
    [type]: internalOnThrow(type, (payload, asker) => asker.owner ? answer(payload, asker) : { error: 'OWNER_REQUIRED' }),
  })
  const unlinked = (engine: AccountEngine): ServiceRequest => async ({ path }) => {
    if (typeof path !== 'string' || !path) return { error: 'INVALID_PATH' }
    await unlink(engine, path)
    return { ok: true }
  }

  return {
    async link(engine, path) {
      if (engine === 'codex') {
        const linked = await linkCodex(path)
        return 'error' in linked ? linked : { path: linked.path }
      }
      const linked = await linkClaude(path)
      return 'error' in linked ? linked : { path: linked.profile.path }
    },
    unlink,
    requests: {
      // CLAUDE_CONFIG_DIR folders, with their ids and labels.
      ...owned('claude_profiles_list', async ({ observedPaths }) => {
        try {
          return { profiles: await lib.listClaude(paths(observedPaths), { machineId: machineId() }) }
        } catch {
          return { error: 'CLAUDE_PROFILES_FAILED' }
        }
      }),
      ...owned('claude_profile_link', ({ path }) => linkClaude(typeof path === 'string' ? path : '')),
      ...owned('claude_profile_unlink', unlinked('claude')),
      // CODEX_HOME folders, each with its account's one id: the default's is shared with the machine report, and it is
      // marked, as Claude's is.
      ...owned('codex_profiles_list', async ({ observedPaths }) => {
        try {
          const { profiles } = await lib.listCodex(paths(observedPaths))
          const standard = await codexDefault(), machine = machineId()
          return { profiles: profiles.map((profile) => profile.path === standard
            ? { ...profile, id: profileId(machine, 'codex', 'default'), default: true }
            : { ...profile, id: profileId(machine, 'codex', profile.path) }) }
        } catch {
          return { error: 'CODEX_PROFILES_FAILED' }
        }
      }),
      ...owned('codex_profile_link', async ({ path }) => {
        const linked = await linkCodex(typeof path === 'string' ? path : '')
        return 'error' in linked ? { error: linked.error } : { profile: linked }
      }),
      ...owned('codex_profile_unlink', unlinked('codex')),
    },
  }
}

/** The folders the asker has seen this computer's agents in. */
const paths = (observed: unknown): string[] => Array.isArray(observed) ? observed.filter((path): path is string => typeof path === 'string') : []

/** Codex's own home, which needs no CODEX_HOME, by its real path as a listed one is named (lib/codexProfiles.ts realFolder):
 *  looked at without waiting on a disk that doesn't answer. Not looked at, it is named as it is set, and none is marked. */
async function codexDefault(): Promise<string> {
  const folder = process.env.CODEX_HOME || join(accountHome(), '.codex')
  const real = await realFolder(folder)
  return typeof real === 'string' ? real : folder
}
