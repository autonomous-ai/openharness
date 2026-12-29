/**
 * One command of an engine that can be saving the person's login (`codex plugin add`, `claude mcp list`), run and
 * answered. Nothing here ends one: at its time its caller gives up, and the command is left, its engine busy until it
 * ends by itself. Its turn and its place in the record are engineRuns.ts's; its start is the one every engine run shares.
 *
 * Its output goes to two files only this account reads, as a pipe would break under it once this process has gone.
 */
import { closeSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { env } from '../config/env.js'
import { commandWords, notRecorded, stillWorking, type EngineName } from './engineLines.js'
import { startEngine } from './engineProcess.js'
import { engineRuns, outputFolder, type EngineHold, type EngineRuns, type RunningCommand } from './engineRuns.js'
import { errorKind } from './log.js'
import { WindowsProgramRefused } from './windows/program.js'

/** [code] is null when there is no whole answer. [refused]: a batch file Harness does not start on Windows. [timedOut]
 *  with [running]: it was left; [busy] with [running]: another command has its engine's turn. [unrecorded]: why it could
 *  not be recorded, as an error's code. With any of these but [timedOut] nothing was started. */
export interface EngineAnswer {
  code: number | null; stdout: string; stderr: string; refused?: true; timedOut?: true
  busy?: true; running?: RunningCommand; unrecorded?: string
}

export interface EngineRun {
  /** [timeMs]: how long it is waited for, once it runs; [waitMs]: how long for its engine's turn, TURN_WAIT_MS when left out. */
  (args: string[], timeMs: number, waitMs?: number): Promise<EngineAnswer>
  /** Waits for its engine's turn, starts nothing (EngineRuns.hold). None: a test's run that records nothing. */
  readonly hold?: (waitMs?: number) => Promise<EngineHold | null>
}

export type StartEngine = typeof startEngine

/** [maxBytes]: output past it, on either stream, is no answer. [dataDir]: env.ADAPTER_DATA_DIR when left out. */
export interface EngineRunnerOptions {
  engine: EngineName; bin: string; env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform
  maxBytes: number; dataDir?: string; log?: (line: string) => void
}

export const TURN_WAIT_MS = 15_000
const LOOK_MS = 60_000
const NONE: EngineAnswer = { code: null, stdout: '', stderr: '' }

/** A command's output files, [stdout] and [stderr] open in this process. */
interface Output { stdout: number; stderr: number; close(): void }

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code

/** What a folder made in one that is taken away is refused with: macOS says EINVAL while the removal is under way (#5785). */
const TAKEN = new Set(['ENOENT', 'EINVAL'])

/** Makes [folder] in the one of them all, and that one when it is not there: never the data folder, which an uninstall may
 *  have taken. The end of another command can take the one of them all, empty, between the two. */
function makeFolder(folder: string): void {
  for (let tries = 3; ; tries--) {
    try { mkdirSync(dirname(folder), { mode: 0o700 }) } catch (error) { if (codeOf(error) !== 'EEXIST') throw error }
    try {
      mkdirSync(folder, { mode: 0o700 })
      return
    } catch (error) { if (!TAKEN.has(codeOf(error) ?? '') || tries === 1) throw error }
  }
}

/** Opened to append: one that is emptied as the command writes goes on at its new end. */
function openOutput(folder: string): Output {
  const open = (name: string): number => openSync(join(folder, name), 'ax+', 0o600)
  makeFolder(folder)
  const stdout = open('stdout')
  try {
    const stderr = open('stderr')
    return { stdout, stderr, close: () => { for (const fd of [stdout, stderr]) closeSync(fd) } }
  } catch (error) {
    closeSync(stdout)
    throw error
  }
}

function read(fd: number, maxBytes: number): { text: string; whole: boolean } {
  const { size } = fstatSync(fd)
  const bytes = Buffer.alloc(Math.min(size, maxBytes))
  const got = readSync(fd, bytes, 0, bytes.length, 0)
  return { text: bytes.toString('utf8', 0, got), whole: got === size }
}

function answerOf({ stdout, stderr }: Output, code: number | null, maxBytes: number): EngineAnswer {
  try {
    const [out, err] = [read(stdout, maxBytes), read(stderr, maxBytes)]
    return { code: out.whole && err.whole ? code : null, stdout: out.text, stderr: err.text }
  } catch {
    return NONE
  }
}

/** The next look at each data folder's record, while one is left in it: one a folder, whoever asked for it. */
const looks = new Map<string, NodeJS.Timeout>()

/** [left]: how many are known to be, before that look. */
function lookLater(dataDir: string, runs: EngineRuns, left: number): void {
  clearTimeout(looks.get(dataDir))
  looks.set(dataDir, setTimeout(() => { void look(dataDir, runs, left) }, LOOK_MS).unref())
}

async function look(dataDir: string, runs: EngineRuns, known = 0): Promise<void> {
  // A look that fails says nothing of what is left, and a full disk is when its output matters: what was left still is.
  const left = await runs.look().catch(() => known)
  if (left > 0) lookLater(dataDir, runs, left)
}

/** One look at the record now and, while a command is left, one each minute in this process, which they do not hold. */
export function watchLeftCommands(dataDir: string, log: (line: string) => void): Promise<void> {
  return look(dataDir, engineRuns(dataDir, log))
}

export function engineRunner(options: EngineRunnerOptions, deps: { start: StartEngine; runs?: EngineRuns } = { start: startEngine }): EngineRun {
  const { engine, bin: file, maxBytes, dataDir = env.ADAPTER_DATA_DIR, log = () => {} } = options
  const runs = deps.runs ?? engineRuns(dataDir, log)

  /** Under the record's lock. What has its answer already was not started. */
  function begin(id: string, args: string[]): { pid: null; answer: EngineAnswer } | { pid: number | null; ended: Promise<number | null>; output: Output } {
    let output: Output
    try { output = openOutput(outputFolder(dataDir, id)) } catch (error) {
      return { pid: null, answer: { ...NONE, unrecorded: codeOf(error) ?? errorKind(error) } }
    }
    const { stdout, stderr } = output
    try {
      const { pid, ended } = deps.start({ file, args, env: options.env, cwd: options.cwd, platform: options.platform, stdin: 'ignore', stdout, stderr })
      return { pid, ended, output }
    } catch (error) {
      output.close()
      return { pid: null, answer: error instanceof WindowsProgramRefused ? { ...NONE, refused: true } : NONE }
    }
  }

  /** [id]'s command is over, or none was started; whether its output had been emptied. An entry that could not be taken out
   *  reads, for another process, as a command that runs: it is at a later look. */
  async function isOver(id: string): Promise<boolean> {
    const { emptied, owed } = await runs.ended(id)
    if (owed) lookLater(dataDir, runs, 1)
    return emptied
  }

  const run = async (args: string[], timeMs: number, waitMs = TURN_WAIT_MS): Promise<EngineAnswer> => {
    const words = commandWords(args)
    const made = await runs.start({ engine, words, timeMs, waitMs }, (id) => begin(id, args))
    if (!('run' in made)) return heldAs(made)
    if ('answer' in made.run) {
      await isOver(made.id)
      return made.run.answer
    }
    const { pid, ended, output } = made.run
    let timer: NodeJS.Timeout | undefined
    // Once this process has been held up past its time, its end may be there to be heard: it is, before that answer.
    const up = new Promise<'up'>((done) => { timer = setTimeout(() => setImmediate(() => done('up')), timeMs) })
    const code = await Promise.race([ended, up])
    clearTimeout(timer)
    if (code === 'up') {
      output.close()
      log(`[engine] ${engine} ${words} left running after ${Math.round(timeMs / 1000)} s · pid ${pid}`)
      // Whatever the look now says of it: the record's time is the clock's, which may have been set back.
      lookLater(dataDir, runs, 1)
      void look(dataDir, runs)
      void ended.then(() => isOver(made.id))
      return { ...NONE, timedOut: true, running: { engine, words, pid, began: made.began, left: true } }
    }
    const answer = answerOf(output, code, maxBytes)
    output.close()
    // Asked once its output was read: whatever was emptied before that is in the record by now.
    return await isOver(made.id) ? { ...answer, code: null } : answer
  }
  return Object.assign(run, { hold: (waitMs = TURN_WAIT_MS) => runs.hold(engine, waitMs) })
}

/** Why a call is not over or was not recorded, and its whole line; null for any other answer. */
export function notOver(engine: EngineName, { busy, running, unrecorded }: EngineAnswer): { reason: string; line: string } | null {
  if (unrecorded !== undefined) return { reason: `record ${unrecorded}`, line: notRecorded(engine, unrecorded) }
  return running ? { reason: busy ? 'busy' : 'still running', line: stillWorking(engine, running) } : null
}

/** A turn that was not had, as an answer. */
export function heldAs(hold: EngineHold): Pick<EngineAnswer, 'code' | 'stdout' | 'stderr' | 'busy' | 'running' | 'unrecorded'> {
  return 'busy' in hold ? { ...NONE, busy: true, running: hold.busy } : { ...NONE, unrecorded: hold.unrecorded }
}
