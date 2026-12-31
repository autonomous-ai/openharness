/**
 * The way the dial's words go into a Muse Code that runs in a terminal of the person's own. On Windows, whatever terminal
 * that is: `harness-pty type` attaches to the console of that one process, looks that Muse's input box stands empty, writes
 * the words, looks again, and presses Enter (pty/src/typing.rs). It types only into the very process given: its pid, its
 * start and its program. On macOS and Linux only in a terminal that made Muse's own tty, shows us its screen and takes a
 * paste (museTerminal.ts); in any other a Muse takes no words. Here, before either: Muse's own record or hook and the
 * process must both say it is that Muse, and its log and the source that its turn is over; it types only while that log
 * is as it was read here. What cannot be told is not typed. One never prompted, listed on Windows alone, has no record or
 * log: its own process alone must be the one listed, and the helper takes Muse's welcome alone above the box for its rest.
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { shownOneLine } from '../../lib/cleanText.js'
import { errorKind } from '../../lib/log.js'
import { probeVersionLine } from '../../lib/ptyHost/launch.js'
import { UUID } from '../../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import type { HostAdapter, Pane, Place } from './adapter.js'
import { isMuse, type MuseOpened, startedBy, type MuseStands, unprompted } from './museOpen.js'
import { type BoxTerminal, type NotTyped, typeInBox } from './museTerminal.js'
import type { DialogFound } from './screenRead.js'
import type { TabProcess } from './tabsType.js'
import type { AdapterRefusal, TypeResult } from './types.js'

/** Its adapter's id: the one a Muse's words go by (observed.ts words). */
export const MUSE_CONSOLE = 'muse'
/** All the time the helper may take, which it is told: a long message is seconds in the box on a slow computer. It answers
 *  by then; ENDS_MS later it is ended, and nobody knows whether it typed. */
const TYPE_MS = 20_000
const ENDS_MS = 1_000
/** The most words the helper reads (pty/src/typing.rs). */
const WORDS_MAX_BYTES = 4 * 1024
/** Muse writes the last of a turn up to half a second after its Stop, and takes a queued prompt then (1.5.5, measured): its
 *  log has stood still this long before anything is typed. Waited for twice at most. */
const STILL_MS = 1_000
const WAITS = 2
/** The messages kept as typed, so that one that comes twice goes in once, as the helper keeps its own. */
const TYPED_KEPT = 200
/** What Muse takes for its own (1.5.5, measured): a first letter for a command, a shell line, a file, a note or its help, and
 *  an `@` at any word's start, which opens a file list that Enter would choose from. `a@b.c` is words. */
const COMMAND = /^[/!#?]|(?:^|\s)@/
const AS_COMMAND: AdapterRefusal = 'Muse takes that as a command. Type it there.'
const LONG: AdapterRefusal = 'Too long. Say it shorter.'
/** A key types one UTF-16 unit, and these have two. */
const EMOJI = /[\u{10000}-\u{10ffff}]/u
/** By its log or its screen, while the devices know of no turn: a shell line of the person's, or what cannot be told. Held for
 *  its prompt, the words would wait for a change that never comes. */
const NOT_READY: TypeResult = { refused: 'Muse is not ready. Type it there.' }
/** None of its own yet since it was opened, made or taken up (`/resume`): its log has no turn to say it is over. */
const NEXT: TypeResult = { refused: 'Type the next prompt in Muse.' }
const UNSEEN: AdapterRefusal = "Muse's screen can't be read. Type it there."
/** Keys went, or may have: said as not sent, the person would send it again and Muse would have it twice. */
const MAYBE: TypeResult = { refused: 'It may be in already. Check it in Muse.' }
/** Each reason the helper gives (pty/src/typing.rs Refused), and the terminals' way (NotTyped), and what the dial hears;
 *  `false`: it did not answer, and nothing was typed. */
const ANSWERS: Readonly<Record<string, TypeResult>> = {
  working: NOT_READY,
  busy: { refused: 'Muse has a draft open. Send or clear it.' },
  mixed: { refused: "It's in Muse's box, with more. Check it there." },
  command: { refused: AS_COMMAND },
  long: { refused: LONG },
  // Typed whole, and no Enter.
  left: { refused: "It's in Muse's box. Press Enter there." },
  part: { refused: "Part of it is in Muse's box. Clear it there." },
  unread: { refused: UNSEEN },
  console: { refused: UNSEEN },
  // The same message, typed before.
  again: MAYBE,
  failed: MAYBE,
  unconfirmed: MAYBE,
  // Said plainly, not as no answer: nothing takes words there any more.
  gone: { refused: 'Muse has ended. Check its terminal.' },
  empty: false,
  late: false,
} satisfies Record<NotTyped, TypeResult> & Record<string, TypeResult>

export interface MuseConsoleDeps {
  platform: NodeJS.Platform
  /** `harness-pty`; null when none is installed. */
  binary(): string | null
  /** What that build can do; null when it did not say. */
  features(binary: string): Promise<readonly string[] | null>
  /** The process a session's own record names, or its hooks and its log, by the machine's [rows], and since when
   *  (museOpen.ts). */
  record(sessionId: string, rows: readonly RunningProcess[]): Promise<Pick<MuseOpened, 'pid' | 'at' | 'unsure'> | null>
  /** Whether a session stands at its prompt, by its log (museOpen.ts museStands). */
  stands(sessionId: string): Promise<MuseStands | 'working' | null>
  after(ms: number, then: () => void): void
  /** The machine's processes, on Windows with each one's start. */
  processes(): Promise<readonly (RunningProcess & { startMarker?: string })[]>
  /** Runs the helper with [words] on its input: what it printed, NOT_RUN, or null when it broke off: it may have typed. */
  run(binary: string, args: readonly string[], words: string): Promise<string | typeof NOT_RUN | null>
  /** The terminals of macOS and Linux that type into a Muse's box, by the host that makes their ttys (Place.ptyOwner). */
  terminals: Readonly<Record<string, BoxTerminal>>
  /** The host that made a process's own tty, and the process as that host finds its pane by it; none when it is no host of
   *  [terminals]. */
  madeIn(pid: number): Promise<{ host: string; found: DialogFound } | undefined>
  /** A process's tty, groups and start (tabsType.ts readTabProcess). */
  process(pid: number): Promise<TabProcess | undefined>
  /** Whether a process of that number runs. */
  alive(pid: number): boolean
  now(): number
  log(line: string): void
}

/** The helper's version line, which lists what it can do. */
export async function helperFeatures(binary: string): Promise<readonly string[] | null> {
  const said = await probeVersionLine(binary).catch(() => null) as { features?: unknown } | null
  return Array.isArray(said?.features) ? said.features.filter((name): name is string => typeof name === 'string') : null
}

/** The helper never began, or refused how it was called (its exit 2): no key went. */
export const NOT_RUN = Symbol('not run')

/** The helper run hidden, the words on its input alone: a command line can be read by other programs. */
export function runHelper(binary: string, args: readonly string[], words: string): Promise<string | typeof NOT_RUN | null> {
  return new Promise((done) => {
    const child = execFile(binary, [...args], { encoding: 'utf8', timeout: TYPE_MS + ENDS_MS, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout) => { done(!error ? stdout : error.code === 2 || typeof error.code === 'string' && error.syscall?.startsWith('spawn') ? NOT_RUN : null) })
    // One that ended before it read them says so by its end.
    child.stdin?.on('error', () => {})
    child.stdin?.end(words)
  })
}

/** How long until its log has stood still for STILL_MS; none where it does not stand at its prompt. */
const unsettled = (stands: MuseStands | 'working' | null): number =>
  stands === null || stands === 'working' ? 0 : Math.max(0, Math.min(STILL_MS, STILL_MS - stands.still))

export function createMuseConsoleAdapter(deps: MuseConsoleDeps): HostAdapter {
  const windows = deps.platform === 'win32'
  // Elsewhere than on Windows: the messages typed, the oldest first, and the sessions being typed into.
  const typed = new Set<string>()
  const typing = new Set<string>()
  const claim = (message: string): boolean => {
    if (typed.has(message)) return false
    typed.add(message)
    if (typed.size > TYPED_KEPT) typed.delete(typed.values().next().value!)
    return true
  }
  /** Types into the pane the terminal that made its tty has for that very Muse: its process [own], read before its record
   *  and its row said it is one, and its log as it [stands]. */
  const inTerminal = async (sessionId: string, pid: number, own: TabProcess, stands: MuseStands, words: string,
    atPrompt: () => boolean, claimed: () => boolean): Promise<true | NotTyped> => {
    const made = await deps.madeIn(pid)
    const terminal = made && Object.hasOwn(deps.terminals, made.host) ? deps.terminals[made.host] : undefined
    const pane = terminal && (await terminal.dialogPanes([made!.found])).get(pid)
    // Its pane was found by that tty.
    if (!terminal || !pane || typeof pane === 'string' || `/dev/${made!.found.tty}` !== own.tty) return 'unread'
    return typeInBox(words, {
      pane: { screen: () => terminal.boxScreen(pane), paste: (said, still) => terminal.paste(pane, said, still), enter: (still) => terminal.enter(pane, still) },
      async holds() {
        // Asked once more where it was not read: a busy computer's `ps` that timed out is no end of Muse.
        const now = await deps.process(pid) ?? await deps.process(pid)
        if (!now) return deps.alive(pid) ? 'working' : 'gone'
        if (now.start !== own.start || now.tty !== own.tty) return 'gone'
        // A shell or an editor in front would take the words.
        if (now.pgid !== now.tpgid) return 'working'
        // The last thing asked: what opens by itself is in the log before it is on the screen.
        const at = await deps.stands(sessionId)
        return at !== null && at !== 'working' && at.log === stands.log && at.length === stands.length && at.written === stands.written
          && unsettled(at) === 0 ? 'ok' : 'working'
      },
      atPrompt, claim: claimed, now: deps.now, after: deps.after,
    })
  }
  const told = (why: keyof typeof ANSWERS): TypeResult => {
    // The code alone, from the list: never the words or the process.
    deps.log(`[device] muse · not typed · ${why}`)
    return ANSWERS[why]
  }
  const answerOf = (stdout: string | typeof NOT_RUN | null): TypeResult => {
    if (stdout === NOT_RUN) {
      deps.log('[device] muse · not typed · the helper did not run')
      return false
    }
    let said: { typed?: unknown; why?: unknown } | null | undefined
    try {
      said = JSON.parse(stdout ?? '') as { typed?: unknown; why?: unknown } | null
    } catch {
      // No answer: told below as one that is not known.
    }
    if (said?.typed === true) return true
    if (typeof said?.why === 'string' && Object.hasOwn(ANSWERS, said.why)) return told(said.why)
    deps.log('[device] muse · not typed · unknown')
    return MAYBE
  }
  return {
    id: MUSE_CONSOLE,
    paneOf: ({ engine, pid, sessionId, ptyOwner }: Place): Pane | undefined =>
      ((windows || Object.hasOwn(deps.terminals, ptyOwner ?? '')) && engine === 'muse' && pid !== undefined && sessionId !== undefined
        && (UUID.test(sessionId) || (windows && unprompted(sessionId)?.pid === pid))
        ? { adapter: MUSE_CONSOLE, id: `${sessionId} ${pid}` } : undefined),
    // Its window is its terminal's, which the opener brings by the app.
    canFocus: () => false,
    focus: async () => false,
    tap: 'instead',
    async type(pane, text, _engine, atPrompt, _session, message = randomUUID()) {
      // One line, with nothing unseen in it, as the helper would make them.
      const words = shownOneLine(text)
      if (!words) return false
      if (COMMAND.test(words)) return { refused: AS_COMMAND }
      if (EMOJI.test(words)) return { refused: "Muse can't take an emoji here. Say it without." }
      if (Buffer.byteLength(words) > WORDS_MAX_BYTES) return { refused: LONG }
      const [sessionId, process] = pane.id.split(' ')
      const pid = Number(process)
      const binary = windows ? deps.binary() : null
      if (windows && binary === null) return false
      if (!windows && typing.has(sessionId)) return 'busy'
      typing.add(sessionId)
      let claimed = false
      try {
        if (binary !== null && !(await deps.features(binary))?.includes('type')) return { refused: 'Update Harness to talk to Muse.' }
        // The helper types an id once, so a message that comes twice goes in once. Hashed: the device chose its words.
        const id = createHash('sha256').update(message).digest('hex').slice(0, 32)
        const exeOf = (row: RunningProcess) => (row.executable.includes('\\') ? win32 : posix).basename(row.executable)
        const never = unprompted(sessionId)
        if (never && binary !== null) {
          const row = (await deps.processes()).find((candidate) => candidate.pid === pid)
          if (never.pid !== pid || !row?.startMarker || row.started !== never.started || !isMuse(row)) return false
          if (atPrompt?.() === false) return 'busy'
          return answerOf(await deps.run(binary, ['type', '--pid', String(pid), '--start', row.startMarker, '--exe', exeOf(row), '--id', id,
            '--fresh', '--within', String(TYPE_MS)], words))
        }
        let stands = await deps.stands(sessionId)
        // Asked first: with none open no log says which process it is in.
        if (stands === null) return NEXT
        const own = binary === null ? await deps.process(pid) : undefined
        const rows = await deps.processes()
        const record = await deps.record(sessionId, rows)
        const row = rows.find((candidate) => candidate.pid === pid)
        const start = binary === null ? own?.start : row?.startMarker
        if (record?.pid !== pid || !row || !start || !isMuse(row) || !startedBy(row, record.at)) return false
        if (record.unsure) return NOT_READY
        for (let wait = 0; wait < WAITS && unsettled(stands) > 0; wait++) {
          const ms = unsettled(stands)
          await new Promise<void>((then) => { deps.after(ms, then) })
          stands = await deps.stands(sessionId)
        }
        if (stands === null) return NEXT
        // The checks took a moment: a turn may have begun, or the session ended.
        if (atPrompt?.() === false) return 'busy'
        if (stands === 'working' || unsettled(stands) > 0) return NOT_READY
        if (binary === null) {
          const why = await inTerminal(sessionId, pid, own!, stands, words, atPrompt ?? (() => true), () => (claimed = claim(message)))
          return why === true || told(why)
        }
        return answerOf(await deps.run(binary, ['type', '--pid', String(pid), '--start', start, '--exe', exeOf(row), '--id', id,
          '--record', stands.log, '--length', String(stands.length), '--written', stands.written, '--within', String(TYPE_MS)], words))
      } catch (error) {
        // Its kind alone: an error can hold a path.
        deps.log(`[device] muse · not typed · ${errorKind(error)}`)
        return claimed ? MAYBE : false
      } finally {
        typing.delete(sessionId)
      }
    },
  }
}
