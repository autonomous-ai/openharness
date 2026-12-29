/**
 * `harness eye look | listen <s> | show "<text>"`: an agent of any engine, in its own Harness pane, asks the Eye on this
 * computer to see or hear the device under test, or shows a line on it (docs/plans/2026-12-11-eye-host-design.md,
 * docs/plans/2026-12-11-eye-every-engine-design.md). The command sends its pane, proven by its parents, and the module
 * asks the core whose agent that pane is. The devices' eye module answers: `look` and `listen` as a keyed stream of the
 * devices' listener (status lines, then one done line), `show` as one message.
 *
 * There is no consent step (the user's word on #5157): an ask takes its turn in line, and the Eye shows who looks and
 * lights its red dot while it captures. Off is the device's alone: an ask while the Eye is off is exit 4, and the
 * command has no word that turns it on. Status lines go to stderr; the last stdout line is the answer, a bare path on
 * success, so an agent reads it whole.
 */
import { randomBytes } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { EYE_ANCESTORS_MAX, EYE_WHY, EYE_WHY_EXIT, eyeCaller, eyeText, listenSeconds, type EyeAskLine, type EyeDone, type EyeKind,
  type EyeWhyOf } from '../cable/eye/eyeWire.js'
import { askDevices, streamDevices, type StreamRefusal } from '../devices/listenerClient.js'
import { runningPane, windowsRunningPane } from '../lib/callerPane.js'

/** The command's exit codes, by what each means. The agent skill names each (plugins/harness/skills/eye, skill.spec.ts). */
export const EYE_EXIT = { done: 0, usage: 2, couldNot: 4, noEye: 5, busy: 6 } as const
/** runEye returns only these: a new code does not compile until EYE_EXIT, and with it the skill, names it. */
type EyeExitCode = (typeof EYE_EXIT)[keyof typeof EYE_EXIT]

export const EYE_USAGE = 'harness eye look | harness eye listen <1-30>[s] | harness eye show "<text>"  for an agent in a Harness pane: see or hear the device under test on the Eye, or show a line on it'

type CallerPane = { pane?: string; ancestors?: number[]; refused?: string }

export interface EyeCommandDeps {
  dataDir: string
  env: NodeJS.ProcessEnv
  out(line: string): void
  err(line: string): void
  ask?: typeof askDevices
  stream?: typeof streamDevices
  /** The stream's key: randomBytes(16).toString('hex') by default. */
  key?: () => string
  /** The pane this command runs in, proven by its parents: windowsRunningPane(env.HARNESS_PANE) on Windows,
   *  runningPane(env) elsewhere (lib/callerPane.ts). */
  pane?: () => Promise<CallerPane>
}

/** The longest an ask can take: 5 min in line, a 30 s listen's 40 s, and 80 s of margin. */
const EYE_COMMAND_MS = 420_000
/** The module's lines are at most 300 bytes; a longer one is not the module speaking. */
const LINE_MAX = 4096
const AGENT_NAME_MAX = 64
const PATH_MAX = 4096
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
/** Each of EYE_WHY's lines the module answers with, paired with its own code by EYE_WHY_EXIT, which the cast keeps. */
const ANSWERS = new Map<string, EyeDone>((Object.keys(EYE_WHY) as Array<keyof typeof EYE_WHY>).flatMap((name) => {
  const done = EYE_WHY_EXIT[name]
  return done === EYE_EXIT.done ? [] : [[EYE_WHY[name], { done, why: EYE_WHY[name] } as EyeDone] as const]
}))

/** 1st, 2nd, 3rd, 4th, … 11th, 12th, 13th, … 21st. */
function ordinal(n: number): string {
  const tens = n % 100
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'
  return `${n}${suffix}`
}

// Another process's lines: only what is exactly one of the module's is read, and only its own fields printed.

function statusLine(value: Record<string, unknown>): EyeAskLine | null {
  if (value.line === 'capturing') return { line: 'capturing' }
  if (value.line !== 'queued') return null
  const { ahead, current, kind } = value
  return Number.isInteger(ahead) && (ahead as number) >= 0 && typeof current === 'string' && current.length > 0
    && current.length <= AGENT_NAME_MAX && !CONTROL.test(current) && (kind === 'look' || kind === 'listen')
    ? { line: 'queued', ahead: ahead as number, current, kind }
    : null
}

function doneLine(value: Record<string, unknown>): EyeDone | null {
  const { done, path, why } = value
  if (done === EYE_EXIT.done) {
    return typeof path === 'string' && path.length <= PATH_MAX && isAbsolute(path) && !CONTROL.test(path) ? { done, path } : null
  }
  // One of EYE_WHY's lines with its own code: the module pairs each so (EyeDone), and a line with another is not it.
  const known = typeof why === 'string' ? ANSWERS.get(why) : undefined
  return known && known.done === done ? known : null
}

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** [kind]: this command's own, for its turn. */
function statusText(line: EyeAskLine, kind: EyeKind): string {
  if (line.line === 'queued') return `${ordinal(line.ahead + 1)} in line · ${line.current} is ${line.kind === 'listen' ? 'listening' : 'looking'}`
  return kind === 'listen' ? 'listening…' : 'looking…'
}

function answer(done: EyeDone, deps: EyeCommandDeps): EyeDone['done'] {
  if (done.done === EYE_EXIT.done) {
    deps.err(EYE_WHY.deleted)
    deps.out(done.path)
  } else deps.out(done.why)
  return done.done
}

/** [words]: what follows `eye`. Its exit codes are EYE_EXIT's. */
export async function runEye(args: string[], deps: EyeCommandDeps): Promise<EyeExitCode> {
  // `--` ends the flags, so `show -- "-5 V"` can show a line that starts with a dash.
  const end = args.indexOf('--')
  const flags = end < 0 ? args : args.slice(0, end)
  if (flags.includes('--help') || flags.includes('-h')) {
    deps.out(EYE_USAGE)
    return EYE_EXIT.done
  }
  const usage = () => {
    deps.err(EYE_USAGE)
    return EYE_EXIT.usage
  }
  // Any other flag is a usage error: the command has no option, and no word that turns the Eye on.
  if (flags.some((word) => word.startsWith('-'))) return usage()
  const words = end < 0 ? args : [...flags, ...args.slice(end + 1)]
  const [verb, ...more] = words
  let message: { type: string } & Record<string, unknown>
  if (verb === 'look' && more.length === 0) message = { type: 'eyeAsk', kind: 'look' }
  else if (verb === 'listen' && more.length === 1) {
    const secs = listenSeconds(more[0]!)
    if (secs === null) return usage()
    message = { type: 'eyeAsk', kind: 'listen', secs }
  } else if (verb === 'show' && more.length === 1) {
    const text = eyeText(more[0]!)
    if (text === null) return usage()
    message = { type: 'eyeShow', text }
  } else return usage()

  // The pane and its parents alone: nothing else of this process's environment or folder leaves it.
  const proven = await (deps.pane?.() ?? (process.platform === 'win32'
    ? windowsRunningPane(deps.env.HARNESS_PANE) : Promise.resolve(runningPane(deps.env))))
  // A pane the command can't prove (Codex's sandbox refuses ps and the tmux socket, or a TMUX_PANE naming another pane)
  // prints the proof's own words, as `harness browser` does, so the agent runs it again outside the sandbox.
  if (proven.refused) {
    deps.out(proven.refused)
    return EYE_EXIT.noEye
  }
  // Nearest first: the pane's own process is among the first few, so the cut keeps the proof. No pane, or one the
  // module would refuse, is no agent.
  const caller = eyeCaller(proven.pane, proven.ancestors?.slice(0, EYE_ANCESTORS_MAX))
  if (!caller) return answer({ done: EYE_EXIT.noEye, why: EYE_WHY.notAgent }, deps)

  if (message.type === 'eyeShow') {
    const ask = deps.ask ?? askDevices
    const said = await ask(deps.dataDir, { ...message, ...caller })
    if (said !== null && typeof said === 'object') {
      if (said.done === EYE_EXIT.done) {
        deps.out('shown')
        return EYE_EXIT.done
      }
      const done = doneLine(said)
      if (done) return answer(done, deps)
    }
    // 429 is the listener's own rate, ahead of the module's one line every 2 s.
    if (said === 429) return busyOut(EYE_WHY.busy, deps)
    return noEyeOut(said === 404, deps)
  }

  const stream = deps.stream ?? streamDevices
  const key = deps.key?.() ?? randomBytes(16).toString('hex')
  const stop = new AbortController()
  // Past the longest an ask can take, the module is not answering: the abort closes the stream, which ends the ask.
  const bound = setTimeout(() => stop.abort(), EYE_COMMAND_MS)
  let refused: StreamRefusal | undefined
  // Set in the stream's callback, which the compiler cannot follow.
  let done = null as EyeDone | null
  // A chunk may end inside a character of an agent's name: the decoder holds its first bytes for the next.
  const utf8 = new TextDecoder()
  let pending = ''
  let broken = false
  const read = (text: string) => {
    const value = parse(text)
    if (!value) return
    if ('done' in value) {
      done = doneLine(value)
      return
    }
    const status = statusLine(value)
    if (status) deps.err(statusText(status, message.kind as EyeKind))
  }
  try {
    // The stream is left to end on its own after the done line: the module counts a file delivered only once its done
    // line was taken (ListenerStream.finish), so an abort here could delete the file just named.
    const opened = await stream(deps.dataDir, { ...message, key, ...caller } as { type: string }, (data) => {
      if (done || broken) return
      pending += utf8.decode(data, { stream: true })
      let end: number
      while (!done && (end = pending.indexOf('\n')) >= 0) {
        read(pending.slice(0, end))
        pending = pending.slice(end + 1)
      }
      if (pending.length > LINE_MAX) {
        broken = true
        stop.abort()
      }
    }, { signal: stop.signal, refused: (why) => { refused = why } })
    if (done) return answer(done, deps)
    // 409: the listener's keyed limit, past the line's 5; 429: its own rate. Either way the line is full.
    if (!opened && (refused === 409 || refused === 429)) return busyOut(EYE_WHY.lineFull, deps)
    return noEyeOut(!opened && refused === 404, deps)
  } finally {
    clearTimeout(bound)
  }
}

/** No answer from the module: a devices process too old for the Eye ([old], a 404), or no devices, or no done line. */
function noEyeOut(old: boolean, deps: EyeCommandDeps): EyeExitCode {
  return answer({ done: EYE_EXIT.noEye, why: old ? EYE_WHY.update : EYE_WHY.noEye }, deps)
}

function busyOut(why: EyeWhyOf<6>, deps: EyeCommandDeps): EyeExitCode {
  return answer({ done: EYE_EXIT.busy, why }, deps)
}
