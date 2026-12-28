/**
 * CTerm's sleeping agents on the dial (#6331, @jonmpoole's idea). CTerm ends an idle agent's process to free memory and
 * keeps its conversation, so no process, hook or scan names it. It lists them in `sleeping.json` in its own folder, each
 * agent's name to its Claude Code session: `{"alpha":"<uuid>"}`. Each is a resting row on CTerm's page under the id the
 * observed source gives the same session, so the running copy and this one are one row (registry.ts). macOS only, where
 * CTerm runs.
 *
 * Seen on CTerm 1.4.6 (2026-12-28): it renames a whole new file into place about 70 ms before it ends the process, which
 * the observed source then lists as ended for 10 s more. Waking, the session leaves the file before its process starts. So
 * a row that left the file stays until its agent has had time to run: the dial keeps an agent's place only while its id
 * is listed (select.ts DialRing). A file that cannot be read is one that names nobody: its rows stay that long too.
 *
 * The folder's watch alone would miss that very write: as a session ends or starts, a watch on its transcript closes or
 * opens, and what is made while macOS builds the process's watches anew is told to none, but looked at 5 s later
 * (folderWatch.ts). So the file is read as an agent of CTerm ends or goes, too: by then CTerm has written it.
 *
 * The file is outside text: bounded, each session held to its form here and again right before its link opens (appLink.ts),
 * each name cleaned as every outside agent's is. A log line says only fixed words and counts.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readPlainFile } from '../../lib/plainFile.js'
import { CTERM_ID } from './hostDetect.js'
import { observedAgentId } from './observed.js'
import { observedTitle } from './observedTitle.js'
import type { Caps, HostAgent, HostSource, PaneSwitch } from './types.js'

const FILE = 'sleeping.json'
/** The rows kept: the ring holds 16 (select.ts RING_PLACES), and a page's count stays true for a large team. */
export const SLEEPING_MAX = 64
export const SLEEPING_MAX_BYTES = 64 * 1024
/** How long a row that left the file is kept for its agent's first hook. */
export const WAKING_MS = 30_000
/** What the dial says for words to one. */
const ASLEEP = 'Asleep. Wake it in CTerm.'

export interface CtermSleepingDeps {
  /** CTerm's folder, in the person's home. */
  folder: string
  /** One watch on that folder (folderWatch.ts watchNearest), telling the changed entry's name when the OS gave one. Its
   *  stop. */
  watch(folders: readonly string[], changed: (file?: string) => void): () => void
  /** A timer; its cancel is returned. */
  after(ms: number, run: () => void): () => void
  /** The observed source's agents: the running copies. */
  observed(): readonly HostAgent[]
  /** A tap on that session, as the devices route it. */
  focus(session: string, agentId: string): Promise<boolean>
  canShow(session: string): boolean
  show(session: string, agentId: string): Promise<PaneSwitch>
  log(line: string): void
}

interface Row {
  session: string
  agent: HostAgent
  /** Its running copy, as last seen. */
  ran?: HostAgent
  /** It left the file: its timer's cancel. */
  leaving?: () => void
}

/** Each session the file names, with its agent's name; or the fixed words that say why it names none. */
function sleepersOf(path: string): Map<string, string> | string {
  let value: unknown
  try {
    const read = readPlainFile(path, SLEEPING_MAX_BYTES)
    if (typeof read === 'string') return read === 'long' ? 'too large' : 'not a file'
    value = JSON.parse(read.text)
  } catch (error) {
    if (error instanceof SyntaxError) return 'not a map'
    // CTerm writes no file while none sleeps.
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Map() : 'not read'
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'not a map'
  const sleepers = new Map<string, string>()
  for (const [name, session] of Object.entries(value)) {
    if (sleepers.size === SLEEPING_MAX) break
    if (typeof session !== 'string' || !CTERM_ID.test(session)) continue
    // As Claude Code writes its own, which its running copy's row goes by.
    const id = session.toLowerCase()
    if (!sleepers.has(id)) sleepers.set(id, name)
  }
  return sleepers
}

export class CtermSleepingSource implements HostSource {
  readonly id = 'cterm-sleeping'
  private readonly listeners = new Set<() => void>()
  /** By agent id, in the order they came: CTerm writes the same agents in another order from one write to the next. */
  private readonly rows = new Map<string, Row>()
  private started = false
  private unwatch: (() => void) | undefined
  /** CTerm's agents that ran at the last look. */
  private running = new Set<string>()
  /** The line last said, so the same is not said again. */
  private said: string | undefined

  constructor(private readonly deps: CtermSleepingDeps) {}

  /** Its rows are listed as it returns, so a dial's first list holds them. A Mac without CTerm's folder watches nothing. */
  start(): void {
    if (this.started) return
    this.started = true
    this.open()
  }

  /** The observed source's list changed: one of CTerm's agents that ended or went may have fallen asleep. */
  look(): void {
    const running = new Set(this.deps.observed().filter(({ app, ended }) => app === 'cterm' && !ended).map(({ id }) => id))
    const left = [...this.running].some((id) => !running.has(id))
    this.running = running
    if (left && this.started) this.open()
  }

  /** The watch held, on a folder that is there, and the file read. */
  private open(): void {
    if (!this.unwatch && existsSync(this.deps.folder)) {
      // Held before the read, so a file written between the two is still heard.
      this.unwatch = this.deps.watch([this.deps.folder], (file) => {
        if (this.unwatch && (file === undefined || file === FILE)) this.read()
      })
    }
    this.read()
  }

  stop(): void {
    this.started = false
    this.unwatch?.()
    this.unwatch = undefined
    this.said = undefined
    for (const row of this.rows.values()) row.leaving?.()
    if (this.rows.size === 0) return
    this.rows.clear()
    this.emit()
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  list(): HostAgent[] {
    return [...this.rows.values()].map(({ agent }) => ({ ...agent }))
  }

  /** Status, a tap, and a rest while CTerm is in front: no process runs it to take words or answer. */
  capabilities(): Caps {
    return { status: true, voice: false, focus: true, answer: false }
  }

  voiceRefusal(): string {
    return ASLEEP
  }

  async focus(agent: HostAgent): Promise<boolean> {
    const row = this.rows.get(agent.id)
    return row ? this.deps.focus(row.session, agent.id) : false
  }

  hasPane(agent: HostAgent): boolean {
    const row = this.rows.get(agent.id)
    return row ? this.deps.canShow(row.session) : false
  }

  async showPane(agent: HostAgent): Promise<PaneSwitch> {
    const row = this.rows.get(agent.id)
    return row ? this.deps.show(row.session, agent.id) : 'failed'
  }

  private read(): void {
    const read = sleepersOf(join(this.deps.folder, FILE))
    const sleepers = typeof read === 'string' ? new Map<string, string>() : read
    this.say(typeof read === 'string' ? read : String(sleepers.size))
    const awake = new Map(this.deps.observed().map((agent) => [agent.id, agent]))
    let changed = false
    const named = new Set<string>()
    for (const [session, name] of sleepers) {
      const id = observedAgentId('claude', session)
      named.add(id)
      const was = this.rows.get(id)
      was?.leaving?.()
      const ran = awake.get(id) ?? was?.ran
      const agent = this.agentOf(id, session, name, ran)
      if (agent.name !== was?.agent.name || agent.cwd !== was.agent.cwd) changed = true
      if (was) Object.assign(was, { agent, ran, leaving: undefined })
      else this.rows.set(id, { session, agent, ran })
    }
    for (const [id, row] of this.rows) {
      if (named.has(id)) continue
      if (this.rows.size > SLEEPING_MAX) {
        row.leaving?.()
        this.rows.delete(id)
        changed = true
        continue
      }
      row.leaving ??= this.deps.after(WAKING_MS, () => {
        this.rows.delete(id)
        this.emit()
      })
    }
    if (changed) this.emit()
  }

  /** Named as the agent was while it ran, so it keeps one name asleep and awake; one asleep since before this dial came is
   *  named as CTerm names it. */
  private agentOf(id: string, session: string, name: string, ran: HostAgent | undefined): HostAgent {
    return {
      id,
      engine: 'claude',
      sessionId: session,
      name: ran?.name ?? observedTitle(name) ?? 'claude',
      ...(ran?.cwd !== undefined && { cwd: ran.cwd }),
      host: 'cterm',
      app: 'cterm',
      state: 'idle',
      unseenDone: false,
      resting: true,
      // 0: not known, which the ring counts from when the row came.
      lastActivityAt: ran?.lastActivityAt ?? 0,
    }
  }

  private say(what: string): void {
    if (what === this.said || (what === '0' && this.said === undefined)) return
    this.said = what
    this.deps.log(`[cterm] sleeping · ${what}`)
  }

  /** Each listener on its own: one that throws keeps no other from hearing. */
  private emit(): void {
    for (const listener of [...this.listeners]) {
      try { listener() } catch { /* said by the listener's own guard */ }
    }
  }
}
