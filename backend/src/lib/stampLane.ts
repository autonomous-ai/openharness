/** At most this many last-seen stamps and activity marks at a time in one process, of the 20 connections its requests share
 *  (lib/databaseUrl.ts). Many fall due together, each person's marks as the UTC day turns, and each write holds its connection
 *  until the database has it. */
export const STAMPS_AT_ONCE = 4

/** Runs what it is given, at most `limit` at a time, in the order asked. `idle` settles once nothing runs or waits. */
export function createLane(limit: number): { run<T>(work: () => Promise<T>): Promise<T>; idle(): Promise<void> } {
  let running = 0
  const waiting: Array<() => void> = []
  let idling: Array<() => void> = []
  const run = async <T>(work: () => Promise<T>): Promise<T> => {
    if (running < limit) running++
    else await new Promise<void>((resolve) => { waiting.push(resolve) }) // its place is handed over, not given back
    try { return await work() } finally {
      const next = waiting.shift()
      if (next) next()
      else if (--running === 0) { for (const settle of idling) settle(); idling = [] }
    }
  }
  return { run, idle: async () => { if (running) await new Promise<void>((resolve) => { idling.push(resolve) }) } }
}

/** This process's one lane for them. A place is never asked for from inside another. */
export const { run: inStampLane, idle: stampsWritten } = createLane(STAMPS_AT_ONCE)
