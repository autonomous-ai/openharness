import { spawnSync } from 'node:child_process'
import { HARNESS_OWNER_OPTION, paneOwnerFormat, paneOwnerOf } from '../lib/harnessSessionLabel.js'
import type { Done } from './journal.js'

/** Harness's panes on the default tmux server, as the move reads and retags them. */
export interface Tmux {
  // Each throws when tmux does not answer, or not of its panes: that is not a computer with no panes.
  /** `tmux -V`, null with no tmux. */
  version(): string | null
  /** Every tagged pane's tag, read from its pane option, or before tmux 3.0 from its start command. */
  tags(paneOptions: boolean): string[]
  /** Gives every pane tagged [from] the tag [to], each in [journal] before it is set; returns their ids. */
  retag(from: string, to: string, journal: { add(done: Done): void }): string[]
  /** Sets the tag of each of [ids] still tagged [from] to [to], as a rollback does. */
  tag(ids: readonly string[], from: string, to: string): void
}

/** What a run of tmux gives, as spawnSync says it. */
export type TmuxAnswer = { status: number | null; stdout: string; stderr?: string; error?: NodeJS.ErrnoException }
type Run = (args: string[]) => TmuxAnswer

const CALL_LIMIT_MS = 5_000

/** What tmux says with no server to list: none was ever started, or the last one ended (client.c). */
const NO_SERVER = /^no server running on |^error connecting to .* \(No such file or directory\)$/m

const whyNot = ({ status, stderr = '', error }: TmuxAnswer): string => error?.code ?? (stderr.trim().split('\n')[0] || `status ${status}`)

/**
 * The lines of a listing of panes. A tmux that is missing, or has no server, has none. Any other failure, a timeout or
 * another version's server, says nothing of them, and is thrown.
 */
export function panesListed(answer: TmuxAnswer): string[] {
  if (answer.status === 0) return answer.stdout.split('\n').filter(Boolean)
  if (answer.error?.code === 'ENOENT' || NO_SERVER.test(answer.stderr ?? '')) return []
  throw new Error(`tmux could not list its panes: ${whyNot(answer)}`)
}

/** tmux on its default server, where the daemon makes its panes: a start typed in a pane of another server names that
 *  one in TMUX, which the daemon never inherits (lib/startEnvironment.ts). */
function onDefaultServer(args: string[]): TmuxAnswer {
  const env = { ...process.env }
  delete env.TMUX
  delete env.TMUX_PANE
  // SIGKILL as in lib/patientExec.ts: a tmux client told to end exits 0, and one still sending hears no SIGTERM.
  return spawnSync('tmux', args, { encoding: 'utf8', env, timeout: CALL_LIMIT_MS, killSignal: 'SIGKILL' })
}

export function defaultTmux(run: Run = onDefaultServer): Tmux {
  const lines = (args: string[]): string[] => panesListed(run(args))
  /** Whether tmux set it: false when it refused. One that did not say may still set it. */
  const setTag = (id: string, to: string): boolean => {
    const answer = run(['set-option', '-p', '-t', id, HARNESS_OWNER_OPTION, to])
    if (answer.status === null) throw new Error(`tmux did not say whether it retagged pane ${id}: ${whyNot(answer)}`)
    return answer.status === 0
  }
  const listing = (): [id: string, tag: string][] => lines(['list-panes', '-a', '-F', `#{pane_id}|${paneOwnerFormat(true)}`])
    .map((line) => [line.slice(0, line.indexOf('|')), line.slice(line.indexOf('|') + 1)])
  const version = (): string | null => {
    const answer = run(['-V'])
    if (answer.status === 0) return answer.stdout.trim()
    if (answer.error?.code === 'ENOENT') return null
    throw new Error(`tmux could not say its version: ${whyNot(answer)}`)
  }
  return {
    version,
    tags: (paneOptions) => lines(['list-panes', '-a', '-F', paneOwnerFormat(paneOptions)]).map(paneOwnerOf),
    retag(from, to, journal) {
      // Before 3.0 a pane has no options, and the move waits while one carries the tag in its start command
      // (conditions.ts): what lists the tag there is a window's, which `set-option -p` cannot reach.
      if (!hasPaneOptions(version())) return []
      const ids: string[] = []
      for (const [id, tag] of listing()) {
        if (tag !== from) continue
        // In the journal first: a crash between the two leaves a pane the rollback sets back, never one it does not know.
        journal.add({ did: 'pane', id })
        if (!setTag(id, to)) {
          // A pane that closed since the listing runs nothing that could use an old path.
          if (!listing().some(([listed]) => listed === id)) continue
          throw new Error(`tmux could not retag pane ${id}`)
        }
        ids.push(id)
      }
      return ids
    },
    tag(ids, from, to) {
      // A pane closed since has no tag to put back, and does not stop the others. One of that number with another tag, or
      // none, is not the pane the move retagged: a rollback may come after tmux began again.
      for (const [id, tag] of listing()) if (tag === from && ids.includes(id)) setTag(id, to)
    },
  }
}

/**
 * Whether [version] has pane options (tmux 3.0). A version it cannot read is new, as lib/tmuxVersion.ts reads it: the
 * move does not load that file, which reaches beyond the move's imports, and the spec holds the two to one answer.
 */
export function hasPaneOptions(version: string | null): boolean {
  const major = /(\d+)\.\d+/.exec(version ?? '')?.[1]
  return major === undefined || Number(major) >= 3
}
