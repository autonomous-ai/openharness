/** `harness chief watch`: Chief's brain at work, in the browser, or as lines (devices/harness-pro/docs/chief.md, "Watching it"). */
import { accountMachines, isLinked } from '../../accounts/computers.js'
import { openDaemon, whereFor } from '../../agentClient/daemon.js'
import { openInBrowser } from '../../lib/openInBrowser.js'
import type { Answers, Brief, Watched } from './protocol.js'
import { findChief, watchElsewhere, whereOf, type Found } from './remote.js'
import { keptAddress, openAt } from './address.js'
import { doorOf, isServed, serve, urlOf, type Address } from './serve.js'
import { openWatcher } from './watcher.js'

export const WATCH_USAGE = `Usage: harness chief watch [--json | --cases]

Opens a page that shows Chief's brain at work: what went in, what it thought, what it decided, live and back seven days.
It finds the computer of yours that Chief runs on. The page is on this one, and ends with Ctrl-C.

  --json   print each step whole as it comes, a line each, instead of the page
  --cases  print what you marked right or wrong, a line each, and end`

export interface WatchDeps {
  folder: () => string | null
  out: (line: string) => void
  err: (line: string) => void
  open: (url: string) => boolean
  signal: AbortSignal
  found: Found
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

/** Each step once it is whole: one still under way is printed when it lands. */
async function lines(watched: Watched, { out, signal }: Pick<WatchDeps, 'out' | 'signal'>): Promise<void> {
  let printing: Promise<void> = Promise.resolve()
  const print = (steps: Brief[]): void => {
    for (const { id, kind, runs } of steps) {
      if ((kind === 'look' || kind === 'think' || kind === 'talk') && !runs) continue
      printing = printing.then(async () => { const step = await watched.ask({ get: 'step', id }); if (!('error' in step)) out(JSON.stringify(step)) })
    }
  }
  const unfollow = watched.follow((news) => print(news.steps ?? []))
  await until(signal)
  unfollow()
  await printing
}

export async function runWatch(args: string[], deps: Partial<WatchDeps> & Pick<WatchDeps, 'folder'>): Promise<number> {
  const { out, err, open, found, folder: find } = { out: console.log, err: console.error, open: openInBrowser, found: paired, ...deps }
  if (args.length > 1 || (args[0] !== undefined && args[0] !== '--json' && args[0] !== '--cases')) {
    out(WATCH_USAGE)
    return 2
  }
  const folder = find()
  if (!folder) { err('Not signed in. Run `harness login`.'); return 1 }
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
  const kept = args[0] ? null : keptAddress(folder)
  if (kept && await isServed(kept)) { said(kept, 'It runs already, in another terminal.'); return 0 }
  const there = await findChief(await whereOf(folder), found, err)
  const watched = there ? watchElsewhere(there, err) : openWatcher(folder, err)
  try {
    if ('ready' in watched) { if (args[0]) await watched.ready } else err(`Chief runs on ${there!.name}.`)
    if (args[0] === '--cases') {
      const cases = await watched.ask({ get: 'cases' }) as Answers['cases'] | { error: string }
      if ('error' in cases) { err(cases.error); return 1 }
      for (const one of cases) out(JSON.stringify(one))
      return 0
    }
    if (args[0] === '--json') { await lines(watched, { out, signal }); return 0 }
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
