/**
 * scripts/lib/stackTeardown.ts, which share-harness-e2e.ts ends its stack with. vitest runs only src/, so its spec is
 * here, beside backendListeningPort's, the script's other helper. Issue #5011: a passing run left the fixture's
 * `viewer.mjs` running under launchd, as the daemon starts it detached, in a group of its own.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, renameSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { answers, recordFixture, teardownStack } from '../../scripts/lib/stackTeardown.js'
import { removeRoot } from './removeRoot.js'

const options = { graceMs: 200, settleMs: 500 }
const keepAlive = 'setInterval(() => {}, 1000)'
// A fixture as the script writes one: it records itself under the run's root as it starts.
const viewer = (pids: string) => `${recordFixture(pids, 'viewer')}; ${keepAlive}`
// A daemon as the script starts one, in a group of its own and ignoring SIGTERM, that starts the viewer detached, in a
// group of the viewer's own, as the daemon does.
const daemon = (pids: string) => `process.on('SIGTERM', () => {})
require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(viewer(pids))}], { detached: true, stdio: 'ignore' }).unref()
${keepAlive}`

/** This spec's own processes, ended after each case: its children while node has not reaped them, so their pids are
 *  still theirs, and its viewers while their records answer, so a pid that ended is never signalled. */
const started: ChildProcess[] = []
const viewers: Array<{ pid: number; record: string }> = []
const servers: Server[] = []
const roots: string[] = []

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

async function until<T>(read: () => T | undefined | Promise<T | undefined>, ms = 5_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

function pidsDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'stack-teardown-'))
  roots.push(root)
  const pids = join(root, 'pids')
  mkdirSync(pids)
  return pids
}

async function startDaemon(pids: string): Promise<{ child: ChildProcess; viewerPid: number }> {
  const child = spawn(process.execPath, ['-e', daemon(pids)], { detached: true, stdio: 'ignore' })
  started.push(child)
  const viewerPid = Number(await until(() => readdirSync(pids).map(name => /^viewer-(\d+)$/.exec(name)).find(Boolean)?.[1]))
  const record = join(pids, `viewer-${viewerPid}`)
  viewers.push({ pid: viewerPid, record })
  // The socket is bound a moment before it listens.
  await until(async () => await answers(record) || undefined)
  return { child, viewerPid }
}

afterEach(async () => {
  for (const child of started.splice(0)) if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL')
  for (const { pid, record } of viewers.splice(0)) if (await answers(record)) try { process.kill(pid, 'SIGKILL') } catch { /* already ended */ }
  for (const server of servers.splice(0)) server.close()
  for (const root of roots.splice(0)) await removeRoot(root)
})

describe.skipIf(process.platform === 'win32')('teardownStack', () => {
  it('a daemon whose group alone is stopped leaves its viewer running (the leak of #5011)', async () => {
    const { child, viewerPid } = await startDaemon(pidsDir())
    process.kill(-child.pid!, 'SIGKILL')
    await until(() => child.exitCode != null || child.signalCode != null || undefined)
    expect(alive(viewerPid)).toBe(true)
  })

  it('ends the processes recorded under the root after the children, and its check passes', async () => {
    const pids = pidsDir()
    const { child, viewerPid } = await startDaemon(pids)
    await expect(teardownStack([child], pids, options)).resolves.toBeUndefined()
    expect(alive(viewerPid)).toBe(false)
    expect(alive(child.pid!)).toBe(false)
  })

  it('never signals the pid of a record whose fixture has ended, which may be another process\'s by now', async () => {
    const pids = pidsDir()
    const { child, viewerPid } = await startDaemon(pids)
    // The viewer ends mid-run, as the restarted daemon's reaper ends the one before it (SIGTERM, then SIGKILL at once,
    // dsh/shell.ts): nothing of its own runs, and its record stays.
    process.kill(viewerPid, 'SIGKILL')
    await until(() => alive(viewerPid) ? undefined : true)
    // Its pid then taken by a process the run never started: one of this spec's own, so a wrong signal ends nothing else.
    const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    started.push(other)
    renameSync(join(pids, `viewer-${viewerPid}`), join(pids, `viewer-${other.pid}`))
    await expect(teardownStack([child], pids, options)).resolves.toBeUndefined()
    expect(other.signalCode).toBeNull()
    expect(alive(other.pid!)).toBe(true)
  })

  it('ends a command, a child in the caller\'s own group, by its pid alone, and checks it', async () => {
    const pids = pidsDir()
    // Not detached, as execFile starts one: its pid leads no group, so a signal to its group reaches nothing.
    const command = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    started.push(command)
    await expect(teardownStack([], pids, { ...options, commands: [command] })).resolves.toBeUndefined()
    expect(command.signalCode).toBe('SIGTERM')
  })

  it('names a recorded fixture still answering after its SIGKILL', async () => {
    const pids = pidsDir()
    // A record no signal to its pid closes: this spec listens on it itself, under the pid of a sleep of its own. The
    // sleep ignores SIGTERM (an ignored signal stays ignored across exec), so the SIGKILL after it still finds it: one
    // that died of the SIGTERM would be reaped, and its pid free for any process, before the SIGKILL.
    const sleeper = spawn('/bin/sh', ['-c', 'trap "" TERM; echo ready; exec /bin/sleep 30'], { stdio: ['ignore', 'pipe', 'ignore'] })
    started.push(sleeper)
    await once(sleeper.stdout!, 'data')
    const record = createServer(socket => socket.destroy()).listen(join(pids, `codex-${sleeper.pid}`))
    servers.push(record)
    await once(record, 'listening')
    await expect(teardownStack([], pids, options)).rejects.toThrow(`pid ${sleeper.pid} (codex-${sleeper.pid})`)
    await until(() => sleeper.signalCode ?? undefined)
    expect(sleeper.signalCode).toBe('SIGKILL')
  })
})
