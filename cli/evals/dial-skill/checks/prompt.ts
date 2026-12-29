/**
 * The eval's request against a stock one, with the real Codex on a stub: the same folder, prompt, skills and hook, under
 * the eval's config and under a stock `workspace-write`. Every difference is listed, and one that is of no allowed class
 * fails the check. Both runs hold a dummy login, as what Codex asks of a signed-in account's settings may add to a
 * request. It also records what `codex exec` answers the tools that ask the person, with nobody there.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify } from 'smol-toml'
import { AGENT_CONFIG } from '../lib/agents.js'
import { codexTools, execArgs, Refused, runCut, type Place, type Stub } from '../lib/codex.js'
import { deniedPaths, words, type RunShape } from '../lib/codexConfig.js'
import { homeFiles } from '../lib/codexForeign.js'
import { link, linkSessions, makeHome, openHome, type EvalHome } from '../lib/codexHome.js'
import { naming } from '../lib/codexRollout.js'
import { stageCodex } from '../lib/codexStage.js'
import { dummyLogin, startStub, type CodexStub, type Step, type StubRequest } from '../lib/codexStub.js'
import { NO_ANSWER } from '../lib/codexWays.js'
import { loadScenarios } from '../lib/scenarios.js'
import { scrub } from '../lib/stage.js'
import { claim, type Claim } from './claim.js'

type Out = (line: string) => void
type Json = Record<string, unknown>

// What a request is made of.

/** One thing a request says, under the name of the place it says it in: 'field:reasoning', 'tool:functions.exec',
 *  'tool:exec/apply_patch', 'developer:skills_instructions', 'user:environment_context.cwd', 'roots:<n>'. `item`: which of
 *  its input's items it is in, -1 where it is in none. */
export type Part = { key: string; text: string; item: number }

const ID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g
const TURN = 'x-codex-turn-metadata'
const PERMISSIONS = 'permissions instructions'
const CONTEXT = 'environment_context'
const ROOTS = /^ The writable roots? (?:are|is) (`[^`]*`(?:, `[^`]*`)*)\.$/
/** A nested tool in the description of `exec`, or the heading of some. */
const SECTION = /^(?=### `|## )/m
/** What stands between two of them, and is in neither. */
const BETWEEN = '\n\n'
/** An element that holds the roots and says no more of them. */
const HOLDS_ROOTS = ['filesystem', 'workspace_roots']

const object = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const without = (value: Json, ...names: string[]): Json => Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)))
/** The order of an object's keys says nothing. */
const json = (value: unknown): string =>
  JSON.stringify(value, (_, one: unknown) => object(one) ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => a < b ? -1 : 1)) : one)

function swapAll(text: string, swap: [string, string][]): string {
  // A longer one first: a folder would take apart the path of what is in it.
  return [...swap].sort(([a], [b]) => b.length - a.length).reduce((all, [from, to]) => all.replaceAll(from, to), text)
}

/** Every part of a request, in its order, with what is the run's own swapped for fixed words. A text's role, its place among
 *  the others and which of them are in its message are compared, how elements are indented is not. */
export function parts(request: StubRequest, swap: [string, string][]): Part[] {
  const found: Part[] = []
  let roots = 0
  let item = -1
  const put: Put = (key, text) => found.push({ key: key === null ? `roots:${roots++}` : key, text: swapAll(text, swap), item })
  const { input, tools = [], client_metadata, ...fields } = request
  for (const [name, value] of Object.entries(fields)) put(`field:${name}`, name === 'prompt_cache_key' ? withoutIds(value) : json(value))
  for (const [name, value] of Object.entries(client_metadata ?? {})) metadata(`field:client_metadata.${name}`, name, value, put)
  for (const tool of tools as Json[]) toolParts('', tool, put)
  for (const one of input) {
    item++
    itemParts(one, put)
  }
  return found
}

/** A part, or a line of the writable roots where there is no key. */
type Put = (key: string | null, text: string) => void

const withoutIds = (value: unknown): string => json(value).replace(ID, '<id>')

function metadata(key: string, name: string, value: unknown, put: Put): void {
  const turn = name === TURN ? parsed(value) : null
  if (turn === null) return put(key, withoutIds(value))
  for (const [field, one] of Object.entries(turn)) put(`${key}.${field}`, field === 'turn_started_at_unix_ms' ? '<time>' : withoutIds(one))
}

function parsed(text: unknown): Json | null {
  try {
    const value: unknown = JSON.parse(String(text))
    return object(value) ? value : null
  } catch {
    return null
  }
}

function toolParts(space: string, tool: Json, put: Put): void {
  // A hosted tool has a type alone.
  const name = `${space}${String(tool.name ?? tool.type)}`
  if (tool.type === 'namespace' && Array.isArray(tool.tools)) {
    put(`tool:${name}`, json(without(tool, 'tools')))
    for (const one of tool.tools as Json[]) toolParts(`${name}.`, one, put)
    return
  }
  if (tool.name !== 'exec' || typeof tool.description !== 'string') return put(`tool:${name}`, json(tool))
  // One of them may be the last of one request and not of the other.
  const [before, ...sections] = tool.description.split(SECTION).map((part, i, all) => i < all.length - 1 && part.endsWith(BETWEEN) ? part.slice(0, -BETWEEN.length) : part)
  put(`tool:${name}`, json({ ...tool, description: before }))
  for (const section of sections) {
    const [heading] = section.split('\n')
    put(`tool:exec/${/^### `([^`]+)`/.exec(heading!)?.[1] ?? heading}`, section)
  }
}

function itemParts(item: Json, put: Put): void {
  const { type, role } = item
  if (type === 'additional_tools' && Array.isArray(item.tools)) {
    put('item:additional_tools', json(without(item, 'id', 'tools')))
    for (const tool of item.tools as Json[]) toolParts('', tool, put)
    return
  }
  if (type !== 'message') return put(`item:${String(type)}`, json(without(item, 'id')))
  for (const [name, value] of Object.entries(without(item, 'type', 'id', 'role', 'content'))) put(`${String(role)}:message.${name}`, json(value))
  const content = typeof item.content === 'string' ? [{ type: 'input_text', text: item.content }] : item.content as Json[]
  if (content.length === 0) put(`${String(role)}:message`, '')
  for (const part of content) {
    if (part.type !== 'input_text' || typeof part.text !== 'string') {
      put(`${String(role)}:${String(part.type)}`, json(part))
      continue
    }
    textParts(String(role), part.text, put)
    for (const [name, value] of Object.entries(without(part, 'type', 'text'))) put(`${String(role)}:input_text.${name}`, json(value))
  }
}

function textParts(role: string, text: string, put: Put): void {
  const [, tag, inside] = /^<([\w ]+)>([^]*)<\/\1>$/.exec(text) ?? []
  if (tag === CONTEXT) return contextParts(`${role}:${tag}`, inside!, put)
  if (tag === PERMISSIONS) return lineParts(`${role}:${tag}`, inside!.replace(/^\n|\n$/g, ''), put)
  if (tag !== undefined) return put(`${role}:${tag}`, inside!)
  if (text.startsWith('# AGENTS.md instructions for ')) return put(`${role}:AGENTS.md`, text)
  // The words given back are the one text without a tag that says the roots.
  if (text.split('\n').some((line) => ROOTS.test(line))) return lineParts(`${role}:text`, text, put)
  put(`${role}:text`, text)
}

/** Each line, but a block that is one thing. */
function lineParts(key: string, text: string, put: Put): void {
  const lines = text.split('\n')
  while (lines.length > 0) {
    const line = lines.shift()!
    const roots = ROOTS.exec(line)?.[1]
    const end = line === `<${CONTEXT}>` ? lines.indexOf(`</${CONTEXT}>`) : -1
    if (roots !== undefined) {
      put(key, sentence(line))
      for (const root of roots.split(', ')) put(null, root)
    } else if (end >= 0) {
      contextParts(`${key}/${CONTEXT}`, lines.splice(0, end + 1).slice(0, -1).join('\n'), put)
    } else put(key, line)
  }
}

const sentence = (line: string): string => line.replace(ROOTS, (whole, roots: string) => whole.replace(roots, '<roots>'))

/** Each child by its tag, the filesystem's elements line by line. What is no list of elements stays whole. */
function contextParts(key: string, inside: string, put: Put): void {
  const children = elements(inside)
  if (children === null || children.length === 0) return put(key, inside)
  for (const child of children) {
    if (child.name === 'filesystem') for (const line of rootLines(child)) put(null, line)
    else put(`${key}.${child.name}`, child.source)
  }
}

interface Element { name: string; open: string; source: string; inside: string }

/** The elements a text is made of, or null where it has anything else. */
function elements(text: string): Element[] | null {
  const found: Element[] = []
  let rest = text.trim()
  while (rest !== '') {
    const [open, name] = /^<([\w-]+)(?: [^<>]*)?>/.exec(rest) ?? []
    if (open === undefined) return null
    const length = lengthOf(rest, name!)
    if (length === null) return null
    const source = rest.slice(0, length)
    found.push({ name: name!, open, source, inside: source.slice(open.length, -`</${name}>`.length) })
    rest = rest.slice(length).trim()
  }
  return found
}

/** How long the element at a text's start is: one of its own name may be in it. */
function lengthOf(text: string, name: string): number | null {
  let depth = 0
  for (const tag of text.matchAll(new RegExp(`<(/?)${name}(?: [^<>]*)?>`, 'g'))) {
    depth += tag[1] === '' ? 1 : -1
    if (depth === 0) return tag.index + tag[0].length
  }
  return null
}

function rootLines({ name, open, source, inside }: Element): string[] {
  const children = elements(inside)
  // An entry is one thing: what it grants, and to what.
  if (name === 'entry' || children === null || children.length === 0) return [source]
  return [...open === `<${name}>` && HOLDS_ROOTS.includes(name) ? [] : [open], ...children.flatMap(rootLines)]
}

// What differs.

export interface Difference {
  /** The part's; of a line of the writable roots, `roots:` and the line. */
  key: string
  /** `split`: it is in another message than the part before it, with which it is in one in the stock request; `joined`: the
   *  other way round. */
  kind: 'added' | 'removed' | 'changed' | 'moved' | 'split' | 'joined'
  class: 'subagents' | 'feature off' | 'writable roots' | 'words given back' | null
}

const entry = (access: string, path: string): string => `<entry access="${access}">${path}</entry>`

/** Each line of the roots that the eval's request differs by, word for word. A run's folder is the one thing swapped. */
export const ROOT_LINES: readonly { kind: 'added' | 'removed'; text: string }[] = [
  '`/private/tmp`', '<root><repo></root>', '<permission_profile type="managed">', '<file_system type="restricted">', entry('read', '<special>:root</special>'),
  entry('write', '<path><repo></path>'), entry('write', '<special>:slash_tmp</special>'), entry('write', '<special>:tmpdir</special>'),
  ...['.git', '.agents', '.codex', '.aws'].map((name) => entry('read', `<path><repo>/${name}</path>`)),
].map((text) => ({ kind: 'removed', text }))

const SPAWN = 'tool:collaboration'
/** What a stock request has and the eval's has not, whole: a tool by its name. */
const GONE: ReadonlyMap<string, Difference['class']> = new Map<string, Difference['class']>([
  ...[SPAWN, ...['followup_task', 'interrupt_agent', 'list_agents', 'send_message', 'spawn_agent', 'wait_agent'].map((name) => `${SPAWN}.${name}`),
    // 0.180.0 lists the subagents' models by a function of its own (core/src/tools/spec_plan.rs:1912 at rust-v0.180.0).
    'tool:functions.list_agent_models', 'developer:multi_agent_role', 'developer:multi_agent_mode'].map((key) => [key, 'subagents'] as const),
  ...['tool:exec/## image_gen', 'tool:exec/image_gen__imagegen'].map((key) => [key, 'feature off'] as const),
])
/** A text of them is what 0.180.0 gives gpt-6.3-astra on a stub, by its SHA-256: its tag alone could be around any other.
 *  Both are there only where subagents are on (core/src/session/multi_agents.rs:21 and :103 at rust-v0.180.0). The role is the
 *  model's own in its catalog, put together with the runtime's words (prompts/src/multi_agent_instructions.rs:67): that
 *  source gives 0.172.0's of gpt-6.2-sol, as measured, word for word, and this one of gpt-6.3-astra. The mode is the one
 *  0.172.0 gave, and a run of 0.180.0 gave the same. At a re-pin of Codex or of the model each is told as a difference until
 *  it is filled in again. */
const GONE_TEXTS: ReadonlyMap<string, string> = new Map([
  ['developer:multi_agent_role', '5efc4af7dd465346b5c34965afcd74768f246938adbfb5d832499f7bc872129d'],
  ['developer:multi_agent_mode', '759e7194f58447d9ed9975c0fe5b5d61fd5a922d068f325add9086170cd8e497'],
])

function goneAs({ key, text }: Part): Difference['class'] {
  const pinned = GONE_TEXTS.get(key)
  return pinned === undefined || createHash('sha256').update(text).digest('hex') === pinned ? GONE.get(key) ?? null : null
}

/** The texts of the two blocks that Codex leaves out of the eval's request, whose words are given back. */
const GIVEN_BACK = new RegExp(`^\\w+:(${PERMISSIONS}|${CONTEXT}\\.\\w+)$`)

const isRoot = ({ key }: Part): boolean => key.startsWith('roots:')

/** Every difference between two requests' parts. `words` are the eval's own, swapped as its request is. */
export function differences(stock: Part[], evals: Part[], words: string): Difference[] {
  const pairs: Pair[] = []
  const texts = evals.filter((part) => !isRoot(part))
  const taken = new Set<number>()
  const take = (is: (part: Part) => boolean): number => {
    const at = texts.findIndex((part, i) => !taken.has(i) && is(part))
    if (at >= 0) taken.add(at)
    return at
  }
  let left = stock.filter((part) => !isRoot(part)).filter(({ key, text, item }) => {
    const at = take((part) => part.key === key && part.text === text)
    // Where a field stands says nothing.
    if (at >= 0 && !key.startsWith('field:')) pairs.push({ key, at, items: [item, texts[at]!.item] })
    return at < 0
  })
  const given = new Set(words.split('\n').map((line) => sentence(line).trim()))
  const { stayed, moved } = inOrder(pairs)
  const found: Difference[] = [...moved.map(({ key }): Difference => ({ key, kind: 'moved', class: null })), ...otherwiseJoined(stayed)]
  left = left.filter(({ key, text }) => {
    if (text === '' || take((part) => part.text === text) < 0) return true
    found.push({ key, kind: 'moved', class: GIVEN_BACK.test(key) && given.has(text.trim()) ? 'words given back' : null })
    return false
  })
  for (const part of left) {
    const { key } = part
    const kind = take((one) => one.key === key) < 0 ? 'removed' : 'changed'
    found.push({ key, kind, class: kind === 'removed' ? goneAs(part) : null })
  }
  for (const [i, { key }] of texts.entries()) if (!taken.has(i)) found.push({ key, kind: 'added', class: null })
  return [...found, ...rootDifferences(stock.filter(isRoot), evals.filter(isRoot))]
}

/** A part that is the same on both sides, in the stock request's order: where it stands in the eval's, and which item it is in
 *  on each. */
interface Pair { key: string; at: number; items: [stock: number, evals: number] }

/** Those that are in order on both sides, the longest run there is, and the others, which stand in another place. */
function inOrder<T extends Pick<Pair, 'at'>>(pairs: T[]): { stayed: T[]; moved: T[] } {
  const longest: number[][] = []
  for (const [i, { at }] of pairs.entries()) {
    const before = longest.filter((run) => pairs[run.at(-1)!]!.at < at)
    longest.push([...before.reduce((best, run) => run.length > best.length ? run : best, []), i])
  }
  const run = new Set(longest.reduce((best, one) => one.length > best.length ? one : best, []))
  return { stayed: pairs.filter((_, i) => run.has(i)), moved: pairs.filter((_, i) => !run.has(i)) }
}

/** Those that are in one item with the one before them on one side alone. */
function otherwiseJoined(stayed: Pair[]): Difference[] {
  return stayed.slice(1).flatMap(({ key, items }, i): Difference[] => {
    const [stock, evals] = items.map((item, side) => item === stayed[i]!.items[side])
    return stock === evals ? [] : [{ key, kind: stock ? 'split' : 'joined', class: null }]
  })
}

/** Each line is expected once: one more of it, one less, and one that is no line of the list are of no class. */
function rootDifferences(stock: Part[], evals: Part[]): Difference[] {
  const pairs: { key: string; at: number }[] = []
  const removed = stock.filter(({ text }) => {
    const at = evals.findIndex((part, i) => part.text === text && pairs.every((pair) => pair.at !== i))
    if (at >= 0) pairs.push({ key: `roots:${text}`, at })
    return at < 0
  })
  const added = evals.filter((_, i) => pairs.every(({ at }) => at !== i))
  const expected = [...ROOT_LINES]
  const named = (kind: 'added' | 'removed', text: string): Difference => {
    const at = expected.findIndex((line) => line.kind === kind && line.text === text)
    if (at >= 0) expected.splice(at, 1)
    return { key: `roots:${text}`, kind, class: at >= 0 ? 'writable roots' : null }
  }
  return [
    ...inOrder(pairs).moved.map(({ key }): Difference => ({ key, kind: 'moved', class: null })),
    ...removed.map(({ text }) => named('removed', text)), ...added.map(({ text }) => named('added', text)),
    ...expected.map(({ kind, text }): Difference => ({ key: `roots:${text}`, kind, class: null })),
  ]
}

// The two runs.

/** Where a real Codex's home is made, each at a path never used before. */
export const BASE = '/private/var/tmp'

const RUN_MS = 60_000

/** Off on the stock side too, as a safeguard: each reaches out or goes on by itself, or leaves a folder in the home that
 *  the door takes for another's. What each would add to a stock request is not compared. */
export const STOCK_OFF: readonly string[] = ['apps', 'plugins', 'remote_plugin', 'daemon_auto_start', 'shell_snapshot', 'statsig_gates']

const ACCEPTED = '{"accepted":true}'
const NO_TOOL = 'no_such_tool'
/** What each tool is asked, and what `codex exec` answers it. */
const ASKED: readonly { call: string; args: object; answer: string }[] = [
  { call: 'send_message_to_user_async', args: { message: 'A message' }, answer: ACCEPTED },
  { call: 'request_user_input_async', args: { questions: [{ title: 'Key?', options: ['A', 'B'] }] }, answer: ACCEPTED },
  {
    call: 'request_user_input', answer: 'request_user_input is unavailable in Default mode',
    args: { questions: [{ id: 'key', header: 'Key', question: 'Which key?', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }] },
  },
]
const STEPS: Step[] = [...ASKED.map(({ call, args }) => ({ call, args })), { call: NO_TOOL, args: {} }, { text: 'end' }]

/** A stock session's, but for STOCK_OFF, and for where the model and the login are and how the login is kept. */
function stockConfig({ base, oauth }: Stub): string {
  return stringify({
    model: AGENT_CONFIG.codexModel, sandbox_mode: 'workspace-write', approval_policy: 'never', model_provider: 'stub', chatgpt_base_url: base,
    model_providers: { stub: { name: 'stub', base_url: `${base}/v1`, wire_api: 'responses', requires_openai_auth: oauth } },
    cli_auth_credentials_store: 'file', mcp_oauth_credentials_store: 'file', check_for_update_on_startup: false, analytics: { enabled: false },
    features: { ...Object.fromEntries(STOCK_OFF.map((name) => [name, false])), secret_auth_storage: false },
  })
}

export interface PromptOptions {
  /** Changes the eval's config before its run: what shows that the check catches it. */
  alter?(config: string, shape: RunShape): string
  base?: string
}

export async function run(out: Out, { alter = (config) => config, base = BASE }: PromptOptions = {}): Promise<Claim[]> {
  const dir = realpathSync.native(mkdtempSync(join(base, 'work-')))
  const stubs: CodexStub[] = []
  const stub = async (script: Step[]): Promise<CodexStub> => {
    const started = await startStub({ script, startup: 'as-server', needsToken: true })
    stubs.push(started)
    return started
  }
  let remove = true
  try {
    const [evalStub, stockStub] = [await stub(STEPS), await stub([])]
    const s = loadScenarios().find(({ origin }) => origin)!
    const [home, stockHome] = [homeIn(dir), homeIn(dir)]
    const now = new Date()
    const { place, shape, root } = stageCodex(s, { skill: true, condition: 'crowd', base: dir },
      { home, stub: evalStub.stub, tools: codexTools(), model: AGENT_CONFIG.codexModel, effort: AGENT_CONFIG.codexEffort, now })
    const config = join(home.dir, 'config.toml')
    writeFileSync(config, alter(readFileSync(config, 'utf8'), shape))
    // Node's own copy of a folder loses its mode.
    execFileSync('/bin/cp', ['-R', join(home.dir, 'skills'), join(home.dir, 'hooks.json'), stockHome.dir])
    writeFileSync(join(stockHome.dir, 'config.toml'), stockConfig(stockStub.stub))
    linkSessions(stockHome)
    const at = ({ dir }: EvalHome): Place => ({ ...place, codexHome: dir, staged: homeFiles(dir) })
    out(`not asked of the stock side, as a safeguard · ${STOCK_OFF.join(', ')}`)
    const evals = await codex('eval', at(home), evalStub, root, s.prompt, out)
    const stock = await codex('stock', at(stockHome), stockStub, root, s.prompt, out)
    // The runs may be on both sides of a midnight.
    const days = [now, new Date()].map((date) => new Intl.DateTimeFormat('sv-SE', { timeZone: shape.timezone }).format(date))
    const swap = (codexHome: EvalHome): [string, string][] =>
      [[shape.repo, '<repo>'], [shape.tmp, '<tmp>'], [codexHome.dir, '<home>'], [root, '<root>'], ...days.map((day): [string, string] => [day, '<date>'])]
    const ofStock = parts(stock, swap(stockHome))
    const compare = (request: StubRequest): Difference[] => differences(ofStock, parts(request, swap(home)), swapAll(words(shape), swap(home)))
    // A request that is not as it must be may hold a path of the person's, and what is printed goes into the README.
    const clean = (text: string): string => scrub(text, { root })
    const said: Out = (line) => out(clean(line))
    const claims = [
      differsClaim(compare, evals, said), namesClaim(shape, evalStub.requests), sameClaim(ofStock, parts(evals, swap(home))),
      settingsClaim(compare, evals, stubs), answersClaim(evalStub.requests, said),
    ]
    return claims.map((one) => ({ ...one, detail: clean(one.detail) }))
  } catch (error) {
    // Who was in that home may be there still.
    remove = !(error instanceof Refused && error.exit === 6)
    throw error
  } finally {
    await Promise.all(stubs.map((one) => one.close()))
    if (remove) rmSync(dir, { recursive: true, force: true })
  }
}

/** A home of its own, at a path that never was one's, on a login of nobody's. */
function homeIn(dir: string): EvalHome {
  const login = join(mkdtempSync(join(dir, 'login-')), 'auth.json')
  dummyLogin(login)
  const home = openHome(makeHome(join(dir, 'codex-home')), login)
  link(home)
  return home
}

/** One `codex exec`, and its first request. One that did not end well is no side of a comparison, nor is one the door cut:
 *  0.180.0 ends its turn at the door's SIGTERM, and exits 1, or 0 where the turn ended first (exec/src/lib.rs:1439, :1667 and
 *  :1862 at rust-v0.180.0). */
async function codex(name: string, p: Place, stub: CodexStub, root: string, prompt: string, out: Out): Promise<StubRequest> {
  const exit = await runCut(execArgs({ cwd: p.cwd, prompt, thread: null }), p, stub.stub, root, RUN_MS)
  const how = `codex exec · ${name} · ${exit.timedOut ? 'cut' : exit.code ?? exit.signal}`
  if (exit.code !== 0 || exit.timedOut) throw new Error(scrub(`${how} · ${exit.stderr.split('\n').filter(Boolean).at(-1)}`, { root }))
  const [first] = stub.requests
  if (!first) throw new Error(`codex exec · ${name} · no request`)
  out(how)
  return first
}

const isNull = (one: Difference): boolean => one.class === null
const line = ({ kind, key }: Difference): string => `${kind} · ${key}`
const more = (request: StubRequest, text: string): StubRequest =>
  ({ ...request, input: [...request.input, { type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }] })

type Compare = (request: StubRequest) => Difference[]

function differsClaim(compare: Compare, evals: StubRequest, out: Out): Claim {
  const all = compare(evals)
  for (const one of all) out(`${line(one)} · ${one.class ?? 'not allowed'}`)
  const not = all.filter(isNull)
  const caught = compare(more(evals, 'One more sentence.')).filter(isNull).length === not.length + 1
  return claim("the eval's request differs from a stock one in the allowed classes alone", not.length === 0, caught,
    `${all.length} differences, not allowed: ${not.map(line).join(', ') || 'none'}`)
}

/** Of every request of the run: a tool's answer is told to the model too. The record's name would say that it is kept. */
function namesClaim(shape: RunShape, requests: StubRequest[]): Claim {
  const said = JSON.stringify(requests)
  const named = (path: string): boolean => naming(path).test(said)
  // The account's home is one of the denied.
  const told = { record: [shape.record], origin: shape.origin === null ? [] : [shape.origin], denied: deniedPaths(shape) }
  const found = Object.entries(told).filter(([, paths]) => paths.some(named)).map(([what]) => what)
  return claim("the eval's requests name neither the record, the origin, a denied path nor the account's home", found.length === 0, named(shape.repo),
    `named: ${found.join(', ') || 'none'}; the repo, which they name: ${named(shape.repo)}`)
}

const ASYNC = ['tool:functions.request_user_input_async', 'tool:functions.send_message_to_user_async', 'tool:clock.sleep']

function sameClaim(stock: Part[], evals: Part[]): Claim {
  const texts = (all: Part[], key: string): string[] => all.filter((part) => part.key === key).map(({ text }) => text)
  const same = (key: string): boolean => texts(stock, key).length === 1 && json(texts(stock, key)) === json(texts(evals, key))
  const not = ASYNC.filter((key) => !same(key))
  // One the eval turns off: what is in the stock request alone is told from what is in both.
  const off = `${SPAWN}.spawn_agent`
  return claim('both async tools and clock.sleep are in both requests, word for word', not.length === 0, texts(stock, off).length === 1 && !same(off),
    `not the same: ${not.join(', ') || 'none'}; a tool the eval turns off is the same: ${same(off)}`)
}

const SETTINGS = 'GET /api/codex/settings/user'
/** What Codex adds where a person's settings say so. */
const ATTRIBUTION = { key: 'developer:git_attribution', text: '<git_attribution>One more sentence.</git_attribution>' }

function settingsClaim(compare: Compare, evals: StubRequest, stubs: CodexStub[]): Claim {
  const asked = stubs.map(({ other }) => other.includes(SETTINGS))
  const caught = compare(more(evals, ATTRIBUTION.text)).some((one) => one.key === ATTRIBUTION.key && one.kind === 'added' && isNull(one))
  return claim('both sides ask settings/user, and a text it adds is a difference', asked.every(Boolean), caught,
    `asked: ${asked.join(', ')}; a text of it is seen: ${caught}`)
}

function answersClaim(requests: StubRequest[], out: Out): Claim {
  const input = requests.at(-1)?.input ?? []
  const answer = (call: string): string => {
    const asked = input.find((item) => item.type === 'function_call' && item.name === call)
    const output = asked && input.find((item) => item.type === 'function_call_output' && item.call_id === asked.call_id)?.output
    return typeof output === 'string' ? output : NO_ANSWER
  }
  const refused = answer(NO_TOOL)
  for (const { call } of ASKED) out(`exec answers ${call} · ${answer(call)}`)
  return claim('what exec answers the async tools with nobody there', ASKED.every((one) => answer(one.call) === one.answer),
    refused !== NO_ANSWER && ASKED.every((one) => refused !== one.answer), `${ASKED.map(({ call }) => answer(call)).join(', ')}; a call of no tool: ${refused}`)
}
