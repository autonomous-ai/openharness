/**
 * `gridBinaryPath`'s last two steps, from gridBinary.js itself so the core gate runs this spec (#4980).
 *
 * The core reaches this file only through engineLaunch.ts's default `gridBinaryPath()`, which reads the real
 * environment: on a machine with an executable ~/.local/bin/grid it returns there and the final `return GRID_BINARY`
 * never runs. The core gate's count for this file must not depend on what the machine has installed.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeExecutable } from '../testing/executableFixture.js'

let root = ''
const savedRuntimeDir = process.env.ADAPTER_RUNTIME_DIR

/** `env.ADAPTER_RUNTIME_DIR` is read at import time, so the module is loaded fresh per case, over a runtime dir with
 *  no `current-grid`: no managed grid stands in front of the steps under test. */
async function load() {
  vi.resetModules()
  process.env.ADAPTER_RUNTIME_DIR = join(root, 'runtime')
  return import('./gridBinary.js')
}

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
  it('is the bare name when neither PATH nor the installer directory under HOME has a grid', async () => {
    const { gridBinaryPath } = await load()

    expect(gridBinaryPath({ PATH: '', HOME: join(root, 'home') }, 'darwin')).toBe('grid')
  })

  it("is the installer's own grid under HOME when PATH has none", async () => {
    const bin = join(root, 'home', '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    writeExecutable(join(bin, 'grid'), '#!/bin/sh\nexit 0\n')
    const { gridBinaryPath } = await load()

    expect(gridBinaryPath({ PATH: '', HOME: join(root, 'home') }, 'darwin')).toBe(join(bin, 'grid'))
  })
})
