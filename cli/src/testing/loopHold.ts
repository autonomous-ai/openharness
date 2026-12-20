/**
 * The longest the event loop did one thing without letting a timer in, counted in the CPU time of the loop's own
 * thread. A slow or busy machine that keeps the process off the CPU for a while does not read as a held loop
 * (2,356 ms by the wall clock on CI's Windows, #5777).
 *
 * It does not see a loop held by waiting (a synchronous child, a disk flush): those spend no CPU time here.
 */

/** The CPU time, in ms, of the thread this runs on: the loop's. */
function threadCpuMs(): number {
  const used = (process as { threadCpuUsage?: () => NodeJS.CpuUsage }).threadCpuUsage?.() ?? process.cpuUsage()
  return (used.user + used.system) / 1000
}

/** The longest stretch, in ms, of the loop's own work between two turns of a 1 ms timer, from now until `stop`. */
export function loopHold(): { stop(): number } {
  let last = threadCpuMs()
  let longest = 0
  const timer = setInterval(() => {
    const now = threadCpuMs()
    longest = Math.max(longest, now - last)
    last = now
  }, 1)
  return { stop: () => { clearInterval(timer); return Math.max(longest, threadCpuMs() - last) } }
}
