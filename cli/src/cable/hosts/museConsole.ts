/**
 * The way the dial's words go into a Muse Code that runs in a terminal of the person's own on Windows, whatever terminal
 * that is: `harness-pty type` attaches to the console of that one process, looks that Muse's input box stands empty, writes
 * the words, looks again, and presses Enter (pty/src/typing.rs). It types only into the very process given: its pid, its
 * start and its program. Here, before it is run: Muse's record or its own hook and the process must both say it is that
 * Muse, and its log and the source that its turn is over; the helper types only while that log is as it was read here.
 * What cannot be told is not typed. Elsewhere than on Windows a Muse takes no words.
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { probeVersionLine } from '../../lib/ptyHost/launch.js'
import { UUID } from '../../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import type { HostAdapter, Pane, Place } from './adapter.js'
import { isMuse, startedBy, type MuseStands } from './museOpen.js'
import type { AdapterRefusal, TypeResult } from './types.js'

/** Its adapter's id: the one a Muse's words go by (observed.ts words). */
export const MUSE_CONSOLE = 'muse'
/** The helper ends within 2 s of its own; past this it is ended, and nobody knows whether it typed. */
const RUN_MS = 3_000
/** Muse writes the last of a turn up to half a second after its Stop, and takes a queued prompt then (1.5.5, measured): its
 *  log has stood still this long before anything is typed. Waited for twice at most. */
const STILL_MS = 1_000
const WAITS = 2
/** What Muse takes for its own (1.5.5, measured): a first letter for a command, a shell line, a file, a note or its help, and
 *  an `@` at any word's start, which opens a file list that Enter would choose from. `a@b.c` is words. */
const COMMAND = /^[/!#?]|(?:^|\s)@/
const AS_COMMAND: AdapterRefusal = 'Muse takes that as a command. Type it there.'
const UNSEEN: AdapterRefusal = "Muse's screen can't be read. Type it there."
/** Keys went, or may have: said as not sent, the person would send it again and Muse would have it twice. */
const MAYBE: TypeResult = { refused: 'It may be in already. Check it in Muse.' }
/** Each reason the helper gives (pty/src/typing.rs Refused) and what the dial hears; `false`: it did not answer, and
 *  nothing was typed. */
const ANSWERS: Readonly<Record<string, TypeResult>> = {
  working: 'busy',
  busy: { refused: 'Muse has a draft open. Send or clear it.' },
  mixed: { refused: 'You were typing too. Check it in Muse.' },
  command: { refused: AS_COMMAND },
  unread: { refused: UNSEEN },
  console: { refused: UNSEEN },
  // The same message, typed before.
  again: MAYBE,
  failed: MAYBE,
  unconfirmed: MAYBE,
  gone: false,
  empty: false,
  late: false,
}

export interface MuseConsoleDeps {
  platform: NodeJS.Platform
  /** `harness-pty`; null when none is installed. */
  binary(): string | null
  /** What that build can do; null when it did not say. */
  features(binary: string): Promise<readonly string[] | null>
  /** The process a session's own record or its hooks name, and when they did (museOpen.ts). */
  record(sessionId: string): Promise<{ pid: number; at: number } | null>
  /** Whether a session stands at its prompt, by its log (museOpen.ts museStands). */
  stands(sessionId: string): Promise<MuseStands | 'working' | null>
  after(ms: number, then: () => void): void
  /** The machine's processes, on Windows with each one's start. */
  processes(): Promise<readonly (RunningProcess & { startMarker?: string })[]>
  /** Runs the helper with [words] on its input: what it printed, null when it failed or was ended: it may have typed. */
  run(binary: string, args: readonly string[], words: string): Promise<string | null>
  log(line: string): void
}

/** The helper's version line, which lists what it can do. */
export async function helperFeatures(binary: string): Promise<readonly string[] | null> {
  const said = await probeVersionLine(binary).catch(() => null) as { features?: unknown } | null
  return Array.isArray(said?.features) ? said.features.filter((name): name is string => typeof name === 'string') : null
}

/** The helper run hidden, the words on its input alone: a command line can be read by other programs. */
export function runHelper(binary: string, args: readonly string[], words: string): Promise<string | null> {
  return new Promise((done) => {
    const child = execFile(binary, [...args], { encoding: 'utf8', timeout: RUN_MS, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout) => { done(error ? null : stdout) })
    // One that ended before it read them says so by its end.
    child.stdin?.on('error', () => {})
    child.stdin?.end(words)
  })
}

/** How long until its log has stood still for STILL_MS; none where it does not stand at its prompt. */
const unsettled = (stands: MuseStands | 'working' | null): number =>
  stands === null || stands === 'working' ? 0 : Math.max(0, Math.min(STILL_MS, STILL_MS - stands.still))

export function createMuseConsoleAdapter(deps: MuseConsoleDeps): HostAdapter {
  const answerOf = (stdout: string | null): TypeResult => {
    let said: { typed?: unknown; why?: unknown } | null | undefined
    try {
      said = JSON.parse(stdout ?? '') as { typed?: unknown; why?: unknown } | null
    } catch {
      // No answer: told below as one that is not known.
    }
    if (said?.typed === true) return true
    const why = typeof said?.why === 'string' && Object.hasOwn(ANSWERS, said.why) ? said.why : undefined
    // The code alone, from the list: never the words or the process.
    deps.log(`[device] muse · not typed · ${why ?? 'unknown'}`)
    return why === undefined ? MAYBE : ANSWERS[why]
  }
  return {
    id: MUSE_CONSOLE,
    paneOf: ({ engine, pid, sessionId }: Place): Pane | undefined =>
      (deps.platform === 'win32' && engine === 'muse' && pid !== undefined && sessionId !== undefined && UUID.test(sessionId)
        ? { adapter: MUSE_CONSOLE, id: `${sessionId} ${pid}` } : undefined),
    // Its window is its terminal's, which the opener brings by the app.
    canFocus: () => false,
    focus: async () => false,
    tap: 'instead',
    async type(pane, text, _engine, atPrompt, _session, message = randomUUID()) {
      const words = text.trim()
      if (COMMAND.test(words)) return { refused: AS_COMMAND }
      const [sessionId, process] = pane.id.split(' ')
      const pid = Number(process)
      const binary = deps.binary()
      if (binary === null) return false
      try {
        if (!(await deps.features(binary))?.includes('type')) return { refused: 'Update Harness to talk to Muse.' }
        const record = await deps.record(sessionId)
        const row = (await deps.processes()).find((candidate) => candidate.pid === pid)
        if (record?.pid !== pid || !row?.startMarker || !isMuse(row) || !startedBy(row, record.at)) return false
        let stands = await deps.stands(sessionId)
        for (let wait = 0; wait < WAITS && unsettled(stands) > 0; wait++) {
          const ms = unsettled(stands)
          await new Promise<void>((then) => { deps.after(ms, then) })
          stands = await deps.stands(sessionId)
        }
        if (stands === null) return { refused: 'Type the first prompt in Muse.' }
        // The checks took a moment: a turn may have begun, or the session ended.
        if (stands === 'working' || unsettled(stands) > 0 || atPrompt?.() === false) return 'busy'
        // The helper types an id once, so a message that comes twice goes in once. Hashed: the device chose its words.
        const id = createHash('sha256').update(message).digest('hex').slice(0, 32)
        const exe = (row.executable.includes('\\') ? win32 : posix).basename(row.executable)
        return answerOf(await deps.run(binary, ['type', '--pid', String(pid), '--start', row.startMarker, '--exe', exe, '--id', id,
          '--record', stands.log, '--length', String(stands.length), '--written', stands.written], words))
      } catch (error) {
        // Its kind alone: an error can hold a path.
        deps.log(`[device] muse · not typed · ${errorKind(error)}`)
        return false
      }
    },
  }
}
