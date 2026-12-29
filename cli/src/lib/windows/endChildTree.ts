/**
 * Ending a child Node started, and everything it started, on Windows: the phone's engine sign-in (lib/engineSignIn.ts)
 * and Orca's focus watch (cable/hosts/orca.ts). A kill there is TerminateProcess of the child alone, so its tree is
 * ended (treeKill.ts).
 *
 * Until Node has seen the child exit it holds the child's handle, so Windows gives its pid to no other process; once it
 * has, the pid, and the parent pid of what it started, can be another's. So the child is ended through its handle, never
 * by its pid, and a table read after it exited ends nothing it lists (#5390).
 */
import type { ChildProcess } from 'node:child_process'
import { endProcessTree, processTreeKillDeps, type TreeKillOutcome } from './treeKill.js'

/** End [child]'s tree while it still runs: `gone` for one that has exited or never started. Never rejects. */
export function endChildTree(child: ChildProcess): Promise<TreeKillOutcome> {
  const running = (): boolean => child.exitCode === null && child.signalCode === null
  if (child.pid === undefined || !running()) return Promise.resolve('gone')
  const byPid = processTreeKillDeps(null)
  return endProcessTree(child.pid, {
    ...byPid,
    rows: async () => { const rows = await byPid.rows(); return running() ? rows : null },
    kill: (pid) => { if (pid === child.pid) child.kill('SIGKILL'); else byPid.kill(pid) },
  })
}
