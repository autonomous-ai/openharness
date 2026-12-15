import { spawn } from 'node:child_process'
import { describe, expect, it, onTestFinished } from 'vitest'

// Node's own fetch, against a peer that resets every new connection, rejects each fetch and throws nothing past it.
// On Node 24.22.2 (undici 7.30.1) writeH1 calls socket.setTypeOfService before a socket's first request, and on a
// connection the peer has already reset that throws EINVAL outside the fetch's promise: an uncaught exception, which
// every master and service process exits on (https://github.com/nodejs/undici/issues/5544, fixed in undici 7.30.2,
// which Node 24.22.3 bundles).
describe("Node's fetch against a peer that resets a new connection", () => {
  it('rejects each fetch and throws nothing uncaught', async () => {
    // The server lives in its own process, as the viewer does, so the reset lands while this one is busy.
    const server = spawn(process.execPath, ['-e',
      "const s = require('net').createServer((c) => c.resetAndDestroy()).listen(0, '127.0.0.1', () => console.log(s.address().port))"],
    { stdio: ['ignore', 'pipe', 'inherit'] })
    const uncaught: unknown[] = []
    const count = (error: unknown) => { uncaught.push(error) }
    process.on('uncaughtException', count)
    // Runs on a timeout too, where a finally after a wait that never ends would not: no server is left listening.
    onTestFinished(() => {
      process.off('uncaughtException', count)
      server.kill()
    })
    const port = await new Promise<number>((resolve, reject) => {
      server.stdout.once('data', (data) => resolve(Number(String(data).trim())))
      server.once('exit', (code) => reject(new Error(`the server exited (${code})`)))
      // A spawn that fails emits error and maybe no exit: without this the wait would last until the test's timeout.
      server.once('error', reject)
    })
    // A first line that is not a port would make every fetch an invalid address, rejected without a socket.
    expect(Number.isInteger(port) && port > 0, `port ${port}`).toBe(true)
    let rejected = 0
    for (let i = 0; i < 40; i++) {
      const asked = fetch(`http://127.0.0.1:${port}/`).then(() => {}, () => { rejected++ })
      // The cause on demand, not a wait: a loaded test worker. Held busy for 30 ms, the connect and the reset both
      // land before this loop reads either, which is when writeH1 meets a socket the peer has already reset.
      const end = performance.now() + 30
      while (performance.now() < end);
      await asked
    }
    expect({ uncaught: uncaught.map((error) => (error as NodeJS.ErrnoException).code ?? String(error)), rejected })
      .toEqual({ uncaught: [], rejected: 40 })
  })
})
