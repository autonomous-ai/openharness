/**
 * What a Claude Code conversation runs now, as finished launch words for its restart (#6038): `--effort <level>`, and
 * `--model <model>` when a `/model` came after its last reply. Claude Code's own resume runs the home's saved level and the
 * last reply's model, so an agent at `max` on one account came back at the other's `high` (the #6038 kit, 2.1.357 on the
 * stubs). The rules are the issue's table (comment 7990055176), with the leader's cuts (7990968898):
 *
 * - The newest own turn's level, or the newest `/effort` or `/model` record that names one, whichever came later: Claude
 *   Code 2.1.358 writes no record of an `/effort` made while it works, so the next turn's replies are all that says it
 *   (#6412). Two sessions on one home run their own levels (note 1), and a `/model` that names none keeps it (note 2).
 * - A level chosen in a turn that no turn began after is in no record at all: the ask brings it from the agent's row
 *   (`kept`), and whatever the file says of later wins.
 * - A turn's level is its first reply's: a change made in it, or a skill the model calls in it, is no level it began at.
 *   An ultrathink turn and a turn a typed skill command began say nothing of the session's own level.
 * - Ultracode's replies name the level it runs over, so only a record ends it (`/effort`, `ultra_effort_exit`). Chosen in a
 *   turn, only the next one's `ultra_effort_enter` says it began. A level chosen in a turn over it leaves it on (2.1.358).
 * - `/effort auto` runs the model's default: the newest turn's level since, with none, an answer with no `--effort`, so the
 *   restart drops the launch's own level.
 * - A `/model` counts only where its output confirms it (`Set model to …`): a refused or kept one is no record.
 * - A model only from a `/model` newer than the last reply: Claude Code loses one with no turn after it (note 4). On a launch
 *   on a mode (`opusplan`, RestartAsk.launchMode) from the newest `/model` wherever it is: a reply records Opus or Sonnet,
 *   never the mode, so only a pick tells the restart the session left the launch's own word (worker/restartProtocol.ts).
 * - A model counts only as Claude Code's own: an id whole of its shape, or for a pick one of its aliases. A proxy's own id
 *   (Bedrock's `us.anthropic.claude-…-v1:0`, Vertex's `claude-…@date`) is none: picked, it names no model; on the last
 *   reply, which Claude Code would resume on, the answer keeps the launch's own model (`keepModel`), as before #6038.
 *
 * Only the agent's own records count: a `type:"user"` output whose `parentUuid` is its own command's `uuid`, one `promptId`,
 * neither a sidechain's. What a person pastes or a tool returns can hold the same words, never that pair. Words this
 * reader does not know are no record, and it looks further back. It reads the file backwards, its newest READ_BYTES at
 * most, and holds no more than a few ids.
 */
import { scanRecordsBackward } from '../../lib/transcriptTail.js'
import { storedLaunchModel } from '../../lib/launchModel.js'
import { transcriptStat } from '../kit/transcriptOpen.js'
import { record, text, versionAtLeast } from '../kit/runtime.js'
import { READ_BYTES, RECORD_BYTES, type RestartAnswer, type RestartAsk } from '../worker/restartProtocol.js'
import { CLAUDE_ULTRACODE_MIN_VERSION, normalizeClaudeDisplay, SKILL_COMMAND } from './runtimeProfile.js'

/** Outputs kept aside until their command is met. Claude Code writes the command just before its output, so a real one
 *  waits one record; what stays longer is a prompt with an output's words, and the longest-waiting goes first. */
const PENDING_OUTPUTS = 8

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const LEVEL = LEVELS.join('|')
/** Claude Code 2.1.357's own words for each (the #6038 kit, out2 and out4). */
const SET_EFFORT = new RegExp(`^Set effort level to (${LEVEL})(?=\\s|$)`)
const SET_AUTO = /^Effort level set to auto$/
const ULTRACODE = /^Ultracode on\b/
const STAYS = new RegExp(`\\bEffort stays (${LEVEL})\\b`)
/** `/effort ultracode off`'s words, beside `Ultracode on (this session only):` in 2.1.357's binary. */
const ULTRACODE_OFF = new RegExp(`^Ultracode off\\. Effort stays (${LEVEL})\\.`)
/** A `/model` output that confirms the change; the others (`Kept model as …`, `… is not a recognized model id.`) are none. */
const SET_MODEL = /^Set model to /
/** The name a `/model` output quotes, backticks and all (``Set model to `Sonnet 5.6` and saved…``, 2.1.357). Only a
 *  quoted name is read, and normalizeClaudeDisplay counts it only whole, as the runtime reader does the same line. */
const QUOTED_MODEL = /^Set model to (`[^`\n]+`)/
/** Claude Code's own model ids, whole: every first-party id 2.1.357's binary holds fits (restartProfile.spec.ts). */
const OWN_MODEL = /^claude-[a-z0-9.-]+(\[1m\])?$/
/** 2.1.357's model aliases: its families, those "whose model depends on the release or settings (best, opusplan,
 *  default)", and the `[1m]` forms its strings hold. `default` is one too, but names no model. */
const ALIASES: ReadonlySet<string> = new Set(['best', 'fable', 'opus', 'sonnet', 'haiku', 'opusplan', 'fable[1m]', 'opus[1m]', 'sonnet[1m]', 'opusplan[1m]'])
const PICKED_EFFORT = new RegExp(`\\bwith \`(${LEVEL})\` effort$`)
const COMMAND = /^<command-name>\/(effort|model)<\/command-name>\n[ \t]*<command-message>\1<\/command-message>\n[ \t]*<command-args>([^<\n]*)<\/command-args>$/
const OUTPUT = /^<local-command-stdout>([^<]*)<\/local-command-stdout>$/

/** Only a line holding one of these is parsed. Inside a JSON string its quotes are escaped, so no text holds one, and the
 *  request records (`api-request-blob`, `api-request-route`), which hold the conversation's text, are passed over unread. */
const MARKERS = ['"type":"user"', '"type":"assistant"', '"ultrathink_effort"', '"ultra_effort_exit"', '"ultra_effort_enter"'].map((marker) => Buffer.from(marker))
/** Once a turn's level and the model are decided, or on a launch on a mode once the effort is found, only a command,
 *  its output and ultracode's end still matter. Parsing every reply and prompt took a 256 MiB walk 1.6-2.1 s, past the
 *  core's 2 s for four at once (Mac Studio, warm). Quoted
 *  as an own record's `content` is: a request blob holds the same text as `"text":"<command-name>/…`, never as content. */
const LATE_MARKERS = ['"content":"<command-name>/', '"content":"<local-command-stdout>', '"ultra_effort_exit"', '"ultra_effort_enter"']
  .map((marker) => Buffer.from(marker))

interface Output { promptId: string; words: string }
type Found = { effort: string | null; rule: RestartAnswer['rule'] }

/** A command's model, by its args, else by the name its output quotes when that maps whole; null for any other name, one
 *  not Claude Code's own among them, and undefined when the output does not confirm a change. */
function modelOf(args: string, words: string): string | null | undefined {
  if (!SET_MODEL.test(words)) return undefined
  const quoted = QUOTED_MODEL.exec(words)?.[1]
  const named = args.trim() || (quoted ? normalizeClaudeDisplay(quoted) : null)
  return named && (OWN_MODEL.test(named) || ALIASES.has(named)) ? storedLaunchModel({ model: named, effort: null })?.model ?? null : null
}

/**
 * [ask]'s launch words, or null when its file says nothing to pass, cannot be read, changed under the walk, or the walk
 * reached [until], a performance.now() time. [walk] is the core's walk; a test hands its own.
 */
export async function claudeRestartArgs(ask: RestartAsk, until: number, walk = scanRecordsBackward): Promise<RestartAnswer | null> {
  let size: number, file: { device: string; inode: string }
  try {
    const info = await transcriptStat(ask.transcriptPath, process.platform, { bigint: true })
    size = Number(info.size)
    file = { device: String(info.dev), inode: String(info.ino) }
  } catch {
    return null
  }
  const floor = Math.max(0, size - READ_BYTES)

  const ultracode = versionAtLeast(ask.cliVersion, CLAUDE_ULTRACODE_MIN_VERSION) ? 'ultracode' : 'xhigh'
  const pending = new Map<string, Output>()
  /** The newest whole turn's level, and that of the turn being walked, whose prompt is still ahead: its oldest reply met. */
  let newest: string | null = null
  let turn: string | null = null
  let turnLeftOut = false
  let ultraEnded = false
  let found: Found | null = null
  let model: string | null = null
  let modelDecided = false
  /** The newest own reply's model, which Claude Code resumes on: read on a launch on no mode. */
  let replied: string | undefined
  let late = false

  const since = (): string | null => newest ?? (turnLeftOut ? null : turn)
  const endTurn = () => {
    newest = since()
    turn = null
    turnLeftOut = false
  }
  /** [level] by its record, or by the turns that ran at another since. */
  const at = (level: string): Found => {
    const ran = since()
    return ran && ran !== level ? { effort: ran, rule: 'replies' } : { effort: level, rule: 'command' }
  }
  /** The effort an own command's output decides, or undefined when its words are none this reads. */
  const effortOf = (kind: string, words: string): Found | undefined => {
    if (kind === 'model') {
      const picked = PICKED_EFFORT.exec(words)?.[1]
      return picked ? at(picked) : undefined
    }
    const level = SET_EFFORT.exec(words)?.[1] ?? ULTRACODE_OFF.exec(words)?.[1]
    if (level) return at(level)
    if (SET_AUTO.test(words)) return { effort: since(), rule: 'auto' }
    if (!ULTRACODE.test(words)) return undefined
    // After `ultra_effort_exit` the session runs the level ultracode named, not ultracode.
    if (ultraEnded) {
      const stays = STAYS.exec(words)?.[1]
      return stays ? at(stays) : undefined
    }
    return { effort: ultracode, rule: 'command' }
  }
  /** The row's level, once the walk is at what is no later than it: no whole turn since ran at another. */
  const keptEffort = (): Found | null => {
    if (!ask.kept || (newest !== null && newest !== ask.kept.effort)) return null
    const { effort } = ask.kept
    if (effort === 'auto') return { effort: null, rule: 'auto' }
    return effort === 'ultracode' || (LEVELS as readonly string[]).includes(effort)
      ? { effort: effort === 'ultracode' ? ultracode : effort, rule: 'kept' } : null
  }

  const visitRecord = (line: Buffer): boolean => {
    const commandsOnly = ask.launchMode ? !!found || !!newest : modelDecided && !!newest
    const markers = commandsOnly ? LATE_MARKERS : MARKERS
    if (!markers.some((marker) => line.includes(marker))) return false
    let raw: unknown
    try { raw = JSON.parse(line.toString('utf8')) } catch { return false }
    const r = record(raw)
    if (!r || r.isSidechain !== false) return false
    if (ask.kept && !found && Date.parse(text(r.timestamp)) <= ask.kept.at) found = keptEffort()
    if (r.type === 'attachment') {
      const kind = record(r.attachment)?.type
      if (kind === 'ultrathink_effort') turnLeftOut = true
      if (kind === 'ultra_effort_exit') ultraEnded = true
      if (kind === 'ultra_effort_enter' && !found && !ultraEnded) found = { effort: ultracode, rule: 'command' }
      return false
    }
    const message = record(r.message)
    if (r.type === 'assistant') {
      if (text(message?.model) === '<synthetic>') return false
      // The first own reply met is the last one: Claude Code's resume runs its model. Not a mode's, which only a pick ends.
      if (!ask.launchMode) {
        modelDecided = true
        replied ??= text(message?.model)
      }
      const level = text(r.effort)
      if ((LEVELS as readonly string[]).includes(level)) turn = level
      return !!found && modelDecided
    }
    // A summary Claude Code writes as it compacts, in the turn it does it in, is nobody's prompt.
    if (r.type !== 'user' || r.isCompactSummary === true) return false
    const content = message?.content
    const uuid = text(r.uuid)
    const output = pending.get(uuid)
    if (output) pending.delete(uuid)
    if (r.isMeta === true) return false
    if (typeof content !== 'string') {
      // A tool's result is inside its turn; anything else a person sent starts one.
      if (!Array.isArray(content) || !content.some((item) => record(item)?.type === 'tool_result')) endTurn()
      return false
    }
    if (SKILL_COMMAND.test(content)) turnLeftOut = true
    endTurn()
    const command = output && text(r.promptId) === output.promptId ? COMMAND.exec(content) : null
    if (command) {
      const [, kind, args] = command
      if (!found) found = effortOf(kind, output!.words) ?? null
      const named = kind === 'model' && !modelDecided ? modelOf(args, output!.words) : undefined
      if (named !== undefined) {
        model = named
        modelDecided = true
      }
      // A pick that names no model leaves the last reply's model to read.
      return !!found && modelDecided && (!!model || ask.launchMode || replied !== undefined)
    }
    const words = OUTPUT.exec(content)?.[1]
    const parent = text(r.parentUuid), promptId = text(r.promptId)
    if (words !== undefined && parent && promptId) {
      if (pending.size === PENDING_OUTPUTS) pending.delete(pending.keys().next().value!)
      pending.set(parent, { promptId, words })
    }
    return false
  }

  /** Whether the walk ends at the record starting at [offset]: its time is up, or the record starts past the bound and so
   *  does every older one. Asked of a record over RECORD_BYTES too, which the walk passes over unread. */
  const stop = (offset: number): boolean => {
    if (performance.now() >= until) { late = true; return true }
    return offset < floor
  }
  try {
    const whole = await walk(ask.transcriptPath, size, (line, offset) => stop(offset) || visitRecord(line), RECORD_BYTES, stop, file)
    if (!whole || late) return null
  } catch {
    return null
  }
  found ??= keptEffort() ?? { effort: since(), rule: 'replies' }
  const args = [...(found.effort ? ['--effort', found.effort] : []), ...(model ? ['--model', model] : [])]
  const kept = !model && replied !== undefined && !OWN_MODEL.test(replied) ? { keepModel: true as const } : {}
  // `/effort auto` with no reply since decided the model's default: an answer with no `--effort`, never null, which would
  // keep the launch's own level.
  if (found.rule === 'auto') return { args, rule: 'auto', ...kept }
  if (!args.length) return null
  return { args, rule: found.effort ? found.rule : 'command', ...kept }
}
