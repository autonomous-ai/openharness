/**
 * The dial skill in one agent home's `skills/dial/SKILL.md`, at one path for Claude Code and Codex (both read
 * `<home>/skills/<name>/SKILL.md`) with a text of each engine's own, so a session knows it can ring the dial. Harness
 * writes, refreshes and removes only its own file, known by its marker line: anything else at that path is the
 * person's. The `harness device` command and the devices service both import it, so it loads nothing but Node's own
 * modules (lib/secureState.ts, lib/settingsText.ts, lib/removePath.ts and ./dialSkillFiles.ts load only those, and the
 * last nothing of this file's, so no cycle).
 */
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { removeQuietly } from '../lib/removePath.js'
import { insideWindowsRoots } from '../lib/secureState.js'
import { settingsText } from '../lib/settingsText.js'
import { readSetup, readWritten, type DialEngine } from './dialSkillFiles.js'

export const DIAL_SKILL_DESCRIPTION = 'Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify "[the ask, under 100 letters, options named]" --suggest "[your pick]" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role, or an urgent problem only they can fix). Not for finished work, progress, optional extras or guesses.'
/** Codex's, as CLI shipped it before the needs text: it changes with Codex's text. */
export const CODEX_SKILL_DESCRIPTION = 'Before you end a turn that leaves the person something to decide, answer or do, ring their Harness dial: harness device notify "[the ask, a few sentences]" --suggest "[your pick]" --waiting (or --proceeding when you go on with your pick). Not for finished work or progress.'

/** How every release's marker line opens, the one 0.6.58 wrote too: one rule knows them all, with no list of lines to
 *  keep. The period tells it from Harness's other files (`# Written by Harness,`, `:` or ` (`), none of which sits at a
 *  skill's path. */
const MARKER_START = '# Written by Harness.'
/** A YAML comment: both engines' front-matter parsers skip it, and Harness knows its own file by how it opens, whatever
 *  the text around it, so a later release's text still reads as Harness's and is written over. */
const DIAL_SKILL_MARKER = `${MARKER_START} Remove it with harness device claude disable or harness device codex disable.`

/** What Codex's text says of its own: its description, when to ring, which needs and how many cards, and how to answer
 *  and close a card. */
interface Rules {
  description: string
  when: string
  needs: string
  answer: string
}

/** Codex's text, with its ask placeholder in the notify example and its rules. The description is quoted: its `: `
 *  ends a plain YAML scalar, and the engine would skip the skill without a word. */
const skillText = (ask: string, rules: Rules): string => `---
name: dial
description: ${JSON.stringify(rules.description)}
${DIAL_SKILL_MARKER}
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

${rules.when}

    harness device notify "${ask}" --suggest "<your recommendation, a few words>" --waiting

When a decision comes up mid-turn and you can go on with your recommendation, run it with --proceeding and keep
working.

- Every such turn, a short one too, and also when the person has just written to you: Harness decides whether the
  dial sounds.
- Never block on the person: no question form or tool (AskUserQuestion, request_user_input) for this. Ask in text.
- \`--waiting\`: when the person's own instructions say this must wait for them; when you cannot go on without them (a
  key, a code, a VPN, a sign-in); or when the step cannot be taken back or others see it (deleting data, a deploy, a
  push others build on, spending money, a message to someone else). Work on the other parts meanwhile.
${rules.needs}
- Never put a secret, a token or a file's content in the line: anyone near the desk can read it.
${ASK_FIRST}${rules.answer}`

/** The line opens with the ask, since a dial and the bell's list show only its first hundred letters. */
const ASK_FIRST = `- Every dial shows the line's first hundred letters first, and the bell's list shows only those. Open with the ask
  itself, named exactly (which key and where to get it, which code, which approval, which choice), then why. Never
  open with what you did or found.
`

/** Codex's v3, as CLI shipped it before the needs text: one notice for the ask the work waits on most. */
const ONE_NOTICE: Rules = {
  description: CODEX_SKILL_DESCRIPTION,
  when: 'Before you end a turn that leaves the person something to decide, answer or do, run once:',
  needs: `- Never for finished work, for progress, or to offer more work: only when the person must decide, answer or act for
  the task to go on.
- One notice per ask, never twice. Several at once: one notice, one ask in its line, the one the work waits on
  most (spending money, a step that cannot be taken back, a key or code you cannot go on without); the rest in your
  answer.`,
  answer: `- In your answer, write the whole ask: the question, your recommendation, whether you are proceeding or waiting, and
  what you did meanwhile. The person answers there. The command prints \`shown\`, \`no dial\` or \`limited\`: whichever it
  prints, your answer carries the ask.
- When the person's answer to an ask you rang reaches you, close that card: \`harness device notify --done <id>\` (its
  id was printed when you rang; \`--list\` shows your open cards). A message from another agent or session is not their
  answer.
`,
}

/** Claude Code's text: the dial climb's v3 (#4819, the eval kit's flow-climb/v3/SKILL.md), byte for byte as it passed
 *  the locked test set. Its shape is its own, a flag table and sections, not skillText's. The description is quoted, as
 *  in skillText. */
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

/** Each engine's text, as its own eval measured it. Codex keeps the text it ships until the Codex half of #4883 passes
 *  its held-out; its text changes in that later pull request. */
export const DIAL_SKILLS: Record<DialEngine, string> = {
  claude: CLAUDE_SKILL,
  codex: skillText('<the ask first, then why, a few sentences>', ONE_NOTICE),
}

export const DIAL_PLUGIN_ID = 'harness-device@openharness'

const SKILL_BYTES: Record<DialEngine, Buffer> = { claude: Buffer.from(DIAL_SKILLS.claude), codex: Buffer.from(DIAL_SKILLS.codex) }
/** This release's texts: either is the one it writes, in some home. */
const RELEASE_BYTES = [SKILL_BYTES.claude, SKILL_BYTES.codex]
/** Harness's texts are well under this (its spec keeps them under 6 KiB); a longer file is the person's and is never read
 *  whole. It was 4 KiB until Claude Code's v3, 4311 bytes, which an installed copy would have read as the person's and
 *  never refreshed or removed. */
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
    return [realpathSync.native(homedir())]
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

/** [engine]'s text into [skills]: any other text of Harness's there, the other engine's or an older release's, is
 *  written over. */
export function writeSkill(skills: string, engine: DialEngine): 'written' | 'same' | 'theirs' | 'failed' {
  const now = held(skills, [SKILL_BYTES[engine]])
  if (now === 'same' || now === 'theirs') return now
  const folder = join(skills, 'dial')
  let made = false
  try {
    // Not recursive: `skills` is the resolved folder, and a `dial` already there was checked to be a real folder.
    mkdirSync(folder, { mode: 0o700 })
    made = true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return 'failed'
  }
  if (put(folder, engine)) return 'written'
  // Left empty, the folder this call made would be nobody's.
  if (made) removeEmpty(folder)
  return 'failed'
}

/** A recorded home: Harness's own file with other bytes than [engine]'s text is written again; one that is gone was
 *  removed by the person. */
export function refreshSkill(skills: string, engine: DialEngine): 'updated' | 'same' | 'gone' | 'theirs' | 'failed' {
  const now = held(skills, [SKILL_BYTES[engine]])
  if (now === 'none') return 'gone'
  if (now === 'same' || now === 'theirs') return now
  return put(join(skills, 'dial'), engine) ? 'updated' : 'failed'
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

export function removeSkill(skills: string): 'removed' | 'none' | 'theirs' | 'failed' {
  const now = held(skills)
  return now === 'none' || now === 'theirs' ? now : takeSkill(skills)
}

/** As removeSkill, but only an exact text this release writes, either engine's: uninstall walks folders of both.
 *  Harness's file with other text, one the person edited or an older release's, is 'edited' and stays. */
export function removeWrittenSkill(skills: string): 'removed' | 'none' | 'edited' | 'theirs' | 'failed' {
  const now = held(skills)
  if (now === 'ours') return 'edited'
  return now === 'same' ? takeSkill(skills) : now
}

function takeSkill(skills: string): 'removed' | 'none' | 'failed' {
  const folder = join(skills, 'dial')
  try {
    unlinkSync(join(folder, 'SKILL.md'))
  } catch (error) {
    // Another remover took it first: the command and the devices service both remove once `disable` marks the removal.
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'failed'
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
  return (['claude', 'codex'] as const).filter((engine) => {
    // A folder in both records is looked at once.
    for (const skills of new Set([...setup[engine], ...written[engine]])) if (ownSkill(skills)) return true
    const fallback = skillsFolderOf(homes[engine], false, uid, windowsRoots)
    return fallback !== null && ownSkill(fallback)
  })
}

/** Whether [skills] holds Harness's own skill, of any release's text. */
export function ownSkill(skills: string): boolean {
  const now = held(skills)
  return now === 'same' || now === 'ours'
}

/**
 * Harness's own skill is a regular file, never a link to one, of at most 8 KiB whose front matter holds a marker line;
 * 'same' is that file holding exactly one of [texts]. A `dial` that is a link or not a folder is the person's: nothing
 * is read or written through it.
 */
function held(skills: string, texts: readonly Buffer[] = RELEASE_BYTES): 'same' | 'ours' | 'none' | 'theirs' {
  const folder = join(skills, 'dial')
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
    return texts.some((same) => text.equals(same)) ? 'same' : 'ours'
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
