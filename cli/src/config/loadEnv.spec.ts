import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STUCK_EXIT } from '../lib/windows/__fixtures__/stuckExit.js'

const tsx = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url))
const loader = fileURLToPath(new URL('./loadEnv.ts', import.meta.url))
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-env-'))
  roots.push(root)
  return root
}

function project(): string {
  const root = folder()
  writeFileSync(join(root, '.env'), 'BACKEND_WS_URL=ws://sandbox.invalid:8090\nAUTONOMOUS_ENV=stag\nADAPTER_DATA_DIR=/sandbox/data\nHARNESS_AUTH_DIR=/sandbox/auth\nPORT=3000\n')
  return root
}

function run(cwd: string, overrides: NodeJS.ProcessEnv = {}) {
  const childEnv = { ...process.env }
  for (const key of ['BACKEND_WS_URL', 'AUTONOMOUS_ENV', 'ADAPTER_DATA_DIR', 'HARNESS_AUTH_DIR', 'PORT', 'HARNESS_ENV_FILE', 'DOTENV_CONFIG_PATH']) delete childEnv[key]
  const script = `import ${JSON.stringify(loader)}; console.log(JSON.stringify(Object.fromEntries(['BACKEND_WS_URL','AUTONOMOUS_ENV','ADAPTER_DATA_DIR','HARNESS_AUTH_DIR','PORT'].map(k => [k, process.env[k] ?? null]))));`
  return spawnSync(process.execPath, [tsx, '--eval', script], { cwd, env: { ...childEnv, ...overrides }, encoding: 'utf8', timeout: 10_000 })
}

describe('Harness environment loading', () => {
  it('does not adopt a project .env when a user starts Harness from that folder', () => {
    const result = run(project())
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ BACKEND_WS_URL: null, AUTONOMOUS_ENV: null, ADAPTER_DATA_DIR: null, HARNESS_AUTH_DIR: null, PORT: null })
  })

  it('uses an explicitly selected file from any project, with exported variables taking precedence', () => {
    const root = project()
    const other = join(root, 'another-project')
    mkdirSync(other)
    const file = join(root, 'harness.env')
    writeFileSync(file, 'BACKEND_WS_URL=ws://chosen.invalid:8090\nAUTONOMOUS_ENV=stag\nADAPTER_DATA_DIR=/chosen/data\nHARNESS_AUTH_DIR=/chosen/auth\n')
    for (const cwd of [root, other]) {
      const result = run(cwd, { HARNESS_ENV_FILE: file, AUTONOMOUS_ENV: 'prod' })
      expect(result.status, result.stderr).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({ BACKEND_WS_URL: 'ws://chosen.invalid:8090', AUTONOMOUS_ENV: 'prod', ADAPTER_DATA_DIR: '/chosen/data', HARNESS_AUTH_DIR: '/chosen/auth', PORT: null })
    }
  })

  it('keeps explicitly configured DOTENV_CONFIG_PATH working', () => {
    const root = project()
    const result = run(root, { DOTENV_CONFIG_PATH: join(root, '.env') })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ BACKEND_WS_URL: 'ws://sandbox.invalid:8090', AUTONOMOUS_ENV: 'stag' })
  })

  // The master ran in the folder it was started from, the core in the home: a relative file was two files, or none.
  it.each(['HARNESS_ENV_FILE', 'DOTENV_CONFIG_PATH'])('reads a relative %s from the home, whatever folder the process starts in', (name) => {
    const home = folder(), elsewhere = folder()
    writeFileSync(join(home, 'harness.env'), 'BACKEND_WS_URL=ws://home.invalid:8090\n')
    writeFileSync(join(elsewhere, 'harness.env'), 'BACKEND_WS_URL=ws://elsewhere.invalid:8090\n')
    const result = run(elsewhere, { HOME: home, USERPROFILE: home, [name]: 'harness.env' })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ BACKEND_WS_URL: 'ws://home.invalid:8090' })
  })

  it('fails clearly if the explicitly selected environment file cannot be read', () => {
    const root = project()
    const result = run(root, { HARNESS_ENV_FILE: join(root, 'missing.env') })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Cannot read Harness environment file')
  })

  it('reads the selected file again into an environment it is handed, keeping what is set there', async () => {
    const root = project()
    const file = join(root, 'harness.env')
    writeFileSync(file, 'FROM_FILE=in-the-file\nALREADY=in-the-file\n')
    const { loadEnvFile } = await import('./loadEnv.js')
    const env: NodeJS.ProcessEnv = { HARNESS_ENV_FILE: file, ALREADY: 'in-the-environment' }
    loadEnvFile(env)
    expect(env).toEqual({ HARNESS_ENV_FILE: file, FROM_FILE: 'in-the-file', ALREADY: 'in-the-environment' })
    expect(process.env.FROM_FILE).toBeUndefined()
    expect(() => loadEnvFile({})).not.toThrow()
    expect(() => loadEnvFile({ HARNESS_ENV_FILE: join(root, 'missing.env') })).toThrow('Cannot read Harness environment file')
  })

  // #5070: on Windows a Harness path setting off this computer stops the start, by name, before the file is read and after.
  it('stops the start with one line when a Harness setting names a path off this computer, before and after the file', async () => {
    const { loadEnvAtStart } = await import('./loadEnv.js')
    const lines: string[] = []
    const ended: string[] = []
    const write = (line: string) => lines.push(line), end = (error: Error) => ended.push(error.name)
    loadEnvAtStart({ HARNESS_ENV_FILE: '\\\\127.0.0.1\\x\\h.env' }, 'win32', write, end)
    const root = folder()
    const file = join(root, 'harness.env')
    writeFileSync(file, 'ADAPTER_DATA_DIR=//127.0.0.1/x\n')
    loadEnvAtStart({ HARNESS_ENV_FILE: file }, 'win32', write, end)
    expect(lines).toEqual(['harness: HARNESS_ENV_FILE must be a full path on this computer.\n', 'harness: ADAPTER_DATA_DIR must be a full path on this computer.\n'])
    expect(ended).toEqual(['LocalPathRefused', 'LocalPathRefused'])
    // Any other failure is thrown as it was.
    expect(() => loadEnvAtStart({ HARNESS_ENV_FILE: join(root, 'missing.env') }, 'win32', write, end)).toThrow('Cannot read Harness environment file')
  })

  // #5775: process.exit can hang in Node, so the start ends by itself, and nothing after the refusal runs.
  it('ends a refused start by itself with exit code 1, without process.exit', () => {
    const script = `import { loadEnvAtStart } from ${JSON.stringify(loader)}; loadEnvAtStart({ ADAPTER_DATA_DIR: '//127.0.0.1/x' }, 'win32'); console.log('went on')`
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', '--import', STUCK_EXIT, '--input-type=module', '--eval', script], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)), env: { ...process.env, HARNESS_ENV_FILE: '' }, encoding: 'utf8', timeout: 20_000,
    })
    expect({ status, stdout, stderr }).toEqual({ status: 1, stdout: '', stderr: 'harness: ADAPTER_DATA_DIR must be a full path on this computer.\n' })
  })

  it('ends it by an error thrown to the top, which Node does not report', async () => {
    const { loadEnvAtStart } = await import('./loadEnv.js')
    const { isEnded } = await import('../lib/processEnd.js')
    // Vitest's own handling of uncaught errors stays untouched: the capture is recorded, not installed.
    vi.spyOn(process, 'hasUncaughtExceptionCaptureCallback').mockReturnValueOnce(false).mockReturnValue(true)
    const set = vi.spyOn(process, 'setUncaughtExceptionCaptureCallback').mockImplementation(() => {})
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const was = process.exitCode
    try {
      let thrown: unknown
      try { loadEnvAtStart({ ADAPTER_DATA_DIR: '//127.0.0.1/x' }, 'win32', () => {}) } catch (e) { thrown = e }
      expect(isEnded(thrown)).toBe(true)
      expect(process.exitCode).toBe(1)
      expect(set).toHaveBeenCalledTimes(1)
    } finally { process.exitCode = was; vi.restoreAllMocks() }
  })

  it('says in one line, and ends the start, when Windows keeps no profile for the account', async () => {
    const { loadEnvAtStart } = await import('./loadEnv.js')
    const { NoAccountProfile } = await import('../lib/accountHome.js')
    const lines: string[] = [], ended: string[] = []
    loadEnvAtStart({}, 'win32', (line: string) => lines.push(line), (error: Error) => ended.push(error.name), () => { throw new NoAccountProfile() })
    expect(lines).toEqual(['harness: Windows has no profile for this account.\n'])
    expect(ended).toEqual(['NoAccountProfile'])
  })
})
