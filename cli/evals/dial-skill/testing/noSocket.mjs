/** Loaded before a holdout scenario's command (testing/holdout.ts offMac): a socket to this Mac goes on, one to any other
 *  host is written down in the file HOLDOUT_SOCKETS names and refused before any lookup, so no name is ever asked of DNS
 *  and nothing leaves the Mac. http, https, tls and fetch all connect through net.Socket. */
import { appendFileSync } from 'node:fs'
import net from 'node:net'

const LOCAL = new Set(['localhost', '127.0.0.1', '::1'])
const { connect } = net.Socket.prototype

net.Socket.prototype.connect = function (...args) {
  // As net.Socket's own connect reads them: a list net.connect has already read, options, or a port and a host.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args
  const options = typeof first === 'object' && first !== null ? first : { port: first, host: typeof second === 'string' ? second : undefined }
  const host = options.host ?? 'localhost'
  if (options.path !== undefined || LOCAL.has(host)) return connect.apply(this, args)
  appendFileSync(process.env.HOLDOUT_SOCKETS, `${host}\n`)
  const refused = Object.assign(new Error(`connect ECONNREFUSED ${host}`), { code: 'ECONNREFUSED', syscall: 'connect', address: host })
  process.nextTick(() => this.destroy(refused))
  return this
}
