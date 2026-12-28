import { spawn } from 'node:child_process'
import { accountUsageCommand } from './analytics/accountUsageCommand.js'

const [browser, ...before] = process.platform === 'darwin' ? ['open'] : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler'] : ['xdg-open']
const stop = new AbortController()
// On, not once: npm sends a Ctrl-C again, and the second would end the process before the sign-in.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stop.abort())
process.exitCode = await accountUsageCommand(process.argv.slice(2), {
  backend: process.env.HARNESS_BACKEND_URL ?? 'https://harness-api.autonomous.ai',
  // With no browser here, the printed address is the way.
  open: address => spawn(browser!, [...before, address], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(),
  print: line => console.log(line), say: line => console.error(line), waitMs: 5 * 60_000, stop: stop.signal,
})
