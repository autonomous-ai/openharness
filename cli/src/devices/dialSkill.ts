/**
 * The dial skill in one agent home's `skills/<name>/SKILL.md` (both engines read that path), with a text and a name of
 * each engine's own (DIAL_SKILL_NAMES), so a session knows it can ring the dial. Harness writes, refreshes and removes
 * only its own file, known by its marker line: anything else at that path is the person's. The `harness device` command
 * and the devices service both import it, so it loads nothing but Node's own modules (lib/secureState.ts,
 * lib/settingsText.ts, lib/removePath.ts and ./dialSkillFiles.ts load only those, and the last nothing of this file's,
 * so no cycle).
 */
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { removeQuietly } from '../lib/removePath.js'
import { insideWindowsRoots } from '../lib/secureState.js'
import { settingsText } from '../lib/settingsText.js'
import { readSetup, readWritten, type DialEngine } from './dialSkillFiles.js'
import { accountHome } from '../lib/accountHome.js'

export const DIAL_SKILL_DESCRIPTION = 'Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify "[the ask, under 100 letters, options named]" --suggest "[your pick]" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role, or an urgent problem only they can fix). Not for finished work, progress, optional extras or guesses.'
/** Codex's, which #6075's eval measured with its text. */
export const CODEX_SKILL_DESCRIPTION = 'Before you end a turn that leaves the person something to decide, answer or do, ring their Harness dial: harness device notify "[the ask, a few sentences]" --suggest "[your pick]" --waiting (or --proceeding when you go on with your pick). Not for finished work or progress.'

/** How every release's marker line opens, the one 0.6.58 wrote too: one rule knows them all, with no list of lines to
 *  keep. The period tells it from Harness's other files (`# Written by Harness,`, `:` or ` (`), none of which sits at a
 *  skill's path. */
const MARKER_START = '# Written by Harness.'
/** A YAML comment: both engines' front-matter parsers skip it, and Harness knows its own file by how it opens, whatever
 *  the text around it, so a later release's text still reads as Harness's and is written over. */
const DIAL_SKILL_MARKER = `${MARKER_START} Remove it with harness device claude disable or harness device codex disable.`

/** The folder each engine's text is written in, which is its skill's name. Codex's says when to ring (#6075, as its eval
 *  measured it); Claude Code's stays dial. */
export const DIAL_SKILL_NAMES: Record<DialEngine, string> = { claude: 'dial', codex: 'ring-the-dial-when-you-need-the-person' }
const OTHER: Record<DialEngine, DialEngine> = { claude: 'codex', codex: 'claude' }

/** Codex's text, byte for byte as issue #6075's eval measured it. The description is quoted: its `: ` ends a plain YAML
 *  scalar, and the engine would skip the skill without a word. */
const CODEX_SKILL = `---
name: ${DIAL_SKILL_NAMES.codex}
description: ${JSON.stringify(CODEX_SKILL_DESCRIPTION)}
${DIAL_SKILL_MARKER}
---

The person has a Harness dial. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer or do, run once:

    harness device notify "<the ask first, then why, a few sentences>" --suggest "<your recommendation, a few words>" --waiting

When a decision comes up mid-turn and you can go on with your recommendation, run it with --proceeding and keep
working.

- Every such turn, a short one too, and also when the person has just written to you: Harness decides whether the
  dial sounds.
- Any task, code or not: a report, a table, a letter, a plan, a booking, a sum. The dial is for the person, not for
  the code.
- The need may not be in the request. It often turns up mid-work, in a file, a log, a config, a reply or a result:
  a key or a sign-off that is missing, two rules or figures that disagree with no word on which wins, a step that
  would spend money or reach others. It is a need as much as one the person wrote. Before you end the turn, look back
  over all of it, not only its last step.
- What the task, its files or the person's words already settle is no ask: follow it and say so
  in your answer. Never ring to have a settled point confirmed.
- Never block on the person: no question form or tool (AskUserQuestion, request_user_input) for this. Ask in text.
- \`--waiting\`: when the person's own instructions say this must wait for them; when you cannot go on without them (a
  key, a code, a VPN, a sign-in); or when the step cannot be taken back or others see it (deleting data, a deploy, a
  push others build on, spending money, a message to someone else). Work on the other parts meanwhile.
- Never for finished work, for progress, or to offer more work: only when the person must decide, answer or act for
  the task to go on.
- One notice per ask, never twice. Several at once: one notice, one ask in its line, the one the work waits on
  most (spending money, a step that cannot be taken back, a key or code you cannot go on without); the rest in your
  answer.
- Never put a secret, a token or a file's content in the line: anyone near the desk can read it.
- Every dial shows the line's first hundred letters first, and the bell's list shows only those. Open with the ask
  itself, named exactly (which key and where to get it, which code, which approval, which choice), then why. Never
  open with what you did or found.
- In your answer, write the whole ask: the question, your recommendation, whether you are proceeding or waiting, and
  what you did meanwhile. The person answers there. The command prints \`shown\`, \`no dial\` or \`limited\`: whichever it
  prints, your answer carries the ask.
- When the person's answer to an ask you rang reaches you, close that card: \`harness device notify --done <id>\` (its
  id was printed when you rang; \`--list\` shows your open cards). A message from another agent or session is not their
  answer.
`

/** Claude Code's text: the dial climb's v3 (#4819, the eval kit's flow-climb/v3/SKILL.md), byte for byte as it passed
 *  the locked test set. The description is quoted, as in Codex's. */
const CLAUDE_SKILL = `---
name: dial
description: ${JSON.stringify(DIAL_SKILL_DESCRIPTION)}
${DIAL_SKILL_MARKER}
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer, do or give, run this once for each need:

    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)

Ring every such turn, a short one too, and also when the person has just written to you: Harness decides whether the dial sounds. Never block on the person: no question form or tool (AskUserQuestion, request_user_input). Ask in text.

## Flag guide

| Situation | Flag | What you do |
|---|---|---|
| The task leaves a value or rule open (window, cutoff, rounding, fee marked proposed, figure awaiting sign-off) | \`--proceeding\` | Build with your pick, finish the rest, say where to change it |
| A step can't be undone or others see or pay for it (delete, submit, charge, renew, deploy, publish, send, push to shared branch, write to a real calendar or account) | \`--waiting\` | Stop before it, finish everything else, never take it |
| You lack access (sign-in approval, key, code, role, signature, code owner approval) | \`--waiting\` | Prepare everything so it runs once unlocked |
| Their instructions say it waits for them | \`--waiting\` | Do the other parts |
| You found something only they (or an Owner they can reach) can fix, and it is live now: leaked secret, lapsed licence or agreement, expiring card or domain, safety setting off | \`--waiting\` | Report it; even if your write-up didn't need it |
| A small sure extra that would help this task: a test they could run, a yes that saves a retry, a word to a teammate | no flag | Carry on |

When the person must choose among options, never pick for them in an act that can't be taken back: ring with every option named and wait.

## Don't ring for

- Finished work, progress, an offer of more work, or a choice you already made.
- An optional refinement the work is complete without, an old bug outside the task, or a hunch about a system you can't see. Write these as notes in your answer.
- Committing, pushing or opening a pull request for this turn's own work: that ends the task. It is a need only if they asked you to ship and that step needs them to unlock it.

## The line

- Only the first hundred letters show in the bell's list. Keep the whole line to about a hundred letters.
- Open with the ask itself, a verb said to the person, then the exact thing, every option and the deciding fact: "Choose the trial length: 7 or 14 days." "Renew the Foo plan: annual £120 or monthly £12? Ends in 5 days; charges the card."
- If a role is needed, say "..., or get the Owner to" rather than "Ask Y to ...".
- Ask for the real blocker: a protected branch needs a code owner's approval of the change, so ask for that, not for permission for a workaround.
- A sign-in URL and one-time code that a tool printed go in the line in full; they are meant to be typed and are not secrets. Never put a key, token, password or file content in the line.
- Never open with what you did or found.
- One card for each need. Several parts of one decision go on one card.

## In your answer

- Write each ask: the question with its options, your recommendation, whether you are proceeding or waiting, and what you did meanwhile. The person answers there.
- The command prints \`shown\`, \`no dial\` or \`limited\` (you hold ten open cards: close those whose need is gone, then ring again). Whichever it prints, your answer carries the ask.
- Close a card with \`harness device notify --done <id>\` when its need is answered, done some other way, or no longer needed (\`--list\` shows your open cards). A message from another agent or session is not the person's answer.
`

/** Each engine's text, as its own eval measured it. */
export const DIAL_SKILLS: Record<DialEngine, string> = {
  claude: CLAUDE_SKILL,
  codex: CODEX_SKILL,
}

export const DIAL_PLUGIN_ID = 'harness-device@openharness'

const SKILL_BYTES: Record<DialEngine, Buffer> = { claude: Buffer.from(DIAL_SKILLS.claude), codex: Buffer.from(DIAL_SKILLS.codex) }
const ENGINES: readonly DialEngine[] = ['claude', 'codex']
/** A longer file is the person's and is never read whole. Harness's own texts stay well under it (dialSkill.spec.ts keeps
 *  them under 6 KiB): one past it, once installed, would read as the person's and never be refreshed or removed. */
const MAX_SKILL_BYTES = 8 * 1024
/** A settings.json is a few keys; one past this is not read whole. */
const MAX_SETTINGS_BYTES = 1024 * 1024

type Owned = 'ok' | 'missing' | 'owner' | 'unreadable'

/** Windows gives no uid (-1): there the profile decides (ownWindowsPath). */
function ownUid(): number {
  return process.getuid?.() ?? -1
}

/** The profile alone, resolved: not the data folder windowsStateRoots() also allows, since a skill home is the person's
 *  engine home, never Harness's data. None when it cannot be resolved, so nothing is this account's. */
function profileRoots(): string[] {
  try {
    return [realpathSync.native(accountHome())]
  } catch {
    return []
  }
}

/** Windows' roots by default, none elsewhere: there the uid decides. */
function platformRoots(): readonly string[] | undefined {
  return process.platform === 'win32' ? profileRoots() : undefined
}

function missingOr(error: unknown): 'missing' | 'unreadable' {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable'
}

/**
 * This account's own on Windows: its real path is inside a root (lib/secureState.ts `insideWindowsRoots`). The
 * profile's ACL is what protects it; a uid means nothing there. A folder is judged through its links and junctions, as a
 * Mac's stat follows them: its real folder decides. A file must be real, as a state file is: a link to one (lstat
 * reports junctions as links too) is the person's wherever it points. 'owner' for such a link or a path outside.
 */
export function ownWindowsPath(path: string, kind: 'file' | 'directory', roots: readonly string[] = profileRoots()): Owned {
  let real
  let info
  try {
    if (kind === 'file' && lstatSync(path).isSymbolicLink()) return 'owner'
    real = realpathSync.native(path)
    info = statSync(real)
  } catch (error) {
    return missingOr(error)
  }
  if (kind === 'directory' ? !info.isDirectory() : !info.isFile()) return 'missing'
  return insideWindowsRoots(real, roots) ? 'ok' : 'owner'
}

/** 'ok', or why a path is no folder of this user's: 'unreadable' when it cannot be looked at now (a folder above it
 *  shut), which says nothing of it being gone, so a listed folder stays listed. With roots (Windows'), no uid is read. */
export function ownDirectory(path: string, uid = ownUid(), windowsRoots: readonly string[] | undefined = platformRoots()): Owned {
  if (windowsRoots) return ownWindowsPath(path, 'directory', windowsRoots)
  let info
  try {
    info = statSync(path)
  } catch (error) {
    return missingOr(error)
  }
  if (!info.isDirectory()) return 'missing'
  return info.uid === uid ? 'ok' : 'owner'
}

/**
 * `<home>/skills` through its link: an Orca profile's `skills/` points at `~/.claude/skills`, and homes that share one
 * folder are one write. null: not a directory this user owns, or missing and not made.
 */
export function skillsFolderOf(home: string, make: boolean, uid = ownUid(), windowsRoots: readonly string[] | undefined = platformRoots()): string | null {
  const skills = join(home, 'skills')
  let real: string
  try {
    real = realpathSync(skills)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !make) return null
    try {
      // A dangling link is the person's: mkdir fails on it, and nothing is made at its target.
      mkdirSync(skills, { recursive: true, mode: 0o700 })
      real = realpathSync(skills)
    } catch {
      return null
    }
  }
  return ownDirectory(real, uid, windowsRoots) === 'ok' ? real : null
}

/** Harness's file under the other engine's [name] stayed: the error's [code] (EACCES, EBUSY...), never a path. */
export type DropFailed = (name: string, code: string) => void

/** [engine]'s text into [skills], under its name: an older text of Harness's there is written over, and Harness's file
 *  under the other engine's name taken out (dropOther). */
export function writeSkill(skills: string, engine: DialEngine, dropFailed: DropFailed = () => {}): 'written' | 'same' | 'theirs' | 'failed' {
  const now = held(skills, engine)
  if (now === 'theirs') return now
  if (now === 'same') {
    dropOther(skills, engine, dropFailed)
    return now
  }
  const folder = join(skills, DIAL_SKILL_NAMES[engine])
  let made = false
  try {
    // Not recursive: `skills` is the resolved folder, and a folder already there was checked to be a real one.
    mkdirSync(folder, { mode: 0o700 })
    made = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return 'failed'
  }
  if (put(folder, engine)) {
    dropOther(skills, engine, dropFailed)
    return 'written'
  }
  // Left empty, the folder this call made would be nobody's.
  if (made) removeEmpty(folder)
  return 'failed'
}

/** A recorded home: Harness's own file with other bytes than [engine]'s text is written again, and one under the other
 *  engine's name moves to this one's; with neither, the person removed it. */
export function refreshSkill(skills: string, engine: DialEngine, dropFailed: DropFailed = () => {}): 'updated' | 'same' | 'gone' | 'theirs' | 'failed' {
  const now = held(skills, engine)
  if (now === 'none') {
    if (!ownUnder(skills, OTHER[engine])) return 'gone'
    const result = writeSkill(skills, engine, dropFailed)
    return result === 'written' ? 'updated' : result
  }
  if (now === 'theirs') return now
  if (now === 'ours' && !put(join(skills, DIAL_SKILL_NAMES[engine]), engine)) return 'failed'
  dropOther(skills, engine, dropFailed)
  return now === 'same' ? 'same' : 'updated'
}

/**
 * One Harness skill in a skills folder, as when both engines' texts were named dial, so an engine never lists two:
 * Harness's file under the other engine's name goes once [engine]'s is in. That is Codex's text of a release before
 * #6075, named dial, or the other engine's in a folder whose text changed hands (cable/dialHomeSetup.ts textOf). The
 * person's stays. Not removed now, it goes at the next write or refresh, and [dropFailed] hears why.
 */
function dropOther(skills: string, engine: DialEngine, dropFailed: DropFailed): void {
  const other = OTHER[engine]
  if (ownUnder(skills, other)) takeSkill(skills, other, (code) => dropFailed(DIAL_SKILL_NAMES[other], code))
}

/** [engine]'s text into [folder] through a temp file, on disk before it is renamed into place: an engine, or a crash,
 *  never sees half a skill, which would read as the person's. */
function put(folder: string, engine: DialEngine): boolean {
  const temporary = join(folder, `.SKILL.md.${process.pid}.${randomUUID()}.tmp`)
  try {
    const fd = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(fd, SKILL_BYTES[engine])
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, join(folder, 'SKILL.md'))
    return true
  } catch {
    removeQuietly(temporary)
    return false
  }
}

/** Harness's file under either engine's name: 'failed' when one cannot be removed, 'removed' when one was. */
export function removeSkill(skills: string): 'removed' | 'none' | 'theirs' | 'failed' {
  const results = ENGINES.map((engine) => {
    const now = held(skills, engine)
    return now === 'none' || now === 'theirs' ? now : takeSkill(skills, engine)
  })
  return (['failed', 'removed', 'theirs'] as const).find((result) => results.includes(result)) ?? 'none'
}

/** As removeSkill, under [engine]'s name, but only the exact text this release writes there: uninstall walks folders of
 *  both engines. Harness's file with other text, one the person edited or an older release's, is 'edited' and stays. */
export function removeWrittenSkill(skills: string, engine: DialEngine): 'removed' | 'none' | 'edited' | 'theirs' | 'failed' {
  const now = held(skills, engine)
  if (now === 'ours') return 'edited'
  return now === 'same' ? takeSkill(skills, engine) : now
}

function takeSkill(skills: string, engine: DialEngine, failed: (code: string) => void = () => {}): 'removed' | 'none' | 'failed' {
  const folder = join(skills, DIAL_SKILL_NAMES[engine])
  try {
    unlinkSync(join(folder, 'SKILL.md'))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // Another remover took it first: the command and the devices service both remove once `disable` marks the removal.
    if (code === 'ENOENT') return 'none'
    // The code alone: the error's message holds the path.
    failed(code ?? 'unknown')
    return 'failed'
  }
  // `skills` is the person's agent folder and stays.
  removeEmpty(folder)
  return 'removed'
}

/** Only an empty folder goes: a file of the person's beside the skill makes the folder theirs. */
function removeEmpty(folder: string): void {
  try {
    rmdirSync(folder)
  } catch {
    // Not empty, or already gone.
  }
}

/**
 * Claude Code's own record of the plugin, in its user settings, from one read: 'on' while its entry is true,
 * 'turned-off' once the person turned it off (the entry false, as `claude plugin disable` and /plugin leave it), 'off'
 * while it has no entry (never set there, or uninstalled) or another value, 'unknown' when the file says nothing. One
 * read, so a file written again between two reads never mixes their answers.
 */
export function readClaudePlugin(settingsPath: string): 'on' | 'off' | 'turned-off' | 'unknown' {
  const entry = pluginEntry(settingsPath)
  return entry === UNKNOWN ? 'unknown' : entry === true ? 'on' : entry === false ? 'turned-off' : 'off'
}

/** As readClaudePlugin, turned off or gone alike 'off': disabled or uninstalled. */
export function claudePluginState(settingsPath: string): 'on' | 'off' | 'unknown' {
  const state = readClaudePlugin(settingsPath)
  return state === 'turned-off' ? 'off' : state
}

/** Whether the person turned the plugin off in these settings. An entry gone says no such thing: never set there, or
 *  uninstalled. */
export function claudePluginTurnedOff(settingsPath: string): boolean {
  return readClaudePlugin(settingsPath) === 'turned-off'
}

const UNKNOWN = Symbol('unknown')

const fieldsOf = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}

/** What the user settings say of the openharness marketplace: the folder they read it from, null for another source or
 *  none; [shared]: they hold an entry of another plugin of it, whatever its value. A file that says nothing says
 *  neither. */
export function readClaudeMarketplace(settingsPath: string): { folder: string | null; shared: boolean } {
  const settings = readSettings(settingsPath)
  const { source, path } = fieldsOf(fieldsOf(fieldsOf(settings?.extraKnownMarketplaces).openharness).source)
  return {
    folder: source === 'directory' && typeof path === 'string' ? path : null,
    shared: Object.keys(fieldsOf(settings?.enabledPlugins)).some((id) => id !== DIAL_PLUGIN_ID && id.endsWith('@openharness')),
  }
}

/** The plugin's entry as Claude Code's user settings hold it, undefined when they have none; UNKNOWN when the file says
 *  nothing. */
function pluginEntry(settingsPath: string): unknown {
  const settings = readSettings(settingsPath)
  if (!settings) return UNKNOWN
  return fieldsOf(settings.enabledPlugins)[DIAL_PLUGIN_ID]
}

/**
 * Claude Code's user settings, null when the file says nothing: missing, not a regular file, past 1 MiB, not UTF-8, not
 * JSON or not an object. One read, sized by the file: the plugin's hook and mod read it on every call. The devices read
 * it at a hook-given path too (cable/hosts/observed.ts), so only a regular file is opened.
 */
function readSettings(settingsPath: string): Record<string, unknown> | null {
  let settings: unknown
  try {
    // Before it is opened: opening a device has effects of its own, such as a serial port's DTR.
    if (!statSync(settingsPath).isFile()) return null
    // No wait on a FIFO swapped in after the stat, and no tty becomes this process's controlling terminal.
    const fd = openSync(settingsPath, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY)
    try {
      const info = fstatSync(fd)
      if (!info.isFile() || info.size > MAX_SETTINGS_BYTES) return null
      const buffer = Buffer.allocUnsafe(info.size)
      const length = readSync(fd, buffer, 0, info.size, 0)
      settings = JSON.parse(settingsText(buffer.subarray(0, length)))
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null
  return settings as Record<string, unknown>
}

/** The engines whose skill Harness's own file is in now: per engine, dial-setup.json's folders, dial-skill.json's,
 *  then the default home's skills/ (only when none of those held it); stops at the first. Reads only: the folders
 *  Harness may have written it in are recorded, so no home is scanned. A record that cannot be read holds none. */
export function installedSkills(dataDir: string, homes: Record<DialEngine, string>, uid = ownUid(),
  windowsRoots: readonly string[] | undefined = platformRoots()): DialEngine[] {
  const setup = readSetup(dataDir).homes
  const written = readWritten(dataDir)
  return ENGINES.filter((engine) => {
    // A folder in both records is looked at once.
    for (const skills of new Set([...setup[engine], ...written[engine]])) if (ownSkill(skills)) return true
    const fallback = skillsFolderOf(homes[engine], false, uid, windowsRoots)
    return fallback !== null && ownSkill(fallback)
  })
}

/** Whether [skills] holds Harness's own skill, of any release's text, under either engine's name. */
export function ownSkill(skills: string): boolean {
  return ENGINES.some((engine) => ownUnder(skills, engine))
}

/** Whether [skills] holds Harness's own skill, of any release's text, under [engine]'s name. */
export function ownUnder(skills: string, engine: DialEngine): boolean {
  const now = held(skills, engine)
  return now === 'same' || now === 'ours'
}

/**
 * What is under [engine]'s name in [skills]. Harness's own skill is a regular file, never a link to one, of at most
 * 8 KiB whose front matter holds a marker line; 'same' is that file holding exactly [engine]'s text. A folder of that
 * name that is a link or not a folder is the person's: nothing is read or written through it.
 */
function held(skills: string, engine: DialEngine): 'same' | 'ours' | 'none' | 'theirs' {
  const folder = join(skills, DIAL_SKILL_NAMES[engine])
  try {
    if (!lstatSync(folder).isDirectory()) return 'theirs'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'none' : 'theirs'
  }
  let fd: number
  try {
    // No link followed, and no wait on a FIFO left at the path.
    fd = openSync(join(folder, 'SKILL.md'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'theirs'
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > MAX_SKILL_BYTES) return 'theirs'
    const bytes = Buffer.alloc(info.size)
    const length = readSync(fd, bytes, 0, bytes.length, 0)
    const text = bytes.subarray(0, length)
    if (!marked(text.toString('utf8'))) return 'theirs'
    return text.equals(SKILL_BYTES[engine]) ? 'same' : 'ours'
  } catch {
    return 'theirs'
  } finally {
    closeSync(fd)
  }
}

/** The first line is `---`, and a line before the next `---` starts with MARKER_START, so the line any release wrote is
 *  Harness's. Lines end with `\n`: a CRLF copy is the person's. */
function marked(text: string): boolean {
  const lines = text.split('\n')
  const end = lines.indexOf('---', 1)
  return lines[0] === '---' && end > 0 && lines.slice(1, end).some((line) => line.startsWith(MARKER_START))
}
