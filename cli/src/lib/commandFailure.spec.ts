import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let dataDir = ''
let exitCodeWas: typeof process.exitCode

beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'adapter-onerror-')); exitCodeWas = process.exitCode })
afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = exitCodeWas
  rmSync(dataDir, { recursive: true, force: true })
  delete process.env.ADAPTER_DATA_DIR
})

/** onError and processEnd.ts from one fresh load, so an end it throws is the end isEnded knows. Vitest's own handling
 *  of uncaught errors stays untouched: the capture is recorded, not installed. A process.exit fails the test. */
async function endsByItself() {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  const { onError } = await import('./commandFailure.js')
  const { endHere, isEnded } = await import('./processEnd.js')
  vi.spyOn(process, 'hasUncaughtExceptionCaptureCallback').mockReturnValueOnce(false).mockReturnValue(true)
  vi.spyOn(process, 'setUncaughtExceptionCaptureCallback').mockImplementation(() => {})
  const exited = vi.spyOn(process, 'exit').mockImplementation(((code: number) => { throw new Error(`process.exit ${code}`) }) as never)
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  return { onError, endHere, isEnded, exited, said }
}

// The commands agents run fail through onError: process.exit can hang for good (nodejs/node#54918, #5784).
it('says why as before, lets go of its own pid file, and ends by itself with the code', async () => {
  const { onError, isEnded, exited, said } = await endsByItself()
  const pidFile = join(dataDir, 'adapter.pid')
  writeFileSync(pidFile, `${process.pid}\n`)
  const error = new Error('could not reach the backend')

  let thrown: unknown
  try { onError(error, 3) } catch (e) { thrown = e }

  expect(isEnded(thrown)).toBe(true)
  expect(exited).not.toHaveBeenCalled()
  expect(said.mock.calls).toEqual([['Failed to start adapter:', error]])
  expect(process.exitCode).toBe(3)
  expect(existsSync(pidFile)).toBe(false)
})

// An end thrown inside a command's promise (usage() in a verb) is no failure: it keeps its code, said by no one.
it('passes an end on, saying nothing', async () => {
  const { onError, endHere, exited, said } = await endsByItself()
  let end: unknown
  try { endHere(2) } catch (e) { end = e }

  expect(() => onError(end)).toThrow(end as Error)

  expect(said).not.toHaveBeenCalled()
  expect(exited).not.toHaveBeenCalled()
  expect(process.exitCode).toBe(2)
})

// A command's own terminal: the person who ran it reads the whole error.
it('prints the error whole', async () => {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  const { onErrorExit } = await import('./commandFailure.js')
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => { throw new Error(`exit ${code}`) }) as never)
  const error = new Error('could not reach the backend')

  expect(() => onErrorExit(error)).toThrow('exit 1')

  expect(said.mock.calls).toEqual([['Failed to start adapter:', error]])
})

// As every command has failed on a trust file it cannot read: its sentence, with what to do, and where to look.
it('says a trust file that cannot be read by its sentence', async () => {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  const { onErrorExit } = await import('./commandFailure.js')
  const { StateFileUnreadable } = await import('./secureState.js')
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => { throw new Error(`exit ${code}`) }) as never)

  expect(() => onErrorExit(new StateFileUnreadable('paired.json', 'not valid JSON'))).toThrow('exit 1')
  expect(() => onErrorExit(new StateFileUnreadable('group.json', 'EACCES', true))).toThrow('exit 1')

  expect(said.mock.calls).toEqual([
    ['✗ paired.json cannot be read (not valid JSON). Move it aside to start over.'], ['  harness status shows where it is'],
    ['✗ group.json could not be read (EACCES), so it was not changed.'], ['  harness status shows where it is'],
  ])
})

it('says an unreadable computer-id in one sentence, with no stack', async () => {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  const { onErrorExit } = await import('./commandFailure.js')
  const { ComputerIdUnreadable } = await import('./computerIdentity.js')
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => { throw new Error(`exit ${code}`) }) as never)

  expect(() => onErrorExit(new ComputerIdUnreadable(join(dataDir, 'computer-id'), 'EPERM'))).toThrow('exit 1')

  const next = process.platform === 'win32'
    ? 'Restart this computer, then try again. If it still cannot be opened, check its permissions.'
    : 'Check its permissions, then try again.'
  expect(said.mock.calls).toEqual([[`✗ computer-id cannot be read (EPERM). ${next}`]])
})
