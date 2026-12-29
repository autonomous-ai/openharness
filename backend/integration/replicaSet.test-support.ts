import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MongoClient } from 'mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server-core'

/**
 * A fresh loopback replica set of one member for each of `priorities` (0: never elected). Its primary gives up once it has
 * not heard from a majority for MongoDB's own default of 10 s: the library's 0.5 s made it step down, and cut off the write
 * under way, whenever a busy computer held the other members still for a moment (#5755). `args` are mongod's own.
 */
export async function replicaSetOf(priorities: number[], args: string[] = []): Promise<MongoMemoryReplSet> {
  const set = new MongoMemoryReplSet({ binary: { version: '7.0.24', downloadDir: join(tmpdir(), 'harness-super-tab-mongodb-binaries') },
    instanceOpts: priorities.map(priority => ({ replicaMemberConfig: { priority }, args })),
    replSet: { count: priorities.length, ip: '127.0.0.1', storageEngine: 'wiredTiger', configSettings: { electionTimeoutMillis: 10_000 } } })
  let up = false
  await Promise.all([set.start().finally(() => { up = true }), standAtOnce(set, () => up)])
  return set
}

/** The first member stands for election as soon as the set is made, which would else wait out those 10 s first. Nothing is
 *  asked of it before every member runs: on a slow computer that would hold up their start. */
async function standAtOnce(set: MongoMemoryReplSet, done: () => boolean): Promise<void> {
  const pause = () => new Promise(resolve => setTimeout(resolve, 50))
  while (!done() && !(set.servers.length && set.servers.every(server => server.instanceInfo))) await pause()
  if (done()) return
  const client = new MongoClient(`mongodb://127.0.0.1:${set.servers[0]!.instanceInfo!.port}`, { directConnection: true })
  try {
    while (!done()) {
      try { await client.db('admin').command({ replSetStepUp: 1 }); return } catch { await pause() } // The set is not made yet.
    }
  } finally { await client.close() }
}
