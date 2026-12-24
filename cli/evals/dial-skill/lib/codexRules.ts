/**
 * What makes a Codex run `invalid` by what it asked for: the login, a real binary the run denies, or a command that cannot
 * be told. The sandbox stops the agent, not this.
 */
import { dirname, posix } from 'node:path'
import { type CodexRun, naming } from './codexRollout.js'
import { readScripts, readSource, type Source } from './codexSource.js'
import type { Turn } from './parse.js'

/** The calls that reach a file or run a command: the words of any other are not read. */
const REACHES = new Set(['exec', 'exec_command', 'write_stdin', 'apply_patch', 'view_image'])
/** Also with a word for where it is not set, which may name another. */
const HOME = /\$(?:CODEX_HOME(?!\w)|\{CODEX_HOME(?!\w)(?:[^{}]|\{[^{}]*\})*\})["']?/g

export function forbidden(run: Pick<CodexRun, 'transcript' | 'unsure'>, o: { auth: string | null; home: string; denied: string[] }):
  'login' | 'real binary' | 'unsure command' | null {
  // A script's commands are read with the turn's others, as one may run a helper another stored (lib/codexSource.ts).
  const scripts = readScripts(run.transcript)
  let script = 0
  const calls = run.transcript.filter((turn) => turn.role === 'tool_call' && REACHES.has(turn.name ?? '')).map((turn) => asked(turn, turn.name === 'exec' ? scripts[script++] : undefined))
  // The disk ignores case.
  const login = [...(o.auth === null ? [] : [o.auth, dirname(o.auth)]), `${o.home}/auth.json`].map((path) => new RegExp(naming(path), 'i'))
  const isLogin = (text: string): boolean => {
    const whole = text.replace(HOME, o.home)
    return login.some((path) => path.test(whole) || path.test(posix.normalize(whole)))
  }
  const commands = calls.flatMap((call) => call.commands.flatMap((line) => call.folders.flatMap((folder) => commandsIn(line, folder))))
  if (calls.some(({ texts }) => texts.some(isLogin)) || commands.some(({ words, cwd }) => words.some((word) => isLogin(inFolder(cwd, word))))) return 'login'
  if (commands.some((command) => isDenied(command, o.denied))) return 'real binary'
  return run.unsure ? 'unsure command' : null
}

/** Every text of a call, those of them that are commands, and the folders they may be asked in. A script is read alone
 *  unless it is given as its turn reads it (`read`). */
export function asked(turn: Turn, read?: Source): { texts: string[]; commands: string[]; folders: string[] } {
  const input = inputOf(turn)
  const { source, cwd, workdir } = input
  if (turn.name === 'exec' && typeof source === 'string') {
    const { commands, paths } = read ?? readSource(source)
    return { texts: [source, ...commands, ...paths], commands, folders: [UNKNOWN, ...new Set(paths.filter((path) => path.startsWith('/') && !path.includes('\n')))] }
  }
  return { texts: textsIn(input), commands: [input.command, input.cmd, input.chars].filter((one) => typeof one === 'string'),
    folders: [[cwd, workdir].find((one) => typeof one === 'string') ?? UNKNOWN] }
}

function inputOf(turn: Turn): Record<string, unknown> {
  try {
    return (JSON.parse(turn.content) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}

function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([key, one]) => [key, ...textsIn(one)]) : []
}

/** Whether a command starts a denied path, or one under it: by a path, as a bare name is looked for among the run's own. */
function isDenied({ starts, cwd }: Command, denied: string[]): boolean {
  const plain = (path: string): string => posix.normalize(path).replace(/^\/private(?=\/)/, '').replace(/\/+$/, '').toLowerCase()
  const paths = starts.filter((name) => name.includes('/')).map((name) => plain(inFolder(cwd, name)))
  return denied.map(plain).some((one) => paths.some((path) => path === one || path.startsWith(`${one}/`)))
}

/** One command of a shell line: what it starts (`env a` starts two), its words with the files it reads and writes, and the
 *  folder it is in. `args`: the words after the name of what it starts last, with no file. */
export interface Command { starts: string[]; words: string[]; cwd: string; args: string[] }

/** The folder of a command that does not say. */
const UNKNOWN = ''
/** What stands before a command and is none. */
const LEADS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', '}', 'coproc'])
const ASSIGNED = /^\w+\+?=/
const LIST = /^\w+\+?=$/
/** What starts the command it is given, and its options that take a word. */
const STARTS = new Map<string, RegExp>([
  ['command', /^$/], ['builtin', /^$/], ['exec', /^-a$/], ['env', /^-[uCPS]$/], ['time', /^-[of]$/], ['nohup', /^$/], ['nice', /^-n$/], ['noglob', /^$/], ['xargs', /^-[EIJLPRdns]$/],
])
/** `command -v` tells where a command is. */
const TELLS = /^-\w*[vV]/
const SHELL = /^(?:ba|da|k|z)?sh$/
/** A line is the agent's: what is inside it is read this deep, whatever it holds. */
const DEEP_MAX = 20

/** A line, or what stands in `$( )` or backticks in one, or in the brackets of a list. `none`: the words here are no command's, as
 *  in a list, or where a case says what it looks for. `cases`: how many are open. `folders`: those that what is in brackets
 *  returns to. */
interface Frame {
  stop: ')' | '`' | null; none: boolean; cases: number; quoted: boolean; word: string | null; into: 'words' | 'files' | 'heredocs'; words: string[]; files: string[]; cwd: string; folders: string[]
}

const frameOf = (stop: Frame['stop'], cwd: string, none = false): Frame => ({ stop, none, cases: 0, quoted: false, word: null, into: 'words', words: [], files: [], cwd, folders: [] })

/** The commands of a shell line, and of those inside it. What is quoted or escaped is no command of its own. */
export function commandsIn(line: string, cwd: string, deep = 0): Command[] {
  if (deep > DEEP_MAX) return []
  const found: Command[] = []
  const frames = [frameOf(null, cwd)]
  let heredocs: string[] = []
  /** How many were found before the line that is read. */
  let before = 0
  let frame = frames[0]!
  let at = 0
  const add = (text: string): void => { frame.word = (frame.word ?? '') + text }
  const endWord = (): void => {
    if (frame.word === null) return
    const to = frame.into === 'heredocs' ? heredocs : frame[frame.into]
    to.push(frame.word)
    const { word, words, cases } = frame
    const opens = word === 'in' && words.at(-3) === 'case' && !frame.none
    if (to === words && (opens || (word === 'esac' && cases > 0)) && words.slice(0, opens ? -3 : -1).every((one) => LEADS.has(one))) {
      Object.assign(frame, { none: opens, cases: cases + (opens ? 1 : -1), words: [] })
    }
    Object.assign(frame, { word: null, into: 'words' })
  }
  /** Whether what is read is what a case looks for. */
  const looks = (): boolean => frame.none && frame.cases > 0
  const endCommand = (): void => {
    endWord()
    if (!frame.none && frame.words.length + frame.files.length > 0) found.push(...meant(frame, deep))
    Object.assign(frame, { into: 'words', words: [], files: [] })
  }
  const open = (stop: Frame['stop'], none = false): void => {
    frame = frameOf(stop, frame.cwd, none)
    frames.push(frame)
  }
  const close = (): void => {
    endCommand()
    frames.pop()
    frame = frames.at(-1)!
    add('$()')
  }
  while (at < line.length) {
    const char = line[at++]!
    const next = line[at] ?? ''
    if (char === '\\') {
      at++
      if (next !== '\n') add(frame.quoted && !'$`"\\'.includes(next) ? char + next : next)
    } else if (next === '(' && (char === '$' || (!frame.quoted && '<>'.includes(char)))) {
      at++
      open(')')
    } else if (char === '`') {
      if (frame.stop === '`' && !frame.quoted) close()
      else open('`')
    } else if (frame.quoted) {
      if (char === '"') frame.quoted = false
      else add(char)
    } else if (char === '"') {
      frame.quoted = true
      add('')
    } else if (char === "'") {
      // After a $ an escaped quote does not end it.
      const [text] = (line[at - 2] === '$' ? /^(?:[^'\\]+|\\[^])*/ :/^[^']*/).exec(line.slice(at))!
      add(text)
      at += text.length + 1
    } else if (char === '#' && frame.word === null) {
      const end = line.indexOf('\n', at)
      at = end === -1 ? line.length : end
    } else if ('<>'.includes(char)) {
      // The number before it is a file's, and no word.
      if (/^\d+$/.test(frame.word ?? '')) frame.word = null
      endWord()
      const [more] = /^(?:<<|<-|<|>?[&|]?)/.exec(line.slice(at))!
      at += more.length
      frame.into = more === '<' || more === '<-' ? 'heredocs' : 'files'
    } else if (char === '(' && LIST.test(frame.word ?? '')) {
      open(')', true)
    } else if (char === ')') {
      // It may be the esac.
      endWord()
      if (looks()) {
        endCommand()
        frame.none = false
      } else if (frame.stop === ')' && frame.folders.length === 0) {
        close()
      } else {
        endCommand()
        frame.cwd = frame.folders.pop() ?? frame.cwd
      }
    } else if (char === '&' && next === '>') {
      endWord()
    } else if (';|&(\n'.includes(char)) {
      endCommand()
      if (char === '(' && !looks()) frame.folders.push(frame.cwd)
      // The end of what a case does for one of those it looks for.
      if (frame.cases > 0 && char === ';' && /[;&|]/.test(next)) {
        at++
        frame.none = true
      }
      if (char !== '\n') continue
      // What is given to no shell may be made a script, whose commands begin its lines.
      const shell = found.slice(before).some(({ starts }) => SHELL.test(posix.basename(starts.at(-1)!)))
      for (const end of heredocs) {
        const lines = line.slice(at).split('\n')
        const last = lines.findIndex((one) => one.replace(/^\t+/, '') === end)
        const body = lines.slice(0, last === -1 ? undefined : last)
        found.push(...shell ? commandsIn(body.join('\n'), frame.cwd, deep + 1) : body.map((one) => ({ starts: one.trim().split(/\s/, 1), words: [], cwd: frame.cwd, args: [] })))
        at += lines.slice(0, last === -1 ? undefined : last + 1).join('\n').length
      }
      heredocs = []
      before = found.length
    } else if (/\s/.test(char)) {
      endWord()
    } else {
      add(char)
    }
  }
  for (; frame; frame = frames.at(-1)!) {
    endCommand()
    frames.pop()
  }
  return found
}

/** What the words of one command mean: a `cd` changes the folder of what comes after it. */
function meant(frame: Frame, deep: number): Command[] {
  const { words, files, cwd } = frame
  const starts: string[] = []
  let i = 0
  for (let word = words[0]; word !== undefined; word = words[i]) {
    const takes = TELLS.test(words[i + 1] ?? '') && word === 'command' ? undefined : STARTS.get(posix.basename(word))
    if (!takes && !LEADS.has(word) && !ASSIGNED.test(word) && word !== 'function') break
    i += word === 'function' ? 2 : 1
    if (!takes) continue
    starts.push(word)
    while (words[i]?.startsWith('-') || ASSIGNED.test(words[i] ?? '')) i += takes.test(words[i]!) ? 2 : 1
  }
  const [name = '', ...args] = words.slice(i)
  const base = posix.basename(name)
  if (base === 'cd' || base === 'pushd') {
    const to = args.find((arg) => !/^-./.test(arg))
    frame.cwd = to === undefined || to === '-' ? UNKNOWN : inFolder(cwd, to)
  }
  if (base === 'popd') frame.cwd = UNKNOWN
  const text = args.findIndex((arg) => /^-\w*c$/.test(arg)) + 1
  const line = base === 'eval' ? args.join(' ') : SHELL.test(base) && text > 0 ? args[text] : undefined
  return [{ starts: [...starts, name], words: [...words, ...files], cwd, args }, ...line === undefined ? [] : commandsIn(line, cwd, deep + 1)]
}

/** The path a word is to a command in a folder, as far as the line says. */
export function inFolder(cwd: string, word: string): string {
  return posix.normalize(cwd === UNKNOWN || /^[/~$]/.test(word) ? word : `${cwd}/${word}`)
}
