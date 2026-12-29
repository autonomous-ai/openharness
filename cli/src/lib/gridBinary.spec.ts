/**
 * `gridBinaryPath`'s steps and `gridCliPresence`'s answers, each under an environment the case names, from
 * gridBinary.js itself so the core gate runs this spec (#4980).
 *
 * The core reached gridBinaryPath through engineLaunch.ts's default, which reads the real PATH (vitest.setup.ts gives
 * every spec a throwaway HOME, not a PATH). On a machine whose PATH has a grid it returns at the PATH step, so the later
 * steps never run there; on one without, the PATH step's return never runs. The core gate's count for this file must
 * not depend on what the machine has installed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let root = ''
const savedRuntimeDir = process.env.ADAPTER_RUNTIME_DIR

/** `env.ADAPTER_RUNTIME_DIR` is read at import time, so the module is loaded fresh per case, over a runtime dir with
 *  no `current-grid` unless the case writes one. */
async function load() {
  vi.resetModules()
  process.env.ADAPTER_RUNTIME_DIR = join(root, 'runtime')
  return import('./gridBinary.js')
}

/** A `grid` at `dir/grid`. Only checked for access, never run, so it needs no first run (writeExecutable's); named
 *  without an extension, which Windows finds too (binaryOnPath tries the bare name last, and X_OK is F_OK there). */
function grid(dir: string): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'grid')
  writeFileSync(path, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  return path
}

/** A managed grid: inside the runtime dir, named by its `current-grid` pointer. */
function managedGrid(): string {
  const path = grid(join(root, 'runtime', 'grid-0.3.47'))
  writeFileSync(join(root, 'runtime', 'current-grid'), `${path}\n`)
  return path
}

/** Nothing on PATH, and a HOME with no installer's grid. */
const bare = () => ({ PATH: '', HOME: join(root, 'home') })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'grid-binary-'))
  mkdirSync(join(root, 'runtime'))
  mkdirSync(join(root, 'home'))
})

afterEach(() => {
  if (savedRuntimeDir === undefined) delete process.env.ADAPTER_RUNTIME_DIR
  else process.env.ADAPTER_RUNTIME_DIR = savedRuntimeDir
  rmSync(root, { recursive: true, force: true })
})

describe('gridBinaryPath', () => {
  it('is the override when there is one', async () => {
    const { gridBinaryPath } = await load()

    expect(gridBinaryPath({ ...bare(), HARNESS_GRID_BIN: '/elsewhere/grid' }, 'darwin')).toBe('/elsewhere/grid')
  })

  it("is the bare name when PATH has a grid, ahead of the installer's under HOME", async () => {
    grid(join(root, 'path-bin'))
    grid(join(root, 'home', '.local', 'bin'))
    const { gridBinaryPath } = await load()

    expect(gridBinaryPath({ ...bare(), PATH: join(root, 'path-bin') }, 'darwin')).toBe('grid')
  })

  it('is the bare name when neither PATH nor the installer directory under HOME has a grid', async () => {
    const { gridBinaryPath } = await load()

    expect(gridBinaryPath(bare(), 'darwin')).toBe('grid')
  })

  it("is the installer's own grid under HOME when PATH has none", async () => {
    const installed = grid(join(root, 'home', '.local', 'bin'))
    const { gridBinaryPath } = await load()

    expect(gridBinaryPath(bare(), 'darwin')).toBe(installed)
  })
})

describe('gridCliPresence', () => {
  it('is `missing` when there is no grid to run', async () => {
    const { gridCliPresence } = await load()

    expect(gridCliPresence(bare())).toBe('missing')
  })

  it('is `path` for a grid on PATH', async () => {
    grid(join(root, 'path-bin'))
    const { gridCliPresence } = await load()

    expect(gridCliPresence({ ...bare(), PATH: join(root, 'path-bin') })).toBe('path')
  })

  it('is `managed` for the grid the runtime pointer names', async () => {
    managedGrid()
    const { gridCliPresence } = await load()

    expect(gridCliPresence(bare())).toBe('managed')
  })

  it('is `path` for an override, even one inside the runtime dir', async () => {
    const managed = managedGrid()
    const { gridCliPresence } = await load()

    expect(gridCliPresence({ ...bare(), HARNESS_GRID_BIN: managed })).toBe('path')
  })
})
