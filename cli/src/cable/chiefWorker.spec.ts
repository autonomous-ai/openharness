import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { rewardWorker } from './chiefLearning.js'

const programPath = vi.hoisted(() => vi.fn((): string | null => '/system/bin/ssh'))
vi.mock('../lib/binaryOnPath.js', () => ({ programPath }))
const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))
const job = { op: 'forget' as const, owner: 'a'.repeat(64) }
function connection() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  })
  spawn.mockReturnValueOnce(proc)
  return proc
}
afterEach(() => {
  vi.useRealTimers()
  spawn.mockReset()
})

it('refuses to start a worker without a resolved SSH program', async () => {
  programPath.mockReturnValueOnce(null)
  await expect(rewardWorker().run(job)).rejects.toThrow('Chief needs SSH')
  expect(spawn).not.toHaveBeenCalled()
})

it('uses the configured transport once, accepts a split reply and closes the idle connection', async () => {
  vi.useFakeTimers()
  const worker = rewardWorker()
  const proc = connection()
  const attempt = worker.run(job)
  expect(programPath).toHaveBeenCalledWith('ssh')
  expect(spawn).toHaveBeenCalledWith('/system/bin/ssh', expect.arrayContaining([
    '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oForwardAgent=no', 'harness-chief-gpu', 'harness-chief-policy',
  ]), expect.objectContaining({ stdio: 'pipe' }))
  expect(String(proc.stdin.read())).toBe(JSON.stringify(job) + '\n')
  await expect(worker.run(job)).rejects.toThrow(/busy/)
  proc.stdout.write('{"ok":')
  proc.stdout.write('true}\n')
  expect(await attempt).toEqual({ ok: true })
  const next = worker.run({ ...job, op:'train', version:'b'.repeat(64), examples: [] })
  await vi.advanceTimersByTimeAsync(20001)
  expect(proc.kill).not.toHaveBeenCalled()
  proc.stdout.write('{"ok":true,"promoted":false}\n')
  expect(await next).toEqual({ ok:true, promoted:false })
  expect(spawn).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(300000)
  expect(proc.kill).toHaveBeenCalledOnce()
  worker.close()
})

it.each(['bad\n', '{"ok":1}\n', 'x'.repeat(16385)])('closes malformed or oversized output, never reuses a stale reply %#', async invalid => {
  const worker = rewardWorker()
  const old = connection()
  const attempt = worker.run(job)
  old.stderr.write('sensitive upstream diagnostics')
  old.stdout.write(invalid)
  await expect(attempt).rejects.toThrow('Chief worker offline')
  expect(old.kill).toHaveBeenCalledOnce()
  const fresh = connection()
  const next = worker.run(job)
  old.stdout.write('{"ok":true}\n')
  old.emit('close')
  fresh.stdout.write('{"ok":false}\n')
  expect(await next).toEqual({ ok:false })
  fresh.stdout.write('{"ok":true}\n')
  expect(fresh.kill).toHaveBeenCalledOnce()
  worker.close()
})

it('times out a lost request and handles startup, transport and stdin failures exactly once', async () => {
  vi.useFakeTimers()
  const worker = rewardWorker()
  for (const fault of ['deadline', 'error', 'close', 'stdin', 'cancel']) {
    const proc = connection()
    const failed = expect(worker.run(job)).rejects.toThrow('Chief worker offline')
    if (fault === 'deadline') await vi.advanceTimersByTimeAsync(20000)
    else if (fault === 'stdin') proc.stdin.emit('error', Error('EPIPE'))
    else if (fault === 'cancel') worker.close()
    else proc.emit(fault)
    await failed
    expect(proc.kill).toHaveBeenCalledOnce()
  }
  expect(vi.getTimerCount()).toBe(0)
})
