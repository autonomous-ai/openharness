/**
 * A Codex whose rate-limit read never ends, for the tests of what a daemon's close and the worker's reaper end.
 *
 * Why a hung one: the fake's own `codex app-server` ends with its stdin (fakeEngine.mjs), so it ends with its daemon. Only
 * a Codex that does not end shows what the close must do. The read runs `codex app-server` in a session of its own
 * (lib/engineProcess.ts), out of reach of the daemon's groups, and nothing of the product ends it: 14 such pairs outlived
 * their runs on one Mac (the census of 2026-11-14).
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { namedTree, type NamedRow } from '../../src/testing/spawnedRuns.js'
import { LocalClient } from './client.js'
import { fakeEngineShim, until, type IsolatedDaemon } from './daemon.js'

/** What the read's first line is answered with when the Codex refuses: the read then closes its input at once. */
const REFUSE = `process.stdin.once('data', () => process.stdout.write('{"id":1,"error":{"code":-32600,"message":"refused"}}\\n'))`

/** `codex app-server`, not its `proxy`: never ends, its input closed or not, nor does its child, which names nothing of
 *  the root as the npm wrapper's child does. The shim runs as CommonJS, so its `return` ends it before the fake engine is
 *  loaded. */
const hang = (refuses: boolean): string => `if (process.argv[2] === 'app-server' && process.argv[3] !== 'proxy') {
  require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' })
  setInterval(() => {}, 1 << 30)
  ${refuses ? REFUSE : ''}
  return
}`

/** Writes the hung Codex over [daemon]'s own, before the daemon starts. With [refuses] it answers the read's first line
 *  with an error, and then hangs. */
export function writeHungCodex(daemon: IsolatedDaemon, { refuses = false }: { refuses?: boolean } = {}): void {
  const [shebang, ...engine] = fakeEngineShim('codex', { ...daemon.engineConfig }).split('\n')
  writeFileSync(join(daemon.root, 'bin', 'codex'), [shebang, hang(refuses), ...engine].join('\n'), { mode: 0o755 })
}

/** Asks [daemon] for its rate limits and returns the two rows of the read's process group: its Codex, which leads it, and
 *  the hung child. The reply is not waited for: neither process ends with it. Found in the daemon master's tree, whose
 *  command lines alone are read. */
export async function hungRateLimitRead(daemon: IsolatedDaemon): Promise<NamedRow[]> {
  await until('the usage service to connect', () => daemon.log().includes('[services] usage connected') || null, 30_000, 100)
  const client = await LocalClient.connect(daemon)
  try {
    client.send('usage_read', { requestId: 'hung-read' })
    const command = `${join(daemon.root, 'bin', 'codex')} app-server`
    return await until('the rate-limit read\'s Codex and its child', () => {
      const table = namedTree([daemon.pid!])
      const leader = table.find((row) => row.pid === row.pgid && row.command.includes(command))
      const rest = leader ? table.filter((row) => row.pgid === leader.pgid && row !== leader) : []
      // Not a child still to become itself, with its parent's command line.
      return rest.length === 1 && !rest[0].command.includes(command) ? [leader!, rest[0]] : null
    }, 60_000, 100)
  } finally {
    client.close()
  }
}
