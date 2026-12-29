/**
 * A Codex conversation moved between a grid and the own login, forked while no client holds it.
 *
 * A fork keeps the instructions saved in the conversation (`core/src/session/mod.rs`: config, then history, then the
 * model's own). An OpenAI model's say "call functions.exec"; a grid model has no such tool, so it calls it, Codex answers
 * `unsupported call: exec`, and the turn never ends. So the fork starts with the instructions Codex gives the
 * destination model in a new conversation. They stay in the new thread's metadata, so the pane's plain `codex resume`
 * needs no extra flags. The history and the source conversation are not touched.
 *
 * No signal of Harness's ends the two a move starts, `codex app-server` and `codex debug models`: Codex renews a login that
 * is due while it runs. No real login has been seen lost by any of this. So both are started by lib/engineProcess.ts, and the
 * server ends by itself once its input is closed. A fork that worked is answered only then: while the server lives, a second
 * Codex's resume of the fork is refused, so the pane must not start. A failure is said at once, as the plain fork
 * the retarget goes on in resumes nothing the server holds. One that never ends is named in the log, and no move starts
 * beside it.
 */
import { createInterface } from 'node:readline'
import { startEngine, type EngineProcess } from '../../lib/engineProcess.js'
import gridInstructions from './gridInstructions.json' with { type: 'json' }

/** How long a request, or the catalog's read, has to answer. */
const REQUEST_MS = 30_000
/** How long the server has to end after its fork. With four steps of REQUEST_MS it must stay inside PROVIDER_MOVE_WAIT_MS. */
const END_MS = 10_000
/** Still running so long after its input was closed, one is left. The catalog's read has no input: after its start. */
const LEFT_MS = 60_000
/** Those left. While there is one no move starts, so they do not add up with each retarget. */
const left = new Set<EngineProcess>()

/**
 * Codex 0.166 advertises `exec` in the conversation it resumes but does not declare it as a tool on a
 * grid. A model following that habit calls it, Codex answers `unsupported call: exec`, and the turn
 * never ends. A person's request is one turn and the history still shows the old tool, so the only
 * place a grid move can say otherwise is the instructions the fork starts with.
 */
export const GRID_SHELL_INSTRUCTION =
  '\n\nThe shell tool on this provider is `exec_command`. Do not call `exec`: it does not exist here, and a call to it fails the turn. Run shell commands with `exec_command` directly.'

export interface CodexMove {
  sessionId: string
  toGrid: boolean
  /** The launch's own arguments: its `-c` pairs select the provider, its `-m` the model. */
  args: readonly string[]
  /** The full argv for these Codex arguments: on Windows an npm shim's batch file cannot be spawned (lib/windows/launch.ts). */
  argv: (args: readonly string[]) => string[]
  env: NodeJS.ProcessEnv
  cwd?: string
  start?: typeof startEngine
}

/** `-c` pairs and the model from a pane's argv. `codex app-server` takes `-c` but refuses `-m`. */
export function appServerArgs(args: readonly string[]): { config: string[]; model: string | null } {
  const config: string[] = []
  let model: string | null = null
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c' && args[i + 1] !== undefined) config.push('-c', args[++i])
    else if (args[i] === '-m' && args[i + 1] !== undefined) model = args[++i]
  }
  return { config, model }
}

function startCodex({ argv, args, env, start = startEngine }: CodexMove, command: readonly string[], stdin: 'pipe' | 'ignore'): EngineProcess {
  const [file, ...rest] = argv([...command, ...appServerArgs(args).config])
  return start({ file: file!, args: rest, env, stdin, stdout: 'pipe', stderr: 'ignore' })
}

/** Says when it is left, and when one left has ended. */
function watchEnd(engine: EngineProcess): void {
  const { pid, ended } = engine
  const leaving = setTimeout(() => {
    left.add(engine)
    console.log(`[retarget] codex left running · pid ${pid}`)
  }, LEFT_MS).unref()
  void ended.then(() => {
    clearTimeout(leaving)
    if (left.delete(engine)) console.log(`[retarget] codex ended · pid ${pid}`)
  })
}

/** The instructions Codex's catalog gives a model. Null for a model it does not list, or a Codex with no such command. */
async function catalogInstructions(move: CodexMove, slug: string): Promise<string | null> {
  let engine: EngineProcess
  try { engine = startCodex(move, ['debug', 'models'], 'ignore') } catch { return null }
  const { child, child: { stdout } } = engine
  // Out of fds, nothing started.
  if (!stdout) return null
  watchEnd(engine)
  const output = await new Promise<string>((resolve) => {
    let text = ''
    const collect = (chunk: string) => { text += chunk }
    const done = () => {
      clearTimeout(timer)
      // Whatever it still prints is read and dropped: a full pipe would hold its end.
      stdout.off('data', collect).resume()
      resolve(text)
    }
    const timer = setTimeout(done, REQUEST_MS)
    // Decoded as one text: a character can be cut between two reads.
    stdout.setEncoding('utf8').on('data', collect)
    child.once('error', done)
    child.once('close', done)
  })
  try {
    const card = JSON.parse(output).models?.find((entry: { slug?: string }) => entry.slug === slug)
    return typeof card?.base_instructions === 'string' ? card.base_instructions : null
  } catch { return null }
}

function appServer(move: CodexMove) {
  const engine = startCodex(move, ['app-server'], 'pipe')
  const { child, child: { stdin, stdout }, ended } = engine
  // Out of fds, nothing started.
  if (!stdin || !stdout) throw new Error('Codex could not be started')
  let next = 1
  const waiting = new Map<number, { resolve(result: any): void; reject(error: Error): void }>()
  /** Why it answers no more: what is asked after that fails at once too. */
  let gone: Error | undefined
  const fail = (error: Error) => {
    gone = error
    for (const entry of waiting.values()) entry.reject(error)
    waiting.clear()
  }
  child.on('error', fail)
  child.on('exit', () => fail(new Error('Codex exited during the move')))
  const lines = createInterface({ input: stdout })
  // They give the output's error again, which unheard would end this process: the request's 30 s say so.
  lines.on('error', () => {})
  lines.on('line', (line) => {
    let message: any
    try { message = JSON.parse(line) } catch { return }
    const entry = typeof message.id === 'number' ? waiting.get(message.id) : undefined
    if (!entry) return
    waiting.delete(message.id)
    if (message.error) entry.reject(new Error(String(message.error.message ?? 'Codex refused the request')))
    else entry.resolve(message.result)
  })
  const request = (method: string, params: Record<string, unknown>) => new Promise<any>((resolve, reject) => {
    if (gone) return reject(gone)
    const id = next++
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`Codex did not answer ${method}`)) }, REQUEST_MS)
    waiting.set(id, {
      resolve: (result) => { clearTimeout(timer); resolve(result) },
      reject: (error) => { clearTimeout(timer); reject(error) },
    })
    stdin.write(`${JSON.stringify({ id, method, params })}\n`)
  })
  return {
    request,
    notify: (method: string) => stdin.write(`${JSON.stringify({ method })}\n`),
    close() {
      stdin.end()
      lines.close()
      // Whatever it still writes is read and dropped: a full pipe would hold its end.
      stdout.resume()
      watchEnd(engine)
    },
    /** Whether it has ended within [ms]. The timer keeps this process until then: nothing of the engine's does. */
    ends: (ms: number) => new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms)
      void ended.then(() => { clearTimeout(timer); resolve(true) })
    }),
  }
}

/** Returns the new conversation's id, ready for `codex resume`. Throws, having left the source as it was. */
export async function moveCodexConversation(move: CodexMove): Promise<string> {
  if (left.size > 0) throw new Error('A Codex of an earlier move is still running')
  const server = appServer(move)
  let threadId: unknown
  try {
    await server.request('initialize', { clientInfo: { name: 'harness', version: '1' } })
    server.notify('initialized')
    const { model } = appServerArgs(move.args)
    // The launch's model, or the fork asks the new provider for the one the conversation was on.
    const params: Record<string, unknown> = { threadId: move.sessionId, ...(model ? { model } : {}), ...(move.cwd ? { cwd: move.cwd } : {}) }
    if (move.toGrid) {
      params.baseInstructions = gridInstructions.instructions + GRID_SHELL_INSTRUCTION
    } else {
      const listed = await server.request('model/list', { includeHidden: true })
      const slug = model ?? listed?.data?.find((entry: { isDefault?: boolean }) => entry.isDefault)?.model
      const instructions = typeof slug === 'string' ? await catalogInstructions(move, slug) : null
      if (instructions) params.baseInstructions = instructions
    }
    const forked = await server.request('thread/fork', params)
    threadId = forked?.thread?.id
    if (typeof threadId !== 'string') throw new Error('Codex returned no conversation id for the fork')
  } finally { server.close() }
  if (!await server.ends(END_MS)) throw new Error('Codex did not end after the fork')
  return threadId
}
