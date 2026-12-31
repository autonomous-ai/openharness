/**
 * Which engines this machine has, asked before a create rather than discovered by one failing: the New dialog, a
 * contributed computer's readiness. Answered here, on the machine in question, because a Mac and the
 * Docker rig routinely hold different engines, and a list worked out anywhere else is wrong for exactly the remote
 * case this request exists to serve.
 *
 * A service, in the edge host: a full probe starts up to sixteen interactive login shells, four at once, and reads
 * each engine's sign-in (lib/engineProbe.ts). The core's process started those shells itself, from the socket's
 * request switch, until the audit of 2026-11-12. Nothing here needs the core: the answer is this machine's own.
 */
import { isNoAnswer } from '../accounts/answered.js'
import { isLinkedAccount, readAccountFolder } from '../accounts/store.js'
import { ENGINE_PROBE_REQUESTS, type CoreApi, type ServiceRequests } from '../core/api.js'
import { ENGINES, type AgentEngine } from '../engines/types.js'
import { engineInstallLine, engineInstallRecipe } from '../lib/engineInstall.js'
import { supportsFirstPrompt } from '../lib/engineLaunch.js'
import { probeEngines } from '../lib/engineProbe.js'
import { readShellForSignIn } from '../lib/enginePath.js'
import { EngineSignIns, SHELL_NOT_READ, type SignInEnd, type SignInEngine } from '../lib/engineSignIn.js'
import { loginShellAnswers } from '../lib/loginShellEnv.js'

export { ENGINE_PROBE_REQUESTS }

export interface EngineProbeDeps {
  /** Swapped in tests for one that starts no shell. */
  probe?: typeof probeEngines
  /** Swapped in tests for one that starts no login. [ended] is told how each sign-in ended. */
  signIns?: (ended: (engine: SignInEngine, end: SignInEnd) => void) => Pick<EngineSignIns, 'read'> & Partial<Pick<EngineSignIns, 'endOf'>>
}

const NOT_ANSWERING = { error: 'NOT_ANSWERING', detail: "That account's folder doesn't answer. Try again." }

/** The line Desktop shows before installing an engine here. */
const installRecipeLine = (engine: AgentEngine): string | undefined => {
  const recipe = engineInstallRecipe(engine)
  return recipe && engineInstallLine(recipe)
}

/** What a request for an account's sign-in does besides reading how it stands. */
const READS_ONLY = ['start', 'callback', 'code', 'device', 'cancel', 'firstRun', 'folder'] as const
/** Accounts whose folder is kept: as many as the sign-ins keep how they ended (lib/engineSignIn.ts STOOD_MAX). */
const FOUND_MAX = 128

export function startEngineProbe(core: CoreApi, deps: EngineProbeDeps = {}): ServiceRequests {
  const probe = deps.probe ?? probeEngines
  const signIns = (deps.signIns ?? ((ended) => new EngineSignIns(undefined, undefined, undefined, undefined, undefined, undefined, undefined, ended)))(
    // An account's sign-in and System default's alike, by name alone (#5944).
    (engine, end) => { core.count?.(`account_sign_in_${engine}_${end}`) })
  // A sign-in read's `codex login status` that Harness ended past its bound (lib/engineAccount.ts, #5995), by name alone.
  const statusEndedByHarness = (): void => { core.count?.('account_status_codex_ended_by_harness') }
  /** The last look for an account's folder, or for the engine of a sign-in to System default. One at a time, so that a
   *  cancel never passes its start, which would then start a login that nobody is at. */
  let looked: Promise<unknown> = Promise.resolve()
  /** The sign-ins to System default the shell was read for, the newest alone: the first request of an id begins it, and two
   *  phones' requests may come in turns. */
  const begun = new Set<string>()
  /** The folder each account was last found in, so that how its sign-in ended is read after the folder was taken away, as
   *  one signed in as an account already added is (#5899). Its newest ones alone. */
  const foundIn = new Map<string, { engine: SignInEngine; home: string }>()
  return {
    engines_probe: async (payload, asker) => {
      // `engines` narrows the probe to what the caller is showing; an absent or malformed list means "all of them",
      // so an older app that sends nothing still gets a usable answer.
      const asked = Array.isArray(payload.engines)
        ? payload.engines.filter((id): id is AgentEngine => typeof id === 'string' && (ENGINES as readonly string[]).includes(id))
        : []
      // A guest starts agents on its own sign-in, so it needs only which engines are installed: the owner's
      // sign-in and last use are never read for it (#4259, from #4216's security review).
      const availability = await probe(asked.length > 0 ? asked : undefined, { accounts: asker.guest === undefined, statusEndedByHarness })
      return {
        engines: availability.map((entry) => ({
          engine: entry.engine,
          installed: entry.installed,
          command: entry.command,
          installable: entry.installable,
          installCommand: (entry.installable && installRecipeLine(entry.engine)) || null,
          // Installed but unable to run here (OpenClaw on a Node it cannot use): New shows it and blocks Start.
          ...(entry.unavailable ? { unavailable: entry.unavailable } : {}),
          ...(entry.signedIn !== undefined ? { signedIn: entry.signedIn, lastUsedAt: entry.lastUsedAt ?? null } : {}),
          // Static per-CLI-version capability, not a probe result: its mere presence is what lets an older CLI
          // (which never sends the field) keep reading as "unknown" rather than "no", per the desktop app's
          // `EngineAvailability.fromJson`.
          ...(entry.engine === 'codex' ? { supportsCodexHome: true } : {}),
          // Static too, and this machine's own: whether `harness new` here can hand the engine a first prompt
          // (engineLaunch.ts FIRST_PROMPT_ARGS), so a caller on another version reads it from the machine that
          // will start the agent (#1788).
          firstPrompt: supportsFirstPrompt(entry.engine),
          // Static too: a pane whose engine is still downloading beside Desktop Harness's setup waits for that
          // download (engineLaunch.ts `harness_wait_download`) rather than installing it again, so the desktop
          // may open the pane before the download ends.
          waitsForDownload: true,
        })),
      }
    },
    // Claude Code or Codex signed in from the phone's Chat UI (lib/engineSignIn.ts): the engine's own login, on this
    // computer's owner's account. Only the owner: a guest's harness runs on the guest's own sign-in.
    engine_sign_in: async (payload, asker) => {
      if (!asker.owner) return { error: 'OWNER_REQUIRED' }
      const { account: id } = payload
      if (id === undefined) {
        await (looked = looked.then(async () => {
          const { operationId: asked } = payload
          if (payload.cancel === true || typeof asked !== 'string' || begun.has(asked)) return
          begun.add(asked)
          if (begun.size > FOUND_MAX) begun.delete(begun.keys().next().value!)
          await readShellForSignIn()
        }))
        const answer = await signIns.read(payload)
        // Tried again, by the same id too, the shell is asked again.
        if (answer === SHELL_NOT_READ) begun.delete(payload.operationId as string)
        return answer
      }
      // The accounts are the person's own: not for who this computer is shared with, its `owner` too (core/api.ts `Asker`).
      if (!asker.local && asker.accountOwner !== true) return { error: 'OWNER_REQUIRED' }
      // An added account, whose folder is asked for at each request: one removed meanwhile is signed in no further.
      const look = looked.then(async () => {
        if (typeof id !== 'string') return null
        // A linked folder may be System default's own, by what the shell alone sets: a login there takes the place of the
        // person's. One Harness made never is.
        if (payload.start === true && isLinkedAccount(core.dataDir, id) && !await loginShellAnswers()) return SHELL_NOT_READ
        // Before the folder, which may be removed in the 5 s the shell can take.
        if (payload.start === true) await readShellForSignIn()
        return readAccountFolder(core.dataDir, id)
      }).catch((error) => { if (isNoAnswer(error)) return NOT_ANSWERING; throw error })
      looked = look.catch(() => {})
      const account = await look
      if (!account) {
        // Gone: only how a sign-in into it ended is read, and nothing else is done in it.
        const was = typeof id === 'string' ? foundIn.get(id) : undefined
        const reads = typeof payload.operationId === 'string' && READS_ONLY.every((field) => payload[field] === undefined)
        return (was && reads && signIns.endOf?.(payload.operationId as string, was.engine, was.home)) || { error: 'ACCOUNT_NOT_FOUND' }
      }
      if ('error' in account) return account
      foundIn.delete(id as string)
      foundIn.set(id as string, { engine: account.engine, home: account.home })
      if (foundIn.size > FOUND_MAX) foundIn.delete(foundIn.keys().next().value!)
      return signIns.read(payload, account)
    },
  }
}
