/**
 * The end of a stack an end-to-end script started: its direct children, each in a process group of its own.
 */
import type { ChildProcess } from 'node:child_process'

export interface TeardownOptions {
  /** How long a group has after its SIGTERM before its SIGKILL. */
  graceMs?: number
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const exited = (child: ChildProcess) => child.exitCode != null || child.signalCode != null

async function stopChild(child: ChildProcess, graceMs: number): Promise<void> {
  if (!child.pid || exited(child)) return
  try { process.kill(-child.pid, 'SIGTERM') } catch { return }
  const end = Date.now() + graceMs
  while (!exited(child) && Date.now() < end) await delay(50)
  if (!exited(child)) try { process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ }
}

export async function teardownStack(children: readonly ChildProcess[], _pidsDir: string, options: TeardownOptions = {}): Promise<void> {
  await Promise.all([...children].reverse().map(child => stopChild(child, options.graceMs ?? 5_000)))
}
