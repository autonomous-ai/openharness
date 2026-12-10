import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { env } from '../config/env.js'
import { installedNodePath, managedNodePath, nodeMajorOf } from './nodeRuntime.js'

describe('nodeMajorOf', () => {
  it('reads the runtime folder', () => {
    expect(nodeMajorOf('/Users/a/.harness/runtime/node-v24.22.2-darwin-arm64/bin/node')).toBe(24)
    expect(nodeMajorOf('C:\\Users\\a\\.harness\\runtime\\node-v22.23.2-win32-x64\\node.exe')).toBe(22)
    expect(nodeMajorOf('/home/a/.harness/runtime/node-v22.23.2-linux-x64/libexec/harnessd/harnessd')).toBe(22)
    expect(nodeMajorOf('/usr/local/bin/node')).toBeNull()
  })
})

// One reader of current-node: what it names is the managed Node only inside the runtime folder, its path resolved
// before that is checked, and a file.
describe('the managed Node', () => {
  const saved = env.ADAPTER_RUNTIME_DIR
  let root = ''
  afterEach(() => {
    env.ADAPTER_RUNTIME_DIR = saved
    if (root) rmSync(root, { recursive: true, force: true })
    root = ''
  })
  /** A runtime folder of this test's own, current-node naming [named]; [files] laid down as executables. */
  const runtime = (named: (runtime: string) => string, ...files: Array<(runtime: string) => string>): string => {
    root = mkdtempSync(join(tmpdir(), 'node-runtime-'))
    const at = env.ADAPTER_RUNTIME_DIR = join(root, 'runtime')
    for (const file of files) {
      mkdirSync(dirname(file(at)), { recursive: true })
      writeFileSync(file(at), '', { mode: 0o755 })
    }
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, 'current-node'), `${named(at)}\n`)
    return at
  }
  const node = (at: string) => join(at, 'node-v24.11.0-darwin-arm64', 'bin', 'node')

  it('is the Node current-node names in the runtime folder', () => {
    const at = runtime(node, node)
    expect(managedNodePath()).toBe(node(at))
    expect(installedNodePath()).toBe(node(at))
  })

  it('is the running Node where current-node names a file outside the runtime folder, or a folder', () => {
    const outside = (at: string) => join(dirname(at), 'node')
    runtime((at) => `${at}${sep}..${sep}node`, outside)
    expect(managedNodePath()).toBe(process.execPath)
    expect(installedNodePath()).toBeNull()
    rmSync(root, { recursive: true, force: true })
    runtime((at) => dirname(dirname(node(at))), node)
    expect(managedNodePath()).toBe(process.execPath)
    expect(installedNodePath()).toBeNull()
  })
})
