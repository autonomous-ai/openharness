import chokidar, { type FSWatcher } from 'chokidar'
import { guardTranscripts, pathToWatch } from '../../lib/pathToWatch.js'
import { isTranscriptFile, transcriptWaits } from '../../lib/transcriptWaits.js'
import type { Watcher } from '../../watcher/watcher.js'
import { createLiveSessions, type LiveSessionDeps } from './liveSessions.js'
import type { OtherStreams } from './otherStreams.js'

/** The core watches file names and asks workers to read. Only legacy engines use the local tailer. The other engines'
 *  transcripts are their worker's to tail: a drain of one of their sessions asks it to read (core/engines/otherStreams.ts). */
export function createLiveWatcher(local: Watcher, deps: Omit<LiveSessionDeps, 'watch' | 'unwatch'>, others: Pick<OtherStreams, 'drain' | 'drainAll'>) {
  /** Each followed transcript by the path chokidar was given, which names its changes: on Windows its long name, as a
   *  folder watched by a short one would abort the core at its first change (lib/pathToWatch.ts). One that cannot be
   *  watched is read by the reconciliation alone. */
  const paths = new Map<string, string>()
  const followed = (watchedAs: string): string => paths.get(watchedAs) ?? watchedAs
  const followUps = new Map<string, ReturnType<typeof setTimeout>>()
  let signals: FSWatcher | null = null
  const change = (path: string): void => {
    live.changed(path)
    // Chokidar suppresses a second change to the same file within 50 ms. A Codex turn can finish
    // and its transcript be shortened before that window closes, after the first read already ran.
    // Read once more after the window so that rewrite cannot remain invisible until reconciliation.
    clearTimeout(followUps.get(path))
    followUps.set(path, setTimeout(() => {
      followUps.delete(path)
      live.changed(path)
    }, 60))
  }
  /** A transcript waited for is a regular file now: chokidar, which dropped it as missing or deleted, watches it anew,
   *  and the change it missed meanwhile is read. It is looked at once more, as one gone again by chokidar's ask is
   *  refused by the guard, which tells nobody. */
  const present = (path: string): void => {
    let found = false
    for (const [watchedAs, given] of paths) {
      if (given !== path) continue
      found = true
      void signals?.unwatch(watchedAs)
      signals?.add(watchedAs)
      check(watchedAs, given)
    }
    if (found) live.changed(path)
  }
  /** Chokidar is handed only regular files (lib/pathToWatch.ts), as closing a folder watch blocks the loop 0.5-6 s on
   *  macOS (#4890): a transcript that is not one is waited for instead. A check that settles once the path is no longer
   *  followed, or the watcher stopped, does nothing. One found a file is added again: it may have appeared after
   *  chokidar's own look, and chokidar ignores an add of a file it watches. */
  const check = (watchedAs: string, path: string): void => {
    void isTranscriptFile(path).then(file => {
      if (paths.get(watchedAs) !== path || !signals) return
      if (file) signals.add(watchedAs)
      else transcriptWaits.wait(path, () => present(path))
    })
  }
  const live = createLiveSessions({ ...deps,
    watch(path) {
      const watchedAs = pathToWatch(path)
      if (watchedAs === undefined) return
      paths.set(watchedAs, path)
      if (!signals) return // start() watches and checks it.
      signals.add(watchedAs)
      check(watchedAs, path)
    },
    unwatch(path) {
      for (const [watchedAs, given] of paths) {
        if (given !== path) continue
        paths.delete(watchedAs)
        void signals?.unwatch(watchedAs)
      }
      transcriptWaits.cancel(path)
    },
  })
  const watcher: Pick<Watcher, 'on' | 'start' | 'stop' | 'addSession' | 'removeSession' | 'hold' | 'tails' | 'setTail' | 'pollSession' | 'caughtUp' | 'pollAll'> = {
    on: local.on.bind(local),
    start() {
      local.start()
      if (signals) return
      signals = guardTranscripts(chokidar.watch([...paths.keys()], { ignoreInitial: true }))
        .on('add', path => live.changed(followed(path))).on('change', path => change(followed(path)))
        .on('unlink', path => {
          const given = followed(path)
          live.changed(given)
          if (paths.has(path)) transcriptWaits.wait(given, () => present(given))
        })
      for (const [watchedAs, path] of paths) check(watchedAs, path)
    },
    async stop() {
      for (const timer of followUps.values()) clearTimeout(timer)
      followUps.clear()
      for (const path of paths.values()) transcriptWaits.cancel(path)
      // Cleared before the close is awaited, so a check that settles meanwhile starts no wait.
      const closing = signals
      signals = null
      await Promise.all([local.stop(), live.stop(), closing?.close()])
    },
    async addSession(session, options) {
      if (!deps.handles(session.engine)) return local.addSession(session, options)
      await local.removeSession(session.sessionId)
      const bound = deps.bySession(session.sessionId)
      if (bound?.transcriptPath === session.transcriptPath) await live.follow(bound, options)
    },
    async removeSession(id) { await Promise.all([local.removeSession(id), live.removeSession(id)]) },
    // The engine worker's tail first: a spelling other than its own may name its file still (#6088).
    hold: async (id, path, timeout, attach) => await live.hold(id, path, timeout, attach) ?? local.hold(id, path, timeout, attach),
    tails: (id, path) => live.tails(id, path) || local.tails(id, path),
    setTail(id, offset) { local.setTail(id, offset); live.setTail(id, offset) },
    async pollSession(id) { await Promise.all([local.pollSession(id), live.pollSession(id), others.drain(id)]) },
    // Under a master that runs no engine worker the session's tail is this process's own.
    async caughtUp(id) {
      const session = deps.bySession(id)
      if (!session || deps.handles(session.engine)) return live.pollSession(id)
      // Its lines are dropped while either is held (transcripts/ingest.ts).
      return await local.caughtUp(id) && !session.identityHold && !session.interpretationHold
    },
    async pollAll() { await Promise.all([local.pollAll(), live.pollAll(), others.drainAll()]) },
  }
  return { live, watcher }
}
