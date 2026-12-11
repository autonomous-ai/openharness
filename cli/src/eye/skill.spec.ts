/**
 * The Eye's agent skill (plugins/harness/skills/eye/SKILL.md) against the command it teaches, so the two cannot drift:
 * every `harness eye` command it shows parses, every flag it shows is one the command reads, every exit code it names
 * is one the command returns, with that code's meaning and words, and no code the command returns is left out.
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { EYE_WHY } from '../cable/eye/eyeWire.js'
import { EYE_EXIT, runEye } from './command.js'

const SKILL = fileURLToPath(new URL('../../../plugins/harness/skills/eye/SKILL.md', import.meta.url))
const COMMAND = fileURLToPath(new URL('./command.ts', import.meta.url))

type Exit = keyof typeof EYE_EXIT
/** The words the skill gives each code: a new code fails to compile here until it has its meaning. */
const MEANS: Record<Exit, string> = {
  done: 'done',
  usage: 'usage',
  couldNot: 'the Eye could not',
  noEye: 'no Eye',
  busy: 'busy',
}
/** The code each of EYE_WHY's lines comes with: a new line fails to compile here until it has its code. */
const CODE_OF: Record<keyof typeof EYE_WHY, Exit> = {
  dark: 'couldNot', empty: 'couldNot', blurry: 'couldNot', covered: 'couldNot', off: 'couldNot',
  noPhoto: 'couldNot', noSound: 'couldNot',
  noEye: 'noEye', notAgent: 'noEye', update: 'noEye',
  lineFull: 'busy', asked: 'busy', busy: 'busy', showGap: 'busy', noTurn: 'busy',
  deleted: 'done',
}

const text = existsSync(SKILL) ? readFileSync(SKILL, 'utf8') : ''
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

/** What the command answers to [words], typed outside an agent: nothing reaches the devices. */
async function run(words: string[]): Promise<{ code: number, out: string[] }> {
  const out: string[] = []
  const never = async (): Promise<never> => { throw new Error('the skill check sent an ask') }
  const code = await runEye(words, {
    dataDir: '/nowhere', env: {}, cwd: '/nowhere', out: (line) => { out.push(line) }, err: () => {},
    ask: never, stream: never,
  })
  return { code, out }
}

const exitOf = (code: number): Exit | undefined => (Object.keys(EYE_EXIT) as Exit[]).find((name) => EYE_EXIT[name] === code)
const whyOf = (words: string): keyof typeof EYE_WHY | undefined =>
  (Object.keys(EYE_WHY) as Array<keyof typeof EYE_WHY>).find((name) => EYE_WHY[name] === words)

describe('the Eye skill', () => {
  it('is in the harness plugin, with its name and when to use it', () => {
    expect(existsSync(SKILL), SKILL).toBe(true)
    const front = Object.fromEntries((FRONT.exec(text)?.[1] ?? '').split('\n')
      .map((line) => /^(\w+):\s*(.*)$/.exec(line)).filter((match) => match !== null).map((match) => [match[1], match[2]]))
    expect(front.name).toBe('eye')
    expect(front.description?.length ?? 0).toBeGreaterThan(40)
  })

  it('shows only commands the command parses', async () => {
    const shown = commands()
    expect(shown.length).toBeGreaterThan(0)
    for (const verb of ['look', 'listen', 'show']) expect(shown.map((words) => words[0]), verb).toContain(verb)
    for (const words of shown) expect((await run(words)).code, `harness eye ${words.join(' ')}`).not.toBe(EYE_EXIT.usage)
  })

  it('shows only flags the command reads', async () => {
    for (const flag of flags()) expect((await run([flag, 'look'])).code, flag).not.toBe(EYE_EXIT.usage)
  })

  it('names only the command\'s exit codes, each with its meaning and its own words', () => {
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
        for (const quoted of line.matchAll(/`([^`]+)`/g)) {
          const why = whyOf(quoted[1]!)
          if (why) expect(CODE_OF[why], `${quoted[1]} comes with exit ${EYE_EXIT[CODE_OF[why]]}`).toBe(name)
        }
      }
    }
    const byNumber = (a: number, b: number) => a - b
    expect([...named].sort(byNumber), 'every code harness eye returns').toEqual(Object.values(EYE_EXIT).sort(byNumber))
  })

  it('quotes the command\'s lines word for word', () => {
    // A quoted sentence is one of the command's own lines; a command's text is the command's to check.
    for (const span of code().filter((span) => !span.includes('harness eye') && /[.!]$/.test(span))) {
      expect(whyOf(span), span).toBeDefined()
    }
  })

  it('holds the command to EYE_EXIT\'s codes', () => {
    // Every code runEye returns or reads off the module's done line is one of EYE_EXIT's: the codes the skill must name.
    const source = readFileSync(COMMAND, 'utf8')
    expect(source.match(/\breturn\s+\d|done\s*===\s*\d/g) ?? []).toEqual([])
  })
})
