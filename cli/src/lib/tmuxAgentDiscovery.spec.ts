import { describe, expect, it } from 'vitest'
import { paneFormat, parsePanes } from './tmuxAgentDiscovery.js'

it('parses printable tmux separators without truncating a pipe in cwd, and the owner tag after it', () => {
  expect(parsePanes('%1|42|harness-claude-1|/work/a|b|\n%2|84|mysession|/tmp|0123abcd\n')).toEqual([
    { tmuxPane: '%1', rootPid: 42, tmuxSessionName: 'harness-claude-1', cwd: '/work/a|b', owner: '' },
    { tmuxPane: '%2', rootPid: 84, tmuxSessionName: 'mysession', cwd: '/tmp', owner: '0123abcd' },
  ])
  // A listing in the format before the tag: a pane nobody tagged.
  expect(parsePanes('%3|7|harness-codex-1|/work\n')).toEqual([
    { tmuxPane: '%3', rootPid: 7, tmuxSessionName: 'harness-codex-1', cwd: '/work', owner: '' },
  ])
})

// Which server a pane is on, read in the same listing: another server than the last one's means the last one's panes
// ended with it (#5407).
it('reads the server each pane is on after its root pid', () => {
  expect(parsePanes('%1|42:4242|harness-claude-1|/work|0123abcd\n')).toEqual([
    { tmuxPane: '%1', rootPid: 42, serverPid: 4242, tmuxSessionName: 'harness-claude-1', cwd: '/work', owner: '0123abcd' },
  ])
  // A server it cannot read names none: the pane is still listed.
  expect(parsePanes('%1|42:x|s|/w|o\n%2|43:|s|/w|o\n')).toEqual([
    { tmuxPane: '%1', rootPid: 42, tmuxSessionName: 's', cwd: '/w', owner: 'o' },
    { tmuxPane: '%2', rootPid: 43, tmuxSessionName: 's', cwd: '/w', owner: 'o' },
  ])
})

// The title rides in discovery's own listing, so no second `list-panes` reads it (#5674). The pane's id is listed again
// before it: a cwd ends at the first `|<pane id>|`, and the title runs from there to the owner tag after the last `|`.
describe('each pane\'s title, from the one listing', () => {
  it('parses each pane\'s title from the one listing', () => {
    expect(paneFormat(true)).toBe('#{pane_id}|#{pane_pid}:#{pid}|#{session_name}|#{pane_current_path}|#{pane_id}|#{pane_title}|#{@harness_daemon}')
    expect(parsePanes('%1|42:7|harness-claude-1|/work/a|%1|✳ Fix the login test|daemon-a\n%2|43:7|harness-codex-2|/work/b|%2||daemon-a\n')).toEqual([
      { tmuxPane: '%1', rootPid: 42, serverPid: 7, tmuxSessionName: 'harness-claude-1', cwd: '/work/a', title: '✳ Fix the login test', owner: 'daemon-a' },
      { tmuxPane: '%2', rootPid: 43, serverPid: 7, tmuxSessionName: 'harness-codex-2', cwd: '/work/b', title: '', owner: 'daemon-a' },
    ])
  })

  // An engine sets its pane's title (OSC 0/2): text from outside, which must never say whose pane it is or where it works.
  it.each([
    ['a "|"', 'Fix | login'],
    ['the pane\'s own id between bars', 'Fix |%9| login'],
    ['an owner-like tail', 'Fix login|daemon-b'],
    ['all of them', '|%9|/elsewhere|%9|t|daemon-b|'],
  ])('a title holding %s moves neither the cwd nor the owner', (_what, title) => {
    expect(parsePanes(`%9|42:7|harness-claude-1|/work/a|%9|${title}|daemon-a\n`)).toEqual([
      { tmuxPane: '%9', rootPid: 42, serverPid: 7, tmuxSessionName: 'harness-claude-1', cwd: '/work/a', title, owner: 'daemon-a' },
    ])
  })

  it('a cwd holding "|" keeps its title', () => {
    expect(parsePanes('%3|42:7|harness-claude-1|/work/a|b|%3|Write the docs|daemon-a\n')).toEqual([
      { tmuxPane: '%3', rootPid: 42, serverPid: 7, tmuxSessionName: 'harness-claude-1', cwd: '/work/a|b', title: 'Write the docs', owner: 'daemon-a' },
    ])
  })
})
