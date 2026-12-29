/**
 * The Eye's agent skill (plugins/harness/skills/eye/SKILL.md) against the command it teaches, so the two cannot drift:
 * every `harness eye` command it shows parses, every flag it shows is one the command reads, every exit code it names
 * is one the command returns, with that code's meaning, and no code the command returns is left out. Any other code it
 * shows is a line the command prints, word for word, under the code that line comes with, and every line of exit 5 is
 * there, as each calls for its own step. The lines and their codes are the command's own: EYE_WHY_EXIT and the pane
 * proof's PANE_REFUSALS, which the compiler holds every answer to.
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { EYE_WHY, EYE_WHY_EXIT } from '../cable/eye/eyeWire.js'
import { PANE_REFUSALS } from '../lib/callerPane.js'
import { EYE_EXIT, runEye, type EyeCommandDeps } from './command.js'

const SKILL = fileURLToPath(new URL('../../../plugins/harness/skills/eye/SKILL.md', import.meta.url))

type Exit = keyof typeof EYE_EXIT
/** The words the skill gives each code: a new code fails to compile here until it has its meaning. */
const MEANS: Record<Exit, string> = {
  done: 'done',
  usage: 'usage',
  couldNot: 'the Eye could not',
  noEye: 'no Eye',
  busy: 'busy',
}

const exitOf = (code: number): Exit | undefined => (Object.keys(EYE_EXIT) as Exit[]).find((name) => EYE_EXIT[name] === code)

/** What the command answers to [words], in no pane unless [deps] give one: nothing reaches the devices or a real pane. */
async function run(words: string[], deps: Partial<EyeCommandDeps> = {}): Promise<{ code: number, out: string[] }> {
  const out: string[] = []
  const never = async (): Promise<never> => { throw new Error('the skill check sent an ask') }
  const code = await runEye(words, {
    dataDir: '/nowhere', env: {}, out: (line) => { out.push(line) }, err: () => {},
    ask: never, stream: never, pane: async () => ({}), ...deps,
  })
  return { code, out }
}

/** A show the devices took, as the command prints it. */
const shown = await run(['show', 'x'], { pane: async () => ({ pane: '%1', ancestors: [2] }), ask: async () => ({ done: 0 }) })
/** Every line the command prints with its code: EYE_WHY's, the pane proof's refusals, which it prints as exit 5, and a
 *  show's. */
const LINES: Array<[string, Exit | undefined]> = [
  ...(Object.keys(EYE_WHY) as Array<keyof typeof EYE_WHY>).map((name): [string, Exit | undefined] =>
    [EYE_WHY[name], exitOf(EYE_WHY_EXIT[name])]),
  ...PANE_REFUSALS.map((line): [string, Exit] => [line, 'noEye']),
  [shown.out.at(-1) ?? '', exitOf(shown.code)],
]
/** The line [quoted] is: the whole line, or its start of 10 characters or more, cut with `…`. */
const lineOf = (quoted: string): [string, Exit | undefined] | undefined => quoted.endsWith('…') && quoted.length > 10
  ? LINES.find(([line]) => line.startsWith(quoted.slice(0, -1)))
  : LINES.find(([line]) => line === quoted)

// A Windows checkout's core.autocrlf gives the file CRLF line ends.
const text = (existsSync(SKILL) ? readFileSync(SKILL, 'utf8') : '').replace(/\r\n/g, '\n')
const FRONT = /^---\n([\s\S]*?)\n---\n/
const body = text.replace(FRONT, '')
const lines = body.split('\n')

/** The code the skill shows: each inline code span and each line of a fenced block. */
function code(): string[] {
  const spans: string[] = []
  let fenced = false
  for (const line of lines) {
    if (line.startsWith('```')) fenced = !fenced
    else if (fenced) spans.push(line)
    else for (const match of line.matchAll(/`([^`]+)`/g)) spans.push(match[1]!)
  }
  return spans
}

/** Each `harness eye …` the skill shows, as the words after `eye`, quotes as the shell reads them, a `# note` cut. */
function commands(): string[][] {
  return code().flatMap((span) => [...span.matchAll(/harness eye\b(.*)$/g)].map((match) =>
    [...match[1]!.split(/\s#\s/)[0]!.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((word) => word[1] ?? word[2] ?? word[3]!)))
}

/** Each flag the skill's code shows: `-x`, `--word`, or `--` alone. */
function flags(): string[] {
  return [...new Set(code().flatMap((span) =>
    [...span.matchAll(/(?<=^|[\s(])(--?[A-Za-z][\w-]*|--)(?=$|[\s),])/g)].map((match) => match[1]!)))]
}

describe('the Eye skill', () => {
  it('is in the harness plugin, with its name and when to use it', () => {
    expect(existsSync(SKILL), SKILL).toBe(true)
    const front = Object.fromEntries((FRONT.exec(text)?.[1] ?? '').split('\n')
      .map((line) => /^(\w+):\s*(.*)$/.exec(line)).filter((match) => match !== null).map((match) => [match[1], match[2]]))
    expect(front.name).toBe('eye')
    expect(front.description?.length ?? 0).toBeGreaterThan(40)
  })

  it('knows every line the command prints by its code', () => {
    for (const [line, exit] of LINES) expect(exit, line).toBeDefined()
    expect(shown).toEqual({ code: EYE_EXIT.done, out: ['shown'] })
  })

  it('shows only commands the command parses', async () => {
    const listed = commands()
    expect(listed.length).toBeGreaterThan(0)
    for (const verb of ['look', 'listen', 'show']) expect(listed.map((words) => words[0]), verb).toContain(verb)
    for (const words of listed) expect((await run(words)).code, `harness eye ${words.join(' ')}`).not.toBe(EYE_EXIT.usage)
  })

  it('shows only flags the command reads', async () => {
    for (const flag of flags()) expect((await run([flag, 'look'])).code, flag).not.toBe(EYE_EXIT.usage)
  })

  it('names only the command\'s exit codes, each with its meaning', () => {
    const named = new Set<number>()
    for (const line of lines) {
      for (const match of line.matchAll(/\bexit (\d+)\b/gi)) {
        const code = Number(match[1])
        const name = exitOf(code)
        expect(name, `exit ${code}: not a code harness eye returns`).toBeDefined()
        named.add(code)
        // Named as `exit 4, the Eye could not`: the meaning right after the code.
        const after = line.slice(match.index + match[0].length).toLowerCase()
        expect(after.startsWith(`, ${MEANS[name!].toLowerCase()}`), `exit ${code}, ${MEANS[name!]}`).toBe(true)
      }
    }
    const byNumber = (a: number, b: number) => a - b
    expect([...named].sort(byNumber), 'every code harness eye returns').toEqual(Object.values(EYE_EXIT).sort(byNumber))
  })

  it('shows no code but its commands, flags and the command\'s own lines, word for word', () => {
    // A command's text is the command's to check; anything else, a sentence, a line's start cut with `…`, or a word
    // such as `shown`, is one of the command's own lines.
    const verbs = new Set(commands().map((words) => words[0]))
    const shownFlags = new Set(flags())
    for (const span of code().filter((span) => !span.includes('harness eye') && !verbs.has(span) && !shownFlags.has(span))) {
      expect(lineOf(span), span).toBeDefined()
    }
  })

  it('quotes each line under the exit code it comes with', () => {
    // A top-level item naming `exit N` holds its indented lines and items; any other top-level line ends it.
    let exit: Exit | undefined
    let checked = 0
    for (const line of lines) {
      const opens = /^- .*?\bexit (\d+)\b/i.exec(line)
      if (opens) exit = exitOf(Number(opens[1]))
      else if (line !== '' && !/^\s/.test(line)) exit = undefined
      if (!exit) continue
      for (const quoted of line.matchAll(/`([^`]+)`/g)) {
        const said = lineOf(quoted[1]!)
        if (!said) continue
        checked++
        expect(said[1], `${quoted[1]} comes with exit ${said[1] && EYE_EXIT[said[1]]}, not ${EYE_EXIT[exit]}`).toBe(exit)
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('names every line exit 5 prints', () => {
    // Exit 5 is no Eye for this agent, and each of its lines calls for its own step: none goes without it.
    const named = code().map(lineOf).flatMap((said) => said ? [said[0]] : [])
    for (const [line, exit] of LINES) if (exit === 'noEye') expect(named, line).toContain(line)
  })
})
