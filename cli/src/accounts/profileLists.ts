/**
 * The lists of the folders linked by hand, `claude-profiles.json` and `codex-profiles.json`: their one writer (#5896). A
 * link reads its list, looks at the folder and writes the list whole (lib/claudeProfiles.ts, lib/codexProfiles.ts), so two
 * at once would lose one of them: every link and unlink here, of either list, waits its turn on one chain, its look
 * included. No other process writes them. The models service did, which is no longer maintained; the requests it answered
 * for them keep their names, payloads and answers here, for the Desktops and phones out there.
 *
 * Paths and account names are this computer's person's, and a link or an unlink changes their accounts: each request is
 * theirs alone, at this computer or at another of theirs, as accounts_list and accounts_remove are. A guest, and another
 * account this computer is shared with, is refused. An unlink never takes an account's path: that one leaves its list only
 * by Remove or the start's walk (folders.ts), which sign it out or take Harness's links in it out first. An unlink is for a
 * folder linked by hand that is no account. A link by hand drops the folder's unfinished removal first: the person wants it.
 */
import { join } from 'node:path'
import type { Asker, ServiceRequest, ServiceRequests } from '../core/api.js'
import { accountHome } from '../lib/accountHome.js'
import { profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile, listClaudeProfiles, unlinkClaudeProfile } from '../lib/claudeProfiles.js'
import { MAX_LINKED } from '../lib/codexHomes.js'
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

/** How long a Codex list looks at its folders, one at a time, each of which may wait on a disk that doesn't answer: the
 *  core waits 30 s for a service's answer (core/serviceLinks.ts). */
const LIST_MS = 10_000

const LIB: ProfileListFunctions = {
  linkClaude: linkClaudeProfile, unlinkClaude: unlinkClaudeProfile, listClaude: listClaudeProfiles,
  linkCodex: linkCodexProfile, unlinkCodex: unlinkCodexProfile, listCodex: listCodexProfiles,
}

export interface ProfileListsDeps {
  /** Who may ask any of them: the accounts service's gate for the person's own (services/accounts.ts `ownAccount`). */
  own: (asker: Asker) => boolean
  /** Every path an account record of [engine] holds, made or the person's, in any state (store.ts `homes`). */
  accountHomes: (engine: AccountEngine) => ReadonlySet<string>
  /** Before a person's link of [path] is written: its folder's unfinished removal is dropped, and that is saved, or why the
   *  link is refused (folders.ts `dropRemoval`). Never asked for a folder Harness makes. */
  dropRemoval: (engine: AccountEngine, path: string) => Promise<{ error: 'INVALID_PATH' | 'NOT_FOUND' } | null>
  /** lib/'s own, but those a test gives. */
  lib?: Partial<ProfileListFunctions>
}

export function createProfileLists({ own, accountHomes, dropRemoval, lib: given = {} }: ProfileListsDeps): ProfileLists {
  const lib = { ...LIB, ...given }
  let last: Promise<unknown> = Promise.resolve()
  /** One change of a list at a time: each reads what the one before it wrote. */
  function inTurn<T>(change: () => Promise<T>): Promise<T> {
    const done = last.then(change)
    last = done.catch(() => {})
    return done
  }
  const linkClaude = (path: string) => inTurn(() => lib.linkClaude(path))
  const linkCodex = (path: string) => inTurn(() => lib.linkCodex(path))
  async function unlink(engine: AccountEngine, path: string): Promise<void> {
    await inTurn(() => engine === 'claude' ? lib.unlinkClaude(path) : lib.unlinkCodex(path))
  }

  /** Each answered as the socket answered it before the models service did: a throw is INTERNAL (services/requestErrors.ts). */
  const owned = (type: string, answer: ServiceRequest): ServiceRequests => ({
    [type]: internalOnThrow(type, (payload, asker) => own(asker) ? answer(payload, asker) : { error: 'OWNER_REQUIRED' }),
  })
  const unlinked = (engine: AccountEngine): ServiceRequests => owned(`${engine}_profile_unlink`, async ({ path }) => {
    if (typeof path !== 'string' || !path) return { error: 'INVALID_PATH' }
    if (accountHomes(engine).has(path)) return { error: 'ACCOUNT_FOLDER' }
    await unlink(engine, path)
    return { ok: true }
  })

  /** [link] of what the person asked for, once nothing is left of a removal of it. */
  async function byHand<T>(engine: AccountEngine, asked: unknown, link: (path: string) => Promise<T>): Promise<T | { error: string }> {
    const path = typeof asked === 'string' ? asked : ''
    return await dropRemoval(engine, path) ?? link(path)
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
          return { profiles: await lib.listClaude(paths(observedPaths)) }
        } catch {
          return { error: 'CLAUDE_PROFILES_FAILED' }
        }
      }),
      ...owned('claude_profile_link', ({ path }) => byHand('claude', path, linkClaude)),
      ...unlinked('claude'),
      // CODEX_HOME folders, each with its account's one id, as the accounts and the apps name it; the default is marked,
      // as Claude's is.
      ...owned('codex_profiles_list', async ({ observedPaths }) => {
        try {
          const { profiles } = await lib.listCodex(paths(observedPaths), undefined, Date.now() + LIST_MS)
          const standard = await codexDefault()
          return { profiles: profiles.map((profile) => profile.path === standard
            ? { ...profile, id: profileId('codex', 'default'), default: true }
            : { ...profile, id: profileId('codex', profile.path) }) }
        } catch {
          return { error: 'CODEX_PROFILES_FAILED' }
        }
      }),
      ...owned('codex_profile_link', async ({ path }) => {
        const linked = await byHand('codex', path, linkCodex)
        return 'error' in linked ? { error: linked.error } : { profile: linked }
      }),
      ...unlinked('codex'),
    },
  }
}

/** The folders the asker has seen this computer's agents in, as many as a list holds: the asker sends what it likes. */
const paths = (observed: unknown): string[] =>
  Array.isArray(observed) ? observed.slice(0, MAX_LINKED).filter((path): path is string => typeof path === 'string') : []

/** Codex's own home, which needs no CODEX_HOME, by its real path as a listed one is named (lib/codexProfiles.ts realFolder):
 *  looked at without waiting on a disk that doesn't answer. Not looked at, it is named as it is set, and none is marked.
 *  It repeats lib/codexProfiles.ts `defaultCodexHome`, whose look is synchronous, which files.guard.spec.ts forbids here. */
async function codexDefault(): Promise<string> {
  const folder = process.env.CODEX_HOME || join(accountHome(), '.codex')
  const real = await realFolder(folder)
  return typeof real === 'string' ? real : folder
}
