import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

  // The install's, for an allow rule, by real path on both sides: a link inside the runtime folder that leads out of it is
  // not (a junction on Windows, which needs no privilege), and a runtime folder reached through a link, as current-node
  // spells it, still holds its own. What runs is what current-node names, as the daemon, its service and its hooks
  // have run a Node reached through such a link (e2e/cli.e2e.ts).
  it('is judged by its real path for an allow rule, and run as current-node names it', () => {
    const at = runtime((at) => join(at, 'link', 'bin', 'node'), (at) => join(dirname(at), 'outside', 'bin', 'node'))
    symlinkSync(join(dirname(at), 'outside'), join(at, 'link'), 'junction')
    expect(installedNodePath()).toBeNull()
    expect(managedNodePath()).toBe(join(at, 'link', 'bin', 'node'))
    rmSync(root, { recursive: true, force: true })
    const linked = (at: string) => join(dirname(at), 'runtime-link')
    const real = runtime((at) => node(linked(at)), node)
    symlinkSync(real, env.ADAPTER_RUNTIME_DIR = linked(real), 'junction')
    expect(installedNodePath()).toBe(node(linked(real)))
    expect(managedNodePath()).toBe(node(linked(real)))
  })
})
