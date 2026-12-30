import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { STUCK_EXIT } from '../lib/windows/__fixtures__/stuckExit.js'
import { parseNewArgs } from '../lib/newCommand.js'
import { setAgentSettingsForTest } from '../testing/agentSettings.js'
import { accountsCommand } from './accounts.js'
import { closeCommand, EXIT, psCommand, showCommand, step, tellCommand, waitCommand, type ClientDeps } from './commands.js'
import type { Daemon } from './daemon.js'
import { Ledger, ledgerPath } from './ledger.js'
import type { Frame } from './model.js'
import { switchCommand } from './switch.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PERSON_SAID_YES } from '../lib/agentSettings.js'
import { agentOfClient, answer, callerEnv, INSTRUCTIONS, mcpCommand, PROTOCOL_VERSIONS, result, STARTABLE_AGENTS, TOOLS, type McpDeps, type Ran } from './mcp.js'
import { HARNESS_AGENT_TOOLS, HARNESS_AGENT_VERBS } from '../engines/facets/hooks.js'

/** A runner that records what it was asked and answers [ran]. */
function runner(ran: Partial<Ran> = {}) {
  const calls: Array<{ argv: string[]; env: NodeJS.ProcessEnv }> = []
  const run = async (argv: string[], env: NodeJS.ProcessEnv): Promise<Ran> => { calls.push({ argv, env }); return { code: 0, out: 'ok\n', err: '', ...ran } }
  return { calls, run }
}
const deps = (over: Partial<McpDeps> = {}): McpDeps => ({ run: runner().run, env: {}, cwd: '/work/here', session: 'mcp-1', ...over })
type Listed = { name: string; description: string; inputSchema: { required: string[]; properties: Record<string, Schema> }; annotations?: Record<string, unknown> }
interface Schema { type?: string; enum?: string[]; anyOf?: Schema[]; items?: Schema; minItems?: number }
const call = (name: string, args: Record<string, unknown> = {}, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })

describe('harness mcp', () => {
  it('answers initialize in the client\'s protocol version when it knows it, with what to use Harness for', async () => {
    const state: { client?: string } = {}
    const known = await answer({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'cursor-vscode' } } }, deps({ run: runner({ code: 1, out: '' }).run }), state)
    expect(known).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'harness' }, instructions: INSTRUCTIONS } })
    expect(state.client).toBe('cursor-vscode')
    const newer = await answer({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } }, deps())
    expect((newer!.result as Record<string, unknown>).protocolVersion).toBe(PROTOCOL_VERSIONS[0])
    expect(await answer({ jsonrpc: '2.0', id: 3, method: 'ping' }, deps())).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
  })

  it('begins its instructions with who the agent is right now, from harness whoami', async () => {
    const r = runner({ out: 'You: Codex, outside Harness, on studio. Nothing can message you here.\nCan start harnesses: yes.\n' })
    const got = await answer({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'codex-mcp-client' } } }, deps({ run: r.run }))
    expect(r.calls.map((c) => c.argv)).toEqual([['whoami']])
    expect(r.calls[0].env.AI_AGENT).toBe('codex')
    expect((got!.result as { instructions: string }).instructions)
      .toBe(`Right now:\nYou: Codex, outside Harness, on studio. Nothing can message you here.\nCan start harnesses: yes.\n\n${INSTRUCTIONS}`)
  })

  // The first verb after a harness it asked for in a tab has started puts it there, and says so once (#5656).
  it('says what whoami said beside its answer too', async () => {
    const r = runner({ out: 'You: Codex.\n', err: 'gpu runs, but "Solo" filled meanwhile. It is in ⌘O.\n' })
    const got = await answer({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, deps({ run: r.run }))
    expect((got!.result as { instructions: string }).instructions)
      .toBe(`Right now:\nYou: Codex.\ngpu runs, but "Solo" filled meanwhile. It is in ⌘O.\n\n${INSTRUCTIONS}`)
  })

  it('connects with the plain instructions when whoami fails or is slow', async () => {
    const failed = await answer({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, deps({ run: runner({ code: 1, out: '' }).run }))
    expect((failed!.result as { instructions: string }).instructions).toBe(INSTRUCTIONS)
    const slow = await answer({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }, deps({ run: () => new Promise(() => {}), whoamiMs: 5 }))
    expect((slow!.result as { instructions: string }).instructions).toBe(INSTRUCTIONS)
  })

  it('offers harness_whoami as a read-only tool that runs harness whoami', async () => {
    const r = runner()
    await answer(call('harness_whoami'), deps({ run: r.run }))
    expect(r.calls[0].argv).toEqual(['whoami'])
    expect(TOOLS.find((t) => t.name === 'harness_whoami')?.annotations).toEqual({ readOnlyHint: true })
    expect(INSTRUCTIONS).toContain('harness_whoami')
    // Both said before where a client may cut them, and no longer than they were.
    expect(INSTRUCTIONS.slice(0, 1_400)).toMatch(/harness_accounts.*spread.*harness_switch moves Claude Code/)
    expect(INSTRUCTIONS.length).toBeLessThanOrEqual(1_930)
    expect(INSTRUCTIONS).not.toMatch(/e-?mail/i)
  })

  it('lists send only to a harness in its own pane: an agent outside Harness has nothing to be answered at', async () => {
    const names = async (inPane: boolean) => ((await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, deps({ inPane })))!.result as { tools: Array<{ name: string; argv?: unknown }> }).tools
    const outside = await names(false)
    expect(outside.map((t) => t.name)).toEqual(['harness_whoami', 'harness_list', 'harness_search', 'harness_machines', 'harness_accounts', 'harness_start', 'harness_wait', 'harness_read', 'harness_switch', 'harness_settings', 'harness_close'])
    expect(outside.every((t) => t.argv === undefined)).toBe(true)
    expect((await names(true)).map((t) => t.name)).toContain('harness_send')
    expect(await answer(call('harness_send', { to: 'x', text: 'y' }), deps())).toMatchObject({ error: { code: -32602 } })
    // Tell names its sender by its pane too: more work from the harness that started one, never from outside Harness.
    expect((await names(true)).map((t) => t.name)).toContain('harness_tell')
    expect(await answer(call('harness_tell', { name: 'x', text: 'y' }), deps())).toMatchObject({ error: { code: -32602 } })
    const tell = (await names(true)).find((t) => t.name === 'harness_tell') as unknown as { description: string }
    expect(tell.description).toMatch(/^Give more work to a harness you started, on any machine, in the conversation it already has/)
    expect(tell.description).toContain('only while the person allows it (agents-tell-agents, a setting of their account)')
    // It reaches the account's harnesses in its tabs and the agent's tabmates while Agent Messages are on (Settings ▸
    // Experimental, owner 2026-10-12; the account's rule, #5104), and nothing else: not a harness the agent started
    // (owner, 2026-10-11: Agent Messages off means off).
    const send = (await names(true)).find((t) => t.name === 'harness_send') as unknown as { description: string }
    expect(send.description).toMatch(/a harness in any tab of your account, or in a tab with you, while Agent Messages are on \(Settings ▸ Experimental, off by default\)\. Refused anywhere else, even to a harness you started/)
    expect(INSTRUCTIONS).toContain('More work for a harness you started goes by harness_tell, once you have read its answer, while the person allows it; a message to a harness of your account by harness_send, while Agent Messages are on')
    expect(INSTRUCTIONS).not.toContain('Send follow-ups for the same work to the harness you started')
    // When to start one at all, and to close it, as every harness is told as it starts (lib/agentAttribution.ts).
    expect(INSTRUCTIONS).toContain('Every harness spends the person\'s tokens. Start one (harness_start) only for work that can run in parallel')
    expect(INSTRUCTIONS).toContain('close it once you have its answer (harness_close). A harness another agent started may not start harnesses itself.')
  })

  it('says which tools only read, add or close what can be resumed, so Codex runs them all without asking', async () => {
    // Codex's rule for a tool with no approval setting of its own (codex-rs core/src/mcp_tool_call.rs
    // `requires_mcp_tool_approval`, 0.162.1): destructive asks, read-only does not, and anything else asks unless it
    // says it is neither destructive nor open-world. A close keeps the conversation, so it is not destructive either.
    const codexAsks = (a: Record<string, unknown> = {}) => a.destructiveHint === true || (a.readOnlyHint !== true && (a.destructiveHint !== false || a.openWorldHint !== false))
    const listed = ((await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, deps({ inPane: true })))!.result as { tools: Array<{ name: string; annotations?: Record<string, unknown> }> }).tools
    expect(Object.fromEntries(listed.map((tool) => [tool.name, codexAsks(tool.annotations)]))).toEqual({
      harness_whoami: false, harness_list: false, harness_search: false, harness_machines: false, harness_accounts: false, harness_switch: false, harness_start: false, harness_wait: false, harness_read: false, harness_tell: false, harness_send: false, harness_close: false,
      // Turning a setting on widens what agents may do: an engine that asks before an unmarked tool asks the person too.
      harness_settings: true,
    })
  })

  it('runs only the verbs Harness allows agents to run without asking, each as the tool the rules name', () => {
    // The engines' permission rules (facets/hooks.ts HARNESS_AGENT_TOOLS) allow each verb, and its tool by name.
    // But `settings`, which the engine asks the person about (a setting widens what agents may do).
    const runs = Object.fromEntries(TOOLS.filter((tool) => tool.name !== 'harness_settings')
      .map((tool) => [tool.argv({ name: 'x', names: ['x'], task: 't', to: 'x', text: 't' }, '/work')[0], tool.name]))
    expect(runs).toEqual(HARNESS_AGENT_TOOLS)
    expect(Object.keys(HARNESS_AGENT_TOOLS)).not.toContain('settings')
  })

  it('browser is an agent verb and no MCP tool', () => {
    // `harness browser` is allowed in the engines' rules as a shell command only: nothing of the browser is MCP.
    expect(HARNESS_AGENT_VERBS as string[]).toContain('browser')
    expect(Object.keys(HARNESS_AGENT_TOOLS)).not.toContain('browser')
    expect(TOOLS.map((tool) => tool.argv({ name: 'x', names: ['x'], task: 't', to: 'x', text: 't' }, '/work')[0])).not.toContain('browser')
  })

  it('keys is a shell verb, never an MCP tool', () => {
    // Any harness of the account presses keys in another's pane with `harness keys`, a shell command only, allowed as `send` is.
    expect(HARNESS_AGENT_VERBS as string[]).toContain('keys')
    expect(Object.keys(HARNESS_AGENT_TOOLS)).not.toContain('keys')
    expect(TOOLS.map((tool) => tool.argv({ name: 'x', names: ['x'], task: 't', to: 'x', text: 't' }, '/work')[0])).not.toContain('keys')
  })

  it('runs each tool as its verb', async () => {
    const r = runner()
    const d = deps({ run: r.run, inPane: true })
    await answer(call('harness_list'), d)
    await answer(call('harness_list', { all: true }), d)
    await answer(call('harness_list', { machine: ' grid-dev ', all: true }), d)
    await answer(call('harness_search', { words: 'who am i', limit: 5, when: 'last week' }), d)
    await answer(call('harness_search', { words: 'review the diff' }), d)
    await answer(call('harness_machines'), d)
    await answer(call('harness_start', { task: 'review it\nall of it', folder: 'app', name: 'reviewer' }), d)
    await answer(call('harness_start', { task: 'train', folder: '/abs', name: 'gpu', agent: 'codex', machine: 'mini' }), d)
    await answer(call('harness_start', { task: 'x', folder: '~/p', name: 'n' }), d)
    await answer(call('harness_start', { task: 'a game', project: 'snake', name: 'game', model: ' haiku ' }), d)
    await answer(call('harness_start', { task: 'train', project: 'gpu', name: 'gpu', tab: ' Solo ' }), d)
    await answer(call('harness_wait', { names: ['a', ' b ', ''] }), d)
    await answer(call('harness_wait', { names: ['a'], any: true, timeout_seconds: 9999 }), d)
    await answer(call('harness_wait', { names: ['a'], timeout_seconds: 1.5 }), d)
    await answer(call('harness_read', { name: 'a' }), d)
    await answer(call('harness_read', { name: 'a', chars: 99.9 }), d)
    await answer(call('harness_send', { to: 'a', text: 'also the footer' }), d)
    await answer(call('harness_tell', { name: 'a', text: '--now: add tests\ntoo' }), d)
    await answer(call('harness_settings'), d)
    await answer(call('harness_settings', { name: 'agents-tell-agents', on: true }), d)
    await answer(call('harness_settings', { name: 'agents-tell-agents', on: true, person_said_yes: true }), d)
    await answer(call('harness_settings', { name: 'agent-messages', on: false }), d)
    await answer(call('harness_close', { name: 'a' }), d)
    await answer(call('harness_close', { name: 'a', now: true }), d)
    expect(r.calls.map((c) => c.argv)).toEqual([
      ['ps'], ['ps', '--all'], ['ps', '--machine', 'grid-dev', '--all'],
      ['search', 'who am i', 'last week', '--limit', '5'], ['search', 'review the diff'],
      ['machines'],
      ['new', 'claude', '/work/here/app', '--name', 'reviewer', '--task', 'review it\nall of it'],
      ['new', 'codex', '--machine', 'mini', '/abs', '--name', 'gpu', '--task', 'train'],
      ['new', 'claude', '~/p', '--name', 'n', '--task', 'x'],
      ['new', 'claude', '--model', 'haiku', '--new', 'snake', '--name', 'game', '--task', 'a game'],
      ['new', 'claude', '--tab', 'Solo', '--new', 'gpu', '--name', 'gpu', '--task', 'train'],
      ['wait', 'a,b', '--timeout', '45s'], ['wait', 'a', '--any', '--timeout', '600s'], ['wait', 'a', '--timeout', '2s'],
      ['show', 'a'], ['show', 'a', '--chars', '99'],
      ['send', 'a', 'also the footer'],
      // After `--`, words that look like options are the work, not flags.
      ['tell', 'a', '--', '--now: add tests\ntoo'],
      ['settings'], ['settings', 'agents-tell-agents', 'on'], ['settings', 'agents-tell-agents', 'on', '--person-said-yes'],
      ['settings', 'agent-messages', 'off'],
      ['close', 'a'], ['close', 'a', '--now'],
    ])
  })

  it('offers harness_search and harness_machines as read-only tools that run their verbs', async () => {
    const listed = ((await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, deps()))!.result as { tools: Array<{ name: string; inputSchema: { required: string[] }; annotations?: Record<string, unknown> }> }).tools
    const search = listed.find((tool) => tool.name === 'harness_search')!
    const machines = listed.find((tool) => tool.name === 'harness_machines')!
    expect(search.inputSchema.required).toEqual(['words'])
    expect(search.annotations).toEqual({ readOnlyHint: true })
    expect(machines.inputSchema.required).toEqual([])
    expect(machines.annotations).toEqual({ readOnlyHint: true })
    expect(INSTRUCTIONS).toContain('search what was already said (harness_search)')
    const r = runner()
    const d = deps({ run: r.run })
    await answer(call('harness_search', { words: 'the missing diff' }), d)
    await answer(call('harness_machines'), d)
    expect(r.calls.map((c) => c.argv)).toEqual([['search', 'the missing diff'], ['machines']])
  })

  it('starts a harness on an account by its label, and never drops one that is no word', async () => {
    const { tools } = (await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, deps()))!.result as { tools: Array<{ name: string; inputSchema: { required: string[]; properties: Record<string, { type?: string; description?: string }> } }> }
    const { properties, required } = tools.find((tool) => tool.name === 'harness_start')!.inputSchema
    expect(properties.account).toMatchObject({ type: 'string', description: expect.stringContaining('harness_accounts') })
    expect(required).not.toContain('account')
    const r = runner(), d = deps({ run: r.run })
    for (const account of [' System default ', '', null, ' ']) await answer(call('harness_start', { task: 'go', name: 'kid', project: 'p', account }), d)
    const rest = ['--new', 'p', '--name', 'kid', '--task', 'go']
    expect(r.calls.map((c) => c.argv)).toEqual([
      ['new', 'claude', '--account', 'System default', ...rest],
      // `harness new` says that it needs a value.
      ['new', 'claude', '--account', '', ...rest], ['new', 'claude', '--account', '', ...rest], ['new', 'claude', '--account', '', ...rest],
    ])
  })

  it('runs nothing for an argument that its tool does not have, and says which and what it takes', async () => {
    const r = runner(), d = deps({ run: r.run, inPane: true })
    const said = async (name: string, args: Record<string, unknown>) => (await answer(call(name, args), d))!.result
    const refused = (text: string) => ({ content: [{ type: 'text', text }], isError: true })
    // With no name the verb moves the caller.
    expect(await said('harness_switch', { names: ['bob'], account: 'Work' })).toEqual(refused('harness_switch has no argument "names". It takes: account, name, machine, now. Nothing was done.'))
    expect(await said('harness_whoami', { verbose: true })).toEqual(refused('harness_whoami has no argument "verbose". It takes none. Nothing was done.'))
    expect(await said('harness_close', { name: 'bob', [`\u001b[2J\n${'x'.repeat(60)}`]: 1 })).toEqual(refused(`harness_close has no argument "[2J${'x'.repeat(36)}…". It takes: name, machine, now. Nothing was done.`))
    // As it is: no bidi override, no zero-width mark, no half an emoji (#6008).
    expect(await said('harness_close', { 'nm\u202Eae\u200B': 1 })).toEqual(refused('harness_close has no argument "nmae". It takes: name, machine, now. Nothing was done.'))
    expect(await said('harness_close', { [`${'x'.repeat(38)}😀y`]: 1 })).toEqual(refused(`harness_close has no argument "${'x'.repeat(38)}…". It takes: name, machine, now. Nothing was done.`))
    for (const { name } of TOOLS) for (const wrong of ['nmae', 'toString', '__proto__']) {
      expect(await said(name, JSON.parse(`{"${wrong}":"bob"}`)), name).toEqual(refused(expect.stringContaining(`${name} has no argument "${wrong}". `)))
    }
    expect(r.calls).toEqual([])
  })

  it('runs nothing for an argument of another type than its tool takes, and says which type that is', async () => {
    const r = runner(), d = deps({ run: r.run, inPane: true }), start = { task: 'go', name: 'kid' }
    const TEXT = 'a string', NUMBER = 'a number', YES = 'true or false'
    for (const [name, args, wrong, type] of [
      ['harness_start', { ...start, machine: ['office'] }, 'machine', TEXT], ['harness_start', { ...start, account: 2 }, 'account', TEXT],
      ['harness_start', { ...start, task: { do: 'it' } }, 'task', TEXT], ['harness_start', { ...start, name: null }, 'name', TEXT],
      ['harness_list', { all: 'yes' }, 'all', YES], ['harness_settings', { name: 'agent-messages', on: '' }, 'on', YES], ['harness_close', { name: 'a', now: 1 }, 'now', YES],
      ['harness_wait', { names: ['a', 2] }, 'names', 'a list of strings or a string'], ['harness_wait', { names: 5 }, 'names', 'a list of strings or a string'],
      ['harness_wait', { names: 'a', timeout_seconds: 'soon' }, 'timeout_seconds', NUMBER], ['harness_read', { name: 'a', chars: ' ' }, 'chars', NUMBER], ['harness_search', { words: 'a', limit: [3] }, 'limit', NUMBER],
      ['harness_switch', { account: 'Work', name: 7 }, 'name', TEXT], ['harness_switch', { account: null }, 'account', TEXT], ['harness_switch', { account: 'Work', machine: false }, 'machine', TEXT],
      ['harness_accounts', { next: 'claude', for: { name: 'scout' } }, 'for', TEXT],
    ] as const) {
      expect((await answer(call(name, args), d))!.result, `${name} ${wrong}`).toEqual({ content: [{ type: 'text', text: `${name} takes "${wrong}" as ${type}. Nothing was done.` }], isError: true })
    }
    expect(r.calls).toEqual([])
  })

  it('runs nothing for arguments that are no object, and as before for none', async () => {
    const r = runner(), d = deps({ run: r.run })
    const list = async (args: object) => (await answer({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'harness_list', ...args } }, d))!.result
    for (const wrong of ['{"machine":"office"}', 'x', ' ', 3, false, [{}], ['office']]) {
      expect(await list({ arguments: wrong })).toEqual({ content: [{ type: 'text', text: 'harness_list takes its arguments as an object. Nothing was done.' }], isError: true })
    }
    expect(r.calls).toEqual([])
    // An empty list or an empty string is how some clients write an empty object.
    const none = [{}, { arguments: null }, { arguments: {} }, { arguments: [] }, { arguments: '' }]
    for (const each of none) await list(each)
    expect(r.calls.map((c) => c.argv)).toEqual(none.map(() => ['ps']))
  })

  it('takes true and false that a client sends as a string for what they say', async () => {
    const r = runner(), d = deps({ run: r.run })
    const argvs = async (name: string, args: Record<string, unknown>) => { await answer(call(name, args), d); return r.calls.at(-1)!.argv }
    expect(await argvs('harness_settings', { name: 'agent-messages', on: 'false', person_said_yes: 'false' })).toEqual(['settings', 'agent-messages', 'off'])
    expect(await argvs('harness_settings', { name: 'agent-messages', on: 'true', person_said_yes: 'true' })).toEqual(['settings', 'agent-messages', 'on', PERSON_SAID_YES])
    expect(await argvs('harness_close', { name: 'a', now: 'true' })).toEqual(['close', 'a', '--now'])
    expect(await argvs('harness_close', { name: 'a', now: 'false' })).toEqual(['close', 'a'])
    expect(await argvs('harness_wait', { names: 'a', any: 'true', timeout_seconds: 5 })).toEqual(['wait', 'a', '--any', '--timeout', '5s'])
    expect(await argvs('harness_wait', { names: 'a', any: 'false', timeout_seconds: 5 })).toEqual(['wait', 'a', '--timeout', '5s'])
    expect(await argvs('harness_list', { all: 'true' })).toEqual(['ps', '--all'])
    // Words stay words.
    expect(await argvs('harness_start', { task: 'false', name: 'true', project: 'p' })).toEqual(['new', 'claude', '--new', 'p', '--name', 'true', '--task', 'false'])
  })

  it('takes a number that a client sends as a string, and null for what may be left out', async () => {
    const r = runner(), d = deps({ run: r.run })
    await answer(call('harness_wait', { names: 'a', timeout_seconds: '120', any: null }), d)
    await answer(call('harness_read', { name: 'a', chars: ' 99.9 ' }), d)
    await answer(call('harness_search', { words: 'a', limit: '5', when: null }), d)
    await answer(call('harness_start', { task: 'go', name: 'kid', project: 'p', machine: null, folder: null }), d)
    // An empty string for a number is one that was left out.
    await answer(call('harness_wait', { names: 'a', timeout_seconds: '' }), d)
    await answer(call('harness_read', { name: 'a', chars: '' }), d)
    await answer(call('harness_search', { words: 'a', limit: '' }), d)
    expect(r.calls.splice(4).map((c) => c.argv)).toEqual([['wait', 'a', '--timeout', '45s'], ['show', 'a'], ['search', 'a']])
    expect(r.calls.map((c) => c.argv)).toEqual([
      ['wait', 'a', '--timeout', '120s'], ['show', 'a', '--chars', '99'], ['search', 'a', '--limit', '5'], ['new', 'claude', '--new', 'p', '--name', 'kid', '--task', 'go'],
    ])
  })

  it('runs a tool for a client that adds wait_for_previous to every call, and passes it on to no verb', async () => {
    const r = runner(), d = deps({ run: r.run })
    for (const wait_for_previous of [true, false]) await answer(call('harness_whoami', { wait_for_previous }), d)
    await answer(call('harness_switch', { account: 'Work', wait_for_previous: true }), d)
    expect(r.calls.map((c) => c.argv)).toEqual([['whoami'], ['whoami'], ['switch', '--account', 'Work']])
    expect((await answer(call('harness_whoami', { wait_for_next: true }), d))!.result).toMatchObject({ isError: true })
  })

  it('offers the accounts to read, and the switch, each with the words of when to use it', async () => {
    const { tools } = (await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, deps()))!.result as { tools: Listed[] }
    const of = (name: string) => tools.find((tool) => tool.name === name)!
    const accounts = of('harness_accounts'), move = of('harness_switch')
    expect(accounts.annotations).toEqual({ readOnlyHint: true })
    expect(accounts.inputSchema).toMatchObject({ required: [], properties: { next: { enum: ['claude', 'codex'] }, for: { type: 'string' }, machine: { type: 'string' } } })
    expect(Object.keys(accounts.inputSchema.properties)).toEqual(['next', 'for', 'machine'])
    expect(accounts.description).toBe('The person\'s Claude Code and Codex accounts on each machine, by label: how much of the 5-hour and weekly limits is used, when each resets, and which harnesses run on each. '
      + 'Read it before heavy work, and before you start several harnesses: spread them over accounts with room. next: the account to go to now, for the harness in for, else for you, or for a new one, never one the person paused; with none that has room, the first reset.')
    // Without these Codex asks, or refuses where nobody can be asked.
    expect(move.annotations).toEqual({ destructiveHint: false, idempotentHint: true, openWorldHint: false })
    expect(move.inputSchema.required).toEqual(['account'])
    expect(Object.keys(move.inputSchema.properties)).toEqual(['account', 'name', 'machine', 'now'])
    // Between them: what `now` does (#6398).
    const start = 'Move a Claude Code or Codex agent to another of the person\'s accounts on its machine, in the same pane and conversation. Use it for an agent at its limit, or for yourself before heavy work your account has no room for; '
      + 'pick an account with room from harness_accounts, never a paused one, which is refused. It answers how it ended; for an agent still working, harness_wait tells you. Leave name out for yourself: it happens when this turn ends, then you are told to go on. '
    const end = ' Never switch back and forth. A refusal is final.'
    expect([move.description.startsWith(start), move.description.endsWith(end)]).toEqual([true, true])
    const now = move.description.slice(start.length, -end.length)
    // An agent's stops the turn alone: the person's Now stops all of it.
    for (const says of [/^With now, /, /turn/, /background/, /refused/, /the person can press Now/]) expect(now).toMatch(says)
    expect(of('harness_list').description).toContain('its account')
    expect(of('harness_list').description).toContain('failed when its last turn did')
    expect(of('harness_wait').description).toContain('A harness that stopped at a usage limit ends the wait, unless it is being switched.')
  })

  it('says email in no tool but to forbid one', () => {
    const saying = JSON.stringify(TOOLS).match(/[^.:"]*e-?mail[^.:"]*/gi)!
    expect(saying.map((said) => said.slice(said.lastIndexOf(',')))).toEqual([', never an email', ', never an email'])
  })

  it('reads the accounts and switches with every value it is given, and drops none that is no text', async () => {
    const r = runner(), d = deps({ run: r.run })
    for (const args of [{}, { next: 'claude' }, { next: 'codex', for: ' scout ', machine: 'Mac mini' }, { next: null }, { next: 'claude', for: null }, { machine: null }, { next: '', for: null }]) await answer(call('harness_accounts', args), d)
    expect(r.calls.map((c) => c.argv)).toEqual([
      ['accounts'], ['accounts', '--next', 'claude'], ['accounts', '--next', 'codex', '--for', 'scout', '--machine', 'Mac mini'],
      ['accounts', '--next', ''], ['accounts', '--next', 'claude', '--for', ''], ['accounts', '--machine', ''], ['accounts', '--next', '', '--for', ''],
    ])
    r.calls.length = 0
    for (const args of [{ account: ' Side jobs ' }, { account: 'Work', name: 'code review', machine: 'mini' }, {}, { account: 'Work', name: null }, { account: 'Work', name: '' },
      { account: 'Work', name: 'scout', machine: null }, { account: 'Work', name: '--account=Other' }, { account: 'Work', name: 'scout', now: true },
      { account: 'Work', name: 'scout', now: false }]) await answer(call('harness_switch', args), d)
    expect(r.calls.map((c) => c.argv)).toEqual([
      ['switch', '--account', 'Side jobs'], ['switch', 'code review', '--account', 'Work', '--machine', 'mini'],
      ['switch', '--account', ''], ['switch', '', '--account', 'Work'], ['switch', '', '--account', 'Work'],
      ['switch', 'scout', '--account', 'Work', '--machine', ''],
      // No harness's name, and as an option it would move the caller.
      ['switch', '', '--account', 'Work'],
      ['switch', 'scout', '--account', 'Work', '--now'], ['switch', 'scout', '--account', 'Work'],
    ])
  })

  it('waits for, reads, tells and closes a harness on the machine it is given', async () => {
    const r = runner(), d = deps({ run: r.run, inPane: true }), machine = ' Mac mini '
    for (const [tool, args] of [['harness_wait', { names: ['a', 'b'] }], ['harness_read', { name: 'a' }], ['harness_tell', { name: 'a', text: 'go' }], ['harness_close', { name: 'a', now: true }]] as const) {
      await answer(call(tool, { ...args, machine }), d)
      await answer(call(tool, { ...args, machine: null }), d)
    }
    const there = ['--machine', 'Mac mini'], none = ['--machine', '']
    expect(r.calls.map((c) => c.argv)).toEqual([
      ['wait', ...there, 'a,b', '--timeout', '45s'], ['wait', ...none, 'a,b', '--timeout', '45s'], ['show', ...there, 'a'], ['show', ...none, 'a'],
      ['tell', ...there, 'a', '--', 'go'], ['tell', ...none, 'a', '--', 'go'], ['close', ...there, 'a', '--now'], ['close', ...none, 'a', '--now'],
    ])
  })

  // As a next step gives it: `harness_wait (names: "a")`.
  it('waits for one harness by its name alone', async () => {
    const r = runner(), d = deps({ run: r.run })
    for (const names of [' a ', 'a,code review', '']) await answer(call('harness_wait', { names }), d)
    expect(r.calls.map((c) => c.argv[1])).toEqual(['a', 'a,code review', ''])
  })

  it('lets harness_start run any startable engine, not only claude and codex', async () => {
    const listed = ((await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, deps()))!.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> }).tools
    const start = listed.find((tool) => tool.name === 'harness_start')!
    const agentSchema = start.inputSchema.properties.agent as { enum?: string[] }
    expect(agentSchema.enum).toContain('claude')
    expect(agentSchema.enum).toContain('codex')
    expect(agentSchema.enum).toContain('opencode')
    expect(agentSchema.enum).toContain('pi')
    expect(agentSchema.enum).toContain('cursor')
    // Every engine but the terminal is startable, and the terminal is not an agent.
    expect(agentSchema.enum).toEqual(STARTABLE_AGENTS)
    expect(agentSchema.enum).not.toContain('terminal')
  })

  it('starts a harness in a new project Harness makes when asked for one, or when given no folder', async () => {
    // A folder was required, so Codex as an MCP client could only name one of its own: Claude Code, started in an empty
    // ~/work, waited on its trust question (a clean VM, CLI 0.3.75, 2026-10-11).
    const listed = ((await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, deps()))!.result as { tools: Array<{ name: string; inputSchema: { required: string[]; properties: Record<string, unknown> } }> })
      .tools.find((tool) => tool.name === 'harness_start')!
    expect(listed.inputSchema.required).toEqual(['task', 'name'])
    expect(listed.inputSchema.properties).toHaveProperty('project')
    expect(INSTRUCTIONS).toContain('Give it a project name (project), never a folder of your own')
    const r = runner()
    const d = deps({ run: r.run })
    await answer(call('harness_start', { task: 'a second opinion', project: 'opinion', name: 'opinion' }), d)
    await answer(call('harness_start', { task: 'go', name: 'quick', agent: 'codex', machine: 'mini' }), d)
    await answer(call('harness_start', { task: 'go', name: 'both', folder: 'app', project: 'p' }), d)
    expect(r.calls.map((c) => c.argv)).toEqual([
      ['new', 'claude', '--new', 'opinion', '--name', 'opinion', '--task', 'a second opinion'],
      ['new', 'codex', '--machine', 'mini', '--new', '--name', 'quick', '--task', 'go'],
      ['new', 'claude', '/work/here/app', '--new', 'p', '--name', 'both', '--task', 'go'],
    ])
    // As `harness new` reads them: a new project, one named by the clock, and a refusal to guess between the two.
    const words = { cwd: '/work/here', home: '/home/me' }
    expect(parseNewArgs(r.calls[0].argv.slice(1), words)).toMatchObject({ agent: 'claude', cwd: null, projectName: 'opinion', name: 'opinion' })
    expect(parseNewArgs(r.calls[1].argv.slice(1), words)).toMatchObject({ agent: 'codex', machine: 'mini', cwd: null, projectName: '' })
    expect(() => parseNewArgs(r.calls[2].argv.slice(1), words)).toThrow('Name a folder or a new project, not both.')
  })

  it('says whose session it is when the agent did not, and leaves a harness pane and a named session alone', () => {
    const via = { HARNESS_VIA_MCP: '1' }
    expect(callerEnv(deps({ env: { PATH: '/bin' } }), 'cursor-vscode')).toEqual({ PATH: '/bin', AI_AGENT: 'cursor', HARNESS_AGENT_SESSION: 'mcp-1', ...via })
    expect(callerEnv(deps({ env: { AI_AGENT: 'amp_1_agent' } }))).toEqual({ AI_AGENT: 'amp_1_agent', HARNESS_AGENT_SESSION: 'mcp-1', ...via })
    expect(callerEnv(deps({ env: {} }))).toMatchObject({ AI_AGENT: 'mcp-client' })
    expect(callerEnv(deps({ env: {}, session: undefined }))).toMatchObject({ HARNESS_AGENT_SESSION: `mcp-${process.ppid}` })
    expect(callerEnv(deps({ env: { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's' } }), 'claude-code')).toEqual({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', ...via })
    expect(callerEnv(deps({ env: { CODEX_THREAD_ID: 't' } }))).toEqual({ CODEX_THREAD_ID: 't', ...via })
    expect(callerEnv(deps({ env: { TMUX_PANE: '%1' }, inPane: true }))).toEqual({ TMUX_PANE: '%1', ...via })
  })

  it('has the verbs it runs name their next steps as its tools, and the shell keeps its own', () => {
    const mcp = { HARNESS_VIA_MCP: '1' }
    expect(step(mcp, 'show', 'reviewer')).toBe('harness_read (name: "reviewer")')
    expect(step(mcp, 'wait', 'reviewer')).toBe('harness_wait (names: "reviewer")')
    expect(step(mcp, 'ps')).toBe('harness_list')
    expect(step(mcp, 'show', 'reviewer', { flag: '--chars 9000', arg: 'chars: 9000' })).toBe('harness_read (name: "reviewer", chars: 9000)')
    expect(step({}, 'show', 'reviewer', { flag: '--chars 9000', arg: 'chars: 9000' })).toBe('harness show reviewer --chars 9000')
    expect(step({}, 'ps')).toBe('harness ps')
  })

  it('knows the agents MCP clients are by the names they give', () => {
    expect(['claude-code', 'codex-mcp-client', 'Cursor-VSCode', 'claude-ai', 'claude-desktop', 'my agent_2', '', '  '].map(agentOfClient))
      .toEqual(['claude-code', 'codex', 'cursor', 'claude-desktop', 'claude-desktop', 'my-agent-2', 'mcp-client', 'mcp-client'])
  })

  it('answers with what the verb printed; a failure is an error, and a wait that ends without an answer is not', () => {
    expect(result('harness_list', { code: 0, out: 'rows\n', err: '' })).toEqual({ content: [{ type: 'text', text: 'rows' }] })
    expect(result('harness_close', { code: 0, out: '', err: '' })).toEqual({ content: [{ type: 'text', text: 'Done.' }] })
    expect(result('harness_close', { code: 1, out: '', err: 'You did not start x, so you may not close it.\n' }))
      .toEqual({ content: [{ type: 'text', text: 'You did not start x, so you may not close it.' }], isError: true })
    expect(result('harness_read', { code: 2, out: '', err: '' })).toEqual({ content: [{ type: 'text', text: 'harness exited 2' }], isError: true })
    expect(result('harness_wait', { code: 3, out: 'a: needs the person\n', err: '' })).toEqual({ content: [{ type: 'text', text: 'a: needs the person' }] })
    // A refusal is an answer: the agent should not retry it as it would a failure.
    expect(result('harness_close', { code: 5, out: '', err: 'You did not start x, so you may not close it. Only the person can.\n' }))
      .toEqual({ content: [{ type: 'text', text: 'You did not start x, so you may not close it. Only the person can.' }] })
    expect(result('harness_wait', { code: 4, out: 'a: stopped\n', err: '' }).isError).toBeUndefined()
    expect(result('harness_wait', { code: 124, out: 'a: working\n', err: '' })).toEqual({ content: [{ type: 'text', text: 'a: working\nStill working. Call harness_wait again to keep waiting.' }] })
    expect(result('harness_wait', { code: 124, out: '', err: '' }).content[0].text).toBe('Still working. Call harness_wait again to keep waiting.')
    // Elsewhere those exits are failures.
    expect(result('harness_read', { code: 3, out: '', err: 'x' }).isError).toBe(true)
  })

  it('refuses what is not a request it knows, and answers no notification', async () => {
    expect(await answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, deps())).toBeNull()
    expect(await answer({ jsonrpc: '2.0', method: 'notifications/unknown' }, deps())).toBeNull()
    expect(await answer({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, deps())).toEqual({ jsonrpc: '2.0', id: 4, error: { code: -32601, message: 'Method not found: resources/list' } })
    expect(await answer({ jsonrpc: '2.0', id: 5 }, deps())).toEqual({ jsonrpc: '2.0', id: 5, error: { code: -32600, message: 'Invalid request' } })
    expect(await answer({ jsonrpc: '2.0' }, deps())).toBeNull()
    expect(await answer({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'harness_nope' } }, deps())).toMatchObject({ error: { code: -32602, message: 'Unknown tool: harness_nope' } })
  })

  it('serves newline-delimited JSON-RPC, calls side by side, until its input ends', async () => {
    const input = new PassThrough(), output = new PassThrough()
    const written: string[] = []
    output.on('data', (chunk) => written.push(...String(chunk).split('\n').filter(Boolean)))
    let release: () => void = () => {}
    const slow = new Promise<void>((done) => { release = done })
    const run = async (argv: string[]): Promise<Ran> => {
      if (argv[0] === 'wait') await slow
      if (argv[0] === 'show') throw new Error('boom')
      return { code: 0, out: argv[0], err: '' }
    }
    const served = mcpCommand({ run, env: {}, session: 's' }, input, output)
    input.write(`${JSON.stringify(call('harness_wait', { names: ['a'] }, 1))}\n\nnot json\n`)
    input.write(`${JSON.stringify(call('harness_list', {}, 2))}\n`)
    input.write(`${JSON.stringify(call('harness_read', { name: 'a' }, 3))}\n`)
    await new Promise((done) => setTimeout(done, 20))
    // The list and the failure answered while the wait still waits.
    expect(written.map((line) => JSON.parse(line))).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'ps' }] } },
      { jsonrpc: '2.0', id: 3, error: { code: -32603, message: 'boom' } },
    ])
    release()
    input.end()
    expect(await served).toBe(0)
    expect(JSON.parse(written.at(-1)!)).toEqual({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'wait' }] } })
  })

  // process.exit can hang for good (nodejs/node#54918): a failing mcp ends by itself (#5784), so what a call it started
  // still holds would hold it too. Today's exit left such a call running, and so does this.
  it('lets go of the calls still running when its input fails, and ends by itself (#5784)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-ends-'))
    const pidFile = join(dir, 'sleeper.pid'), sleeper = join(dir, 'sleeper.mjs'), server = join(dir, 'server.mjs')
    // A file, not --eval: harnessRunner hands its child this process's Node options and a script.
    writeFileSync(sleeper, `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
setInterval(() => {}, 1 << 30)
`)
    writeFileSync(server, `import { existsSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { harnessRunner, mcpCommand } from ${JSON.stringify(new URL('./mcp.ts', import.meta.url).href)}
import { onError } from ${JSON.stringify(new URL('../lib/commandFailure.ts', import.meta.url).href)}
const run = harnessRunner(${JSON.stringify(sleeper)})
const input = new PassThrough()
mcpCommand({ run, letGo: run.letGo, env: {}, session: 's' }, input, new PassThrough()).catch(onError)
input.write(${JSON.stringify(`${JSON.stringify(call('harness_list'))}\n`)})
const bound = Date.now() + 20_000
const started = () => existsSync(${JSON.stringify(pidFile)}) ? input.destroy(new Error('stdin failed'))
  : Date.now() < bound ? setTimeout(started, 20) : input.destroy(new Error('the call never started'))
started()
`)
    const windowsEnv = Object.fromEntries(['TEMP', 'TMP', 'SystemRoot'].flatMap((name) => process.env[name] ? [[name, process.env[name]!]] : []))
    try {
      const loader = fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url))
      const ran = spawnSync(process.execPath, ['--import', loader, '--import', STUCK_EXIT, server], {
        encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true,
        env: { ...windowsEnv, PATH: dirname(process.execPath), HOME: dir, USERPROFILE: dir, TMUX_TMPDIR: dir, ADAPTER_DATA_DIR: join(dir, 'data') },
      })
      expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 1, stdout: '' })
      expect(ran.stderr).toMatch(/^Failed to start adapter: Error: stdin failed\n/)
      const pid = Number(readFileSync(pidFile, 'utf8'))
      expect(() => process.kill(pid, 0)).not.toThrow()
    } finally {
      if (existsSync(pidFile)) try { process.kill(Number(readFileSync(pidFile, 'utf8'))) } catch { /* already gone */ }
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

/**
 * What the verbs print as the next step is run as it stands, through the tools, by an agent that has nothing else: each call is
 * held against its tool's own schema, and then made.
 */
describe('a next step, as a tool call', () => {
  const NOW = Date.parse('2026-12-19T12:00:00Z'), EMAIL = 'planted@example.invalid'
  const MINI = 'Mac "mini" $1'
  const VERBS: Record<string, (argv: readonly string[], deps: ClientDeps) => Promise<number>> =
    { accounts: accountsCommand, switch: switchCommand, wait: waitCommand, show: showCommand, ps: psCommand, close: closeCommand, tell: tellCommand }

  type Json = Record<string, unknown>
  /** A machine whose agents are [frames], standing as [its] says. */
  class Machine implements Daemon {
    asked: string[] = []
    constructor(readonly machineId: string, readonly frames: Frame[], readonly its: { limits?: Json; switches?: Json; activity?: string } = {}) {}
    async request(type: string, payload: Json = {}): Promise<Json> {
      this.asked.push(type)
      const { limits = {}, switches = {}, activity = 'idle' } = this.its
      switch (type) {
        case 'agents_list': return { agents: this.frames.filter((f) => payload.includeStopped || f.status !== 'stopped') }
        case 'accounts_switch': return switches
        case 'accounts_list': return payload.agents !== undefined
          ? { labels: true, cursor: 0, events: [], agents: Object.entries(limits).map(([id, next]) => ({ id, account: 'Personal', limit: { window: '5h', resetsAt: NOW + 3_600_000, next, email: EMAIL } })) }
          : { labels: true, engines: [{ engine: 'claude', email: EMAIL, accounts: ['Personal', 'Side jobs'].map((label) => ({ label, email: EMAIL, organization: EMAIL, state: 'ready', agents: [], limitedModels: [] })) }] }
        case 'agent_close': return payload.mode === 'inspect' ? { activity } : { closed: true }
        case 'agent_create_status': return { state: 'pending' }
        case 'session_get': return { hasMore: false, events: [{ type: 'user_message', payload: { content: 'Go' } }, { type: 'text_delta', payload: { content: 'Done. '.repeat(900) } }, { type: 'done', payload: {} }] }
        default: return { error: 'UNSUPPORTED' }
      }
    }
    close(): void {}
  }
  const frame = (id: string, name = id, over: Partial<Frame> = {}): Frame => ({
    id, sessionId: `s-${id}`, name, engine: 'claude', status: 'active', activity: { state: 'idle' }, tmuxPane: `%${id}`, createdAt: '2026-12-19T10:00:00Z', updatedAt: '2026-12-19T11:59:00Z', ...over,
  })

  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agent-tools-'))
    writeFileSync(join(dir, 'machine-name'), 'Mac Studio\n')
    setAgentSettingsForTest(dir, { agentsTellAgents: true })
    const ledger = new Ledger(ledgerPath(dir)), by = { machineId: 'm', agentId: 'lead', name: 'lead', engine: 'claude' }
    ledger.append({ at: NOW, depth: 1, by, child: { machineId: 'mini', agentId: 'k1d1k1d1k1', name: 'code review' } })
    ledger.append({ at: NOW, depth: 1, by, creation: { machineId: 'mini', creationId: 'creation-1', name: 'late', engine: 'claude' } })
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  /** [argv] as `harness mcp` runs it: in the pane of `lead` here, with [mini] beside it. */
  async function run([verb, ...argv]: string[], here: Machine, mini: Machine, over: Partial<ClientDeps> = {}): Promise<{ code: number; text: string }> {
    const said: string[] = []
    let now = NOW
    const code = await VERBS[verb](argv, {
      pane: '%lead', env: { HARNESS_VIA_MCP: '1' }, where: () => ({ port: 1, dataDir: dir, machineId: 'm', harnessPane: true }), now: () => now, sleep: async (ms) => { now += ms }, intervalMs: 1_000,
      out: (line) => said.push(line), err: (line) => said.push(line), open: async (_where, id = 'm') => id === 'm' ? here : mini, ledger: (d) => new Ledger(ledgerPath(d)),
      machines: async () => [{ machineId: 'm', label: 'Mac Studio', status: 'running', current: true }, { machineId: 'mini', label: MINI, status: 'running', current: false }],
      record: async (_target, payload) => payload.action === 'children' ? { here: 0, away: [], notAsked: [] } : { state: 'queued', id: 'one' }, ...over,
    })
    return { code, text: said.join('\n') }
  }

  interface Call { said: string; tool: string; args: Json }
  /** The calls named in [text], their arguments read whole. */
  const callsIn = (text: string): Call[] => [...text.matchAll(/\bharness_\w+(?: \((?:"(?:\\.|[^"\\])*"|[^")])*\))?/g)].map(([said]) => {
    const [, tool, list = ''] = /^(\w+)(?: \((.*)\))?$/.exec(said)!, args: Json = {}
    const left = list.replace(/(\w+): ("(?:\\.|[^"\\])*"|\d+|true|false)(?:, |$)/g, (_, key: string, value: string) => { args[key] = JSON.parse(value); return '' })
    expect(left, said).toBe('')
    return { said, tool, args }
  })
  const fits = (value: unknown, { type, anyOf, enum: words, items, minItems = 0 }: Schema): boolean => anyOf ? anyOf.some((each) => fits(value, each))
    : type === 'array' ? Array.isArray(value) && value.length >= minItems && value.every((each) => fits(each, items!))
      : typeof value === type && (!words || words.includes(value as string))
  /** What [tool]'s schema refuses of a call. */
  const refusedOf = ({ tool, args }: Call): string[] => {
    const its = TOOLS.find(({ name }) => name === tool)
    if (!its) return ['no such tool']
    const { properties, required } = its.inputSchema as Listed['inputSchema']
    return [...required.filter((key) => !(key in args)).map((key) => `no ${key}`), ...Object.entries(args).filter(([key, value]) => !properties[key] || !fits(value, properties[key])).map(([key]) => key)]
  }

  const REVIEW = 'k1d1k1d1k1', there = ['--machine', MINI], onMini = `machine: ${JSON.stringify(MINI)}`
  const both = { from: 'Personal', account: 'Side jobs' }
  const CASES: Array<[what: string, argv: string[], steps: string[], its?: ConstructorParameters<typeof Machine>[2], over?: Partial<ClientDeps>]> = [
    ['one here at its limit', ['accounts', '--machine', 'Mac Studio'], ['harness_switch (name: "scout", account: "Side jobs")'], { limits: { scout: 'Side jobs' } }],
    ['one there at its limit', ['accounts', ...there], [`harness_switch (name: "code review", account: "Side jobs", ${onMini})`], { limits: { [REVIEW]: 'Side jobs' } }],
    ['one here, and no account is named', ['accounts', '--machine', 'Mac Studio'], ['harness_accounts (next: "claude", for: "scout")'], { limits: { scout: null } }],
    ['one there, and no account is named', ['accounts', ...there], [`harness_accounts (next: "claude", for: "code review", ${onMini})`], { limits: { [REVIEW]: null } }],
    ['a switch here that waits', ['switch', 'scout', '--account', 'Side jobs'], ['harness_wait (names: "scout")'], { switches: { state: 'waiting', ...both } }],
    ['a switch there that goes on', ['switch', 'code review', '--account', 'Side jobs', ...there], [`harness_wait (names: "code review", ${onMini})`], { switches: { state: 'moving', ...both } }],
    ['no account of that label', ['switch', 'scout', '--account', 'Nope'], ['harness_accounts'], { switches: { error: 'UNKNOWN_ACCOUNT' } }],
    ['an email for a label', ['switch', 'scout', '--account', EMAIL], ['harness_accounts']],
    ['a lab that refuses, here', ['switch', 'scout', '--account', 'Side jobs'], ['harness_switch (name: "scout", account: "Personal")'], { switches: { error: 'LAB_REFUSED', ...both } }],
    ['a lab that refuses, there', ['switch', 'code review', '--account', 'Side jobs', ...there], [`harness_switch (name: "code review", account: "Personal", ${onMini})`], { switches: { error: 'LAB_REFUSED', ...both } }],
    ['an agent with no pane, and no name', ['switch', '--account', 'Side jobs'], ['harness_switch (name: "<name>", account: "<label>")'], {}, { pane: undefined }],
    ['no harness of that name here', ['switch', 'nobody', '--account', 'Side jobs'], ['harness_list']],
    ['no harness of that name there', ['accounts', '--next', 'claude', '--for', 'nobody', ...there], [`harness_list (${onMini})`]],
    ['one there that has not started', ['switch', 'late', '--account', 'Side jobs', ...there], [`harness_wait (names: "late", ${onMini})`]],
    ['a wait there that is over', ['wait', 'code review', ...there], [`harness_read (name: "code review", ${onMini})`]],
    ['a wait there that ran out, on one not started', ['wait', 'late', ...there, '--timeout', '3s'], [`harness_wait (names: "late", ${onMini})`]],
    ['one there, read', ['show', 'code review', ...there], [
      `harness_read (name: "code review", chars: 5399, ${onMini})`, `harness_tell (name: "code review", text: "<work>", ${onMini})`, `harness_close (name: "code review", ${onMini})`]],
    ['one there, told', ['tell', 'code review', ...there, '--', 'go'], [`harness_wait (names: "code review", ${onMini})`, `harness_read (name: "code review", ${onMini})`]],
    ['one there that works, closed', ['close', 'code review', ...there], [`harness_wait (names: "code review", ${onMini})`], { activity: 'working' }],
  ]
  it.each(CASES)('%s: each is one its tool takes, and does not come back as misused', async (_, argv, steps, its = {}, over = {}) => {
    const here = new Machine('m', [frame('lead'), frame('scout')], its), mini = new Machine('mini', [frame(REVIEW, 'code review')], its)
    const { text } = await run(argv, here, mini, over), calls = callsIn(text)
    expect(calls.map(({ said }) => said)).toEqual(steps)
    expect(text).not.toContain(EMAIL)
    for (const each of calls) {
      expect(refusedOf(each), each.said).toEqual([])
      mini.asked.length = 0
      const again = await run(TOOLS.find(({ name }) => name === each.tool)!.argv(each.args, dir), here, mini)
      expect(again.code, again.text).not.toBe(EXIT.usage)
      expect(again.text).not.toContain(EMAIL)
      if (each.args.machine !== undefined) expect(mini.asked, each.said).not.toEqual([])
    }
  })

  it('a value that is no text moves nobody: the verb refuses it', async () => {
    const here = new Machine('m', [frame('lead'), frame('scout')], { switches: { state: 'waiting', ...both } }), mini = new Machine('mini', [], {})
    const move = TOOLS.find(({ name }) => name === 'harness_switch')!
    for (const args of [{}, { account: 2 }, { account: ' ', name: 'scout' }, { account: 'Work', name: 7 }, { account: 'Work', name: null }, { account: 'Work', name: '' }, { account: 'Work', name: '--json' },
      { account: 'Work', name: '--account=Other' }, { account: 'Work', name: 'scout', machine: 4 }, { account: 'Work', name: 'scout', machine: null }, { account: 'Work', name: '--help' }]) {
      expect((await run(move.argv(args, dir), here, mini)).code, JSON.stringify(args)).not.toBe(EXIT.ok)
    }
    expect([...here.asked, ...mini.asked]).not.toContain('accounts_switch')
    expect((await run(move.argv({ account: 'Work' }, dir), here, mini)).code).toBe(EXIT.ok)
    const accounts = TOOLS.find(({ name }) => name === 'harness_accounts')!
    for (const args of [{ next: 1 }, { next: null }, { next: 'grok' }, { for: 'scout' }, { next: 'claude', for: 3 }, { next: 'claude', for: null }, { machine: 5 }]) {
      expect((await run(accounts.argv(args, dir), here, mini)).code, JSON.stringify(args)).not.toBe(EXIT.ok)
    }
  })
})
