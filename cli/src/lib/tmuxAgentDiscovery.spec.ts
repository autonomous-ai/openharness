import { expect, it } from 'vitest'
import { parsePanes } from './tmuxAgentDiscovery.js'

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
