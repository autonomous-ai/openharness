import { inspect } from 'node:util'

/** The end [endHere] throws: the capture drops it, so Node says nothing of it. */
class Ended extends Error {
  constructor(code: number) {
    super(`ended here with exit code ${code}`)
    this.name = 'Ended'
  }
}

export function isEnded(error: unknown): boolean {
  return error instanceof Ended
}

// An end is dropped; any other error is still said, as Node says it, and fails the process.
function capture(error: unknown): void {
  if (error instanceof Ended) return
  process.stderr.write(`${inspect(error)}\n`)
  process.exitCode = 1
}

/**
 * Ends the process with [code] by itself, where the code cannot simply return: thrown to the top (a module's top level
 * or a promise chain), the end stops what follows it, and the process ends once nothing holds it open. Not
 * process.exit, which can hang for good: it joins V8's background threads while one of them waits for the main thread
 * to collect garbage (nodejs/node#54918; #5775 saw 24 of 120 hang with it, 0 of 120 ending by themselves). The capture
 * is set once, as Node refuses a second (ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET).
 */
export function endHere(code: number): never {
  process.exitCode = code
  if (!process.hasUncaughtExceptionCaptureCallback()) process.setUncaughtExceptionCaptureCallback(capture)
  throw new Ended(code)
}
