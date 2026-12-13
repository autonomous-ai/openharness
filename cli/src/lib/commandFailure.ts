/**
 * How a command fails, in a file of its own that only the commands import (cli.ts): what it prints is the terminal of
 * the person who ran one, never a daemon's log, which Export logs sends (architecture.failureLogs.spec.ts `TERMINAL`).
 */

import { LocalPathRefused } from '../config/localPath.js'
import { ComputerIdUnreadable } from './computerIdentity.js'
import { exitSaying } from './daemonState.js'
import { computerIdSentence } from './startReport.js'

/** Say why, whole, let go of the pid file if it is this process's, and exit. A daemon's start fails through
 *  daemonState.ts [failForegroundStart]. */
export const onError = (err: unknown, code = 1): never =>
  exitSaying(err, code, () => {
    // The person's computer to restart or permissions to check, not a fault in Harness: no stack.
    if (err instanceof ComputerIdUnreadable) console.error(computerIdSentence(err, process.platform))
    // A path flag off this computer (config/localPath.ts): the person's to change, one line.
    else if (err instanceof LocalPathRefused) console.error(`harness: ${err.message}`)
    else console.error('Failed to start adapter:', err)
  })
