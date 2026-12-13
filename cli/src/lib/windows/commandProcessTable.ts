/**
 * The process table a command reads on Windows, for what it shares with the daemon (processTable.ts `processRows`): the
 * engine runs' record (engineRuns.ts, `harness device claude status`) and `harness uninstall`'s hosts. Apart from
 * installedHost.ts, which every command loads: processTable.ts brings the engines' discoveries.
 */
import { setProcessTableSource } from '../processTable.js'
import { installedProcessRows } from './installedHost.js'

/**
 * Makes the installed host's table this process's when it runs [command] on Windows. harnessd's own processes (`__…`)
 * keep their host's, and so does `harness start`, which may become the master or run the core in this process; its own
 * reads name the installed host.
 */
export function commandProcessTable(command: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32' && !command.startsWith('__') && command !== 'start') setProcessTableSource(installedProcessRows)
}
