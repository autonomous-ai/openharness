/**
 * `harness chief model`: the person's own model of each of Chief's minds (shared/ownModel.ts), for Harness Device's window. The key comes on
 * stdin alone, never as an argument, and is never printed: what is shown of it is whether there is one. Every answer is one JSON line.
 *
 *   harness chief model                  each mind: theirs or ours, its address and model, and whether a key is here
 *   harness chief model test <mind>      stdin {"url","model","key"}: one small call to that address, and what came of it
 *   harness chief model set <mind>       the same test, then what passed is saved, on every computer of theirs
 *   harness chief model clear <mind>     back to Harness's model
 *
 * Without a key on stdin the key saved for that same address is used: a new address asks for one again.
 */
import { env } from '../config/env.js'
import { askDevices } from '../devices/listenerClient.js'
import { chiefFolder } from './folder.js'
import { addressOf, chosenOf, isKey, isModel, MINDS, readOwn, readOwnState, type Chosen, type Mind, type OwnModels, type OwnState } from './shared/ownModel.js'

/** What a test came to, as the window words it. */
export type Tested = 'passed' | 'https' | 'unreachable' | 'key' | 'model' | 'format'

const TEST_MS = 15_000
const STDIN_BYTES = 2_048
const ASK_MS = 15_000

export interface ModelCommandDeps {
  folder: () => string | null
  out: (line: string) => void
  stdin: () => Promise<string>
  /** The devices process's answer; 'none' where it does not run. */
  ask: (message: { type: string } & Record<string, unknown>) => Promise<Record<string, unknown> | number | null | 'none'>
  fetch: typeof fetch
}

const real = (): ModelCommandDeps => ({
  folder: chiefFolder,
  out: console.log,
  async stdin() {
    let text = ''
    for await (const piece of process.stdin) { text += String(piece); if (text.length > STDIN_BYTES) break }
    return text
  },
  async ask(message) {
    let why = ''
    const answer = await askDevices(env.ADAPTER_DATA_DIR, message, { timeoutMs: ASK_MS, maxBytes: 256, why: (said) => { why = said } })
    return why === 'no listener' ? 'none' : answer
  },
  fetch: (...args) => fetch(...args),
})

export const MODEL_USAGE = `Usage: harness chief model
       harness chief model test|set|clear <talk|ideas|think>

Shows or sets your own model for each part of Chief. test and set read {"url","model","key"} on stdin.`

export async function runModelCommand(args: string[], given: Partial<ModelCommandDeps> = {}): Promise<number> {
  const deps = { ...real(), ...given }, { out } = deps, [verb, name] = args, mind = MINDS.find((one) => one === name)
  const folder = deps.folder()
  if (!folder) { out(JSON.stringify({ error: 'signed out' })); return 1 }
  const models = readOwn(folder)
  if (!verb) { out(JSON.stringify(shown(models, readOwnState(folder)))); return 0 }
  if (!mind || args.length !== 2 || !['test', 'set', 'clear'].includes(verb)) { out(MODEL_USAGE); return 2 }
  if (verb === 'clear') return saved(deps, await deps.ask({ type: 'chiefOwnModel', mind, gone: true }))
  const chosen = await read(deps, models, mind)
  if (typeof chosen === 'string') { out(JSON.stringify({ test: chosen })); return 1 }
  const test = await tested(chosen, deps.fetch)
  if (verb === 'test' || test !== 'passed') { out(JSON.stringify({ test })); return test === 'passed' ? 0 : 1 }
  // What passed is what is saved: the key only where it was given, the one here staying with its own address.
  const sent = await deps.ask({ type: 'chiefOwnModel', mind, url: chosen.url, model: chosen.model, ...(chosen.given && { key: chosen.key }) })
  return saved(deps, sent, { test })
}

/** Each mind as the window shows it: no key, only whether one is here; and how it does on this computer, where it does not answer, or its
 *  key has not come here yet ('waiting': no new key is asked for then). */
type Shown = { own: false } | { own: true; url: string; model: string; key: boolean; state?: OwnState | 'waiting' }
function shown(models: OwnModels, states: Partial<Record<Mind, OwnState>>): Record<Mind, Shown> {
  const each = (mind: Mind): Shown => {
    const chosen = chosenOf(models, mind)
    if (!chosen) return { own: false }
    const state = chosen.key === undefined ? 'waiting' : states[mind]
    return { own: true, url: chosen.url, model: chosen.model, key: chosen.key !== undefined, ...(state && { state }) }
  }
  return { talk: each('talk'), ideas: each('ideas'), think: each('think') }
}

/** What stdin gives, with the key saved for that address where none is given; or what is wrong with it. */
async function read(deps: ModelCommandDeps, models: OwnModels, mind: Mind): Promise<(Chosen & { key: string; given: boolean }) | Tested> {
  let read: Record<string, unknown>
  try { read = JSON.parse(await deps.stdin()) as Record<string, unknown> } catch { return 'format' }
  const url = addressOf(read.url), { model, key } = read
  if (!url) return 'https'
  if (!isModel(model)) return 'model'
  if (key !== undefined) return isKey(key) ? { url, model, key, given: true } : 'key'
  const here = chosenOf(models, mind)
  return here?.url === url && here.key !== undefined ? { url, model, key: here.key, given: false } : 'key'
}

/** One small call, as each mind makes them: Anthropic's format, no redirect, the key in its header alone. */
export async function tested({ url, model, key }: Chosen & { key: string }, ask: typeof fetch = fetch): Promise<Tested> {
  let response: Response
  try {
    response = await ask(`${url}/v1/messages`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TEST_MS),
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] }),
    })
  } catch { return 'unreachable' }
  const body = await response.json().catch(() => undefined) as { type?: unknown; content?: unknown; error?: { type?: unknown; message?: unknown } } | undefined
  if (response.status === 401 || response.status === 403) return 'key'
  if (response.ok) return body?.type === 'message' && Array.isArray(body.content) ? 'passed' : 'format'
  const isTheirs = body?.type === 'error' && typeof body.error?.type === 'string'
  if (isTheirs && body.error!.type === 'authentication_error') return 'key'
  if (isTheirs && (body.error!.type === 'not_found_error' || response.status === 400) && /model/i.test(String(body.error!.message ?? ''))) return 'model'
  return 'format'
}

function saved(deps: ModelCommandDeps, answer: Awaited<ReturnType<ModelCommandDeps['ask']>>, more: object = {}): number {
  const ok = answer !== 'none' && answer !== null && typeof answer === 'object' && answer.ok === true
  deps.out(JSON.stringify({ ...more, saved: ok, ...(answer === 'none' && { why: 'Harness is not running here: start it with harness start' }) }))
  return ok ? 0 : 1
}
