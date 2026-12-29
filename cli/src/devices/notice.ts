/**
 * `harness device notify "<question>"`: an agent's one line for the person, posted to the devices' own listener, which
 * rings the dial with it (docs/plans/2026-11-16-dial-agent-notify-design.md). An agent runs it, often with a command's
 * output pasted in: any text is one line and exit 0, never an error, so the agent's turn goes on. The question, its
 * `--suggest` and `--waiting|--proceeding` make that one line, `Waiting · <q> · Suggest: <s>`,
 * `Proceeding · <q> · Doing: <s>` or `<q> · Suggest: <s>` (docs/plans/2026-11-22-needs-you-notify-design.md).
 * A card stays until its agent closes it: `--list` shows the caller's open cards and `--done <id>|all` closes them
 * (docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md). In Clarify's turn the agent asks in its own app, so a
 * notice there rings nothing and answers `not needed` (docs/plans/2026-11-30-notice-reply-design.md, "Clarify's turn").
 * With no devices running here and a dial on another linked machine of the account, it wakes them first
 * (docs/plans/2026-12-17-notify-across-machines-design.md).
 */
import { basename } from 'node:path'
import {
  composeNotice, isNoticeCard, isNoticeResult, NOTICE_CARD_ID, NOTICE_FULL, NOTICE_LIST_ANSWER_MAX, NOTICE_SESSION, noticeFolder,
  parseNotice, type NoticeAsk,
} from '../lib/dialNotice.js'
import { ACCOUNT_MACHINES_MAX, notLinkedLine, readAccountDials, type AccountDials } from '../lib/accountDial.js'
import { maskSecrets } from '../lib/secretMask.js'
import { askDevices } from './listenerClient.js'

export const NOTICE_USAGE = 'harness device notify "<question>" [--suggest "<recommendation>"] [--waiting|--proceeding] [--json]  for an agent: ring the dial when it needs the person to decide or act; --list [--json] shows your open cards, --done <id>|all closes them'

export interface NoticeDeps {
  dataDir: string
  env: NodeJS.ProcessEnv
  cwd: string
  out(line: string): void
  err(line: string): void
  /** `askDevices` by default; [options.why] hears the reason for a null. */
  ask?: (message: { type: string } & Record<string, unknown>, options?: { maxBytes?: number; timeoutMs?: number; why?: (reason: string) => void }) =>
    Promise<Record<string, unknown> | number | null>
  /** What `machines.json` says of the account's dials: `readAccountDials` of [dataDir] by default. */
  dials?: () => AccountDials
  /** Starts the devices within [ms], true once they answered: `wakeDevices` by default. */
  wake?: (ms: number) => Promise<boolean>
}

/** How long a notice waits for the devices to start, and then for their answer: a dial host's 3 s take, with margin. */
const NOTICE_WAIT_MS = 5_000

/** The longest machine name a `missed` list names. */
const MISSED_NAME_MAX = 64

/**
 * Starts this computer's devices: the core starts them on demand for a devices request, so `harness_devices_list`, the
 * lightest, asked as a tool (agentClient/daemon.ts), within [ms]. True when they answered it. Loaded only for a wake,
 * so a notice with its devices running pays nothing for it.
 */
export async function wakeDevices(dataDir: string, ms: number): Promise<boolean> {
  const [{ openDaemon, whereFor }, { savedDaemonPort }, { env }] = await Promise.all([
    import('../agentClient/daemon.js'), import('../lib/daemonRecord.js'), import('../config/env.js'),
  ])
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<false>((done) => { timer = setTimeout(() => done(false), ms) })
  // The line's opening has no bound of its own: the race gives it one, and a line that opens after it is closed.
  const opening = openDaemon({ ...whereFor(undefined), dataDir, port: savedDaemonPort(dataDir, env.PORT) })
  const answered = opening.then(async (daemon) => {
    try {
      const reply = await daemon.request('harness_devices_list', {}, ms)
      return reply.error === undefined
    } finally { daemon.close() }
  }).catch(() => false)
  try {
    return await Promise.race([answered, late])
  } finally {
    clearTimeout(timer)
    opening.then((daemon) => daemon.close(), () => {})
  }
}

/** The names of the hosts that did not take a card, from another process's answer: a list of at most 16, each a name
 *  of 1 to 64 letters with no control character. Anything else names none. */
function missedNames(missed: unknown): string[] {
  if (!Array.isArray(missed) || missed.length > ACCOUNT_MACHINES_MAX) return []
  return missed.filter((name): name is string =>
    typeof name === 'string' && name.length > 0 && name.length <= MISSED_NAME_MAX && !/\p{Cc}/u.test(name))
}

/** A card's age as `--list` prints it: seconds under a minute, minutes under an hour, else hours. */
export function formatAge(ageS: number): string {
  if (ageS < 60) return `${ageS}s`
  return ageS < 3600 ? `${Math.floor(ageS / 60)}m` : `${Math.floor(ageS / 3600)}h`
}

const session = (id: string | undefined): id is string => id !== undefined && NOTICE_SESSION.test(id)

/** Who calls, from this process's own environment and folder: nothing else of either leaves it. */
export function noticeCaller(env: NodeJS.ProcessEnv, cwd: string): Pick<NoticeAsk, 'engine' | 'sessionId' | 'folder'> {
  const caller: Pick<NoticeAsk, 'engine' | 'sessionId' | 'folder'> = {}
  // CLAUDECODE says Claude Code itself runs this command: without it, the session id was handed down from elsewhere.
  if (env.CLAUDECODE === '1' && session(env.CLAUDE_CODE_SESSION_ID)) {
    caller.engine = 'claude'
    caller.sessionId = env.CLAUDE_CODE_SESSION_ID
  } else if (session(env.CODEX_THREAD_ID)) {
    caller.engine = 'codex'
    caller.sessionId = env.CODEX_THREAD_ID
  }
  const folder = noticeFolder(basename(cwd))
  if (folder) caller.folder = folder
  return caller
}

/** [words]: what follows `notify`. `--done` first, then `--list`, then the question, so closing or listing never rings.
 *  0 with `shown <id>`, `shown`, `no dial`, `limited` or `not needed` (nothing to ring for: no card) on stdout; 1 with
 *  the usage when there is no question: none, flags alone other than `--list` or `--done` (which exit 0), or only
 *  `--help` or `-h`. */
export async function runNotice(words: string[], deps: NoticeDeps): Promise<number> {
  const { question: asked, suggest: suggested, state, json, list, done } = parseNotice(words)
  const ask = deps.ask ?? ((message, options) => askDevices(deps.dataDir, message, options))
  const caller = noticeCaller(deps.env, deps.cwd)
  if (done !== undefined || list) {
    // Typed outside an agent's session, the caller names no cards: nothing is asked.
    if (!caller.sessionId) return 0
    // Every outcome exits 0 and prints nothing, a malformed id too: an agent that lost track of its cards after a
    // compaction can run it safely.
    if (done !== undefined) {
      if (done === 'all' || NOTICE_CARD_ID.test(done)) await ask({ type: 'noticeDone', ...caller, id: done })
      return 0
    }
    const answer = await ask({ type: 'noticeList', ...caller }, { maxBytes: NOTICE_LIST_ANSWER_MAX })
    const listed = typeof answer === 'object' ? answer?.cards : undefined
    // Another process's answer: only what is a card is printed, and only a card's own fields.
    const cards = (Array.isArray(listed) ? listed : []).filter(isNoticeCard)
      .map(({ id, ageS, kind, line }) => ({ id, ageS, kind, line }))
    if (cards.length === 0) return 0
    if (json) deps.out(JSON.stringify(cards))
    else for (const card of cards) deps.out(`${card.id} ${formatAge(card.ageS)} ${card.kind} ${card.line}`)
    return 0
  }
  // Masked before the line and the whole text are composed, so no key an agent pasted leaves the machine.
  const question = maskSecrets(asked)
  const suggest = suggested === undefined ? undefined : maskSecrets(suggested)
  const text = composeNotice(question.text, suggest?.text, state)
  if (!text) {
    deps.err(NOTICE_USAGE)
    return 1
  }
  const masked = question.count + (suggest?.count ?? 0)
  if (masked > 0) deps.err(`harness device notify: ${masked} ${masked === 1 ? 'secret' : 'secrets'} masked as [secret]`)
  // The whole text, for a dial that shows more than the line: sent only when the line cut it.
  const full = composeNotice(question.text, suggest?.text, state, NOTICE_FULL)
  const notice = { type: 'notice', text, ...(full !== text && { full }), ...caller }
  let reason: string | undefined
  const why = (said: string) => { reason = said }
  let answer = await ask(notice, { timeoutMs: NOTICE_WAIT_MS, why })
  // Read once, and only when a notice may need it: to wake the devices, or to say why none took it.
  let read: AccountDials | undefined
  const dials = (): AccountDials => (read ??= (deps.dials ?? (() => readAccountDials(deps.dataDir)))())
  // No devices run here: when another machine of the account has a dial, they start to send it there.
  if (reason === 'no listener' && dials().hosts.length > 0) {
    const woke = await (deps.wake ?? ((ms) => wakeDevices(deps.dataDir, ms)))(NOTICE_WAIT_MS)
    if (woke) {
      reason = undefined
      answer = await ask(notice, { timeoutMs: NOTICE_WAIT_MS, why })
    }
    if (!woke || reason === 'no listener') reason = `devices did not start in ${NOTICE_WAIT_MS / 1000} s`
  }
  const said = typeof answer === 'object' ? answer?.result : undefined
  // The listener's own rate (429) refuses a loop of notices before the devices hear them: over a limit all the same.
  const result = answer === 429 ? 'limited' : isNoticeResult(said) ? said : 'no dial'
  // A card shown has its id, so its agent can close it without a list. A caller with no session gets none: `--done`
  // sends nothing without one.
  const given = typeof answer === 'object' ? answer?.id : undefined
  const id = result === 'shown' && caller.sessionId && typeof given === 'string' && NOTICE_CARD_ID.test(given)
    ? given
    : undefined
  // A dial on a computer that holds no pin here: which, why and what helps, in place of the bare word.
  const notLinked = result === 'no dial' ? notLinkedLine(dials()) : null
  const unlinked = notLinked ? dials().unlinked.map(({ name, reason }) => ({ name, reason })) : []
  if (json) deps.out(JSON.stringify(id ? { result, id } : notLinked ? { result, unlinked } : { result }))
  else deps.out(id ? `${result} ${id}` : notLinked ?? result)
  // Each reason by its kind alone, as the reasons below: a name is the person's.
  for (const reason of new Set(unlinked.map((m) => m.reason))) deps.err(`harness device notify: not linked · ${reason}`)
  if (typeof answer === 'number' && answer !== 429) reason = `status ${answer}`
  else if (answer !== null && typeof answer === 'object' && !isNoticeResult(said)) reason = 'unknown result'
  // A no dial says why, so a failed run shows which one it was. Not for `no listener`: an agent's shell would see it
  // each time no devices run. Only `notify` writes it: dial-watch's stderr is the Device app's log, attach promises none.
  if (reason && reason !== 'no listener') deps.err(`harness device notify: ${reason}`)
  if (result === 'no dial' && typeof answer === 'object') {
    for (const name of missedNames(answer?.missed)) deps.err(`harness device notify: ${name} did not answer`)
  }
  return 0
}
