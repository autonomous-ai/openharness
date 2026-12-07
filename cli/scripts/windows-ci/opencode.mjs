#!/usr/bin/env node
/**
 * OpenCode through the installed daemon, for the Windows install job. The ARM refusal remains required; the x64
 * bind is optional and opencode-supervise.ps1 owns its wall-clock deadline independently of this event loop.
 * bind|refused <folder> uses the installed credential and deletes only the agent id its create returned.
 * logs <output-folder> retains bounded, content-free diagnostic summaries for the workflow's artifact.
 */
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, mkdir, writeFile } from 'node:fs/promises'
import { freemem, homedir, totalmem } from 'node:os'
import { join, relative, sep } from 'node:path'
import { WebSocket } from 'ws'

const ARM_SENTENCE = 'OpenCode does not run on Windows on Arm yet: its Arm build stops before its screen opens. Use another engine on this computer.'
const PROMPT = 'Reply with the single word ok.'
const BIND_MS = 180_000
const OPEN_MS = 15_000
const EXIT_MS = 15_000
const LOG_MS = 5_000
const LOG_ENTRIES = 256
const LOG_FILES = 8
const LOG_FILE_BYTES = 16 * 1024
const LOG_TOTAL_BYTES = 64 * 1024

const [mode, folder] = process.argv.slice(2)
if (!['bind', 'refused', 'logs'].includes(mode) || !folder) {
  console.error('usage: node opencode.mjs bind|refused|logs <folder>')
  process.exit(2)
}
const home = homedir()
const root = join(home, '.harness')
const port = process.env.PORT || '18473'
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const say = (line) => console.log(`[opencode] ${line}`)
// Covers stalled asynchronous I/O too. The PowerShell owner is still the backstop if this event loop cannot run.
setTimeout(() => {
  say(mode === 'logs' ? 'diagnostics deadline reached' : 'probe deadline reached')
  process.exit(1)
}, mode === 'logs' ? EXIT_MS : 450_000).unref()

async function smallFile(file, max) {
  const before = await lstat(file)
  if (!before.isFile() || before.size > max) throw new Error('invalid installed file')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > max || before.dev !== info.dev || before.ino !== info.ino) throw new Error('installed file changed')
    const bytes = Buffer.alloc(max + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead > max) throw new Error('installed file grew')
    return bytes.subarray(0, bytesRead).toString('utf8').trim()
  } finally { await handle.close() }
}

/** Run 39362659040 reached a live daemon but its TCP upgrade requires this user's local credential. */
async function installedCredential() {
  try {
    const value = await smallFile(join(root, 'cli', 'data', 'hook-credential'), 128)
    if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('invalid credential value')
    return value
  } catch { throw new Error('Cannot read a valid local credential; check the installed daemon.') }
}

async function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/local-ws`, {
    headers: { 'X-Harness-Local': await installedCredential() }, maxPayload: 1024 * 1024,
  })
  const waiters = new Set()
  const stop = () => {
    for (const waiter of waiters) waiter.fail(new Error('local socket closed'))
    ws.terminate()
  }
  ws.on('error', () => {}) // Opening and outstanding waits report failure without printing server content.
  ws.on('close', () => { for (const waiter of waiters) waiter.fail(new Error('local socket closed')) })
  ws.on('message', raw => {
    let frame
    try { frame = JSON.parse(raw.toString()) } catch { return }
    if (!frame || typeof frame !== 'object') return
    for (const waiter of waiters) if (waiter.test(frame)) waiter.done(frame)
  })
  const wait = (test, ms, what) => new Promise((resolve, reject) => {
    const finish = () => { clearTimeout(timer); waiters.delete(waiter) }
    const waiter = {
      test, done: frame => { finish(); resolve(frame) },
      fail: error => { finish(); reject(error) },
    }
    const timer = setTimeout(() => waiter.fail(new Error(`no ${what} within ${ms} ms`)), ms)
    waiters.add(waiter)
  })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('local socket opening timed out')), OPEN_MS)
      ws.once('open', () => { clearTimeout(timer); resolve() })
      ws.once('error', () => { clearTimeout(timer); reject(new Error('local socket connection failed')) })
      ws.once('unexpected-response', (_request, response) => {
        clearTimeout(timer)
        response.destroy()
        reject(new Error(`local socket HTTP ${response.statusCode}`))
      })
    })
    const machineId = await smallFile(join(root, 'computer-id'), 256)
    const connected = wait(frame => frame.type === 'connected', OPEN_MS, 'connected')
    ws.send(JSON.stringify({ type: 'machine_select', payload: { machineId, localProtocolVersion: 1 } }))
    await connected
    const rpc = async (type, payload = {}, ms = 60_000) => {
      if (ws.readyState !== WebSocket.OPEN) throw new Error('local socket closed')
      const requestId = randomUUID()
      const answer = wait(frame => frame.type === `${type}_result` && frame.payload?.requestId === requestId, ms, `${type}_result`)
      ws.send(JSON.stringify({ type, payload: { requestId, ...payload } }))
      return (await answer).payload
    }
    return { rpc, close: stop }
  } catch (error) { stop(); throw error }
}

/** No link in a log directory's path may take the read outside this installed profile. */
async function plainDirectory(path) {
  const inside = relative(home, path)
  if (inside.startsWith('..') || inside.startsWith(sep)) return false
  let current = home
  for (const part of ['', ...inside.split(sep).filter(Boolean)]) {
    if (part) current = join(current, part)
    const info = await lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink()) return false
  }
  return true
}

/**
 * Run 47855499784 left no x64 installer logs. Do not sort a whole directory or read whole logs to diagnose that:
 * enumerate at most 256 entries, read eight regular-file tails (16 KiB each, 64 KiB total), for at most five seconds.
 * Logs can contain prompts and credentials. Retain only sizes and fixed event counts, never names or raw lines.
 */
async function diagnostics() {
  const until = Date.now() + LOG_MS
  let entries = 0, files = 0, bytes = 0
  const lines = [`--- memory: ${Math.round(freemem() / 2 ** 20)} MB free of ${Math.round(totalmem() / 2 ** 20)} MB`]
  const room = () => Date.now() < until && entries < LOG_ENTRIES && files < LOG_FILES && bytes < LOG_TOTAL_BYTES
  const scan = async () => {
    const trees = ['.local/share/opencode/log', '.harness/cli/data', '.harness/pty/logs', '.harness/logs']
    for (let area = 0; area < trees.length && room(); area++) {
      const pending = [join(home, ...trees[area].split('/'))]
      while (pending.length && room()) {
        const path = pending.shift()
        try {
          if (!await plainDirectory(path) || !room()) continue
          const dir = await opendir(path, { bufferSize: 1 })
          try {
            while (room()) {
              const entry = await dir.read()
              if (!entry || !room()) break
              entries++
              if (entry.isSymbolicLink()) continue
              const file = join(path, entry.name)
              if (entry.isDirectory()) { pending.push(file); continue }
              if (!entry.isFile() || !entry.name.endsWith('.log')) continue
              const before = await lstat(file)
              if (!before.isFile() || !room()) continue
              const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
              try {
                const info = await handle.stat()
                if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino || !room()) continue
                const length = Math.min(info.size, LOG_FILE_BYTES, LOG_TOTAL_BYTES - bytes)
                const tail = Buffer.alloc(length)
                const { bytesRead } = await handle.read(tail, 0, length, Math.max(0, info.size - length))
                // Charge even a read completing after the deadline, but retain none of that late result.
                files++; bytes += bytesRead
                if (Date.now() >= until) break
                const text = tail.subarray(0, bytesRead).toString('utf8')
                const counts = ['error', 'warn', 'timeout', 'failed', 'opencode'].map(word =>
                  `${word}=${(text.match(new RegExp(word, 'gi')) ?? []).length}`)
                lines.push(`area=${area + 1} file=${files} size=${info.size} tail=${bytesRead} ${counts.join(' ')}`)
              } finally { await handle.close() }
            }
          } finally { await dir.close() }
        } catch { /* Best effort: a missing, unreadable or changing log cannot change the probe or its cleanup. */ }
      }
    }
  }
  let timer
  try {
    await Promise.race([scan(), new Promise(resolve => { timer = setTimeout(resolve, LOG_MS) })])
  } finally { clearTimeout(timer) }
  lines.push(`diagnostics: entries=${entries} files=${files} bytes=${bytes} (limits ${LOG_ENTRIES}/${LOG_FILES}/${LOG_TOTAL_BYTES}, ${LOG_MS} ms)`)
  return lines.join('\n')
}

if (mode === 'logs') {
  try {
    const summary = await diagnostics()
    await mkdir(folder, { recursive: true })
    if (!(await lstat(folder)).isDirectory() || (await lstat(folder)).isSymbolicLink()) throw new Error('not a directory')
    // Not a state file: a bounded, content-free CI artifact; never overwrite or follow an existing file.
    await writeFile(join(folder, 'opencode-diagnostics.txt'), summary + '\n', { flag: 'wx', mode: 0o600 })
    say('bounded diagnostic summary retained')
  } catch { say('diagnostic summary not retained'); process.exitCode = 1 }
} else {
  let daemon
  try {
    daemon = await connect()
    const created = await daemon.rpc('agent_create', {
      engine: 'opencode', cwd: folder, bypassPermission: false, ...(mode === 'bind' ? { prompt: PROMPT } : {}),
    }, 120_000)
    // No response (including a create timeout) confers no ownership. Never search for or guess an id to delete.
    const id = typeof created.agent?.id === 'string' && created.agent.id.length > 0 && created.agent.id.length <= 256
      ? created.agent.id : undefined
    try {
      if (mode === 'refused') {
        const listed = await daemon.rpc('agents_list', { includeStopped: true })
        if (listed.error || !Array.isArray(listed.agents)) {
          say('FAIL could not verify the OpenCode harness list')
          process.exitCode = 1
        } else if (created.error !== 'ENGINE_LAUNCH_REFUSED' || created.detail !== ARM_SENTENCE) {
          say(`FAIL expected ENGINE_LAUNCH_REFUSED with "${ARM_SENTENCE}"`)
          process.exitCode = 1
        } else if (listed.agents.some(agent => agent.engine === 'opencode')) {
          say('FAIL the refusal left OpenCode harnesses')
          process.exitCode = 1
        } else say('ok   refused before a pane opened, with B4.12\'s sentence; no OpenCode harness is listed')
      } else if (created.error || !id) {
        say('not bound: create was refused or returned no agent id')
        process.exitCode = 1
      } else {
        const until = Date.now() + BIND_MS
        let row, unanswered
        while (Date.now() < until) {
          const ms = Math.max(1, until - Date.now())
          const listed = await daemon.rpc('agents_list', { includeStopped: true }, ms).catch(() => null)
          if (!listed) { unanswered = ms; break }
          row = (listed.agents ?? []).find(agent => agent.id === id)
          if (row?.sessionId) break
          await sleep(Math.min(2_000, Math.max(0, until - Date.now())))
        }
        if (row?.sessionId) say(`bound: ${id} has session ${row.sessionId}`)
        else {
          say(unanswered
            ? `not bound: the daemon did not answer agents_list within ${Math.round(unanswered / 1000)} s`
            : `not bound within ${BIND_MS / 1000} s`)
          process.exitCode = 1
        }
      }
    } finally {
      // Cleanup precedes every diagnostic read, including the failure path of list/refusal validation.
      if (id) {
        try {
          const deleted = await daemon.rpc('agent_delete', { agentId: id }, 60_000)
          if (deleted.error) throw new Error('delete refused')
          say(`deleted ${id}`)
        } catch {
          say(`not deleted ${id}: delete failed or timed out`)
          process.exitCode = 1
        }
      }
    }
  } catch (error) {
    // These errors are local bounded messages, never daemon payloads or stack traces.
    console.error(`[opencode] probe failed: ${error.message}`)
    process.exitCode = 1
  } finally {
    daemon?.close()
    // Pending filesystem I/O must not keep Node alive after the bounded diagnostic pass.
    setTimeout(() => process.exit(process.exitCode ?? 0), EXIT_MS).unref()
    if (process.exitCode) {
      try { console.log(await diagnostics()) } catch { say('diagnostics unavailable') }
    }
  }
}
