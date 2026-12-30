/** `harness chief watch`: Chief's brain at work, in the browser (devices/harness-pro/docs/chief.md, "Watching it"). */
import { accountMachines, isLinked } from '../../accounts/computers.js'
import { openDaemon, whereFor } from '../../agentClient/daemon.js'
import { openInBrowser } from '../../lib/openInBrowser.js'
import { findChief, watchElsewhere, whereOf, type Found } from './remote.js'
import { sayKept } from './store.js'
import { keptAddress, openAt } from './address.js'
import { doorOf, isServed, serve, urlOf, type Address } from './serve.js'
import { openWatcher } from './watcher.js'

export const WATCH_USAGE = `Usage: harness chief watch
       harness chief watch off

Opens a page that shows Chief's brain at work: what went in, what it thought, what it decided, live and back seven days.
It finds the computer of yours that Chief runs on. The page is on this one, and ends with Ctrl-C.

Chief keeps this log only once you have watched it, from then on, for seven days. off ends that and deletes the log, on each
of your computers. The steps you marked stay.`

export interface WatchDeps {
  folder: () => string | null
  out: (line: string) => void
  err: (line: string) => void
  open: (url: string) => boolean
  signal: AbortSignal
  found: Found
  /** Has the devices process give the person's other computers what was written. False while there is none here. */
  tell: () => Promise<boolean>
}

/** Over the paired relay every `harness` verb with `--machine` takes. */
const paired: Found = {
  async computers() {
    return (await accountMachines()).filter((one) => !one.local && one.state !== 'offline' && isLinked(one.machineId)).map((one) => ({ id: one.machineId, name: one.name }))
  },
  async open(id) {
    const open = (): ReturnType<typeof openDaemon> => openDaemon(whereFor(undefined), id)
    let line = open()
    await line
    return {
      async ask(payload, timeoutMs) {
        const mine = line
        try { return await (await mine).request('notice_post', payload, timeoutMs) } catch (error) {
          // Harness started again, here or there, or the way broke: whoever asks next has a new line, one for all of them.
          if (line === mine) {
            line = open()
            line.catch(() => { /* told by the next question, which opens another */ })
            mine.then((old) => old.close(), () => {})
          }
          throw error
        }
      },
      close: () => { line.then((one) => one.close(), () => {}) },
    }
  },
}

const until = (signal: AbortSignal): Promise<void> => new Promise((done) => {
  if (signal.aborted) done()
  else signal.addEventListener('abort', () => done(), { once: true })
})

export async function runWatch(args: string[], deps: Partial<WatchDeps> & Pick<WatchDeps, 'folder' | 'tell'>): Promise<number> {
  const { out, err, open, found, folder: find, tell } = { out: console.log, err: console.error, open: openInBrowser, found: paired, ...deps }
  const isOff = args.length === 1 && args[0] === 'off'
  if (args.length && !isOff) {
    out(WATCH_USAGE)
    return 2
  }
  const folder = find()
  if (!folder) { err('Not signed in. Run `harness login`.'); return 1 }
  const others = async (): Promise<void> => { if (!await tell()) err('Harness is not running here: your other computers hear of it once it is.') }
  if (isOff) {
    sayKept(folder, false)
    out('Chief keeps no log of its steps any more. What there was is deleted here, and on your other computers as they hear of it: one that is off, once it is back. The steps you marked stay, with what was said in them; `harness chief forget` deletes those too.')
    await others()
    return 0
  }
  let { signal } = deps
  if (!signal) {
    const over = new AbortController()
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(name, () => over.abort())
    signal = over.signal
  }
  const said = (at: Address, more: string): void => {
    const url = urlOf(at)
    out(open(doorOf(at)) ? `Chief's brain is open in your browser: ${url}\n${more}` : `Open this in a browser on this computer: ${url}\n${more}`)
  }
  // One page a computer: the one that runs is opened.
  const kept = keptAddress(folder)
  if (kept && await isServed(kept)) { said(kept, 'It runs already, in another terminal.'); return 0 }
  const here = await whereOf(folder)
  sayKept(folder, true)
  void others()
  const there = await findChief(here, found, err)
  const watched = there ? watchElsewhere(there, err) : openWatcher(folder, err)
  try {
    if (there) err(`Chief runs on ${there.name}.`)
    const server = await openAt(folder, (at) => serve(watched, at), { signal })
    if (signal.aborted) { if ('close' in server) await server.close(); return 0 }
    if (!('close' in server)) { said(server, 'It runs already, in another terminal.'); return 0 }
    try {
      said(server, 'Ctrl-C ends it.')
      await until(signal)
    } finally { await server.close() }
    return 0
  } finally { watched.close() }
}
