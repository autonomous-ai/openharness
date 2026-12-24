import { describe, expect, it } from 'vitest'
import { ACCOUNTS_USAGE } from './accounts.js'
import { EXIT, PS_USAGE, SHOW_USAGE, WAIT_USAGE, WHOAMI_USAGE } from './commands.js'
import { NEW_USAGE } from '../lib/newCommand.js'
import { agentsHelp, helpFor } from './help.js'
import { SWITCH_USAGE } from './switch.js'

const synopsis = (usage: string) => usage.split('\n')[0].replace(/^Usage: /, '')

describe('harness help agents', () => {
  it('fits in 40 lines and names each verb as its usage does', () => {
    const text = agentsHelp()
    expect(text.split('\n').length).toBeLessThanOrEqual(40)
    for (const usage of [WHOAMI_USAGE, PS_USAGE, NEW_USAGE, WAIT_USAGE, SHOW_USAGE, ACCOUNTS_USAGE, SWITCH_USAGE]) expect(text).toContain(synopsis(usage))
    // Close without the person's two flags: an agent's close asks nothing about what its harness started.
    expect(text).toContain('harness close [--machine <name>] <name> [--now] [--json]')
    expect(text).not.toContain('--with-children')
    expect(text).toContain('harness send <name>[,<name>] "text"')
  })
  it('says of harness new --name that the name given lasts, and what one left out gives (#6120)', () => {
    expect(NEW_USAGE.split('\n').filter((line) => line.startsWith('  --name '))).toEqual([
      '  --name <n>     what it is called; left out, Harness names it by the agent and the time until it has a title'])
  })
  it('says when to read the accounts, where their guide is, and whom a switch moves', () => {
    expect(agentsHelp()).toContain('\nBefore heavy work, at a limit, for several agents, or with every account spent: harness accounts --help\n')
    expect(agentsHelp()).toMatch(/harness switch .* {3}for Claude Code agents, for now\n/)
    expect(agentsHelp()).not.toMatch(/e-?mail/i)
  })
  it('lists every exit code', () => {
    for (const code of Object.values(EXIT)) expect(agentsHelp()).toMatch(new RegExp(`\\b${code} `))
  })
  it('names harness browser --help in one line', () => {
    const lines = agentsHelp().split('\n').filter((line) => line.includes('harness browser'))
    expect(lines).toEqual(['        harness browser --help   your browser, when your person has started it'])
  })
  it('lists harness keys, and says a harness that needs the person may be answered with it', () => {
    const lines = agentsHelp().split('\n')
    expect(lines).toContain('        harness keys <name> <key> [<key>...]')
    expect(lines).toContain('When a harness needs the person, tell the person, or answer it with harness keys.')
    expect(agentsHelp()).not.toContain('only they answer it')
  })
  it('uses placeholders, never a real name', () => {
    expect(agentsHelp()).not.toMatch(/--(machine|name) (?![<\[])/)
  })
})

describe('harness --help', () => {
  const full = 'harness vX — connect this computer to your machine\n…'
  it('points an agent to its help on the first line, and leaves the rest as it was', () => {
    expect(helpFor({}, full)).toBe(`An agent? Run: harness help agents\n${full}`)
  })
  it('puts the agents\' help first when an agent asks, and does not point it to what it just read', () => {
    for (const env of [{ CODEX_THREAD_ID: 't' }, { AI_AGENT: 'cursor' }, { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's' }]) {
      expect(helpFor(env, full)).toBe(`${agentsHelp()}\n\n${full}`)
    }
  })
  it('does not claim every command ends with Next: whoami and a refusal do not', () => {
    expect(agentsHelp()).not.toContain('Every command ends with Next')
    expect(agentsHelp()).toContain('Most commands end with Next:')
  })
})
