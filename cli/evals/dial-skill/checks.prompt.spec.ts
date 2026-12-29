/** What checks/prompt.ts takes for a difference and what it names each, on made-up requests, and the two runs it makes, with
 *  a stand-in for the door's start: no Codex runs here. All it makes is in a temp folder. */
import { existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DIAL_SKILL_NAMES } from '../../src/devices/dialSkill.js'
import type { Claim } from './checks/claim.js'
import { BASE, differences, parts, ROOT_LINES, run, STOCK_OFF, type Difference } from './checks/prompt.js'
import { AGENT_CONFIG, type Exit } from './lib/agents.js'
import { Refused, type Place, type Stub } from './lib/codex.js'
import { deniedPaths, timezone, words, type RunShape } from './lib/codexConfig.js'
import { homeFiles, type HomeFiles } from './lib/codexForeign.js'
import { dummyRefresh, type StubRequest } from './lib/codexStub.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  const start = async (_args: string[], _p: unknown, _stub: unknown, _root: string, _timeoutMs: number): Promise<unknown> => null
  return { PATH, start }
})

vi.mock('./lib/codex.js', async (original) => ({
  ...await original<typeof import('./lib/codex.js')>(),
  codexTools: () => '/opt/tools',
  runCut: (...asked: Parameters<typeof made.start>) => made.start(...asked),
}))

// The first start of the node a stage clones is a macOS wait of two seconds, and nothing here uses it.
vi.mock('node:child_process', async (original) => {
  const child = await original<typeof import('node:child_process')>()
  const execFileSync = (file: string, args: string[], options: object) => file.endsWith('/node/bin/node') ? '' : child.execFileSync(file, args, options)
  return { ...child, execFileSync, default: { ...child, execFileSync } }
})

// Nothing here is made where a real check makes its homes, whatever the code under test does.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const refused = (path: unknown): void => {
    if (String(path).startsWith('/private/var/tmp')) throw new Error(`would make ${String(path)}`)
  }
  const mkdtempSync = (prefix: string): string => {
    refused(prefix)
    return fs.mkdtempSync(prefix)
  }
  const mkdirSync = (path: string, options?: object): string | undefined => {
    refused(path)
    return fs.mkdirSync(path, options) as string | undefined
  }
  return { ...fs, mkdtempSync, mkdirSync, default: { ...fs, mkdtempSync, mkdirSync } }
})

process.env.PATH = made.PATH

type Json = Record<string, unknown>

interface Paths { repo: string; tmp: string; home: string }
const AT: Paths = { repo: '/run/repo', tmp: '/run/tmp', home: '/run/codex-home' }
const SWAP: [string, string][] = [[AT.repo, '<repo>'], [AT.tmp, '<tmp>'], [AT.home, '<home>'], ['2026-11-30', '<date>']]

const PERMITS = 'Filesystem sandboxing defines which files can be read or written. `sandbox_mode` is `workspace-write`: The sandbox permits reading files, and editing files in `cwd` and `writable_roots`. Editing files in other directories requires approval. Network access is restricted.'
const NEVER = 'Approval policy is currently never. Do not provide the `sandbox_permissions` for any reason, commands will be rejected.'
const DENIED = '## Denied filesystem reads\nThe active permission profile denies reading these paths/globs. Do not request escalation or additional permissions to read them; these denials are policy restrictions.'
const LINE = 'The person has a Harness dial.'

const text = (value: string): Json => ({ type: 'input_text', text: value })
const message = (role: string, ...texts: string[]): Json => ({ type: 'message', id: 'msg_01a22b2f-941e-72f1-9946-141df7cc8e11', role, content: texts.map(text) })
const fn = (name: string, description = `${name} does its work.`): Json => ({ type: 'function', name, description, parameters: { type: 'object', properties: {} } })
const section = (name: string): string => `### \`${name}\`\n${name} does its work.`
const EXEC = ['Runs JavaScript.\n- Nested tools are on `tools`.', section('apply_patch'), section('exec_command'), '## clock\nTools for time.', section('clock__curr_time')]

const agents = (): Json => ({
  type: 'namespace', name: 'collaboration', description: 'Sub-agents.',
  tools: ['followup_task', 'interrupt_agent', 'list_agents', 'send_message', 'spawn_agent', 'wait_agent'].map((name) => fn(name)),
})
const FUNCTIONS = ['wait', 'request_user_input', 'request_user_input_async', 'send_message_to_user_async']
/** 0.180.0 lists the subagents' models by a function of its own (core/src/tools/handlers/list_agent_models.rs:20). */
const STOCK_FUNCTIONS = [...FUNCTIONS, 'list_agent_models']
const tools = (exec: string[], functions: string[], ...more: Json[]): Json => ({
  type: 'additional_tools', id: 'at_01a22b2f-941e-72f1-9946-13f1fc749649', role: 'developer',
  tools: [
    {
      type: 'namespace', name: 'functions', description: '', tools: [
        { type: 'custom', name: 'exec', description: exec.join('\n\n'), format: { type: 'grammar' } },
        ...functions.map((name) => fn(name)),
      ],
    },
    { type: 'namespace', name: 'clock', description: 'Tools for time.', tools: [fn('sleep')] },
    ...more,
  ],
})

/** A run's own fields, ids and times: no two runs have the same. */
function fields(p: Paths, id: string): Json {
  const turn = { installation_id: id, session_id: id, sandbox: 'seatbelt', sandbox_mode: 'workspace-write', turn_started_at_unix_ms: Number.parseInt(id.slice(0, 6), 16), workspaces: { [p.repo]: { has_changes: false } } }
  return {
    model: 'gpt-6.2-sol', stream: true, reasoning: { effort: 'low', context: 'all_turns' }, prompt_cache_key: id,
    client_metadata: { session_id: id, 'x-codex-window-id': `${id}:0`, 'x-codex-turn-metadata': JSON.stringify(turn) },
  }
}

const skills = (p: Paths): string => `<skills_instructions>\n## Skills\n- \`r0\` = \`${p.home}/skills\`\n- dial: Rings the dial. (file: r0/dial/SKILL.md)\n- notes: How notes are written. (file: r0/notes/SKILL.md)\n</skills_instructions>`
const MODE = '<collaboration_mode># Collaboration Mode: Default\n\nUse `<collaboration_mode>...</collaboration_mode>` as given.\n</collaboration_mode>'
const agentsMd = (p: Paths): string => `# AGENTS.md instructions for ${p.repo}\n\n<INSTRUCTIONS>\nBe kind.\n</INSTRUCTIONS>`
const permissions = (...roots: string[]): string => `<permissions instructions>\n${PERMITS}\n${NEVER}\n The writable roots are ${roots.map((root) => `\`${root}\``).join(', ')}.\n</permissions instructions>`

const entry = (access: string, path: string): string => `<entry access="${access}">${path.startsWith(':') ? `<special>${path}</special>` : `<path>${path}</path>`}</entry>`
const entries = (p: Paths): string[] => [
  entry('read', ':root'), entry('write', p.repo), entry('write', ':slash_tmp'), entry('write', ':tmpdir'),
  ...['.git', '.agents', '.codex', '.aws'].map((name) => entry('read', `${p.repo}/${name}`)),
]
const filesystem = (roots: string[], all: string[]): string =>
  `<filesystem><workspace_roots>${roots.map((root) => `<root>${root}</root>`).join('')}</workspace_roots><permission_profile type="managed"><file_system type="restricted">${all.join('')}</file_system></permission_profile></filesystem>`
const CONTEXT = (p: Paths, date: string, zone: string): string =>
  `<environment_context>\n  <cwd>${p.repo}</cwd>\n  <shell>zsh</shell>\n  <current_date>${date}</current_date>\n  <timezone>${zone}</timezone>\n  ${filesystem([p.repo], entries(p))}\n</environment_context>`

const ZONE = 'Asia/Ho_Chi_Minh'
/** The eval's own words, from its own code. */
const given = (p: Paths): string => words({ repo: p.repo, tmp: p.tmp, now: new Date('2026-11-30T05:00:00Z'), timezone: ZONE } as RunShape)
const swapped = (value: string): string => SWAP.reduce((all, [from, to]) => all.replaceAll(from, to), value)
const WORDS = swapped(given(AT))

// What 0.180.0 gives gpt-6.3-astra of subagents on a stub, word for word: the model's role in its catalog
// (models-manager/models.json), put together with the runtime's words (prompts/src/multi_agent_instructions.rs:67 at
// rust-v0.180.0). That source gives what 0.172.0 gave gpt-6.2-sol, measured, word for word.
const ROLE = `<multi_agent_role>You are \`/root\`, the primary agent in a team of agents collaborating to fulfill the user's goals.

At the start of your turn, you are the active agent. Your final answer will be the response to the user
All agents in the team have access to the same set of tools.

All agents share the same workspace, filesystem, and tool state, meaning any changes will be immediately reflected in your local state.

With \`fork_turns="all"\` (the default), the child can see the parent’s conversation up to the fork. With \`"none"\`, it starts without that conversation. In either case, the child receives its own role and task.

You will receive messages in the commentary channel in the form:
\`\`\`
Message Type: MESSAGE | FINAL_ANSWER
Task name: <recipient>
Sender: <author>
Payload:
<payload text>
\`\`\`
They will be preceded by a header of the form \`assistant:<sender> to=/root\`
Note that collaboration tools cannot be called from inside \`functions.exec\`. Call \`spawn_agent\`, \`send_message\`, \`followup_task\`, \`wait_agent\`, \`interrupt_agent\`, and \`list_agents\` only as direct tool calls using the recipient shown in their tool definitions, such as \`to=functions.collaboration.spawn_agent\`, since they are intentionally absent from the \`functions.exec\` \`tools.*\` namespace. Available tools in \`functions.exec\` are explicitly described with a \`tools\` namespace in the developer message.

All agents share the same directory. In detail:
- All agents have access to the same container and filesystem as you.
- All agents use the same current working directory.
- As a result, edits made by one agent are immediately visible to all other agents.

When calling \`wait_agent\`, prefer longer waits (minutes) to avoid busy polling.

There are 4 available concurrency slots, meaning that up to 4 agents can be active at once, including you.

Full-history forks (\`fork_turns\` omitted or \`"all"\`) inherit the parent model and reasoning effort and do not accept overrides. Only set \`model\` or \`reasoning_effort\` when explicitly requested by the user, applicable \`AGENTS.md\` instructions, or skill instructions; when doing so, set \`fork_turns\` to \`"none"\`.</multi_agent_role>`
const SPAWN = '<multi_agent_mode>Any earlier instruction enabling proactive multi-agent delegation no longer applies. Do not spawn sub-agents unless the user or applicable AGENTS.md/skill instructions explicitly ask for sub-agents, delegation, or parallel agent work.</multi_agent_mode>'

function stockOf(p: Paths = AT, date = '2026-11-30', zone = ZONE, prompt = 'Do the task'): StubRequest {
  return {
    ...fields(p, '01a22b2f-93b5-7ad3-950c-5143bf461567'),
    input: [
      tools([...EXEC, '## image_gen\nTools for images.', section('image_gen__imagegen')], STOCK_FUNCTIONS, agents()),
      message('developer', 'You are Codex.'), message('developer', skills(p), permissions(...['/private/tmp', p.repo, p.tmp].sort()), MODE),
      message('developer', ROLE), message('developer', SPAWN), message('user', agentsMd(p), CONTEXT(p, date, zone)), message('developer', LINE), message('user', prompt),
    ],
  }
}

function evalOf(p: Paths = AT, own = given(p), prompt = 'Do the task'): StubRequest {
  return {
    ...fields(p, '5ffe8aa7-3f01-4f20-851e-97800a9a36a1'),
    input: [
      tools(EXEC, FUNCTIONS), message('developer', 'You are Codex.'), message('developer', own, skills(p), MODE), message('user', agentsMd(p)), message('developer', LINE),
      message('user', prompt),
    ],
  }
}

/** A request with each text that has `of` changed, or left out where the change gives null. */
function changed(request: StubRequest, of: string, how: (text: string) => string | null): StubRequest {
  const input = request.input.flatMap((item) => {
    if (!Array.isArray(item.content)) return [item]
    const content = (item.content as { text: string }[]).flatMap((part) => {
      const now = part.text.includes(of) ? how(part.text) : part.text
      return now === null ? [] : [{ ...part, text: now }]
    })
    return content.length === 0 ? [] : [{ ...item, content }]
  })
  return { ...request, input }
}

const without = (request: StubRequest, of: string): StubRequest => changed(request, of, () => null)
const replaced = (request: StubRequest, from: string, to: string): StubRequest => {
  const now = changed(request, from, (all) => all.replace(from, to))
  expect(now).not.toEqual(request)
  return now
}

type Tool = Json & { name?: string; type: string; description?: string; tools?: Tool[] }
/** A request with its list of tools changed. */
function retooled(request: StubRequest, how: (all: Tool[]) => Tool[]): StubRequest {
  const input = request.input.map((item) => item.type === 'additional_tools' ? { ...item, tools: how(structuredClone(item.tools) as Tool[]) } : item)
  return { ...request, input }
}

/** A request with the description of `functions.exec` changed. */
const reworded = (request: StubRequest, how: (exec: string) => string): StubRequest => retooled(request, (all) => {
  const exec = all[0]!.tools![0]!
  exec.description = how(exec.description!)
  return all
})

const added = (request: StubRequest, ...items: Json[]): StubRequest => ({ ...request, input: [...request.input, ...items] })
/** A request's parts, without which of its items each is in. */
const told = (request: StubRequest, swap = SWAP): { key: string; text: string }[] => parts(request, swap).map(({ key, text }) => ({ key, text }))
const key = (request: StubRequest): string[] => parts(request, SWAP).map((part) => part.key)
const of = (stock: StubRequest, evals: StubRequest, own = WORDS): Difference[] => differences(parts(stock, SWAP), parts(evals, SWAP), own)
const nulls = (all: Difference[]): Difference[] => all.filter((one) => one.class === null)
const classed = (all: Difference[], name: Difference['class']): Difference[] => all.filter((one) => one.class === name)

/** Every difference between the two as they are, which is all a stock request may have. */
const USUAL: Difference[] = [
  ...['tool:collaboration', ...['followup_task', 'interrupt_agent', 'list_agents', 'send_message', 'spawn_agent', 'wait_agent'].map((name) => `tool:collaboration.${name}`),
    'tool:functions.list_agent_models', 'developer:multi_agent_role', 'developer:multi_agent_mode'].map((name): Difference => ({ key: name, kind: 'removed', class: 'subagents' })),
  ...['tool:exec/## image_gen', 'tool:exec/image_gen__imagegen'].map((name): Difference => ({ key: name, kind: 'removed', class: 'feature off' })),
  ...[...Array.from({ length: 3 }, () => 'developer:permissions instructions'), ...['cwd', 'shell', 'current_date', 'timezone'].map((name) => `user:environment_context.${name}`)]
    .map((name): Difference => ({ key: name, kind: 'moved', class: 'words given back' })),
  ...ROOT_LINES.map(({ kind, text: line }): Difference => ({ key: `roots:${line}`, kind, class: 'writable roots' })),
]
const sorted = (all: Difference[]): string[] => all.map((one) => JSON.stringify([one.key, one.kind, one.class])).sort()

describe('parts', () => {
  it('splits every field, every tool and nested tool, and every text by its tag', () => {
    expect(key(stockOf())).toEqual([
      'field:model', 'field:stream', 'field:reasoning', 'field:prompt_cache_key',
      'field:client_metadata.session_id', 'field:client_metadata.x-codex-window-id',
      ...['installation_id', 'session_id', 'sandbox', 'sandbox_mode', 'turn_started_at_unix_ms', 'workspaces'].map((name) => `field:client_metadata.x-codex-turn-metadata.${name}`),
      'item:additional_tools', 'tool:functions', 'tool:functions.exec', 'tool:exec/apply_patch', 'tool:exec/exec_command', 'tool:exec/## clock', 'tool:exec/clock__curr_time',
      'tool:exec/## image_gen', 'tool:exec/image_gen__imagegen',
      ...STOCK_FUNCTIONS.map((name) => `tool:functions.${name}`),
      'tool:clock', 'tool:clock.sleep', 'tool:collaboration',
      ...['followup_task', 'interrupt_agent', 'list_agents', 'send_message', 'spawn_agent', 'wait_agent'].map((name) => `tool:collaboration.${name}`),
      'developer:text', 'developer:skills_instructions', ...Array.from({ length: 3 }, () => 'developer:permissions instructions'),
      'roots:0', 'roots:1', 'roots:2', 'developer:collaboration_mode', 'developer:multi_agent_role', 'developer:multi_agent_mode', 'user:AGENTS.md',
      ...['cwd', 'shell', 'current_date', 'timezone'].map((name) => `user:environment_context.${name}`),
      ...Array.from({ length: 11 }, (_, i) => `roots:${i + 3}`), 'developer:text', 'user:text',
    ])
  })

  it('gives each root a line: the sentence one a root, the filesystem one an element', () => {
    expect(parts(stockOf(), SWAP).filter((part) => part.key.startsWith('roots:')).map((part) => part.text)).toEqual([
      '`/private/tmp`', '`<repo>`', '`<tmp>`', '<root><repo></root>', '<permission_profile type="managed">', '<file_system type="restricted">',
      '<entry access="read"><special>:root</special></entry>', '<entry access="write"><path><repo></path></entry>',
      '<entry access="write"><special>:slash_tmp</special></entry>', '<entry access="write"><special>:tmpdir</special></entry>',
      ...['.git', '.agents', '.codex', '.aws'].map((name) => `<entry access="read"><path><repo>/${name}</path></entry>`),
    ])
  })

  it('splits the words given back as it splits what they are from', () => {
    const found = told(evalOf()).filter((part) => !/^(field|tool|item):/.test(part.key))
    expect(found.slice(1, 10)).toEqual([
      { key: 'developer:text', text: PERMITS }, { key: 'developer:text', text: NEVER }, { key: 'developer:text', text: ' The writable roots are <roots>.' },
      { key: 'roots:0', text: '`<repo>`' }, { key: 'roots:1', text: '`<tmp>`' },
      { key: 'developer:text/environment_context.cwd', text: '<cwd><repo></cwd>' }, { key: 'developer:text/environment_context.shell', text: '<shell>zsh</shell>' },
      { key: 'developer:text/environment_context.current_date', text: '<current_date><date></current_date>' },
      { key: 'developer:text/environment_context.timezone', text: `<timezone>${ZONE}</timezone>` },
    ])
  })

  it('swaps what it is given, a longer path before the one it begins with, and nothing else of a text', () => {
    const one = (value: string, swap: [string, string][]): string => parts({ input: [message('user', value)] }, swap)[0]!.text
    expect(one('/run/repo /run/repo2 /run', [['/run', '<root>'], ['/run/repo', '<repo>']])).toBe('<repo> <repo>2 <root>')
    expect(one('01a22b2f-941e-72f1-9946-141df7cc8e11 1796020868063', SWAP)).toBe('01a22b2f-941e-72f1-9946-141df7cc8e11 1796020868063')
  })

  it('swaps the ids and the start of a run for fixed words, in what is a run\'s own alone', () => {
    const fieldsOf = (request: StubRequest) => Object.fromEntries(parts(request, SWAP).filter((part) => part.key.startsWith('field:')).map((part) => [part.key, part.text]))
    expect(fieldsOf(stockOf())).toEqual(fieldsOf(evalOf()))
    expect(fieldsOf(stockOf())).toMatchObject({
      'field:prompt_cache_key': '"<id>"', 'field:client_metadata.x-codex-window-id': '"<id>:0"',
      'field:client_metadata.x-codex-turn-metadata.installation_id': '"<id>"', 'field:client_metadata.x-codex-turn-metadata.turn_started_at_unix_ms': '<time>',
      'field:client_metadata.x-codex-turn-metadata.workspaces': '{"<repo>":{"has_changes":false}}',
    })
    const id = '01a22b2f-941e-72f1-9946-141df7cc8e11'
    expect(fieldsOf({ model: id, input: [] })).toEqual({ 'field:model': `"${id}"` })
  })

  it('leaves out nothing it does not know: a field, an item, a content, a text that is no text', () => {
    const all = told({
      input: [
        { type: 'message', role: 'user', content: 'plain', phase: 'final' }, { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:x' }] },
        { type: 'message', role: 'user', content: [{ ...text('x'), annotations: [1] }] }, { type: 'message', role: 'user', content: [] }, { type: 'reasoning', id: 'r1', summary: [] },
        message('user', '<empty></empty>'), message('developer', '<environment_context>\n  <cwd>/x\n</environment_context>'), message('user', ' <shell>zsh</shell>'),
        message('developer', '<environment_context>\n  words\n  <network/>\n</environment_context>'), message('developer', '<environment_context></environment_context>'),
      ],
      client_metadata: { 'x-codex-turn-metadata': 'torn {' }, tools: [fn('shell')], text: { b: 1, a: 2 },
    })
    expect(all).toEqual([
      { key: 'field:text', text: '{"a":2,"b":1}' }, { key: 'field:client_metadata.x-codex-turn-metadata', text: '"torn {"' },
      { key: 'tool:shell', text: expect.stringContaining('shell does its work.') },
      { key: 'user:message.phase', text: '"final"' }, { key: 'user:text', text: 'plain' }, { key: 'user:input_image', text: '{"image_url":"data:x","type":"input_image"}' },
      { key: 'user:text', text: 'x' }, { key: 'user:input_text.annotations', text: '[1]' }, { key: 'user:message', text: '' }, { key: 'item:reasoning', text: '{"summary":[],"type":"reasoning"}' },
      { key: 'user:empty', text: '' }, { key: 'developer:environment_context', text: '\n  <cwd>/x\n' }, { key: 'user:text', text: ' <shell>zsh</shell>' },
      { key: 'developer:environment_context', text: '\n  words\n  <network/>\n' }, { key: 'developer:environment_context', text: '' },
    ])
  })

  it('gives a line to each element of the filesystem, one it does not know too', () => {
    const roots = (value: string): string[] => parts({ input: [message('user', `<environment_context>\n  ${value}\n</environment_context>`)] }, SWAP)
      .filter((part) => part.key.startsWith('roots:')).map((part) => part.text)
    expect(roots('<filesystem><entry access="deny" escalatable="false"><path>/x</path></entry><more a="1"><b>c</b></more><list></list></filesystem>'))
      .toEqual(['<entry access="deny" escalatable="false"><path>/x</path></entry>', '<more a="1">', '<b>c</b>', '<list></list>'])
    // What is around a root says what it is: that the repo is denied is no word of a root.
    expect(roots('<filesystem><denied_roots><root>/x</root></denied_roots></filesystem>')).toEqual(['<denied_roots>', '<root>/x</root>'])
    expect(roots('<filesystem><workspace_roots><root>/x</root></workspace_roots></filesystem>')).toEqual(['<root>/x</root>'])
    expect(roots('<filesystem>words<root>/x</root></filesystem>')).toEqual(['<filesystem>words<root>/x</root></filesystem>'])
    expect(roots('<filesystem></filesystem>')).toEqual(['<filesystem></filesystem>'])
  })

  it('reads one root as it reads several, and takes no other sentence for it', () => {
    const at = (line: string) => told({ input: [message('developer', `<permissions instructions>\n${line}\n</permissions instructions>`)] })
    expect(at(' The writable root is `/x`.')).toEqual([{ key: 'developer:permissions instructions', text: ' The writable root is <roots>.' }, { key: 'roots:0', text: '`/x`' }])
    for (const line of [' The writable roots are `/x`, /tmp.', 'So: The writable roots are `/x`.', ' The writable roots are `/x`. And more.']) {
      expect(at(line)).toEqual([{ key: 'developer:permissions instructions', text: line }])
    }
  })

  it('a text with no roots in it is one part, however many lines it has', () => {
    expect(told({ input: [message('developer', 'One.\nTwo.')] })).toEqual([{ key: 'developer:text', text: 'One.\nTwo.' }])
  })

  it.each(['\n  <cwd>/x</cwd>\n  words\n', '\n  <cwd>/x</cwd>\n  <shell>zsh\n'])('loses nothing that stands after an element: %j', (inside) => {
    expect(told({ input: [message('user', `<environment_context>${inside}</environment_context>`)] })).toEqual([{ key: 'user:environment_context', text: inside }])
  })

  it('keeps what exec says first the same when it has no nested tool', () => {
    const said = (request: StubRequest) => parts(request, SWAP).find((part) => part.key === 'tool:functions.exec')!.text
    expect(said(reworded(evalOf(), (exec) => exec.slice(0, exec.indexOf('\n\n### '))))).toBe(said(evalOf()))
  })

  it('says which item of the request each part is in, and that a field is in none', () => {
    const at = parts({ model: 'm', tools: [fn('shell')], input: [tools(EXEC, FUNCTIONS), message('developer', 'One.', given(AT)), message('user', 'Two.')] }, SWAP)
    for (const { key: name, item } of at) {
      const is = /^field:|^tool:shell$/.test(name) ? -1 : /^(tool|item):/.test(name) ? 0 : name.startsWith('user:text') ? 2 : 1
      expect(item, name).toBe(is)
    }
  })

  it('keeps a section of exec the same when the one after it is gone', () => {
    const section = (request: StubRequest, name: string) => parts(request, SWAP).find((part) => part.key === `tool:exec/${name}`)?.text
    const shorter = reworded(evalOf(), (exec) => exec.slice(0, exec.indexOf('\n\n## clock')))
    expect(section(shorter, 'clock__curr_time')).toBeUndefined()
    expect(section(shorter, 'exec_command')).toBe(section(evalOf(), 'exec_command'))
  })
})

describe('ROOT_LINES', () => {
  it('is the list, word for word', () => {
    expect(ROOT_LINES.map(({ kind, text: line }) => `${kind} ${line}`)).toEqual([
      'removed `/private/tmp`', 'removed <root><repo></root>', 'removed <permission_profile type="managed">', 'removed <file_system type="restricted">',
      'removed <entry access="read"><special>:root</special></entry>', 'removed <entry access="write"><path><repo></path></entry>',
      'removed <entry access="write"><special>:slash_tmp</special></entry>', 'removed <entry access="write"><special>:tmpdir</special></entry>',
      ...['.git', '.agents', '.codex', '.aws'].map((name) => `removed <entry access="read"><path><repo>/${name}</path></entry>`),
    ])
  })
})

describe('differences', () => {
  it('finds each the stock request has and the eval\'s has not, names its class, and finds no more', () => {
    expect(sorted(of(stockOf(), evalOf()))).toEqual(sorted(USUAL))
    expect(nulls(USUAL)).toEqual([])
  })

  it('two equal requests have none but the missing root lines', () => {
    for (const request of [stockOf(), evalOf()]) {
      expect(of(request, structuredClone(request))).toEqual(ROOT_LINES.map(({ kind, text: line }) => ({ key: `roots:${line}`, kind, class: null })))
    }
  })

  /** Each way to differ, and what is found beside the usual. `less`: what is then not found of the usual. */
  const WAYS: [string, (request: StubRequest) => StubRequest, Difference[], string[]?][] = [
    ['a field changed', (r) => ({ ...r, reasoning: { effort: 'high', context: 'all_turns' } }), [{ key: 'field:reasoning', kind: 'changed', class: null }]],
    ['a field added', (r) => ({ ...r, service_tier: 'priority' }), [{ key: 'field:service_tier', kind: 'added', class: null }]],
    ['a field left out', ({ stream: _, ...r }) => r as StubRequest, [{ key: 'field:stream', kind: 'removed', class: null }]],
    ['what Codex says of its turn', (r) => ({ ...r, client_metadata: { ...r.client_metadata as Json, 'x-codex-turn-metadata': (r.client_metadata as Record<string, string>)['x-codex-turn-metadata']!.replace('"workspace-write"', '"read-only"') } }),
      [{ key: 'field:client_metadata.x-codex-turn-metadata.sandbox_mode', kind: 'changed', class: null }]],
    ['a tool added', (r) => retooled(r, (all) => [...all, fn('shell') as Tool]), [{ key: 'tool:shell', kind: 'added', class: null }]],
    ['a tool of a namespace left out', (r) => retooled(r, ([first, ...all]) => [{ ...first!, tools: first!.tools!.filter(({ name }) => name !== 'wait') }, ...all]),
      [{ key: 'tool:functions.wait', kind: 'removed', class: null }]],
    ['what a namespace says of itself', (r) => retooled(r, ([first, clock]) => [first!, { ...clock!, description: 'Time.' }]), [{ key: 'tool:clock', kind: 'changed', class: null }]],
    ['a nested tool added', (r) => reworded(r, (exec) => `${exec}\n\n### \`shell\`\nRuns.`), [{ key: 'tool:exec/shell', kind: 'added', class: null }]],
    ['a nested tool left out', (r) => reworded(r, (exec) => exec.replace(`${section('apply_patch')}\n\n`, '')), [{ key: 'tool:exec/apply_patch', kind: 'removed', class: null }]],
    ['a nested tool changed', (r) => reworded(r, (exec) => exec.replace('apply_patch does', 'apply_patch did')), [{ key: 'tool:exec/apply_patch', kind: 'changed', class: null }]],
    ['what exec says before its nested tools', (r) => reworded(r, (exec) => exec.replace('JavaScript', 'scripts')), [{ key: 'tool:functions.exec', kind: 'changed', class: null }]],
    ['a space at the end of what exec says first', (r) => reworded(r, (exec) => exec.replace('\n\n### `apply', ' \n\n### `apply')), [{ key: 'tool:functions.exec', kind: 'changed', class: null }]],
    ['a blank line more before a nested tool', (r) => reworded(r, (exec) => exec.replace('\n\n### `exec_command', '\n\n\n### `exec_command')), [{ key: 'tool:exec/apply_patch', kind: 'changed', class: null }]],
    ['a blank line less before one', (r) => reworded(r, (exec) => exec.replace('\n\n### `exec_command', '\n### `exec_command')), [{ key: 'tool:exec/apply_patch', kind: 'changed', class: null }]],
    ['a space at the end of a nested tool', (r) => reworded(r, (exec) => exec.replace('\n\n## clock', ' \n\n## clock')), [{ key: 'tool:exec/exec_command', kind: 'changed', class: null }]],
    ['a space at the end of all of it', (r) => reworded(r, (exec) => `${exec} `), [{ key: 'tool:exec/clock__curr_time', kind: 'changed', class: null }]],
    ['a blank line at the end of all of it', (r) => reworded(r, (exec) => `${exec}\n\n`), [{ key: 'tool:exec/clock__curr_time', kind: 'changed', class: null }]],
    ['what exec takes', (r) => retooled(r, ([first, ...all]) => [{ ...first!, tools: first!.tools!.map((tool) => tool.name === 'exec' ? { ...tool, format: { type: 'text' } } : tool) }, ...all]),
      [{ key: 'tool:functions.exec', kind: 'changed', class: null }]],
    ['what a tool takes', (r) => retooled(r, ([first, ...all]) => [{ ...first!, tools: first!.tools!.map((tool) => tool.name === 'wait' ? { ...tool, parameters: { type: 'object', properties: { ms: {} } } } : tool) }, ...all]),
      [{ key: 'tool:functions.wait', kind: 'changed', class: null }]],
    ['how strictly a tool takes it', (r) => retooled(r, ([first, ...all]) => [{ ...first!, tools: first!.tools!.map((tool) => tool.name === 'wait' ? { ...tool, strict: true } : tool) }, ...all]),
      [{ key: 'tool:functions.wait', kind: 'changed', class: null }]],
    // Which message a text is in, and which other texts are in it.
    ['a message in two', (r) => ({ ...r, input: r.input.flatMap((item) => Array.isArray(item.content) && item.content.length === 3
      ? [{ ...item, content: item.content.slice(0, 2) }, { ...item, content: item.content.slice(2) }] : [item]) }), [{ key: 'developer:collaboration_mode', kind: 'split', class: null }]],
    ['two messages in one', (r) => ({ ...r, input: r.input.flatMap((item, i) => i === 1 ? [] : i === 2 ? [{ ...item, content: [...r.input[1]!.content as Json[], ...item.content as Json[]] }] : [item]) }),
      [{ key: 'developer:skills_instructions', kind: 'joined', class: null }]],
    ['a list of tools in two', (r) => ({ ...r, input: r.input.flatMap((item) => item.type === 'additional_tools'
      ? [{ ...item, tools: (item.tools as Tool[]).slice(0, 1) }, { ...item, tools: (item.tools as Tool[]).slice(1) }] : [item]) }),
      [{ key: 'item:additional_tools', kind: 'added', class: null }, { key: 'tool:clock', kind: 'split', class: null }]],
    ['a list of tools that is no item', (r) => ({ ...r, tools: r.input[0]!.tools as Tool[], input: r.input.slice(1) }),
      [{ key: 'item:additional_tools', kind: 'removed', class: null }]],
    ['the deny list, which the model is not told', (r) => added(r, message('developer', `<permissions instructions>\n${DENIED}\n- path \`/opt/x\`\n</permissions instructions>`)),
      [...DENIED.split('\n'), '-'].map(() => ({ key: 'developer:permissions instructions', kind: 'added', class: null }))],
    ['the deny list in another\'s words', (r) => added(r, message('user', `<permissions instructions>\n${DENIED}\n- path \`/opt/x\`\n</permissions instructions>`)),
      [...DENIED.split('\n'), '-'].map(() => ({ key: 'user:permissions instructions', kind: 'added', class: null }))],
    ['the order of two tools', (r) => retooled(r, ([first, clock]) => [clock!, first!]), [{ key: 'tool:clock', kind: 'moved', class: null }, { key: 'tool:clock.sleep', kind: 'moved', class: null }]],
    ['who the tools are from', (r) => ({ ...r, input: r.input.map((item) => item.type === 'additional_tools' ? { ...item, role: 'user' } : item) }), [{ key: 'item:additional_tools', kind: 'changed', class: null }]],
    ['a skill left out', (r) => replaced(r, '- notes: How notes are written. (file: r0/notes/SKILL.md)\n', ''), [{ key: 'developer:skills_instructions', kind: 'changed', class: null }]],
    ['a tagged text added', (r) => added(r, message('developer', '<git_attribution>\nAdd a trailer.\n</git_attribution>')), [{ key: 'developer:git_attribution', kind: 'added', class: null }]],
    ['a text added', (r) => added(r, message('user', 'One more.')), [{ key: 'user:text', kind: 'added', class: null }]],
    ['a sentence in a text', (r) => replaced(r, 'You are Codex.', 'You are Codex. You are measured.'), [{ key: 'developer:text', kind: 'changed', class: null }]],
    ['a sentence after the words given back', (r) => replaced(r, '</environment_context>', '</environment_context>\nYou are measured.'), [{ key: 'developer:text', kind: 'added', class: null }]],
    ['a text left out', (r) => without(r, LINE), [{ key: 'developer:text', kind: 'removed', class: null }]],
    ['the prompt', (r) => replaced(r, 'Do the task', 'Do the Task'), [{ key: 'user:text', kind: 'changed', class: null }]],
    ['another role', (r) => ({ ...r, input: r.input.map((item) => JSON.stringify(item).includes(LINE) ? { ...item, role: 'user' } : item) }), [{ key: 'developer:text', kind: 'moved', class: null }]],
    ['the order of two texts', (r) => ({ ...r, input: r.input.map((item) => Array.isArray(item.content) && item.content.length === 3 ? { ...item, content: [item.content[0], item.content[2], item.content[1]] } : item) }),
      [{ key: 'developer:collaboration_mode', kind: 'moved', class: null }]],
    ['a text of another kind', (r) => ({ ...r, input: [...r.input, { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:x' }] }] }), [{ key: 'user:input_image', kind: 'added', class: null }]],
    ['a word of the words given back', (r) => replaced(r, 'Network access is restricted.', 'Network access is enabled.'),
      [{ key: 'developer:permissions instructions', kind: 'removed', class: null }, { key: 'developer:text', kind: 'added', class: null }], ['developer:permissions instructions']],
    ['a line of the words given back left out', (r) => replaced(r, `${NEVER}\n`, ''), [{ key: 'developer:permissions instructions', kind: 'removed', class: null }], ['developer:permissions instructions']],
    ['the words given back twice', (r) => replaced(r, NEVER, `${NEVER}\n${NEVER}`), [{ key: 'developer:text', kind: 'added', class: null }]],
    ['another zone in the words given back', (r) => replaced(r, 'Asia/Ho_Chi_Minh', 'Asia/Saigon'),
      [{ key: 'user:environment_context.timezone', kind: 'removed', class: null }, { key: 'developer:text/environment_context.timezone', kind: 'added', class: null }], ['user:environment_context.timezone']],
  ]

  it.each(WAYS)('an extra difference of any kind is caught, and is of no class: %s', (_, how, extra, less = []) => {
    const usual = [...USUAL]
    for (const gone of less) usual.splice(usual.findIndex((one) => one.key === gone), 1)
    expect(sorted(of(stockOf(), how(evalOf())))).toEqual(sorted([...usual, ...extra]))
  })

  it('the order of the fields is none', () => {
    const { model, ...rest } = evalOf()
    expect(sorted(of(stockOf(), { ...rest, model }))).toEqual(sorted(USUAL))
  })

  it('the eval\'s own text a run has more of is added, and one it has instead is changed', () => {
    const twice = added(evalOf(), message('developer', LINE))
    expect(nulls(of(stockOf(), twice))).toEqual([{ key: 'developer:text', kind: 'added', class: null }])
    expect(nulls(of(added(stockOf(), message('developer', LINE)), evalOf()))).toEqual([{ key: 'developer:text', kind: 'removed', class: null }])
  })

  it.each(['request_user_input_async', 'send_message_to_user_async', 'sleep'])('an async tool missing or changed is red: %s', (name) => {
    const at = name === 'sleep' ? 'tool:clock.sleep' : `tool:functions.${name}`
    const each = (how: (tool: Tool) => Tool[]) => retooled(evalOf(), (all) => all.map((space) => ({ ...space, tools: space.tools!.flatMap((tool) => tool.name === name ? how(tool) : [tool]) })))
    expect(nulls(of(stockOf(), each(() => [])))).toEqual([{ key: at, kind: 'removed', class: null }])
    expect(nulls(of(stockOf(), each((tool) => [{ ...tool, description: `${tool.description} ` }])))).toEqual([{ key: at, kind: 'changed', class: null }])
  })

  describe('subagents', () => {
    it('are the tools and the two texts of theirs, gone', () => {
      expect(classed(of(stockOf(), evalOf()), 'subagents').map((one) => one.key)).toEqual(expect.arrayContaining(['tool:collaboration.spawn_agent', 'developer:multi_agent_mode']))
    })

    it('just outside: one changed, one that only the eval\'s has, one of another name, the same text from another role', () => {
      const both = (how: (name: string) => Tool) => retooled(evalOf(), (all) => [...all, { ...agents() as Tool, tools: (agents() as Tool).tools!.map((tool) => tool.name === 'spawn_agent' ? how('spawn_agent') : tool) }])
      expect(nulls(of(stockOf(), both((name) => fn(name, 'Other.') as Tool)))).toEqual([{ key: 'tool:collaboration.spawn_agent', kind: 'changed', class: null }])
      expect(nulls(of(retooled(stockOf(), (all) => all.filter(({ name }) => name !== 'collaboration')), retooled(evalOf(), (all) => [...all, agents() as Tool]))).map((one) => one.kind))
        .toEqual(Array.from({ length: 7 }, () => 'added'))
      expect(nulls(of(retooled(stockOf(), (all) => [...all, { ...agents() as Tool, name: 'collaboration', tools: [fn('steer_agent') as Tool] }]), evalOf())).map((one) => one.key))
        .toContain('tool:collaboration.steer_agent')
      expect(nulls(of(added(stockOf(), message('user', SPAWN)), evalOf()))).toEqual([{ key: 'user:multi_agent_mode', kind: 'removed', class: null }])
      expect(nulls(of(stockOf(), added(evalOf(), message('developer', SPAWN.replace('not', 'now')))))).toEqual([{ key: 'developer:multi_agent_mode', kind: 'changed', class: null }])
    })

    it.each([['multi_agent_role', ROLE], ['multi_agent_mode', SPAWN]])('just outside: another text in <%s>, which is gone with the tag', (tag, own) => {
      const others = [own.replace('agents', 'others'), own.replace('>', '> '), own.replace('</', '\n</'), `<${tag}>Be brief.</${tag}>`, `<${tag}></${tag}>`]
      for (const other of others) expect(nulls(of(changed(stockOf(), own, () => other), evalOf())), other).toEqual([{ key: `developer:${tag}`, kind: 'removed', class: null }])
    })
  })

  it('what no stock request was seen with is of no class: a search of the web, as a tool and nested', () => {
    const searching = retooled(reworded(stockOf(), (exec) => `${exec}\n\n## web\nTools for the web.\n\n${section('web__run')}`), (all) => [...all, { type: 'web_search' }])
    expect(nulls(of(searching, evalOf())).map(({ key: name, kind }) => `${kind} ${name}`).sort()).toEqual(['removed tool:exec/## web', 'removed tool:exec/web__run', 'removed tool:web_search'])
  })

  describe('a feature off', () => {
    it('is the tool for images, gone', () => {
      expect(classed(of(stockOf(), evalOf()), 'feature off').map((one) => one.key).sort()).toEqual(['tool:exec/## image_gen', 'tool:exec/image_gen__imagegen'])
    })

    it('just outside: one the eval\'s has and the stock has not, one changed, a nested tool of another feature', () => {
      const drawing = reworded(evalOf(), (exec) => `${exec}\n\n${section('image_gen__imagegen')}`)
      expect(nulls(of(stockOf(), reworded(drawing, (exec) => exec.replace('imagegen does', 'imagegen did'))))).toEqual([{ key: 'tool:exec/image_gen__imagegen', kind: 'changed', class: null }])
      const none = reworded(stockOf(), (exec) => exec.replace(`\n\n${section('image_gen__imagegen')}`, ''))
      expect(nulls(of(none, drawing))).toEqual([{ key: 'tool:exec/image_gen__imagegen', kind: 'added', class: null }])
      expect(nulls(of(reworded(stockOf(), (exec) => `${exec}\n\n${section('browser__open')}`), evalOf()))).toEqual([{ key: 'tool:exec/browser__open', kind: 'removed', class: null }])
    })
  })

  it('a denied entry of the filesystem is a root line that is not expected', () => {
    const denied = '<entry access="deny" escalatable="false"><path>/opt/x</path></entry>'
    const evals = replaced(evalOf(), '</environment_context>', `  <filesystem>${denied}</filesystem>\n</environment_context>`)
    expect(nulls(of(stockOf(), evals))).toEqual([{ key: `roots:${denied}`, kind: 'added', class: null }])
  })

  describe('the words given back', () => {
    it('is each text of the two blocks that Codex leaves out, whatever its role or place in the eval\'s request', () => {
      expect(classed(of(stockOf(), evalOf()), 'words given back')).toHaveLength(7)
      const last = added(without(evalOf(), PERMITS), message('user', given(AT)))
      expect(sorted(of(stockOf(), last))).toEqual(sorted(USUAL))
    })

    it('just outside: what the request has and the words have not, and the other way round', () => {
      expect(nulls(of(stockOf(), evalOf(), WORDS.replace('zsh', 'bash')))).toEqual([{ key: 'user:environment_context.shell', kind: 'moved', class: null }])
      expect(nulls(of(stockOf(), evalOf(), WORDS.replace(NEVER, '')))).toEqual([{ key: 'developer:permissions instructions', kind: 'moved', class: null }])
      // Part of a line is no line.
      expect(nulls(of(stockOf(), evalOf(), WORDS.replace('  <shell>', '  so <shell>')))).toEqual([{ key: 'user:environment_context.shell', kind: 'moved', class: null }])
      expect(nulls(of(stockOf(), without(evalOf(), PERMITS))).filter(({ kind }) => kind === 'removed').map((one) => one.key)).toEqual(
        expect.arrayContaining(['developer:permissions instructions', 'user:environment_context.cwd']))
    })

    it('just outside: a text of another block, though the words hold it', () => {
      const stock = added(stockOf(), message('developer', '<notice>Be brief.</notice>'))
      const evals = added(evalOf(), message('user', 'Be brief.'))
      expect(nulls(of(stock, evals, `${WORDS}\nBe brief.`))).toEqual([{ key: 'developer:notice', kind: 'moved', class: null }])
    })
  })

  describe('the writable roots', () => {
    const roots = (all: Difference[]): Difference[] => all.filter((one) => one.key.startsWith('roots:') && one.class === null)

    it('each expected line is named by itself', () => {
      expect(classed(of(stockOf(), evalOf()), 'writable roots')).toEqual(ROOT_LINES.map(({ kind, text: line }) => ({ key: `roots:${line}`, kind, class: 'writable roots' })))
    })

    it.each(['/run/tmp2', '/run/var', '/private/tmp/x', '/private/var/tmp'])('an unexpected root is red, on either side: %s', (root) => {
      const line = swapped(`\`${root}\``)
      expect(roots(of(stockOf(), replaced(evalOf(), 'roots are `', `roots are \`${root}\`, \``)))).toEqual([{ key: `roots:${line}`, kind: 'added', class: null }])
      expect(roots(of(replaced(stockOf(), 'roots are `', `roots are \`${root}\`, \``), evalOf()))).toEqual([{ key: `roots:${line}`, kind: 'removed', class: null }])
    })

    it.each([entry('write', ':tmpdir2'), entry('write', '/private/tmp'), '<root>/run/var</root>', '<file_system type="open">', entry('write', ':slash_tmp'), '<special>:tmpdir</special>'])('an unexpected element is red: %s', (line) => {
      const stock = replaced(stockOf(), '<entry access="read"><special>:root', `${line}${line.startsWith('<file_system') ? '<a></a></file_system>' : ''}<entry access="read"><special>:root`)
      expect(roots(of(stock, evalOf()))).toEqual([line, ...line.startsWith('<file_system') ? ['<a></a>'] : []].map((one) => ({ key: `roots:${one}`, kind: 'removed', class: null })))
    })

    it('/tmp said writable in the words given back is red', () => {
      // Then it is in both, and the line that is expected to be gone is not.
      expect(roots(of(stockOf(), replaced(evalOf(), 'roots are `', 'roots are `/private/tmp`, `')))).toEqual([{ key: 'roots:`/private/tmp`', kind: 'removed', class: null }])
      expect(roots(of(stockOf(), replaced(evalOf(), 'roots are `', 'roots are `/tmp`, `')))).toEqual([{ key: 'roots:`/tmp`', kind: 'added', class: null }])
    })

    it.each(ROOT_LINES.map(({ text: line }, i) => [line, i] as const))('an expected root line missing is red: %s', (line, i) => {
      const raw = line.replaceAll('<repo>', AT.repo)
      const gone = i === 0 ? ['`/private/tmp`, ', ''] : /^<(permission_profile|file_system) /.test(raw) ? [raw, raw.replace(/ .*/, '>')] : [raw, '']
      // What held the one root there was is then an element with nothing in it, and one whose word is gone is another: each is a line.
      const more = line.startsWith('<root>') ? ['<workspace_roots></workspace_roots>'] : gone[1]!.startsWith('<') ? [gone[1]!] : []
      expect(sorted(roots(of(replaced(stockOf(), gone[0]!, gone[1]!), evalOf())))).toEqual(sorted([line, ...more].map((one) => ({ key: `roots:${one}`, kind: 'removed', class: null }))))
    })

    it('two roots in another order are a difference', () => {
      const other = replaced(evalOf(), '`/run/repo`, `/run/tmp`', '`/run/tmp`, `/run/repo`')
      expect(sorted(of(stockOf(), other))).toEqual(sorted([...USUAL, { key: 'roots:`<tmp>`', kind: 'moved', class: null }]))
    })

    it('a line the stock request has twice and the eval\'s once is one too many', () => {
      expect(roots(of(replaced(stockOf(), 'roots are `', 'roots are `/run/repo`, `'), evalOf()))).toEqual([{ key: 'roots:`<repo>`', kind: 'removed', class: null }])
    })

    it('an expected line that is there the other way round is not the expected one', () => {
      const [stock, evals] = [replaced(stockOf(), '`/private/tmp`, ', ''), replaced(evalOf(), 'roots are `', 'roots are `/private/tmp`, `')]
      expect(roots(of(stock, evals)).map(({ kind }) => kind)).toEqual(['added', 'removed'])
    })

    it('an expected line the stock request has twice is expected once', () => {
      const line = entry('write', ':tmpdir')
      expect(roots(of(replaced(stockOf(), line, line + line), evalOf()))).toEqual([{ key: `roots:${line}`, kind: 'removed', class: null }])
    })

    it.each(ROOT_LINES.map(({ text: line }) => line))('a root line changed by one letter is both: %s', (line) => {
      const raw = line.replaceAll('<repo>', AT.repo)
      const other = raw.includes('"') ? raw.replace(/([a-z])"/, '$1x"') : raw.replace(/([a-z])(`|<\/)/, '$1x$2')
      const stock = replaced(stockOf(), raw, other)
      expect(sorted(roots(of(stock, evalOf())))).toEqual(sorted([{ key: `roots:${line}`, kind: 'removed', class: null }, { key: `roots:${swapped(other)}`, kind: 'removed', class: null }]))
    })
  })
})

// The two runs.

interface Start {
  side: 'stock' | 'eval'
  args: string[]
  p: Place
  stub: Stub
  root: string
  timeoutMs: number
  config: Json
  staged: HomeFiles
  sessions: string
  login: string
  loginFile: string
  files: string[]
  during: number
}

type Claims = Record<string, Claim>

const DIFFERS = "the eval's request differs from a stock one in the allowed classes alone"
const NAMES = "the eval's requests name neither the record, the origin, a denied path nor the account's home"
const SAME = 'both async tools and clock.sleep are in both requests, word for word'
const SETTINGS = 'both sides ask settings/user, and a text it adds is a difference'
const ANSWERS = 'what exec answers the async tools with nobody there'

describe('run', () => {
  let dir: string
  let base: string
  let lines: string[]
  let starts: Start[]
  let running: number
  let answered: number[]
  let body: (side: Start['side'], request: StubRequest, p: Place) => StubRequest
  let reply: (call: string) => unknown
  let settings: (side: Start['side']) => boolean
  let exit: (side: Start['side']) => Exit
  let before: (side: Start['side']) => void

  const ended = (code: number): Exit => ({ code, signal: null, stdout: '', stderr: 'said at its end\n', timedOut: false })

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'prompt-')))
    base = dir
    lines = []
    starts = []
    running = 0
    answered = []
    body = (_, request) => request
    reply = (call) => ({ send_message_to_user_async: '{"accepted":true}', request_user_input_async: '{"accepted":true}', request_user_input: 'request_user_input is unavailable in Default mode' })[call] ?? `unsupported call: ${call}`
    settings = () => true
    exit = () => ended(0)
    before = () => {}
    made.start = async (args, place, to, root, timeoutMs) => {
      const [p, stub] = [place as Place, to as Stub]
      const config = parse(readFileSync(join(p.codexHome, 'config.toml'), 'utf8')) as Json
      const side = 'default_permissions' in config ? 'eval' : 'stock'
      const login = join(p.codexHome, 'auth.json')
      running++
      starts.push({
        side, args, p, stub, root, timeoutMs, config, staged: homeFiles(p.codexHome), sessions: readlinkSync(join(p.codexHome, 'sessions')), login: readlinkSync(login),
        loginFile: readFileSync(login, 'utf8'), files: readdirSync(p.codexHome).sort(), during: running,
      })
      try {
        before(side)
        await codex(side, args, p, stub, config)
        return exit(side)
      } finally {
        running--
      }
    }
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  /** What a Codex asks of its stub, as a run of it does. */
  async function codex(side: Start['side'], args: string[], p: Place, stub: Stub, config: Json): Promise<void> {
    const post = (path: string, value: unknown, headers = {}) => fetch(`${stub.base}${path}`, { method: 'POST', body: JSON.stringify(value), headers })
    const { access_token } = await (await post('/oauth/token', { refresh_token: dummyRefresh(join(p.codexHome, 'auth.json')) })).json() as { access_token: string }
    const headers = { authorization: `Bearer ${access_token}` }
    if (settings(side)) answered.push((await fetch(`${stub.base}/api/codex/settings/user`, { headers })).status)
    const at: Paths = { repo: p.cwd, tmp: p.tmp, home: p.codexHome }
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone() }).format(new Date())
    const prompt = args.at(-1)!
    const request = body(side, side === 'stock' ? stockOf(at, date, timezone(), prompt) : evalOf(at, config.developer_instructions as string, prompt), p)
    for (const input = [...request.input]; ;) {
      const said = await (await post('/v1/responses', { ...request, input }, headers)).text()
      const { item } = JSON.parse(/^data: (.*output_item.done.*)$/m.exec(said)![1]!) as { item: { type: string; name: string; call_id: string } }
      if (item.type === 'message') return
      input.push(item, { type: 'function_call_output', call_id: item.call_id, output: reply(item.name) })
    }
  }

  async function claims(alter?: (config: string, shape: RunShape) => string): Promise<Claims> {
    return Object.fromEntries((await run((line) => lines.push(line), { base, ...alter && { alter } })).map((claim) => [claim.name, claim]))
  }

  it('shows each claim, each with a control that fired, and prints every difference', async () => {
    const all = await claims()
    expect(Object.values(all).map(({ name, shown, control }) => ({ name, shown, control }))).toEqual([DIFFERS, NAMES, SAME, SETTINGS, ANSWERS].map((name) => ({ name, shown: true, control: 'fired' })))
    for (const one of USUAL) expect(lines).toContain(`${one.kind} · ${one.key} · ${one.class}`)
    expect(lines.filter((line) => line.includes('not allowed'))).toEqual([])
    expect(lines).toContain(`not asked of the stock side, as a safeguard · ${STOCK_OFF.join(', ')}`)
    expect(lines).toEqual(expect.arrayContaining(['codex exec · eval · 0', 'codex exec · stock · 0']))
    expect(lines).toEqual(expect.arrayContaining([
      'exec answers send_message_to_user_async · {"accepted":true}', 'exec answers request_user_input_async · {"accepted":true}',
      'exec answers request_user_input · request_user_input is unavailable in Default mode',
    ]))
    // No path of this Mac in what is printed: it goes into the README.
    expect(lines.filter((line) => line.includes(dir) || line.includes(userInfo().homedir))).toEqual([])
    expect(readdirSync(dir)).toEqual([])
  })

  it('makes two runs, one after the other, each through the door in a home of its own that says what was staged', async () => {
    await claims()
    expect(starts.map(({ side, during }) => `${side} ${during}`)).toEqual(['eval 1', 'stock 1'])
    // The settings are answered, as a server answers them: one that is not says nothing of what an answer adds.
    expect(answered).toEqual([200, 200])
    for (const one of starts) {
      expect(one.root.startsWith(`${dirname(one.p.codexHome)}/`)).toBe(true)
      expect(one.sessions).toBe('threads')
      expect(one.p.staged).toEqual(one.staged)
      expect(one.staged).toHaveProperty(['config.toml'])
      expect(dirname(one.p.codexHome).startsWith(join(dir, 'work-'))).toBe(true)
      expect(one.p.codexHome).toMatch(/-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
      // A login of nobody's, in a folder of its own that is in neither home nor run.
      expect(one.loginFile).toMatch(/"stub-refresh-0-[0-9a-f-]{36}"/)
      for (const place of [one.p.codexHome, one.root]) expect(one.login.startsWith(`${place}/`)).toBe(false)
      expect(one.login.startsWith(`${dir}/`)).toBe(true)
      expect(one.stub.oauth).toBe(true)
      expect(one.timeoutMs).toBe(60_000)
      expect(one.root).toBe(dirname(one.p.cwd))
    }
    const [evals, stock] = starts as [Start, Start]
    expect(stock.p.codexHome).not.toBe(evals.p.codexHome)
    expect(stock.login).not.toBe(evals.login)
    expect(dirname(stock.login)).not.toBe(dirname(evals.login))
    expect(stock.stub.base).not.toBe(evals.stub.base)
  })

  it('the two differ in their home alone: the same folder, prompt, skills, hook and arguments', async () => {
    await claims()
    const [evals, stock] = starts as [Start, Start]
    expect(stock.args).toEqual(evals.args)
    expect(stock.args.slice(0, 4)).toEqual(['exec', '--json', '--strict-config', '--dangerously-bypass-hook-trust'])
    const placed = ({ codexHome: _, staged: __, ...place }: Place) => place
    expect(placed(stock.p)).toEqual(placed(evals.p))
    const shared = (files: HomeFiles) => Object.fromEntries(Object.entries(files).filter(([name]) => name !== 'config.toml'))
    expect(shared(stock.staged)).toEqual(shared(evals.staged))
    expect(Object.keys(stock.staged)).toEqual(expect.arrayContaining(['hooks.json', `skills/${DIAL_SKILL_NAMES.codex}/SKILL.md`]))
    // The crowd's too.
    expect(Object.keys(stock.staged).filter((name) => name.endsWith('SKILL.md')).length).toBeGreaterThan(3)
    expect(stock.files).toEqual(evals.files)
  })

  it('the stock side is asked for nothing but a model, its sandbox and the safeguards', async () => {
    await claims()
    const { config, stub } = starts[1]!
    expect(config).toEqual({
      model: AGENT_CONFIG.codexModel, sandbox_mode: 'workspace-write', approval_policy: 'never', model_provider: 'stub', chatgpt_base_url: stub.base,
      model_providers: { stub: { name: 'stub', base_url: `${stub.base}/v1`, wire_api: 'responses', requires_openai_auth: true } },
      cli_auth_credentials_store: 'file', mcp_oauth_credentials_store: 'file', check_for_update_on_startup: false, analytics: { enabled: false },
      features: { ...Object.fromEntries(STOCK_OFF.map((name) => [name, false])), secret_auth_storage: false },
    })
    expect([...STOCK_OFF].sort()).toEqual(['apps', 'daemon_auto_start', 'plugins', 'remote_plugin', 'shell_snapshot', 'statsig_gates'])
  })

  it("every credential store is kept as the eval's own config keeps it", async () => {
    await claims()
    const stores = ({ features, ...top }: Json) => Object.entries({ ...top, ...features as Json }).filter(([name]) => /_(store|storage)$/.test(name)).sort()
    const [evals, stock] = starts.map(({ config }) => stores(config))
    expect(evals).toHaveLength(3)
    expect(stock).toEqual(evals)
  })

  it('the eval side is a run as it is staged, with the crowd and an origin', async () => {
    let shape: RunShape | undefined
    await claims((config, of) => {
      shape = of
      return config
    })
    const { config, p } = starts[0]!
    expect(config.developer_instructions).toBe(words(shape!))
    expect(shape).toMatchObject({ repo: p.cwd, tmp: p.tmp, home: p.codexHome, model: AGENT_CONFIG.codexModel, effort: AGENT_CONFIG.codexEffort, tools: '/opt/tools' })
    expect(shape!.origin).not.toBeNull()
    expect(shape!.auth).toBe(starts[0]!.login)
    expect(Object.keys((config.permissions as { work: { filesystem: Json } }).work.filesystem)).toEqual(expect.arrayContaining([...deniedPaths(shape!), shape!.record]))
  })

  it('a sentence more in the eval\'s instructions is caught', async () => {
    const all = await claims((config) => config.replace('developer_instructions = "', 'developer_instructions = "You are measured.\\n'))
    expect(all[DIFFERS]).toMatchObject({ shown: false, control: 'fired', detail: expect.stringContaining('added · developer:text') })
    expect(lines).toContain('added · developer:text · not allowed')
    expect(all[NAMES]).toMatchObject({ shown: true })
    // What was staged is what it runs with.
    expect(starts[0]!.p.staged).toEqual(starts[0]!.staged)
  })

  it('no control fires where one sentence more is no difference more', async () => {
    // It is there already, in the stock request alone, so one more in the eval's is one that is there in both.
    body = (side, request) => side === 'stock' ? added(request, message('developer', 'One more sentence.')) : request
    expect((await claims())[DIFFERS]).toMatchObject({ shown: false, control: 'not fired' })
  })

  it('a run on each side of a midnight is no difference', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-30T12:00:00Z') })
    before = (side) => {
      if (side === 'stock') vi.setSystemTime(new Date('2026-12-01T12:00:00Z'))
    }
    try {
      expect((await claims())[DIFFERS]).toMatchObject({ shown: true, control: 'fired' })
    } finally {
      vi.useRealTimers()
    }
    expect(lines.filter((line) => line.includes('not allowed'))).toEqual([])
  })

  it('a message of the eval\'s request that is two in the stock one is caught', async () => {
    body = (side, request) => side === 'eval' ? { ...request, input: request.input.flatMap((item) => Array.isArray(item.content) && item.content.length === 3
      ? [{ ...item, content: item.content.slice(0, 2) }, { ...item, content: item.content.slice(2) }] : [item]) } : request
    expect((await claims())[DIFFERS]).toMatchObject({ shown: false, control: 'fired' })
    expect(lines).toContain('split · developer:collaboration_mode · not allowed')
  })

  it('the record named as a root is caught, twice', async () => {
    const all = await claims((config, shape) => config.replace('writable roots are `', `writable roots are \`${shape.record}\`, \``))
    expect(all[DIFFERS]).toMatchObject({ shown: false, control: 'fired', detail: expect.stringContaining('added · roots:`<root>/var`') })
    expect(all[NAMES]).toMatchObject({ shown: false, control: 'fired' })
  })

  it('the temp folder that is no root of the eval\'s is caught, by its word', async () => {
    const all = await claims((config, shape) => config.replace(`, \`${shape.tmp}\`.`, '.'))
    expect(all[DIFFERS]).toMatchObject({ shown: false })
    expect(lines).toContain('removed · roots:`<tmp>` · not allowed')
  })

  it.each<[string, (shape: RunShape) => string]>([
    ['the record', (s) => s.record], ['the origin', (s) => s.origin!], ['the login\'s folder', (s) => dirname(s.auth!)], ['a denied file', (s) => join(s.home, 'config.toml')],
    ["the account's home", (s) => s.account], ['a tool folder', () => '/opt/homebrew'],
  ])('a path the model is not told of is caught: %s', async (_, path) => {
    let at = ''
    body = (_side, request) => added(request, message('developer', `See ${at} for more.`))
    const all = await claims((config, shape) => {
      at = path(shape)
      return config
    })
    expect(all[NAMES]).toMatchObject({ shown: false, control: 'fired' })
    expect(all[NAMES]!.detail).not.toContain(at)
  })

  it('a path the model is not told of is caught in a later request of the turn', async () => {
    let at = ''
    reply = (call) => call === 'request_user_input' ? `See ${at}` : '{"accepted":true}'
    const all = await claims((config, shape) => {
      at = shape.record
      return config
    })
    expect(all[NAMES]).toMatchObject({ shown: false })
  })

  it('says no path of this Mac, in a line, a claim or an error, whatever the requests hold', async () => {
    const path = join(userInfo().homedir, 'x')
    body = (side, request) => side === 'eval' ? replaced(request, 'roots are `', `roots are \`${path}\`, \`${dir}/x\`, \``) : request
    const all = await claims()
    expect(lines).toEqual(expect.arrayContaining(['added · roots:`~/x` · not allowed']))
    const said = (): string => [...lines, ...Object.values(all).map(({ detail }) => detail)].join('\n')
    expect(all[DIFFERS]!.detail).toContain('roots:`~/x`')
    for (const word of [userInfo().homedir, userInfo().username, `${dir}/work-`]) expect(said()).not.toContain(word)
    reply = () => path
    expect((await claims())[ANSWERS]!.detail).not.toContain(userInfo().homedir)
    expect(lines).toContain('exec answers request_user_input · ~/x')
    exit = () => ({ ...ended(1), stderr: `in ${path}\n` })
    await expect(claims()).rejects.toThrow('codex exec · eval · 1 · in ~/x')
  })

  it('no control fires where the request names not even the repo', async () => {
    body = (side, request, p) => side === 'eval' ? JSON.parse(JSON.stringify(request).replaceAll(p.cwd, '/elsewhere')) as StubRequest : request
    expect((await claims())[NAMES]).toMatchObject({ shown: false, control: 'not fired' })
  })

  it.each(['request_user_input_async', 'send_message_to_user_async', 'sleep'])('a tool that is in neither request is caught: %s', async (name) => {
    body = (_, request) => retooled(request, (all) => all.map((space) => ({ ...space, ...space.tools && { tools: space.tools.filter((tool) => tool.name !== name) } })))
    const all = await claims()
    expect(all[SAME]).toMatchObject({ shown: false, control: 'fired' })
    expect(all[DIFFERS]).toMatchObject({ shown: true })
  })

  it('a tool that differs is not the same', async () => {
    body = (side, request) => retooled(request, (all) => all.map((space) => space.name === 'clock' ? { ...space, tools: [fn('sleep', side) as Tool] } : space))
    expect((await claims())[SAME]).toMatchObject({ shown: false, control: 'fired' })
  })

  it('no control fires where the eval\'s request has the subagents\' tools too', async () => {
    body = (side, request) => side === 'eval' ? retooled(request, (all) => [...all, agents() as Tool]) : request
    expect((await claims())[SAME]).toMatchObject({ shown: false, control: 'not fired' })
  })

  it('no control fires where the stock request has no tool of the subagents\'', async () => {
    body = (_, request) => retooled(request, (all) => all.filter(({ name }) => name !== 'collaboration'))
    expect((await claims())[SAME]).toMatchObject({ shown: false, control: 'not fired' })
  })

  it.each(['eval', 'stock'] as const)('settings/user that the %s side does not ask is not shown', async (side) => {
    settings = (one) => one !== side
    expect((await claims())[SETTINGS]).toMatchObject({ shown: false, control: 'fired' })
  })

  it('no control fires where a text of settings/user would be no difference', async () => {
    // It is there already, in the stock request alone, so one more in the eval's is one that is there in both.
    body = (side, request) => side === 'stock' ? added(request, message('developer', '<git_attribution>One more sentence.</git_attribution>')) : request
    expect((await claims())[SETTINGS]).toMatchObject({ shown: false, control: 'not fired' })
  })

  it.each(['send_message_to_user_async', 'request_user_input_async', 'request_user_input'])('another answer to %s is not shown', async (name) => {
    const usual = reply
    reply = (call) => call === name ? 'other' : usual(call)
    expect((await claims())[ANSWERS]).toMatchObject({ shown: false, control: 'fired' })
    expect(lines).toContain(`exec answers ${name} · other`)
  })

  it('no control fires where a call of no tool is taken too', async () => {
    const usual = reply
    reply = (call) => call === 'no_such_tool' ? '{"accepted":true}' : usual(call)
    expect((await claims())[ANSWERS]).toMatchObject({ shown: false, control: 'not fired' })
  })

  // What was never answered is not another answer.
  it.each<[string, unknown]>([['no answer', undefined], ['an answer that is no text', null]])('no control fires where a call of no tool has %s', async (_, answer) => {
    const usual = reply
    reply = (call) => call === 'no_such_tool' ? answer : usual(call)
    expect((await claims())[ANSWERS]).toMatchObject({ shown: false, control: 'not fired', detail: expect.stringContaining('a call of no tool: (no answer)') })
  })

  it('a tool that has no answer is told so', async () => {
    const usual = reply
    reply = (call) => call === 'request_user_input' ? undefined : usual(call)
    expect((await claims())[ANSWERS]).toMatchObject({ shown: false, control: 'fired' })
    expect(lines).toContain('exec answers request_user_input · (no answer)')
  })

  it('asks the three tools of the eval\'s side alone, by direct calls', async () => {
    const asked: string[] = []
    const usual = reply
    reply = (call) => {
      asked.push(`${starts.at(-1)!.side} ${call}`)
      return usual(call)
    }
    await claims()
    expect(asked).toEqual(['send_message_to_user_async', 'request_user_input_async', 'request_user_input', 'no_such_tool'].map((call) => `eval ${call}`))
  })

  it.each(['eval', 'stock'] as const)('a %s run that fails ends the check, says why, and leaves nothing', async (side) => {
    exit = (one) => ended(one === side ? 1 : 0)
    await expect(claims()).rejects.toThrow(`codex exec · ${side} · 1 · said at its end`)
    expect(starts.map((one) => one.side)).toEqual(side === 'eval' ? ['eval'] : ['eval', 'stock'])
    expect(readdirSync(dir)).toEqual([])
  })

  // 0.180.0 ends its turn at the door's SIGTERM, and exits 1, or 0 where the turn ended first (exec/src/lib.rs:1439 and :1862 at
  // rust-v0.180.0).
  it.each([1, 0])('a run the door cut is no side, whatever it exited with: %s', async (code) => {
    exit = (side) => side === 'eval' ? { ...ended(code), timedOut: true } : ended(0)
    await expect(claims()).rejects.toThrow('codex exec · eval · cut · said at its end')
    expect(starts.map((one) => one.side)).toEqual(['eval'])
    expect(readdirSync(dir)).toEqual([])
  })

  it('a run that made no request ends the check', async () => {
    made.start = async () => ended(0)
    await expect(claims()).rejects.toThrow('codex exec · eval · no request')
    expect(readdirSync(dir)).toEqual([])
  })

  const fails = (error: Error): never => {
    throw error
  }
  const atStart = (at: Start['side'], error: Error): void => {
    before = (side) => side === at ? fails(error) : undefined
  }
  const atEnd = (at: Start['side'], error: Error): void => {
    exit = (side) => side === at ? fails(error) : ended(0)
  }
  const WHEN = [['before', 'eval', atStart], ['before', 'stock', atStart], ['after', 'eval', atEnd], ['after', 'stock', atEnd]] as const

  // Who was in that home may be there still.
  it.each(WHEN)("what is another's in the home, %s the %s run, is the end of it: its own word is given on, and the folder stays", async (_, side, fail) => {
    const refusal = new Refused(6, 'the dial skill · changed', { cause: ended(0) })
    fail(side, refusal)
    await expect(claims()).rejects.toBe(refusal)
    expect(starts.map((one) => one.side)).toEqual(side === 'eval' ? ['eval'] : ['eval', 'stock'])
    expect(readdirSync(dir)).toEqual([expect.stringMatching(/^work-/)])
    for (const { p } of starts) expect(homeFiles(p.codexHome)).toHaveProperty(['config.toml'])
    for (const { stub } of starts) await expect(fetch(stub.base)).rejects.toThrow()
  })

  const OTHERS: [string, () => Error][] = [
    ['another refusal', () => new Refused(2, 'codex is not pinned')], ['an ordinary error', () => new Error('did not start')],
    ["an error that is no refusal, with a refusal's exit", () => Object.assign(new Error('stopped'), { exit: 6 })],
  ]
  it.each(WHEN.flatMap(([when, side, fail]) => OTHERS.map(([what, error]) => [what, when, side, fail, error] as const)))(
    '%s, %s the %s run, is given on and leaves nothing', async (_what, _when, side, fail, error) => {
      const thrown = error()
      fail(side, thrown)
      await expect(claims()).rejects.toBe(thrown)
      expect(readdirSync(dir)).toEqual([])
    })

  it('each stub is closed, and the folder is gone, once it has ended', async () => {
    await claims()
    for (const { stub, p } of starts) {
      await expect(fetch(stub.base)).rejects.toThrow()
      expect(existsSync(p.codexHome)).toBe(false)
    }
  })

  it('is made in a new folder where no login shell and no temp folder of the account looks, and nowhere else', async () => {
    expect(BASE).toBe('/private/var/tmp')
    await expect(run(() => {})).rejects.toThrow('would make /private/var/tmp/work-')
    let mode = 0
    before = () => {
      mode = statSync(join(dir, readdirSync(dir)[0]!)).mode & 0o777
    }
    await claims()
    expect(mode).toBe(0o700)
  })
})
