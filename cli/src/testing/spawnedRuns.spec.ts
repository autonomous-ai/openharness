import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commandLines } from './spawnedRuns.js'

describe('what ps says of some processes', () => {
  const kids: ChildProcess[] = [], folders: string[] = []
  afterEach(() => {
    vi.unstubAllEnvs()
    for (const kid of kids.splice(0)) kid.kill()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  // Its ps took a second for a list of two, and ten on a busy Mac: every other story in that test's process stood still for as long (2026-12-30).
  it.skipIf(process.platform !== 'darwin')('is asked of each by itself on macOS', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'ps-'))
    folders.push(folder)
    writeFileSync(join(folder, 'ps'), '#!/bin/sh\nfor some; do :; done\ncase "$some" in *,*) exec /bin/sleep 30;; esac\nexec /bin/ps "$@"\n')
    chmodSync(join(folder, 'ps'), 0o755)
    vi.stubEnv('PATH', `${folder}:${process.env.PATH}`)
    kids.push(...['31', '32'].map((seconds) => spawn('/bin/sleep', [seconds], { stdio: 'ignore' })))
    await vi.waitFor(() => expect(kids.every(({ pid }) => pid)).toBe(true))
    const [one, other] = kids.map(({ pid }) => pid!) as [number, number]
    expect(commandLines([one, 99_999_999, other])).toEqual(new Map([[one, '/bin/sleep 31'], [other, '/bin/sleep 32']]))
  }, 20_000)
})
