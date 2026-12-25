/**
 * `harness device claude start`: the plugin's SessionStart hook. It hands a session one line, so the agent knows from its
 * first turn to ring before it ends a turn that leaves the person something to decide, answer, do or give. Claude Code's
 * carries no command: it sends the agent to the dial skill, whose body tells which asks need the person and how to ring
 * (docs/plans/2026-11-26-needs-you-right-design.md, Part 4, Round 2). Codex's carries the notify command itself and names
 * Codex's skill, as #6075's eval measured the line and the skill together. A line names its skill, so a Codex home that
 * holds Harness's skill as dial alone gets Claude Code's line (lineOf).
 *
 * It reads the hook's input (only its `cwd`) and the files that say the dial is set up for the session's engine: the
 * engine's settings or config, dial-skill.json's removal and the skill in the session's own home. It asks no daemon and
 * no network. A session whose folder is the data folder or inside it gets nothing: Harness's own one-shots (the voice
 * router, the window names) run there, and SessionStart runs under `claude -p` and `codex exec` too. Both engines put
 * what this prints into the model's context, so any failure prints nothing, and it always exits 0.
 */
import { ownSkill, ownUnder, skillsFolderOf } from '../devices/dialSkill.js'
import type { DialEngine } from '../devices/dialSkillFiles.js'
import { within } from '../lib/sessionSearch/externals/support.js'
import { hookInput } from './asked.js'

export const DIAL_START_LINE = 'The person has a Harness dial. Before you end a turn that leaves them something to decide, answer, do or give, load the dial skill and follow it. Not for finished work or progress.'
/** Codex's, word for word as #6075's eval measured it with Codex's skill text: it names that skill (DIAL_SKILL_NAMES). A
 *  plain literal, as the eval kit reads it from this file. */
export const CODEX_START_LINE = 'The person has a Harness dial; the skill ring-the-dial-when-you-need-the-person says how to use it. A turn that ends leaving them something to decide, answer or do, in any task, code or not, and also when the need turned up mid-work, runs once: harness device notify "<the ask first, then why>" --suggest "<your pick>" --waiting (or --proceeding when you go on with your pick). Finished work, progress and what the task already settles ring nothing. Anyone near the dial can read the line, so it never holds a secret, a token or file content.'

const START_LINES: Record<DialEngine, string> = { claude: DIAL_START_LINE, codex: CODEX_START_LINE }

/** The SessionStart answer [engine] reads, on one line. */
export function startOutput(engine: DialEngine): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: START_LINES[engine] } })
}

/** Whether Harness's own skill, of any release, is in [home]'s skills folder, found through its link: under [engine]'s
 *  name, or under either. */
export function ownSkillIn(home: string, engine?: DialEngine): boolean {
  try {
    const skills = skillsFolderOf(home, false)
    return skills !== null && (engine === undefined ? ownSkill(skills) : ownUnder(skills, engine))
  } catch {
    return false
  }
}

/**
 * Whose line a session of [engine] in [home] is given: Codex's names Codex's skill, so a Codex home that holds Harness's
 * skill as dial alone gets Claude Code's, which names that one. That is a skills folder Claude Code reads too, which keeps
 * Claude Code's text (cable/dialHomeSetup.ts textOf), or Codex's text an older release wrote, until the devices move it.
 */
function lineOf(engine: DialEngine, home: string): DialEngine {
  return engine === 'codex' && !ownSkillIn(home, 'codex') ? 'claude' : engine
}

export interface StartDeps {
  stdin: AsyncIterable<Buffer | string>
  engine: DialEngine
  dataDir: string
  /** The session's engine home: the name Harness's skill is under there picks the line. */
  home: string
  /** Whether the dial is set up for this engine: its plugin on, not removed, and Harness's skill in its home. */
  acts(): boolean
  out(line: string): void
}

export async function runStart(deps: StartDeps): Promise<0> {
  try {
    const input = await hookInput(deps.stdin)
    const cwd = input?.cwd
    if (typeof cwd === 'string' && !within(deps.dataDir, cwd) && deps.acts()) deps.out(startOutput(lineOf(deps.engine, deps.home)))
  } catch {
    // Nothing printed: the session starts without the line, and the skill still holds it.
  }
  return 0
}
