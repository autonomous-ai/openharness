/**
 * Claude Code's waiting-screen sources from its CHANGELOG (#5625, plan Task 2). Every bullet here is copied whole from
 * Claude Code's own CHANGELOG under its own heading, so the words and the id's hash rule are pinned on real lines.
 */
import { describe, expect, it } from 'vitest'
import { claudeSources } from './claudeSources.js'

const SIGN_IN_PROMPT =
  'Added a sign-in prompt when an MCP server or a claude.ai connector asks for authentication during a tool call'
const AUTO_MODE_PROMPT =
  'Added a prompt to allow an action that auto mode blocked, shown when Claude stops without it. For a command in the ' +
  'terminal, press `ctrl+x y` to always allow it or `ctrl+x o` to allow it once'
const WORKTREE_ASK =
  "Changed Claude to ask before it uses a worktree of another repository, such as a submodule, that you haven't trusted"
const MANAGED_SETTINGS_QUESTION =
  'Changed the question about your organization\'s managed settings at startup to open on "No, exit Claude Code"'
const SURVEY = "Changed the survey's question on sharing the session transcript: Yes is now y then Tab"
const ALWAYS_ALLOW =
  'Changed "Always allow" in Desktop, IDE and SDK hosts: a rule alone is offered only when saving it would allow that ' +
  'command again, so a scheduled task that relied on one can now wait for you'
const FIRST_RUN =
  'Changed first-run setup in Terminal.app to name the "Use Option as Meta key" setting, what Option stops typing, ' +
  'and how to undo it before you agree'

function changelog(sections: ReadonlyArray<[version: string, bullets: readonly string[]]>): string {
  return ['# Changelog', '', ...sections.flatMap(([version, bullets]) => [`## ${version}`, '', ...bullets.map((b) => `- ${b}`), ''])]
    .join('\n')
}

const REAL = changelog([
  ['2.1.349', [SIGN_IN_PROMPT]],
  ['2.1.347', [AUTO_MODE_PROMPT]],
  ['2.1.341', [WORKTREE_ASK]],
  ['2.1.339', [MANAGED_SETTINGS_QUESTION]],
  ['2.1.334', [SURVEY]],
  ['2.1.325', [ALWAYS_ALLOW]],
  ['2.1.323', [FIRST_RUN]],
])

describe('claudeSources', () => {
  it('lists an Added or Changed bullet that names a waiting surface', () => {
    const sources = claudeSources(REAL, '2.1.349')

    expect(sources[0]).toEqual({
      id: '2.1.349:23c08138',
      version: '2.1.349',
      where: 'CHANGELOG.md ## 2.1.349',
      text: SIGN_IN_PROMPT,
    })
    expect(sources.map((s) => s.id).slice(0, 4)).toEqual([
      '2.1.349:23c08138',
      '2.1.347:08c425a4',
      '2.1.341:6c660cd4',
      '2.1.339:1d1e0ac3',
    ])
    expect(sources.map((s) => s.text)).toEqual([
      SIGN_IN_PROMPT,
      AUTO_MODE_PROMPT,
      WORKTREE_ASK,
      MANAGED_SETTINGS_QUESTION,
      SURVEY,
      ALWAYS_ALLOW,
      FIRST_RUN,
    ])
    expect(sources.map((s) => s.where)).toEqual([
      'CHANGELOG.md ## 2.1.349',
      'CHANGELOG.md ## 2.1.347',
      'CHANGELOG.md ## 2.1.341',
      'CHANGELOG.md ## 2.1.339',
      'CHANGELOG.md ## 2.1.334',
      'CHANGELOG.md ## 2.1.325',
      'CHANGELOG.md ## 2.1.323',
    ])
  })

  it('skips Fixed bullets, other surfaces and bullets that name no waiting surface', () => {
    const text = changelog([
      ['2.1.349', [
        "Fixed text typed while the rewind menu is open getting lost or moving the menu's selection: it now closes the " +
          'menu and goes into the prompt',
        '[Remote Control] Changed archiving a working, connected session from its menu to ask first; the question says ' +
          'the session may keep running on your computer',
        'Added `CLAUDE_CODE_WEB_SEARCH_MODEL` to choose the model that runs web searches and summarizes the results',
        // A word inside a name is no match.
        'Added a `UserPromptSubmit` field',
      ]],
    ])

    expect(claudeSources(text, '2.1.349')).toEqual([])
  })

  it('takes the versions up to the one asked, by number', () => {
    const text = changelog([
      ['2.1.352', ['Added a dialog in 2.1.352']],
      ['2.1.100', ['Added a dialog in 2.1.100']],
      ['2.1.99', ['Added a dialog in 2.1.99']],
    ])

    expect(claudeSources(text, '2.1.100').map((s) => [s.version, s.text])).toEqual([
      ['2.1.100', 'Added a dialog in 2.1.100'],
      ['2.1.99', 'Added a dialog in 2.1.99'],
    ])
  })

  it('reads a CRLF CHANGELOG as its LF twin', () => {
    const crlf = REAL.split('\n').map((line) => (line ? `${line}  ` : line)).join('\r\n')

    expect(claudeSources(crlf, '2.1.349')).toEqual(claudeSources(REAL, '2.1.349'))
  })

  it('throws when the CHANGELOG has no section for the version', () => {
    const text = changelog([
      ['2.1.351', ['Bug fixes and reliability improvements']],
      ['2.1.349', [SIGN_IN_PROMPT]],
    ])

    expect(() => claudeSources(text, '2.1.352')).toThrow('CHANGELOG.md has no section for 2.1.352')
  })
})
