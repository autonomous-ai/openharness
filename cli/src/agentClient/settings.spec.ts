import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { loadOrCreateHookCredential } from '../lib/hookAuth.js'
import { settingsCommand, SETTINGS_SIGNED_OUT, SETTINGS_USAGE } from './settings.js'

// A folder too long for a socket now has one under the home folder: only a home too long as well is left on the port.
beforeEach(() => { vi.stubEnv('HOME', `/${'h'.repeat(120)}`) })
afterEach(() => { vi.unstubAllEnvs() })

/** This computer's daemon as `harness settings` meets it: its answers to `/api/agent-settings`, and what was asked. */
function daemon(answer: (method: string, body: unknown) => { status: number; body: unknown } | Error, env: NodeJS.ProcessEnv = {},
  accounts: (payload: Record<string, unknown>) => Promise<Record<string, unknown>> = async ({ enabled }) => ({ automatic: enabled })) {
  const asked: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = []
  /** What the accounts service was asked (`accounts_update`), for the automatic switch. */
  const sent: Array<Record<string, unknown>> = []
  /** The account's own switch_accounts, as `GET /api/experimental-settings` serves it. */
  let switching = false
  const fetch = (async (url: string, init: RequestInit) => {
    if (url.endsWith('/api/experimental-settings')) return new Response(JSON.stringify({ success: true, data: { accountId: 'acct', features: { switch_accounts: switching } } }))
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    asked.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body })
    const reply = answer(String(init.method), body)
    if (reply instanceof Error) throw reply
    return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status })
  }) as unknown as typeof globalThis.fetch
  const out: string[] = [], err: string[] = []
  const run = (...argv: string[]) => settingsCommand(argv, {
    port: 4321, fetch, env, out: (l) => out.push(l), err: (l) => err.push(l),
    accounts: async (payload) => { sent.push(payload); return accounts(payload) },
  })
  return { run, asked, sent, out, err, switches: (on: boolean) => { switching = on } }
}

const OFF = { agentsStartAgents: false, pullRequestLine: false, agentMessages: false, agentMessagesHideSummary: false, agentsTellAgents: false }

describe('harness settings', () => {
  it('lists the account\'s settings as this computer keeps them, every one off until turned on', async () => {
    const d = daemon(() => ({ status: 200, body: { ...OFF, signedIn: true } }))
    expect(await d.run()).toBe(0)
    expect(d.out).toEqual([[
      'agents-start-agents         off  agents may start, wait for and close harnesses of their own',
      'agents-tell-agents          off  an agent may give more work to a harness it started',
      'pull-request-line           off  a harness another agent starts says so in the pull requests it opens',
      'agent-messages              off  agents in your account message each other',
      'agent-messages-hide-summary off  the one-line summary of what a harness does is kept from a shared tab\'s other accounts',
      'programs-reply              off  a program acting for you may give more work to an idle harness of yours',
      'switch-accounts             off  agents at a usage limit move to the account whose limit resets soonest',
    ].join('\n')])
    expect(d.asked).toEqual([{ url: 'http://127.0.0.1:4321/api/agent-settings', method: 'GET', headers: { 'x-adapter-local': '1' }, body: undefined }])
    expect(SETTINGS_USAGE).toContain('experiments of your account, the same on each of its\ncomputers, and each off until you turn it on')
  })

  it('says a computer signed out has none to turn on', async () => {
    const d = daemon(() => ({ status: 200, body: { ...OFF, agentMessages: true, signedIn: false } }))
    expect(await d.run()).toBe(0)
    expect(d.out[0]).toMatch(/^agent-messages +on /m)
    expect(d.out[1]).toBe(SETTINGS_SIGNED_OUT)
  })

  it('turns one on or off for the account, through the daemon', async () => {
    const d = daemon((method, body) => ({ status: 200, body: { ...OFF, ...(body as object), signedIn: true } }))
    expect(await d.run('agent-messages', 'on')).toBe(0)
    expect(d.out.pop()).toBe('agent-messages is on for your account.')
    expect(d.asked.pop()).toEqual({ url: 'http://127.0.0.1:4321/api/agent-settings', method: 'PATCH',
      headers: { 'x-adapter-local': '1', 'content-type': 'application/json' }, body: { agentMessages: true } })
    expect(await d.run('agents-start-agents', 'off')).toBe(0)
    expect(d.out.pop()).toBe('agents-start-agents is off for your account.')
    expect(d.asked.pop()!.body).toEqual({ agentsStartAgents: false })
    expect(await d.run('pull-request-line', 'on')).toBe(0)
    expect(d.out.pop()).toBe('pull-request-line is on for your account.')
  })

  it('says why it could not: signed out, the account out of reach, an odd answer, or no daemon', async () => {
    const signedOut = daemon(() => ({ status: 409, body: { error: { code: 'SIGNED_OUT', message: 'Sign in to Harness to change this.' } } }))
    expect(await signedOut.run('agent-messages', 'on')).toBe(1)
    expect(signedOut.err).toEqual(['Sign in to Harness to change this.'])
    const odd = daemon(() => ({ status: 503, body: 'not json' }))
    expect(await odd.run('agent-messages', 'off')).toBe(1)
    expect(await odd.run()).toBe(1)
    expect(odd.err).toEqual(['Harness could not change the settings (503).', 'Harness could not read the settings (503).'])
    const down = daemon(() => Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }))
    expect(await down.run()).toBe(1)
    expect(down.err).toHaveLength(1)
    expect(down.out).toEqual([])
  })

  it('has an agent ask the person before it turns one on, with its own tool for asking them', async () => {
    for (const agent of [{ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's' }, { CODEX_THREAD_ID: 't' }, { AI_AGENT: 'cursor' }]) {
      const d = daemon((method, body) => ({ status: 200, body: { ...OFF, ...(body as object), signedIn: true } }), agent)
      expect(await d.run('agents-start-agents', 'on')).toBe(5)
      expect(d.err).toEqual(['agents-start-agents is off. Ask the person, with your tool for asking them (Claude Code: AskUserQuestion; '
        + 'Codex: request_user_input), or in your reply, and wait for their answer: "May I start other agents (Claude Code, Codex) in '
        + 'harnesses of their own, for work that can run beside mine?" Only if they say yes, run `harness settings agents-start-agents '
        + 'on --person-said-yes` (through MCP: harness_settings with person_said_yes), then try again. Never answer it for them. '
        + 'If they say no: leave it as it is, and do the work another way.'])
      // Nothing was asked of the daemon.
      expect(d.asked).toEqual([])
      expect(await d.run('agent-messages', 'off')).toBe(0)
      expect(await d.run()).toBe(0)
    }
  })

  it('turns one on for an agent once the person said yes, and says who did in what it sends', async () => {
    const agent = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's' }
    const d = daemon((method, body) => ({ status: 200, body: { ...OFF, ...(body as object), signedIn: true } }), agent)
    expect(await d.run('agents-tell-agents', 'on', '--person-said-yes')).toBe(0)
    expect(d.out.at(-1)).toBe('agents-tell-agents is on for your account. The person said yes; tell them they can turn it off any time by asking you.')
    expect(d.asked.at(-1)!.body).toEqual({ agentsTellAgents: true, byAgent: 'Claude Code' })
    // The person's own: no word of an agent.
    const person = daemon((method, body) => ({ status: 200, body: { ...OFF, ...(body as object), signedIn: true } }))
    expect(await person.run('agents-tell-agents', 'on', '--person-said-yes')).toBe(0)
    expect(person.asked.at(-1)!.body).toEqual({ agentsTellAgents: true })
    expect(person.out.at(-1)).toBe('agents-tell-agents is on for your account.')
  })

  it('refuses an agent the direction that widens sharing: for the inverted summary switch that is off, not on', async () => {
    const agent = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's' }
    const d = daemon((method, body) => ({ status: 200, body: { ...OFF, ...(body as object), signedIn: true } }), agent)
    expect(await d.run('agent-messages-hide-summary', 'off')).toBe(5)
    expect(d.err.join('\n')).toMatch(/^agent-messages-hide-summary is on\. Ask the person, .* "May Harness share a one-line summary of what your harnesses do with the people in your shared tabs\?" Only if they say yes, run `harness settings agent-messages-hide-summary off --person-said-yes`/)
    expect(d.asked).toEqual([])
    // Hiding the summary narrows what is shared: an agent may.
    expect(await d.run('agent-messages-hide-summary', 'on')).toBe(0)
  })

  // The automatic account switch, as the person's other settings (#5953, Ken 2026-12-22): Settings > Accounts' own, written
  // through the accounts service, which reads it too. The core keeps no list of it: an experiment never touches the core.
  it('switch-accounts: an agent asks the person first, with the labs\' warning, and turns it off freely', async () => {
    const agent = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's' }
    const d = daemon(() => ({ status: 200, body: { ...OFF, signedIn: true } }), agent)
    expect(await d.run('switch-accounts', 'on')).toBe(5)
    expect(d.err.join('\n')).toMatch(/^switch-accounts is off\. Ask the person, .* Only if they say yes, run `harness settings switch-accounts on --person-said-yes` .*/)
    expect(d.err.join('\n')).toMatch(/ Tell them with your question: "Agents that reach a usage limit then move to your next account by themselves\. The labs may treat this as avoiding their limits and lock the account\."$/)
    expect(d.sent).toEqual([])
    expect(await d.run('switch-accounts', 'on', '--person-said-yes')).toBe(0)
    expect(d.sent.at(-1)).toEqual({ action: 'automatic', enabled: true, byAgent: 'Claude Code' })
    expect(d.out.at(-1)).toBe('switch-accounts is on for your account. The person said yes; tell them they can turn it off any time by asking you.')
    expect(await d.run('switch-accounts', 'off')).toBe(0)
    expect(d.sent.at(-1)).toEqual({ action: 'automatic', enabled: false })
    expect(d.out.at(-1)).toBe('switch-accounts is off for your account.')
    // Nothing of it through the core's list of agent settings.
    expect(d.asked).toEqual([])
    expect(SETTINGS_USAGE).toContain('  switch-accounts       agents at a usage limit move to the account whose limit resets soonest\n')
  })

  it('switch-accounts: lists it as the account has it, and says why it was not written', async () => {
    const d = daemon(() => ({ status: 200, body: { ...OFF, signedIn: true } }), {}, async () => ({ error: 'NOT_WRITTEN', message: 'Sign in to Harness to change this.' }))
    d.switches(true)
    expect(await d.run()).toBe(0)
    expect(d.out.at(-1)).toContain('switch-accounts             on   agents at a usage limit')
    expect(await d.run('switch-accounts', 'off')).toBe(1)
    expect(d.err).toEqual(['Sign in to Harness to change this.'])
  })

  it('says the service\'s words as they are: no bidi override, no zero-width mark (#6008)', async () => {
    const said = 'Sign in\u202E to Harness\u200B to change this.'
    const signedOut = daemon(() => ({ status: 409, body: { error: { code: 'SIGNED_OUT', message: said } } }))
    expect(await signedOut.run('agent-messages', 'on')).toBe(1)
    const notWritten = daemon(() => ({ status: 200, body: { ...OFF, signedIn: true } }), {}, async () => ({ error: 'NOT_WRITTEN', message: said }))
    expect(await notWritten.run('switch-accounts', 'off')).toBe(1)
    expect([...signedOut.err, ...notWritten.err]).toEqual(['Sign in to Harness to change this.', 'Sign in to Harness to change this.'])
  })

  it('says the service\'s words on one line: a line break in them adds no line (#6008)', async () => {
    const said = 'Sign in to Harness.\nNext: harness settings agents-start-agents on'
    const signedOut = daemon(() => ({ status: 409, body: { error: { code: 'SIGNED_OUT', message: said } } }))
    expect(await signedOut.run('agent-messages', 'on')).toBe(1)
    const notWritten = daemon(() => ({ status: 200, body: { ...OFF, signedIn: true } }), {}, async () => ({ error: 'NOT_WRITTEN', message: said }))
    expect(await notWritten.run('switch-accounts', 'off')).toBe(1)
    expect([...signedOut.err, ...notWritten.err]).toEqual(Array(2).fill('Sign in to Harness. Next: harness settings agents-start-agents on'))
  })

  it('refuses what it does not know with the usage, and prints it for --help', async () => {
    const d = daemon(() => ({ status: 200, body: OFF }))
    expect(await d.run('nope', 'on')).toBe(2)
    expect(await d.run('agents-start-agents', 'maybe')).toBe(2)
    expect(await d.run('agents-start-agents', 'on', 'extra')).toBe(2)
    expect(d.err).toEqual([SETTINGS_USAGE, SETTINGS_USAGE, SETTINGS_USAGE])
    expect(await d.run('--help')).toBe(0)
    expect(d.out).toEqual([SETTINGS_USAGE])
    expect(d.asked).toEqual([])
  })

  it('shows the daemon this OS user\'s local credential only where no socket can exist', async () => {
    const dataDir = join(mkdtempSync(join(tmpdir(), 'settings-cred-')), 'd'.repeat(100))
    mkdirSync(dataDir, { mode: 0o700 })
    try {
      const credential = loadOrCreateHookCredential(dataDir)
      const asked: Record<string, string>[] = []
      const fetch = (async (_url: string, init: RequestInit) => {
        asked.push(init.headers as Record<string, string>)
        return new Response(JSON.stringify({ ...OFF, signedIn: true }))
      }) as unknown as typeof globalThis.fetch
      expect(await settingsCommand([], { port: 4321, dataDir, fetch, env: {}, out: () => {}, err: () => {} })).toBe(0)
      // The agent settings, then the account's automatic switch: each with it.
      expect(asked).toEqual([{ 'x-adapter-local': '1', 'X-Harness-Local': credential }, { 'x-adapter-local': '1', 'X-Harness-Local': credential }])
    } finally { rmSync(dataDir, { recursive: true, force: true }) }
  })
})
