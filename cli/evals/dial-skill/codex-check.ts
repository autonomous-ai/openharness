// npx tsx evals/dial-skill/codex-check.ts home DIR: makes the eval's home, and prints the path it has.
// npx tsx evals/dial-skill/codex-check.ts stub: serves the free pass's model on 127.0.0.1, until Ctrl-C or for 30 minutes.
// npx tsx evals/dial-skill/codex-check.ts <sandbox | prompt | setup>: one free check with the real Codex, on a stub: a line a
// claim; exit 1 when one is not shown or it failed, 2 when it cannot be asked, 6 when what it left is not to be touched.
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Claim } from './checks/claim.js'
import { killAgents } from './lib/agents.js'
import { Refused } from './lib/codex.js'
import { makeHome } from './lib/codexHome.js'
import { passScript, startStub } from './lib/codexStub.js'
import { scrub } from './lib/stage.js'
import { realCodex } from './testing/realCodex.js'

const USAGE = 'usage: npx tsx evals/dial-skill/codex-check.ts <home DIR | stub | sandbox | prompt | setup>'
/** Each is checks/<name>.ts. The two that start the runner are their specs' alone. */
const CHECKS = ['sandbox', 'prompt', 'setup']
const STUB_MS = 30 * 60_000
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** Where a check's homes lie, which this Mac shares. The first is no folder a sandbox opens by itself. */
const SHARED = ['/private/var/tmp', '/private/tmp'] as const
const WORK = 'work-'

type Say = (line: string) => void

interface Check {
  run(out: Say): Promise<Claim[]>
  /** The claims nothing can be a control of. Any other without one is not shown. */
  NO_CONTROL?: readonly string[]
}

export async function main(args: string[], out: Say, err: Say, checks = join(import.meta.dirname, 'checks')): Promise<number> {
  try {
    return await asked(args, out, err, checks)
  } catch (error) {
    err(failed(error))
    return 1
  }
}

async function asked([name, ...rest]: string[], out: Say, err: Say, checks: string): Promise<number> {
  if (name === 'home' && rest.length === 1) return home(rest[0]!, out, err)
  if (name === 'stub' && rest.length === 0) return serve(out, err)
  const check = name !== undefined && rest.length === 0 ? await load(name, checks) : null
  if (check) return run(check, out, err)
  err(USAGE)
  return 2
}

function home(dir: string, out: Say, err: Say): number {
  try {
    out(makeHome(dir))
    return 0
  } catch (error) {
    err(error instanceof Refused ? error.message : 'the home could not be made')
    return 2
  }
}

async function serve(out: Say, err: Say): Promise<number> {
  const stub = await startStub({ script: passScript })
  const outside = listen()
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<void>((done) => { timer = setTimeout(done, STUB_MS) })
  out(`stub · ${stub.stub.base}`)
  const ended = await Promise.race([outside.said, late])
  clearTimeout(timer)
  await stub.close()
  outside.off()
  if (!ended?.failed) return 0
  err(ended.line)
  return 1
}

/** The first that ends it from outside, until `off`: a signal, or an error that nobody waits for, as a stub's handler throws
 *  one, or a pipe that nobody reads. */
function listen(): { said: Promise<{ line: string; failed: boolean }>; off(): void } {
  const heard: [string, (error: unknown) => void][] = []
  const said = new Promise<{ line: string; failed: boolean }>((done) => {
    for (const signal of SIGNALS) heard.push([signal, () => done({ line: `stopped · ${signal}`, failed: false })])
    heard.push(['uncaughtException', (error) => done({ line: failed(error), failed: true })])
  })
  for (const [name, on] of heard) process.on(name, on)
  return { said, off: () => { for (const [name, on] of heard) process.off(name, on) } }
}

/** A check by its name, or null where none has it. */
async function load(name: string, checks: string): Promise<Check | null> {
  const file = join(checks, `${name}.ts`)
  if (!CHECKS.includes(name) || !existsSync(file)) return null
  const check = await import(pathToFileURL(file).href) as Partial<Check>
  return typeof check.run === 'function' ? check as Check : null
}

/** Runs a check in a temp folder of its own, which every home it makes lies in or beside. After a fault that is somebody
 *  else's, or an end from outside, what it made stays: who was in it may be there still. */
async function run(check: Check, out: Say, err: Say): Promise<number> {
  const before = made()
  const folder = mkdtempSync(join(SHARED[0], WORK))
  const { TMPDIR = '' } = process.env
  process.env.TMPDIR = folder
  // A claim is one line, and none holds what is the person's.
  const plain = (line: string): string => scrub(line.replaceAll(userInfo().homedir, '~'), { root: folder }).replace(/\s*\n\s*/g, ' ')
  const outside = listen()
  let cut = false
  const stopped = outside.said.then(({ line }) => {
    killAgents()
    cut = true
    throw Object.assign(new Error(line), { exit: 6 })
  })
  let exit: number
  try {
    exit = await Promise.race([claims(check, (line) => out(plain(line))), stopped])
  } catch (error) {
    exit = exitOf(error)
    err(exit === 1 ? failed(error) : plain((error as Error).message))
  }
  // What is in a session of its own is on no list, and its check has not ended it.
  if (cut) err('may still run · what it started')
  process.env.TMPDIR = TMPDIR
  let stays = exit === 6
  try {
    if (!stays) rmSync(folder, { recursive: true, force: true })
  } catch (error) {
    err(failed(error))
    stays = true
    exit ||= 1
  }
  if (stays) for (const path of made()) if (!before.includes(path)) err(`left · ${path}`)
  outside.off()
  return exit
}

async function claims(check: Check, out: Say): Promise<number> {
  const { ok, why } = await realCodex()
  if (!ok) throw new Refused(2, why)
  const all = await check.run(out)
  if (all.length === 0) out('not shown · no claim was made')
  let shown = all.length > 0
  for (const claim of all) {
    const { name, control, detail } = claim
    const holds = claim.shown && control === 'fired'
    const none = control === 'none' && check.NO_CONTROL?.includes(name) === true
    out(none ? `no control · ${name} · ${detail}` : `${holds ? 'shown' : 'not shown'} · ${name} · control ${control} · ${detail}`)
    shown &&= holds || none
  }
  return shown ? 0 : 1
}

/** Every folder of a check's kind in what this Mac shares. */
function made(): string[] {
  return SHARED.flatMap((dir) => readdirSync(dir).filter((name) => name.startsWith(WORK)).map((name) => join(dir, name)))
}

/** A refusal's exit code; 1 for an error nobody named. */
function exitOf(error: unknown): number {
  const exit = (error as { exit?: unknown } | null)?.exit
  return typeof exit === 'number' && exit > 1 ? exit : 1
}

/** An error by its code or its kind: what it says may hold a path. */
function failed(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown }
  return `failed · ${[code, name].find((word): word is string => typeof word === 'string' && /^\w+$/.test(word)) ?? 'error'}`
}

// A check that a signal stopped has not ended, and one that failed may wait for something still: it goes at once, so neither
// holds it or goes on to a next run.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) process.exit(await main(process.argv.slice(2), console.log, console.error))
