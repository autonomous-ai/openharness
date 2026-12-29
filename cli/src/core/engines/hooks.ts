/**
 * The engines' own hooks: which registered agent a hook belongs to, what a SessionEnd means, and
 * installing every engine's hooks so they call this daemon.
 *
 * Moved verbatim out of `runForeground` (the core boundary, step 12: docs/design/2026-10-03-harnessd.md).
 */
import { engineHooks } from '../../engines/hooks.js'
import { sessionStoreContracts } from '../../engines/sessionStoreContracts.js'
import { chooseHookAgent, type HookServerHandlers, type TableRefusal } from '../../hookServer.js'
import { confirmHomes, recoverEngineHomes } from '../../lib/engineHomes.js'
import { createHomeAdoptions } from './homeAdoptions.js'
import * as nativeHooks from '../../engines/nativeHooks.js'
import { missingHookScript } from '../../engines/kit/notifyHooks.js'
import type { NativeHookOptions } from '../../engines/kit/nativeLocations.js'
import type { OpencodeLaunchSnapshot } from '../../engines/launchControl.js'
import { errorKind, sid } from '../../lib/log.js'
import type { registry, RegisteredSession } from '../../lib/registry.js'
import { validTerminalRuntime } from '../../lib/registry.js'
import { IdentityReadUnavailable } from '../../engines/kit/identityScan.js'
import { processRows } from '../../lib/terminalAgentDiscovery.js'
import type { ProcessRow } from '../../lib/processTable.js'
import { sameProcessIdentity } from '../../lib/terminalRuntime.js'
import type { TerminalAgentReconciler } from '../../lib/terminalAgentReconciler.js'
import type { TerminalRuntimeRef } from '../../lib/terminalTypes.js'

type ResolveHookAgent = NonNullable<HookServerHandlers['resolveHookAgent']>

export interface EngineHookDeps {
  /** Only the core's short pane dispatch/commit, never service preparation or an engine watch. */
  panePending?: (agentId: string) => Promise<unknown> | undefined
  /** A tmux hint names a tmux pane; without tmux there is nothing it can point at. */
  tmuxBackend: unknown
  /** A ptyhost hint names a pane of the Harness PTY host; without that backend there is nothing it can point at. */
  ptyHostBackend?: unknown
  agentReconciler: Pick<TerminalAgentReconciler, 'triggerHint' | 'nudge' | 'activity'>
  registry: Pick<typeof registry, 'byRuntimeEngine' | 'byAgent'>
  syncSession: (row: RegisteredSession) => void
}

/**
 * The longest a hook waits for the agent on its pane to record the process it came from. Every relaunch
 * starts its engine before it records it: a resume looks for the process every 250ms, a create or a
 * fork backs off to 750ms, and a restart finds it the same way and then probes it, twice over when it
 * falls back to a new conversation (two 8s discovery budgets, swap.ts). The hook itself is answered
 * before the wait (`onWait`): its engine waits on it, and its client gives up on a reply after 500ms
 * (hook/notify.mjs), so only the daemon's record waits.
 */
export const PROCESS_RECORD_WAIT_MS = 20_000
/** How often a waiting hook reads the rows on its panes again: memory, not a process table. */
const PROCESS_RECORD_POLL_MS = 100
/**
 * The shortest pause before the process table is read again for hooks that could not read it. The pause is as long as
 * the last read took when that is longer: a `ps` that failed past its 3 s on a busy computer is not run back to back.
 */
export const PROCESS_TABLE_REREAD_MIN_MS = 250
/** A refusal for an unread table is said at most once in this long, as an unbound hook is (hookServer.ts). */
const TABLE_REFUSAL_LOG_MS = 60_000
/**
 * The most hooks that wait for the process table at once; one over it is refused at once by name. Each holds a small
 * closure for up to 20 s; 256 is what the core already lets wait behind sessions (`SESSION_HOOK_WAIT_BOUNDS.total`).
 */
export const PROCESS_TABLE_WAITERS_MAX = 256

type HookQuery = Parameters<ResolveHookAgent>[0]

/**
 * The table waits of one resolution: said once at the first, and all of them over within 20 s of it. Each wait gave
 * itself a fresh 20 s, and a resolution waited 45 s and more while its session's later hooks were held behind it.
 */
interface TableWait { readonly said?: () => void; until?: number }

/** Which agent holds a pane, and the process it has recorded: what a waiting hook watches change. */
const recordKey = (session: RegisteredSession | undefined): string =>
  session ? `${session.agentId}\u0000${session.processIdentity?.pid ?? ''}\u0000${session.processIdentity?.startMarker ?? ''}` : ''

export function createEngineHooks(deps: EngineHookDeps) {
  const { ptyHostBackend, agentReconciler, registry, panePending, syncSession } = deps

  // One read of the table for every hook at a time, and while any hook waits for one, one each pause: however many
  // hooks wait, a busy computer runs one more `ps` a pause at most (#6395).
  let tableRead: Promise<ProcessRow[] | null> | null = null
  let lastReadMs = 0
  let tableWaiters = 0
  let lastTableRefusalAt = -Infinity
  // When the full wait was last said, and the hooks refused for it since: said once a minute, with how many.
  const fullSaid = { at: -Infinity, hooks: 0 }
  /** Whether the wait is full; when it is, the refusal is counted and said once a minute. */
  const waitFull = (engine: string): boolean => {
    if (tableWaiters < PROCESS_TABLE_WAITERS_MAX) return false
    fullSaid.hooks++
    if (performance.now() - fullSaid.at >= TABLE_REFUSAL_LOG_MS) {
      console.warn(`[hooks] ${engine} hook refused · ${PROCESS_TABLE_WAITERS_MAX} hooks already wait for the process table · ${fullSaid.hooks}`)
      Object.assign(fullSaid, { at: performance.now(), hooks: 0 })
    }
    return true
  }
  const readNow = (): Promise<ProcessRow[] | null> => {
    if (tableRead) return tableRead
    const started = performance.now()
    const read = tableRead = processRows()
    // Beside the read, not after it: a hook copies the rows it arrived with in the same turn they come.
    const done = () => {
      lastReadMs = performance.now() - started
      tableRead = null
    }
    read.then(done, done)
    return read
  }
  const pauseMs = () => Math.max(PROCESS_TABLE_REREAD_MIN_MS, lastReadMs)
  const readPaced = (): Promise<ProcessRow[] | null> => tableRead ??= (async () => {
    await new Promise((resolve) => { setTimeout(resolve, pauseMs()).unref() })
    // The pause ends here; the read itself is shared the same way.
    tableRead = null
    return readNow()
  })()
  /** A hook's read of the table: joins the paced one while a hook waits, so a new hook adds no read of its own. */
  const readTableOnce = () => tableWaiters ? readPaced() : readNow()

  /**
   * [first] when it is a table; else waits for one, read again on the shared pace, until one comes or the bound of a
   * record wait has passed, counted from the resolution's first wait (`wait`). "Could not look" is answered by its own
   * name: refused as no agent of this caller, a finished agent's Stop was dropped and its turn stayed Working on every
   * screen (#6395). Over the bound on how many wait, refused at once as `'full'`.
   */
  const readTable = async (first: ProcessRow[] | null, engine: string, wait: TableWait): Promise<ProcessRow[] | TableRefusal> => {
    if (first) return first
    if (waitFull(engine)) return 'full'
    const began = performance.now()
    if (wait.until === undefined) {
      wait.until = began + PROCESS_RECORD_WAIT_MS
      wait.said?.()
    }
    const until = wait.until
    let reads = 1
    // A read that outlasts the bound is left to the hooks still waiting for it: this one's wait ends at the bound.
    let expire: NodeJS.Timeout | undefined
    // A wait that begins past the bound (after a process-record wait) ends at once: a negative timer warns in Node 24.
    const expired = new Promise<null>((resolve) => { expire = setTimeout(resolve, Math.max(0, until - began), null) })
    tableWaiters++
    try {
      // No read begins whose pause alone would end past the bound: it would run a `ps` no hook waits for.
      while (performance.now() + pauseMs() <= until) {
        const rows = await Promise.race([readPaced(), expired])
        reads++
        if (rows) {
          // Said as the table comes, before the hook is judged by it: an `unmatched` line may follow.
          console.log(`[hooks] ${engine} hook: process table read after ${Math.round(performance.now() - began)} ms · ${reads} reads`)
          return rows
        }
      }
    } finally {
      tableWaiters--
      clearTimeout(expire)
    }
    if (performance.now() - lastTableRefusalAt >= TABLE_REFUSAL_LOG_MS) {
      lastTableRefusalAt = performance.now()
      console.warn(`[hooks] ${engine} hook refused · process table unread for 20 s · read ${reads} times`)
    }
    return 'unread'
  }

  /**
   * The agents on the hinted panes: those whose recorded process the caller descends from, the rest,
   * and of the rest those with no live process recorded at all (none yet, or one that has exited).
   * `ancestry` is the hook's own process and those it descends from, read as the hook arrived
   * (`resolveHookAgent`); `rows`, the process table to judge the recorded processes by.
   */
  const matchCaller = (resolved: TerminalRuntimeRef[], engine: HookQuery['engine'], ancestry: ReadonlyMap<number, ProcessRow>, rows: ProcessRow[]) => {
    const recordedAlive = (session: RegisteredSession): boolean => {
      const recorded = session.processIdentity
      return !!recorded && rows.some((row) => sameProcessIdentity(row, recorded))
    }
    const callerBelongsTo = (session: RegisteredSession): boolean => {
      const expectedPid = session.processIdentity?.pid
      const original = expectedPid && ancestry.get(expectedPid)
      return !!original && sameProcessIdentity(original, session.processIdentity)
    }
    const candidates = new Map<string, RegisteredSession>()
    /**
     * Agents the hint points at whose ancestry we could NOT confirm.
     *
     * Caller ancestry is the strongest evidence and stays the first choice, but it assumes every engine
     * spawns its hook from inside its own process tree — and Cursor does not. Measured on both
     * backends: `agent` in a pane registers fine, then every one of its hooks is rejected because the
     * process that POSTs is not a descendant of the pane's engine, so no session ever binds.
     *
     * Keep that exception specific to Cursor. A delayed hook from an exited process can still name
     * a pane now owned by its replacement; the pane and hook credential alone cannot prove that a
     * Codex (or other engine's) old transcript belongs to the new process.
     */
    const onHintedRuntime = new Map<string, RegisteredSession>()
    const unrecorded: RegisteredSession[] = []
    for (const runtime of resolved) {
      const live = registry.byRuntimeEngine(runtime, engine)
      if (!live) continue
      // The caller resumes after this async function returns. Capture at the
      // ancestry check, before that continuation can observe a replacement row.
      const candidate = structuredClone(live)
      if (callerBelongsTo(candidate)) candidates.set(candidate.agentId, candidate)
      else {
        onHintedRuntime.set(candidate.agentId, candidate)
        // A reused PID is positive evidence of another process, not an unrecorded launch.
        if (!recordedAlive(candidate) && !ancestry.has(candidate.processIdentity?.pid ?? 0)) unrecorded.push(candidate)
      }
    }
    return { candidates, onHintedRuntime, unrecorded }
  }

  /** Resolves when the row on any of these panes records another process (or another agent takes the
   *  pane), or when the wait is over. */
  const recordChanged = async (resolved: TerminalRuntimeRef[], engine: HookQuery['engine']): Promise<void> => {
    const before = resolved.map((runtime) => recordKey(registry.byRuntimeEngine(runtime, engine)))
    // On the monotonic clock: a wall clock stepped forward (a wake, an NTP correction: round 29) ended
    // the wait at its next poll and dropped the hook, and one stepped back kept it polling for the step.
    const deadline = performance.now() + PROCESS_RECORD_WAIT_MS
    while (performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, PROCESS_RECORD_POLL_MS))
      if (resolved.some((runtime, i) => recordKey(registry.byRuntimeEngine(runtime, engine)) !== before[i])) return
    }
  }

  /** The table for an engine's own check of a hook's caller (engines/<name>/contract.ts), read and waited for as a hook's. */
  const readProcessTable: NonNullable<HookServerHandlers['readProcessTable']> = async (engine, onTableWait) =>
    readTable(await readTableOnce(), engine, { said: onTableWait })

  const resolveHookAgent: ResolveHookAgent = async ({ engine, runtimeHints, callerPid, bySessionPane = false, onWait, onTableWait, tableWaitBegan }) => {
    if (!callerPid) return null
    // While the wait is full the table has stayed unread since the last of those hooks came: one more would join the
    // paced read and wait with them, so it is refused before it reads at all.
    if (waitFull(engine)) return 'full'
    // Said once and bounded once, however many of the reads below have to wait for a table: from an engine's own check
    // of the caller that waited first, if one did, which said it.
    const tableWait: TableWait = { said: onTableWait, until: tableWaitBegan === undefined ? undefined : tableWaitBegan + PROCESS_RECORD_WAIT_MS }
    // Who the hook came from, read as it arrives. A caller that exits with its hook (its 500ms, or `onWait`'s
    // answer) is gone after the reconcile pass or the wait, and a restart's new conversation was then never
    // bound (e2e/updates.e2e.ts, on Linux at the time). On Linux the hook now names the nearest ancestor that
    // outlives it (hook/notify.mjs hookCallerPid), and macOS's /bin/sh execs the hook, so on both the caller
    // is alive. Windows still needs this read: Codex and Copilot run their hook through PowerShell, Command
    // Code through cmd.exe, a shell that is the hook's parent and exits with it. The read only narrows that
    // window: a core held past the shell's exit starts it too late (e2e/stallHook.e2e.ts).
    const arrival = readTableOnce().then(rows => rows?.map(row => ({ ...row })) ?? null)
    const resolved: TerminalRuntimeRef[] = []
    for (const hint of runtimeHints ?? []) {
      if (hint.backend === 'tmux') { if (deps.tmuxBackend) resolved.push({ backend: 'tmux', paneId: hint.paneId }) }
      else {
        // Held to the registry's own rule for a ptyhost runtime (`p<n>` instance, `%<n>` pane): a hint that is
        // not one is ignored, as a hint for a backend that is not configured is.
        const runtime = { backend: 'ptyhost' as const, instance: hint.instance, paneId: hint.paneId }
        if (ptyHostBackend && validTerminalRuntime(runtime)) resolved.push(runtime)
      }
    }
    // A pass that outran its deadline has not yet opened the agent a hook from a new engine belongs to.
    let overdue = false
    for (const runtime of resolved) {
      try { if (!await agentReconciler.triggerHint(runtime, engine)) overdue = true }
      catch (error) {
        if (!(error instanceof IdentityReadUnavailable)) throw error
        // A pane commit can supersede discovery's observation, or the process it observed change before it could
        // publish it. Match fresh evidence through the existing wait. Answered 500, the hook client wrote the
        // registry itself while this daemon ran, and the agent it replaced never bound (e2e/scale.e2e.ts).
        overdue = true
        console.log(`[hooks] reconciliation held · ${errorKind(error)} · checking current process evidence`)
      }
    }

    let first = await arrival
    // A `ps` already running (processRows shares it) may predate the hook's process; the next read has it.
    if (first && !first.some((row) => row.pid === callerPid)) first = await readTableOnce()
    const table = await readTable(first, engine, tableWait)
    if (typeof table === 'string') return table
    const parents = new Map(table.map(row => [row.pid, row]))
    const ancestry = new Map<number, ProcessRow>()
    // By its session's pane, the caller's processes are the shared gateway's: no evidence for any pane.
    if (!bySessionPane) for (let pid = callerPid; pid > 0 && !ancestry.has(pid);) {
      const row = parents.get(pid)
      if (!row) break
      ancestry.set(pid, { ...row })
      pid = row.parentPid
    }

    let found = matchCaller(resolved, engine, ancestry, table)
    let choice = chooseHookAgent([...found.candidates.values()], [...found.onHintedRuntime.values()], engine, bySessionPane)
    // Every relaunch starts its engine before it records the new process — create, fork, resume, a
    // restart and the new conversation it falls back to, a retarget — so a SessionStart in between came
    // from a pid no agent had yet, and was dropped. A resumed Codex agent then never showed its turns
    // (round 23), and a restart's new conversation was never bound (round 24). While the agent on the
    // hook's pane has no live process recorded, the hook now waits for it to record one, and is matched
    // again against that: one rule for every relaunch, with nothing for any of them to remember to do.
    // So does one that came while discovery was too slow to open its agent: the agent appearing on the
    // pane is a change of its record too.
    if (!choice.agent && choice.reason === 'none' && (found.unrecorded.length || overdue)) {
      onWait?.()
      await recordChanged(resolved, engine)
      const rows = await readTable(await readTableOnce(), engine, tableWait)
      if (typeof rows === 'string') return rows
      found = matchCaller(resolved, engine, ancestry, rows)
      choice = chooseHookAgent([...found.candidates.values()], [...found.onHintedRuntime.values()], engine, bySessionPane)
    }
    // Cursor may admit a unique runtime without recorded ancestry. A hook from the engine just
    // dispatched there must not rewrite its row before that pane operation has committed its route.
    // Acknowledge now, as before the wait above: the engine waits on its hook.
    for (;;) {
      const pending = choice.agent && panePending?.(choice.agent.agentId)
      if (!pending) break
      onWait?.()
      try { await pending } catch { return null }
      const rows = await readTable(await readTableOnce(), engine, tableWait)
      if (typeof rows === 'string') return rows
      found = matchCaller(resolved, engine, ancestry, rows)
      choice = chooseHookAgent([...found.candidates.values()], [...found.onHintedRuntime.values()], engine, bySessionPane)
    }
    const { candidates } = found
    if (choice.agent) {
      if (choice.reason === 'runtime') {
        console.log(bySessionPane
          ? `[hooks] ${engine} hook from its shared gateway accepted on its session's pane · agent=${sid(choice.agent.agentId)}`
          : `[hooks] ${engine} hook accepted on runtime evidence alone`
            + ` · agent=${sid(choice.agent.agentId)} · caller=${callerPid} is outside that engine's process tree`)
      }
      return choice.agent
    }
    // Say WHY, once per rejected hook. "no_matching_engine_process" alone sent two people down the
    // wrong path already: the interesting question is never "did it match" but which of the three
    // gates closed — no runtime resolved from the hint, no registered agent on that runtime, or the
    // hook's own process is not a descendant of the engine we registered.
    const onRuntime = resolved.map((runtime) => registry.byRuntimeEngine(runtime, engine)).filter(Boolean)
    console.log(`[hooks] unmatched ${engine} hook${bySessionPane ? ' · from its shared gateway, by its session\'s pane' : ''}`
      + ` · hints=${(runtimeHints ?? []).map((hint) => `${hint.backend}:${hint.paneId}`).join(',') || 'none'}`
      + ` · resolvedRuntimes=${resolved.length} · agentsOnRuntime=${onRuntime.length}`
      + ` · callerPid=${callerPid}${onRuntime.length && !candidates.size ? ' · caller is not a descendant of that engine process' : ''}`
      + `${candidates.size > 1 ? ` · ambiguous (${candidates.size} candidates)` : ''}`)
    return null
  }

  // SessionEnd describes the mutable engine session, never process lifetime. Reconcile now; discovery
  // decides whether the agent still exists from terminal inventory + ps. And once more within the activity
  // period: the engine runs this hook itself, so the first pass mostly sees it still there (#5674).
  const onSessionEnd = (_sessionId: string, _reason: string | undefined): void => {
    agentReconciler.nudge()
    agentReconciler.activity()
  }
  const onAdmissionHeld = (id: string, reason: string | undefined): void => {
    const row = registry.byAgent(id)
    if (!row) return
    if (reason) row.admissionHold = reason
    else delete row.admissionHold
    syncSession(row)
  }
  return { resolveHookAgent, readProcessTable, onSessionEnd, onAdmissionHeld }
}

/**
 * OpenCode's plugin, installed again before an OpenCode spawn (core/agents/create.ts): OpenCode may have moved
 * from 1.x to 2.x under a running daemon, and its new TUI must not find the old server plugin. Installation
 * never depends on loading its optional interpreter.
 */
export async function installOpencodePluginBeforeSpawn(port: number, snapshot?: OpencodeLaunchSnapshot): Promise<boolean> {
  return await (snapshot ? nativeHooks.installOpencodePlugin(port, snapshot) : nativeHooks.installOpencodePlugin(port)) !== false
}

export interface InstallEngineHooksOptions {
  /** Only these engines' hooks (`HOOK_INSTALL_ENGINES`); every engine's when absent. */
  only?: ReadonlySet<string> | null
  /** The daemon's own environment, for the homes it moves; `process.env` when absent. */
  environment?: NodeJS.ProcessEnv
  /** The login shell's environment, when it has been read (`warmLoginShellEnvironment`). */
  loginShell?: Promise<NodeJS.ProcessEnv>
}

/**
 * The other engines' declarations are installed in their original order, without an optional import.
 */
const OTHER_INSTALLERS: Array<[string, (port: number, options: NativeHookOptions) => void | boolean | Promise<unknown>]> = [
  ['cursor', nativeHooks.installCursorHooks],
  ['opencode', (port, options) => nativeHooks.installOpencodePlugin(port, undefined, options)],
  ['kilo', nativeHooks.installKiloPlugin],
  ['pi', nativeHooks.installPiExtension],
  // A self-update refreshes plugin files here; running engine processes pick them up according to each
  // vendor's own plugin reload lifecycle.
  ['amp', nativeHooks.installAmpPlugin],
  ['hermes', (port, options) => nativeHooks.installHermesHooks(port, undefined, options)],
  ['devin', nativeHooks.installDevinHooks],
  ['commandcode', nativeHooks.installCommandCodeHooks],
  ['grok', nativeHooks.installGrokHooks],
  ['agy', nativeHooks.installAgyHooks],
  ['copilot', nativeHooks.installCopilotHooks],
]

/**
 * Install every engine's hooks with the port the local server actually bound.
 *
 * One vendor at a time, each behind its own guard: these write into thirteen different settings
 * files owned by thirteen different CLIs, and one that is malformed, read-only or mid-write is not
 * a reason for the other twelve to go uninstalled — let alone for the daemon not to come up.
 *
 * Core starts this after readiness. Every launch separately confirms the hooks it
 * needs; an unrelated vendor's disk or version probe cannot delay control. The
 * controller is returned immediately so shutdown can revoke every pending write.
 * `settled` observes this initial pass, never readiness. It does not reject.
 */
export function installEngineHooks(port: number, options: InstallEngineHooksOptions = {}): { close(): void; settled: Promise<void> } {
  const pending: Promise<void>[] = []
  const hookStep = (vendor: string, install: () => void | boolean | Promise<unknown>): void => {
    if (options.only && !options.only.has(vendor)) return
    const skipped = (why: string) => { console.warn(`[hooks] ${vendor} install skipped · ${why}`) }
    const failed = (error: unknown) => skipped(errorKind(error))
    // An installer stopped by a missing notify.mjs has said so in its own line (kit/notifyHooks.ts hooksNotInstalled); a
    // generic second line for the same failure only buried it (#3954 review).
    const unavailable = () => { if (!missingHookScript(vendor)) skipped('native hook preparation is unavailable') }
    try {
      const result = install()
      if (result === false) unavailable()
      else if (result && typeof result !== 'boolean') pending.push(result.then(answer => {
        if (answer === false) unavailable()
      }, failed))
    } catch (error) { failed(error) }
  }
  // The homes the person moved (lib/engineHomes.ts, by each engine's declared session store) get the hooks
  // too: every one adopted before, those the daemon's own environment names, and those of the login shell
  // every engine is launched through once it has been read. That read is never waited on (cli.ts), so an
  // engine started in the first seconds of a daemon's very first start with a moved home may miss its first hook.
  const adoptions = createHomeAdoptions({
    read: recoverEngineHomes,
    confirm: confirmHomes,
    install: async (engine, home) => {
      if (options.only && !options.only.has(engine)) return
      // The hold line prints only the error's kind (homeAdoptions.ts), so the code is what names the engine there.
      if (!await engineHooks[engine].installIn(port, home, { current: adoptions.current })) {
        throw Object.assign(new Error(`${sessionStoreContracts[engine].product} hook preparation is unavailable`), { code: `${engine.toUpperCase()}_HOOKS_UNAVAILABLE` })
      }
      console.log(`[hooks] ${sessionStoreContracts[engine].product} hooks installed in its adopted home`)
    },
    held: reason => {
      if (reason) console.warn(`[hooks] home adoption held · ${reason}`)
      else console.log('[hooks] home adoption recovered')
    },
  })
  adoptions.submit(options.environment ?? process.env)
  void options.loginShell?.then(adoptions.submit, error => console.warn(`[hooks] login-shell homes unavailable · ${errorKind(error)}`))
  const nativeOptions = { current: adoptions.current }
  for (const [engine, hooks] of Object.entries(engineHooks)) hookStep(engine, () => hooks.install(port, nativeOptions))
  for (const [vendor, install] of OTHER_INSTALLERS) hookStep(vendor, () => install(port, nativeOptions))
  return { close: adoptions.close, settled: Promise.all(pending).then(() => {}) }
}
