import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { endHere, isEnded } from './processEnd.js'
import { STUCK_EXIT } from './windows/__fixtures__/stuckExit.js'

const module = fileURLToPath(new URL('./processEnd.ts', import.meta.url))

// The real end, in a child where process.exit never returns: a start that called it would hang to the bound.
function inChild(body: string) {
  const script = `import { endHere } from ${JSON.stringify(module)}; ${body}`
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', '--import', STUCK_EXIT, '--input-type=module', '--eval', script], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', timeout: 20_000,
  })
  return { status, stdout, stderr }
}

describe('endHere', () => {
  // Vitest's own handling of uncaught errors stays untouched: the capture is recorded, not installed.
  let set: MockInstance<typeof process.setUncaughtExceptionCaptureCallback>
  let write: MockInstance
  let was: typeof process.exitCode
  beforeEach(() => {
    was = process.exitCode
    vi.spyOn(process, 'hasUncaughtExceptionCaptureCallback').mockReturnValueOnce(false).mockReturnValue(true)
    set = vi.spyOn(process, 'setUncaughtExceptionCaptureCallback').mockImplementation(() => {})
    write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = was })

  it('sets the code, sets the capture once, and throws an end; the capture drops an end and says any other error', () => {
    let first: unknown
    try { endHere(3) } catch (e) { first = e }
    expect(isEnded(first)).toBe(true)
    expect(process.exitCode).toBe(3)
    expect(() => endHere(4)).toThrow()
    expect(process.exitCode).toBe(4)
    expect(set).toHaveBeenCalledTimes(1)
    expect(isEnded(new Error('x'))).toBe(false)
    const capture = set.mock.calls[0]![0]!
    capture(first as Error)
    expect(write).not.toHaveBeenCalled()
    capture(new Error('later fault'))
    expect(String(write.mock.calls[0]![0])).toMatch(/^Error: later fault\n\s+at /)
    expect(process.exitCode).toBe(1)
  })
})

describe('endHere in a process of its own (#5784)', () => {
  it('ends with the last code, by itself, and a second call does not trip the capture already set', () => {
    expect(inChild(`try { endHere(2) } catch {}; endHere(5); console.log('went on')`)).toEqual({ status: 5, stdout: '', stderr: '' })
  })

  it('ends from a promise chain with its code, unsaid', () => {
    expect(inChild(`Promise.resolve().then(() => endHere(4))`)).toEqual({ status: 4, stdout: '', stderr: '' })
  })

  it('still says a later fault, with exit code 1', () => {
    const { status, stdout, stderr } = inChild(`try { endHere(0) } catch {}; setTimeout(() => { throw new Error('later fault') })`)
    expect({ status, stdout }).toEqual({ status: 1, stdout: '' })
    expect(stderr).toMatch(/^Error: later fault/)
  })
})
