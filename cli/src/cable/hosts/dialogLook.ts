// The dialog look (#5624). A Claude Code or Codex that a person started in their own tmux, WezTerm, kitty or herdr and
// that sits at a startup dialog has run no hook yet, so no list holds it and the dial never rang. After each open-scan
// look the devices run this one: it takes the processes that look already listed, keeps the engines no listed agent
// holds (dialogCandidates), finds each one's pane through the host that made its terminal, reads that pane's visible
// screen and matches it with the engine's own screen reader. A dialog makes a row; the row leaves when the dialog does.
// Every read is bounded in count and time, and each process backs off while it shows none
// (docs/plans/2026-12-17-startup-dialogs-outside-pane-design.md). The screen is the person's: it never leaves
// readKind, in a log line, an error, a record, a row or a count.
import { basename } from 'node:path'
import type { PersonDialog } from '../../engines/facets/screen.js'
import { screenFor } from '../../engines/screens.js'
import { commandOf } from '../../lib/processTable.js'
import { BACK_OFF_MIN } from '../../lib/questionController.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { dialogLine, dialTakes, isPersonDialog } from '../dialogLines.js'
import type { Pane } from './adapter.js'
import { type DialogCandidate, dialogCandidates, listedHold } from './dialogCandidates.js'
import { UNKNOWN_APP } from './hostDetect.js'
import { observedAgentId } from './observed.js'
import { type MadeBy, parentChain, type ProcessName, readMadeBy } from './scannedApp.js'
import type { DialogFound, DialogHost, DialogMiss } from './screenRead.js'
import type { Caps, HostAgent, HostSource } from './types.js'

/** The hosts whose terminal the look finds a process's pane in by its tty or its window. herdr lists its own agents. */
export type DialogHostId = 'tmux' | 'wezterm' | 'kitty'

/** The process [pid] as its terminal's host finds its pane by it, in the [table] its maker was read from. */
export function dialogFound(pid: number, made: MadeBy, table: ReadonlyMap<number, ProcessName>): DialogFound {
  // The maker is one of the process's parents in the same table, so the window below it is in the chain.
  const chain = parentChain(pid, table)
  const at = chain.findIndex((p) => p.pid === made.maker)
  const program = basename(chain[at].executable)
  const makers = chain.slice(at, at + MAKERS).filter((p) => basename(p.executable) === program).map((p) => p.pid)
  return { pid, tty: made.tty, window: chain[at - 1].pid, makers }
}

/** An agent herdr lists with no session (herdrSource.ts): herdr's own id and pane, and whether herdr says it works. */
export interface HerdrCandidate { agentId: string; engine: 'claude' | 'codex'; pane: string; working: boolean }

export interface DialogLookDeps {
  /** The process list the open scan's last look read while a dial is there for its rows (devices.ts openScan): with none,
   *  no look. */
  processes(): Promise<readonly RunningProcess[]> | null
  /** Every process a listed agent holds: hooked or found by the scan (ObservedSource.listedPids), or Harness's own. */
  listed(): ReadonlySet<number>
  /** A listed Codex session's first served lookup runs, its client TUI not known yet (ObservedSource.codexClientUnknown):
   *  any outside Codex may be that one, so none is walked or read, and none is made a record, until it lands. */
  codexClientUnknown(): boolean
  herdr(): readonly HerdrCandidate[]
  /** A herdr pane's visible screen, cut to its bounds; null when it was not read. */
  herdrRead(pane: string): Promise<string | null>
  /** One process's terminal as ps names it (readTtyName), where the process list names none (RunningProcess.tty). */
  tty(pid: number): Promise<string | undefined>
  hosts: Readonly<Record<DialogHostId, DialogHost>>
  /** The dialog a screen shows: the engine's own screen reader's, when not given. */
  inspect?(engine: 'claude' | 'codex', screen: string): PersonDialog | null
  /** A dialog's row line: dialogLines.ts's, none for a kind it does not name, when not given. */
  lineOf?(kind: PersonDialog): string | undefined
  ring(agentId: string, requestId: string, line: string, kind: PersonDialog): void
  clear(agentId: string, requestId: string): void
  now(): number
  log(line: string): void
}

/** Screens read a look, one after another. */
export const LOOK_READS_MAX = 8
/** Terminals read a look (`ps -o tty=` of one pid each): a process and its parents up to its terminal's maker. */
export const LOOK_TTYS_MAX = 16
/** No read begins once a look has run this long: the rest wait for the next look. */
export const LOOK_MS = 20_000
/** Processes and herdr agents kept: past it, a new one is kept only once one goes, so those kept keep their back-off. */
export const RECORDS_MAX = 64
/** Processes never read (Harness's own pane, a terminal no host the look reads made), kept by pid and start alone,
 *  outside RECORDS_MAX, so none is walked again while it runs: past it the oldest is forgotten, and walked again. */
export const NEVER_MAX = 256

const MINUTE_MS = 60_000
/** Reads in a row with no dialog that close a row: a screen caught mid-redraw closes none. */
const MISSES_CLOSE = 2
/** The terminal's maker and up to three of its parents that run its program: kitty's listening socket may be a parent
 *  kitty's, as a kitty helper may make the terminal (DialogFound), and is never another program's (a `systemd --user`,
 *  an IPC socket, ssh-agent or a tmux server listening on a socket of this account), which kitty's adapter would ask. */
const MAKERS = 4
const HOSTS: readonly DialogHostId[] = ['tmux', 'wezterm', 'kitty']

type Engine = 'claude' | 'codex'
/** Why a row closed: two reads with no dialog, its process gone, a list holding it (or its pane Harness's own), the
 *  last dial gone, here and elsewhere, or herdr saying its agent works, its dialog answered. */
type Closed = 'read' | 'exit' | 'listed' | 'dial' | 'working'

interface BaseRecord {
  readonly agentId: string
  readonly engine: Engine
  /** When it is read next: at the look that made it, then on its back-off, and every look while its dialog shows. */
  dueAt: number
  /** Reads with no dialog since it was made or its row closed: its step in BACK_OFF_MIN. */
  quiet: number
  /** Reads in a row with no dialog while its row is open. */
  misses: number
  /** Dialogs it has shown: the n of its request id, so a dialog back after its row closed rings as a new one. */
  shown: number
  /** Its open row. */
  row?: { kind: PersonDialog; requestId: string; at: number }
  /** Each host and cause it has logged: once each. */
  readonly said: Set<string>
}

interface ProcessRecord extends BaseRecord {
  readonly of: 'process'
  readonly pid: number
  readonly generation: string
  /** Its terminal's host and what that host's listing is asked with, once found. */
  terminal?: { host: DialogHostId; found: DialogFound }
  /** Its pane as its host's last listing named it: what a tap on its row focuses. */
  pane?: Pane
}

interface HerdrRecord extends BaseRecord {
  readonly of: 'herdr'
  readonly pane: string
  /** herdr says it works, as its last list or change said: not read, its back-off held where it is. */
  working: boolean
}

type DialogRecord = ProcessRecord | HerdrRecord

/** One look's start and the terminals it has read. */
interface Look { start: number; ttys: number }

const processAgentId = (c: DialogCandidate): string => observedAgentId(c.engine, `process:${c.pid}:${c.generation}`)

export class DialogLook implements HostSource {
  readonly id = 'dialogs'
  /** At most RECORDS_MAX. */
  private readonly records = new Map<string, DialogRecord>()
  /** The processes never read, `<pid>:<start>`, in the order they came: at most NEVER_MAX, each until it is gone. */
  private readonly never = new Set<string>()
  /** The last look left a candidate out, past RECORDS_MAX: said once as it fills, not at each look. */
  private full = false
  private running: Promise<void> | undefined
  /** Each process's parent in the last look's list, its pids alone: what a recheck finds a listed process below. */
  private parents: ReadonlyMap<number, Pick<ProcessName, 'pid' | 'ppid'>> = new Map()
  /** Moved by clear(): a look whose process list came after it makes no records of the dial that went. */
  private epoch = 0

  constructor(private readonly deps: DialogLookDeps) {}

  /** A look; one at a time, a second call joining the one under way. */
  look(): Promise<void> {
    if (!this.running) {
      const run: Promise<void> = this.run().finally(() => {
        if (this.running === run) this.running = undefined
      })
      this.running = run
    }
    return this.running
  }

  /** A list changed: what a hook or the scan lists now, by the last look's list (listedHold), and the herdr agents herdr
   *  names or no longer lists, are dropped with their rows at once, not at the next look, and a herdr agent herdr says
   *  works closes its row. Every hook rechecks, so each list is asked only for a record that needs it. */
  recheck(): void {
    let held: ((pid: number) => boolean) | undefined
    let herdr: ReadonlyMap<string, HerdrCandidate> | undefined
    for (const r of this.records.values()) {
      if (r.of === 'herdr') this.herdrSays(r, (herdr ??= this.herdrAgents()).get(r.agentId))
      else if ((held ??= listedHold(this.parents, this.deps.listed()))(r.pid)) this.drop(r, 'listed')
    }
  }

  /** The last dial went, here and elsewhere, or the devices stop: every row closes and every record goes; a look under way
   *  rings nothing more, and the next look starts anew. The processes never read stay known, each while it runs: what made
   *  a process's terminal does not change, and the next dial's first look walks none of them again. */
  clear(): void {
    this.epoch++
    this.running = undefined
    this.parents = new Map()
    this.full = false
    for (const r of this.records.values()) this.closeRow(r, 'dial')
    this.records.clear()
  }

  /** It lists no agent: a process at a dialog is a row only, until its first hook lists it. */
  list(): HostAgent[] {
    return []
  }

  /** A process whose dialog row is open, so a tap on the row reaches its pane (#5545's route). herdr's agents are
   *  herdr's source's. */
  kept(agentId: string): HostAgent | undefined {
    const r = this.records.get(agentId)
    if (r?.of !== 'process' || !r.row) return undefined
    // A row rings only after a read of its pane, found through its terminal.
    return { id: r.agentId, engine: r.engine, name: r.engine, host: r.terminal!.host, app: UNKNOWN_APP,
      state: 'needs-you', lastActivityAt: r.row.at, unseenDone: false }
  }

  capabilities(): Caps {
    return { status: true, voice: false, focus: true, answer: false }
  }

  /** A tap on its row: its pane brought forward by its host. Nothing is typed. A focus that rejects did not open it. */
  async focus(agent: HostAgent, latest: () => boolean): Promise<boolean | 'superseded'> {
    const r = this.records.get(agent.id)
    if (r?.of !== 'process' || !r.row || !r.pane) return false
    if (!latest()) return 'superseded'
    try {
      return (await this.deps.hosts[r.terminal!.host].focus(r.pane)) === true
    } catch {
      return false
    }
  }

  /** After each wait a record is used only while it is still held: a recheck or a clear() meanwhile dropped it, and a
   *  look under way reads, rings and keeps nothing more of it. */
  private async run(): Promise<void> {
    const epoch = this.epoch
    const look: Look = { start: this.deps.now(), ttys: 0 }
    // A failed ps is no list: no candidate this look.
    const rows = await this.deps.processes()?.catch(() => null)
    // A clear() while the list was read: it would make records of the dial that went.
    if (!rows || epoch !== this.epoch) return
    // macOS cuts `comm` to 16 bytes: the whole path names kitty's and WezTerm's apps (Review Focus 2).
    const names: ProcessName[] = rows.map((row) => ({ pid: row.pid, ppid: row.ppid, executable: commandOf(row) }))
    const table = new Map(names.map((row) => [row.pid, row]))
    this.parents = new Map(rows.map(({ pid, ppid }) => [pid, { pid, ppid }]))
    // A listed Codex session whose client is being looked up may be any outside Codex: none is read this look.
    const codex = !this.deps.codexClientUnknown()
    this.update(rows, look.start, codex)
    // A herdr agent at work is not read either: herdr says it is at no dialog.
    const due = [...this.records.values()]
      .filter((r) => (r.of === 'herdr' ? !r.working : codex || r.engine !== 'codex') && r.dueAt <= look.start)
      .sort((a, b) => Number(!a.row) - Number(!b.row) || a.dueAt - b.dueAt)
    await this.findTerminals(due, names, table, new Map(rows.map((row) => [row.pid, row.tty])), look)
    const panes = await this.listPanes(due, look)
    let reads = 0
    let found = 0
    for (const r of due) {
      if (reads === LOOK_READS_MAX || !this.inTime(look)) break
      const read = this.reader(r, panes)
      if (!read || !this.holds(r)) continue
      reads++
      const kind = await this.readKind(r.engine, read)
      if (!this.holds(r)) continue
      if (kind) found++
      this.seen(r, kind, look.start)
    }
    if (reads) this.deps.log(`[dialogs] look · ${found} found · ${reads} read · ${this.deps.now() - look.start} ms`)
  }

  /** Records of processes gone, now listed or no longer herdr's to give, dropped with their rows; one made for each
   *  candidate new, due at once, while fewer than RECORDS_MAX are kept, and none for a process never read, nor for a
   *  Codex but when [codex]. */
  private update(rows: readonly RunningProcess[], start: number, codex: boolean): void {
    const live = new Set(rows.map((row) => `${row.pid}:${row.generation}`))
    for (const key of this.never) if (!live.has(key)) this.never.delete(key)
    const candidates = new Map(dialogCandidates(rows, this.deps.listed()).map((c) => [processAgentId(c), c]))
    const herdr = this.herdrAgents()
    for (const r of this.records.values()) {
      if (r.of === 'herdr') this.herdrSays(r, herdr.get(r.agentId))
      else if (!live.has(`${r.pid}:${r.generation}`)) this.drop(r, 'exit')
      else if (!candidates.has(r.agentId)) this.drop(r, 'listed')
    }
    let full = false
    const add = (r: DialogRecord): void => {
      if (this.records.size < RECORDS_MAX) this.records.set(r.agentId, r)
      else full = true
    }
    const fresh = () => ({ dueAt: start, quiet: 0, misses: 0, shown: 0, said: new Set<string>() })
    for (const [agentId, c] of candidates) {
      if (this.records.has(agentId) || this.never.has(`${c.pid}:${c.generation}`)) continue
      if (!codex && c.engine === 'codex') continue
      add({ of: 'process', agentId, engine: c.engine, pid: c.pid, generation: c.generation, ...fresh() })
    }
    for (const agent of herdr.values()) {
      if (!this.records.has(agent.agentId)) {
        const { agentId, engine, pane, working } = agent
        add({ of: 'herdr', agentId, engine, pane, working, ...fresh() })
      }
    }
    if (full && !this.full) this.deps.log('[dialogs] full')
    this.full = full
  }

  /** herdr's agents with no session, by herdr's id. */
  private herdrAgents(): Map<string, HerdrCandidate> {
    return new Map(this.deps.herdr().map((agent) => [agent.agentId, agent]))
  }

  /** What herdr says of a herdr agent: one it no longer lists, or names the session of, goes with its row; one it says
   *  works is at no dialog (it answered it), so its row closes and its back-off starts again, as at two reads with none,
   *  and it is not read while it works. Its record stays, so its back-off, its lines said and its dialogs shown hold. */
  private herdrSays(r: HerdrRecord, agent: HerdrCandidate | undefined): void {
    if (!agent) {
      this.drop(r, 'listed')
      return
    }
    r.working = agent.working
    if (!r.working || !r.row) return
    this.closeRow(r, 'working')
    r.misses = 0
    r.quiet = 0
  }

  /** A process never to be read: kept by its pid and start alone, its record dropped. */
  private forget(r: ProcessRecord): void {
    this.never.add(`${r.pid}:${r.generation}`)
    if (this.never.size > NEVER_MAX) this.never.delete(this.never.values().next().value!)
    this.drop(r, 'listed')
  }

  private drop(r: DialogRecord, why: Closed): void {
    this.records.delete(r.agentId)
    this.closeRow(r, why)
  }

  private closeRow(r: DialogRecord, why: Closed): void {
    if (!r.row) return
    this.deps.clear(r.agentId, r.row.requestId)
    this.deps.log(`[dialogs] closed · ${why}`)
    r.row = undefined
  }

  /** The terminal of each due process that has none yet, as the list names it ([known]), else through a tty read that
   *  refuses past LOOK_TTYS_MAX or LOOK_MS. One whose reads all answered and found no terminal tmux, WezTerm or kitty made is never read; one with a
   *  read refused or failed (ps past its 1 s under load) waits for the next look. */
  private async findTerminals(due: readonly DialogRecord[], names: readonly ProcessName[],
    table: ReadonlyMap<number, ProcessName>, known: ReadonlyMap<number, string | null | undefined>, look: Look): Promise<void> {
    for (const r of due) {
      if (r.of !== 'process' || r.terminal || !this.holds(r)) continue
      let unanswered = false
      const tty = (pid: number): Promise<string | undefined> => {
        const named = known.get(pid)
        if (named !== undefined) return Promise.resolve(named ?? undefined)
        if (look.ttys === LOOK_TTYS_MAX || !this.inTime(look)) {
          unanswered = true
          return Promise.reject(new Error('past the look\'s bounds'))
        }
        look.ttys++
        return this.deps.tty(pid).catch((error: unknown) => {
          unanswered = true
          throw error
        })
      }
      const made = (await readMadeBy([r.pid], names, tty, HOSTS)).get(r.pid)
      if (!made) {
        if (!unanswered) this.forget(r)
        continue
      }
      r.terminal = { host: made.host as DialogHostId, found: dialogFound(r.pid, made, table) }
    }
  }

  /** One listing a host for its due processes, in LOOK_MS: the pane each one is in. A miss is logged once a process
   *  and cause and takes a step of its back-off; Harness's own pane is never read. A listing that rejects is that host's
   *  alone: each of its processes is not read, and its error is dropped unread. */
  private async listPanes(due: readonly DialogRecord[], look: Look): Promise<ReadonlyMap<ProcessRecord, Pane>> {
    const byHost = new Map<DialogHostId, ProcessRecord[]>()
    for (const r of due) {
      if (r.of !== 'process' || !r.terminal) continue
      byHost.set(r.terminal.host, [...(byHost.get(r.terminal.host) ?? []), r])
    }
    const panes = new Map<ProcessRecord, Pane>()
    for (const [host, list] of byHost) {
      const held = list.filter((r) => this.holds(r))
      if (!held.length) continue
      if (!this.inTime(look)) break
      let listed: ReadonlyMap<number, Pane | DialogMiss>
      try {
        listed = await this.deps.hosts[host].panes(held.map((r) => r.terminal!.found))
      } catch {
        listed = new Map(held.map((r) => [r.pid, 'not read']))
      }
      for (const r of held) {
        if (!this.holds(r)) continue
        const pane = listed.get(r.pid) ?? 'no pane'
        if (typeof pane !== 'string') {
          r.pane = pane
          panes.set(r, pane)
          continue
        }
        r.pane = undefined
        this.say(r, host, pane)
        if (pane === 'harness') this.forget(r)
        else this.noDialog(r, look.start)
      }
    }
    return panes
  }

  /** How to read a record's screen this look: herdr's pane through herdr, a process's pane as its host listed it. */
  private reader(r: DialogRecord, panes: ReadonlyMap<ProcessRecord, Pane>): (() => Promise<string | null>) | undefined {
    if (r.of === 'herdr') return () => this.deps.herdrRead(r.pane)
    const pane = panes.get(r)
    return pane && (() => this.deps.hosts[r.terminal!.host].read(pane))
  }

  /** The dialog a screen shows: null for none, undefined for a read that failed. The screen goes no further: a host's
   *  read or an engine reader that throws may carry its words in the error, so a throw is a failed read and the error is
   *  dropped. */
  private async readKind(engine: Engine, read: () => Promise<string | null>): Promise<PersonDialog | null | undefined> {
    try {
      const screen = await read()
      if (screen === null) return undefined
      return this.deps.inspect ? this.deps.inspect(engine, screen) : screenFor(engine).inspect(screen).dialog
    } catch {
      return undefined
    }
  }

  /** A read's dialog: one with a line rings once, under a request id of its own, and is read every look; a kind no line
   *  names (one a screen reader adds before dialogLines.ts does) rings nothing and is said once. One the dial does not
   *  take has no row, and is read every look as well, so the dialog after it rings at the next. */
  private seen(r: DialogRecord, kind: PersonDialog | null | undefined, start: number): void {
    const host = r.of === 'herdr' ? 'herdr' : r.terminal!.host
    if (kind === undefined) this.say(r, host, 'not read')
    const line = kind ? this.lineOf(kind) : undefined
    if (kind && line === undefined) this.say(r, host, 'no line')
    if (!kind || line === undefined) {
      this.noDialog(r, start)
      return
    }
    r.misses = 0
    r.dueAt = start
    if (!dialTakes(kind)) {
      this.closeRow(r, 'read')
      return
    }
    if (r.row?.kind === kind) return
    r.shown++
    r.row = { kind, requestId: `${r.agentId}:${kind}:${r.shown}`, at: this.deps.now() }
    this.deps.ring(r.agentId, r.row.requestId, line, kind)
  }

  private lineOf(kind: PersonDialog): string | undefined {
    if (this.deps.lineOf) return this.deps.lineOf(kind)
    return isPersonDialog(kind) ? dialogLine(kind) : undefined
  }

  /** A read with no dialog, a failed one or a pane not found: an open row closes at the second in a row, and the
   *  back-off starts again at its first step; with no row, its next step. */
  private noDialog(r: DialogRecord, start: number): void {
    if (r.row && ++r.misses < MISSES_CLOSE) return
    if (r.row) {
      this.closeRow(r, 'read')
      r.misses = 0
      r.quiet = 0
    }
    r.dueAt = start + BACK_OFF_MIN[Math.min(r.quiet, BACK_OFF_MIN.length - 1)] * MINUTE_MS
    r.quiet++
  }

  /** `[dialogs] <host> · <cause>`, once a record and cause: fixed words and the host alone. */
  private say(r: DialogRecord, host: string, cause: DialogMiss | 'no line'): void {
    const said = `${host} · ${cause}`
    if (r.said.has(said)) return
    r.said.add(said)
    this.deps.log(`[dialogs] ${said}`)
  }

  private holds(r: DialogRecord): boolean {
    return this.records.get(r.agentId) === r
  }

  private inTime(look: Look): boolean {
    return this.deps.now() - look.start < LOOK_MS
  }
}
