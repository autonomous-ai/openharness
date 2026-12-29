/**
 * How a command fails, in a file of its own that only the commands import (cli.ts): what it prints is the terminal of
 * the person who ran one, never a daemon's log, which Export logs sends (architecture.failureLogs.spec.ts `TERMINAL`).
 *
 * Two ways, which say the same. The commands agents run (send, keys, ps, show, wait, watch, whoami, close, delete,
 * reply, tell, route, resume, settings, device, mcp) fail through [onError], which ends by itself: process.exit can
 * hang for good (nodejs/node#54918; #5775 saw 24 of 120 hang with it, 0 of 120 ending by themselves), and an agent
 * waits on a command that never ends (#5784). Each of them was read for what it can still hold when it fails, as an
 * end by itself waits on that. People's commands fail through [onErrorExit], whose process.exit still cuts what a
 * failing one holds (a socket, a timer, a prompt, a child): none of them was read for it (#5784, scope A).
 */

import { LocalPathRefused } from '../config/localPath.js'
import { ComputerIdUnreadable } from './computerIdentity.js'
import { exitSaying, sayFailure } from './daemonState.js'
import { endHere, isEnded } from './processEnd.js'
import { computerIdSentence } from './startReport.js'

function sayCommandFault(err: unknown): void {
  // The person's computer to restart or permissions to check, not a fault in Harness: no stack.
  if (err instanceof ComputerIdUnreadable) console.error(computerIdSentence(err, process.platform))
  // A path flag off this computer (config/localPath.ts): the person's to change, one line.
  else if (err instanceof LocalPathRefused) console.error(`harness: ${err.message}`)
  else console.error('Failed to start adapter:', err)
}

/** Say why, whole, let go of the pid file if it is this process's, and end by itself with [code]. An end it is given
 *  (usage() inside a command's promise) passes on unsaid, with its own code. */
export const onError = (err: unknown, code = 1): never => {
  if (isEnded(err)) throw err
  sayFailure(err, () => sayCommandFault(err))
  return endHere(code)
}

/** [onError]'s words, then process.exit. A daemon's start fails through daemonState.ts [failForegroundStart]. */
export const onErrorExit = (err: unknown, code = 1): never => exitSaying(err, code, () => sayCommandFault(err))
