/**
 * Whose conversations are System default's, so that an agent finds its own there after a switch (#5844, #5900), and whose
 * stay its own. Harness links an account's history only in a folder it made (setup.ts); nobody does in one the person
 * linked, so a switch there was refused every time with "Try again" (#6416).
 */
import { lstat, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { accountHome } from '../lib/accountHome.js'
import { answered, leadsTo } from './answered.js'
import { hasNoneOfItsOwn, onlyFound } from './codexHistory.js'
import { defaultFolders, launchEnv, type DefaultsDeps } from './store.js'
import type { Account } from './types.js'

type Place = Pick<Account, 'engine' | 'home' | 'made'>

/** Where each engine keeps the conversations a switch looks for, the first of them the one every account has. */
const CONVERSATIONS = { claude: ['projects'], codex: ['sessions', 'archived_sessions'] } as const

/** Whether [account]'s conversations stay its own however often a switch is tried again: [source] is System default's folder.
 *  In a folder Harness made, not what the switch's own setup mends first (claudeHistory.ts): one not there yet, and one that
 *  waits to move. A Codex account made is never so: its conversations wait. Rejects for a folder that does not answer. */
export async function keepsOwnHistory({ engine, home, made }: Place, source: string): Promise<boolean> {
  if (home === null || made && engine === 'codex') return false
  for (const name of CONVERSATIONS[engine]) {
    const own = join(home, name), shared = join(source, name)
    const there = await answered(home, () => lstat(own).catch(onlyFound))
    if (!there) {
      // Archived ones may not be there yet: Codex makes that folder with the first.
      if (!made && name === CONVERSATIONS[engine][0]) return true
    } else if (made && !there.isSymbolicLink()) {
      // A folder moves into System default's on the same disk alone, and a file never does.
      if (!there.isDirectory()) return true
      const its = await answered(source, () => stat(source).catch(onlyFound))
      if (its && its.dev !== there.dev) return true
    } else if (await endOf(own) !== await endOf(shared)) return true
  }
  return false
}

/** Where [path] leads, also while nothing is there: System default's own folder can be gone, and is made again. */
const endOf = async (path: string): Promise<string> => await answered(path, () => realpath(path).catch(onlyFound)) ?? leadsTo(path)

/** Whether an agent on [account] can't take its conversation anywhere else, as [keepsOwnHistory] with System default as it is now. */
export async function isHeldByHistory(account: Place, { home = accountHome(), env = launchEnv }: DefaultsDeps = {}): Promise<boolean> {
  return account.home !== null && keepsOwnHistory(account, defaultFolders(account.engine, home, await env())[0])
}

/** Those of [candidates] a new agent may start on, which has no conversation to take along: none that Harness made for Codex
 *  whose conversations still wait to move, as another agent there would keep them waiting. */
export async function startable<T extends { account: Place }>(candidates: readonly T[]): Promise<T[]> {
  const ready = await Promise.all(candidates.map(async ({ account: { engine, home, made } }) =>
    home === null || !made || engine !== 'codex' || await hasNoneOfItsOwn(home).catch(() => false)))
  return candidates.filter((_, index) => ready[index])
}

/** Those of [candidates] a switch may go to: of the [startable], none that keeps its own history, as the agent's conversation
 *  would not be there. One whose folder does not answer is none either. */
export async function switchable<T extends { account: Place }>(candidates: readonly T[], { home = accountHome(), env = launchEnv }: DefaultsDeps = {}): Promise<T[]> {
  const those = await startable(candidates)
  // Where System default is asks the shell, which nothing does with no account added.
  const launch = those.some(({ account }) => account.home !== null) ? await env().catch(() => null) : null
  const ready = await Promise.all(those.map(async ({ account }) => account.home === null
    || launch !== null && !await isHeldByHistory(account, { home, env: async () => launch }).catch(() => true)))
  return those.filter((_, index) => ready[index])
}
