/**
 * What opens Chief's model and voice (devices/harness-pro/docs/chief.md, "Behind the sign-in"): a tester's own key file,
 * straight to the relay, when there is one; else the person's Harness sign-in, through the backend's routes for Chief
 * (backend/src/routes/chief.ts), which hold the relay's address and key. No code here knows either.
 *
 * Behind the sign-in the model takes a token of Chief's own that lives 30 minutes, because Claude Code holds it, for days,
 * beside other agents' words. Claude Code asks for each one itself: its `apiKeyHelper` is `harness __chief-key`, run again
 * every KEY_HELPER_TTL_MS and whenever the model refuses the key, with no restart of its session. The helper keeps
 * nothing: a token that is refused is never the one it prints next. A key file goes through the same helper, so a tester's
 * sessions run as everyone's will. Chief's own process asks the model too, many things at once, and holds its token in
 * memory (`ModelAccess.key`).
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { accountHome } from '../lib/accountHome.js'
import { AuthSessionManager, renewalReason } from '../lib/authRefresh.js'
import { AuthSessionError, type TokenOptions } from '../lib/authSession.js'
import { backendHttpBase } from '../lib/backendHttpBase.js'
import { baseNode } from '../harnessd/baseNode.js'
import { errorKind } from '../lib/log.js'
import { readPrivateStateFile } from '../lib/secureState.js'
import { chiefFolder } from './folder.js'
import { redact } from './listen/redact.js'
import { chosenOf, MINDS, readOwn, type Mind, type OwnModels } from './shared/ownModel.js'
import type { DecideAccess, Log, ModelAccess, VoiceAccess } from './types.js'
import { usedUntil } from './usedUp.js'
import { VoiceFailed } from './voiceFailed.js'

/** `CLAUDE_CODE_API_KEY_HELPER_TTL_MS` of Chief's sessions: well inside the 30 minutes a token lives. */
export const KEY_HELPER_TTL_MS = 20 * 60_000
/** The helper's command, which every entry of the CLI runs (entry.ts, leanEntry.ts, cli.ts). */
export const KEY_COMMAND = '__chief-key'

/** The relay's names for what the backend names behind the sign-in (backend/src/lib/chiefRelay.ts). */
const MODEL = 'qwen/qwen4-35b-a3b'
/**
 * Two of Chief's minds run on DeepSeek's models, where the relay has them (2026-12-30). The talk: of 20 questions about a real morning it answered
 * more right than ours, and in 1.6 s instead of 3.1; of 82 made-up talks 81 were right, and 78. So are its small questions of one word (`word`): nothing of a talk asks ours. And the ideas: of 16 that ours thought of on a real
 * morning not one was worth a minute. What reads along all day stays on ours, which is there for that and costs nothing.
 */
const DEEPSEEK = '/deepseek', AS_MESSAGES = `${DEEPSEEK}/anthropic`, RELAY_MINDS = { talk: 'deepseek-flash', ideas: 'deepseek-v4-pro' }
/** Will, one of ElevenLabs' voices: young, American, at ease (2026-12-30). As loud on a Pro as the one before (cable/chiefLoud.ts). */
const VOICE = { id: 'bIHbv24MWmeRgasZH58o', path: '/elevenlabs/text-to-speech/', sound: '/stream?output_format=pcm_16000', model: 'eleven_v4_turbo', settings: { speed: 1.04 } }
/** The voice's maker keeps neither the words nor the sound, as behind the sign-in. No setting of the voice: what is kept of it here stays its own. */
const KEEPS_NOTHING = '&enable_logging=false'
/** Which voice that is, to its last setting: the sound that is kept of it is no other's (cable/chiefKept.ts). */
export const VOICE_ID = JSON.stringify(VOICE)

/** Claude Code says so after 10 s of its helper. */
const TOKEN_WAIT_MS = 10_000
/** With less of its life left than this, a token held in memory is renewed: longer than any one request takes. */
const RENEW_MS = 10 * 60_000
/** Past the backend's own 30 s, so its answer is the one heard. */
const SPEECH_WAIT_MS = 35_000
const OPENS_MS = 10_000

/** How a process has the sign-in's token: `core.account.accessToken` in the devices process, which holds no credential. */
export type AccessToken = (options?: TokenOptions) => Promise<string>

/** Why there is no key, no model or no voice, in fixed words: no server's, no file's and no token's. */
export class NoKey extends Error {}
const SIGNED_OUT = 'sign in to Harness on this computer (harness login)'
const NOT_SET_UP = 'Chief is not set up on this Harness server', NO_CHIEF = 'this Harness server has no Chief yet'
const KEY_FILE_WRONG = '~/.config/harness/pro-relay.key must be {"key":"…","url":"https://…"}, yours alone (chmod 600)'
const NOES: ReadonlySet<string> = new Set([SIGNED_OUT, KEY_FILE_WRONG, NOT_SET_UP, NO_CHIEF])

/** The person's own models as this computer has them now (shared/ownModel.ts): none with nobody signed in. */
function ownNow(): OwnModels {
  const folder = chiefFolder()
  return folder ? readOwn(folder) : {}
}

/** Where Chief's model is and how its sessions get a key for it, or null after one line that says what is missing. A mind the person set
 *  to their own ([theirs]) is there with its own key, and nothing of it goes to ours: Chief starts again when that changes (share.ts). */
export async function modelAccess(log: Log, theirs: () => OwnModels = ownNow): Promise<ModelAccess | null> {
  const access = await found('model', log, async (): Promise<ModelAccess> => {
    const file = keyFile()
    if (file) {
      let held = file.key
      // Refused, it is looked for again: its tester may have put another in the file.
      const key = async (refused?: string) => { if (refused === held) held = keyFile()?.key ?? held; return held }
      return { baseUrl: `${file.url}/qwen`, model: MODEL, keyHelper: keyHelper(), key, minds: { talk: { baseUrl: `${file.url}${AS_MESSAGES}`, model: RELAY_MINDS.talk, isOurs: true }, word: { baseUrl: `${file.url}${DEEPSEEK}`, model: RELAY_MINDS.talk }, ideas: { baseUrl: `${file.url}${AS_MESSAGES}`, model: RELAY_MINDS.ideas, isOurs: true } }, decide: decideAccess(ownSignIn()) }
    }
    const accessToken = ownSignIn()
    const first = await chiefToken(accessToken)
    return { baseUrl: `${backendHttpBase()}/api/chief`, model: first.model, keyHelper: keyHelper(), key: heldToken(accessToken, first), decide: decideAccess(accessToken) }
  })
  if (!access) return null
  const models = theirs(), minds = { ...access.minds }
  for (const mind of MINDS) {
    const chosen = chosenOf(models, mind)
    if (!chosen) continue
    // Read again as it is asked: what reaches this computer later counts, and nothing else stands in for a key that is not there. Only
    // for this address: set anew, the sessions still ask the old one until Chief starts again, and the new key never goes there.
    const key = async () => ownKey(theirs(), mind, chosen.url)
    minds[mind] = { baseUrl: chosen.url, model: chosen.model, keyHelper: keyHelper(undefined, undefined, mind, chosen.url), key, isTheirs: true }
  }
  // On a model of theirs the talk asks that one for its one word as well (brain.ts `word`): nothing goes to one that they did not choose.
  if (minds.talk?.isTheirs) delete minds.word
  // What reads and picks for them is a model of their choice: what they decide is sent to none of ours either.
  if (minds.think?.isTheirs) delete access.decide
  return Object.keys(minds).length ? { ...access, minds } : access
}

/** The key of [mind] in [models], only where it was set for [url]; else NoKey. */
function ownKey(models: OwnModels, mind: Mind, url: string): string {
  const chosen = chosenOf(models, mind)
  if (chosen?.url !== url || chosen.key === undefined) throw new NoKey(NO_OWN_KEY[mind])
  return chosen.key
}

/** An address as the key's helper names it: hex alone, so no shell reads anything into it, and the address itself is not on a command line. */
export const addressTag = (url: string): string => createHash('sha256').update(url).digest('hex').slice(0, 16)

/** Why a mind of theirs has no key here, in fixed words. */
const NO_OWN_KEY: Record<Mind, string> = {
  talk: 'your own model for talking has no key on this computer',
  ideas: 'your own model for ideas has no key on this computer',
  think: 'your own model for thinking has no key on this computer',
}

/** Whether the Harness server was seen to have Chief: asked before the first words, and again after words that failed. */
let served = false

/** Chief's voice, or null after one line that says what is missing. Asked before each clip, so it costs a clip nothing. */
export async function voiceAccess(log: Log, accessToken: AccessToken): Promise<VoiceAccess | null> {
  return found('voice', log, async () => {
    const file = keyFile()
    if (file) {
      return { opens: () => opensTo(file.url), speak: (text, signal, voice = VOICE.id) => spoken(signal, (over) => fetch(`${file.url}${VOICE.path}${voice}${VOICE.sound}${KEEPS_NOTHING}`, {
        method: 'POST', redirect: 'error', signal: over, headers: { 'content-type': 'application/json', 'xi-api-key': file.key },
        body: JSON.stringify({ text: redact(text), model_id: VOICE.model, voice_settings: VOICE.settings }),
      })) }
    }
    // Asked for what it says, not for the token.
    if (!served) await chiefToken(accessToken)
    served = true
    return { opens: () => opensTo(backendHttpBase()), speak: (text, signal) => spoken(signal, (over) => signedIn(accessToken, '/api/chief/speech', { text: redact(text) }, over)) }
  })
}

/** `harness __chief-key [mind]`: the key for Chief's model on stdout, and nothing else there; or why there is none, on stderr. The
 *  exit code. With a [mind] the person set to their own, that one's key, and never ours in its place. */
export async function printModelKey(argv: readonly string[] = process.argv.slice(3), theirs: () => OwnModels = ownNow): Promise<number> {
  try {
    const [mind, tag] = argv, own = MINDS.find((one) => one === mind)
    if (mind !== undefined && !own) throw new NoKey('no such mind')
    // The tag names the address the session asks: a key set since for another is not for it.
    const models = own ? theirs() : {}, url = own ? chosenOf(models, own)?.url : undefined
    const key = own ? ownKey(models, own, url !== undefined && addressTag(url) === tag ? url : '') : keyFile()?.key ?? (await chiefToken(ownSignIn())).token
    process.stdout.write(`${key}\n`)
    return 0
  } catch (error) {
    process.stderr.write(`No key for Chief's model: ${whyMissing(error)}\n`)
    return 1
  }
}

/** The command that prints the key, as `/bin/sh` or Windows' `cmd` reads it: this process's own Node, flags and script; for a [mind] of
 *  the person's own, its name after it, one of three fixed words, and the tag of the [url] it asks (a key set for another gives none). */
export function keyHelper(platform = process.platform, argv: readonly string[] = [baseNode(process.execPath), ...process.execArgv, process.argv[1]!], mind?: Mind, url?: string): string {
  const quoted = platform === 'win32' ? (word: string) => `"${word}"` : (word: string) => `'${word.replace(/'/g, `'"'"'`)}'`
  return [...argv.map(quoted), KEY_COMMAND, ...(mind ? [mind, addressTag(url ?? '')] : [])].join(' ')
}

/** `ModelAccess.key` behind the sign-in, from its [first] token on. */
function heldToken(accessToken: AccessToken, first: ChiefToken): ModelAccess['key'] {
  let held = first
  let renewing: Promise<ChiefToken> | null = null
  const renewed = () => renewing ??= chiefToken(accessToken).then((token) => held = token).finally(() => { renewing = null })
  return async (refused) => {
    // Over for everyone, so whoever asks meanwhile waits for the next one too.
    if (refused === held.token) held = { ...held, endsAt: 0 }
    if (Date.now() < held.endsAt - RENEW_MS) return held.token
    try {
      return (await renewed()).token
    } catch (error) {
      // It could not be renewed just now, and is still good.
      if (Date.now() < held.endsAt) return held.token
      // With the code of why: a talk that has no way to the server says so (brain/reason.ts).
      throw Object.assign(new NoKey(whyMissing(error)), { code: renewalReason(error).split(' ').at(-1) })
    }
  }
}

/** What was last said to be missing: what stays missing is asked for again and again, and said once. */
const said = new Map<string, string>()

async function found<T>(what: 'model' | 'voice', log: Log, look: () => Promise<T>): Promise<T | null> {
  try {
    const access = await look()
    said.delete(what)
    return access
  } catch (error) {
    const why = whyMissing(error)
    if (said.get(what) !== why) log(`[chief] no ${what}: ${why}`)
    said.set(what, why)
    return null
  }
}

/** Whether the last look for the model ended in a no that stands until somebody does something: not of a server that is away, or slow. */
export const isModelRefused = (): boolean => NOES.has(said.get('model') ?? '')

/** Fixed words, with an error's kind at most: they go to the log (`SAFE_HELPERS`, architecture.failureLogs.spec.ts). */
function whyMissing(error: unknown, asked = 'the Harness server'): string {
  if (error instanceof NoKey) return error.message
  if (error instanceof AuthSessionError) return error.code === 'UNAVAILABLE' ? 'this computer\'s sign-in could not be renewed just now' : SIGNED_OUT
  return `${asked} cannot be reached (${errorKind(error)})`
}

/** A key and an address as they may be used, or undefined. A test's server is on this computer. */
function opens(given: { key: unknown; url: unknown } | null): { key: string; url: string } | undefined {
  try {
    const { key, url } = given ?? {}, { protocol, hostname } = new URL(url as string)
    return typeof key === 'string' && /^[\x21-\x7e]+$/.test(key) && (protocol === 'https:' || (protocol === 'http:' && hostname === '127.0.0.1')) ? { key, url: (url as string).replace(/\/+$/, '') } : undefined
  } catch { return undefined }
}

/** The tester's key and the relay's root, null when there is no such file. One that is there and is not right is not passed
 *  over: the tester would be using their sign-in without knowing. */
function keyFile(): { key: string; url: string } | null {
  let text: string
  try {
    text = readPrivateStateFile(join(accountHome(), '.config', 'harness', 'pro-relay.key'), 4_096)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
    throw new NoKey(KEY_FILE_WRONG)
  }
  try {
    // Windows PowerShell begins a UTF-8 file with a mark that no JSON has.
    const found = opens(JSON.parse(text.replace(/^\ufeff/, '')) as { key: unknown; url: unknown })
    if (found) return found
  } catch { /* said below */ }
  throw new NoKey(KEY_FILE_WRONG)
}

/** This process's own hold on the sign-in, as a `harness` command has it: read from disk, renewed under its lock. */
function ownSignIn(): AccessToken {
  const session = new AuthSessionManager(backendHttpBase())
  return (options) => session.accessToken(options)
}

interface ChiefToken { token: string; endsAt: number; model: string }

/** A new token for the model, and the model's name. */
async function chiefToken(accessToken: AccessToken): Promise<ChiefToken> {
  const answer = await signedIn(accessToken, '/api/chief/token', {}, AbortSignal.timeout(TOKEN_WAIT_MS))
  if (!answer.ok) throw new NoKey((await refusal(answer)).why)
  const { data } = await answer.json() as { data?: { token?: unknown; expiresIn?: unknown; model?: unknown } }
  if (typeof data?.token !== 'string' || typeof data.expiresIn !== 'number' || typeof data.model !== 'string') throw new NoKey('the Harness server gave no key')
  return { token: data.token, endsAt: Date.now() + data.expiresIn * 1_000, model: data.model }
}

/** The account service's sign-in, which its renewal makes a Harness session: the only kind Chief's token can end with. */
const NO_SESSION = 'COMPUTER_SESSION_REQUIRED'

/** A request to one of Chief's routes with the person's sign-in, renewed once when the server says it ran out or is
 *  `NO_SESSION`. Never for another refusal: a renewal that fails signs this computer out (lib/authRefresh.ts). */
async function signedIn(accessToken: AccessToken, path: string, body: object | undefined, signal: AbortSignal, { method = 'POST', isPacked = false }: { method?: string; isPacked?: boolean } = {}): Promise<Response> {
  const sent = !body ? {} : isPacked ? { type: 'application/gzip', body: Buffer.isBuffer(body) ? body : gzipSync(JSON.stringify(body)) } : { type: 'application/json', body: JSON.stringify(body) }
  const send = (token: string) => fetch(`${backendHttpBase()}${path}`, {
    method, redirect: 'error', signal, headers: { ...(sent.type && { 'content-type': sent.type }), authorization: `Bearer ${token}` }, body: sent.body,
  })
  const token = await accessToken()
  const answer = await send(token)
  if (answer.status !== 401 && !(answer.status === 403 && await codeOf(answer.clone()) === NO_SESSION)) return answer
  await answer.body?.cancel()
  return send(await accessToken({ force: true, failedToken: token }))
}

/** Why the model of their decisions gave no answer, as safe to log as `NoKey`. */
export class NotDecided extends Error {
  constructor(readonly code: string) { super(code) }
}
const DECIDE = { state: 'GET', calls: 'PUT', pick: 'POST', forget: 'DELETE' }
/** To the model that learns from what this person decides, through the Harness server (backend/src/routes/chiefDecide.ts), which knows by the sign-in whose that is.
 *  So a tester with a key file asks there as well: a relay's key says nothing of who they are. Chief looks once a minute whether somebody else signed in (main.ts):
 *  until then nothing of this person's goes with the other one's sign-in, as it would be the other one's model that learned it. */
function decideAccess(accessToken: AccessToken): DecideAccess {
  const mine = chiefFolder()
  const asMine: AccessToken = async (options) => {
    const token = await accessToken(options)
    if (chiefFolder() !== mine) throw new NotDecided('ANOTHER_ACCOUNT')
    return token
  }
  return async (what, body, signal) => {
    const answer = await signedIn(asMine, `/api/chief/decide/${what}`, body, signal, { method: DECIDE[what], isPacked: true })
    if (!answer.ok) throw new NotDecided((await refusal(answer)).code)
    return answer.json()
  }
}

/** The codes of the backend's that say more than its status, each in our words: its own never reach a log. */
const REFUSALS: Readonly<Record<string, string>> = {
  CHIEF_NOT_CONFIGURED: NOT_SET_UP,
  [NO_SESSION]: SIGNED_OUT,
  DAILY_SPEECH_LIMIT: 'the day\'s speech is used up, until midnight UTC',
  SPEECH_BUSY: 'it is speaking on the person\'s other computers',
}

async function codeOf(answer: Response): Promise<string | undefined> {
  const body = await answer.json().catch(() => null) as { error?: { code?: unknown } } | null
  return typeof body?.error?.code === 'string' ? body.error.code : undefined
}

/** Why the backend or the relay said no, as a code and in words. */
async function refusal(answer: Response): Promise<{ code: string; why: string }> {
  const known = await codeOf(answer)
  if (known && Object.hasOwn(REFUSALS, known)) return { code: known, why: REFUSALS[known]! }
  const code = `HTTP_${answer.status}`
  if (answer.status === 401 || answer.status === 403) return { code, why: SIGNED_OUT }
  // The CLI updates by itself and can be the first to have Chief.
  if (answer.status === 404) return { code, why: NO_CHIEF }
  return { code, why: `the server answered ${code}` }
}

/** A connection to [url], for what is asked there within the next four seconds. No key, no sign-in and no words go over it. Never rejects: what is asked then opens its own, as ever. */
async function opensTo(url: string): Promise<void> {
  // Not HEAD: behind that Node closes the connection.
  await fetch(new URL(url).origin, { method: 'OPTIONS', redirect: 'manual', signal: AbortSignal.timeout(OPENS_MS) }).then((answer) => answer.arrayBuffer()).catch(() => {})
}

/** The sound of what [ask] asked for, as it comes. */
async function* spoken(signal: AbortSignal, ask: (signal: AbortSignal) => Promise<Response>): AsyncGenerator<Buffer> {
  const over = AbortSignal.any([signal, AbortSignal.timeout(SPEECH_WAIT_MS)])
  let speaking = false
  try {
    const answer = await ask(over)
    if (!answer.ok) {
      const { why, code } = await refusal(answer)
      throw new VoiceFailed(why, code, usedUntil(answer.status, answer.headers.get('retry-after')))
    }
    // A page of a proxy's, played, is a loud noise.
    if (!answer.headers.get('content-type')?.startsWith('audio/pcm')) {
      await answer.body?.cancel()
      throw new VoiceFailed('the server answered something that is no sound', 'NO_SOUND')
    }
    speaking = true
    for await (const piece of answer.body ?? []) yield Buffer.from(piece)
  } catch (error) {
    signal.throwIfAborted()
    served = false
    if (error instanceof VoiceFailed) throw error
    if (over.aborted) throw new VoiceFailed('the voice took too long', 'TIMEOUT')
    if (speaking) throw new VoiceFailed('the voice stopped before the end', 'CUT_SHORT')
    throw new VoiceFailed(whyMissing(error, 'the voice'), error instanceof AuthSessionError ? error.code : 'UNREACHABLE')
  }
}
