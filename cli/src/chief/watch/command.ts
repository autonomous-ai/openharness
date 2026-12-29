/** `harness chief watch`: Chief's brain at work, in the browser, or as lines (devices/harness-pro/docs/chief.md, "Watching it"). */
import { openInBrowser } from '../../lib/openInBrowser.js'
import type { Answers, Brief, Watched } from './protocol.js'
import { serve } from './serve.js'
import { openWatcher } from './watcher.js'

export const WATCH_USAGE = `Usage: harness chief watch [--json | --cases]

Opens a page that shows Chief's brain at work: what went in, what it thought, what it decided, live and back seven days.
It stays on this computer, and ends with Ctrl-C.

  --json   print each step whole as it comes, a line each, instead of the page
  --cases  print what you marked right or wrong, a line each, and end`

export interface WatchDeps {
  folder: () => string | null
  out: (line: string) => void
  err: (line: string) => void
  open: (url: string) => boolean
  signal: AbortSignal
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
  const { out, err, open, folder: find } = { out: console.log, err: console.error, open: openInBrowser, ...deps }
  if (args.length > 1 || (args[0] !== undefined && args[0] !== '--json' && args[0] !== '--cases')) {
    const help = args[0] === '--help' || args[0] === '-h'
    out(WATCH_USAGE)
    return help ? 0 : 2
  }
  const folder = find()
  if (!folder) { err('Not signed in. Run `harness login`.'); return 1 }
  let { signal } = deps
  if (!signal) {
    const over = new AbortController()
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(name, () => over.abort())
    signal = over.signal
  }
  const watched = openWatcher(folder, err)
  try {
    if (args[0] === '--cases') {
      await watched.ready
      for (const one of await watched.ask({ get: 'cases' }) as Answers['cases']) out(JSON.stringify(one))
      return 0
    }
    if (args[0] === '--json') { await watched.ready; await lines(watched, { out, signal }); return 0 }
    const server = await serve(watched)
    try {
      out(open(server.url) ? `Chief's brain is open in your browser: ${server.url}\nCtrl-C ends it.` : `Open this in a browser on this computer: ${server.url}\nCtrl-C ends it.`)
      await until(signal)
    } finally { await server.close() }
    return 0
  } finally { watched.close() }
}
