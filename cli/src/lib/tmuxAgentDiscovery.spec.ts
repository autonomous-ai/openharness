import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isolatedTmux, type IsolatedTmux } from '../testing/isolatedTmux.js'
import { cleanPaneTitle } from './tmux.js'
import { WAITING_PANE_FORMAT } from './nativePaneHold.js'
import { listTmuxPanes, paneFormat, parsePanes } from './tmuxAgentDiscovery.js'
import { resetTmuxVersionCache } from './tmuxVersion.js'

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
    { tmuxPane: '%1', rootPid: 42, server: '4242', tmuxSessionName: 'harness-claude-1', cwd: '/work', owner: '0123abcd' },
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
  it('says whether each pane is a waiting shell only in the listing that asks', () => {
    expect(paneFormat(true, true)).toBe(paneFormat(true).replace('#{start_time}|', `#{start_time}:${WAITING_PANE_FORMAT}|`))
    expect(parsePanes('%1|42:7:1766000000:0|s|/w|o\n%2|43:7:1766000000:1|s|/w|o\n%3|44:7:1766000000|s|/w|o\n').map(({ server, waiting }) => [server, waiting]))
      .toEqual([['7:1766000000', false], ['7:1766000000', true], ['7:1766000000', undefined]])
  })

  it('parses each pane\'s title from the one listing', () => {
    expect(paneFormat(true)).toBe(`#{pane_id}|#{pane_pid}:#{pid}:#{start_time}|#{session_name}|#{pane_current_path}|#{pane_id}|#{s/^(${'.'.repeat(160)}).*/\\1/:pane_title}|#{@harness_daemon}`)
    expect(parsePanes('%1|42:7:1766000000|harness-claude-1|/work/a|%1|✳ Fix the login test|daemon-a\n%2|43:7:1766000000|harness-codex-2|/work/b|%2||daemon-a\n')).toEqual([
      { tmuxPane: '%1', rootPid: 42, server: '7:1766000000', tmuxSessionName: 'harness-claude-1', cwd: '/work/a', title: '✳ Fix the login test', owner: 'daemon-a' },
      { tmuxPane: '%2', rootPid: 43, server: '7:1766000000', tmuxSessionName: 'harness-codex-2', cwd: '/work/b', title: '', owner: 'daemon-a' },
    ])
  })

  // An engine sets its pane's title (OSC 0/2): text from outside, which must never say whose pane it is or where it works.
  it.each([
    ['a "|"', 'Fix | login'],
    ['the pane\'s own id between bars', 'Fix |%9| login'],
    ['an owner-like tail', 'Fix login|daemon-b'],
    ['all of them', '|%9|/elsewhere|%9|t|daemon-b|'],
  ])('a title holding %s moves neither the cwd nor the owner', (_what, title) => {
    expect(parsePanes(`%9|42:7:1766000000|harness-claude-1|/work/a|%9|${title}|daemon-a\n`)).toEqual([
      { tmuxPane: '%9', rootPid: 42, server: '7:1766000000', tmuxSessionName: 'harness-claude-1', cwd: '/work/a', title, owner: 'daemon-a' },
    ])
  })

  it('a cwd holding "|" keeps its title', () => {
    expect(parsePanes('%3|42:7:1766000000|harness-claude-1|/work/a|b|%3|Write the docs|daemon-a\n')).toEqual([
      { tmuxPane: '%3', rootPid: 42, server: '7:1766000000', tmuxSessionName: 'harness-claude-1', cwd: '/work/a|b', title: 'Write the docs', owner: 'daemon-a' },
    ])
  })
})

// The listing covers every pane on the server, the person's own too, and Node kills a child that writes over 1 MiB: one
// program's title of 1 MB made every pane unreadable for as long as it stood (#5674, tmux 3.7c).
describe('a title as long as tmux keeps, in a pane Harness does not own', () => {
  let server: IsolatedTmux
  beforeEach(async () => {
    resetTmuxVersionCache()
    server = await isolatedTmux()
    // The listing's own bare `tmux` reaches this private server and no other.
    vi.stubEnv('TMUX', undefined)
    vi.stubEnv('TMUX_PANE', undefined)
    vi.stubEnv('TMUX_TMPDIR', server.root)
  })
  afterEach(async () => {
    await server.close()
    vi.unstubAllEnvs()
  })

  /** A session whose program prints [title] (OSC 2), and its pane once tmux has read it. */
  const titled = async (session: string, title: string): Promise<string> => {
    const file = join(server.root, session)
    writeFileSync(file, `\x1b]2;${title}\x1b\\ready`)
    const pane = await server.run('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', session, `cat '${file}'; exec sleep 600`)
    await vi.waitFor(async () => expect(await server.run('capture-pane', '-p', '-t', pane)).toContain('ready'), { timeout: 10_000 })
    return pane
  }

  // tmux's own width cut (`#{=N:}`) counts cells: it lets the last two through whole.
  it.each([
    ['letters', 'x'.repeat(600_000)],
    ['characters with no width', `a${'\u200b'.repeat(200_000)}`],
    ['a tmux style', `#[${'z'.repeat(600_000)}]`],
  ])('leaves every other pane readable (%s)', async (_what, title) => {
    await titled('mine', title)
    await titled('mine-too', title)
    const pane = await titled('harness-claude-1', '✳ Fix the login test')

    expect(await listTmuxPanes('daemon-a')).toMatchObject({ ok: true, panes: [{ tmuxPane: pane, title: '✳ Fix the login test' }] })
  }, 30_000)

  it.each([
    ['letters', '✳ Fix the login test '.repeat(50)],
    ['wide characters', `✳ ${'日本語の題名'.repeat(50)}`],
    ['emoji', '👩\u200d👩\u200d👧 🇻🇳 '.repeat(50)],
    ['combining marks', 'नमस्ते दुनिया '.repeat(50)],
    ['number signs', `${'### a ## b # c '.repeat(50)}`],
  ])('a cut title names the harness as the whole one does (%s)', async (_what, title) => {
    await titled('harness-claude-1', title)

    const listed = await listTmuxPanes('daemon-a')

    const [pane] = listed.ok ? listed.panes : []
    expect(pane.title!.length).toBeLessThan(title.length)
    expect(cleanPaneTitle(pane.title!)).toBe(cleanPaneTitle(title))
  }, 30_000)
})
