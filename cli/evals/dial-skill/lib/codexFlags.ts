import { seamFault } from './codexSeam.js'

/** What a pass on Codex is given on the command line, and what keeps it and a Claude pass apart. */
export interface CodexFlags {
  auth: string | null
  stub: string | null
  home: string | null
  execCap: number | null
  ignorePids: number[]
  rerunFailed: boolean
}

/** Frozen, as every pass starts from it. */
export const NO_CODEX: CodexFlags = Object.freeze({ auth: null, stub: null, home: null, execCap: null, ignorePids: [], rerunFailed: false })

/** Digits alone: Number() would also take '', ' 22', 1e3 and 0x10. */
const whole = (text: string) => /^[1-9]\d*$/.test(text) ? Number(text) : NaN

/** True when it took the flag; `value` gives what follows it, and is asked only by a flag that takes one. */
export function takeFlag(f: CodexFlags, flag: string, value: () => string): boolean {
  switch (flag) {
    case '--codex-auth': f.auth = value(); return true
    case '--codex-stub': f.stub = value(); return true
    case '--codex-home': f.home = value(); return true
    case '--codex-exec-cap': f.execCap = whole(value()); return true
    // A new list: the one it had is NO_CODEX's.
    case '--codex-ignore-pid': f.ignorePids = [...f.ignorePids, whole(value())]; return true
    case '--rerun-failed': f.rerunFailed = true; return true
    default: return false
  }
}

/** Loopback by its number and a port, nothing after it: a name, a user or a path could lead elsewhere. */
export function isStub(url: string): boolean {
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(url)?.[1]
  return port !== undefined && Number(port) <= 65_535
}

const isWhole = (n: number | null) => Number.isSafeInteger(n) && n! > 0

/** Why the pass may not start, or null. No value is shown: one is the login's path. */
export function flagFault(f: CodexFlags, a: { agents: string[]; conditions: string[]; skill: boolean; concurrency: number
  engine: unknown; hooks: boolean; flowInRepo: boolean }): string | null {
  if (a.engine !== 'codex') {
    if (a.agents.includes('codex')) return '--agents codex needs a flow whose _state.json says engine "codex"'
    const given = [
      ['--codex-auth', f.auth !== null], ['--codex-stub', f.stub !== null], ['--codex-home', f.home !== null],
      ['--codex-exec-cap', f.execCap !== null], ['--codex-ignore-pid', f.ignorePids.length > 0], ['--rerun-failed', f.rerunFailed],
    ].find(([, set]) => set)
    return given ? `${given[0]} is for --agents codex` : null
  }
  if (a.agents.length !== 1 || a.agents[0] !== 'codex') return 'a Codex flow takes --agents codex alone'
  if (a.conditions.includes('name-only')) return '--condition name-only is not for Codex'
  if (!a.skill) return '--no-skill is not for Codex'
  if (a.hooks) return 'a variant with hooks.json or harness-answers.json is not for Codex'
  if ((f.auth === null) === (f.stub === null)) return 'exactly one of --codex-auth FILE and --codex-stub URL is required'
  const set = f.auth === null ? null : seamFault()
  if (set !== null) return set
  if (f.stub !== null && !isStub(f.stub)) return '--codex-stub takes http://127.0.0.1:<port>'
  if (!f.home) return '--codex-home is required'
  if (!isWhole(f.execCap)) return '--codex-exec-cap is required: the Codex runs the whole flow may make, a whole number above 0'
  if (!f.ignorePids.every(isWhole)) return '--codex-ignore-pid takes a pid'
  if (a.concurrency !== 1) return '--concurrency 1 is required: one run at a time uses the home'
  if (f.stub !== null && a.flowInRepo) return '--codex-stub needs a flow outside the repo: its rows are no measurement'
  return null
}
