/**
 * `harness chief watch`: its brain at work (chief/watch/command.ts). `harness chief forget`: everything Chief has kept here
 * for the account signed in (devices/harness-pro/docs/chief.md, "Design: what is stored"). Chief's process sees its folder
 * gone and starts over (chief/main.ts).
 */
import { existsSync, renameSync, rmSync } from 'node:fs'
import { helpAsked } from '../lib/helpAsked.js'
import { chiefFolder } from './main.js'
import { runWatch, WATCH_USAGE } from './watch/command.js'

const USAGE = `Usage: harness chief watch
       harness chief forget

watch opens a page that shows how Chief thinks: what went in, what it thought, what it decided.

forget deletes what Chief has kept on this computer for your account: your agents' messages, its page, your rules and your
decisions. It starts over from your agents' last 24 hours.`

export async function runChiefCommand(args: string[], deps: { folder?: () => string | null; out?: (line: string) => void } = {}): Promise<number> {
  const out = deps.out ?? console.log
  if (helpAsked(args)) { out(args[0] === 'watch' ? WATCH_USAGE : USAGE); return 0 }
  if (args[0] === 'watch') return runWatch(args.slice(1), { folder: deps.folder ?? chiefFolder, out })
  if (args[0] !== 'forget' || args.length > 1) {
    out(USAGE)
    return args.length ? 2 : 0
  }
  const folder = (deps.folder ?? chiefFolder)()
  if (!folder) { out('Not signed in. Run `harness login`.'); return 1 }
  // Moved first, in one step: Chief writes nothing more into it while it is deleted.
  const gone = `${folder}.forgotten`
  rmSync(gone, { recursive: true, force: true })
  if (existsSync(folder)) renameSync(folder, gone)
  rmSync(gone, { recursive: true, force: true })
  out('Chief has forgotten everything it kept here.')
  return 0
}
