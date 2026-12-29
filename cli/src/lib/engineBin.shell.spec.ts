import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ShellAnswer } from './askShell.js'
const subprocess = vi.hoisted(() => ({ ask: vi.fn() }))
vi.mock('./askShell.js', () => ({ askShell: subprocess.ask }))
let answer: (value: ShellAnswer) => void
const answered = (stdout: string) => answer({ ended: 'exited', code: 0, stdout })
const roots: string[] = []
beforeEach(() => {
 vi.resetModules(); subprocess.ask.mockReset()
 subprocess.ask.mockImplementation(() => new Promise<ShellAnswer>(done => { answer = done }))
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
 const root = mkdtempSync(join(tmpdir(), 'engine-path-shell-')); roots.push(root)
 const bin = join(root, 'only-in-shell'); mkdirSync(bin)
 const executable = join(bin, 'opencode'); writeFileSync(executable, 'engine', { mode: 0o700 })
 vi.stubEnv('HOME', root); vi.stubEnv('USERPROFILE', root); vi.stubEnv('PATH', join(root, 'missing'))
 vi.stubEnv('SHELL', '/test/bash'); vi.stubEnv('NODE_ENV', 'production')
 return { root, bin, executable }
}
it.skipIf(process.platform === 'win32')('shares the first shell between discovery and launch and waits for its complete PATH', async () => {
 const { bin, executable } = fixture()
 const mod = await import('./engineBin.js')
 const snapshot = mod.agentCommandOwnershipSnapshotAsync(), launch = mod.opencodeBinAsync()
 expect(subprocess.ask).toHaveBeenCalledTimes(1)
 expect(subprocess.ask.mock.calls[0][1][0]).toBe('-ic')
 answered(`banner\n__HARNESS_ENGINE_PATH__=${bin}\n`)
 expect(await launch).toBe(executable)
 expect((await snapshot).engineCandidates?.get('opencode')?.[0]?.path).toBe(executable)
 expect((await mod.agentCommandOwnershipSnapshotAsync()).engineCandidates?.get('opencode')).toHaveLength(1)
 expect(subprocess.ask).toHaveBeenCalledTimes(1)
})
// The cut itself, of the shell and all it started, is lib/askShell.ts's: askShell.spec.ts.
it.skipIf(process.platform === 'win32')('asks within 5 s and 64 KiB, and keeps daemon-PATH discovery when the shell is cut at its deadline', async () => {
 const { bin, executable } = fixture(); vi.stubEnv('PATH', bin)
 const log = vi.spyOn(console, 'error').mockImplementation(() => {})
 const mod = await import('./engineBin.js'), pending = mod.agentCommandOwnershipSnapshotAsync()
 expect(subprocess.ask.mock.calls[0][2]).toEqual({ deadlineMs: 5_000, maxBytes: 64 * 1024 })
 answer({ ended: 'deadline' })
 expect((await pending).engineCandidates?.get('opencode')?.[0]?.path).toBe(executable)
 expect(log).toHaveBeenCalledWith(expect.stringContaining('ENGINE_PATH_TIMEOUT'))
 await mod.agentCommandOwnershipSnapshotAsync()
 expect(subprocess.ask).toHaveBeenCalledTimes(1)
})
it.skipIf(process.platform === 'win32')('does not publish an old shell answer after PATH changes', async () => {
 const { bin, root } = fixture(), mod = await import('./engineBin.js')
 const pending = mod.agentCommandOwnershipSnapshotAsync()
 const changed = expect(pending).rejects.toThrow('ENGINE_LOOKUP_CHANGED')
 vi.stubEnv('PATH', root)
 answered(`__HARNESS_ENGINE_PATH__=${bin}\n`)
 await changed
 const next = mod.agentCommandOwnershipSnapshotAsync()
 expect(subprocess.ask).toHaveBeenCalledTimes(2)
 answered('__HARNESS_ENGINE_PATH__=\n')
 expect((await next).engineCandidates?.get('opencode')).toEqual([])
})
it.skipIf(process.platform === 'win32')('never joins a synchronous reader\'s old PATH capture as evidence for a new PATH', async () => {
 const { bin, root } = fixture(), mod = await import('./engineBin.js')
 mod.agentCommandOwnershipSnapshot()
 expect(subprocess.ask).toHaveBeenCalledTimes(1)
 vi.stubEnv('PATH', root)
 const pending = mod.agentCommandOwnershipSnapshotAsync()
 const changed = expect(pending).rejects.toThrow('ENGINE_PATH_CHANGED')
 answered(`__HARNESS_ENGINE_PATH__=${bin}\n`)
 try { await changed } finally { answered('__HARNESS_ENGINE_PATH__=\n') }
})
