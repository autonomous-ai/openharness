/**
 * The dial skill in a throwaway agent home each: written, refreshed, checked and removed only as Harness's own, known by
 * its marker line, never over, through or instead of what the person put there. The person's ~/.claude and ~/.codex are
 * never touched.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { CODEX_SKILL_DESCRIPTION, DIAL_SKILLS, DIAL_SKILL_DESCRIPTION, DIAL_SKILL_NAMES, claudePluginState, installedSkills, ownDirectory, ownWindowsPath, readClaudeMarketplace, readClaudePlugin, refreshSkill, removeSkill, removeWrittenSkill, skillsFolderOf, writeSkill } from './dialSkill.js'
import { DIAL_SETUP_FILE, DIAL_SKILL_FILE, writeRemoved, writeSetup } from './dialSkillFiles.js'

const MARKER = '# Written by Harness. Remove it with harness device claude disable or harness device codex disable.'
/** The line 0.6.58 wrote: files in people's homes still hold it. */
const OLD_MARKER = '# Written by Harness. Turn off the agent in Harness Device to remove it.'
const uid = process.getuid!()
const CLAUDE_SKILL = DIAL_SKILLS.claude
const CODEX_SKILL = DIAL_SKILLS.codex
const DESCRIPTION = 'Before you end a turn that leaves the person something to decide, answer, do or give, ring their Harness dial: harness device notify "[the ask, under 100 letters, options named]" --suggest "[your pick]" --proceeding (your pick is built in and easy to change) or --waiting (irreversible, public, paid, needs their sign-in/role, or an urgent problem only they can fix). Not for finished work, progress, optional extras or guesses.'
/** Codex's description: #6075's eval kept it. */
const CODEX_DESCRIPTION = 'Before you end a turn that leaves the person something to decide, answer or do, ring their Harness dial: harness device notify "[the ask, a few sentences]" --suggest "[your pick]" --waiting (or --proceeding when you go on with your pick). Not for finished work or progress.'

/** Codex's skill name since #6075: when to ring, so Codex picks it from its listing. */
const CODEX_NAME = 'ring-the-dial-when-you-need-the-person'
const OTHER = { claude: 'codex', codex: 'claude' } as const
/** Codex's text before #6075, named dial: homes still hold it. */
const PREVIOUS_CODEX = `---
name: dial
description: ${JSON.stringify(CODEX_DESCRIPTION)}
${MARKER}
---

The person has a Harness dial on their desk. It tells them an agent needs them, so they never have to ask.

Before you end a turn that leaves the person something to decide, answer or do, run once:

    harness device notify "<the ask first, then why, a few sentences>" --suggest "<your recommendation, a few words>" --waiting

When a decision comes up mid-turn and you can go on with your recommendation, run it with --proceeding and keep
working.

- Every such turn, a short one too, and also when the person has just written to you: Harness decides whether the
  dial sounds.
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

/** A step run just before the named file call, given its arguments: another remover taking the file first, a write or a
 *  removal that fails, a count of the folders a check looks at, or a record of what was opened. */
const before = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const hooked = <T extends (...args: never[]) => unknown>(name: string, call: T): T =>
    ((...args: Parameters<T>) => {
      before.get(name)?.(...args)
      return call(...args)
    }) as T
  return { ...fs, lstatSync: hooked('lstatSync', fs.lstatSync), renameSync: hooked('renameSync', fs.renameSync),
    unlinkSync: hooked('unlinkSync', fs.unlinkSync), openSync: hooked('openSync', fs.openSync), rmSync: hooked('rmSync', fs.rmSync) }
})

const cleanup: string[] = []
afterEach(() => {
  before.clear()
  // Last first: a folder a test made read-only is opened again before its home is removed.
  for (const dir of cleanup.splice(0).reverse()) {
    if (existsSync(dir)) chmodSync(dir, 0o700)
    rmSync(dir, { recursive: true, force: true })
  }
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dial-home-'))
  cleanup.push(dir)
  return dir
}

/** A home with a real skills folder, resolved as the functions under test return it. */
function skillsAt(home = folder()): string {
  mkdirSync(join(home, 'skills'), { mode: 0o700 })
  return realpathSync(join(home, 'skills'))
}

/** [text] at the skill's path in [skills], under [name], as a person would put it there. */
function skillOf(skills: string, text: string, name = 'dial'): string {
  mkdirSync(join(skills, name), { recursive: true })
  const path = join(skills, name, 'SKILL.md')
  writeFileSync(path, text)
  return path
}

function stamp(path: string): [number, number, number] {
  const info = lstatSync(path)
  return [info.ino, info.mode, info.mtimeMs]
}

describe('the dial skill', () => {
  // Unquoted, the description's `: ` ends the scalar and an engine skips the skill without a word.
  it('the skill\'s front matter is YAML a loader reads, with the marker', () => {
    const file = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(CLAUDE_SKILL)
    expect(file).not.toBeNull()
    expect(parse(file![1])).toEqual({ name: 'dial', description: DIAL_SKILL_DESCRIPTION })
    expect(CLAUDE_SKILL.split('\n')[3]).toBe(MARKER)
    expect(file![2]).toContain('\n    harness device notify "<the ask>" --suggest "<your recommendation, a few words>" --proceeding   (or --waiting)\n')
  })

  // The dial climb's v3 (#4819), cli/evals/dial-skill/flow-climb/v3/SKILL.md, as it passed the locked test set.
  it('Claude Code\'s text is the climb\'s v3, byte for byte', () => {
    expect(DIAL_SKILL_DESCRIPTION).toBe(DESCRIPTION)
    expect(CLAUDE_SKILL).toBe(`---
name: dial
description: ${JSON.stringify(DIAL_SKILL_DESCRIPTION)}
${MARKER}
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
`)
  })

  // Each engine's text was measured as it is: a change to either is a new eval round, never an accident.
  // The hash is v3's SKILL.md file's own.
  it('Claude Code\'s text is pinned by its hash', () => {
    expect(createHash('sha256').update(CLAUDE_SKILL).digest('hex')).toBe('300b3820ee4bd1e37a6a76e9b24cadc2fcd4c6a5efa059907661b670258e64b7')
  })

  // The text #6075's eval measured, cli/evals/dial-skill/flow-codex-sealed-val/v1/SKILL.md, byte for byte: a change is
  // a new eval round, never an accident. The hash is that file's own.
  it('Codex\'s text is the one its eval measured, pinned by its hash', () => {
    expect(createHash('sha256').update(CODEX_SKILL).digest('hex')).toBe('37622be122ae43337931b569db6bb249d7153fdcbdf7cdb849759e8ed531d551')
  })

  it('Codex\'s text is its own, byte for byte, named for when to ring, and opens the line with the ask', () => {
    expect(CODEX_SKILL).toBe(`---
name: ${CODEX_NAME}
description: ${JSON.stringify(CODEX_DESCRIPTION)}
${MARKER}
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
`)
    const file = /^---\n([\s\S]*?)\n---\n/.exec(CODEX_SKILL)
    expect(parse(file![1])).toEqual({ name: CODEX_NAME, description: CODEX_SKILL_DESCRIPTION })
    expect(DIAL_SKILL_NAMES).toEqual({ claude: 'dial', codex: CODEX_NAME })
    expect(CODEX_SKILL_DESCRIPTION).toBe(CODEX_DESCRIPTION)
    const askFirst = "- Every dial shows the line's first hundred letters first"
    expect(CODEX_SKILL).toContain(askFirst)
  })

  it('each engine\'s text goes in a folder of its own name; an older text of Harness\'s there is written over', () => {
    for (const [engine, own] of [['claude', CLAUDE_SKILL], ['codex', CODEX_SKILL]] as const) {
      const name = DIAL_SKILL_NAMES[engine]
      const fresh = skillsAt()
      expect(writeSkill(fresh, engine), engine).toBe('written')
      expect(readdirSync(fresh), engine).toEqual([name])
      expect(readFileSync(join(fresh, name, 'SKILL.md'), 'utf8'), engine).toBe(own)
      expect(writeSkill(fresh, engine), engine).toBe('same')
      expect(refreshSkill(fresh, engine), engine).toBe('same')
      for (const held of [`---\nname: ${name}\n${OLD_MARKER}\n---\n`, `${own}- Older.\n`]) {
        for (const [act, result] of [[writeSkill, 'written'], [refreshSkill, 'updated']] as const) {
          const skills = skillsAt()
          const path = skillOf(skills, held, name)
          expect(act(skills, engine), engine).toBe(result)
          expect(readFileSync(path, 'utf8'), engine).toBe(own)
        }
      }
    }
  })

  // One Harness skill per skills folder, as when both texts were named dial, so Codex never lists two dial skills. Under
  // the other engine's name is an older Codex release's text in dial, or the other engine's text in a folder whose text
  // changed hands (a folder Claude Code reads too keeps Claude Code's).
  it('a write or a refresh moves Harness\'s file under the other engine\'s name into its own, and leaves the person\'s', () => {
    for (const [engine, own, other, otherText] of [
      ['codex', CODEX_SKILL, 'dial', PREVIOUS_CODEX],
      ['codex', CODEX_SKILL, 'dial', CLAUDE_SKILL],
      ['claude', CLAUDE_SKILL, CODEX_NAME, CODEX_SKILL],
    ] as const) {
      for (const [act, result] of [[writeSkill, 'written'], [refreshSkill, 'updated']] as const) {
        const skills = skillsAt()
        skillOf(skills, otherText, other)
        writeFileSync(join(skills, 'notes.md'), 'mine')
        expect(act(skills, engine), `${engine} ${other}`).toBe(result)
        expect(readdirSync(skills).sort(), `${engine} ${other}`).toEqual([DIAL_SKILL_NAMES[engine], 'notes.md'].sort())
        expect(readFileSync(join(skills, DIAL_SKILL_NAMES[engine], 'SKILL.md'), 'utf8')).toBe(own)
      }
    }
    // Both there, the other one left by a removal that failed: the next refresh takes it out.
    const both = skillsAt()
    skillOf(both, PREVIOUS_CODEX)
    skillOf(both, CODEX_SKILL, CODEX_NAME)
    expect(refreshSkill(both, 'codex')).toBe('same')
    expect(readdirSync(both)).toEqual([CODEX_NAME])
    // A file of the person's beside the old one keeps its folder.
    const noted = skillsAt()
    skillOf(noted, PREVIOUS_CODEX)
    writeFileSync(join(noted, 'dial', 'notes.md'), 'mine')
    expect(writeSkill(noted, 'codex')).toBe('written')
    expect(readdirSync(join(noted, 'dial'))).toEqual(['notes.md'])
    // The person's own dial skill stays as it is.
    const persons = '---\nname: dial\ndescription: mine\n---\n\nMine.\n'
    for (const [act, result] of [[writeSkill, 'written'], [refreshSkill, 'gone']] as const) {
      const skills = skillsAt()
      const path = skillOf(skills, persons)
      const at = stamp(path)
      expect(act(skills, 'codex')).toBe(result)
      expect(readFileSync(path, 'utf8')).toBe(persons)
      expect(stamp(path)).toEqual(at)
    }
  })

  it('removeSkill takes Harness\'s file out under either name, removeWrittenSkill this release\'s text of the engine named', () => {
    const skills = skillsAt()
    skillOf(skills, CLAUDE_SKILL)
    skillOf(skills, CODEX_SKILL, CODEX_NAME)
    expect(removeSkill(skills)).toBe('removed')
    expect(readdirSync(skills)).toEqual([])
    for (const [engine, text] of [['claude', CLAUDE_SKILL], ['codex', CODEX_SKILL]] as const) {
      const one = skillsAt()
      skillOf(one, text, DIAL_SKILL_NAMES[engine])
      expect(removeWrittenSkill(one, OTHER[engine]), engine).toBe('none')
      expect(removeWrittenSkill(one, engine), engine).toBe('removed')
      expect(readdirSync(one), engine).toEqual([])
    }
    // Codex's text of an older release, in dial, is not this release's.
    const older = skillsAt()
    skillOf(older, PREVIOUS_CODEX)
    expect(removeWrittenSkill(older, 'claude')).toBe('edited')
  })

  it('Claude Code\'s text keeps the climb\'s sections, and its last bullet closes a card', () => {
    const sections = ['## Flag guide', '## Don\'t ring for', '## The line', '## In your answer'].map((heading) => CLAUDE_SKILL.indexOf(`\n${heading}\n`))
    expect(sections.every((at) => at > 0)).toBe(true)
    expect(sections).toEqual([...sections].sort((a, b) => a - b))
    expect(CLAUDE_SKILL).toContain('| Situation | Flag | What you do |\n|---|---|---|\n')
    const bullets = CLAUDE_SKILL.split('\n- ')
    expect(bullets[bullets.length - 1]).toMatch(/^Close a card with `harness device notify --done <id>`/)
  })

  // These two rules kept an agent from ringing a need that only helps, and folded several needs into one card. Codex's
  // shipped text keeps them until its own held-out passes.
  it('Claude Code\'s text says neither "Several at once" nor "to offer more work"', () => {
    for (const text of [CLAUDE_SKILL, DIAL_SKILL_DESCRIPTION]) {
      expect(text).not.toContain('Several at once')
      expect(text).not.toContain('to offer more work')
    }
  })

  it('each description is one JSON-quoted line of at most 600 characters', () => {
    for (const [text, description] of [[CLAUDE_SKILL, DIAL_SKILL_DESCRIPTION], [CODEX_SKILL, CODEX_SKILL_DESCRIPTION]]) {
      expect(text.split('\n')[2]).toBe(`description: ${JSON.stringify(description)}`)
      expect(description).not.toMatch(/[\r\n]/)
      expect(JSON.stringify(description).length).toBeLessThanOrEqual(600)
    }
  })

  // Claude Code 2.1.332 HTML-escapes these in its skill listing, so the model would read &lt; and &gt; for them.
  it('the descriptions hold no <, > or &', () => {
    for (const description of [DIAL_SKILL_DESCRIPTION, CODEX_SKILL_DESCRIPTION]) expect(description).not.toMatch(/[<>&]/)
  })

  // Harness reads a file at the skill's path only up to 8 KiB: a longer one is the person's, and Harness never refreshes
  // or removes it. Its own texts stay well under that line, or an installed one would be left behind for good.
  it('every text Harness ships is under 6 KiB, with room below the 8 KiB a skill file is read to', () => {
    for (const text of Object.values(DIAL_SKILLS)) expect(Buffer.byteLength(text)).toBeLessThan(6 * 1024)
  })

  it('a marked file of 8 KiB is Harness\'s, and one byte more is the person\'s', () => {
    const sized = (bytes: number): string => {
      const head = `---\nname: dial\n${MARKER}\n---\n\n`
      return head + 'x'.repeat(bytes - head.length - 1) + '\n'
    }
    const ours = skillsAt()
    const path = skillOf(ours, sized(8192))
    expect(statSync(path).size).toBe(8192)
    expect(refreshSkill(ours, 'claude')).toBe('updated')
    expect(readFileSync(path, 'utf8')).toBe(CLAUDE_SKILL)
    const theirs = skillsAt()
    const text = sized(8193)
    skillOf(theirs, text)
    expect(refreshSkill(theirs, 'claude')).toBe('theirs')
    expect(removeSkill(theirs)).toBe('theirs')
    expect(readFileSync(join(theirs, 'dial', 'SKILL.md'), 'utf8')).toBe(text)
  })

  // v3 is 4311 bytes: under the old 4 KiB cap Harness read its own file as the person's, and never refreshed or removed
  // it.
  it('a marked file past 4 KiB is Harness\'s: written over, refreshed, removed, and an edit kept by uninstall', () => {
    const big = `---\nname: dial\n${MARKER}\n---\n\n${'Older.\n'.repeat(700)}`
    expect(Buffer.byteLength(big)).toBeGreaterThan(4096)
    for (const [act, result] of [[writeSkill, 'written'], [refreshSkill, 'updated'], [removeSkill, 'removed']] as const) {
      const skills = skillsAt()
      const path = skillOf(skills, big)
      expect(act(skills, 'claude'), result).toBe(result)
      if (result !== 'removed') expect(readFileSync(path, 'utf8'), result).toBe(CLAUDE_SKILL)
      else expect(existsSync(path), result).toBe(false)
    }
    const skills = skillsAt()
    skillOf(skills, big)
    expect(removeWrittenSkill(skills, 'claude')).toBe('edited')
  })

  it('writeSkill writes Claude Code\'s v3, refreshSkill keeps it, and removeWrittenSkill removes it', () => {
    const skills = skillsAt()
    expect(writeSkill(skills, 'claude')).toBe('written')
    const written = readFileSync(join(skills, 'dial', 'SKILL.md'), 'utf8')
    expect(Buffer.byteLength(written)).toBe(4311)
    expect(written).toContain('\n## Flag guide\n')
    expect(written.split('\n')[2]).toBe(`description: ${JSON.stringify(DESCRIPTION)}`)
    expect(writeSkill(skills, 'claude')).toBe('same')
    expect(refreshSkill(skills, 'claude')).toBe('same')
    expect(removeWrittenSkill(skills, 'claude')).toBe('removed')
    expect(readdirSync(skills)).toEqual([])
  })

  it('the text the previous release wrote is ours, and is written over', () => {
    const PREVIOUS = `---
name: dial
description: ${JSON.stringify(DIAL_SKILL_DESCRIPTION)}
${MARKER}
---

When the task stops on a step only the person can take, ring their dial before you hand it to them:

    harness device notify "<what you need, in one line>"

- Never for progress, and never for "done": only when the person must act.
- At most once for the same need.
- Never put a secret, a token or a file's content in the line: anyone near the desk can read it.
- Still write the full ask in your answer. The command prints \`shown\`, \`no dial\` or \`limited\`: whichever it prints, your answer carries the ask.
`
    for (const [act, result] of [[writeSkill, 'written'], [refreshSkill, 'updated']] as const) {
      const skills = skillsAt()
      const path = skillOf(skills, PREVIOUS)
      expect(act(skills, 'claude')).toBe(result)
      expect(readFileSync(path, 'utf8')).toBe(CLAUDE_SKILL)
    }
  })

  it('the skill\'s marker line names the disable commands', () => {
    expect(CLAUDE_SKILL.split('\n')[3]).toBe('# Written by Harness. Remove it with harness device claude disable or harness device codex disable.')
  })

  it('writes into an empty home, 0700 and 0600', () => {
    const home = folder()
    const skills = skillsFolderOf(home, true)
    expect(skills).toBe(realpathSync(join(home, 'skills')))
    expect(readdirSync(skills!)).toEqual([])
    expect(writeSkill(skills!, 'claude')).toBe('written')
    const path = join(skills!, 'dial', 'SKILL.md')
    expect(readFileSync(path, 'utf8')).toBe(CLAUDE_SKILL)
    expect(statSync(skills!).mode & 0o777).toBe(0o700)
    expect(statSync(join(skills!, 'dial')).mode & 0o777).toBe(0o700)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    // The temp file it wrote first is gone.
    expect(readdirSync(join(skills!, 'dial'))).toEqual(['SKILL.md'])
    const inode = statSync(path).ino
    expect(writeSkill(skills!, 'claude')).toBe('same')
    expect(statSync(path).ino).toBe(inode)
  })

  it('writes over ours with older bytes', () => {
    // The marker is Harness's wherever it sits in the front matter.
    for (const older of [
      `---\nname: dial\ndescription: older\n${MARKER}\n---\n\nOlder.\n`,
      `---\n${MARKER}\nname: dial\n---\n`,
    ]) {
      const skills = skillsAt()
      const path = skillOf(skills, older)
      expect(writeSkill(skills, 'claude'), older).toBe('written')
      expect(readFileSync(path, 'utf8'), older).toBe(CLAUDE_SKILL)
      expect(readdirSync(join(skills, 'dial')), older).toEqual(['SKILL.md'])
    }
  })

  it('a file 0.6.58 wrote is ours: written over, refreshed, removed', () => {
    const old = `---\nname: dial\ndescription: older\n${OLD_MARKER}\n---\n\nOlder.\n`
    for (const [act, result] of [[writeSkill, 'written'], [refreshSkill, 'updated'], [removeSkill, 'removed']] as const) {
      const skills = skillsAt()
      const path = skillOf(skills, old)
      expect(act(skills, 'claude')).toBe(result)
      if (result !== 'removed') expect(readFileSync(path, 'utf8')).toBe(CLAUDE_SKILL)
      else expect(existsSync(path)).toBe(false)
    }
  })

  it('refreshSkill writes Harness\'s own file again when its bytes differ', () => {
    const skills = skillsAt()
    const path = skillOf(skills, `---\nname: dial\n${MARKER}\n---\n\nOlder.\n`)
    expect(refreshSkill(skills, 'claude')).toBe('updated')
    expect(readFileSync(path, 'utf8')).toBe(CLAUDE_SKILL)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    // The temp file it wrote first is gone.
    expect(readdirSync(join(skills, 'dial'))).toEqual(['SKILL.md'])
    const inode = statSync(path).ino
    expect(refreshSkill(skills, 'claude')).toBe('same')
    expect(statSync(path).ino).toBe(inode)
  })

  it('refreshSkill leaves a home whose skill is gone, and makes nothing', () => {
    // The skill file deleted, its dial folder, or the whole skills folder.
    const noFile = skillsAt()
    mkdirSync(join(noFile, 'dial'))
    expect(refreshSkill(noFile, 'claude')).toBe('gone')
    expect(readdirSync(join(noFile, 'dial'))).toEqual([])

    const noDial = skillsAt()
    expect(refreshSkill(noDial, 'claude')).toBe('gone')
    expect(readdirSync(noDial)).toEqual([])

    const home = folder()
    expect(refreshSkill(join(home, 'skills'), 'claude')).toBe('gone')
    expect(readdirSync(home)).toEqual([])
  })

  it('leaves the person\'s file', () => {
    const cases: Array<[string, (skills: string) => string]> = [
      ['no marker', (skills) => skillOf(skills, '---\nname: dial\ndescription: mine\n---\n\nMine.\n')],
      // Harness's other files open with these; none is a dial skill's line.
      ['the Codex rules file\'s opening', (skills) => skillOf(skills, '---\nname: dial\n# Written by Harness, which rewrites it: do not edit.\n---\n')],
      ['a colon after Harness', (skills) => skillOf(skills, '---\nname: dial\n# Written by Harness: mine.\n---\n')],
      ['a parenthesis after Harness', (skills) => skillOf(skills, '---\nname: dial\n# Written by Harness (mine).\n---\n')],
      ['nothing after Harness', (skills) => skillOf(skills, '---\nname: dial\n# Written by Harness\n---\n')],
      ['an indented marker', (skills) => skillOf(skills, `---\nname: dial\n  ${MARKER}\n---\n`)],
      ['the marker only in the body', (skills) => skillOf(skills, `---\nname: dial\ndescription: mine\n---\n\n${MARKER}\n`)],
      ['a CRLF copy', (skills) => skillOf(skills, CLAUDE_SKILL.replaceAll('\n', '\r\n'))],
      ['a link to a file of exactly the skill', (skills) => {
        const target = join(folder(), 'SKILL.md')
        writeFileSync(target, CLAUDE_SKILL)
        mkdirSync(join(skills, 'dial'))
        symlinkSync(target, join(skills, 'dial', 'SKILL.md'))
        return join(skills, 'dial', 'SKILL.md')
      }],
      ['a FIFO', (skills) => {
        mkdirSync(join(skills, 'dial'))
        execFileSync('mkfifo', [join(skills, 'dial', 'SKILL.md')])
        return join(skills, 'dial', 'SKILL.md')
      }],
      ['a marked file over 8 KiB', (skills) => skillOf(skills, CLAUDE_SKILL + 'x'.repeat(8192))],
      ['a folder at SKILL.md', (skills) => {
        mkdirSync(join(skills, 'dial', 'SKILL.md'), { recursive: true })
        return join(skills, 'dial', 'SKILL.md')
      }],
      ['a dial that is a link to a folder', (skills) => {
        symlinkSync(folder(), join(skills, 'dial'))
        return join(skills, 'dial')
      }],
      ['a dial that is a file', (skills) => {
        writeFileSync(join(skills, 'dial'), 'mine')
        return join(skills, 'dial')
      }],
    ]
    for (const [what, place] of cases) {
      const skills = skillsAt()
      const path = place(skills)
      const before = stamp(path)
      const isFile = lstatSync(path).isFile()
      const text = isFile ? readFileSync(path, 'utf8') : null
      const linked = lstatSync(path).isSymbolicLink() ? realpathSync(path) : null
      const inLink = linked && statSync(linked).isDirectory() ? readdirSync(linked) : null
      const siblings = readdirSync(skills)
      expect(writeSkill(skills, 'claude'), what).toBe('theirs')
      expect(refreshSkill(skills, 'claude'), what).toBe('theirs')
      expect(removeSkill(skills), what).toBe('theirs')
      expect(stamp(path), what).toEqual(before)
      if (text !== null) expect(readFileSync(path, 'utf8'), what).toBe(text)
      if (linked && !inLink) expect(readFileSync(linked, 'utf8'), what).toBe(CLAUDE_SKILL)
      if (inLink) expect(readdirSync(linked!), what).toEqual(inLink)
      expect(readdirSync(skills), what).toEqual(siblings)
    }
  })

  it('removes only ours, then the empty dial folder, never skills', () => {
    const skills = skillsAt()
    const sibling = join(skills, 'other', 'SKILL.md')
    mkdirSync(join(skills, 'other'))
    writeFileSync(sibling, 'mine')
    expect(writeSkill(skills, 'claude')).toBe('written')
    expect(removeSkill(skills)).toBe('removed')
    expect(readdirSync(skills)).toEqual(['other'])
    expect(readFileSync(sibling, 'utf8')).toBe('mine')
    expect(removeSkill(skills)).toBe('none')

    // Left empty, `skills` is still the person's agent folder: it stays.
    const alone = skillsAt()
    writeSkill(alone, 'claude')
    expect(removeSkill(alone)).toBe('removed')
    expect(readdirSync(alone)).toEqual([])

    const withNotes = skillsAt()
    writeSkill(withNotes, 'claude')
    writeFileSync(join(withNotes, 'dial', 'notes.md'), 'mine')
    expect(removeSkill(withNotes)).toBe('removed')
    expect(readdirSync(join(withNotes, 'dial'))).toEqual(['notes.md'])

    const empty = skillsAt()
    expect(removeSkill(empty)).toBe('none')
    expect(readdirSync(empty)).toEqual([])
  })

  it('a skill another remover took first is none, not a failure', () => {
    const skills = skillsAt()
    writeSkill(skills, 'claude')
    // The command and the devices service both remove once `disable` marks the removal: the other one unlinks between this
    // one's check and its own unlink.
    before.set('unlinkSync', () => rmSync(join(skills, 'dial', 'SKILL.md')))
    expect(removeSkill(skills)).toBe('none')
  })

  it('removeWrittenSkill removes exactly the text Harness writes, then the empty dial folder, never skills', () => {
    const skills = skillsAt()
    expect(writeSkill(skills, 'claude')).toBe('written')
    expect(removeWrittenSkill(skills, 'claude')).toBe('removed')
    expect(readdirSync(skills)).toEqual([])
    expect(removeWrittenSkill(skills, 'claude')).toBe('none')
  })

  it('removeWrittenSkill leaves a file of the person\'s beside the skill, and its folder', () => {
    const skills = skillsAt()
    skillOf(skills, CLAUDE_SKILL)
    writeFileSync(join(skills, 'dial', 'notes.md'), 'mine')
    expect(removeWrittenSkill(skills, 'claude')).toBe('removed')
    expect(readdirSync(join(skills, 'dial'))).toEqual(['notes.md'])
    expect(readFileSync(join(skills, 'dial', 'notes.md'), 'utf8')).toBe('mine')
  })

  it('removeWrittenSkill leaves Harness\'s file with other text, an older release\'s or the person\'s edit', () => {
    for (const text of [CLAUDE_SKILL.replace(MARKER, OLD_MARKER), `${CLAUDE_SKILL}- My own rule.\n`]) {
      const skills = skillsAt()
      const path = skillOf(skills, text)
      const at = stamp(path)
      expect(removeWrittenSkill(skills, 'claude')).toBe('edited')
      expect(readFileSync(path, 'utf8')).toBe(text)
      expect(stamp(path)).toEqual(at)
    }
  })

  it('removeWrittenSkill leaves what is the person\'s: no marker, or a link at SKILL.md or at dial', () => {
    const mine = '---\nname: dial\n---\n\nmine\n'
    const unmarked = skillsAt()
    const path = skillOf(unmarked, mine)
    expect(removeWrittenSkill(unmarked, 'claude')).toBe('theirs')
    expect(readFileSync(path, 'utf8')).toBe(mine)

    const linked = skillsAt()
    const target = join(folder(), 'SKILL.md')
    writeFileSync(target, CLAUDE_SKILL)
    mkdirSync(join(linked, 'dial'))
    symlinkSync(target, join(linked, 'dial', 'SKILL.md'))
    expect(removeWrittenSkill(linked, 'claude')).toBe('theirs')
    expect(lstatSync(join(linked, 'dial', 'SKILL.md')).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe(CLAUDE_SKILL)

    const linkedFolder = skillsAt()
    const elsewhere = folder()
    writeFileSync(join(elsewhere, 'SKILL.md'), CLAUDE_SKILL)
    symlinkSync(elsewhere, join(linkedFolder, 'dial'))
    expect(removeWrittenSkill(linkedFolder, 'claude')).toBe('theirs')
    expect(readFileSync(join(elsewhere, 'SKILL.md'), 'utf8')).toBe(CLAUDE_SKILL)
  })

  it('removeWrittenSkill says failed when the file cannot be removed, and none when another remover took it first', () => {
    for (const [code, result] of [['EPERM', 'failed'], ['ENOENT', 'none']] as const) {
      const skills = skillsAt()
      skillOf(skills, CLAUDE_SKILL)
      before.set('unlinkSync', () => {
        throw Object.assign(new Error(code), { code })
      })
      expect(removeWrittenSkill(skills, 'claude')).toBe(result)
    }
  })

  it('a linked skills folder is followed, and two homes linked to one folder are one', () => {
    const shared = folder()
    const [first, second] = [folder(), folder()]
    symlinkSync(shared, join(first, 'skills'))
    symlinkSync(shared, join(second, 'skills'))
    const skills = skillsFolderOf(first, false)
    expect(skills).toBe(realpathSync(shared))
    expect(skillsFolderOf(second, false)).toBe(skills)
    expect(writeSkill(skills!, 'claude')).toBe('written')
    expect(readFileSync(join(shared, 'dial', 'SKILL.md'), 'utf8')).toBe(CLAUDE_SKILL)
    expect(writeSkill(skillsFolderOf(second, true)!, 'claude')).toBe('same')
  })

  it('a skills folder that is not this user\'s directory is refused', () => {
    const file = folder()
    writeFileSync(join(file, 'skills'), 'mine')
    const dangling = folder()
    const gone = join(folder(), 'gone')
    symlinkSync(gone, join(dangling, 'skills'))
    const toFile = folder()
    const target = join(folder(), 'target')
    writeFileSync(target, 'mine')
    symlinkSync(target, join(toFile, 'skills'))
    for (const [what, home] of [['a file', file], ['a dangling link', dangling], ['a link to a file', toFile]]) {
      for (const make of [false, true]) {
        expect(skillsFolderOf(home, make), what).toBeNull()
        expect(readdirSync(home), what).toEqual(['skills'])
      }
    }
    expect(existsSync(gone)).toBe(false)
    expect(readFileSync(join(file, 'skills'), 'utf8')).toBe('mine')

    const other = folder()
    const skills = skillsAt(other)
    expect(skillsFolderOf(other, true, uid + 1)).toBeNull()
    expect(readdirSync(skills)).toEqual([])

    expect(ownDirectory(skills)).toBe('ok')
    expect(ownDirectory(skills, uid + 1)).toBe('owner')
    expect(ownDirectory(join(file, 'skills'))).toBe('missing')
    expect(ownDirectory(join(dangling, 'skills'))).toBe('missing')
    expect(ownDirectory(join(other, 'nothing'))).toBe('missing')
  })

  it('a folder that cannot be looked at now is unreadable, not missing', () => {
    const home = folder()
    const skills = skillsAt(home)
    // No search permission on the home: stat of its skills folder fails with EACCES.
    chmodSync(home, 0o600)
    expect(ownDirectory(skills)).toBe('unreadable')
    expect(ownDirectory(skills, -1, [realpathSync(folder())])).toBe('unreadable')
  })

  it('on Windows a folder through its links, or a real file, is this account\'s own when its real path is in the profile, whatever its uid', () => {
    const root = realpathSync(folder())
    const roots = [root]
    const inside = join(root, 'skills')
    mkdirSync(inside)
    const outside = realpathSync(folder())
    // Its name only starts with the profile's.
    const beside = `${root}x`
    mkdirSync(beside)
    cleanup.push(beside)
    const linked = join(root, 'linked')
    symlinkSync(inside, linked)
    const away = join(root, 'away')
    symlinkSync(outside, away)
    mkdirSync(join(outside, 'real'))
    const file = join(root, 'SKILL.md')
    writeFileSync(file, 'mine')
    const fileLink = join(root, 'linked.md')
    symlinkSync(file, fileLink)

    // -1 is the uid Windows gives: none is read.
    expect(ownDirectory(inside, -1, roots)).toBe('ok')
    expect(ownWindowsPath(inside, 'directory', roots)).toBe('ok')
    expect(ownDirectory(root, -1, roots)).toBe('ok')
    expect(ownDirectory(outside, -1, roots)).toBe('owner')
    expect(ownDirectory(beside, -1, roots)).toBe('owner')
    // A folder's link or junction is followed, as a Mac's stat follows it: its real folder decides.
    expect(ownDirectory(linked, -1, roots)).toBe('ok')
    expect(ownWindowsPath(linked, 'directory', roots)).toBe('ok')
    expect(ownDirectory(away, -1, roots)).toBe('owner')
    const dangling = join(root, 'dangling')
    symlinkSync(join(root, 'gone'), dangling)
    expect(ownDirectory(dangling, -1, roots)).toBe('missing')
    // A real folder reached through a link to outside.
    expect(ownDirectory(join(away, 'real'), -1, roots)).toBe('owner')
    expect(ownDirectory(join(root, 'nothing'), -1, roots)).toBe('missing')
    expect(ownDirectory(file, -1, roots)).toBe('missing')
    expect(ownWindowsPath(file, 'file', roots)).toBe('ok')
    // A file's link is the person's, wherever it points.
    expect(ownWindowsPath(fileLink, 'file', roots)).toBe('owner')
    expect(ownWindowsPath(inside, 'file', roots)).toBe('missing')

    const home = join(root, 'home')
    expect(skillsFolderOf(home, true, -1, roots)).toBe(join(home, 'skills'))
    expect(skillsFolderOf(join(root, 'linkedHome'), false, -1, roots)).toBeNull()
    symlinkSync(home, join(root, 'linkedHome'))
    // Through a linked home its skills folder is the real one inside.
    expect(skillsFolderOf(join(root, 'linkedHome'), false, -1, roots)).toBe(join(home, 'skills'))
    const elsewhere = folder()
    skillsAt(elsewhere)
    expect(skillsFolderOf(elsewhere, false, -1, roots)).toBeNull()
  })

  it('on Windows the profile, resolved, is the one root; elsewhere the uid decides', () => {
    // A run's folders are under /tmp on macOS, a link to /private/tmp: the profile is compared by its real path.
    const profile = folder()
    const skills = skillsAt(profile)
    const elsewhere = skillsAt()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    // os.homedir() reads HOME first.
    vi.stubEnv('HOME', profile)
    try {
      expect(ownWindowsPath(join(profile, 'skills'), 'directory')).toBe('ok')
      expect(ownWindowsPath(elsewhere, 'directory')).toBe('owner')
      // Not Windows: a folder of this uid is this account's, wherever it is.
      expect(ownDirectory(elsewhere)).toBe('ok')
      expect(skillsFolderOf(join(elsewhere, '..'), false)).toBe(elsewhere)
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      expect(ownDirectory(skills)).toBe('ok')
      expect(ownDirectory(elsewhere)).toBe('owner')
      expect(skillsFolderOf(profile, false)).toBe(skills)
      expect(skillsFolderOf(join(elsewhere, '..'), false)).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.unstubAllEnvs()
    }
  })

  it('a missing home', () => {
    const parent = folder()
    const home = join(parent, 'agent', 'home')
    expect(skillsFolderOf(home, false)).toBeNull()
    expect(readdirSync(parent)).toEqual([])
    const skills = skillsFolderOf(home, true)
    expect(skills).toBe(realpathSync(join(home, 'skills')))
    expect(statSync(skills!).isDirectory()).toBe(true)
    expect(statSync(skills!).mode & 0o777).toBe(0o700)
    expect(readdirSync(skills!)).toEqual([])
  })

  it('a write or a removal that fails says failed', () => {
    // No dial folder can be made.
    const shut = skillsAt()
    chmodSync(shut, 0o500)
    cleanup.push(shut)
    expect(writeSkill(shut, 'claude')).toBe('failed')
    expect(readdirSync(shut)).toEqual([])

    // No file can be made in the dial folder.
    const empty = skillsAt()
    mkdirSync(join(empty, 'dial'))
    chmodSync(join(empty, 'dial'), 0o500)
    cleanup.push(join(empty, 'dial'))
    expect(writeSkill(empty, 'claude')).toBe('failed')
    expect(readdirSync(join(empty, 'dial'))).toEqual([])

    const older = skillsAt()
    const path = skillOf(older, `---\nname: dial\n${MARKER}\n---\n`)
    chmodSync(join(older, 'dial'), 0o500)
    cleanup.push(join(older, 'dial'))
    expect(writeSkill(older, 'claude')).toBe('failed')
    expect(refreshSkill(older, 'claude')).toBe('failed')
    expect(readFileSync(path, 'utf8')).toBe(`---\nname: dial\n${MARKER}\n---\n`)
    expect(readdirSync(join(older, 'dial'))).toEqual(['SKILL.md'])

    // A dial folder this write made goes with it.
    const fresh = skillsAt()
    before.set('renameSync', () => {
      throw Object.assign(new Error('EIO'), { code: 'EIO' })
    })
    expect(writeSkill(fresh, 'claude')).toBe('failed')
    before.clear()
    expect(readdirSync(fresh)).toEqual([])

    const held = skillsAt()
    writeSkill(held, 'claude')
    chmodSync(join(held, 'dial'), 0o500)
    cleanup.push(join(held, 'dial'))
    expect(removeSkill(held)).toBe('failed')
    expect(readFileSync(join(held, 'dial', 'SKILL.md'), 'utf8')).toBe(CLAUDE_SKILL)
  })

  it('a write whose temporary cannot be removed still says failed, and the temporary left is no skill', () => {
    const skills = skillsAt()
    // A file Windows still holds: the removal's EBUSY must not replace the failure of the write.
    const busy = () => { throw Object.assign(new Error('EBUSY: fixture'), { code: 'EBUSY' }) }
    before.set('renameSync', () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) })
    before.set('rmSync', busy)
    before.set('unlinkSync', busy)
    expect(writeSkill(skills, 'claude')).toBe('failed')
    before.clear()

    const left = readdirSync(join(skills, 'dial'))
    expect(left).toHaveLength(1)
    expect(left[0]).toMatch(/^\.SKILL\.md\..*\.tmp$/)
    expect(refreshSkill(skills, 'claude')).toBe('gone')
    expect(writeSkill(skills, 'claude')).toBe('written')
    expect(readFileSync(join(skills, 'dial', 'SKILL.md'), 'utf8')).toBe(CLAUDE_SKILL)
  })

  it('claudePluginState: on, off once disabled or uninstalled, unknown when the file says nothing', () => {
    const dir = folder()
    const at = (name: string, text: string): string => {
      writeFileSync(join(dir, name), text)
      return join(dir, name)
    }
    expect(claudePluginState(at('on.json', '{"enabledPlugins":{"harness-device@openharness":true}}'))).toBe('on')
    expect(claudePluginState(at('beside.json', '{"model":"opus","enabledPlugins":{"other@x":false,"harness-device@openharness":true}}'))).toBe('on')
    // Windows PowerShell 5's `Set-Content -Encoding utf8` starts the file with a BOM; Claude Code reads it either way.
    expect(claudePluginState(at('bom.json', '﻿{"enabledPlugins":{"harness-device@openharness":true}}'))).toBe('on')

    const off: Array<[string, string]> = [
      ['the entry false', at('false.json', '{"enabledPlugins":{"harness-device@openharness":false}}')],
      ['the entry absent', at('absent.json', '{"enabledPlugins":{"other@x":true}}')],
      ['no plugins', at('none.json', '{}')],
      ['the entry "true"', at('string.json', '{"enabledPlugins":{"harness-device@openharness":"true"}}')],
    ]
    for (const [what, path] of off) expect(claudePluginState(path), what).toBe('off')

    mkdirSync(join(dir, 'folder.json'))
    execFileSync('mkfifo', [join(dir, 'fifo.json')])
    const unknown: Array<[string, string]> = [
      ['a missing file', join(dir, 'missing.json')],
      ['bad JSON', at('bad.json', '{"enabledPlugins":{"harness-device@openharness":tr')],
      ['an array', at('array.json', '[{"enabledPlugins":{"harness-device@openharness":true}}]')],
      ['null', at('null.json', 'null')],
      ['a file over 1 MiB', at('big.json', '{"enabledPlugins":{"harness-device@openharness":false}}' + ' '.repeat(1024 * 1024))],
      ['a folder', join(dir, 'folder.json')],
      // Read with no wait for a writer.
      ['a FIFO', join(dir, 'fifo.json')],
    ]
    for (const [what, path] of unknown) expect(claudePluginState(path), what).toBe('unknown')
  })

  // The path is a hook's to give (cable/hosts/observed.ts): opening a device has effects of its own, such as a serial
  // port's DTR, and a FIFO's open may wait for a writer.
  it('claudePluginState opens no FIFO, folder or device: it looks first', () => {
    const dir = folder()
    mkdirSync(join(dir, 'folder.json'))
    execFileSync('mkfifo', [join(dir, 'fifo.json')])
    writeFileSync(join(dir, 'on.json'), '{"enabledPlugins":{"harness-device@openharness":true}}')
    const opened: unknown[] = []
    before.set('openSync', (path) => { opened.push(path) })
    for (const path of [join(dir, 'fifo.json'), join(dir, 'folder.json'), '/dev/null']) expect(claudePluginState(path), path).toBe('unknown')
    expect(opened).toEqual([])
    expect(claudePluginState(join(dir, 'on.json'))).toBe('on')
    expect(opened).toEqual([join(dir, 'on.json')])
  })

  it('readClaudePlugin: the person\'s off told from an entry gone, in one read', () => {
    const dir = folder()
    const at = (name: string, text: string): string => {
      writeFileSync(join(dir, name), text)
      return join(dir, name)
    }
    expect(readClaudePlugin(at('on.json', '{"enabledPlugins":{"harness-device@openharness":true}}'))).toBe('on')
    expect(readClaudePlugin(at('false.json', '{"enabledPlugins":{"harness-device@openharness":false}}'))).toBe('turned-off')
    expect(readClaudePlugin(at('absent.json', '{"enabledPlugins":{"other@x":false}}'))).toBe('off')
    expect(readClaudePlugin(at('string.json', '{"enabledPlugins":{"harness-device@openharness":"false"}}'))).toBe('off')
    expect(readClaudePlugin(at('bad.json', '{"enabledPlugins":{"harness-device@openharness":fa'))).toBe('unknown')
  })

  it('readClaudeMarketplace: the folder the user settings\' own openharness entry names', () => {
    const dir = folder()
    const path = join(dir, 'settings.json')
    const read = (text: string | Buffer) => {
      writeFileSync(path, text)
      return readClaudeMarketplace(path).folder
    }
    const named = (source: unknown) => JSON.stringify({ extraKnownMarketplaces: { openharness: { source } } })
    const entry = named({ source: 'directory', path: '/x' })
    expect(read(entry)).toBe('/x')
    for (const text of ['{}', '[]', 'null', 'not json', Buffer.concat([Buffer.from(entry), Buffer.from([0xff])]),
      '{"extraKnownMarketplaces":null}', '{"extraKnownMarketplaces":"openharness"}', '{"extraKnownMarketplaces":{"openharness":null}}',
      '{"extraKnownMarketplaces":{"other":{"source":{"source":"directory","path":"/x"}}}}', '{"enabledPlugins":{"openharness":true}}',
      named(undefined), named('/x'), named({ source: 'github', repo: 'autonomous-ai/openharness' }), named({ source: 'file', path: '/x' }),
      named({ source: 'directory', path: 1 })]) {
      expect(read(text), text.toString()).toBe(null)
    }
    // A file at the bound is read; one a byte past it is not.
    expect(read(entry.padEnd(1024 * 1024))).toBe('/x')
    expect(read(entry.padEnd(1024 * 1024 + 1))).toBe(null)
    expect(readClaudeMarketplace(join(dir, 'none.json'))).toEqual({ folder: null, shared: false })
    execFileSync('mkfifo', [join(dir, 'fifo.json')])
    const opened: unknown[] = []
    before.set('openSync', (at) => opened.push(at))
    expect(readClaudeMarketplace(join(dir, 'fifo.json'))).toEqual({ folder: null, shared: false })
    expect(opened).toEqual([])
  })

  it('readClaudeMarketplace: shared while another plugin of it has an entry, whatever its value', () => {
    const path = join(folder(), 'settings.json')
    const shared = (enabledPlugins: unknown) => {
      writeFileSync(path, JSON.stringify({ enabledPlugins }))
      return readClaudeMarketplace(path).shared
    }
    for (const value of [true, false, null, 'x', ['1.0.0']]) expect(shared({ 'harness-device@openharness': true, 'harness@openharness': value }), String(value)).toBe(true)
    for (const none of [undefined, null, 'x', {}, { 'harness-device@openharness': false }, { 'harness@my-openharness': true, openharness: true, 'harness@other': true }]) {
      expect(shared(none), JSON.stringify(none)).toBe(false)
    }
  })

  it('it loads only node modules', () => {
    // Followed through the files it imports: lib/secureState.ts, whose profile check it shares, loads only Node's own too.
    const seen = new Set<string>()
    const nodeModules: string[] = []
    const visit = (file: URL): void => {
      if (seen.has(file.href)) return
      seen.add(file.href)
      const source = readFileSync(file, 'utf8')
      for (const [, specifier] of source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)) {
        if (specifier.startsWith('.')) visit(new URL(specifier.replace(/\.js$/, '.ts'), file))
        else {
          expect(specifier.startsWith('node:'), `${specifier} in ${file.pathname}`).toBe(true)
          nodeModules.push(specifier)
        }
      }
    }
    visit(new URL('./dialSkill.ts', import.meta.url))
    expect(nodeModules.length).toBeGreaterThan(0)
  })
})

describe('installedSkills', () => {
  /** Default homes with nothing in them, as the dial setup's own homes are before a first pass. */
  const emptyHomes = (): { claude: string; codex: string } => ({ claude: folder(), codex: folder() })

  const record = (dataDir: string, homes: { claude?: string[]; codex?: string[] }): void => {
    expect(writeSetup(dataDir, { dial: true, homes: { claude: homes.claude ?? [], codex: homes.codex ?? [] }, pluginHomes: [] })).toBeUndefined()
  }

  it('finds Harness\'s skill in a folder dial-setup.json records', () => {
    const dataDir = folder()
    const skills = skillsAt()
    expect(writeSkill(skills, 'codex')).toBe('written')
    record(dataDir, { codex: [skills] })
    expect(installedSkills(dataDir, emptyHomes())).toEqual(['codex'])
  })

  it('in a folder the command recorded in dial-skill.json', () => {
    const dataDir = folder()
    const skills = skillsAt()
    // An older release's text is Harness's too.
    skillOf(skills, `---\nname: dial\n${OLD_MARKER}\n---\n`)
    expect(writeRemoved(dataDir, 'claude', false, [skills])).toBeUndefined()
    expect(installedSkills(dataDir, emptyHomes())).toEqual(['claude'])
  })

  it('in the default home\'s skills, through its link', () => {
    const shared = folder()
    writeSkill(realpathSync(shared), 'claude')
    const homes = emptyHomes()
    symlinkSync(shared, join(homes.claude, 'skills'))
    expect(installedSkills(folder(), homes)).toEqual(['claude'])
    // Both engines' homes may point at one folder.
    symlinkSync(shared, join(homes.codex, 'skills'))
    expect(installedSkills(folder(), homes)).toEqual(['claude', 'codex'])
  })

  it('not the person\'s file, a CRLF copy, a link at dial or at SKILL.md, nor a file past 8 KiB', () => {
    const cases: Array<[string, (skills: string) => void]> = [
      ['no marker', (skills) => skillOf(skills, '---\nname: dial\ndescription: mine\n---\n\nMine.\n')],
      ['a CRLF copy', (skills) => skillOf(skills, CLAUDE_SKILL.replaceAll('\n', '\r\n'))],
      ['a link at dial', (skills) => {
        const elsewhere = skillsAt()
        writeSkill(elsewhere, 'claude')
        symlinkSync(join(elsewhere, 'dial'), join(skills, 'dial'))
      }],
      ['a link at SKILL.md', (skills) => {
        const target = join(folder(), 'SKILL.md')
        writeFileSync(target, CLAUDE_SKILL)
        mkdirSync(join(skills, 'dial'))
        symlinkSync(target, join(skills, 'dial', 'SKILL.md'))
      }],
      ['a marked file past 8 KiB', (skills) => skillOf(skills, CLAUDE_SKILL + 'x'.repeat(8192))],
    ]
    for (const [what, place] of cases) {
      // Recorded for Claude Code, in the default home for Codex.
      const dataDir = folder()
      const recorded = skillsAt()
      place(recorded)
      record(dataDir, { claude: [recorded] })
      const homes = emptyHomes()
      place(skillsAt(homes.codex))
      expect(installedSkills(dataDir, homes), what).toEqual([])
    }
  })

  it('not a skill deleted by hand from a recorded folder', () => {
    const dataDir = folder()
    const skills = skillsAt()
    writeSkill(skills, 'claude')
    record(dataDir, { claude: [skills] })
    expect(writeRemoved(dataDir, 'codex', false, [skills])).toBeUndefined()
    expect(installedSkills(dataDir, emptyHomes())).toEqual(['claude', 'codex'])
    rmSync(join(skills, 'dial'), { recursive: true })
    expect(installedSkills(dataDir, emptyHomes())).toEqual([])
  })

  it('a record that cannot be read reads as none, and the default home is still read', () => {
    const dataDir = folder()
    const recorded = skillsAt()
    writeSkill(recorded, 'claude')
    record(dataDir, { claude: [recorded] })
    const homes = emptyHomes()
    writeSkill(skillsAt(homes.codex), 'codex')
    expect(installedSkills(dataDir, homes)).toEqual(['claude', 'codex'])
    chmodSync(join(dataDir, DIAL_SETUP_FILE), 0o000)
    expect(installedSkills(dataDir, homes)).toEqual(['codex'])
  })

  it('a default home not this user\'s is not read', () => {
    const homes = emptyHomes()
    writeSkill(skillsAt(homes.claude), 'claude')
    writeSkill(skillsAt(homes.codex), 'codex')
    expect(installedSkills(folder(), homes)).toEqual(['claude', 'codex'])
    expect(installedSkills(folder(), homes, uid + 1)).toEqual([])
    // On Windows: outside the profile.
    expect(installedSkills(folder(), homes, -1, [realpathSync(folder())])).toEqual([])
    expect(installedSkills(folder(), homes, -1, [realpathSync(homes.codex)])).toEqual(['codex'])
  })

  it('stops at the first folder that holds it', () => {
    const dataDir = folder()
    const [first, second, third] = [skillsAt(), skillsAt(), skillsAt()]
    writeSkill(first, 'claude')
    writeSkill(third, 'claude')
    record(dataDir, { claude: [first, second, third] })
    const looked: unknown[] = []
    before.set('lstatSync', (path) => {
      if (typeof path === 'string' && basename(path) === 'dial') looked.push(path)
    })
    expect(installedSkills(dataDir, emptyHomes())).toEqual(['claude'])
    expect(looked).toEqual([join(first, 'dial')])
  })

  it('writes nothing', () => {
    const dataDir = folder()
    const recorded = skillsAt()
    record(dataDir, { claude: [recorded] })
    expect(writeRemoved(dataDir, 'codex', false, [recorded])).toBeUndefined()
    const records = [readFileSync(join(dataDir, DIAL_SETUP_FILE)), readFileSync(join(dataDir, DIAL_SKILL_FILE))]
    const homes = emptyHomes()
    // Codex's home has its skills folder, Claude Code's has none.
    const skills = skillsAt(homes.codex)
    expect(installedSkills(dataDir, homes)).toEqual([])
    expect(readdirSync(homes.claude)).toEqual([])
    expect(readdirSync(skills)).toEqual([])
    expect(readdirSync(recorded)).toEqual([])
    expect(readdirSync(dataDir).sort()).toEqual([DIAL_SETUP_FILE, DIAL_SKILL_FILE].sort())
    expect([readFileSync(join(dataDir, DIAL_SETUP_FILE)), readFileSync(join(dataDir, DIAL_SKILL_FILE))]).toEqual(records)
  })
})
