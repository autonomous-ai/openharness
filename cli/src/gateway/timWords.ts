// Whether the Tim on this computer says that a dial's days are kept with the account (#6375). An older one says "under a coded ID
// instead of your account": beside it nothing is sent by account, so what a person reads here is true from the first row. Files alone
// are read, and Tim is never asked: it may not run for days.
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { runCommand, VERSION_TIMEOUT_MS, type Run } from '../lib/logBundleFacts.js'

/** The first Tim release with the new words. */
export const TIM_WORDS_FROM = '1.5.3'

export interface TimPlaces { platform: NodeJS.Platform; home: string; applications: string; env: NodeJS.ProcessEnv; run: Run }

/** What [read] gives, or null for a file or folder that is not there. Any other error is the caller's. */
async function there<T>(read: Promise<T>): Promise<T | null> {
  try { return await read } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
    throw error
  }
}

const numbers = (version: string): number[] | null => /^\d{1,6}(\.\d{1,6}){2}$/.test(version) ? version.split('.').map(Number) : null

function hasTheWords(version: string): boolean {
  const own = numbers(version), first = numbers(TIM_WORDS_FROM)!
  if (!own) return false
  const at = own.findIndex((n, i) => n !== first[i])
  return at < 0 || own[at] > first[at]
}

/** The version of every Tim found, '' for one that does not say it. Before its install moved (#5407) Tim was Harness. */
async function versions({ platform, home, applications, env, run }: TimPlaces): Promise<string[]> {
  if (platform === 'darwin') {
    const plists = [applications, join(home, 'Applications')].flatMap(folder => ['Tim', 'Harness'].map(name => join(folder, `${name}.app`, 'Contents', 'Info.plist')))
    return (await Promise.all(plists.map(async plist => {
      if (!await there(stat(plist))) return []
      const { code, stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist], VERSION_TIMEOUT_MS)
      return [code === 0 ? stdout.trim() : '']
    }))).flat()
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA
    if (!local || !isAbsolute(local)) return ['']
    return (await Promise.all(['Tim', 'Harness'].map(async name => {
      const folder = join(local, 'Programs', name)
      if (!await there(stat(join(folder, `${name}.exe`)))) return []
      return [(await there(readFile(join(folder, 'current'), 'utf8')) ?? '').trim()]
    }))).flat()
  }
  if (platform !== 'linux') return []
  // Tim writes its launcher entry as it starts, with its version from the first release with the new words on.
  const data = env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : join(home, '.local', 'share')
  const entry = await there(readFile(join(data, 'applications', 'harness.desktop'), 'utf8'))
  return entry === null ? [] : [/^X-Harness-Version=(.*)$/m.exec(entry)?.[1].trim() ?? '']
}

/** True with no Tim here too: the CLI has the words itself. False for a Tim whose version cannot be read. */
export async function timSaysTheWords(places: TimPlaces = { platform: process.platform, home: homedir(), applications: '/Applications', env: process.env, run: runCommand }): Promise<boolean> {
  try { return (await versions(places)).every(hasTheWords) } catch { return false }
}
