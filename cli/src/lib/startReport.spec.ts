import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { SafeModeRequest } from './daemonSafeMode.js'
import {
  START_READ_MS, SERVICE_READ_MS, computerIdSentence, daemonCame, nextStep, notWorkingLines, startExitCode, type DaemonCameDeps,
} from './startReport.js'
import { DAEMON_TOKEN_FILE, ensureDaemonToken } from './windows/pipeAuth.js'

type Status = ReturnType<DaemonCameDeps['status']>
type Marker = ReturnType<DaemonCameDeps['marker']>

const PID = 500
const REASON = 'could not establish a computer id at /home/me/.harness/computer-id: it cannot be read (EISDIR)'

/** A daemon seen on a fake clock: each read takes the next status, and the last one from then on. */
function world(statuses: Status[], marker: Marker = null) {
  const seen = { asked: [] as number[], slept: [] as number[], clock: 0 }
  const deps: DaemonCameDeps = {
    status: (pid) => {
      seen.asked.push(pid)
      return statuses[Math.min(seen.asked.length, statuses.length) - 1] ?? null
    },
    marker: () => marker,
    now: () => seen.clock,
    sleep: async (ms) => { seen.slept.push(ms); seen.clock += ms },
  }
  return { seen, deps }
}

const listening: Status = { state: 'listening', safeMode: null }
const running: Status = { state: 'running', safeMode: null }

describe('what a started daemon came up as', () => {
  it('is not working as soon as its master says safe mode', async () => {
    const { seen, deps } = world([listening, { state: 'running', safeMode: REASON }])
    expect(await daemonCame(PID, START_READ_MS, deps)).toEqual({ works: false, reason: REASON })
    expect(seen.asked).toEqual([PID, PID])
    expect(seen.slept).toEqual([50])
  })

  it('is not working while the core it starts in safe mode is not up yet', async () => {
    const { seen, deps } = world([{ state: 'restarting', safeMode: 'crash-loop' }])
    expect(await daemonCame(PID, START_READ_MS, deps)).toEqual({ works: false, reason: 'crash-loop' })
    expect(seen.slept).toEqual([])
  })

  it('works once its master says running, with no wait', async () => {
    const { seen, deps } = world([running])
    expect(await daemonCame(PID, START_READ_MS, deps)).toEqual({ works: true })
    expect(seen.slept).toEqual([])
  })

  it('works when its master says running, whatever an earlier marker says', async () => {
    const { deps } = world([running], { pid: PID, error: 'boom' })
    expect(await daemonCame(PID, START_READ_MS, deps)).toEqual({ works: true })
  })

  it.each([['starting'], ['listening'], ['restarting']])('is started when its core is still %s at the end of the wait', async (state) => {
    for (const waitMs of [START_READ_MS, SERVICE_READ_MS]) {
      const { seen, deps } = world([{ state, safeMode: null }])
      expect(await daemonCame(PID, waitMs, deps)).toEqual({ works: true })
      expect(seen.clock).toBe(waitMs)
      expect(seen.asked.length).toBeLessThanOrEqual(waitMs / 50 + 1)
    }
  })

  it('sees what its master says at the very end of the wait', async () => {
    const { seen, deps } = world([...Array<Status>(20).fill(listening), { state: 'running', safeMode: 'no tmux' }])
    expect(await daemonCame(PID, START_READ_MS, deps)).toEqual({ works: false, reason: 'no tmux' })
    expect(seen.clock).toBe(START_READ_MS)
  })

  it('reads once and does not wait when it is given no time', async () => {
    const { seen, deps } = world([listening])
    expect(await daemonCame(PID, 0, deps)).toEqual({ works: true })
    expect(seen.asked).toEqual([PID])
    expect(seen.slept).toEqual([])
  })

  // The marker keeps the stack (core/main.ts enterSafeMode), whose first line names the error before its message.
  it.each([
    [`Error: ${REASON}\n    at start (core.js:1:1)`, REASON],
    ['TypeError: x is not a function\n    at start (core.js:1:1)', 'x is not a function'],
    ['TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument\n    at open (node:fs:1:1)', 'The "path" argument'],
    ['Error: Error: told twice\n    at start (core.js:1:1)', 'Error: told twice'],
    ['no tmux', 'no tmux'],
  ])('takes the marker of a daemon with no master: %j', async (error, reason) => {
    const { seen, deps } = world([null], { pid: PID, error })
    expect(await daemonCame(PID, START_READ_MS, deps)).toEqual({ works: false, reason })
    expect(seen.slept).toEqual([])
  })

  it('does not take the marker of another process', async () => {
    const { seen, deps } = world([null], { pid: PID + 1, error: 'boom' })
    expect(await daemonCame(PID, START_READ_MS, deps)).toEqual({ works: true })
    expect(seen.clock).toBe(START_READ_MS)
  })

  it('waits for a status that is not written yet', async () => {
    const { deps } = world([null, null, { state: 'running', safeMode: 'no tmux' }])
    expect(await daemonCame(PID, START_READ_MS, deps)).toEqual({ works: false, reason: 'no tmux' })
  })
})

describe('what `harness start` exits with', () => {
  const broken = { works: false, reason: REASON } as const

  it('is 1 over a daemon that cannot work, in a terminal alone', () => {
    expect(startExitCode(broken, true)).toBe(1)
    expect(startExitCode(broken, false)).toBe(0)
  })

  it('is 0 over one that works, wherever it is said', () => {
    expect(startExitCode({ works: true }, true)).toBe(0)
    expect(startExitCode({ works: true }, false)).toBe(0)
  })
})

describe('the files a daemon says it in', () => {
  let dataDir = ''
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'start-report-'))
    vi.stubEnv('ADAPTER_DATA_DIR', dataDir)
    vi.resetModules()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
    rmSync(dataDir, { recursive: true, force: true })
  })

  it('are its own master\'s status, and no other master\'s', async () => {
    const { daemonCame: came } = await import('./startReport.js')
    const { HARNESSD_STATUS_FILE } = await import('./daemonState.js')
    writeFileSync(HARNESSD_STATUS_FILE, JSON.stringify({ state: 'running', safeMode: 'no tmux', masterPid: PID }))
    expect(await came(PID, 0)).toEqual({ works: false, reason: 'no tmux' })
    expect(await came(PID + 1, 0)).toEqual({ works: true })
  })

  it('are the marker of a process that runs', async () => {
    const { daemonCame: came } = await import('./startReport.js')
    const { writeSafeModeMarker } = await import('./daemonSafeMode.js')
    writeSafeModeMarker(dataDir, { pid: process.pid, version: '1.0.0', at: 1, error: 'boom\n    at start' })
    expect(await came(process.pid, 0)).toEqual({ works: false, reason: 'boom' })
  })
})

const RESTART = 'Restart this computer, then run `harness start --restart`. If it still cannot be opened, check its permissions.'
const FIXED = 'Once it is fixed, run `harness start --restart`.'

describe('what a person does next', () => {
  it.each([['EPERM'], ['EACCES'], ['EBUSY']])('is to restart a Windows computer that answers %s', (code) => {
    const reason = `could not establish a computer id at computer-id: it cannot be read (${code})`
    expect(nextStep(reason, 'win32')).toBe(RESTART)
    expect(nextStep(reason, 'darwin')).toBe(FIXED)
    expect(nextStep(reason, 'linux')).toBe(FIXED)
  })

  it('is to fix any other reason, and a longer word is another one', () => {
    expect(nextStep('it cannot be read (EISDIR)', 'win32')).toBe(FIXED)
    expect(nextStep('it cannot be read (NOTEPERM)', 'win32')).toBe(FIXED)
  })

  // lib/windows/pipeAuth.ts names no code: a token Windows is still deleting answers its link with "it exists", and no read.
  it('is to restart a Windows computer whose daemon token cannot be read or replaced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'start-report-token-'))
    try {
      // A folder at its name stands in for a file Windows will not open.
      mkdirSync(join(dir, DAEMON_TOKEN_FILE))
      let reason = ''
      try { ensureDaemonToken(dir) } catch (error) { reason = (error as Error).message }
      expect(reason).toBe(`the daemon token ${join(dir, DAEMON_TOKEN_FILE)} cannot be read or replaced`)
      expect(nextStep(reason, 'win32')).toBe(RESTART)
      expect(nextStep(reason, 'darwin')).toBe(FIXED)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('is not to restart for a port that cannot be bound', () => {
    expect(nextStep('listen EACCES: permission denied 127.0.0.1:18473', 'win32')).toBe(FIXED)
    expect(nextStep('Error: listen EPERM: operation not permitted 127.0.0.1:18473', 'win32')).toBe(FIXED)
    expect(nextStep("EACCES: permission denied, open 'C:\\d\\listen'", 'win32')).toBe(RESTART)
  })
})

describe('the lines of a daemon that cannot work', () => {
  // As daemonState's: it shortens a path that begins with the home.
  const under = (home: string) => (path: string): string => path.startsWith(home) ? `~${path.slice(home.length)}` : path
  const lines = (reason: string, platform: NodeJS.Platform, home = '/home/me') =>
    notWorkingLines(reason, { platform, log: `${home}/.harness/cli/data/harness.log`, tildify: under(home) })
  const LOGS = '  logs   ~/.harness/cli/data/harness.log'

  it('say a file Windows does not open, the restart and the log', () => {
    const home = 'C:\\Users\\Me Too'
    const reason = `could not establish a computer id at ${home}\\.harness\\computer-id: it cannot be read (EPERM)`
    expect(lines(reason, 'win32', home)).toEqual([
      '✗ Harness started, but it cannot work: could not establish a computer id at ~\\.harness\\computer-id: it cannot be read (EPERM).',
      `  ${RESTART}`,
      LOGS,
    ])
  })

  it('say the same file elsewhere, with no restart', () => {
    expect(lines('computer-id: it cannot be read (EPERM)', 'darwin')).toEqual([
      '✗ Harness started, but it cannot work: computer-id: it cannot be read (EPERM).', `  ${FIXED}`, LOGS,
    ])
  })

  it('say another reason, its home as ~ wherever it stands', () => {
    expect(lines(REASON, 'win32')).toEqual([
      '✗ Harness started, but it cannot work: could not establish a computer id at ~/.harness/computer-id: it cannot be read (EISDIR).',
      `  ${FIXED}`,
      LOGS,
    ])
    expect(lines('EISDIR: read, open \'/home/me/a\' -> "/home/me/b" (/home/me/c)', 'linux')[0])
      .toBe('✗ Harness started, but it cannot work: EISDIR: read, open \'~/a\' -> "~/b" (~/c).')
  })

  it('say that the core kept crashing', () => {
    // The master's word, then the reason the core it started in safe mode gives (daemonSafeMode.ts), which replaces it.
    for (const reason of ['crash-loop', new SafeModeRequest('crash-loop').message]) {
      expect(lines(reason, 'win32')).toEqual([
        '✗ Harness started, but it cannot work: its core kept crashing.', `  ${FIXED}`, LOGS,
      ])
    }
    expect(lines(new SafeModeRequest('memory').message, 'win32')[0])
      .toBe('✗ Harness started, but it cannot work: harnessd asked for safe mode: memory.')
  })

  it.each([['\n'], ['\r\n']])('say the first line of a reason alone (%j)', (end) => {
    expect(lines(`no tmux${end}    EPERM at start (core.js:1:1)`, 'win32')).toEqual([
      '✗ Harness started, but it cannot work: no tmux.', `  ${FIXED}`, LOGS,
    ])
  })

  it('end a reason that is a sentence already with one period', () => {
    expect(lines('auth.json could not be read (EIO), so it was not changed.', 'linux')[0])
      .toBe('✗ Harness started, but it cannot work: auth.json could not be read (EIO), so it was not changed.')
  })
})

describe('a computer-id that cannot be read, in one sentence', () => {
  const error = (failure: string) => ({ file: '/home/me/.harness/computer-id', failure })

  it.each([['EPERM'], ['EACCES'], ['EBUSY']])('asks for a restart on Windows (%s)', (code) => {
    expect(computerIdSentence(error(code), 'win32')).toBe(
      `✗ computer-id cannot be read (${code}). Restart this computer, then try again. If it still cannot be opened, check its permissions.`)
  })

  it('asks for its permissions anywhere else, and for any other failure', () => {
    expect(computerIdSentence(error('EPERM'), 'darwin')).toBe('✗ computer-id cannot be read (EPERM). Check its permissions, then try again.')
    expect(computerIdSentence(error('EISDIR'), 'win32')).toBe('✗ computer-id cannot be read (EISDIR). Check its permissions, then try again.')
  })

  it.each([['EMFILE'], ['ENFILE'], ['EIO']])('asks to try again for a failure that is not the file\'s (%s)', (code) => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      expect(computerIdSentence(error(code), platform)).toBe(`✗ computer-id cannot be read (${code}). Try again.`)
    }
  })
})

it('never tells anyone to delete the file this computer is known by', () => {
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    for (const code of ['EPERM', 'EACCES', 'EBUSY', 'EISDIR']) {
      const reason = `could not establish a computer id at computer-id: it cannot be read (${code})`
      const said = [
        ...notWorkingLines(reason, { platform, log: 'harness.log', tildify: (path) => path }),
        nextStep(reason, platform), computerIdSentence({ file: 'computer-id', failure: code }, platform),
      ].join('\n')
      expect(said).not.toMatch(/delete|remove/i)
    }
  }
})
