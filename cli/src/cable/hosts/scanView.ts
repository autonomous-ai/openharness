// What the open scan asks this computer with: the process view of every other look (externals/support.ts), which here
// answers from its one process list whatever that list says, so a look at idle runs as few commands as it can (#5683).
import type { AgentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { externalEvidence } from '../../lib/sessionSearch/evidence.js'
import { imageName } from '../../lib/sessionSearch/externals/support.js'
import type { ProcessView, RunningProcess } from '../../lib/sessionSearch/externals/types.js'

export interface ScanViewDeps {
  /** A fresh look at the machine's processes (externals/support.ts processView). */
  view(): ProcessView
  /** Each process's terminal, asked of the system (externals/support.ts processTtys). */
  ttys(pids: readonly number[]): Promise<Map<number, string | null>>
  /** Which files each engine's commands are (externals/support.ts engineFiles). */
  ownership(): Promise<AgentCommandOwnershipSnapshot>
  platform: NodeJS.Platform
  /** Changes as a conversation starts in the files `openFilesOf` is asked for. */
  started(): Promise<string>
}

/** Looks one answer of `openFilesOf` stands for while nothing says another: a process that went back to an older
 *  conversation, which starts no file, is seen within these minutes, or at its next hook. */
export const FILES_LOOKS = 5

/** Whether [row] may be a process `openFilesOf` reads for [command]: on Windows it reads those whose image starts with it. */
const names = (row: RunningProcess, command: string, platform: NodeJS.Platform): boolean => platform === 'win32'
  ? imageName(row.executable).startsWith(command)
  : !row.other && [row.executable, row.commandPath, row.args].some((text) => text?.toLowerCase().includes(command))

/** Each look's view and its terminals, for one `OpenSessions`. [listed] is told each process list a look reads: the dialog
 *  look takes its candidates from it, so it runs no `ps` listing of its own (#5624). */
export function scanViews(deps: ScanViewDeps, listed: (list: Promise<readonly RunningProcess[]>) => void): {
  view(): ProcessView
  ttys(pids: readonly number[]): Promise<Map<number, string | null>>
} {
  let last: Promise<readonly RunningProcess[]> = Promise.resolve([])
  /** The last `openFilesOf` answer, for the processes and conversations [of], and the looks it stands for yet. */
  let held: { of: string; files: Map<number, string[]>; looks: number } | null = null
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
        ownership: deps.ownership,
        // `lsof` costs 30 ms of CPU to say anything on a Mac. With no process that names the engine, none holds its
        // files; while the same ones run and no conversation started, they hold what they held. A list that was not read
        // says nothing of either.
        openFilesOf: async (commands) => {
          const rows = await list()
          if (!rows.length) return seen.openFilesOf(commands)
          const wanted = commands.map((command) => command.toLowerCase())
          const holders = rows.filter((row) => wanted.some((command) => names(row, command, deps.platform)))
          if (!holders.length) return new Map()
          const of = [...holders.map((row) => `${row.pid} ${row.generation}`), await deps.started()].join('\n')
          if (held?.of === of && held.looks > 0) {
            held.looks--
            return held.files
          }
          let files = new Map<number, string[]>()
          const read = await externalEvidence(async () => { files = await seen.openFilesOf(commands) })
          // A read that failed, or in part, stands for no other look.
          held = read.ok ? { of, files, looks: FILES_LOOKS - 1 } : null
          return files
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
