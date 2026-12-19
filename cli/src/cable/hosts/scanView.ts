// What the open scan asks this computer with: the process view of every other look (externals/support.ts), which here
// answers from its one process list whatever that list says, so a look at idle runs as few commands as it can (#5683).
import type { ProcessView, RunningProcess } from '../../lib/sessionSearch/externals/types.js'

export interface ScanViewDeps {
  /** A fresh look at the machine's processes (externals/support.ts processView). */
  view(): ProcessView
  /** Each process's terminal, asked of the system (externals/support.ts processTtys). */
  ttys(pids: readonly number[]): Promise<Map<number, string | null>>
}

const names = (row: RunningProcess, command: string): boolean =>
  !row.other && [row.executable, row.commandPath, row.args].some((text) => text?.toLowerCase().includes(command))

/** Each look's view and its terminals, for one `OpenSessions`. [listed] is told each process list a look reads: the dialog
 *  look takes its candidates from it, so it runs no `ps` listing of its own (#5624). */
export function scanViews(deps: ScanViewDeps, listed: (list: Promise<readonly RunningProcess[]>) => void): {
  view(): ProcessView
  ttys(pids: readonly number[]): Promise<Map<number, string | null>>
} {
  let last: Promise<readonly RunningProcess[]> = Promise.resolve([])
  return {
    view: () => {
      const seen = deps.view()
      const list = (): Promise<readonly RunningProcess[]> => {
        last = seen.list()
        listed(last)
        return last
      }
      return {
        ...seen,
        list,
        // With no process that names the engine, none holds its files: `lsof` costs 30 ms to say so on a Mac. A list that
        // was not read says nothing of that.
        openFilesOf: async (commands) => {
          const rows = await list()
          const wanted = commands.map((command) => command.toLowerCase())
          return rows.length && !rows.some((row) => wanted.some((command) => names(row, command))) ? new Map() : seen.openFilesOf(commands)
        },
      }
    },
    ttys: async (pids) => {
      const rows = new Map((await last.catch(() => [])).map((row) => [row.pid, row.tty]))
      const found = new Map<number, string | null>()
      const ask: number[] = []
      for (const pid of pids) {
        const tty = rows.get(pid)
        if (tty === undefined) ask.push(pid)
        else found.set(pid, tty === null ? null : `/dev/${tty}`)
      }
      if (ask.length) for (const [pid, tty] of await deps.ttys(ask)) found.set(pid, tty)
      return found
    },
  }
}
