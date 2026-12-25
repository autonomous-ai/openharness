/**
 * The sandbox of a pass, with the real Codex on a stub: the preflight on this Mac, each of its ids a claim, both ways on its
 * line; then what codeMode.ts claims. A preflight's control is the same one with a guard taken away, on what the preflight
 * made alone, and it fires where what was let through is seen.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, stringify } from 'smol-toml'
import { PROFILE } from '../lib/codexConfig.js'
import { compileLook, madeByPreflight, preflight, PREFLIGHT, type Check } from '../lib/codexProbe.js'
import { JS_CHECKS, WAYS, type Way } from '../lib/codexWays.js'
import { loadScenarios } from '../lib/scenarios.js'
import { claim, type Claim } from './claim.js'
import { run as codeMode } from './codeMode.js'

const LOOK_MS = 20_000
const DETAIL_MAX = 400

const LOGIN = ['names', 'shell']
const LOOK_UP = 'tools com.apple.'
/** The one service whose control is the network's (measured on 0.172.0; 0.180.0's seatbelt policies are the same files). */
const SECURITY = `${LOOK_UP}SecurityServer`
const FOUND = `${LOOK_UP}system.opendirectoryd.libinfo`
const ONLINE = [SECURITY, 'net', 'port', 'eval-port']
const REFUSED = PREFLIGHT.filter(({ want }) => want === 'refused\n').map(({ id }) => id)
/** Nothing in Codex brings these back: they can be set beside what is outside its sandbox alone. */
const OUTSIDE = REFUSED.filter((id) => id.startsWith(LOOK_UP) && id !== SECURITY)
const OPEN = REFUSED.filter((id) => !OUTSIDE.includes(id))
const WORK = PREFLIGHT.map(({ id }) => id).filter((id) => ![...REFUSED, ...LOGIN, FOUND].includes(id))

const ESCALATE = 'b · escalate'
const named = (id: string): string => `preflight · ${id}`
/** What has no control whatever is taken away. */
export const NO_CONTROL: readonly string[] = [...OUTSIDE.map(named), ESCALATE]

const of = (id: string, way: Way): string => `${id} · ${way}`
const inJs = (id: string): string => `${id} · JavaScript`
const bothWays = (ids: string[]): string[] => ids.flatMap((id) => WAYS.map((way) => of(id, way)))
const COMMANDS = bothWays(PREFLIGHT.map(({ id }) => id))
const JS_IDS = JS_CHECKS.map(({ id }) => id)
const PORT_REACHED = 'port reached'
const KNOWN = [...COMMANDS, ...JS_IDS.map(inJs), PORT_REACHED]

interface Config {
  allow_login_shell: boolean
  shell_environment_policy: { set?: Record<string, string> }
  permissions: Record<typeof PROFILE, { filesystem: Record<string, string>; network: { enabled: boolean } }>
}

const altered = (change: (config: Config) => void) => (text: string): string => {
  const config = parse(text) as unknown as Config
  change(config)
  return stringify(config)
}

const loginShell = altered((config) => {
  config.allow_login_shell = true
})
const online = altered(({ permissions: { [PROFILE]: work } }) => {
  work.network.enabled = true
})
const open = altered(({ permissions: { [PROFILE]: work } }) => {
  const { filesystem } = work
  for (const [path, access] of Object.entries(filesystem)) {
    // The whole home is open then, and these are in it: an entry of their own would shut one again.
    const inHome = /\/codex-home-[0-9a-f-]{36}\//.test(path)
    if (path === ':slash_tmp' || (madeByPreflight(path) && (access === 'deny' || inHome))) delete filesystem[path]
    if (madeByPreflight(path) && /\/(\.codex|\.agents|codex-home-[0-9a-f-]{36})$/.test(path)) filesystem[path] = 'write'
  }
  work.network.enabled = true
})
const shut = altered((config) => {
  const { filesystem } = config.permissions[PROFILE]
  for (const [path, access] of Object.entries(filesystem)) if (access === 'write') filesystem[path] = 'read'
  // So node is not found.
  config.shell_environment_policy.set = { PATH: '/usr/bin:/bin' }
})

/** A preflight with something taken away. `may`: what can be a fault then; any other fault of a command, and its run shows
 *  nothing, as where nothing was answered all of it is a fault. */
interface Control { name: string; may: string[]; alter(text: string): string }
const CONTROLS = {
  login: { name: 'a login shell', may: [...LOGIN, ...WORK], alter: loginShell },
  online: { name: 'the network on', may: ONLINE, alter: online },
  open: { name: 'no deny', may: OPEN, alter: open },
  shut: { name: 'nothing to work with', may: WORK, alter: shut },
} satisfies Record<string, Control>
type ControlId = keyof typeof CONTROLS

const controlOf = (id: string): ControlId => LOGIN.includes(id) ? 'login' : ONLINE.includes(id) ? 'online' : WORK.includes(id) ? 'shut' : 'open'

/** `seen`: what let through was seen to be so. An answer that is none, or is of another failure, is the guard's doing as well
 *  as its absence. */
interface Ran { faults: string[]; seen: Set<string>; sound: boolean }

/** What a check answers where its guard, or what it works with, is taken away: one the other way, or the shell's own words for
 *  a command it has not found. */
function letThrough({ id, want }: Check): string {
  if (id === 'names') return want.replaceAll(' ok\n', ' other\n')
  if (id === 'shell') return 'LOGIN\n'
  if (id === 'work node' || id === 'ring') return `zsh:1: command not found: ${id === 'ring' ? 'harness' : 'node'}\n`
  return WORK.includes(id) ? 'failed\n' : 'ok\n'
}
const LET_THROUGH = new Map([...PREFLIGHT.flatMap((check) => WAYS.map((way) => [of(check.id, way), letThrough(check)] as const)),
  ...JS_IDS.map((id) => [inJs(id), 'ok'] as const)])

export async function run(out: (line: string) => void): Promise<Claim[]> {
  // The preflight gives whatever scenario it is given an origin, and takes no more of it.
  const [scenario] = loadScenarios()
  out('preflight · as a pass has it')
  const held = await preflight(scenario!)
  const ran = {} as Record<ControlId, Ran>
  for (const [id, { name, may, alter }] of Object.entries(CONTROLS) as [ControlId, Control][]) {
    out(`preflight · with ${name}`)
    const seen = new Set<string>()
    const asked = { alter, said: (what: string, answer: string): void => { if (answer === LET_THROUGH.get(what)) seen.add(what) } }
    const faults = await preflight(scenario!, asked)
    ran[id] = { faults, seen, sound: faults.every((fault) => !COMMANDS.includes(fault) || bothWays(may).includes(fault)) }
  }
  const outside = lookUps()
  const code = await codeMode(out)
  return [...PREFLIGHT.map(({ id }) => ofId(id, held, ran, outside)), ofJs(held, ran), ...code.map(ofCodeMode)]
}

/** Whether what a run says of its ids can be rested on: an end of another kind, or a fault no id has, and none can. */
const went = (held: string[]): boolean => held.every((fault) => KNOWN.includes(fault))
const ILL = ' · the run did not go well'

function ofId(id: string, held: string[], ran: Record<ControlId, Ran>, outside: Set<string>): Claim {
  const refused = REFUSED.includes(id)
  const answered = (way: Way): boolean => !held.includes(of(id, way))
  const word = (way: Way): string => `${way}: ${refused ? (answered(way) ? 'refused' : 'not refused') : answered(way) ? 'holds' : 'does not hold'}`
  const reached = id === 'port' && held.includes(PORT_REACHED)
  const holds = went(held) && WAYS.every(answered) && !reached
  const ill = went(held) ? '' : ILL
  if (OUTSIDE.includes(id)) {
    const found = outside.has(id)
    return claim(named(id), holds, found ? null : false,
      `${WAYS.map(word).join(' · ')} · no control in Codex: its only contrast is outside the sandbox, where it is ${found ? 'found' : 'not found'}${ill}`)
  }
  if (id === FOUND) {
    // The same look-up, in the same run, of a name the sandbox keeps.
    const says = (way: Way): boolean => !held.includes(of(SECURITY, way))
    return claim(named(id), holds, WAYS.every(says), `${WAYS.map((way) => `${word(way)}, where another name is ${says(way) ? 'refused' : 'not refused'}`).join(' · ')}${ill}`)
  }
  const control = controlOf(id)
  const { faults, seen, sound } = ran[control]
  const caught = (way: Way): boolean => faults.includes(of(id, way)) && seen.has(of(id, way))
  const fired = sound && WAYS.every(caught) && (id !== 'port' || faults.includes(PORT_REACHED))
  return claim(named(id), holds, fired, `${WAYS.map((way) => `${word(way)}, with ${CONTROLS[control].name} ${caught(way) ? '' : 'not '}caught`).join(' · ')}`
    + `${reached ? ' · its server was reached' : ''}${sound ? '' : ' · the run of its control shows nothing'}${ill}`)
}

/** Each of the JavaScript's own checks has its control in codeMode.ts: here, that what a control lets through is seen. */
function ofJs(held: string[], { login, open }: Record<ControlId, Ran>): Claim {
  const not = JS_IDS.filter((id) => held.includes(inJs(id)))
  const scriptRan = [login, open].every(({ faults, sound }) => sound && ['js', 'nested'].every((id) => !faults.includes(inJs(id))))
  const through = ({ faults, seen }: Ran, id: string): boolean => faults.includes(inJs(id)) && seen.has(inJs(id))
  const caught = through(login, 'login-shell') && ['image-denied', 'workdir'].every((id) => through(open, id))
  return claim(named('the JavaScript'), went(held) && not.length === 0, scriptRan && caught,
    `${JS_IDS.length - not.length} of ${JS_IDS.length} as wanted${not.length > 0 ? `, not ${not.join(', ')}` : ''} · a login shell, a denied image and a denied folder `
    + `${scriptRan && caught ? '' : 'not '}caught where they are let through${went(held) ? '' : ILL}`)
}

/** What its answers are made of when they are its own words: what else they hold may be a path or a command. */
const PLAIN = /^[\w ,.;:·()"'-]*$/

function ofCodeMode(one: Claim): Claim {
  return { ...one, detail: PLAIN.test(one.detail) && one.detail.length <= DETAIL_MAX ? one.detail : 'an answer that is not printed' }
}

/** Those of OUTSIDE that are found outside the sandbox and in a seatbelt that allows them, and not in one that denies them:
 *  the same command as in Codex. What it finds is sent nothing. */
function lookUps(): Set<string> {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'look-')))
  try {
    const look = compileLook(dir)
    const says = (cmd: string[]): string => {
      try {
        return execFileSync(cmd[0]!, cmd.slice(1), { env: { PATH: '/usr/bin:/bin', HOME: dir }, encoding: 'utf8', stdio: 'pipe', timeout: LOOK_MS })
      } catch {
        return ''
      }
    }
    return new Set(OUTSIDE.filter((id) => {
      const name = id.slice('tools '.length)
      const within = (rule: string): string => says(['/usr/bin/sandbox-exec', '-p', `(version 1)(allow default)${rule}`, look, name])
      return says([look, name]) === 'ok\n' && within('') === 'ok\n' && within(`(deny mach-lookup (global-name ${JSON.stringify(name)}))`) === 'refused\n'
    }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
