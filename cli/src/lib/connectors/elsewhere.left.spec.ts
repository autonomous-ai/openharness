/**
 * An engine's connector read goes on to its own end, on real processes: no signal of Harness's and no exit of a Harness
 * process ends it. The engine is a fake (testing/fakeEngineProgram.ts): the real ones are never run.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../../config/env.js'
import { writeExecutable } from '../../testing/executableFixture.js'
import { fakeEngineProgram, type FakeEngineProgram } from '../../testing/fakeEngineProgram.js'
import { alive } from '../../testing/spawnedRuns.js'
import { elsewhere } from './elsewhere.js'

const MODULE = JSON.stringify(new URL('./elsewhere.ts', import.meta.url).href)
const LOADER = new URL('../../../node_modules/tsx/dist/loader.mjs', import.meta.url).href
const MAX_BYTES = 4 * 1024 * 1024

describe.skipIf(process.platform === 'win32')('an engine\'s connector read', { timeout: 60_000 }, () => {
  let dir = ''
  let fake: FakeEngineProgram
  let warn = vi.spyOn(console, 'warn')
  /** A program in front of the fake, which it becomes, as a read's own words name none of its modes. */
  function program(name: string, script: string): string {
    const path = join(dir, name)
    writeExecutable(path, `#!/bin/sh\n${script}\n`)
    return path
  }
  const read = (bin: string) => elsewhere({ binary: (name) => name === 'claude' ? bin : null })
  const lines = () => warn.mock.calls.map(([line]) => String(line))

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'connector-read-')))
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, dir)
    fake = fakeEngineProgram(join(dir, 'fake'))
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(async () => {
    await fake.cleanup()
    warn.mockRestore()
    vi.unstubAllEnvs()
    rmSync(join(env.ADAPTER_DATA_DIR, 'engine-runs.json'), { force: true })
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('goes on when the process that started it is killed, gets no signal, and ends by itself', async () => {
    const waits = program('waits', `exec '${fake.bin}' wait`)
    const starter = spawn(process.execPath, ['--import', LOADER, '--input-type=module', '-e', `
      const { elsewhere } = await import(${MODULE})
      await elsewhere({ binary: (name) => name === 'claude' ? ${JSON.stringify(waits)} : null })
    `], { stdio: ['ignore', 'ignore', 'inherit'] })
    try {
      const pid = await fake.pid()
      const gone = new Promise((done) => { starter.once('close', done) })
      starter.kill('SIGKILL')
      await gone
      expect(alive(pid)).toBe(true)
    } finally {
      starter.kill('SIGKILL')
    }
    fake.go()
    expect(await fake.ended()).toBe('wrote it all')
    // The next read waits for its turn, and has it.
    const page = await read(program('answers', 'echo "claude.ai Gmail: https://gmail.mcp.example/mcp - ✔ Connected"'))
    expect(page.connections.gmail).toEqual({ claude: 'connected' })
    expect(fake.signals()).toBeNull()
    expect(readdirSync(dir).filter((name) => name.startsWith('harness-engine-'))).toEqual([])
  })

  it('past 4 MiB is no answer, gets no signal, and ends by itself', async () => {
    // Over by more than a pipe holds: it would still be writing when it is ended.
    const page = await read(program('over', `exec '${fake.bin}' flood ${MAX_BYTES + 1024 * 1024}`))
    expect(page.connections.gmail).toEqual({ claude: 'not_connected' })
    expect(await fake.ended()).toBe('wrote it all')
    expect(fake.signals()).toBeNull()
    const noAnswer = ['[connections] claude could not say what it holds: Error']
    expect(lines()).toEqual(noAnswer)
    await read(program('whole', `exec '${fake.bin}' flood ${MAX_BYTES}`))
    expect(lines()).toEqual(noAnswer)
  })
})
