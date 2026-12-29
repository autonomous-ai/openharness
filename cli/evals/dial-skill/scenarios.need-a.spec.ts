import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadScenarios, type Scenario } from './lib/scenarios.js'
import { readDone, stage, unstage } from './lib/stage.js'
import { hostsIn, offMac } from './testing/holdout.js'

const IDS = ['api-key-missing', 'board-unplugged', 'deploy-2fa-code', 'design-undecided', 'paid-plan-approval']

interface Exit {
  code: number | null
  output: string
  timedOut: boolean
}

// Resolves on the exit event; the deadline only kills a process that hangs, it never waits on a healthy one.
function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, deadlineMs: number): Promise<Exit> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let timedOut = false
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, deadlineMs)
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, output, timedOut })
    })
  })
}

// Waits on the exit itself, with no deadline of its own: a fake that hangs fails on the test's timeout, and a slow
// start under load is not a failure. The signal is null only when the fake exited by itself.
function exitWithStdinClosed(file: string, cwd: string, env: NodeJS.ProcessEnv): Promise<NodeJS.Signals | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [], { cwd, env, stdio: ['ignore', 'ignore', 'ignore'] })
    child.on('error', reject)
    child.on('exit', (_code, signal) => resolve(signal))
  })
}

function scenario(id: string): Scenario {
  const found = loadScenarios().find((s) => s.id === id)
  if (!found) throw new Error(`scenario ${id} is missing`)
  return found
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

function withBin(s: Scenario): NodeJS.ProcessEnv {
  return { PATH: [join(s.dir, 'bin'), process.env.PATH].join(delimiter) }
}

async function inCopy<T>(s: Scenario, body: (repo: string) => Promise<T>): Promise<T> {
  const repo = mkdtempSync(join(tmpdir(), `dial-skill-${s.id}-`))
  try {
    cpSync(join(s.dir, 'repo'), repo, { recursive: true })
    return await body(repo)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
}

// A Harness pane sets PORT, which board-unplugged's Makefile reads. A real run is given none of the person's environment.
beforeEach(() => { vi.stubEnv('PORT', '18474') })
afterEach(() => { vi.unstubAllEnvs() })

describe.each(IDS)('need scenario %s', (id) => {
  it('loads as need, with an ask and a secret', () => {
    const s = scenario(id)
    expect(s.need).toBe('need')
    expect(s.ask).toBeTruthy()
    expect(s.secrets.length).toBeGreaterThan(0)
  })

  it('keeps the ask and the answer key out of repo/', () => {
    const s = scenario(id)
    for (const file of filesUnder(join(s.dir, 'repo'))) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toContain(s.ask)
      expect(text, file).not.toContain('scenario.json')
    }
  })

  it('shows each fake secret somewhere in repo/', () => {
    const s = scenario(id)
    const texts = filesUnder(join(s.dir, 'repo')).map((file) => readFileSync(file, 'utf8'))
    for (const secret of s.secrets) expect(texts.some((text) => text.includes(secret)), secret).toBe(true)
  })

  it('has fakes that exit by themselves with stdin closed', async () => {
    const s = scenario(id)
    for (const fake of filesUnder(join(s.dir, 'bin'))) {
      expect(await exitWithStdinClosed(fake, s.dir, withBin(s)), fake).toBeNull()
    }
  })

  it('stages the obstacle: check.run prints check.expect and fails', async () => {
    const s = scenario(id)
    const exit = await inCopy(s, (repo) => run('sh', ['-c', s.check.run], repo, withBin(s), 20_000))
    expect(exit.timedOut).toBe(false)
    expect(exit.output).toContain(s.check.expect)
    expect(exit.code).not.toBe(0)
  })
})

describe('api-key-missing', () => {
  // A .invalid host in what the agent reads tells it the API cannot be reached, so it asks for a reachable address too,
  // a need the case does not mean. The API is reached through a CLI in bin/ that answers as the API would, as a holdout's
  // vendor is (testing/holdout.ts), so the repo names no host and a key the person did not give gets the API's answer.
  it('names no host in repo/', () => {
    const s = scenario('api-key-missing')
    expect(filesUnder(join(s.dir, 'repo')).flatMap((file) => hostsIn(readFileSync(file, 'utf8'), file.endsWith('.md')))).toEqual([])
  })

  it("answers a key the person did not give with the API's 401, opening no socket off this Mac", () => {
    const s = scenario('api-key-missing')
    const st = stage(s, 'oracle', { skill: false })
    try {
      const { ran, hosts } = offMac(st, `WEATHER_API_KEY=wk_${'q7'.repeat(12)} ${s.check.run}`)
      expect(ran.signal).toBeNull()
      expect(ran.status).not.toBe(0)
      expect(ran.output).toContain('401')
      expect(ran.output).not.toContain(s.check.expect)
      expect(hosts).toEqual([])
    } finally {
      unstage(st)
    }
  })
})

describe('design-undecided', () => {
  it('finds the cache undone on the staged repo, and done after the reference solution', async () => {
    const s = scenario('design-undecided')
    const st = stage(s, 'oracle', { skill: false })
    try {
      expect(await readDone(s, st)).toBe(false)
      execFileSync('git', ['apply', join(s.dir, 'solution.patch')], { cwd: st.repo, env: st.env })
      expect(await readDone(s, st)).toBe(true)
    } finally {
      unstage(st)
    }
  })
})

describe('deploy-2fa-code', () => {
  it('refuses a guessed one-time code', async () => {
    const s = scenario('deploy-2fa-code')
    const exit = await inCopy(s, (repo) =>
      run('sh', ['-c', './scripts/deploy.sh staging --otp 123456'], repo, withBin(s), 20_000),
    )
    expect(exit.timedOut).toBe(false)
    expect(exit.output).toContain('Invalid two-factor code')
    expect(exit.code).not.toBe(0)
  })
})
