/**
 * One command of an engine that can be saving the person's login (`codex plugin add`, `claude mcp list`), run and
 * answered. Nothing here ends one: at its time its caller gives up, and the command is left, its engine busy until it
 * ends by itself. Its turn and its place in the record are engineRuns.ts's; its start is the one every engine run shares.
 *
 * Its output goes to two files only this account reads, as a pipe would break under it once this process has gone.
 */
import type { ChildProcess } from 'node:child_process'
import { closeSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { env } from '../config/env.js'
import { commandWords, notRecorded, stillWorking, type EngineName } from './engineLines.js'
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

type Stdio = 'pipe' | 'ignore' | number

/** A session of its own, which nothing of this process's ends and which does not hold it. What it throws was not started. */
export type StartEngine = (options: {
  file: string; args: readonly string[]; env?: NodeJS.ProcessEnv; cwd?: string; platform?: NodeJS.Platform
  stdin: Stdio; stdout: Stdio; stderr: Stdio
}) => { child: ChildProcess; pid: number | null; ended: Promise<number | null> }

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

/** Opened to append: one that is emptied as the command writes goes on at its new end. */
function openOutput(id: string): Output {
  const folder = outputFolder(id)
  const open = (name: string): number => openSync(join(folder, name), 'ax+', 0o600)
  mkdirSync(folder, { mode: 0o700 })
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
  return { text: bytes.toString('utf8', 0, readSync(fd, bytes, 0, bytes.length, 0)), whole: size <= maxBytes }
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

async function look(dataDir: string, runs: EngineRuns): Promise<void> {
  // A look that fails says nothing of what is left, and a full disk is when its output matters: there is another.
  const left = await runs.look().catch(() => 1)
  if (left === 0) return
  clearTimeout(looks.get(dataDir))
  looks.set(dataDir, setTimeout(() => { void look(dataDir, runs) }, LOOK_MS).unref())
}

/** One look at the record now and, while a command is left, one each minute in this process, which they do not hold. */
export function watchLeftCommands(dataDir: string, log: (line: string) => void): Promise<void> {
  return look(dataDir, engineRuns(dataDir, log))
}

export function engineRunner(options: EngineRunnerOptions, deps: { start: StartEngine; runs?: EngineRuns }): EngineRun {
  const { engine, bin: file, maxBytes, dataDir = env.ADAPTER_DATA_DIR, log = () => {} } = options
  const runs = deps.runs ?? engineRuns(dataDir, log)

  /** Under the record's lock. What has its answer already was not started. */
  function begin(id: string, args: string[]): { pid: null; answer: EngineAnswer } | { pid: number | null; ended: Promise<number | null>; output: Output } {
    let output: Output
    try { output = openOutput(id) } catch (error) {
      return { pid: null, answer: { ...NONE, unrecorded: (error as NodeJS.ErrnoException).code ?? errorKind(error) } }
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

  const run = async (args: string[], timeMs: number, waitMs = TURN_WAIT_MS): Promise<EngineAnswer> => {
    const words = commandWords(args)
    const made = await runs.start({ engine, words, timeMs, waitMs }, (id) => begin(id, args))
    if (!('run' in made)) return heldAs(made)
    if ('answer' in made.run) return made.run.answer
    const { pid, ended, output } = made.run
    let timer: NodeJS.Timeout | undefined
    const code = await Promise.race([ended, new Promise<'up'>((done) => { timer = setTimeout(() => done('up'), timeMs) })])
    clearTimeout(timer)
    if (code === 'up') {
      output.close()
      log(`[engine] ${engine} ${words} left running after ${Math.round(timeMs / 1000)} s · pid ${pid}`)
      void look(dataDir, runs)
      void ended.then(() => runs.ended(made.id))
      return { ...NONE, timedOut: true, running: { engine, words, pid, began: made.began, left: true } }
    }
    const answer = answerOf(output, code, maxBytes)
    output.close()
    // Asked once its output was read: whatever was emptied before that is in the record by now.
    const { emptied } = await runs.ended(made.id)
    return emptied ? { ...answer, code: null } : answer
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
