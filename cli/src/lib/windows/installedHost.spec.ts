import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { harnessPath } from '../../config/harnessHome.js'
import { writeExecutable } from '../../testing/executableFixture.js'
import { installedPtyHost } from './installedHost.js'

// The host's file name on this OS, as launch.ts looks for it in a version folder.
const BINARY = process.platform === 'win32' ? 'harness-pty.exe' : 'harness-pty'

const dirs: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'installed-host-'))
  dirs.push(dir)
  return dir
}

/** [runtime] (else a new folder) with host 0.0.1 installed and `current-pty` naming it. */
function runtimeWith(runtime = folder()): string {
  mkdirSync(join(runtime, 'pty', '0.0.1'), { recursive: true })
  writeExecutable(join(runtime, 'pty', '0.0.1', BINARY), '#!/bin/sh\nexit 0\n')
  writeFileSync(join(runtime, 'pty', 'current-pty'), '0.0.1\n')
  return runtime
}

describe('installedPtyHost', () => {
  it('is the one current-pty names, never HARNESS_PTY_BIN', () => {
    const runtime = runtimeWith()
    const named = join(folder(), BINARY)
    writeExecutable(named, '#!/bin/sh\nexit 0\n')
    vi.stubEnv('HARNESS_PTY_BIN', named)
    expect(installedPtyHost(runtime)).toBe(join(runtime, 'pty', '0.0.1', BINARY))
    rmSync(join(runtime, 'pty', 'current-pty'))
    expect(installedPtyHost(runtime)).toBeNull()
  })

  it('is the account\'s, never one ADAPTER_RUNTIME_DIR, HOME or USERPROFILE names', async () => {
    const home = folder()
    const runtimes = [runtimeWith(), runtimeWith(harnessPath('runtime', home))]
    const hosts = runtimes.map((runtime) => join(runtime, 'pty', '0.0.1', BINARY))
    // Each is a host the lookup takes in its own runtime folder.
    expect(runtimes.map((runtime) => installedPtyHost(runtime))).toEqual(hosts)
    vi.stubEnv('ADAPTER_RUNTIME_DIR', runtimes[0])
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    // As a new process starts: config/env.ts reads its folders as it loads.
    vi.resetModules()
    const fresh = await import('./installedHost.js')
    expect(hosts).not.toContain(fresh.installedPtyHost())
  })
})
