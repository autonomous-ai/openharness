import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

// A holder that can't start (out of processes or files): Node tells it later, by an `error` event (#6109, part 2).
let failing = false
vi.mock('node:child_process', async (real) => {
  const actual = await real<typeof import('node:child_process')>()
  return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) => {
    if (!failing) return actual.spawn(...args)
    const child = Object.assign(new EventEmitter(), { pid: undefined, kill: () => true })
    process.nextTick(() => { child.emit('error', Object.assign(new Error('spawn'), { code: 'EAGAIN' })) })
    return child
  } }
})
const { codexUpdateHost } = await import('./codexUpdateHost.js')

let root = ''
afterEach(() => { failing = false; if (root) rmSync(root, { recursive: true, force: true }) })

it.skipIf(process.platform === 'win32')('takes no hold, and goes on, when its holder can\'t start', async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-hold-')))
  const host = codexUpdateHost({ dataDir: root, home: join(root, 'home'), env: async () => ({ PATH: '/usr/bin:/bin' }), log: () => {}, platform: process.platform })
  failing = true
  expect(await host.hold()).toBeNull()
  await new Promise((resolve) => { setTimeout(resolve, 50) })
})
