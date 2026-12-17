// Claude Code's waiting-screen sources (#5625): the CHANGELOG bullets that add or change a screen that can wait on the
// person. Claude Code ships no source, so its CHANGELOG is one of two vendor texts that name its screens; the binary's
// wait lines are the other (claudeWaitLines.ts, #5640), as no bullet named eight of 2.1.351's waits.
import { createHash } from 'node:crypto'
import { parseVersion, versionAtLeast } from '../kit/runtime.js'
import type { Source } from './ledger.js'

/**
 * The words that name a waiting surface, fixed on Claude Code's CHANGELOG to 2.1.351. Beyond the spec's list: `ask`
 * (2.1.341, a worktree), `question` (2.1.339, managed settings), `survey` (2.1.334), `first-run` (2.1.323) and `wait
 * for you` (2.1.325), each a real wait the shorter list missed. Whole words only, so a name like `UserPromptSubmit`
 * is no match.
 */
export const CLAUDE_WAIT_WORDS =
  /\b(?:dialogs?|prompts?|approvals?|approve[sd]?|confirm(?:s|ation)?|consent|warnings?|menus?|pickers?|asks?|sign-in|questions?|survey|first-run)\b|\bwaits? for you\b/i

// A bracketed bullet (`[VSCode]`, `[Remote Control]`) is another surface than the terminal Harness reads, so only a
// bullet that starts with the verb itself counts. Fixed bullets change no screen.
const ADDED_OR_CHANGED = /^(?:Added|Changed)\b/
const HEADING = /^## (\d+\.\d+\.\d+)$/

/**
 * Every `Added` or `Changed` bullet that names a waiting surface, under each `## X.Y.Z` section at or below `version`,
 * in file order. Throws when no section names `version`: a tag's CHANGELOG without its own section would list the
 * version before it under this one's name.
 */
export function claudeSources(changelog: string, version: string): Source[] {
  const sources: Source[] = []
  let section: string | null = null
  let found = false
  for (const raw of changelog.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd()
    const heading = HEADING.exec(line)
    if (heading) {
      section = versionAtLeast(version, parseVersion(heading[1])!) ? heading[1] : null
      if (heading[1] === version) found = true
      continue
    }
    if (line.startsWith('## ')) {
      section = null
      continue
    }
    if (!section || !line.startsWith('- ')) continue
    const text = line.slice(2)
    if (!ADDED_OR_CHANGED.test(text) || !CLAUDE_WAIT_WORDS.test(text)) continue
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 8)
    sources.push({ id: `${section}:${hash}`, version: section, where: `CHANGELOG.md ## ${section}`, text })
  }
  if (!found) throw new Error(`CHANGELOG.md has no section for ${version}`)
  return sources
}
