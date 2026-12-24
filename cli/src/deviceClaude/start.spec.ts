/**
 * The line a session starts with, and `runStart` as the plugin's SessionStart hook runs it: Harness's own dial skill
 * looked for in throwaway agent homes, the hook's input handed as stdin. The person's ~/.claude and ~/.codex are never
 * touched.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CODEX_SKILL_DESCRIPTION, DIAL_SKILLS, DIAL_SKILL_DESCRIPTION, DIAL_SKILL_NAMES, skillsFolderOf, writeSkill } from '../devices/dialSkill.js'
import { CODEX_START_LINE, DIAL_START_LINE, ownSkillIn, runStart, startOutput } from './start.js'

const LINE = 'The person has a Harness dial. Before you end a turn that leaves them something to decide, answer, do or give, load the dial skill and follow it. Not for finished work or progress.'
/** Codex's line as #6075's eval measured it (its sealed-val arm's start.ts), word for word. */
const CODEX_LINE = 'The person has a Harness dial; the skill ring-the-dial-when-you-need-the-person says how to use it. A turn that ends leaving them something to decide, answer or do, in any task, code or not, and also when the need turned up mid-work, runs once: harness device notify "<the ask first, then why>" --suggest "<your pick>" --waiting (or --proceeding when you go on with your pick). Finished work, progress and what the task already settles ring nothing. Anyone near the dial can read the line, so it never holds a secret, a token or file content.'
/** The skill 0.6.58 wrote, with its marker line: homes still hold it. */
const OLD_SKILL = '---\nname: dial\ndescription: older\n# Written by Harness. Turn off the agent in Harness Device to remove it.\n---\n\nOlder.\n'
/** A person's own dial skill: no marker line. */
const PERSONS = '---\nname: dial\ndescription: mine\n---\n\nMine.\n'

const cleanup: string[] = []
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'start-'))
  cleanup.push(dir)
  return dir
}

/** [text] at the dial skill's path in [home]. */
function skillIn(home: string, text: string): void {
  mkdirSync(join(home, 'skills', 'dial'), { recursive: true })
  writeFileSync(join(home, 'skills', 'dial', 'SKILL.md'), text)
}

async function* chunks(...parts: string[]): AsyncIterable<string> {
  yield* parts
}

describe('the line', () => {
  it('the line is the spec\'s, word for word', () => {
    expect(DIAL_START_LINE).toBe(LINE)
  })

  it('Codex\'s line is the one its eval measured, word for word', () => {
    expect(CODEX_START_LINE).toBe(CODEX_LINE)
  })

  it('Claude Code\'s line is at most 300 characters of printable ASCII on one line, names the moment, sends the agent to the dial skill and carries no command', () => {
    expect(DIAL_START_LINE.length).toBeLessThanOrEqual(300)
    expect(DIAL_START_LINE).toMatch(/^[\x20-\x7e]+$/)
    expect(DIAL_START_LINE).not.toMatch(/[<>]/)
    expect(DIAL_START_LINE).toContain('decide, answer, do or give')
    expect(DIAL_START_LINE).toContain('dial skill')
    for (const word of ['harness device notify', '--suggest', '--waiting', '--proceeding']) expect(DIAL_START_LINE).not.toContain(word)
  })

  // Codex's carries the command itself: the eval measured the line and the skill together.
  it('Codex\'s line is printable ASCII on one line, names the moment and its skill, and carries the notify command', () => {
    expect(CODEX_START_LINE).toMatch(/^[\x20-\x7e]+$/)
    expect(CODEX_START_LINE).toContain('decide, answer or do')
    expect(CODEX_START_LINE).toContain(`the skill ${DIAL_SKILL_NAMES.codex} says how to use it`)
    for (const word of ['harness device notify', '--suggest', '--waiting', '--proceeding']) expect(CODEX_START_LINE).toContain(word)
  })

  it.each([
    ['claude', DIAL_START_LINE, DIAL_SKILL_DESCRIPTION, 'decide, answer, do or give'],
    ['codex', CODEX_START_LINE, CODEX_SKILL_DESCRIPTION, 'decide, answer or do'],
  ])('%s\'s line and its dial skill\'s description agree on the moment', (_engine, line, description, moment) => {
    expect(description).toContain(moment)
    expect(line).toContain(moment)
  })

  // Claude Code's v3 description goes on past "Not for finished work" (progress, optional extras or guesses).
  it('Claude Code\'s line and description both leave out finished work', () => {
    for (const text of [DIAL_START_LINE, DIAL_SKILL_DESCRIPTION]) expect(text).toContain('Not for finished work')
  })

  it.each([['claude', DIAL_START_LINE], ['codex', CODEX_START_LINE]] as const)('startOutput is %s\'s SessionStart JSON on one line', (engine, line) => {
    expect(startOutput(engine)).not.toContain('\n')
    expect(JSON.parse(startOutput(engine))).toStrictEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: line } })
  })
})

describe('ownSkillIn', () => {
  it('is true for Harness\'s skill in the home', () => {
    const home = folder()
    expect(writeSkill(skillsFolderOf(home, true)!, 'claude')).toBe('written')
    expect(ownSkillIn(home)).toBe(true)
  })

  it('is true for Codex\'s skill under its own name', () => {
    const home = folder()
    expect(writeSkill(skillsFolderOf(home, true)!, 'codex')).toBe('written')
    expect(readFileSync(join(home, 'skills', DIAL_SKILL_NAMES.codex, 'SKILL.md'), 'utf8')).toBe(DIAL_SKILLS.codex)
    expect(ownSkillIn(home)).toBe(true)
  })

  it('is true for an older release\'s text, by its marker line', () => {
    const home = folder()
    skillIn(home, OLD_SKILL)
    expect(ownSkillIn(home)).toBe(true)
  })

  // An Orca profile's skills/ links to ~/.claude/skills.
  it.skipIf(process.platform === 'win32')('is true through a skills/ that links to another home\'s folder', () => {
    const other = folder()
    skillIn(other, DIAL_SKILLS.claude)
    const home = folder()
    symlinkSync(join(other, 'skills'), join(home, 'skills'))
    expect(ownSkillIn(home)).toBe(true)
  })

  it.each<[string, (home: string) => void]>([
    ['no skills/', () => {}],
    ['no dial/', (home) => mkdirSync(join(home, 'skills'))],
    ['the person\'s own SKILL.md without the marker', (home) => skillIn(home, PERSONS)],
    ['the skill as CRLF', (home) => skillIn(home, DIAL_SKILLS.claude.replaceAll('\n', '\r\n'))],
    ['skills a file', (home) => writeFileSync(join(home, 'skills'), 'not a folder')],
    ['a skill in another home only', () => skillIn(folder(), DIAL_SKILLS.claude)],
  ])('is false: %s', (_name, arrange) => {
    const home = folder()
    arrange(home)
    expect(ownSkillIn(home)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('is false for a link at dial/SKILL.md to Harness\'s text', () => {
    const other = folder()
    skillIn(other, DIAL_SKILLS.claude)
    const home = folder()
    mkdirSync(join(home, 'skills', 'dial'), { recursive: true })
    symlinkSync(join(other, 'skills', 'dial', 'SKILL.md'), join(home, 'skills', 'dial', 'SKILL.md'))
    expect(ownSkillIn(home)).toBe(false)
  })
})

describe('runStart', () => {
  const project = () => folder()
  const START_INPUT = (cwd: string) => ({ session_id: 's-1', hook_event_name: 'SessionStart', source: 'startup', cwd })

  async function start(stdin: AsyncIterable<string>, options: { engine?: 'claude' | 'codex'; dataDir?: string; home?: string; acts?: () => boolean; out?: (line: string) => void } = {}) {
    const out: string[] = []
    const code = await runStart({
      stdin, engine: options.engine ?? 'claude', dataDir: options.dataDir ?? folder(), home: options.home ?? folder(), acts: options.acts ?? (() => true),
      out: options.out ?? ((line) => { out.push(line) }),
    })
    return { code, out }
  }

  it('prints the line once when the plugin acts', async () => {
    expect(await start(chunks(JSON.stringify(START_INPUT(project()))))).toEqual({ code: 0, out: [startOutput('claude')] })
  })

  it('prints Codex\'s own line for a Codex home that holds Codex\'s skill', async () => {
    const home = folder()
    expect(writeSkill(skillsFolderOf(home, true)!, 'codex')).toBe('written')
    const { code, out } = await start(chunks(JSON.stringify(START_INPUT(project()))), { engine: 'codex', home })
    expect([code, out.map((line) => JSON.parse(line).hookSpecificOutput.additionalContext)]).toEqual([0, [CODEX_LINE]])
  })

  // Each line names its engine's skill. A Codex home holds Harness's skill as dial alone where its skills folder is Claude
  // Code's too, which keeps Claude Code's text, or where an older release wrote Codex's, until the devices move it.
  it.each([['Claude Code\'s text', DIAL_SKILLS.claude], ['an older release\'s text', OLD_SKILL]])(
    'prints Claude Code\'s line, which names dial, for a Codex home that holds Harness\'s skill as dial alone: %s', async (_name, text) => {
      const home = folder()
      skillIn(home, text)
      const input = () => chunks(JSON.stringify(START_INPUT(project())))
      expect(await start(input(), { engine: 'codex', home })).toEqual({ code: 0, out: [startOutput('claude')] })
      // Codex's own beside it, as when its removal failed: Codex's line.
      mkdirSync(join(home, 'skills', DIAL_SKILL_NAMES.codex))
      writeFileSync(join(home, 'skills', DIAL_SKILL_NAMES.codex, 'SKILL.md'), DIAL_SKILLS.codex)
      expect(await start(input(), { engine: 'codex', home })).toEqual({ code: 0, out: [startOutput('codex')] })
      // Claude Code's line stays its own.
      expect(await start(input(), { engine: 'claude', home })).toEqual({ code: 0, out: [startOutput('claude')] })
    })

  it('prints nothing when the plugin does not act', async () => {
    expect(await start(chunks(JSON.stringify(START_INPUT(project()))), { acts: () => false })).toEqual({ code: 0, out: [] })
  })

  it('prints nothing and returns 0 when acts throws', async () => {
    expect(await start(chunks(JSON.stringify(START_INPUT(project()))), { acts: () => { throw new Error('unreadable') } }))
      .toEqual({ code: 0, out: [] })
  })

  it('returns 0 when out throws', async () => {
    expect(await start(chunks(JSON.stringify(START_INPUT(project()))), { out: () => { throw new Error('EPIPE') } }))
      .toEqual({ code: 0, out: [] })
  })

  // Harness's own one-shots (the voice router, the window names) run in the data folder.
  it.each<[string, (dataDir: string) => string]>([
    ['the data folder itself', (dataDir) => dataDir],
    ['the voice router\'s one-shots', (dataDir) => join(dataDir, 'voice-route-scratch')],
    ['the window names\' one-shots', (dataDir) => join(dataDir, 'window-names-scratch')],
  ])('prints nothing for a session in %s', async (_name, cwdOf) => {
    const dataDir = folder()
    expect(await start(chunks(JSON.stringify(START_INPUT(cwdOf(dataDir)))), { dataDir })).toEqual({ code: 0, out: [] })
  })

  it('prints the line for a folder beside the data folder whose name starts with it', async () => {
    const dataDir = folder()
    expect(await start(chunks(JSON.stringify(START_INPUT(`${dataDir}-other`))), { dataDir })).toEqual({ code: 0, out: [startOutput('claude')] })
  })

  it.each<[string, () => AsyncIterable<string>]>([
    ['not JSON', () => chunks('{"cwd":')],
    ['a JSON array', () => chunks(JSON.stringify([START_INPUT('/repo')]))],
    ['an object without cwd', () => chunks(JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }))],
    ['a cwd that is not a string', () => chunks(JSON.stringify({ hook_event_name: 'SessionStart', cwd: 7 }))],
    ['over 256 KiB', () => chunks(JSON.stringify({ ...START_INPUT('/repo'), pad: 'x'.repeat(256 * 1024) }))],
  ])('prints nothing for input that is %s', async (_name, stdin) => {
    expect(await start(stdin())).toEqual({ code: 0, out: [] })
  })
})

// The eval runs the variant against a fake harness, so its answer must be this command's output byte for byte.
describe('the eval', () => {
  const V14 = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'evals', 'dial-skill', 'flow', 'v14')

  it('the eval\'s shipped variant, v14, answers exactly what this command prints', () => {
    const answers = JSON.parse(readFileSync(join(V14, 'harness-answers.json'), 'utf8')) as { argv: string[], stdout?: string, stderr?: string, code?: number }[]
    expect(answers.filter((answer) => answer.argv.join(' ') === 'device claude start'))
      .toEqual([{ argv: ['device', 'claude', 'start'], stdout: `${startOutput('claude')}\n` }])
    const hooks = JSON.parse(readFileSync(join(V14, 'hooks.json'), 'utf8')) as Record<string, { matcher: string, hooks: { command: string }[] }[]>
    expect(hooks.SessionStart).toHaveLength(1)
    expect(hooks.SessionStart[0].matcher).toBe('startup|resume|clear|compact')
    expect(hooks.SessionStart[0].hooks.map((hook) => hook.command)).toEqual(['harness device claude start'])
  })
})
