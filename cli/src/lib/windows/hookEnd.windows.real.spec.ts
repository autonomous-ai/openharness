// notify.mjs ends by itself on the route only Windows has, a named pipe to the daemon (#5784). hookNotify.spec.ts runs
// the same ends over a Unix socket and fakes the pipe; this is the one run over a real pipe. Under STUCK_EXIT, where
// process.exit never returns, a hook that still calls it is killed.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeDaemonRecord } from '../daemonRecord.js'
import { listenLocalSocket } from '../localSocket.js'
import { STUCK_EXIT } from './__fixtures__/stuckExit.js'
import { newPipePath } from './pipeAuth.js'

const HOOK = fileURLToPath(new URL('../../../hook/notify.mjs', import.meta.url))
const cleanup: Array<() => unknown> = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

/** A stand-in daemon, as hookCaller.windows.real.spec.ts builds it: a data folder with its token and the record of a real
 *  pipe served here, keeping each request's path. Unanswered, it reads each request and never answers it. */
async function daemon(answered: boolean): Promise<{ data: string; port: number; paths: string[] }> {
  const data = mkdtempSync(join(tmpdir(), 'hook-end-'))
  cleanup.push(() => rmSync(data, { recursive: true, force: true }))
  const token = randomBytes(32), pipe = newPipePath()
  writeFileSync(join(data, 'daemon-token'), `${token.toString('hex')}\n`)
  const paths: string[] = []
  const served = await listenLocalSocket((req: IncomingMessage, res: ServerResponse) => {
    req.resume()
    req.on('end', () => {
      paths.push(req.url ?? '')
      if (answered) res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    })
  }, pipe, { token })
  cleanup.push(served.close)
  // The record names a port as well as the pipe; a holder keeps that port this run's.
  const holder = createServer((_req, res) => { res.end('{}') })
  await new Promise<void>((resolve) => { holder.listen(0, '127.0.0.1', resolve) })
  cleanup.push(() => new Promise<void>((resolve) => { holder.closeAllConnections(); holder.close(() => resolve()) }))
  const port = (holder.address() as AddressInfo).port
  writeDaemonRecord(data, port, port, { pipe, pid: process.pid })
  return { data, port, paths }
}

/** hookCaller.windows.real.spec.ts's hookEnv(): outside any pane, with no endpoint of the runner's own and none of the
 *  editor's or terminal's variables the hook names an app by on Windows. */
function hookEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HARNESS_HOOK_DEADLINE_MS: '30000' }
  for (const name of ['TMUX', 'TMUX_PANE', 'HARNESS_PANE', 'ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'OPENAI_API_BASE',
    'VSCODE_PID', 'VSCODE_IPC_HOOK', 'VSCODE_GIT_ASKPASS_NODE', 'ALACRITTY_LOG', 'WT_SESSION']) delete env[name]
  return env
}

/** Runs the hook under STUCK_EXIT with [input] on its stdin, killed by its pid 30 s after its start. */
async function runHook(data: string, port: number, input: Record<string, unknown>, engine?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const hook = spawn(process.execPath, ['--import', STUCK_EXIT, HOOK, '--port', String(port), '--data-dir', data,
    ...(engine ? ['--engine', engine] : [])], { env: hookEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const bound = setTimeout(() => { process.kill(hook.pid!, 'SIGKILL') }, 30_000)
  let stdout = '', stderr = ''
  hook.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
  hook.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  hook.stdin.end(JSON.stringify(input))
  const code = await new Promise<number | null>((resolve, reject) => {
    hook.on('error', reject)
    hook.on('close', resolve)
  })
  clearTimeout(bound)
  return { code, stdout, stderr }
}

const STOP = { hook_event_name: 'Stop', session_id: '22222222-2222-4222-8222-222222222222', cwd: 'C:\\work\\app' }

describe.runIf(process.platform === 'win32')('notify.mjs ends by itself over a real pipe, with process.exit stuck (#5784)', () => {
  it('a claude Stop outside a pane, answered', async () => {
    const { data, port, paths } = await daemon(true)
    expect(await runHook(data, port, STOP)).toEqual({ code: 0, stdout: '', stderr: '' })
    await vi.waitFor(() => expect(paths).toEqual(['/api/hook/observed']), { timeout: 10_000 })
  }, 60_000)

  it('a claude Stop outside a pane, which the daemon takes and never answers', async () => {
    const { data, port, paths } = await daemon(false)
    expect(await runHook(data, port, STOP)).toEqual({ code: 0, stdout: '', stderr: '' })
    await vi.waitFor(() => expect(paths).toEqual(['/api/hook/observed']), { timeout: 10_000 })
  }, 60_000)

  it('a cursor stop outside a pane, answered, with its {} whole', async () => {
    const { data, port, paths } = await daemon(true)
    expect(await runHook(data, port, { hook_event_name: 'stop', session_id: 'cursor-session', status: 'completed' }, 'cursor'))
      .toEqual({ code: 0, stdout: '{}\n', stderr: '' })
    await vi.waitFor(() => expect(paths).toHaveLength(1), { timeout: 10_000 })
  }, 60_000)
})
