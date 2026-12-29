/**
 * A fake engine that also runs shell commands as an agent's shell tool does: a child of the engine, in its pane, so the
 * command's parents prove the pane (lib/callerPane.ts), as `harness browser` and `harness eye` need. An agent's pane
 * runs its engine, not a prompt, so a command is handed over as a file (`<id>.cmd`) in its pane's folder, and what it
 * does comes back beside it: `<id>.pid` once spawned, its stdout and stderr live in `<id>.out` and `<id>.err`, and
 * `<id>.json` {code, out, err} at its end. Only an engine in a pane takes them: the daemon's probes of an engine run in
 * none.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect } from 'vitest'
import type { LocalClient } from './client.js'
import { CLI_ROOT, type IsolatedDaemon, until } from './daemon.js'

export interface PaneRun { code: number; out: string; err: string }

/** Where the engine in [pane] takes the commands it runs. */
const commandsOf = (d: IsolatedDaemon, pane: string) => join(d.root, 'pane-commands', pane.replace(/\W/g, ''))

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

/** [script] (a Node executable's text) with the pane runner after its shebang. */
export function withPaneRunner(d: IsolatedDaemon, script: string): string {
  const runner = `
{
  const fs = require('node:fs')
  const { join } = require('node:path')
  const { spawn } = require('node:child_process')
  const pane = process.env.TMUX_PANE
  if (pane && process.stdin.isTTY) {
    const folder = join(${JSON.stringify(join(d.root, 'pane-commands'))}, pane.replace(/\\W/g, ''))
    fs.mkdirSync(folder, { recursive: true })
    // Written whole, so a reader never sees half of one.
    const put = (name, text) => { fs.writeFileSync(join(folder, name + '.part'), text); fs.renameSync(join(folder, name + '.part'), join(folder, name)) }
    const run = (id) => {
      const taken = join(folder, id + '.taken')
      const child = spawn('/bin/sh', ['-c', fs.readFileSync(taken, 'utf8')], { stdio: ['ignore', 'pipe', 'pipe'] })
      put(id + '.pid', String(child.pid))
      let out = '', err = ''
      child.stdout.on('data', (chunk) => { out += chunk; fs.appendFileSync(join(folder, id + '.out'), chunk) })
      child.stderr.on('data', (chunk) => { err += chunk; fs.appendFileSync(join(folder, id + '.err'), chunk) })
      child.on('close', (code) => put(id + '.json', JSON.stringify({ code, out, err })))
    }
    setInterval(() => {
      for (const name of fs.readdirSync(folder)) {
        if (!name.endsWith('.cmd')) continue
        const id = name.slice(0, -4)
        // Taken once: an engine that restarts in the same pane never runs a command twice.
        try { fs.renameSync(join(folder, name), join(folder, id + '.taken')) } catch { continue }
        run(id)
      }
    }, 100).unref()
  }
}
`
  const [shebang, ...rest] = script.split('\n')
  return [shebang, runner, ...rest].join('\n')
}

const paneOf = async (client: LocalClient, agentId: string): Promise<string> => {
  const agents = (await client.request<{ agents: Array<Record<string, any>> }>('agents_list', { includeStopped: true }, 30_000)).agents
  return String(agents.find((agent) => agent.id === agentId)?.tmuxPane ?? '')
}

/** `harness <args>` run by the agent in its own pane, from the run's bundle or the sources, with [env] set: its pid once
 *  spawned, its stderr so far, and its end. The command line execs, so the pid is the command's own. */
export function startInPane(d: IsolatedDaemon, client: LocalClient, agentId: string, args: string[], env: Record<string, string> = {}):
{ pid: Promise<number>; err(): string; done: Promise<PaneRun> } {
  const id = randomUUID()
  let folder: string | undefined
  const read = (ext: string): string | null => {
    if (!folder) return null
    try { return readFileSync(join(folder, `${id}.${ext}`), 'utf8') } catch { return null }
  }
  const handed = (async () => {
    const pane = await paneOf(client, agentId)
    expect(pane, 'the agent\'s pane').toMatch(/^%\d+$/)
    const at = commandsOf(d, pane)
    mkdirSync(at, { recursive: true })
    const bundle = process.env.E2E_BUNDLE_PATH
    const vars = Object.entries(env).map(([key, value]) => `${key}=${value}`)
    const harness = [...(vars.length ? ['env', ...vars] : []), process.execPath, ...(bundle ? [bundle] : ['--import', 'tsx', 'src/cli.ts']), ...args]
    writeFileSync(join(at, `${id}.part`), `cd ${quote(CLI_ROOT)} && exec ${harness.map(quote).join(' ')}`)
    renameSync(join(at, `${id}.part`), join(at, `${id}.cmd`))
    folder = at
  })()
  const what = `harness ${args.join(' ')}`
  const done = handed.then(() => until(`${what} to end in the agent's pane`, () => {
    const ended = read('json')
    return ended === null ? null : JSON.parse(ended) as PaneRun
  }, 120_000, 100))
  const pid = handed.then(() => until(`${what} to start in the agent's pane`, () => {
    const spawned = read('pid')
    return spawned === null ? null : Number(spawned)
  }, 120_000, 50))
  // A test awaits what it needs: the pid only to kill the command, and not the end of one it killed. One it leaves
  // fails no later test.
  pid.catch(() => {})
  done.catch(() => {})
  return { pid, err: () => read('err') ?? '', done }
}

/** `harness <args>` run by the agent in its own pane: its exit code and output. */
export const inPane = (d: IsolatedDaemon, client: LocalClient, agentId: string, args: string[], env?: Record<string, string>): Promise<PaneRun> =>
  startInPane(d, client, agentId, args, env).done
