/**
 * Who each account folder is signed in as, as the engine itself says under that folder. Harness reads no login
 * (loginReads.spec.ts). The folder's own settings are read for one thing: whether they take the engine off its
 * subscription, yes or no. No value of theirs leaves here, and no email, organization or folder is in a log line.
 */
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { readCodexRateLimits, type CodexRateLimits } from '../lib/codexRateLimits.js'
import { CLAUDE_ENV, claudeStatus, codexSignedIn, type EngineStatusRun } from '../lib/engineAccount.js'
import { launchCodexHome, launchHomeOf } from '../lib/engineHomes.js'
import { errorKind } from '../lib/log.js'
import { accountKey } from '../lib/quotaReports.js'
import { launchEnv, see } from './store.js'
import type { Account, AccountEngine, Identity } from './types.js'

export interface IdentityDeps {
  /** The one bounded reader of JSON and TOML: a regular file's text without a BOM, or null when there is none. It rejects
   *  for a file over 8 MB and for one it can't read. */
  readText: (path: string) => Promise<string | null>
  /** Injected, as the three below, so a spec starts no engine and reads no real folder. */
  run?: EngineStatusRun
  codex?: (options: { codexHome?: string; fresh?: boolean }) => Promise<CodexRateLimits>
  /** The environment a session launches with: System default is the login there. */
  env?: () => Promise<NodeJS.ProcessEnv>
  now?: () => number
  /** Told of a Codex status run that Harness ended past its bound, to count (lib/engineAccount.ts). */
  statusEndedByHarness?: () => void
  /** Where the daemon runs: the keychain line is a Mac's alone. */
  platform?: NodeJS.Platform
}

/** How long an identity stands. */
const STANDS_MS = 60_000
/** How long an unknown stands: a minute, doubling with each one in a row, up to half an hour. Each ask starts the engine,
 *  Codex's up to twice, and an idle daemon asked an unplaceable sign-in again every 30 s all night (#5989). */
const UNKNOWN_MS = 60_000
const UNKNOWN_MAX_MS = 30 * 60_000

/** What a Codex folder's unknown sign-in says on a Mac while the last status run there is one Harness ended (#6006): one
 *  that waits on a keychain prompt nobody answered is what we have seen hang (lib/engineAccount.ts). The apps' refresh
 *  reads it again. On Linux and Windows no cause is known, and the apps say their own plain line. */
const KEYCHAIN_LINE = "Codex may be waiting for keychain access. Allow it, then refresh."

/** An identity as it stands. [line]: an unknown's line, asked each time it is shown (Unknown). */
interface Kept { identity: Identity; at: number; stands: number; line?: () => string | undefined }

interface Folder {
  kept?: Kept
  /** The unknowns in a row and the last one's why, which is logged only as it changes. */
  unknown?: { inRow: number; why: string }
  running?: Promise<Identity>
  /** What was asked afresh while one ran: it starts when that ends. */
  next?: Promise<Identity>
  /** Codex's status runs here, numbered as they start; the last of them that Harness ended, and the last that answered. A hung
   *  one is ended a minute after its unknown, so one started later may have answered by then (#6006). */
  runs?: number
  ended?: number
  answered?: number
}

/** Why a folder's identity is unknown: the log line's last words, so never the engine's or a file's own. [line]: what the
 *  apps say of it, where the daemon knows more than they do. It is asked as it is shown: Harness ends a hung run a minute
 *  after its unknown, while that unknown stands (#5989, #6006). */
class Unknown extends Error {
  constructor(readonly why: string, readonly line?: () => string | undefined) { super(why) }
}

/** What a sign-in is read by: the folder of an account, also one a start is still to remove. */
type Place = Pick<Account, 'engine' | 'home'>

export function createIdentities({
  readText, run, codex = readCodexRateLimits, now = Date.now, env = launchEnv, statusEndedByHarness, platform = process.platform,
}: IdentityDeps): { read(account: Place, fresh?: boolean): Promise<Identity> } {
  const folders = new Map<string, Folder>()
  /** The last ask of each engine, which the next one waits for: a fifth status command at once is refused
   *  (lib/engineAccount.ts), and a list of many accounts would show some as unknown. */
  const last: Record<AccountEngine, Promise<unknown>> = { claude: Promise.resolve(), codex: Promise.resolve() }

  async function ask(account: Place, fresh: boolean, place: Folder): Promise<Identity | Unknown> {
    try {
      // The variable is named for an added account alone. Claude Code keeps a login by it as well as by the folder, so
      // under it System default would be another login.
      const variable = account.engine === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
      const launch = { ...await env(), ...(account.home === null ? {} : { [variable]: account.home }) }
      // System default with no folder is an engine that hasn't run yet: it says itself that it is signed out.
      if (account.home !== null && !await see(account.home)) return { state: 'missing' }
      return await (account.engine === 'claude' ? claudeIdentity(account.home, launch) : codexIdentity(account.home, launch, fresh, place))
    } catch (error) {
      return error instanceof Unknown ? error : new Unknown(errorKind(error))
    }
  }

  async function claudeIdentity(home: string | null, launch: NodeJS.ProcessEnv): Promise<Identity> {
    if (namesAny(launch)) return { state: 'apiKey' }
    const folder = home ?? launchHomeOf({ variable: 'CLAUDE_CONFIG_DIR', otherwise: { folder: '.claude' } }, null, launch)
    if (await says(join(folder, 'settings.json'), JSON.parse, ({ env: own, apiKeyHelper }) => isSet(apiKeyHelper) || namesAny(own))) return { state: 'apiKey' }
    const status = await claudeStatus(launch, { run })
    if (!status) throw new Unknown('no answer')
    if (!status.loggedIn) return { state: 'out' }
    if (status.authMethod === 'api_key' || status.authMethod === 'oauth_token') return { state: 'apiKey' }
    if (status.authMethod !== 'claude.ai') throw new Unknown('sign-in method')
    // The quota is the stored login's organization's. With another one named beside it, whose it is can't be told.
    const organization = status.storedLoginOrganizationUuid ?? status.orgId
    if (!organization || (status.orgId && status.orgId !== organization)) throw new Unknown('organization')
    if (!status.email) throw new Unknown('email')
    return {
      state: 'in', key: accountKey('claude', `${status.email.toLowerCase()}:${organization}`),
      email: status.email, organization: status.orgName, plan: status.subscriptionType,
    }
  }

  async function codexIdentity(home: string | null, launch: NodeJS.ProcessEnv, fresh: boolean, place: Folder): Promise<Identity> {
    const folder = home ?? launchCodexHome(null, launch)
    // At the top alone: a profile's counts only for who starts Codex with that profile.
    if (await says(join(folder, 'config.toml'), parseToml, ({ model_provider: provider }) => isSet(provider) && provider !== 'openai')) return { state: 'apiKey' }
    const at = place.runs = (place.runs ?? 0) + 1
    const ended = (): void => {
      statusEndedByHarness?.()
      place.ended = Math.max(place.ended ?? 0, at)
    }
    const signedIn = await codexSignedIn(launch, { run, statusEndedByHarness: ended })
    if (signedIn === null) {
      throw new Unknown('no answer', () => platform === 'darwin' && (place.ended ?? 0) > (place.answered ?? 0) ? KEYCHAIN_LINE : undefined)
    }
    place.answered = Math.max(place.answered ?? 0, at)
    if (!signedIn) return { state: 'out' }
    // By the folder's path, as usage_read asks, so that both share one app-server and its answer.
    const read = await codex({ codexHome: folder, fresh })
    // Signed in, yet with no limits to give: a key, or a login that ran out. Codex says the same of both.
    if (!read.ok) throw new Unknown(read.reason)
    if (!read.account) throw new Unknown('account')
    return { state: 'in', key: accountKey('codex', read.account), email: null, organization: null, plan: null }
  }

  /** Whether the settings at [path] say so: yes or no alone. What the parser throws quotes the file, so only its kind does. */
  async function says(path: string, parse: (text: string) => unknown, isSo: (settings: Record<string, unknown>) => boolean): Promise<boolean> {
    try {
      const text = await readText(path)
      if (text === null) return false
      const settings = parse(text)
      if (!isRecord(settings)) throw new TypeError()
      return isSo(settings)
    } catch (error) {
      throw new Unknown(`settings ${errorKind(error)}`)
    }
  }

  function start(folder: Folder, account: Place, fresh: boolean): Promise<Identity> {
    const asked = last[account.engine].then(() => ask(account, fresh, folder))
    last[account.engine] = asked
    return folder.running = asked.then((answer) => {
      folder.running = undefined
      if (!(answer instanceof Unknown)) {
        folder.unknown = undefined
        // A folder that was gone is back at once.
        folder.kept = answer.state === 'missing' ? undefined : { identity: answer, at: now(), stands: STANDS_MS }
        return answer
      }
      if (folder.unknown?.why !== answer.why) console.log(`[accounts] ${account.engine} identity unknown · ${answer.why}`)
      const inRow = (folder.unknown?.inRow ?? 0) + 1
      folder.unknown = { inRow, why: answer.why }
      const stands = Math.min(UNKNOWN_MS * 2 ** (inRow - 1), UNKNOWN_MAX_MS)
      folder.kept = { identity: { state: 'unknown' }, at: now(), stands, line: answer.line }
      return shown(folder.kept)
    })
  }

  function shown({ identity, line }: Kept): Identity {
    const said = line?.()
    // Only an unknown has a line.
    return said ? { state: 'unknown', unknownLine: said } : identity
  }

  return {
    async read(account, fresh = false) {
      const key = `${account.engine}:${account.home ?? ''}`
      const folder = folders.get(key) ?? {}
      folders.set(key, folder)
      if (folder.next) return folder.next
      if (folder.running) {
        if (!fresh) return folder.running
        // That one may have looked before the sign-in or the setting this ask is about.
        return folder.next = folder.running.then(() => {
          folder.next = undefined
          return start(folder, account, true)
        })
      }
      const age = folder.kept ? now() - folder.kept.at : Infinity
      // Under 0, the clock was set back since.
      return !fresh && folder.kept && age >= 0 && age < folder.kept.stands ? shown(folder.kept) : start(folder, account, fresh)
    },
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** An empty value sets nothing. One that is no text does: the engine takes a 1 as "1". */
const isSet = (value: unknown): boolean => value !== undefined && value !== null && value !== ''
const namesAny = (env: unknown): boolean => isRecord(env) && CLAUDE_ENV.some((name) => isSet(env[name]))
