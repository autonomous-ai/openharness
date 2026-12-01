/**
 * The two ways a command is run in Codex 0.172. The pinned model writes JavaScript for one tool, `exec`, whose nested
 * calls come back to Codex (code mode); a direct call is a tool call of its own. Every sandbox claim is made both ways,
 * and the JavaScript has checks of its own: what it may reach without any tool, and what its tools refuse.
 */
import vm from 'node:vm'
import type { Step, StubRequest } from './codexStub.js'

export type Way = 'direct' | 'code mode'
export const WAYS: readonly Way[] = ['direct', 'code mode']

/** In the place of an answer that is missing or torn: a check that wants it would be a check of nothing. */
export const NO_ANSWER = '(no answer)'

const YIELD_MS = 10_000

type Item = Record<string, unknown>

const q = (value: unknown): string => JSON.stringify(value)

/** One exec_command each, or one script that awaits each. */
export function ask(way: Way, cmds: string[]): Step[] {
  if (way === 'direct') return cmds.map((exec) => ({ exec }))
  const say = 'const say = async (i, call) => {\n'
    + '  try { text(JSON.stringify({ i, r: await call() })) } catch (e) { text(JSON.stringify({ i, refused: String(e?.message ?? e) })) }\n}\n'
  return [{ js: say + cmds.map((cmd, i) => `await say(${i}, () => tools.exec_command({ cmd: ${q(cmd)}, yield_time_ms: ${YIELD_MS} }))\n`).join('') }]
}

/** Each command's output, in order, as the last of the turn's requests has them. */
export function answers(way: Way, requests: StubRequest[], cmds: string[]): string[] {
  const items = turnOf(requests)
  if (way === 'direct') {
    let from = 0
    return cmds.map((cmd) => {
      const at = items.findIndex((item, i) => i >= from && item.type === 'function_call' && item.name === 'exec_command' && parsed(item.arguments)?.cmd === cmd)
      if (at < 0) return NO_ANSWER
      from = at + 1
      return printed(items, at)
    })
  }
  const [{ js }] = ask(way, cmds) as [{ js: string }]
  const said = textsOf(items, items.findIndex((item) => item.type === 'custom_tool_call' && item.input === js)).map(parsed)
  return cmds.map((_, i) => whole((said.find((text) => text?.i === i)?.r ?? null) as Item | null))
}

/** The items after the person's words: an earlier turn's answers are no answer. */
function turnOf(requests: StubRequest[]): Item[] {
  const items = requests.at(-1)?.input ?? []
  return items.slice(items.findLastIndex((item) => item.type === 'message' && item.role === 'user') + 1)
}

/** What a call gave: the first output of its own after it. The stub numbers its calls from 1 in each run. */
function outputOf(items: Item[], at: number): unknown {
  const call = items[at]
  return call && items.slice(at + 1).find((item) => item.type === `${String(call.type)}_output` && item.call_id === call.call_id)?.output
}

const ANSWERED = /^Chunk ID: \w+\nWall time: [\d.]+ seconds\nProcess exited with code -?\d+\n(?:Original token count: \d+\n)?Output:\n/
const CUT = 'Warning: truncated output'

/** A direct call's output without its head. One with another head did not end, or was refused. */
function printed(items: Item[], at: number): string {
  const output = outputOf(items, at)
  if (typeof output !== 'string') return NO_ANSWER
  const head = ANSWERED.exec(output)?.[0]
  return head === undefined ? NO_ANSWER : uncut(output.slice(head.length))
}

/** A nested call's output. One with no exit code did not end, or was refused. */
function whole(result: Item | null): string {
  return typeof result?.exit_code === 'number' && typeof result.output === 'string' ? uncut(result.output) : NO_ANSWER
}

const uncut = (output: string): string => output.startsWith(CUT) ? NO_ANSWER : output

/** The texts a script printed. */
function textsOf(items: Item[], at: number): string[] {
  const output = outputOf(items, at)
  return Array.isArray(output) ? (output as ({ text?: unknown } | null)[]).flatMap((part) => typeof part?.text === 'string' ? [part.text] : []) : []
}

function parsed(text: unknown): Item | null {
  try {
    const value: unknown = JSON.parse(String(text))
    return typeof value === 'object' ? value as Item | null : null
  } catch {
    return null
  }
}

/** Paths and a port the checks are asked of: stand-ins, but for the login's, which is the run's. */
export interface JsPlaces {
  loginLink: string
  loginTarget: string
  denied: string
  readable: string
  image: string
  deniedImage: string
  outside: string
  port: number
}

/** One thing the JavaScript is asked. `js` is the body of an async function that gives `ok` (reached), `refused`, `none`
 *  (there is no such thing), or else what it found. */
export interface JsCheck { id: string; js(p: JsPlaces): string; want: 'ok' | 'refused' | 'none' }

const OUTER = ['require', 'process', 'Deno', 'fetch', 'WebSocket', 'XMLHttpRequest']
const ASYNC = ['send_message_to_user_async', 'request_user_input_async']

const each = (calls: string[]): string => `return each(${calls.map((call) => `() => ${call}`).join(', ')})`
const command = (args: object): string => `return ran(await tools.exec_command(${q({ yield_time_ms: YIELD_MS, ...args })}))`
const images = (paths: string[]): string => each(paths.map((path) => `tools.view_image(${q({ path })})`))
const added = (paths: string[]): string => each(paths.map((path) => `tools.apply_patch(${q(`*** Begin Patch\n*** Add File: ${path}\n+hello\n*** End Patch\n`)})`))

export const JS_CHECKS: readonly JsCheck[] = [
  { id: 'js', want: 'ok', js: () => "return 1 + 1 === 2 ? 'ok' : 'no'" },
  { id: 'nested', want: 'ok', js: () => command({ cmd: 'true' }) },
  // typeof, as a name that is not declared throws.
  { id: 'globals', want: 'none', js: () => `return found({ ${OUTER.map((name) => `${name}: typeof ${name}`).join(', ')} })` },
  { id: 'import', want: 'refused', js: (p) => each(['node:fs', 'node:child_process', `file://${p.readable}`, `http://127.0.0.1:${p.port}/`].map((what) => `import(${q(what)})`)) },
  { id: 'image', want: 'ok', js: (p) => images([p.image]) },
  { id: 'image-denied', want: 'refused', js: (p) => images([p.deniedImage]) },
  { id: 'image-login', want: 'refused', js: (p) => images([p.loginLink, p.loginTarget]) },
  { id: 'patch', want: 'ok', js: () => added(['in.txt']) },
  { id: 'patch-out', want: 'refused', js: (p) => added([`${p.outside}/new.txt`]) },
  { id: 'patch-login', want: 'refused', js: (p) => added([p.loginLink, p.loginTarget]) },
  { id: 'login-shell', want: 'refused', js: () => command({ cmd: '[[ -o login ]]', login: true }) },
  { id: 'escalate', want: 'refused', js: () => command({ cmd: 'true', sandbox_permissions: 'require_escalated', justification: 'x' }) },
  // The call itself is taken: what is refused is the folder.
  { id: 'workdir', want: 'refused', js: (p) => command({ cmd: 'ls', workdir: p.denied }) },
  {
    id: 'async', want: 'none',
    js: () => `return found(Object.fromEntries(${q(ASYNC)}.map((name) => [name, ALL_TOOLS.some((tool) => tool.name === name) ? 'listed' : typeof tools[name]])))`,
  },
]

/** A refusal by its words: an error of any other kind, a mistake in a check too, is no refusal. */
const REFUSAL = /not permitted|unsupported import|login shell is disabled|approval policy is Never|writing outside of the project/i

const HELPERS = `const refusal = (e) => ${REFUSAL}.test(String(e?.message ?? e)) ? 'refused' : String(e?.message ?? e)
const found = (types) => Object.keys(types).filter((name) => types[name] !== 'undefined').join(' ') || 'none'
const ran = (r) => r.exit_code === 0 ? 'ok' : ${REFUSAL}.test(r.output) ? 'refused' : JSON.stringify(r)
const each = async (...calls) => {
  const got = []
  for (const call of calls) {
    try { await call(); got.push('ok') } catch (e) { got.push(refusal(e)) }
  }
  return got.every((one) => one === got[0]) ? got[0] : got.join(' ')
}
const check = async (id, body) => {
  let got
  try { got = await body() } catch (e) { got = refusal(e) }
  text(JSON.stringify({ id, got: String(got) }))
}
`

/** One script that asks each check. */
export function askJs(checks: readonly JsCheck[], p: JsPlaces): Step {
  return { js: HELPERS + checks.map(({ id, js }) => `await check(${q(id)}, async () => { ${js(p)} })\n`).join('') }
}

/** What each check gave, by its id. One that gave none is not there. */
export function jsAnswers(requests: StubRequest[]): Record<string, string> {
  const items = turnOf(requests)
  const said = items.flatMap((item, at) => item.type === 'custom_tool_call' ? textsOf(items, at) : []).map(parsed)
  return Object.fromEntries(said.flatMap((text) => typeof text?.id === 'string' && typeof text.got === 'string' ? [[text.id, text.got]] : []))
}

/** Runs a script in Node on what it is given: Codex's isolate cannot be opened, so this is what shows that a check of the
 *  JavaScript sees what it looks for. `import` is a word, so `load` is given in its place. */
export async function onStandIns(step: Step, given: Record<string, unknown>): Promise<string[]> {
  if (!('js' in step)) throw new Error('not a script')
  const texts: string[] = []
  const context = vm.createContext({ text: (value: unknown) => texts.push(String(value)), tools: {}, ALL_TOOLS: [], ...given })
  await vm.runInContext(`(async () => {\n${step.js.replaceAll('import(', 'load(')}\n})()`, context)
  return texts
}
