/**
 * The person's Claude Code and Codex accounts: the folders each engine can be signed in under, who is signed in there, what
 * is left of each, and which one new agents start on. Its parts are in src/accounts/; this puts them together and answers
 * the apps, and the person's other computers (`accounts_sync`). It also writes the lists of the folders linked by hand, and
 * answers their requests (accounts/profileLists.ts).
 *
 * In the edge host, and on Windows in the core's process. So nothing here holds the thread, and a part that fails is a log
 * line by its kind: never an email, an organization, a name or a folder. With no account at its limit and none being
 * added (accounts/adding.ts) nothing runs on a timer, and with no account added nothing but the watch of each agent's
 * transcript (accounts/watch.ts).
 *
 * An agent that stops at its account's limit is offered the next account on its own row (`accountState`), by ids alone, as
 * a guest may see that row, and the same row says how its switch goes, but for one that went through (accounts/switcher.ts).
 * With the automatic setting on (`switch_accounts`, lib/agentSettings.ts) it takes that account by itself, and the other
 * agents on that account follow it (accounts/automatic.ts).
 */
import { createAdding } from '../accounts/adding.js'
import { moveStoppedToDefault, type Stays } from '../accounts/stoppedToDefault.js'
import { createAutomatic } from '../accounts/automatic.js'
import { readSwitchAccounts, writeSwitchAccounts as writeSetting } from '../accounts/setting.js'
import { env as config } from '../config/env.js'
import { savedDaemonPort } from '../lib/daemonRecord.js'
import { localCredentialHeaders } from '../lib/localCredential.js'
import { daemonFetch } from '../lib/localTransport.js'
import { createAskByLabel, stillOn } from '../accounts/askByLabel.js'
import { accountOf, createChoices, homeHeard, type Choice } from '../accounts/choices.js'
import { accountMachines, isLinked } from '../accounts/computers.js'
import { createCodexUpdate, type CodexUpdate } from '../accounts/codexUpdate.js'
import { codexUpdateHost } from '../accounts/codexUpdateHost.js'
import { createCodexUpdateSkip } from '../accounts/codexUpdateSkip.js'
import { createCoreDoor, type CoreDoor, type UsageAsked } from '../accounts/coreDoor.js'
import { createEvents } from '../accounts/events.js'
import { createExchange, type ExchangeDeps } from '../accounts/exchange.js'
import { readSettings, tailOf } from '../accounts/files.js'
import { createFolders, type FoldersDeps } from '../accounts/folders.js'
import { createIdentities } from '../accounts/identity.js'
import { createProfileLists } from '../accounts/profileLists.js'
import { agentsOn, createLabels, isOnOne } from '../accounts/labels.js'
import { blocked, newest, nextAccount, untilOf } from '../accounts/rules.js'
import { isName, nameOf } from '../accounts/shared.js'
import { endedInError, type FoundStop } from '../accounts/stops.js'
import { createAccountStore, isCount, launchEnv, readAccountKeys } from '../accounts/store.js'
import { isNoAnswer } from '../accounts/answered.js'
import { isHeldElsewhere } from '../accounts/holders.js'
import { backgroundOf, startedBy as startedByEngine } from '../accounts/background.js'
import { createSwitcher, inTime, type Background, type Started } from '../accounts/switcher.js'
import { createTurnWatch } from '../accounts/turns.js'
import type { Account, AccountEngine, AccountState, Cooldown, Heard, Identity, SharedAccount, Stop, SwitchEnd, SwitchWhy, UsageWindow } from '../accounts/types.js'
import { createStopWatch } from '../accounts/watch.js'
import { openDaemon, whereFor, type Daemon } from '../agentClient/daemon.js'
import type { AgentView, Asker, CoreApi, ServiceRequest, ServiceRequests } from '../core/api.js'
import { accountHome } from '../lib/accountHome.js'
import { onSignInOver, whetherAnothers } from '../lib/addingAccount.js'
import { errorKind } from '../lib/log.js'
import { loginShellAnswers } from '../lib/loginShellEnv.js'
import { tellLimits } from './devicesLimits.js'
import { internalOnThrow } from './requestErrors.js'

/** The requests the accounts service answers, declared in core/api.ts for the core to route. */
export { ACCOUNTS_REQUESTS } from '../core/api.js'

const ENGINES: readonly AccountEngine[] = ['claude', 'codex']
/** A list asks the other computers when they were asked longer ago than this, and waits for them this long. */
const ASKED_MS = 60_000
const ASK_WAIT_MS = 1_000
/** An agent's stop asks them when they were asked longer ago than this: a limit they told of since is here already. */
const ASKED_FOR_STOP_MS = 10 * 60_000
/** How long the core is waited for where a tool asks how an agent stands. Under the time such an answer has for all it reads
 *  (events.ts FRESH_MS), so that what is known is read in the rest of it. */
const CORE_WAIT_MS = 1_000
/** How long a stop waits for its agent's home (choices.ts `homeHeard`). Measured on a busy Mac, it came 6-7 s after the
 *  stop (#6093). Under the minute for which a message heard meanwhile ends that stop (choices.ts LATE_MS). */
const HOME_WAIT_MS = 30_000
/** How long a list waits for the engines: the core gives up on an answer after 30 s (core/serviceLinks.ts). */
const READ_WAIT_MS = 20_000
/** How long a new account's login waits, in all, for whose the others are that may have it: the person's sheet waits for it. An
 *  engine that doesn't answer is given up on after 5 s (lib/engineAccount.ts), one of its accounts after another. */
const OTHERS_WAIT_MS = 20_000
/** How long a tool's list does: an agent waits for it at its prompt. */
const LABELS_WAIT_MS = 5_000
/** When the dials are told again after they did not hear, twice as long each time, up to the longest. */
const TELL_AGAIN_MS = 1_000, TELL_AGAIN_MAX_MS = 30_000
const INVALID = { error: 'INVALID_REQUEST' }
/** How long a removal waits for its running agents' switches to System default, all of them. Past it, it stops, and the account
 *  stays: the core waits LONG_ANSWERS' 5 minutes for the whole removal (core/api.ts). */
const MOVES_MS = 2 * 60_000
/** How many of the running agents that can't go now a refusal names: each is a row with a Switch in the window. */
const HELD_MOST = 16

/** For this computer's person alone, at it or at another of theirs. `owner` is also true for who it is shared with. */
const ownAccount = (asker: Asker): boolean => asker.owner && (asker.local || asker.accountOwner === true)

export interface AccountsDeps extends Pick<ExchangeDeps, 'machines' | 'linked' | 'open'>, Pick<FoldersDeps, 'env' | 'shellAnswers' | 'identities'> {
  /** Every agent of this computer, the stopped ones too, as the core lists them ([eachOnce]). */
  rows(): Promise<readonly AgentView[]>
  /** Those that run, as the core has them now. */
  live(): Promise<readonly AgentView[]>
  /** Once the daemon takes requests. */
  connected: Promise<void>
  /** Each time after that. */
  reconnected(listener: () => void): void
  door: CoreDoor
  /** This computer's own daemon. */
  local(): Promise<Daemon>
  /** Has the dials' process read `accounts_choices` again: its answer has changed. Rejects when it is there and did not hear. */
  tellDials(): Promise<void>
  /** The background commands of an agent's engine, as this process reads them. */
  background(row: AgentView): Promise<Background | null>
  /** What that engine started, for once it has ended. */
  startedBy(row: AgentView): Promise<Started>
  home: string
  now(): number
  /** Whether the automatic setting is on, as the account says now (accounts/setting.ts). Never rejects. */
  switchAccounts(): Promise<boolean>
  /** Writes it to the account (accounts/setting.ts): null once written, else why not. */
  writeSwitchAccounts(enabled: boolean): Promise<string | null>
  /** The update behind Skip (accounts/codexUpdate.ts): swapped in tests for one that runs no installer. */
  codexUpdate: CodexUpdate
}

/** What is known of one account since the service started: who is signed in, and the last reading taken here of it. */
/** `read`: its usage was asked for since the service started, of the account signed in there now, not by what is known alone,
 *  and the ask has ended. */
interface Seen { identity: Identity; windows: UsageWindow[]; read?: boolean }

/** [deps]: the real ones unless given. */
export function startAccounts(core: CoreApi, deps: Partial<AccountsDeps> = {}): ServiceRequests {
  // A `codex login status` of an identity's or a folder's look that Harness ended past its bound (lib/engineAccount.ts,
  // #5995), by name alone.
  const statusEndedByHarness = (): void => { core.count?.('account_status_codex_ended_by_harness') }
  const {
    now = Date.now, home = accountHome(), door = createCoreDoor(), env = launchEnv, shellAnswers = loginShellAnswers,
    identities = createIdentities({ readText: settingsThere, env, statusEndedByHarness }),
    rows = async () => core.agents.all(), live = async () => core.agents.live(), connected = Promise.resolve(), reconnected = () => {},
    local = () => openDaemon(whereFor(undefined)),
    tellDials = () => tellLimits(core.dataDir), background = backgroundOf, startedBy = startedByEngine,
    machines = () => accountMachines(), linked = isLinked, open = (machineId: string) => openDaemon(whereFor(undefined), machineId),
    switchAccounts = () => {
      const port = savedDaemonPort(core.dataDir, config.PORT)
      return readSwitchAccounts({ fetch: daemonFetch(core.dataDir, port), port, headers: () => localCredentialHeaders(core.dataDir) })()
    },
    writeSwitchAccounts = (enabled: boolean) => {
      const port = savedDaemonPort(core.dataDir, config.PORT)
      return writeSetting({ fetch: daemonFetch(core.dataDir, port), port, headers: () => localCredentialHeaders(core.dataDir) })(enabled)
    },
  } = deps
  // A login shell that failed or was slow is no error: all here go by what this process knows until it is asked again, a
  // minute later (lib/loginShellEnv.ts). An error itself still leaves a list; whoever else asks for it says so.
  const store = createAccountStore(core.dataDir, { now, home, env: () => env().catch(() => process.env) })
  const lists = createProfileLists({ own: ownAccount, accountHomes: store.homes, linkByHand: (path, write) => folders.linkByHand(path, write) })
  const folders = createFolders({
    store, door, lists, identities, dataDir: core.dataDir, env, shellAnswers, rows: async () => eachOnce(await rows()), home,
    addEnded: (engine, end) => { core.count?.(`account_add_${engine}_${end}`) },
    removeEnded: (engine, end) => { core.count?.(`account_remove_${engine}_${end}`) }, statusEndedByHarness,
  })
  const adding = createAdding({
    accounts: () => all().filter((account) => account.adding), door, log,
    take: async (id) => {
      const agents = await rows()
      await (taking.has(id) ? takeTwin(id, agents) : folders.takeUnused(id, agents))
      seen.delete(id)
    },
    keep: store.added,
  })
  // A sign-in through Harness into an account's folder, System default's too: the login there works again (#6030). Apart from
  // the sign-in's own end, which waits for no account.
  onSignInOver((folder, done, engine) => {
    if (!done) return
    void (async () => {
      const account = store.list(engine).find((each) => each.home === folder)
      if (account && store.needsSignIn(engine).has(account.id)) await switcher.signedIn(engine, account.id)
    })().catch((error: unknown) => { log(`mark not looked at · ${errorKind(error)}`) })
  })
  // One at a time: of two signed in to one login at once, the second finds the first.
  let checked: Promise<unknown> = Promise.resolve()
  whetherAnothers((folder) => {
    const answer = checked.then(() => isTwin(folder))
    checked = answer.catch(() => {})
    return answer
  })
  const exchange = createExchange({
    store, machines, linked, open, now, signedIn: async () => { store.requireRead(); return ENGINES.flatMap(signedIn) },
  })
  const seen = new Map<string, Seen>()
  const started = now()
  /** The last stop of each agent that was counted as offered another account. */
  const offeredStop = new Map<string, string>()
  /** Counts a stop. One from before this process was counted by the one that heard it. */
  const countStop = (what: 'offered' | 'all_limited', stop: Stop): void => { if (stop.at >= started) core.count?.(`account_${what}_${stop.engine}`) }
  /** The agents that run here, as the core last told of each. */
  const running = new Map<string, AgentView>()
  /** What happened to the agents is kept in the write of a stop's limit, or of a switch's end: those two write through it. */
  const events = createEvents({
    store, home, env, now, log, identity: (id) => identityOf(id),
    switcher: { state: (agentId) => switcher.state(agentId), by: (agentId) => switcher.by(agentId), waits: (agentId) => switcher.waits(agentId) },
    candidates: (engine) => labels.candidates(engine), heardNow: (agentIds) => heardNow(agentIds), lookNow: (agentIds) => watch.lookNow(agentIds),
  })
  const choices = createChoices({
    store: events.store, home, env, now,
    keys: () => readAccountKeys(core.dataDir),
    identity: (account) => readNow(account), reading,
    commands: async (row) => (await door.look(row)).commands,
    changed: (agentId) => {
      const choice = choices.at(agentId), row = running.get(agentId)
      // Before the row shows it, so that it shows the switch.
      if (row && choice?.state.to && offers(choice, choice.state.to)) {
        const stop = choice.stop
        void settingNow().then((on) => {
          if (on) automatic.stop(row, stop)
          mark(agentId)
        })
      } else mark(agentId)
      if (!choice || choice.state.show !== 'choice' || choice.state.why || !choice.state.to || offeredStop.get(agentId) === choice.stop.id) return
      offeredStop.set(agentId, choice.stop.id)
      countStop('offered', choice.stop)
    },
    cooled,
    allLimited: (stop) => {
      log(`no account left · ${stop.engine}`)
      countStop('all_limited', stop)
    },
  })
  // A Codex Harness launched that stops on its update screen goes on by Skip (#6109); a switch's message waits for that.
  // Behind Skip, the program itself (#6109, part 2): one installer at a time, and one a restart left is picked up.
  const codexUpdate = deps.codexUpdate ?? createCodexUpdate(codexUpdateHost({ dataDir: core.dataDir, env }))
  void codexUpdate.resumed()
  const updateSkip = createCodexUpdateSkip({ door, follow: (agentIds) => { updateQuestions.follow(agentIds) }, log: (line) => { console.log(line) },
    skipped: () => { void codexUpdate.skipped() } })
  const switcher = createSwitcher({
    store: events.store, door, rows, reading, cooled, home, env, now, dataDir: core.dataDir, leaving: folders.isLeaving,
    screenGone: updateSkip.gone,
    identities: { read: readNow },
    offers: async ({ agentId, engine }, to) => {
      await choices.renewed(engine as AccountEngine)
      return offers(choices.at(agentId), to)
    },
    openElsewhere: async (row, homes) => {
      const held = await isHeldElsewhere(row, homes).catch((error: unknown) => {
        // A home that doesn't answer may hold a writer's lock no one can see: the switch is refused as not ready, never gone
        // ahead beside that writer (writerLocks.ts, #5982's review).
        if (isNoAnswer(error)) throw error
        log(`who has the conversation open not read · ${errorKind(error)}`)
        return null
      })
      if (held === null) log(`${row.engine} · not seen who has the conversation open`)
      return held ?? false
    },
    log: (line) => { console.log(line) },
    changed: (agentId) => {
      const state = switcher.state(agentId)
      // One that the lab refuses there is not offered again, nor one whose login there no longer works (#6030): it is there.
      if (state?.stop && (state.show === 'moved' || state.why === 'lab_refused' || state.why === 'login_expired')) choices.answered(agentId, state.stop)
      // It was closed on the way, when its end passed for the switch's own.
      if (!running.has(agentId) && !(state && isUnderWay(state))) choices.asked(agentId)
      const found = copied.get(agentId), row = running.get(agentId)
      // One that isn't known to be there yet is looked at again.
      if (found && state && !isUnderWay(state) && (state.show === 'moved' || state.why !== 'unsure')) {
        copied.delete(agentId)
        if (row && state.why === 'went_back') void choices.stopped(found, row)
      }
      if (state) switched.add(agentId)
      else switched.delete(agentId)
      follow()
      inConversation(agentId)
      mark(agentId)
      asks.changed(agentId)
      events.changed(agentId)
    },
    ended: (engine, by, end, refused) => {
      core.count?.(`account_switch_${engine}_${by}_${end}`)
      if (refused) core.count?.(`account_switch_refused_${refused}`)
    },
    automatic: () => settingNow(),
    marked: () => {
      choices.again()
      toldDials()
      onMarked()
    },
    wentBack: (reason) => { core.count?.(`account_codex_went_back_${reason}`) },
    unknownMenu: () => { core.count?.('account_limit_menu_unknown') },
    background, startedBy,
    stays: stillOn,
  })
  /** The agents whose switch has something to say, and may hear the end of a turn. */
  const switched = new Set<string>()
  /** The running agents on an account whose login no longer works here, while one is marked: a turn of theirs that works says
   *  it works again, as after a /login in a pane (#6030). */
  let markedAgents: string[] = []
  /** No more than so many are followed: those that wait need it, then the last ones, then those on a marked account. */
  function follow(): void {
    const waits = (id: string): number => switcher.state(id)?.show === 'waiting' ? 0 : 1
    turns.follow([...[...switched].reverse().sort((a, b) => waits(a) - waits(b)), ...markedAgents.filter((id) => !switched.has(id))])
  }
  /** Which agents are on a marked account, looked at again as an agent runs or a mark comes or goes. A mark can stand for 30
   *  days, and each agent that runs asks: one look is under way at a time, and those asked for meanwhile are one more. */
  let looking = false, again = false
  function onMarked(): void {
    if (looking) { again = true; return }
    looking = true
    void (async () => {
      do {
        again = false
        await lookAtMarked().catch((error: unknown) => { log(`marked agents not looked at · ${errorKind(error)}`) })
      } while (again)
      looking = false
    })()
  }
  async function lookAtMarked(): Promise<void> {
    const marks = store.needsSignIn('claude')
    const on = marks.size ? [...running.values()].filter(({ engine }) => engine === 'claude') : []
    const accounts = store.list('claude'), found = await Promise.all(on.map((row) => accountOf(row, accounts, { home, env })))
    const next = on.filter((_, i) => marks.has(found[i]?.id ?? '')).map(({ agentId }) => agentId)
    if (next.join() === markedAgents.join()) return
    markedAgents = next
    follow()
  }
  const turns = createTurnWatch({
    open: local, log: (line) => { console.log(line) },
    ended: (agentId) => { void turnEnded(agentId) },
    rests: (agentId) => { switcher.rests(agentId) },
    caughtUp: () => { void goOn() },
  })
  // Skip's launches' questions, on a line of their own.
  const updateQuestions = createTurnWatch({
    open: local, log: (line) => { console.log(line) },
    ended: (agentId) => { updateSkip.ended(agentId) }, rests: updateSkip.rests, caughtUp: () => { updateSkip.caughtUp() },
    asked: (agentId) => { updateSkip.asked(agentId) },
  })
  /** The ends of the turns of the agents the automatic setting waits for, on a line of their own. */
  let movesTurns: ReturnType<typeof createTurnWatch> | undefined
  const automatic = createAutomatic({
    switcher, now, log: (line) => { console.log(line) },
    agents: agentsOf, look: (row) => door.look(row), cooldowns: (at) => store.cooldowns(at), pickedAt: (agentId) => store.pickedAt(agentId),
    isThere: async (agentId) => (await rows()).some((row) => row.agentId === agentId),
    turns: (hear) => movesTurns = createTurnWatch({ open: local, log: (line) => { console.log(line) }, ...hear }),
    stillOn: () => settingNow(),
    kept: (batch, engine) => { void store.keepMove(engine, batch).catch((error: unknown) => { log(`move all not kept · ${errorKind(error)}`) }) },
  })
  const watch = createStopWatch({
    onRead: events.read, onStop: (found, row) => events.stopped(found, row, () => stopped(found, row)), onAsked: choices.asked, log,
  })

  /** Who is signed in to the account [id]. What its engine said stands for a minute, an unknown up to half an hour
   *  (accounts/identity.ts), and its folder can go in that time: then the look says so, here as for a new agent's start
   *  ([newAgents]). */
  const identityOf = (id: string): Identity => here(all().find((account) => account.id === id), seenOf(id))
  /** The same as its engine said it. */
  const seenOf = (id: string): Identity => store.isThere(id) ? seen.get(id)?.identity ?? { state: 'unknown' } : { state: 'missing' }
  /** An account whose login no longer works here is signed out, wherever this computer asks who is signed in: no switch goes
   *  to it, and its row offers a sign-in (#6030). That account alone: another of the same login has its own folder and renewal
   *  (#5899). What its engine said stays in [seen], so that another login there is noticed. */
  const here = (account: Account | undefined, identity: Identity): Identity =>
    account && identity.state === 'in' && store.needsSignIn(account.engine).has(account.id) ? { state: 'out' } : identity

  /** Whose [account]'s folder is now. One not read yet, or that can't be, is whose it was. Null: nobody's. A login that no
   *  longer works is still whose it is: the other computers have their own sign-ins. */
  function whose({ id, key }: Account): string | null {
    const identity = seenOf(id)
    if (identity.state === 'in') return identity.key
    return identity.state === 'unknown' ? key : null
  }

  /** The accounts signed in here, each once, with its last reading. */
  function signedIn(engine: AccountEngine): Heard['accounts'] {
    const byKey = new Map<string, UsageWindow[][]>()
    for (const account of store.list(engine)) {
      const key = whose(account)
      if (key !== null) byKey.set(key, [...byKey.get(key) ?? [], seen.get(account.id)?.windows ?? []])
    }
    return [...byKey].map(([key, readings]) => ({ engine, key, windows: newest(readings) }))
  }

  /** What the other computers last said of the accounts signed in there. */
  const elsewhere = (engine: AccountEngine) => store.elsewhere().flatMap(({ machineId, accounts }) =>
    accounts.filter((each) => each.engine === engine).map((each) => ({ ...each, machineId })))

  /** The new accounts refused as another's login, until their folder is gone: no list has them. One whose folder can't go yet
   *  is tried again as one being added is (accounts/adding.ts). In memory alone: after a restart a list may find it. */
  const taking = new Set<string>()
  const takeTwin = async (id: string, agents?: readonly AgentView[]): Promise<void> => {
    if (await folders.takeTwin(id, agents) !== 'later') taking.delete(id)
  }

  /** At the end of a sign-in into the new account's [folder]: whether another added account has that login. Then it is taken
   *  away, as two added accounts of one login leave a switch between them nowhere to go (#5899). Else it is one from here
   *  on, also with System default's login. Nothing but this takes a folder with a login in it away: an agent may work in one
   *  that was found later. */
  async function isTwin(folder: string): Promise<boolean> {
    await store.look()
    const account = all().find((each) => each.adding && each.home === folder)
    if (!account) return false
    // Signed in to again since it was refused, it is another sign-in's to say.
    taking.delete(account.id)
    const { id, engine } = account, identity = await identities.read(account, true)
    if (identity.state !== 'in') return false
    const others = (): Account[] => store.list(engine).filter((other) => other.id !== id && other.home !== null && !other.adding)
    // Asked as they are now: one in which nobody is known to be signed in, as somebody may have since it was read (#6013), and
    // one known by this login, as it may be signed out since, or somebody else's (#6033).
    const unsure = others().filter((other) => [null, identity.key].includes(whose(other)) && store.isThere(other.id))
    await within(OTHERS_WAIT_MS, Promise.all(unsure.map((other) => readNow(other, true))))
    const twin = others().some((other) => whose(other) === identity.key)
    if (!twin) await store.added(id)
    else {
      taking.add(id)
      void takeTwin(id).catch((error: unknown) => { log(`a login added already not taken away · ${errorKind(error)}`) })
    }
    return twin
  }

  /** Who is signed in to [account]'s folder, now known here and in the store. `changed`: the records, for the others. */
  async function whoIs(account: Account, fresh: boolean, failures: Failures): Promise<{ identity: Identity; changed: SharedAccount[] }> {
    const { id } = account
    let identity = await failures.of('identity not read', identities.read(account, fresh)) ?? { state: 'unknown' }
    if (account.adding && identity.state === 'in') {
      // While its sign-in runs or is asked about, that one's end says whether it is kept (#6013). Asked only now, as one may
      // have begun while the engine was, and [taking] after it, as a refusal sets that before its sign-in is over.
      const stands = await failures.of('sign-in not asked about', door.signInStands(id)) ?? 'running'
      if (stands === 'running' || taking.has(id)) identity = { state: 'unknown' }
      else await failures.of('not kept as added', store.added(id))
    }
    const before = whose(account), kept = seen.get(id)?.windows ?? [], wasRead = seen.has(id)
    // Nobody's, or unknown: the store keeps whose it was, so that the row still shows which account to sign in to.
    if (identity.state !== 'in') {
      seen.set(id, { identity, windows: identity.state === 'unknown' ? kept : [] })
      return { identity, changed: [] }
    }
    const { key } = identity
    seen.set(id, before === key ? { identity, windows: kept, read: seen.get(id)?.read } : { identity, windows: [] })
    // Another login there, or one again after a read that said nobody, as by a sign-in outside Harness: the login works (#6030).
    // Not on the first read of a folder whose login was never kept.
    if (before !== key && (before !== null || wasRead) && store.needsSignIn(account.engine).has(id)) void switcher.signedIn(account.engine, id)
    return { identity, changed: await failures.of('key not kept', store.setKey(id, key)) ?? [] }
  }

  /** The same for a choice or a switch, which need no more than that. */
  async function readNow(account: Account, fresh = false): Promise<Identity> {
    const failures = createFailures()
    const { identity, changed } = await whoIs(account, fresh, failures)
    failures.log()
    exchange.send({ shared: changed })
    return store.isThere(account.id) ? here(account, identity) : { state: 'missing' }
  }

  /** The newest reading of an account, wherever it was taken. Null: none. */
  async function reading(engine: AccountEngine, key: string): Promise<UsageWindow[] | null> {
    const windows = [...signedIn(engine), ...elsewhere(engine)].filter((each) => each.key === key).map((each) => each.windows)
    return windows.some((each) => each.length) ? newest(windows) : null
  }

  function cooled(cooldowns: readonly Cooldown[]): void {
    exchange.send({ cooldowns: [...cooldowns] })
    limitsHeard()
  }

  /** Every limit there is now, for the automatic setting, which moves the agents once for each: by whichever way it came, a stop
   *  here, a reading or another computer. */
  function limitsHeard(): void {
    if (store.cooldowns(now()).length === 0) return
    void settingNow().then(() => { for (const limit of store.cooldowns(now())) automatic.cooled(limit) })
  }

  /** The agents of [engine] that run here, each with whose account it is on as last read: nobody's with an API key. */
  async function agentsOf(engine: AccountEngine): Promise<{ row: AgentView; key: string | null; id: string }[]> {
    await store.look()
    const on = await agentsOn(eachOnce(await rows()), { store, home, env, log })
    return store.list(engine).flatMap((account) => (on.get(account.id) ?? []).map((row) => ({ row, key: whose(account), id: account.id })))
  }

  /** The automatic setting, as the account says: asked at a stop or a limit, before each silent move and where new agents start
   *  while the account in use is at its limit, which is where it counts. Not as the service starts: asking is a look at the
   *  account, which wakes the gateway, and a computer that never meets a limit never pays for it, signed in or not. Nothing
   *  tells this computer when it changes elsewhere: one ask at a time, which those who ask meanwhile share. */
  /** As the account last said, once it has been asked in this process. */
  let switching: boolean | null = null
  let settingAsked: Promise<boolean> | null = null
  function settingNow(): Promise<boolean> {
    settingAsked ??= switchAccounts().then((on) => {
      settingAsked = null
      switching = on
      automatic.on(on)
      return on
    })
    return settingAsked
  }

  /** An agent here was used: a computer that slept through a limit that another one told of hears it so, and its agents on that
   *  account move. The others are asked when they were asked over 10 minutes ago, and this looks no more than once a minute.
   *  The setting is asked here only while this process doesn't know it yet: an agent at work is where it can count. */
  let usedAt = -Infinity
  function used(): void {
    const at = now()
    if (switching === false || Math.abs(at - usedAt) < ASKED_MS) return
    usedAt = at
    // It rejects nowhere: the exchange logs what fails in its round, and what follows is in memory or has its own catch.
    void (switching === null ? settingNow() : Promise.resolve(switching)).then((on) => { if (on) void askOthers(ASKED_FOR_STOP_MS) })
  }

  /** Answers the records it changed, for the other computers. */
  async function read(account: Account, asked: UsageAsked | undefined, failures: Failures): Promise<SharedAccount[]> {
    const { id, engine } = account, { identity, changed } = await whoIs(account, asked === 'fresh', failures)
    if (identity.state !== 'in') return changed
    const usage = await failures.of('usage not read', door.usage(engine, id, asked))
    // The last report under that folder can be from before somebody else signed in there.
    // whoIs has just set what it keeps. A read by what is known asked no engine, so it says nothing of whether one answers.
    const kept = seen.get(id)!
    seen.set(id, { identity, windows: usage?.key === identity.key ? usage.windows : kept.windows, read: asked === 'known' ? kept.read : true })
    return changed
  }

  /** Reads [accounts], one at a time of each engine, as its status commands run one at a time anyway. [asked]: how each one's
   *  usage is asked for. */
  async function readAll(accounts: readonly Account[], failures: Failures, asked: (account: Account) => UsageAsked | undefined): Promise<void> {
    await within(READ_WAIT_MS, Promise.all(ENGINES.map(async (engine) => {
      const shared: SharedAccount[] = []
      for (const account of accounts) if (account.engine === engine) shared.push(...await read(account, asked(account), failures))
      exchange.send({ shared })
    })))
    await exchange.read()
    choices.again()
    limitsHeard()
  }

  /** What they hold may change a choice, whenever it comes: then, and only then, it is made again (#5999). */
  const askOthers = async (olderThanMs?: number): Promise<void> => {
    if (await exchange.ask(olderThanMs)) {
      choices.again()
      limitsHeard()
    }
    toldDials()
  }

  /** A stop at a limit, or what its transcript says in place of one. What follows from it is asked for before this is over
   *  (accounts/events.ts). */
  async function stopped(found: FoundStop, was: AgentView): Promise<void> {
    const row = await atHome(was)
    if (!row) return
    // One whose limit is over offers nothing, so nothing is read for it.
    if (found.stop && untilOf(found.stop) > now()) {
      await connected
      const failures = createFailures()
      // A core from before this can't move an agent: it rings as it always did. One that doesn't say may be able to.
      const moves = await failures.of('core not asked', door.moves())
      if (moves === false) return
      // By what is known: Claude Code's /usage is a run of seconds an account, and the switch reads the next one again.
      await (fresh ??= freshen(failures, ASKED_FOR_STOP_MS, all, () => 'known').finally(() => { fresh = null }))
      failures.log()
    }
    // The old account's, in the copy that its switch made, or here again: that switch says which.
    if (found.stop && switchOver(row.agentId, found.stop.id)) copied.set(row.agentId, found)
    else await choices.stopped(found, row)
  }

  /** Who waits for an agent's home, by agent. */
  const homes = new Map<string, Set<() => void>>()
  /** That agent's home is heard, or it is in another conversation or gone. */
  const homeOver = (agentId: string): void => { for (const over of homes.get(agentId) ?? []) over() }
  /** [was]'s row once its home is heard, or HOME_WAIT_MS later as it is. Null: it is no more in that conversation. */
  async function atHome(was: AgentView): Promise<AgentView | null> {
    if (homeHeard(was)) return was
    const { agentId, sessionId } = was
    // The core tells a row again only at its next look at every pane, seconds later. One that its first hook left on System
    // default reads the same by then. One in a folder is waited for, as a switch goes by the row.
    const known = await rows().catch((error: unknown) => { log(`agent's folder not asked for · ${errorKind(error)}`); return [] })
    if (known.some((row) => row.agentId === agentId && row.active && row.sessionId === sessionId && !row.codexHome && homeHeard(row))) return was
    if (!homeHeard(running.get(agentId) ?? was)) {
      const waiting = homes.get(agentId) ?? new Set()
      homes.set(agentId, waiting)
      let over!: () => void
      await within(HOME_WAIT_MS, new Promise<void>((resolve) => { waiting.add(over = resolve) }))
      waiting.delete(over)
      if (!waiting.size) homes.delete(agentId)
    }
    const row = running.get(agentId)
    if (row?.sessionId !== sessionId) return null
    if (!homeHeard(row)) log("a Codex agent's folder not heard · its limit is taken for System default's")
    return row
  }

  /** The stops that wait for the end of a switch that an earlier process left. */
  const copied = new Map<string, FoundStop>()
  /** Whether that agent is being restarted on another account for that stop. */
  const switchOver = (agentId: string, stopId: string): boolean => store.switches(now())
    .some((each) => each.agentId === agentId && each.stop === stopId && ['restarting', 'saying'].includes(each.step))

  /** What is chosen by, made new once for all the agents that stop together. */
  let fresh: Promise<void> | null = null
  /** The other computers are asked when they were asked longer ago than [askedMs]. */
  async function freshen(failures: Failures, askedMs: number, accounts = all, usage: (account: Account) => UsageAsked | undefined = () => undefined): Promise<void> {
    const others = within(ASK_WAIT_MS, askOthers(askedMs))
    await failures.of('folders not looked at', store.look())
    await readAll(accounts(), failures, usage)
    await others
  }

  /** What a tool's list has no word of, or an old one, is read once for all who ask at once. What comes after LABELS_WAIT_MS is in
   *  the next one. */
  let renewed: Promise<void> | null = null
  async function renew(): Promise<void> {
    if (!all().some(isOld)) return
    const failures = createFailures()
    await within(LABELS_WAIT_MS, renewed ??= freshen(failures, ASKED_MS, () => all().filter(isOld)).finally(() => {
      renewed = null
      failures.log()
    }))
  }
  function isOld({ id }: Account): boolean {
    const { identity, windows } = seen.get(id) ?? { identity: { state: 'unknown' }, windows: [] }
    return identity.state === 'unknown' || !windows.length || windows.some(({ at }) => Math.abs(now() - at) >= ASKED_MS)
  }

  /** A turn ended of an agent that was switched, or waits to be. */
  async function turnEnded(agentId: string): Promise<void> {
    const row = running.get(agentId)
    if (!row) return
    const { engine, transcriptPath } = row
    // One that can't be read is taken for a turn that went well: the row's line goes, and nothing else. Not as one that shows a
    // login works (#6030).
    const error = transcriptPath === null ? null : await tailOf(transcriptPath).then((lines) => endedInError(engine as AccountEngine, lines), () => null)
    switcher.turnEnded(row, error)
  }

  /** Goes on with the switches that were under way. */
  const goOn = (): Promise<void> => rows().then(switcher.resume).catch((error: unknown) => { log(`switches not gone on with · ${errorKind(error)}`) })

  /** What the row says: how its switch goes or ended, before the choice it was for. A later stop's choice is news again, and so
   *  is the choice of a switch refused as its account was paused: that is no account to go to, and the choice has the next. */
  function stateOf(agentId: string): AccountState | undefined {
    const its = switcher.state(agentId), choice = choices.at(agentId)?.state
    const isPausedOut = its?.show === 'refused' && its.why === 'paused'
    return its && (!choice || its.stop === choice.stop && !isPausedOut || isUnderWay(its)) ? its : choice
  }

  /** Puts what is to be said of that agent's account on its row, or takes off what is there. The core keeps that for longer
   *  than this process lives, so it is never taken for empty: what it has already is not sent again (framePublisher.ts). */
  function mark(agentId: string): void {
    const row = running.get(agentId), state = stateOf(agentId)
    if (row) core.agents.publishFrame?.(row, state && !isDone(state) ? { accountState: state } : {})
    toldDials()
  }

  /** What the dials may show: the open choices, and the switches the lab refused, which are answered and can be taken back. */
  const asking = () => ({ choices: choices.all().flatMap(choiceShown), refused: [...switched].flatMap(refusedShown) })

  /** What the dials last heard of, which they read after it: it is never newer than what they have. */
  let dialsTold = JSON.stringify({ choices: [], refused: [] }), telling = false
  /** Tells the dials once for all that one turn of the loop changes, and nothing where they have it. */
  function toldDials(): void {
    if (telling) return
    telling = true
    setImmediate(() => { void tellAll() })
  }
  /** One at a time, as a whole team stops at once: what changes meanwhile is one more. Not heard, it is said again. */
  async function tellAll(): Promise<void> {
    let misses = 0, now: string
    while ((now = JSON.stringify(asking())) !== dialsTold) {
      try {
        await tellDials()
        dialsTold = now
        misses = 0
      } catch (error) {
        if (misses === 0) log(`dials not told · ${errorKind(error)}`)
        const ms = Math.min(TELL_AGAIN_MS * 2 ** misses++, TELL_AGAIN_MAX_MS)
        await new Promise((resolve) => { setTimeout(resolve, ms).unref() })
      }
    }
    telling = false
  }

  /** A choice is for the conversation its agent is in, and so is what came of it. While a switch is under way, only its end says
   *  which that is. `unsure` stays: it says that the agent may be in another one. */
  function inConversation(agentId: string): void {
    const sessionId = running.get(agentId)?.sessionId, stop = choices.at(agentId)?.state.stop
    if (!sessionId || switcher.state(agentId)?.show === 'moving') return
    choices.isIn(agentId, sessionId)
    if (stop && !choices.at(agentId) && switcher.state(agentId)?.why !== 'unsure') switcher.dismiss(agentId, stop)
  }

  /** That agent runs no more, or another engine's does in its place. */
  function left(agentId: string): void {
    running.delete(agentId)
    homeOver(agentId)
    offeredStop.delete(agentId)
    watch.ended(agentId)
    copied.delete(agentId)
    switcher.gone(agentId)
    // The switch itself ends its engine, and its choice is there again if it goes back.
    if (switcher.state(agentId)?.show !== 'moving') choices.asked(agentId)
  }

  function runs(session: AgentView): void {
    events.row(session)
    if (!isEngine(session.engine)) {
      left(session.agentId)
      core.agents.publishFrame?.(session, {})
      return
    }
    const was = running.get(session.agentId)
    if (!was) choices.back(session.agentId)
    running.set(session.agentId, session)
    if (homeHeard(session) || was?.sessionId !== session.sessionId) homeOver(session.agentId)
    used()
    inConversation(session.agentId)
    watch.row(session)
    mark(session.agentId)
    switcher.back(session)
    if (store.needsSignIn('claude').size) onMarked()
  }

  /** The agents told of while the core is asked for all of them, for each such ask. */
  const heardMeanwhile = new Set<Set<string>>()
  /** Hears which conversation each of [agentIds] is in by now. The core tells that at its next look at every agent alone, up to
   *  5 s after a hook said it, and one that stopped at its limit in that time was answered as at none (#6241). False: the core
   *  didn't say it in time. */
  async function heardNow(agentIds: readonly string[]): Promise<boolean> {
    let isHeard = false
    // What is told of an agent from now on can be handled before this answer, and is newer than it.
    const newer = new Set<string>()
    heardMeanwhile.add(newer)
    await within(CORE_WAIT_MS, live().finally(() => { heardMeanwhile.delete(newer) }).then((all) => {
      for (const row of all) {
        const { agentId, engine, sessionId, transcriptPath } = row, was = running.get(agentId)
        if (!isEngine(engine) || !agentIds.includes(agentId) || newer.has(agentId)) continue
        if (was?.sessionId !== sessionId || was.transcriptPath !== transcriptPath) runs({ ...row, frameEpoch: was?.frameEpoch })
      }
      isHeard = true
    }).catch((error: unknown) => { log(`agents' conversations not asked for · ${errorKind(error)}`) }))
    return isHeard
  }

  core.agents.follow?.((event) => {
    updateSkip.heard(event)
    if (event.kind === 'running' || event.kind === 'ended') for (const ids of heardMeanwhile) ids.add(event.kind === 'running' ? event.session.agentId : event.agentId)
    if (event.kind === 'running') runs(event.session)
    else if (event.kind === 'ended') {
      left(event.agentId)
      events.gone(event.agentId)
    }
  }, { each: true, frames: true })

  function choiceShown({ agentId, stop: { engine }, state, codex, elsewhere: key }: Choice): Record<string, unknown>[] {
    const shown = stateOf(agentId)!
    if (isUnderWay(shown)) return []
    const named = (id: string | undefined) => nameOf(store.list(engine).find((account) => account.id === id))
    return [{ agentId, engine, state: shown, from: named(state.from), to: key ? nameOf(store.known(engine, key)) : named(shown.to ?? state.to), codex }]
  }

  /** The dials ring once for each: the lab refused the conversation there, which can be taken back, or that account's login no
   *  longer works here, which a sign-in there carries on (#6030). */
  function refusedShown(agentId: string): Record<string, unknown>[] {
    const state = switcher.state(agentId), engine = running.get(agentId)?.engine
    if (state?.why !== 'lab_refused' && state?.why !== 'login_expired' || !state.stop || !isEngine(engine)) return []
    const named = (id: string | undefined) => nameOf(store.list(engine).find((account) => account.id === id))
    return [{ agentId, engine, state, from: named(state.from), to: named(state.to) }]
  }

  const all = (): Account[] => ENGINES.flatMap((engine) => store.list(engine))

  async function list(refresh: unknown): Promise<Record<string, unknown>> {
    const failures = createFailures()
    await freshen(failures, ASKED_MS, all, (account) => account.id === refresh ? 'fresh' : undefined)
    return shown(failures)
  }

  /** Where new agents start, for an app about to start one: the store's word alone, so that it comes at once. A picked
   *  account whose folder is gone is said to be, and the look throws while the accounts can't be read: System default is
   *  answered only where it is the one in use. */
  async function newAgents(): Promise<Record<string, unknown>> {
    await store.look()
    const starts = await Promise.all(ENGINES.map(startsOn))
    return { engines: ENGINES.map((engine, i) => {
      const { account: { id, home: folder, name, number }, there } = store.picked(engine), on = starts[i]
      if (on.id !== id) return { engine, newAgents: on.id, newAgentsHome: on.home }
      return { engine, newAgents: id, ...(there ? { newAgentsHome: folder } : { missing: true, name, number }) }
    }) }
  }

  /** Where new agents of [engine] start: the account in use, but with the automatic setting on and that one at its limit, the
   *  account a switch would go to now, from what is known; with none to go to, the one in use still. It stays the one in use, and
   *  is where they start again at its reset. A new agent's model isn't known yet, so a model's week skips nothing. */
  async function startsOn(engine: AccountEngine): Promise<Account> {
    const { account } = store.picked(engine), key = whose(account), at = now()
    if (key === null || !blocked(key, null, store.cooldowns(at), at) || !await settingNow()) return account
    // The candidates reject nowhere: each one's reading is what this process holds.
    return nextAccount({ key, model: null }, await labels.candidates(engine, true), store.cooldowns(at), at, store.paused(engine)).to ?? account
  }

  /** The account that agent is on, for an app that marks it: as light as [newAgents]. Null: none of those listed, as for an
   *  engine that has none; `leaves`: whether it can be switched to one all the same. Not known yet: a new agent's row has neither a folder nor a conversation, also where it was
   *  started by hand in an added account. On a local, shared or API model it is still the agent's own. */
  async function accountOn(agentId: unknown): Promise<Record<string, unknown>> {
    if (!isText(agentId)) return INVALID
    const row = eachOnce(await rows()).find((each) => each.agentId === agentId)
    if (!row) return { error: 'NOT_FOUND' }
    const { engine } = row
    if (!isEngine(engine)) return { agentId, account: null }
    await store.look()
    if (((engine === 'codex' ? row.codexHome : row.claudeHome) ?? null) === null && !row.transcriptPath) return { error: 'NOT_KNOWN_YET' }
    try {
      const on = await accountOf(row, store.list(engine), { home, env })
      if (on) return { agentId, account: on.id }
      const leaves = await switcher.leaves(row)
      return leaves === null ? { error: 'NOT_ANSWERING' } : { agentId, account: null, leaves }
    } catch (error) {
      log(`an agent's account not told · ${errorKind(error)}`)
      return { error: 'NOT_ANSWERING' }
    }
  }

  async function shown(failures: Failures): Promise<Record<string, unknown>> {
    failures.log()
    const [starts, running] = await Promise.all([Promise.all(ENGINES.map(startsOn)), Promise.all(ENGINES.map(runningOn))])
    return { engines: ENGINES.map((engine, i) => engineShown(engine, starts[i].id, running[i])) }
  }

  /** The person's agents here that run on each account, by its id, for Move all's count (#5820), Codex's as Claude Code's
   *  (#5900). Two folders with one login are two accounts, each with its own (#6416). Null: none to say, or they can't be read, and the list says nothing of it. */
  async function runningOn(engine: AccountEngine): Promise<Map<string, string[]> | null> {
    try {
      const byId = new Map<string, string[]>()
      for (const { row, key, id } of await agentsOf(engine)) if (key !== null && isOnOne(row)) byId.set(id, [...byId.get(id) ?? [], row.agentId])
      return byId
    } catch (error) {
      log(`agents not counted · ${errorKind(error)}`)
      return null
    }
  }

  function engineShown(engine: AccountEngine, newAgents: string, running: Awaited<ReturnType<typeof runningOn>>): Record<string, unknown> {
    const accounts = store.list(engine).filter((account) => !account.adding), keys = accounts.map(whose), inUse = store.picked(engine).account.id
    const paused = store.paused(engine)
    const heard = elsewhere(engine), read = [...signedIn(engine), ...heard]
    // One model's week leaves the account its others, so it is in `usage` alone.
    const limits = store.limits(now()).filter((limit) => limit.engine === engine && limit.window !== 'model')
    const same = accounts.slice(1).find((_, i) => keys[0] !== null && keys[i + 1] === keys[0])
    return {
      engine,
      // Its agents switch to another of these accounts in their conversation, Codex's too (#5900). The apps offer a Codex
      // switch only where a list says so: Harness 0.7.85 took an app's tap on a Codex agent and copied its conversation,
      // with no writer's lock looked at and no way back (#5982).
      switchesAgents: true,
      accounts: accounts.map(({ id, key: kept, number, name, made }, i) => {
        const key = keys[i], first = keys.indexOf(key), listed = key ?? kept
        const identity = identityOf(id), usage = newest(read.filter((each) => each.key === key).map((each) => each.windows))
        const { email, organization, plan } = identity.state === 'in' ? identity : { email: null, organization: null, plan: null }
        return {
          // `made`: Harness made its folder, which its Remove deletes; a person's own stays (the Desktop's Remove says which).
          id, key: listed, number, name, made, email, organization, plan, state: identity.state, inUse: id === inUse,
          // Left out when it isn't, so that an older client reads the same.
          ...(listed !== null && paused.has(listed) ? { paused: true } : {}),
          limitedUntil: limits.filter((limit) => limit.key === key).reduce<number | null>((last, { until }) => Math.max(last ?? 0, until), null),
          usage,
          // Asked, and nothing said of either of its limits: the Desktop says so, where a row not read yet is blank (#5819).
          ...(identity.state === 'in' && seen.get(id)?.read && !usage.some(({ window }) => window !== 'model') ? { usageUnavailable: true } : {}),
          // The daemon's own words for an unknown one, which the apps show in place of theirs (#6006).
          ...(identity.state === 'unknown' && identity.unknownLine ? { unknownLine: identity.unknownLine } : {}),
          ...(key !== null && first < i ? { sameAs: accounts[first].id } : {}),
          ...(running ? { agents: running.get(id) ?? [] } : {}),
        }
      }),
      newAgents, left: automatic.left(engine), ...movingOf(engine),
      ...(same && !store.isDismissed(engine) ? { sameAsDefault: same.id } : {}),
      notHere: notHere(engine, heard, new Set(accounts.flatMap((account) => [account.key, whose(account)]))),
    }
  }

  /** Move all's progress, and once it ended what it came to: the windows name each agent that stayed (#5820). */
  function movingOf(engine: AccountEngine): { moving?: ReturnType<typeof automatic.batch> } {
    const moving = automatic.batch(engine)
    return moving ? { moving } : {}
  }

  /** The accounts signed in on another computer and on no folder here. One that was never added on any has no name and no
   *  number to ask for it by: it is another computer's System default. */
  function notHere(engine: AccountEngine, heard: readonly { key: string; machineId: string }[], here: ReadonlySet<string | null>): Record<string, unknown>[] {
    const paused = store.paused(engine)
    return [...new Set(heard.map((each) => each.key))].filter((key) => !here.has(key)).flatMap((key) => {
      const known = store.known(engine, key)
      return known ? [{
        // Left out when it isn't, as on a row of a folder here.
        key, ...known, ...(paused.has(key) ? { paused: true } : {}), computers: heard.filter((each) => each.key === key).map((each) => each.machineId),
      }] : []
    })
  }

  async function update({ engine, action, id, ids, name, paused, moveId, now: hurried, stopsWork, enabled, byAgent }: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (action === 'automatic') return setAutomatic(enabled, byAgent)
    if (!isEngine(engine)) return INVALID
    // Move all (#5820): the agents running on the other accounts go to [id], as the person asked; [now] stops working ones' turns.
    if (action === 'move') {
      if (!isText(id) || !isText(moveId) || moveId.length > ID_MAX || hurried !== undefined && typeof hurried !== 'boolean'
        || stopsWork !== undefined && (stopsWork !== true || hurried !== true)) return INVALID
      const to = store.list(engine).find((account) => account.id === id)
      if (!to) return { error: 'NOT_FOUND' }
      await automatic.moveAll({ engine, to, moveId, at: now(), now: hurried === true, stopsWork: stopsWork === true })
      return list(false)
    }
    // Its Stop: what has not begun stays.
    if (action === 'stop') {
      automatic.stopAll(engine)
      return list(false)
    }
    let changed: Awaited<ReturnType<typeof store.rename>> = []
    if (action === 'order') {
      if (!Array.isArray(ids) || !ids.every(isText) || new Set(ids).size < ids.length) return INVALID
      changed = await store.order(engine, ids)
    } else if (action === 'rename') {
      if (!isText(id) || !(name === null || typeof name === 'string' && isName(name.trim()))) return INVALID
      changed = await store.rename(id, name)
    } else if (action === 'use') {
      if (!isText(id)) return INVALID
      if (!await store.use(engine, id)) changed = null
    } else if (action === 'pause') {
      if (!isText(id) || typeof paused !== 'boolean') return INVALID
      const account = store.list(engine).find((each) => each.id === id)
      if (!account) changed = null
      else {
        // The account its row shows, also signed out: a folder nobody has signed in to has none to pause.
        const key = whose(account) ?? account.key
        if (key === null) return INVALID
        changed = await store.pause(engine, key, paused)
      }
    } else if (action === 'dismiss') await store.dismiss(engine)
    else return INVALID
    if (!changed) return { error: 'NOT_FOUND' }
    exchange.send({ shared: changed })
    choices.again()
    toldDials()
    // From memory, so that a name shows at once: only what nobody has read since the service started is.
    const failures = createFailures()
    const unread = all().filter((account) => !seen.has(account.id))
    if (unread.length) await readAll(unread, failures, () => undefined)
    return shown(failures)
  }

  /** `harness settings switch-accounts on|off` (agentClient/settings.ts): the automatic setting, written to the account as
   *  Settings ▸ Accounts writes it, and known here at once. Turned on by an agent on the person's yes: Harness has only its
   *  word for that yes, so the log says an agent did, and not its name, which is the person's words. */
  async function setAutomatic(enabled: unknown, byAgent: unknown): Promise<Record<string, unknown>> {
    if (typeof enabled !== 'boolean') return INVALID
    const why = await writeSwitchAccounts(enabled)
    if (why) return { error: 'NOT_WRITTEN', message: why }
    switching = enabled
    automatic.on(enabled)
    if (enabled && typeof byAgent === 'string' && byAgent.trim()) log('automatic switch on by an agent, which says the person said yes')
    return { automatic: enabled }
  }

  async function add({ engine, creationId, path }: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!isEngine(engine)) return INVALID
    // An account is added by a sign-in in a folder Harness makes (#5844). An older Desktop's folder is refused, by name.
    if (path !== undefined) return { error: 'FOLDER_REFUSED' }
    if (!isText(creationId)) return INVALID
    const made = await folders.make(engine, creationId)
    if ('account' in made) void adding.look(made.account.id)
    return made
  }

  async function remove({ id }: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!isText(id)) return INVALID
    // One on its way there isn't on it yet. From here on it is leaving: no switch goes to it (switcher.ts `fits`).
    const agents = switcher.goingTo(id)
    const engine = all().find(({ id: its, home }) => its === id && home !== null)?.engine
    if (agents.length) {
      // folders.remove counts its own ends. None for an id no added account has, as there: System default is none.
      if (engine) core.count?.(`account_remove_${engine}_in_use`)
      return { error: 'IN_USE', agents }
    }
    const answer = await folders.remove(id, async () => eachOnce(await rows()), leave)
    if (!('ok' in answer)) return answer
    // Its mark goes with it (#6030).
    if (engine && await store.signedIn(engine, id).catch((error: unknown) => { log(`mark not dropped · ${errorKind(error)}`) })) onMarked()
    // Added again, it is read again.
    seen.delete(id)
    choices.again()
    // A Move all there ends: those still in line stay where they are.
    if (engine && automatic.batch(engine)?.to === id) automatic.stopAll(engine)
    // Those left in its folder are named, for the window to say how many: its files and paths are no one else's.
    return { ok: true, ...answer.stays.length ? { stays: answer.stays.map(({ agentId, why }) => ({ agentId, why })) } : {} }
  }

  /** Takes the agents [on] the account off it, to System default, each in its own conversation (#5895): a running one by the
   *  switch a person picks by name, a stopped one by its record (stoppedToDefault.ts). `stays`: done, with the stopped ones that
   *  stay where they are, which never hold it. Else why it stops, with nothing more done; nothing at all where a running one
   *  can't go now. The background commands read now end with its switch, as Move all's do (#5820), and its switch's own message
   *  tells the agent to start them again: one started since holds it, named. One that waits for its engine after a restart
   *  (#6146) can't switch and may wait for good: once the running ones have gone, it is closed and goes as a stopped one. */
  async function leave(account: Account, on: AgentView[]): Promise<{ error: string } | { stays: Stays[] }> {
    const standard = store.list(account.engine).find(({ home: folder }) => folder === null)!
    const waiting = on.filter(({ awaitsEngine }) => awaitsEngine), rest = on.filter(({ awaitsEngine }) => !awaitsEngine)
    const running = rest.filter(({ active }) => active), stopped = rest.filter(({ active }) => !active)
    // Every one that can't go now is named, so that the person sees them all at once.
    const kept: Held[] = [], going: [AgentView, number][] = []
    for (const row of running) {
      if (kept.length === HELD_MOST) break
      const { state, commands } = await door.look(row)
      if (state === 'working' || state === 'asks') { kept.push(held(row, state === 'asks' ? 'asks' : 'busy')); continue }
      going.push([row, commands])
      const may = await mayPick(row, standard.id, commands)
      if ('error' in may && may.error === 'UNSUPPORTED') return { error: 'UNSUPPORTED' }
      if ('error' in may) kept.push(held(row, may.error === 'REFUSED' ? may.why as SwitchWhy : 'busy', may))
    }
    if (kept.length) return stays(kept)
    const asked: [AgentView, Promise<SwitchEnd>][] = []
    for (const [row, mayEnd] of going) {
      const taken = switcher.ask({ row, stop: null, to: standard, by: 'tap', mayEnd, named: true })
      if ('error' in taken) {
        cancelAll(asked)
        return stays([held(row, 'busy')])
      }
      asked.push([row, taken.ended])
    }
    const until = now() + MOVES_MS
    for (const [i, [row, ended]] of asked.entries()) {
      if (await inTime(Math.max(0, until - now()), () => ended) === 'done') continue
      const was = switcher.state(row.agentId)
      cancelAll(asked.slice(i))
      return stays([held(row, was?.why ?? (was?.show === 'waiting' ? await waitsOn(row) : 'unsure'), { ...was })])
    }
    for (const { agentId } of waiting) {
      // Read again: its engine may have come up during those switches, and be at work, or the person closed it.
      const row = eachOnce(await rows()).find((each) => each.agentId === agentId)
      if (!row) continue
      if (row.awaitsEngine) {
        const closed = await door.close(row).catch((error: unknown) => { log(`agent not closed · ${errorKind(error)}`); return false })
        if (!closed) return stays([held(row, 'unsure')])
      } else if (row.active) return stays([held(row, 'busy')])
      stopped.push({ ...row, active: false })
    }
    // Stopped ones never hold it: one that can't go stays where it is, its conversation with it.
    return { stays: (await stoppedToDefault({ ...account, home: account.home! }, stopped)).stays }
  }

  /** Ends the switches [asked] that are still under way, as the removal stops. */
  function cancelAll(asked: readonly [AgentView, unknown][]): void {
    for (const [{ agentId }] of asked) switcher.cancel(agentId)
  }

  /** What the agent of [row], whose switch waited, does now: it may have begun to ask the person since (#6023). */
  const waitsOn = (row: AgentView): Promise<'asks' | 'busy'> => door.look(row).then(({ state }) => state === 'asks' ? 'asks' : 'busy', (error: unknown) => {
    log(`agent not looked at · ${errorKind(error)}`)
    return 'busy'
  })

  /** Whether the core can bring an agent back on another account. One that doesn't say may be able to: the switch asks again. */
  const canMove = (): Promise<boolean> => door.moves().catch(() => true)

  /** The stopped agents of [on] that are on [account], each to System default in its own conversation (#5895): for a Remove,
   *  and before a start finishes a removal (folders.ts `finishRemovals`). A running one stays, `running`. */
  const stoppedToDefault = (account: { engine: AccountEngine; home: string; made: boolean }, on: readonly AgentView[]) => moveStoppedToDefault(
    { carry: switcher.carry, toDefault: door.toDefault, now, log: (line) => console.log(line) }, account, on)

  /** One tap on a row: go, wait, dismiss, go back, cancel, dismissLeft, or Now, which stops the turn a switch waits for and [mayEnd] of its
   *  background commands, as many as its button named; or an account picked by name for that agent. [to], with `switch`:
   *  the account its button named, which it goes to or nowhere. [menu]: the rows of Claude Code's own menu at that limit, where
   *  the person saw it open as they chose to wait. */
  async function switchAgent({ agentId, stop, action, to, mayEnd = 0, menu = [], stopsWork }: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!isText(agentId) || !isCount(mayEnd) || stopsWork !== undefined && (stopsWork !== true || action !== 'now')) return INVALID
    if (action === 'cancel') return switcher.cancel(agentId) || switcher.dismiss(agentId) ? { ok: true } : { error: 'NOT_FOUND' }
    if (action === 'dismissLeft') return switcher.dismissLeft(agentId) ? { ok: true } : { error: 'NOT_FOUND' }
    if (action === 'now') {
      if (running.get(agentId)?.guest) return { error: 'NOT_YOURS' }
      return await switcher.hurry(agentId, mayEnd, stopsWork === true) === 'ok' ? { ok: true } : { error: 'NOT_FOUND' }
    }
    if (isText(to) && stop === undefined && action === undefined) return pick(agentId, to, mayEnd)
    if (!isText(stop)) return INVALID
    if (action === 'wait' || action === 'dismiss') {
      if (!Array.isArray(menu) || !menu.every(isText)) return INVALID
      const row = running.get(agentId)
      // Both: what became of the switch, and the choice that is still there.
      const read = switcher.dismiss(agentId, stop)
      if (!choices.wait(agentId, stop) && !read) return { error: 'STALE_STOP' }
      // Its line is gone, whatever comes of this.
      if (action === 'wait' && row) {
        door.waitAtLimitMenu(row, menu).then((waits) => { if (!waits) log('limit menu not answered · not open') },
          (error: unknown) => { log(`limit menu not answered · ${errorKind(error)}`) })
      }
      return { ok: true }
    }
    if (action !== 'back' && (action !== 'switch' || !isText(to))) return INVALID
    const engine = running.get(agentId)?.engine
    // A tap is judged by its choice as made again for what came before it, as a change of the order: not by the one it replaces.
    if (action === 'switch' && isEngine(engine)) await choices.made(engine)
    const row = running.get(agentId), choice = choices.at(agentId)
    if (action === 'back') {
      const was = switcher.state(agentId)
      const from = was?.why === 'lab_refused' && was.stop === stop && row && store.list(row.engine as AccountEngine).find(({ id }) => id === was.from)
      return from ? ask({ row, stop: null, to: from, mayEnd, named: true }) : { error: 'STALE_STOP' }
    }
    if (!row || choice?.stop.id !== stop) return { error: 'STALE_STOP' }
    const account = store.list(choice.stop.engine).find(({ id }) => id === to)
    if (!account || !offers(choice, account.id)) {
      // What an earlier tap came to names the old account: the choice as it is now takes its place.
      switcher.dismiss(agentId, stop)
      return { error: 'STALE_OFFER' }
    }
    if (!await canMove()) return { error: 'UNSUPPORTED' }
    return ask({ row, stop: choice.stop, to: account, mayEnd })
  }

  /** The person's. What it comes to is on the agent's row. */
  function ask(want: Omit<Parameters<typeof switcher.ask>[0], 'by'>): { ok: true } | { error: 'ALREADY' } {
    const taken = switcher.ask({ ...want, by: 'tap' })
    return 'error' in taken ? taken : { ok: true }
  }

  /** An account the person picked by name for that agent: that one, or why not. */
  async function pick(agentId: string, to: string, mayEnd: number): Promise<Record<string, unknown>> {
    const row = (await rows()).find((each) => each.agentId === agentId && each.active)
    if (!row) return { error: 'NOT_FOUND' }
    const may = await mayPick(row, to, mayEnd)
    if ('error' in may) return may
    const taken = switcher.ask({ row, stop: null, to: may.account, by: 'tap', mayEnd, named: true })
    return 'error' in taken ? taken : { state: taken.state }
  }

  /** Whether the agent of [row] can go to the account [to] now, picked by name: the account, or why not. Changes nothing. */
  async function mayPick(row: AgentView, to: string, mayEnd: number): Promise<{ account: Account } | { error: string; [more: string]: unknown }> {
    if (row.guest) return { error: 'NOT_YOURS' }
    const { engine } = row
    // On a local, shared or API model it runs on no account.
    if (!isEngine(engine) || row.grid || row.gateway) return { error: 'NO_ACCOUNTS' }
    await store.look()
    const accounts = store.list(engine), account = accounts.find(({ id }) => id === to)
    if (!account) return { error: 'NOT_FOUND' }
    const from = await accountOf(row, accounts, { home, env })
    if (from?.id === to) return { error: 'ALREADY_ON' }
    if (from && (await readNow(from)).state === 'apiKey') return { error: 'NO_ACCOUNTS' }
    if (!await canMove()) return { error: 'UNSUPPORTED' }
    const no = await switcher.check(row, account, mayEnd, 'tap')
    if (no) return { error: 'REFUSED', why: no.why, ...(no.until === undefined ? {} : { resetsAt: no.until }), ...(no.commands ? { commands: no.commands } : {}) }
    return { account }
  }

  /** The accounts as the tools of the person's agents see them. */
  const labels = createLabels({
    store, home, env, now, log, identity: identityOf, reading, renew, readNow, leaving: folders.isLeaving, next: switcher.next,
    rows: async () => eachOnce(await rows()), nameOf: (row) => core.agents.displayName(row),
    read: async (account) => {
      const failures = createFailures()
      exchange.send({ shared: await read(account, undefined, failures) })
      failures.log()
    },
  })

  /** The switch that a tool asks for, and the start of a new agent, by an account's label. */
  const asks = createAskByLabel({
    store, switcher, door, home, env, now, identity: identityOf, readNow, canMove, rows: async () => eachOnce(await rows()),
    // Where this process can't count them, as a Codex's, the core's look may. One that fails is made again by the switch's
    // check, which says so.
    commands: async (row) => (await background(row))?.count ?? (row.engine === 'codex' ? await door.look(row).then(({ commands }) => commands, () => null) : null),
  })

  // Whether the core takes requests yet: a setup's step asks it for the agents (#6140).
  let up = false
  void connected.then(() => { up = true })
  // The setups an earlier release left to bring, once the core can say where the agents are, and again after each
  // reconnection, for one a lost connection left (#6140). One run at a time; one asked meanwhile runs after it.
  let bringing = false, bringAgain = false
  async function bringSetups(): Promise<void> {
    if (bringing) { bringAgain = true; return }
    bringing = true
    try { do { bringAgain = false; await folders.setUpAll() } while (bringAgain) } finally { bringing = false }
  }
  void (async () => {
    await store.look()
    // The agents that ran before the marks were read.
    onMarked()
    if (!up) log('setups wait for the core')
    await connected
    void bringSetups()
    // What an earlier release left, once the core says where the agents are: a folder they are on is theirs until they move.
    void folders.finishRemovals(async () => eachOnce(await rows()), stoppedToDefault)
    void adding.look()
    if (ENGINES.some((engine) => store.list(engine).length > 1)) await askOthers()
  })().catch((error) => log(`folders not looked at · ${errorKind(error)}`))
  void connected.then(async () => {
    const there = await rows()
    await store.onlyAgents(there.map(({ agentId }) => agentId))
    await switcher.resume(there)
    // A Move all that was under way as the process ended goes on, to its account while that is still there.
    for (const batch of store.moves(now())) {
      const to = store.list(batch.engine).find(({ id }) => id === batch.to)
      if (to) automatic.restore(batch, to)
    }
  }).catch((error) => log(`agents not looked at · ${errorKind(error)}`))
  reconnected(() => {
    void bringSetups()
    turns.again()
    movesTurns?.again()
    updateQuestions.again()
    void goOn()
  })

  const own = (type: string, answer: ServiceRequest): ServiceRequests => ({
    // `internalOnThrow` hands on no `closed`.
    [type]: (payload, asker, closed) => internalOnThrow(type, () =>
      ownAccount(asker) ? answer(payload, asker, closed) : { error: 'OWNER_REQUIRED' })(payload, asker),
  })
  return {
    ...own('accounts_list', (payload, _, closed) => payload.labels === true
      ? payload.start !== undefined ? asks.start(payload, closed)
        : payload.agents === undefined ? labels.answer(payload) : events.answer(payload, closed)
      : payload.agentId !== undefined ? accountOn(payload.agentId) : payload.newAgents === true ? newAgents()
        // How many the automatic setting still moves, for a window that shows it as they go: from memory, no engine asked.
        : payload.left === true ? { engines: ENGINES.map((engine) => ({ engine, left: automatic.left(engine), ...movingOf(engine) })) }
          : list(payload.refresh)),
    ...own('accounts_update', update),
    ...own('accounts_add', add),
    ...own('accounts_remove', remove),
    ...own('accounts_sync', async (payload) => {
      // A limit told again that is here already changes no choice (#5999).
      const { answer, changed } = await exchange.take(payload)
      if (changed) {
        choices.again()
        limitsHeard()
      }
      toldDials()
      return { ...answer }
    }),
    ...own('accounts_choices', asking),
    ...own('accounts_switch', (payload, _, closed) => payload.label === undefined ? switchAgent(payload) : asks.answer(payload, closed)),
    ...lists.requests,
  }
}

const log = (line: string): void => console.log(`[accounts] ${line}`)
/** Whether a tap on [choice] now would go to the account [to]. */
const offers = (choice: Choice | null, to: string): boolean =>
  choice?.state.show === 'choice' && choice.state.why === undefined && choice.state.to === to
const isUnderWay = ({ show }: AccountState): boolean => show === 'moving' || show === 'waiting'
/** A switch that went through asks nothing of the person, so its agent's row says nothing of it: a line that stayed until the
 *  agent's next turn ended was found unclear, and never seemed to go (#5852). The switcher keeps it for the tools and the dials.
 *  Sent as no row from here, every app shows none for it, older ones too. So does one a Now made, as the agent is told to go
 *  on by itself (#5926, #6380): only a command that outlived the stop is said (#5869), and what waited and didn't go with it
 *  (#6398). */
const isDone = ({ show, why, survivors, messageLost, commandNotRun }: AccountState): boolean =>
  show === 'moved' && why === undefined && !survivors && !messageLost && !commandNotRun
const isEngine = (value: unknown): value is AccountEngine => ENGINES.includes(value as AccountEngine)
/** An agent that stays on the account, by a switch's reason: `busy` as its turn runs, as its switch says (#6005). With a
 *  switch's `resetsAt` and `commands` where it says them. */
type Held = { agentId: string; why: SwitchWhy; resetsAt?: unknown; commands?: unknown }
const held = ({ agentId }: AgentView, why: Held['why'], { resetsAt, commands }: Record<string, unknown> = {}): Held =>
  ({ agentId, why, ...(resetsAt === undefined ? {} : { resetsAt }), ...(commands ? { commands } : {}) })
/** Why a removal stopped: the running agents [kept] stay on the account. */
const stays = (kept: Held[]): { error: string; agents: Held[] } => ({ error: 'AGENT_STAYS', agents: kept })
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
/** How long a Move all's id may be: the Desktop's is a UUID. */
const ID_MAX = 64

/** One row an agent. The core lists the running ones, then every saved record, and from an agent's first conversation it has
 *  one of a running agent too (core/agents/bind.ts): the running row says where it is now. Not of a pane that is a shell by
 *  now: there the record alone says which account the conversation is on. */
function eachOnce(rows: readonly AgentView[]): AgentView[] {
  const agents = new Map<string, AgentView>()
  for (const row of rows) {
    const key = `${row.agentId} ${row.engine}`
    if (!agents.has(key)) agents.set(key, row)
  }
  return [...agents.values()]
}

/** The one reader of JSON and TOML, with no file as none. */
const settingsThere = (path: string): Promise<string | null> => readSettings(path).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return null
  throw error
})

/** Once [work] has ended, or [ms] are over. It goes on by itself then, and what it finds is in the next list. */
async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  try { await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, ms) })]) } finally { clearTimeout(timer) }
}

/** What failed while a list was made: one line by its kind, however many accounts it failed for. */
interface Failures {
  /** [work]'s answer, or undefined when it failed. */
  of<T>(what: string, work: Promise<T>): Promise<T | undefined>
  log(): void
}

function createFailures(): Failures {
  const counts = new Map<string, number>()
  return {
    of: (what, work) => work.catch((error) => {
      const line = `${what} · ${errorKind(error)}`
      counts.set(line, (counts.get(line) ?? 0) + 1)
      return undefined
    }),
    log: () => { for (const [line, count] of counts) log(`${line} · ${count}`) },
  }
}
