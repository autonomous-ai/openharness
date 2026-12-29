#!/usr/bin/env node
import { DEFAULT_PORT, startEmulator } from '../index.js'

const args = process.argv.slice(2)
const option = (name) => {
  const at = args.indexOf(name)
  return at === -1 ? undefined : args[at + 1]
}

const routeUrl = option('--route')
if (!routeUrl) {
  console.error('kelpmail-emulator: --route <url of your inbound route> is required')
  process.exit(2)
}
const port = Number(option('--port') ?? DEFAULT_PORT)

try {
  await startEmulator({ port, routeUrl })
} catch (error) {
  console.error(`kelpmail-emulator: cannot listen on port ${port}: ${error.code ?? error.message}`)
  process.exit(1)
}
