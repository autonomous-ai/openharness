import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexUpdate, installerOf } from './codexUpdate.js'
import { codexUpdateHost, UPDATES_FILE } from './codexUpdateHost.js'

// A throwaway npm prefix with a stand-in Codex and npm: never the person's own.
let root: string, prefix: string, lines: string[]

const script = (path: string, body: string): void => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

beforeEach(() => {
  // Its real path, as the program's is read (macOS's temp folder is a link).
  root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-update-')))
  prefix = join(root, 'prefix')
  const pkg = join(prefix, 'lib', 'node_modules', '@openai', 'codex', 'bin')
  mkdirSync(pkg, { recursive: true })
  mkdirSync(join(prefix, 'bin'))
  writeFileSync(join(root, 'version'), '0.175.0')
  script(join(pkg, 'codex.js'), `echo "codex-cli $(cat '${join(root, 'version')}')"`)
  symlinkSync(join(pkg, 'codex.js'), join(prefix, 'bin', 'codex'))
  lines = []
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const host = (platform: NodeJS.Platform = 'darwin') => codexUpdateHost({
  dataDir: root, env: async () => ({ PATH: join(prefix, 'bin') + ':/usr/bin:/bin' }), log: (line) => { lines.push(line) }, platform,
})

describe.skipIf(process.platform === 'win32')('the update behind Skip, on this computer (#6109)', () => {
  it('finds the Codex agents launch, runs the npm beside it, and reads the new version from the program', async () => {
    script(join(prefix, 'bin', 'npm'), `[ "$*" = "install -g @openai/codex@latest" ] && [ ! -t 0 ] && echo 0.180.0 > '${join(root, 'version')}'`)
    const deps = host()
    const program = (await deps.program())!
    expect(installerOf(program.real, 'darwin')).toMatchObject({ kind: 'npm', command: join(prefix, 'bin', 'npm') })
    await createCodexUpdate(deps).skipped()
    expect(lines).toEqual(['[codex-update] update · npm · 0.175.0 → 0.180.0 · worked'])
    expect(JSON.parse(readFileSync(join(root, UPDATES_FILE), 'utf8'))).toEqual([])
  })

  it('ends an installer past its time with the process group it started', async () => {
    const child = join(root, 'child.pid')
    script(join(prefix, 'bin', 'npm'), `sleep 30 & echo $! > '${child}.part' && mv '${child}.part' '${child}'; wait`)
    const deps = host()
    let pid = 0
    const ran = deps.run(join(prefix, 'bin', 'npm'), [], {}, 3_000, async (started) => { pid = started })
    await vi.waitFor(() => { expect(existsSync(child)).toBe(true) }, { timeout: 3_000 })
    expect(await ran).toBe('timeout')
    expect(pid).toBeGreaterThan(0)
    const sleeper = Number(readFileSync(child, 'utf8'))
    expect(() => process.kill(sleeper, 0)).toThrow()
  })

  it('leaves nothing of the group once it says timeout: a child that outlives the ask to end is ended too', async () => {
    const child = join(root, 'child.pid')
    // The child ignores SIGTERM; npm itself ends by it. A put-back after must not run beside the child.
    script(join(prefix, 'bin', 'npm'), `sh -c 'trap "" TERM; sleep 30' & echo $! > '${child}.part' && mv '${child}.part' '${child}'; wait`)
    const ran = host().run(join(prefix, 'bin', 'npm'), [], {}, 3_000, async () => {})
    await vi.waitFor(() => { expect(existsSync(child)).toBe(true) }, { timeout: 3_000 })
    expect(await ran).toBe('timeout')
    const left = Number(readFileSync(child, 'utf8'))
    await vi.waitFor(() => { expect(() => process.kill(left, 0)).toThrow() }, { timeout: 1_000 })
  })

  it('reads a process\'s start time while it runs, and none once it is gone', async () => {
    const deps = host()
    expect(await deps.started(process.pid)).toMatch(/\d\d:\d\d:\d\d/)
    expect(await deps.started(2 ** 22 + 7)).toBeNull()
  })

  it('keeps its record whole, and reads a damaged one as none', async () => {
    const deps = host()
    const entry = { key: '1:2', version: '0.175.0', path: '/p', real: '/p', state: 'failed' as const, at: 5 }
    await deps.write([entry])
    expect(await deps.read()).toEqual([entry])
    writeFileSync(join(root, UPDATES_FILE), '{ not json')
    expect(await deps.read()).toEqual([])
    expect(existsSync(join(root, UPDATES_FILE))).toBe(false)
  })

  it('answers a program that gives no version as none', async () => {
    writeFileSync(join(root, 'version'), '')
    script(join(prefix, 'lib', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'), 'exit 3')
    expect(await host().version(join(prefix, 'bin', 'codex'))).toBeNull()
  })
})
