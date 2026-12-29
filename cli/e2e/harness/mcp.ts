/** `harness mcp` on a daemon under test, for the tests of the agents' verbs. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { CLI_ROOT, type IsolatedDaemon } from './daemon.js'

/** `harness mcp` as an MCP client starts it: requests in on stdin, answers by id from stdout. */
export function mcp(d: IsolatedDaemon, extra: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'mcp'], {
    cwd: CLI_ROOT, env: { ...d.env, TMUX_PANE: '', ...extra }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const waiting = new Map<number, (reply: Record<string, any>) => void>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line)
    waiting.get(reply.id)?.(reply)
  })
  let next = 1
  return {
    request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
      const id = next++
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      return new Promise((done) => waiting.set(id, done))
    },
    notify(method: string): void { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`) },
    async call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
      const reply = await this.request('tools/call', { name, arguments: args })
      return { text: reply.result.content.map((c: { text: string }) => c.text).join('\n'), isError: reply.result.isError === true }
    },
    close(): void { child.stdin.end() },
  }
}
