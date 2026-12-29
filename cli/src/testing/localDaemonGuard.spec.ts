/**
 * No script or end-to-end file reaches a daemon over its TCP port without its credential. Since audit H1 that port
 * answers such a request with a cut-down status or a 401, and the scripts that read it waited to their deadline (#4989).
 * They reach the daemon over its socket, through `localDaemonFetch` and `openLocalDaemonWs` (./localDaemon.ts).
 *
 * This reads each file as text: a `fetch(` or `new WebSocket(` whose arguments hold a loopback daemon URL is a finding,
 * unless the call carries a credential or the route is one the TCP port serves to anyone. Its limits: a URL built in a
 * variable before the call, and `http.request({ host, port, path })`, are not reached; review catches a new one.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceFiles } from './sourceFiles.js'

interface Finding { file: string; line: number; url: string }

/** Scheme, a loopback host, a port as digits or `${…}`, then an `/api/` path or a path from `${…}`. */
const DAEMON_URL = /(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(?:\d+|\$\{[^}]*\})(\/api\/[\w\-/]*|\$\{[^}]*\})/g
/** A call that sends one of these reaches the port as it may. `x-adapter-local` alone is no credential. */
const CREDENTIAL = /localHeaders\(|authorization|bearer|x-harness-local|x-harness-hook-token/i
/** Open on TCP (`/api/health`, hookServer.ts), or the backend's routes, which the daemon does not serve. */
const OPEN_PATHS = new Set(['/api/health', '/api/ready', '/api/web-ws'])
/** `fetch(` that is no method or longer name (`local.api(`, `this.fetch(`, `localDaemonFetch(…)(`), or a WebSocket. */
const CALL = /(?<![\w.$])fetch\(|new WebSocket\(/g
/** A call's text ends at its matching `)`, or here: a call can span lines, never a file. */
const CALL_TEXT_LIMIT = 2000

/** The text of the call whose `(` is at [open], to its matching `)`, at most `CALL_TEXT_LIMIT` characters. */
function callText(source: string, open: number): string {
  const end = Math.min(source.length, open + CALL_TEXT_LIMIT)
  let depth = 0
  for (let at = open; at < end; at++) {
    if (source[at] === '(') depth++
    else if (source[at] === ')' && --depth === 0) return source.slice(open, at + 1)
  }
  return source.slice(open, end)
}

/** Each call in [source] that reaches a daemon over its TCP port with no credential: one finding a URL. */
function bareDaemonCalls(file: string, source: string): Finding[] {
  const findings: Finding[] = []
  for (const call of source.matchAll(CALL)) {
    const text = callText(source, call.index + call[0].length - 1)
    if (CREDENTIAL.test(text)) continue
    const line = source.slice(0, call.index).split('\n').length
    for (const [url, path] of text.matchAll(DAEMON_URL)) {
      if (!OPEN_PATHS.has(path)) findings.push({ file, line, url })
    }
  }
  return findings
}

/** What the scan must accept, each with its reason: a read of public fields, a refusal on purpose, or no daemon. */
const ALLOWED: (Omit<Finding, 'line'> & { why: string })[] = [
  { file: 'e2e/cli.e2e.ts', url: 'http://127.0.0.1:${portOf(m)}/api/status', why: 'public fields only (pid, corePid)' },
  { file: 'e2e/twodaemons.e2e.ts', url: 'http://127.0.0.1:${port}/api/status', why: 'public fields only (pid, corePid)' },
  { file: 'e2e/portHolder.e2e.ts', url: 'http://127.0.0.1:${bound}/api/status', why: 'asks with no credential on purpose: none may reach the port\'s holder' },
  { file: 'e2e/robustness.e2e.ts', url: 'http://127.0.0.1:${daemon.port}${path}', why: 'hook(): the refusal tests, with the hook token passed in' },
  { file: 'e2e/robustness.e2e.ts', url: 'http://127.0.0.1:${d.port}/api/hook/does-not-exist', why: 'the hook token in a variable (headers: token)' },
  { file: 'e2e/harness/appEvalCost.ts', url: 'http://127.0.0.1:${port}${path}', why: 'the core\'s perf server (x-harness-perf-token), not the daemon\'s API' },
  { file: 'scripts/benchmark-local-ws.mjs', url: 'ws://127.0.0.1:${server.address().port}/api/local-ws', why: 'an in-process test server' },
  // Named by the route adapter's own port, so a daemon WebSocket put back in this file is still found.
  { file: 'scripts/benchmark-terminal-latency.mts', url: 'ws://127.0.0.1:${routeAdapter.port}/api/local-ws', why: 'the route adapter, an in-process test server' },
  { file: 'scripts/benchmark-terminal-latency.mts', url: 'http://127.0.0.1:${daemonPort}/api/status', why: 'public field only (version)' },
  { file: 'scripts/test-core-harness-upgrade.mjs', url: 'http://127.0.0.1:${port}${route}', why: 'a viewer\'s own server' },
]

const isAllowed = (finding: Finding) => ALLOWED.some((entry) => entry.file === finding.file && entry.url === finding.url)

const CLI = join(import.meta.dirname, '..', '..')
const SCANNED = /\.(?:ts|mts|cts|js|mjs|cjs)$/

function scan(): Finding[] {
  return ['scripts', 'e2e'].flatMap((folder) => sourceFiles(join(CLI, folder))
    .filter((file) => SCANNED.test(file))
    .flatMap((file) => bareDaemonCalls(`${folder}/${file}`, readFileSync(join(CLI, folder, file), 'utf8'))))
}

describe('bareDaemonCalls', () => {
  it('flags a bare call to the daemon', () => {
    const fixtures: [string, Omit<Finding, 'file'>][] = [
      // local-stack-peer.ts's status wait: x-adapter-local is no credential.
      ["const status = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { 'x-adapter-local': '1' }, signal: AbortSignal.timeout(5_000) })",
        { line: 1, url: 'http://127.0.0.1:${port}/api/status' }],
      // pause-resume-e2e.mts's WebSocket.
      ["const ws = new WebSocket('ws://127.0.0.1:18473/api/local-ws')", { line: 1, url: 'ws://127.0.0.1:18473/api/local-ws' }],
      // spike-a-stack.ts's path from a variable, on the file's second line.
      ["const path = '/api/status'\nfetch(`http://127.0.0.1:${port}${path}`, { headers: { 'x-adapter-local': '1' } })",
        { line: 2, url: 'http://127.0.0.1:${port}${path}' }],
      ["fetch(\n  `http://localhost:${p}/api/machines`,\n  { method: 'POST' })", { line: 1, url: 'http://localhost:${p}/api/machines' }],
    ]
    for (const [source, finding] of fixtures) expect(bareDaemonCalls('x.ts', source), source).toEqual([{ file: 'x.ts', ...finding }])
  })

  it('passes a call that reaches the daemon as it should', () => {
    const fixtures = [
      'localDaemonFetch(data, port)(`http://127.0.0.1:${port}/api/status`)',
      'local.api(`http://127.0.0.1:${local.port}/api/status`)',
      // Through the helper, a header is the helper's business: none is required or refused.
      "local.api(`http://127.0.0.1:${local.port}/api/remote-password/set`, { method: 'POST', headers: { 'x-adapter-local': '1' } })",
      'fetch(`http://127.0.0.1:${d.port}/api/status`, {\n  headers: d.localHeaders() })',
      'fetch(`http://127.0.0.1:${d.port}/api/x`, { headers: { authorization: `Bearer ${c}` } })',
      "fetch(`http://127.0.0.1:${d.port}/api/hook/x`, { headers: { 'x-harness-hook-token': t } })",
      'fetch(`http://127.0.0.1:${port}/api/health`)',
      'fetch(`http://127.0.0.1:${b}/api/ready`)',
      'new WebSocket(`ws://127.0.0.1:${b}/api/web-ws`, [token])',
      'new WebSocket(`ws+unix://${p}:/api/local-ws`)',
      'fetch(`http://127.0.0.1:${port}/`)',
    ]
    for (const source of fixtures) expect(bareDaemonCalls('x.ts', source), source).toEqual([])
  })
})

describe('the scripts and end-to-end files', () => {
  const findings = scan()

  it('no script or e2e file calls the daemon over bare TCP', () => {
    const bare = findings.filter((finding) => !isAllowed(finding)).map(({ file, line, url }) => `${file}:${line} ${url}`)
    expect(bare, `Reach the daemon with localDaemonFetch or openLocalDaemonWs (src/testing/localDaemon.ts):\n${bare.join('\n')}`).toEqual([])
  })

  it('every allowlist entry still matches a call', () => {
    const stale = ALLOWED.filter((entry) => !findings.some((finding) => finding.file === entry.file && finding.url === entry.url))
    expect(stale.map(({ file, url }) => `${file} ${url}`)).toEqual([])
  })
})
