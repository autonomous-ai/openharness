import { readCompanionIdentity, type CompanionIdentity } from './companionProtocol.js'
// The message layer: what the daemon and the dial SAY to each other, on top of the bytes serial.ts moves.
//
// Written twice — here and in devices/harness-device/firmware/main/cable_client.c — with no shared code, because one half
// is TypeScript on a laptop and the other is C on an MCU. The framing underneath agrees by shared vectors;
// this layer agrees by docs/cable-protocol.md and by being small enough to read in one sitting.
//
// THE VOCABULARY IS THE PRODUCT'S: machine → agent → session. The machine is this computer, the agents
// are what the registry holds, and a session is one conversation underneath an agent.
//
// Three rules here were paid for on real hardware and are not style:
//
//   1. ANSWER EVERY `hello`, RE-ATTACH ONLY FOR A DIAL NOT ALREADY GREETED. The dial greets on a cadence
//      because it has no port-open event to wait on. Attaching means "this device knows nothing" and
//      pushes the whole state again; doing that on every greeting re-sends everything every 15 seconds.
//
//   2. PING EVEN WHEN IDLE, AND REOPEN THE PORT ON SILENCE. After the dial reboots, macOS hands back a
//      `/dev/cu.usbmodem*` node with the same name, the same inode and the same device numbers. Writes to
//      the old handle keep succeeding, the read never completes, and nothing raises. Without a heartbeat
//      this daemon would talk to a dead file for as long as anyone watched.
//
//   3. SAY NOTHING WHEN NOTHING CHANGED. That is what keeps the link idle during a long turn, and it is
//      why rule 2 has to exist at all.

import { CABLE_MAX_PAYLOAD, CableDecoder, CableType, encodeCableFrame } from './cableFrame.js'
import { dialHeard, type DialHeard } from './dialHeard.js'
import { DialLog } from './dialLog.js'
import { DialPlainText, HEAD_BYTES, headOnce, plainHead } from './dialPlainText.js'
import { VoiceSegments, realTimer, type RecordingLevel, type SegmentTranscriber, type TranscribeOptions, type Transcription, type VoiceRecording } from './voiceSegments.js'
import { VoiceAhead, type AheadRecording } from './voiceAhead.js'
import { VoiceEars } from './voiceEars.js'
import { loudnessOf } from './voiceGain.js'
import { AFTER_WORDS_MS, isTooFew, isTooMany, lettersOf } from './voiceLevel.js'
import { NO_WORD_MS, VoiceStream, type VoiceStreamDial } from './voiceStream.js'
import { FirmwareTransfer, isP4Board, isRoundDial, otaKeyFor } from './fwPush.js'
import { PACK_VERSION } from './pets/pack.js'
import { planPetSync } from './pets/sync.js'
import { MAX_PACKS, type PetStore } from './pets/store.js'
import type { PetDialState } from './pets/sync.js'
import { SerialLink, findDialPort, serialPortName } from './serial.js'
import { PortAccessError } from './portAccess.js'
import { EVERY_APP_PAGE_SIZE, PLAYER_PAGE_SIZE, playerPage, type PlayerSession } from './playerLibrary.js'
import { PassageCarry, withCarriedPassage, type CarryRead } from './passageCarry.js'
import { CHIEF, isLetter, type ChiefDesk, type ChiefPro } from './chiefPro.js'
import { VoiceDraft, type DraftPin } from './voiceDraft.js'
import { VOICE_MAX_MS } from '../lib/voiceOpen.js'
import { dialText, noticeSummary } from './dialText.js'
import { isMenuKey, MENU_LINES, type MenuKey, type MenuOpt, picksPastLimitMenu } from './limitMenu.js'
import { NeedsDial, needsFrames, questionRowId, QUOTA_ROW_ID, type NeedRow, type QuotaNew } from './needs.js'
import { CLOCK_EVERY_MS, clockFrame } from './dialClock.js'
import type { ReplyPin } from './notices.js'
import type { DialRang } from './dialRangFile.js'
import { QuestionInbox, SHOWN_ONLY_PREFIX, type ReviewedAnswer, type AnswerReceipt, type QuestionSpeech } from './questionInbox.js'
import { NOTICE_CARD_ID } from '../lib/dialNotice.js'
import type { RowKind } from './noticeFrames.js'
import { rowKindOf } from './noticePosts.js'
import { REMOTE_ROW_ID } from './remoteNotices.js'
import { notificationReadToken, type UnreadNotification } from '../lib/notificationRead.js'
import { semverGt } from '../lib/selfUpdate.js'
import { maskSecrets } from '../lib/secretMask.js'
import { partitionTexts } from '../lib/questionController.js'
import { codeOrLength, errorKind } from '../lib/log.js'
import { shownLine, VoiceLimit } from './deviceLine.js'
import { toastText, type ToastLine } from './toastLine.js'
import type { RuntimeChange } from '../core/api.js'

/** Bumped when the VOCABULARY changes. Separate from the frame version, which is the envelope. */
export const CABLE_PROTO_VERSION = 3   // 3: + question.close (a question answered on another client)
// The inbox owns it, as it masks the words of every question but a shown-only one; its readers import it from here.
export { SHOWN_ONLY_PREFIX }
/** The key of an agent's notice card's one question (cable/notices.ts), which tells it from a prompt an outside agent
 *  waits on: both are shown only, but only the card stays open as its agent moves on. */
export const NOTICE_KEY = 'notice'
/** What a dial's hello says of `needs` when it holds the Needs you rows (cable/needs.ts; Diego, 2026-11-30). */
export const NEEDS_V1 = 'v1'
/** Said of a press on a card that makes no sense. */
const NOT_SENT = 'Not sent. Try again.'
/** The fork refusals a second try cannot change (core/agents/fork.ts, lib/forkAgent.ts, services/fleetRouter.ts, the
 *  core's agent_fork, core/guestPolicy.ts): the engine, the grid or the computer cannot fork it, a guest's harness is never
 *  forked, or its dsh is gone. Each shows "can't be forked" rather than "Try again" (#5364). Not FORK_NO_SESSION, which
 *  passes once the agent has answered, nor CWD_NOT_FOUND, which also says a folder's computer is not answering now. */
const NEVER_FORKS: ReadonlySet<string> = new Set(['FORK_UNSUPPORTED', 'FORK_ON_GRID_UNSUPPORTED', 'UNSUPPORTED',
  'UNSUPPORTED_ON_REMOTE', 'GUEST_HARNESS', 'INVALID_DSH'])
/** Said of a voice turn that failed with no words of this computer's own. */
const VOICE_FAILED = 'Voice failed. Try again.'

const PING_EVERY_MS = 5_000
/** The agents whose last turn's end a session keeps (endsTold), as the devices keep failures (FAILED_KEPT). */
const ENDS_KEPT = 64
/** No bytes of any kind for this long → the handle is dead. Longer than the dial's own 15 s window, so a
 *  single late message cannot trip both sides at once and have each conclude the other left. */
const SILENCE_MS = 20_000
/** How often a connected port's traffic counters go to the dial's log. */
const LINK_LOG_MS = 60_000
/** A write asked for less than this after the one before ended is the same burst: a greeting's answer or a list goes
 *  out as a run of frames, and the lists the dial reports torn are such runs. The cause is not known yet (#5191); the
 *  bursts beside the dial's own counts show whether its losses come with them. */
const BURST_GAP_MS = 20
/** At most one `tx at alive` line this often: the dial's heartbeat comes once a minute, and a dial sending it faster
 *  must not turn the line into a flood of the dial's log. */
const TX_AT_ALIVE_MIN_MS = 50_000
/** The shortest printable run of non-frame bytes counted as text. */
const NOISE_RUN_MIN = 4
const REOPEN_EVERY_MS = 2_000
// How long one attempt at opening the port may take before it is abandoned.
//
// ⚠️ THIS IS WHAT KEEPS THE `opening` GUARD FROM BECOMING A PERMANENT STALL. That guard exists to stop
// two opens racing (which stranded read loops on one tty and shredded the stream), but a guard released
// only when the attempt finishes is a guard held forever by an attempt that never does. Opening spawns
// `stty` against a device that may have just re-enumerated mid-flash; if that call hangs, the dial is
// gone until the daemon is restarted — no error, no retry, no log line saying why. Observed once: the
// link closed at 14:14 and nothing tried again for twelve minutes.
//
// TWENTY SECONDS, RAISED FROM EIGHT, because eight was under the cost of the thing it was timing.
// Measured on a dial that had just re-enumerated after a flash — the whole reason this budget mentions
// re-enumeration in the first place:
//
//   22:26:28.077  cannot open the dial: open timed out after 8000ms   ← gave up
//   22:26:29.660  dial 28:84:85:90:5F:78 on fw 0.0.58 proto 3         ← opened, 1.58s late
//   22:26:29.661  machines → 3 · agents → 8 (attach)                  ← FULL handshake, succeeded
//   22:26:29.662  closed (abandoned — open timed out)                 ← and thrown away
//
// The open costs about 9.6s there, every time, so the deadline never once let a working link live: the
// cycle repeated on an exact 8-second beat for as long as anyone watched, and the dial sat on "Not
// connected" while the daemon greeted it successfully every eight seconds and hung up on it. That is
// the worst shape a timeout can take — not a slow failure, a discarded success.
//
// The stall this guards against is a `stty` that never returns, which twenty seconds catches as surely
// as eight. What it costs is the wait after a replug, and the honest number for that is the ~10s the
// open actually takes, not the 8 it was being given.
const OPEN_TIMEOUT_MS = 20_000

/** What this dial must call itself. A greeting that does not say exactly this is another product's. */
const CABLE_PRODUCT = 'harness'

// How long a port may deliver BYTES WITHOUT A SINGLE DECODABLE FRAME before it is written off as another
// product's dial.
//
// The magic (cableFrame.ts) makes the sibling product's frames undecodable here, which is the point — but
// it also means a foreign dial looks exactly like a chatty port that says nothing we understand. Left
// alone we would hold that port open forever, and two daemons reading one tty is not a stalemate: each
// takes a share of the other's bytes, so frames arrive interleaved and BOTH links fail. Measured on this
// hardware: five readers on one stream cost 18 of 22 greetings.
//
// Generous on purpose. Our own dial is silent-then-noisy across a reboot — the ROM and the bootloader
// write plain text to this same wire before the application starts framing anything — so a short window
// would evict a dial that was merely booting.
const FOREIGN_AFTER_MS = 12_000

// Most firmware writes one dial may take in an hour. A real release is one; anything repeating is two
// pieces of software disagreeing about who owns the board, and the dial pays for that in erase cycles.
const FW_WRITES_PER_HOUR = 3
// The most travel one scroll report may carry, and the most speed its `up` may throw. A report carries the
// finger's travel since the last one, which the glass bounds (720 px on Harness Pro, 466 on the round dial), and
// every firmware caps the speed at 6000 px/s (MAX_SPEED in its scroll.c), so no real report comes near
// either; a bigger one is a broken frame. Unbounded, a travel scrolled VS Code's terminal without end, and a speed
// over f32's range is a fling hn never stops (tui/src/dial.rs).
const SCROLL_DY_MAX = 1000
const SCROLL_V_MAX = 10_000
/** A scroll report's number held to ±max; one that is not a finite number is 0. */
const bounded = (value: unknown, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(-max, Math.min(max, value)) : 0
/** How often the machine list is re-read. Slower than the agent list because it is an HTTP read, not a
 *  map lookup — and because a machine appearing is not something anyone is waiting on a stopwatch for. */
const MACHINES_POLL_MS = 15_000
/** The least time between two pushes of the machine list (spec 2026-11-13-device-without-the-app, "When"). */
const AGENTS_PUSH_GAP_MS = 1_000
/** The most a greeting holds its push for the reads its attach started (the first read of each source that runs only
 *  while a dial is attached: herdr's, Herdr Core's, cmux's, opencode's, the Claude app's and the ChatGPT app's, and the
 *  first open scan with the herdr shells it asks, devices.ts dialAttached): pushed before them, its list had none of
 *  their rows until the next tick's push, 1-2 s on (the dial eval's C11), and a row the scan's copy folds was an agent of
 *  its own, which the dial's focus landed on and lost (#4923). A read that lands in a moment makes the first list; a slow
 *  or stuck one costs the greeting no more than this, and its rows follow at the next push. */
const ATTACH_READS_MS = 500
/** How many of the frames sent to a Pro or Max a session remembers, for a resync's `lost` range. Forgotten at each welcome,
 *  where the count restarts (a Pro's keepalive hello comes every 15 s), and bounded all the same: an attach's restores alone
 *  are every agent's history. A gap older than this many frames gets everything. */
const SENT_KEPT = 256
/** The lists a device draws, in the order they go, and the frames each is made of: one of them lost, it goes whole again. */
const LISTS = ['machines', 'swarms', 'agents', 'drawer', 'needs', 'clock'] as const
type ListKind = (typeof LISTS)[number]
const LIST_OF: Readonly<Record<string, ListKind>> = { 'machines.begin': 'machines', machine: 'machines', 'machines.end': 'machines', 'machine.updated': 'machines', swarms: 'swarms',
  'agents.begin': 'agents', agent: 'agents', 'agents.end': 'agents', apps: 'agents', 'notif.replace': 'drawer', needs: 'needs', clock: 'clock' }
/** What a lost frame is not sent again for: the next of its kind comes by itself, or another rule has it sent. */
const BY_ITSELF = /^(?:ping$|turn\.activity$|summary$|voice\.|fw\.|pet\.)/
/** Of the frames of one group only the newest is still so. */
const groupOf = ({ t, agentId }: Message): string => /^(?:turn|question)\b/.test(t) ? `turn ${String(agentId)}` : /^chief\.(?!list|keys|control)/.test(t) ? 'chief' : t
/** The rings one pong says the dial heard: more than one frame's worth of rows, as rings can follow one another before it. */
const RINGS_HEARD = 64
/** A resync's `lost`: the lowest and highest seq the Pro or Max saw its gaps skip since its last resync. Anything but two
 *  whole seqs, first to last, is read as none, the answer an older firmware gets, which sends no `lost`. */
function lostRange(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined
  const [from, to] = value as number[]
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to ? [from, to] : undefined
}
/**
 * A programmatic focus write may be followed by the dial reporting the tile it was painting just before
 * that write. Real hardware delivered that stale report 23 ms after the machine switch completed; keep
 * a short transaction open until the commanded tile echoes, without making the dial feel unresponsive.
 */
/**
 * How long a focus COMMANDED by the window keeps the dial's own reports out.
 *
 * Deliberately SHORT, and it was briefly 4s — which broke the thing it was meant to protect. The echo it
 * guards against is gone at the source now: a dial told where to look moves through code, and a move made
 * by code is not reported at all (carousel_goto in ui_screens.c). What a long window does instead is
 * swallow a REAL swipe made in the seconds after any click in the window — the two screens then sit on
 * different agents with nothing to correct them, which is exactly the report that followed.
 *
 * So it stays only as long as a stale echo from an OLDER firmware could take, and every report it drops
 * now says so in the log. It opens only for a dial that echoes (`echoesCodeMoves`): for every other a turn inside it is
 * a hand's, and the window swallowed it, the turn made just after the second ring push on Linux, whose voice caps
 * arrive a tick after the first.
 */
const APP_FOCUS_SETTLE_MS = 750
/** What a dial says that shows Chief as this computer speaks of it (devices/harness-pro/docs/chief.md). */
const CHIEF_V5 = 'v5'
/** The first round firmware in which a move made by code is not reported. */
const FIRST_QUIET_FW = '0.0.59'

/**
 * Whether a dial reports a move the daemon made as though a hand made it: the echo `APP_FOCUS_SETTLE_MS` waits out.
 *
 * Round firmware stopped it at the source (carousel_goto, muted) in a fix that `7348a91187` names (2026-09-08, in the
 * retired firmware repo); 0.0.59, the first firmware in this repo (`80f4bc84c4`, 2026-09-14, ui_screens.c "muted: code
 * moved it, not a hand"), has it. Which version before it got the fix is in the retired repo, so every one counts as
 * echoing. The Harness Pro's own firmware (`d93bf11386`, 2026-10-11, pro_cable.c) has never sent `focus` at all, whatever
 * its `fw`, and the Harness Max runs that same pro_cable.c. A greeting with no `fw` (`'?'`) comes from no shipped
 * firmware, and none yet (null) sends no `focus`.
 */
export function echoesCodeMoves(fw: string | null, board: string | undefined): boolean {
  if (isP4Board(board) || fw === null) return false
  return semverGt(FIRST_QUIET_FW, fw)
}
/** How long the dial stays on an agent before its pane is switched to: a swipe through five tiles switches one pane, the
 *  last, rather than flicking the app through all five. */
export const SWIPE_REST_MS = 400

/**
 * How long after an app-driven switch begins its own repaint can still arrive.
 *
 * The switch itself is NOT the measure, and using it as one is what broke: selecting a remote machine
 * takes seconds — ten, measured — and while `drivingAppFocus` was true every report was discarded, so a
 * swipe made during it vanished and the two screens ended up on different agents.
 *
 * A repaint answers the command almost at once; a hand does not. So the guard lasts as long as the first,
 * not as long as the whole errand.
 */
const APP_SWITCH_REPAINT_MS = 1_000

/** What a `voice.begin` without an `sr` is assumed to be — firmware old enough not to say. */
const DEFAULT_VOICE_RATE = 16_000

/** What a device is shown and does not wait for: its lists, and the recaps that fill them. */
const UNHURRIED: ReadonlySet<string> = new Set(['machines.begin', 'machine', 'machines.end', 'swarms', 'agents.begin', 'agent', 'agents.end', 'apps', 'notif.replace', 'needs',
  'clock', 'summary'])

/** How long the dial waits after Done for its voice's answer (the Pro's `pro_voice.c`). */
const VOICE_WAIT_MS = 65_000

/** How long after Done the retry of an empty transcript may run until: the words it finds still have to reach their
 *  agent within the dial's wait. */
const VOICE_RETRY_BY_MS = VOICE_WAIT_MS - 10_000
/** And a note to Chief, whose microphone is shut meanwhile: it takes 1.3 to 1.8 s. */
/** From so much speech on Chief asks for it again where no word was made out of it. One word is 200 to 360 ms. */
const CHIEF_UNREAD_MS = 600
const CHIEF_RETRY_MS = 2_500
/** The Pro tells of a pause 0.45 s after the last voice that its ear knew of, and the end of that word may be in the first tenth; this
 *  computer 0.9 s after the last word. Where somebody speaks in the rest of it, they were missed and cut off: more than one short sound.
 *  The word itself is no speech in it: a Pro may take the first one it is told of for half a second old, and tell of a pause while it
 *  still sounds. None of 149 made-up plain answers is doubted for it, in a quiet room or an office (2026-12-30). */
const HUSH_MS = 350, CUT_OFF_MS = 60
/** Some of what they said to Chief is not in these [words]: there is far more speech than they can take, or more of it behind the last one. */
const isCutShort = (words: string, of: VoiceRecording): boolean => isTooFew(words, of.spokenFrom(0)) || (of.spokenAfter?.() ?? 0) > AFTER_WORDS_MS

/** How long a stop waits, in all, for what is being written before the port closes: a dial that takes nothing must not hold
 *  it. At the 238 KB/s measured while a firmware image was sent (devices/harness-device/firmware/main/audio_capture.h:11) the
 *  largest frame, 8 KB, takes about 35 ms. After the wait for the core's answers (paneDelivery.ts `SETTLE_WITHIN_MS`) it
 *  leaves about 300 ms of the 1.5 s a service has to stop. */
const LAST_WRITE_MS = 100

/** A new session with no audio for this long before it: the recording is gone. A dial sends audio all the while it
 *  records, and boots in about 2.5 s. */
const VOICE_LOST_MS = 1_000
/** How long after that new session begins the person is told: a dial that just booted goes Home as its first list lands
 *  (ui_habitat.c ui_land_after_reload), some 20 ms after it came, and would take the words off its glass. */
const VOICE_LOST_SAY_MS = 1_000
/** A Pro sends its sound the whole time it records Chief's words, and holds a second of it at most before it gives the recording up: this
 *  long with none, and the recording is over there. Its voice.end was lost on the cable, where the Pro's frames are not acknowledged. */
const CHIEF_SILENT_MS = 2_000
const LOOK_LATE_MS = 200
/** How long an update waits for a draft to be sent or discarded, from its last recording: time to read it. */
const DRAFT_WAIT_MS = 10 * 60_000
/** The longest a recording's answer takes: its transcript (VOICE_RETRY_BY_MS), the window's choice of an agent
 *  (windowRoute.ts, 62 s) and the pane's answer (paneDelivery.ts PANE_WAIT_MS), and a little. The dial gives up after
 *  VOICE_WAIT_MS, but the words still go. */
const VOICE_SEND_MAX_MS = 4 * 60_000

/** The longest voice turn (VOICE_MAX_MS) in audio: 16 kHz mono 16-bit ≈ 32 KB/s. */
const VOICE_MAX_BYTES = VOICE_MAX_MS * 32

/** What a `swarms` item's `members` says about one member id (see CableSession.memberMeta). */
export interface SwarmMemberMeta { id: string; name: string; engine: string; machine: string; online: boolean }

/** The live footer of an agent's pane, and what a `activity: 'steps-v1'` device is told beside it. */
export interface ActivitySnapshot {
  text: string
  /** The footer's own timer, in seconds. */
  elapsedSeconds?: number
  /** The latest paragraph the assistant wrote; independent of the footer. */
  action?: string
}

/** The device keeps 192 B of the agent's latest sentence (cable.md); a longer one is cut on a character boundary. */
const ACTION_MAX_BYTES = 188
/** An agent's name and machine on the device (CABLE_NAME_MAX, 40 B with its end). */
const NAME_MAX = 39
/** A Needs you row's id, in bytes: a longer one is none. */
const ROW_ID_MAX = 15
/** A `clarify` request's id, and the line of its answer, in bytes, as the dial keeps them (firmware ht_needs_t). */
const CLARIFY_REQUEST_MAX = 23
const CLARIFY_LINE_MAX = 119
/** A dial's presses of Clarify reach the host at most this often. */
const CLARIFY_EVERY_MS = 1_000
/** The answers kept for a request sent again: a dial has one under way. */
const CLARIFIES_MAX = 16
/** A dial's asks for a card's whole text, answered a second: each answer is a frame of up to 2.1 KB, and the dial asks
 *  for two pages at a time. An ask for an unknown id counts too, so a loop of them costs no more (Q5). */
const NEEDS_TEXT_PER_SECOND = 4
/** A dial's presses of ✕ on its rows, taken a second: each is answered at once with that dial's rows, and one that
 *  clears a row sends every dial theirs. A press of an unknown id counts too. The presses refused past them are answered
 *  once, as their second ends (needsIgnore), so a dial that loops is sent at most five needs frames a second for them.
 *  A dial's Sends on a usage-limit menu's row are taken as many, apart (needsPick, #5326). */
const NEEDS_IGNORE_PER_SECOND = 4
/** A Pro's asks (#5643), taken a second: past them one is counted refused and answered nothing, so a dial that loops is
 *  sent at most four ask.done frames a second. A malformed one counts too. */
const ASKS_PER_SECOND = 4

/** What the Pro's firmware holds of a swarms frame: 24 tabs, 24 ids each, and 512 JSON tokens (480 here). */
const SWARMS_MAX = 24
const SWARM_IDS_MAX = 24
const SWARM_TOKENS_MAX = 480
/** The models a dial's picker holds (ui_habitat.c): more are never sent. */
const MODELS_MAX = 48

/** Tokens as `cable_json_guard.c` counts them: every object, array, string (keys too) and bare value. */
function jsonTokens(value: unknown): number {
  if (Array.isArray(value)) return 1 + value.reduce((n: number, v) => n + jsonTokens(v), 0)
  if (value && typeof value === 'object') return 1 + Object.entries(value).reduce((n, [, v]) => n + 1 + jsonTokens(v), 0)
  return 1
}

/** Whether a message fits one frame as the device reads it: the cable's payload cap, with a margin for anything the
 *  frame carries beyond this JSON (its seq), and the firmware's JSON guard, which refuses a frame of more than 512
 *  tokens whole. */
function fitsFrame(m: unknown): boolean {
  return Buffer.byteLength(JSON.stringify(m), 'utf8') <= CABLE_MAX_PAYLOAD - 256 && jsonTokens(m) <= SWARM_TOKENS_MAX
}

/** An escaped backslash, matched so the text after it is not read as an escape, or half an emoji as JSON escapes it. */
const JSON_LONE_SURROGATE = /\\\\|\\ud[89a-f][0-9a-f]{2}/g

/** A frame's JSON as the dial can parse it. JSON writes half an emoji as the escape \ud83d, and the dial's parser
 *  refuses the whole frame for it: an agent named with one never got its question onto the dial. It is written '?', as
 *  the dial writes a byte it cannot read, in keys and values alike. */
function dialJson(m: unknown): string {
  const json = JSON.stringify(m)
  return json.includes('\\ud') ? json.replace(JSON_LONE_SURROGATE, (escape) => escape === '\\\\' ? escape : '?') : json
}

/** A text as the dial reads it now: a key masked as the inbox masks a pane question (questionInbox.ts), then
 *  dialJson's own rewrite, so the two cannot disagree. */
function dialReads(text: string): string {
  return JSON.parse(dialJson(maskSecrets(text).text)) as string
}

/** The dial's answers in the words they were asked with. The dial answers with the text it read, a key '[secret]' and
 *  half an emoji '?' (dialReads), and '?yes' matched no row of the dialog, which typed it into its free-text row instead
 *  of choosing the option. Each key and chosen option is put back as asked; a value that reads as no option is words the
 *  person typed, kept as typed. Null when the dial's text reads as two of them: either could be what the person did not
 *  choose. Two in the same words are one: refused, a question that repeats an option went to the terminal for nothing. */
function asAsked(raw: unknown, answers: Record<string, string>): Record<string, string> | null {
  const questions = Array.isArray(raw)
    ? raw.filter((q): q is { key: string; options?: unknown; multi?: unknown } => typeof q?.key === 'string') : []
  const pick = (asked: string[], text: string): string | null => {
    const found = new Set(asked.filter((a) => dialReads(a) === text))
    return found.size > 1 ? null : [...found][0] ?? text
  }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(answers)) {
    const k = pick(questions.map((q) => q.key), key)
    const named = questions.filter((q) => q.key === k)
    const options = named.flatMap((q) => Array.isArray(q.options) ? q.options.filter((o): o is string => typeof o === 'string') : [])
    // The dial joins the options chosen with ', ' (q_done_tap), and an option may hold one itself: '?Yes, continue' was
    // cut in two halves that read as no option. Read by the options as the dial reads them; cut on every ', ' only
    // when they cannot spell it, as words the person typed.
    const reads = options.map(dialReads)
    const parts = !named.some((q) => q.multi === true) ? [value]
      : partitionTexts(reads, value, (text) => text.trim())?.map((index) => reads[index]) ?? value.split(', ')
    const picked = parts.map((part) => pick(options, part))
    if (k === null || picked.includes(null)) return null
    out[k] = picked.join(', ')
  }
  return out
}

function clipUtf8(text: string, max: number): string {
  const flat = text.replace(/[\r\n\t]+/g, ' ')
  if (Buffer.byteLength(flat, 'utf8') <= max) return flat
  const decoded = new TextDecoder('utf-8').decode(Buffer.from(flat, 'utf8').subarray(0, max - 3))
  return `${decoded.replace(/\uFFFD+$/, '')}\u2026`
}

/** Whether the dial keeps a drawer row of this agent: it skips an id of ID_MAX (48 B) or more. One with a control
 *  character or half an emoji is left out too: JSON writes the first six bytes wide, past the room eight rows have,
 *  and the dial gets the second as '?', an id no agent has. No agent's id holds either. */
function dialKeepsId(agentId: string): boolean {
  return Buffer.byteLength(agentId, 'utf8') < 48 && !/[\u0000-\u001f\ud800-\udfff]/u.test(agentId)
}

/**
 * The leading drawer rows that fit one frame. Every field is bounded, so eight rows fit today; this guards a field added
 * later without a bound, whose frame `send` would refuse, leaving the dial without its drawer. A question row cut here
 * is not on the dial: the forget that follows takes the drawer after this cut, so the question keeps told and loses
 * asked, and comes back by giveQuestion's rule (a silent row, the Pro's plain frame, or nothing on an older dial), never
 * as a second ring.
 */
export function fitDrawer<T>(rows: T[]): T[] {
  const kept = [...rows]
  while (kept.length > 0 && !fitsFrame({ t: 'notif.replace', items: kept })) kept.pop()
  return kept
}

export interface CableAgent {
  id: string
  name: string
  engine?: string
  model?: string
  effort?: string
  /**
   * The machine this agent lives on, and that machine's name.
   *
   * A tab can hold panes from several machines at once, so an agent that does not say where it lives
   * cannot be driven: the daemon routes each turn, stop and answer by this id, and the dial prints the
   * name under the agent's.
   */
  machineId?: string
  machine?: string
  /** With no window only: the app or terminal the agent runs in (`harness`, `ghostty`, …) and what the dial may do
   *  with it, as letters of s v f a (cable/hosts/types.ts capsLetters). Absent, the firmware reads `svfa`. */
  host?: string
  caps?: string
}

/** The agent a dial shows: the name its tile draws, and the app it runs in as the dial's own page names it. */
export interface DialAgent { name: string; app: string }


/**
 * One row of the dial's machine wheel.
 *
 * `state` is the ONLY liveness word on the wire, deliberately as one tri-value rather than an `online`
 * boolean beside a `known` one: one field cannot contradict itself, two can — and would, the first time a
 * list refresh fails halfway through.
 */
export interface CableMachine {
  id: string
  name: string
  state: 'ready' | 'offline' | 'unknown' | 'needs-link'
  /** Exactly one row carries this: the computer at the other end of the cable. */
  local: boolean
}

/**
 * One of the window's swarms — a named group of agents arranged on one grid. The window owns them
 * entirely (they live in its state file and nowhere else); the daemon relays the list so the dial can
 * name the one on screen and offer the others, and relays a pick straight back.
 */
export interface CableSwarm {
  id: string
  name: string
  /** How many agents it holds — the dial draws the count, never the members. */
  agents: number
  /** The agents it holds, in the window's own order. Sent only to a device that named `swarms: 'members-v1'`. */
  agentIds?: string[]
  /**
   * How many TILES it holds, of any kind — agents, shells, viewers.
   *
   * Separate from `agents` because the two answer different questions, and the dial needs the second
   * one: a tab holding only a terminal drives no agent, so `agents` is 0 for it exactly as it is for
   * an untouched New Harness tab. Filtering the switcher on `agents` therefore hid a tab that had
   * real content in it, with no way back to it from the dial. Nothing here ever becomes a roster
   * entry — a shell is still never named to the dial.
   */
  panes: number
}

/**
 * ONE TILE OF THE ACTIVE SWARM'S GRID, exactly where the window put it.
 *
 * Unit rectangle in THOUSANDTHS of the grid, so it crosses as integers and a device can scale it to
 * whatever face it has. `agentId` is empty for a tile the device cannot drive — a shell, a viewer —
 * which still holds its place, because a shape with a tile missing is not that shape.
 *
 * Relayed, never computed here. The window is the only side that knows whether this grid came from a
 * preset, from `auto` (whose column count it measures against its own width) or from a hand-dragged
 * resize, and the one rule `pane_preset.dart` asks of everybody is that the shape is described once.
 */
export interface CableTile {
  x1: number
  y1: number
  x2: number
  y2: number
  agentId: string
}

/** The window's swarms as it last described them, or null while no window is connected. */
export interface AppSwarms {
  active: string
  swarms: Array<{ id: string; name: string; agentIds: string[]; panes: number }>
  /** The ACTIVE swarm's grid. Empty from a window that predates the field, or one with no panes. */
  tiles: CableTile[]
}

/** Why the list is as short as it is. The dial renders this, instead of drawing an empty wheel. */
export type CableMachineSource = 'backend' | 'local' | 'signed-out'
/** Why the dial sent an `agent.open`: a tap (absent) or a question screen that came up on its own. A Pro's
 *  `reason: "swipe"` is none of them: the session reads it apart, as `openAgent`'s `swipe`. */
export type OpenReason = 'question'

/** What turned the dial to an agent from this computer: a person's prompt, a terminal tab they selected, a Claude app
 *  they attached to, an Orca pane they focused, a thread they opened in the ChatGPT app, a VS Code or Cursor terminal
 *  they focused, or a WezTerm pane or kitty window they focused. The outcome's log line is the cause's own. */
export type FollowCause = 'prompt' | 'tab' | 'attach' | 'focus' | 'thread' | 'vscode' | 'pane'
/** What a send answers. `message` is a sentence for the dial, shown in place of the generic one. `queued`: held for its
 *  agent, which the dial takes as sent: by the core for a Harness pane (paneDelivery.ts, #5173), or for a busy agent's
 *  turn to end outside one (outsideHolds.ts, #5177). `late`: as its source says (hosts/types.ts SendResult). */
export type SendOutcome = { ok: true; queued?: true; late?: true } | { ok: false; machine?: string; reason?: string; message?: string }
/** What a Clarify answers: the agent it reached, whose app then comes forward. */
export type ClarifyOutcome = SendOutcome & { agentId?: string }

export type { WindowRoute } from './windowRoute.js'
import type { WindowRoute } from './windowRoute.js'
import { withSelectedPassage, type SelectionCommand, type SelectionResult } from './windowSelection.js'
import type { VisitCommand, VisitResult } from './windowVisit.js'
import type { FormCommand, FormResult } from './windowForm.js'
import { deriveLongRecap, extendShortRecap } from '../lib/deviceRecap.js'
import { answersYesInApp, coreWords, dialForm, saysYesInApp } from './dialCommand.js'
import { maskFullText, maskRecapText } from '../lib/recapMask.js'
import type { TurnStatsFields } from './turnStats.js'
import type { Tier } from '../lib/notifyTier.js'
import type { VoiceEnd } from './dialUsage.js'
import type { DialVoiceFailure } from '../lib/dialUsageContract.js'
import { APP_IDS, appDisplayName, hostDisplayName } from './hosts/hostDetect.js'
import { RING_PLACES } from './hosts/select.js'
import type { AppList, AppPick, SendKind } from './hosts/types.js'
import type { DeviceTell } from './outsideHolds.js'

export interface RouteDecision {
  agentId: string
  confidence: number
  reason: string
}

/** A glass line, named for what turned the glass: `lock sleep` or `unlock wake`, then `tail`. One mapping for the fleet's
 *  counts and a dial's own log. */
export function glassLine(state: 'wake' | 'sleep', tail: string): string {
  return `${state === 'sleep' ? 'lock' : 'unlock'} ${state} · ${tail}`
}

/** What a Pro's held pet asks its agent (#5643), each typed to it as the person's own words go: Status and Needs me. Kept
 *  here, not on the Pro, so the words change without an OTA. */
const ASK_PROMPTS = {
  status: "Status update: list this tab's open tasks, each with who has it, where it stands (done, in review, in progress, blocked) and what is next. A line each, no preamble.",
  needs: 'What needs me right now? List only what waits on me (a decision, an answer, a review, a sign-in, a step on a device), most urgent first, a line each with the one thing you need from me. If nothing does, say so in one line.',
} as const
export type AskKind = keyof typeof ASK_PROMPTS
/** An agent is asked by this dial at most once in this long, so a double tap types its prompt once. */
const ASK_REPEAT_MS = 5_000
/** How long an ask's words are held on their way at most: past every send's own bounds, the longest the Herdr app's 85 s
 *  (hcClient.ts HC_SEND_MS and its read), so only words that never answer meet it, as a login shell's binary lookup can
 *  (tmuxOnPath.ts probe, for Zellij and kitty). Then the ask is answered not done and its agent taken again. */
const ASK_SEND_MAX_MS = 120_000
/** An ask's agentId, in bytes, as a request's id: a longer one is malformed, not an agent, and is answered nothing. The Pro
 *  holds an agent id in 47 B (ID_MAX, devices/harness-pro/firmware/main/cable/cable_types.h): 64 leaves it room and bounds
 *  what is compared with the list. */
const ASK_AGENT_ID_MAX = 64

/** An ask's count line: its kind, none for a frame that names neither, and what came of it. Never its agent. */
export function askLine(ask: AskKind | undefined, outcome: 'sent' | 'refused'): string {
  return `cable: ask${ask ? ` ${ask}` : ''} · ${outcome}`
}

/**
 * Everything the session needs from the rest of the daemon. An interface rather than a direct import so
 * the protocol can be tested against a fake — the alternative is a suite that needs tmux, a microphone
 * and a network to prove that `hello` gets a `welcome`.
 */
export interface CableHost {
  /** The computer at the other end of the cable — its identity, not "the" machine's. */
  localMachine(): { id: string; name: string }
  /** Every machine the owner has, local row included. Never rejects: `source` explains a short list. */
  listMachines(): Promise<{ machines: CableMachine[]; source: CableMachineSource }>
  /** Which one the agent list currently belongs to. */
  selectedMachine(): string
  /**
   * Switch. Resolves to a discriminated result and NEVER throws — a refusal is data here, the same way
   * `firmwareFor()` returning null is. `code` is the daemon's; `message` is shown to a person verbatim,
   * so the dial needs no table for a set it does not own.
   */
  selectMachine(machineId: string): Promise<{ ok: true } | { ok: false; code: string; message: string }>
  /** The machine a pick is still on its way to, or '' when none is. Picking the selected machine then has to replace it. */
  pendingPick?(): string
  /** The window's swarms and which is on screen. Empty with no window, and for a dial on an app's ring (`apps`, a dial
   *  that says `appFilter`): the dial then draws no swarm line. */
  listSwarms(opts?: { apps?: boolean }): { selected: string; swarms: CableSwarm[]; tiles: CableTile[] }
  /** The dial picked a swarm. Relayed to the window, which switches and re-describes its desk. */
  selectSwarm(swarmId: string): void
  appName(): string
  voiceLang(): string
  /** The window's latest selected pane, including selections made before this dial attached. Nothing for a dial on an
   *  app's ring: its words go to the agent on its face. */
  appFocus?(opts?: { apps?: boolean }): { machineId: string; agentId: string } | undefined
  /** The active tab's agents, in tile order — and nothing else. Empty with no window or an empty tab. */
  listAgents(): Promise<CableAgent[]>
  /** Pane rows and workspace identity from the same desktop announcement; with no window, `view: 'machine'` when the
   *  rows are this computer's agents instead. Asked with `apps` (a dial that says `appFilter`), the machine view is the
   *  shown app's ring and `apps` the list the dial picks from, the same for a Harness Pro as for a round dial (#4862).
   *  `withHarness` puts a Harness row first among the tab's apps, counting the window's agents (#5087). `everyApp`: the
   *  rows as for a dial without an app filter, and `apps` what a Pro filters by itself, Tim and all others. */
  listAgentSnapshot?(opts?: { apps?: boolean; withHarness?: boolean; everyApp?: boolean }): Promise<{ agents: CableAgent[]; tab: string; total: number; view?: 'machine'; apps?: AppList }>
  /** The dial picked an app, or a tapped notice turns it to its agent's app (`notice`). `ignored` on a window's tab;
   *  `tabs` when Harness was picked on an app's ring, and the dials hold the window's tab again. */
  pickApp?(app: string, cause?: 'pick' | 'notice'): AppPick
  /** A pick switched the dial to that app's ring, which landed on that agent (undefined for an empty ring): on tmux's or
   *  herdr's page the host brings the app holding its client. */
  pickLanded?(app: string, agentId: string | undefined): void
  /** The page a tap on an agent of the machine view turns the dial to; undefined on a window's tab. */
  appOf?(agentId: string, opts?: { apps?: boolean }): string | undefined
  /** Every agent across the account — the overview's number. The dial gets the count, never the rows. */
  agentTotal(): number
  /** The active tab's id, or '' with no window and for a dial on an app's ring: what lets the dial tell an empty tab from
   *  a shut app. */
  activeSwarm(opts?: { apps?: boolean }): string
  /** Who an agent is, for a card about one the dial does not hold. Undefined for an id never listed. */
  describe(agentId: string): { name: string; engine: string; machine: string } | undefined
  activityText?(agentId: string): Promise<string | null>
  /** `activityText` plus the timer and the assistant's latest paragraph. Preferred when present. */
  activitySnapshot?(agentId: string): Promise<ActivitySnapshot | null>
  /** Every session the library can page through, in the order to show them. Absent: no library. */
  playerLibrary?(opts?: { everyApp?: boolean }): Promise<PlayerSession[]>
  /** Async for an agent outside Harness, whose source answers only once the words are delivered or refused. [tell] is the
   *  dial told later what came of words held for a busy agent. */
  sendTurn(agentId: string, text: string, what?: SendKind, tell?: DeviceTell): void | SendOutcome | Promise<void | SendOutcome>
  /** False when refused or failed, and the dial is told. */
  stopTurn(agentId: string): boolean | Promise<boolean>
  /**
   * The user answered a `question`. `answers` is keyed by the QUESTION keys the daemon itself asked with
   * and travels verbatim, but for half an emoji the dial read as '?', put back — re-deriving it, or keying it by the
   * requestId, is how a rename at either end becomes an answer nobody gave.
   */
  answer(agentId: string, requestId: string, answers: Record<string, string>): boolean | Promise<boolean>
  answerReviewed?(answer: ReviewedAnswer): Promise<AnswerReceipt>
  canSpeakQuestion?(agentId: string): boolean
  /** What the dial may do with an agent of the machine list, as letters of s v f a; undefined (an older host, a
   *  window's tab, an agent it does not list) means everything, as before. */
  capsOf?(agentId: string, opts?: { apps?: boolean }): string | undefined
  /** A sentence of the agent's own app for words no route reaches, said in place of the generic one; undefined keeps
   *  that. Asked at every dictation start, for an agent with `v` too: a sentence then refuses the words. */
  voiceRefusal?(agentId: string, opts?: { apps?: boolean }): string | undefined
  /** Whether a route that sentence denies may still come: a card's send waits for it (replySends.ts), so its press records. */
  routeMayCome?(agentId: string, opts?: { apps?: boolean }): boolean
  /** The app or terminal that agent runs in (`orca`, `ghostty`, …), for the words of a refusal. */
  hostOf?(agentId: string, opts?: { apps?: boolean }): string | undefined
  /** Whether that agent runs in another app or terminal, held in the machine list or heard on this computer: asked
   *  whatever the dial's tab, where hostOf names no app on a window's. */
  runsOutside?(agentId: string): boolean
  /** The dial is on that agent: its finished answer counts as seen. */
  markSeen?(agentId: string, opts?: { apps?: boolean }): void
  /** A rest of the dial on that agent switches its app's pane, or on tmux's or herdr's page brings its app: the session
   *  then times a hand's turn to it. `opts` is the dial's own, as only a dial on an app's ring shows such a page. */
  swipeSwitches?(agentId: string, opts?: { apps?: boolean }): boolean
  /** How a hand's turn to such an agent ended: the dial rested on it for SWIPE_REST_MS, or left it first. */
  swipeEnded?(agentId: string, how: 'rest' | 'superseded', opts?: { apps?: boolean }, tell?: DeviceTell): void
  /** A Pro swiped onto another app's agent: a tap still opening acts no more. */
  supersedeTap?(): void
  /** A hand turned the dial to an agent, whatever its pane or none, as it turned: never the dial's echo of a move the app
   *  asked for, which the focus guard drops first. */
  turned?(): void
  /** What a local follow did to this dial: turned it to the agent, found no tile for it on the ring it walks, or found it
   *  already shown. */
  localFollowed?(cause: FollowCause, outcome: 'moved' | 'no-tile' | 'shown'): void
  /** The agent this dial shows changed: as its ring last drew it and its id, or null for none. `dial` is the session that
   *  says so, which is how a host tells two dials apart. */
  dialShows?(dial: object, agent: DialAgent | null, agentId: string | null): void
  /** How a voice turn ended, once a turn, for the dial's usage counts (docs/plans/2026-11-23-dial-usage-counts-design.md):
   *  sent, failed by code, cancelled, or other (a draft, a form field, a search). A reviewed draft's send is told too,
   *  apart from its recording's `other`. */
  voiceEnded?(end: VoiceEnd): void
  /** This dial's voice message may be open for [forMs] more, 0 once it is not: from its begin until its words reached
   *  their agent, or it ended without them, and while a draft or a spoken answer waits to be sent. An update waits for it
   *  (lib/voiceOpen.ts). `dial` is the session that says so, which is how a host tells two dials apart. */
  voiceOpen?(dial: object, forMs: number): void
  /** The person's words from the dial reached that agent, by a send that answered ok or by the window's route: they are
   *  the person's prompt to it, which closes its other notice card. Never for a question's answer, a form, a search or a
   *  draft's edit. Told after the words' voiceEnded and before the dial is told of them: one that says `needs` is sent its
   *  rows without that card first. */
  spoke?(agentId: string): void
  /** The card a voice answers, pinned as the voice begins: whom its words go to, and that agent's name. Else the sentence
   *  that refuses it. */
  replyPin?(id: string, agentId: string): { ok: true; pin: ReplyPin; name: string } | { ok: false; message: string }
  /** Sends the words that answer a pinned card. Ok once they reached its agent, the card gone by then. */
  sendReply?(pin: ReplyPin, words: string, tell?: DeviceTell): Promise<SendOutcome>
  /** Clarify, pressed on that card: its agent is asked to say it again. Ok once that reached it, the card gone by then. */
  clarify?(id: string, tell?: DeviceTell): Promise<ClarifyOutcome>
  /** Brings that agent's app forward and nothing else: no tap, no count, and no dial moves. False when it did not come,
   *  `superseded` when a later open replaced it before it acted. */
  bringAgent?(agentId: string): Promise<boolean | 'superseded'>
  focus(agentId: string): void
  /**
   * "Put this one in front of me" — a NOTIFICATION was tapped.
   *
   * A different verb from [focus], and the difference is the whole point: focus
   * says where the eye is and the window moves a tile to match, while this asks
   * for a tile of its own. A turn that just finished is a new thing to look at,
   * not a replacement for whatever the person was already watching.
   *
   * `reason` is why the dial sent it: absent for a person's tap; `'question'` when a question screen
   * came up on its own — the window then only brings the agent forward if it is already on screen,
   * because a reconnect re-shows every unanswered question and each used to open a tab. `rowId` is the Needs you
   * row the person tapped. `swipe`: a Pro's sideways swipe to that agent, which opens a Harness agent as a tap does but
   * is counted as no tap, and with no window starts no Desktop, and opens another app's not at all (the session rests
   * on it, as on the round dial's focus); never with a reason or a row.
   */
  openAgent(agentId: string, reason?: OpenReason, rowId?: string, swipe?: boolean, clears?: boolean): void | Promise<void | 'superseded' | { ok: false; line: ToastLine }>
  readNotification?(agentId: string, readToken: string): void
  /** The dial asked for a fork of this agent — a second one with its history, opened in the window. */
  forkAgent(agentId: string): Promise<{ ok: true; agentId: string } | { ok: false; error: string; detail?: string }>
  /**
   * Does this daemon's own agent list hold that id?
   *
   * Only for saying so. A `focus` for an agent the dial has no tile for lands on nothing, and from the
   * outside that is indistinguishable from the dial ignoring the window — which is exactly the report
   * that took a morning to explain. Optional, so a host that cannot answer simply says nothing.
   */
  knows?(agentId: string): boolean
  /** A finger moving on the dial's glass, on its way to whatever window is open on this computer. */
  scrolled(phase: 'down' | 'move' | 'up', dy: number, velocity: number): void
  /** The dial changed an agent's model and effort: how it ended, so a refusal is said on it. */
  updateAgent(agentId: string, model?: string, effort?: string): Promise<RuntimeChange>
  /** PCM is 16-bit mono at `sampleRate`; the daemon owns the credential this needs. `signal` aborts the upload of a
   *  recording that ended without its words being wanted; a host may ignore it. `options.fallback` asks the backend for
   *  its fallback transcriber, and the answer says whether one exists for this language (#5574). */
  transcribe(pcm: Buffer, sampleRate: number, lang: string, signal?: AbortSignal, options?: TranscribeOptions): Promise<Transcription>
  /** Where a dial's Talk turn or a card's Reply streams as it is spoken (#5666, #5916), with the sign-in it carries;
   *  undefined, or absent, and the turn goes in segments, as today. */
  voiceStreamDial?(lang: string, sampleRate: number): VoiceStreamDial | undefined
  /** The words a note is likely to hold, for whoever makes it out: to Chief, to an agent, or with none to whomever the words
   *  turn out to be for. */
  voiceTerms?(to?: string): string[]
  /** Which agent the words belong to. Scored locally first; only a genuine tie should cost a network call. */
  route(transcript: string, agents: CableAgent[]): Promise<RouteDecision>
  /**
   * Offer the words to the desktop window FIRST, and let its palette decide.
   *
   * The window's ⌘B router is the one that gets looked after — fifteen candidates in rail order, recaps
   * cut to sixty characters, a twenty-second budget, and a picker when it is not sure. [route] is the
   * same idea a version behind, so this is asked first and that is the fallback rather than the default.
   *
   * Optional: a host with no window to ask simply omits it, and voice behaves exactly as it always has.
   */
  routeInWindow?(text: string, cmd?: string): Promise<WindowRoute>
  selectPassage?(command: SelectionCommand): Promise<SelectionResult>
  visit?(command: VisitCommand): Promise<VisitResult>
  form?(command: FormCommand): Promise<FormResult>
  /** The runtime model/effort catalog for one agent, as opaque profile ids the dial groups and shows. */
  listModels(agentId: string): Promise<string[]>
  /** One agent's last turn summaries, newest first — what a reattached dial needs to redraw its tiles. */
  recentSummaries(agentId: string): Promise<Array<{ recap: string; text: string; fullText?: string }>>
  /** What the window still has unread, newest first — replayed to a dial that has just attached. With `needs` (a dial
   *  that says it), without the cards and the waits, which are its Needs you rows. */
  listUnread(opts?: { needs?: boolean }): UnreadNotification[]
  /** The agents whose last turn failed and that the person has not opened since, newest first, with the words it failed
   *  in. A round dial's drawer marks or adds their rows. Absent: none. */
  failedRows?(opts?: { needs?: boolean }): Array<{ agentId: string; text: string }>
  /** The Needs you rows, oldest first, read for a dial that says `needs` alone. Absent: no dial is sent any. */
  needRows?(): NeedRow[]
  /** Which Harness pane request rang on which dial, kept over a restart of the devices (dial-rang.json, #6157). Absent:
   *  nothing is kept, and a restart rings again. */
  readonly rang?: DialRang
  /** The person cleared that row from a dial (docs/plans/2026-12-11-pro-needs-ignore-design.md): a card goes as
   *  `ignored`, and a wait or a pane question is hidden from every dial until its prompt is over. Nothing reaches its
   *  agent. True when this press cleared it, false when it was gone or cleared already. Absent: no dial is offered it. */
  needsIgnore?(id: string, kind: NeedRow['kind']): boolean
  /** Send on Claude Code's usage-limit menu's row, a pane row of act `m`, with that choice (#5326): upgrade sends nothing,
   *  stop and wait answer the menu in its pane, once. True when the pick was taken. Taken only from a dial that says
   *  `needsPick: 'v1'`. Absent: no dial is shown the menu's row. */
  needsPick?(id: string, key: MenuKey): boolean
  /** This computer's offset from UTC in minutes east, and whether it writes 24-hour time, read for a dial that says
   *  `clock` alone. Absent: no dial is sent one. */
  localClock?(): { offsetMin: number; h24: boolean }
  /** What a Pro or a Max is given time for after each frame of a list, as its USB takes no burst (#4851). Absent: none. */
  readonly listBreath?: { ms: number; bytesPerMs: number }
  /** Chief on this computer (devices/harness-pro/docs/chief.md), for a Pro that says `chief: v5`. Absent: it says nothing of
   *  Chief to any board. */
  readonly chief?: ChiefDesk
  /**
   * The custom pets kept on this computer, or null when there is no store (a host that never heard of pets).
   * Read by the session itself on every sync, so a mapping changed while a dial is attached is the one it sees.
   */
  pets?(): PetStore | null
  /**
   * The image to offer a dial running `runningVersion`, or null for "nothing to do" — which covers a
   * dial that is current, a dev build that must not be touched, and an unreachable manifest. `keepalive`
   * says the same dial on the same image greeted again, so a recent manifest read may answer it.
   */
  firmwareFor?(runningVersion: string, key: string, keepalive?: boolean): Promise<{ version: string; image: Buffer; sha256: string } | null>
  /**
   * A dial greeted us, or the port went away.
   *
   * The daemon holds its cloud lane ON THE DIAL'S BEHALF — nothing else in this process uses it. So with
   * no dial there is nobody to hold it for, and holding it anyway leaves the account showing a device
   * that is attached to a machine while sitting unplugged in a drawer.
   *
   * What it returns ends once the reads the attach started have landed: the greeting's push waits for it, at most
   * ATTACH_READS_MS.
   */
  onDialAttached?(): void | Promise<void>
  onDialGone?(): void
  /** The last glass state sent to the dials (the fleet's): `sleep` after a lock, `wake` after an unlock. Absent: none. */
  glassState?(): 'wake' | 'sleep' | undefined
  /** This dial was sent the last glass state as its session started: counted by the fleet with no dial's id. */
  glassReplayed?(state: 'wake' | 'sleep'): void
  /** A Pro's ask was typed to its agent or refused (a refused one told a second at most): counted by the fleet with no
   *  dial's id (askLine). */
  asked?(ask: AskKind | undefined, outcome: 'sent' | 'refused'): void
  /**
   * The port this session opened turned out not to be a Harness dial: it talked in something else, or
   * never said anything at all. Told once, so whoever owns discovery can stop offering the port — a
   * second ESP32 board on the desk is somebody's work in progress, not ours to keep probing.
   * Never called for a device that has been a dial.
   */
  onForeignPort?(path: string, why: string): void
  /** The board on this port was a Harness Pro when it last greeted, so it may be spoken to before it does. */
  isKnownPro?(): boolean
  /**
   * Something this session does threw, or the far end is flooding the port with what no dial sends. Told
   * every time, so whoever owns the session can drop this dial alone, and look at its port again later,
   * rather than let one device's fault reach every other one in the process. A dial is hardware speaking
   * whatever its firmware says: a fault here is expected to happen, and to be this dial's alone.
   */
  onFault?(error: unknown, hostile?: boolean): void
  /**
   * The dial as a window would draw it: there or not, on which firmware, and whether an update is
   * going over the cable right now. Fired on every change and never on a keepalive — the window
   * shows this in its rail, and a rail that redraws four times a minute to say "still here" is a rail
   * nobody can afford. What is NOT here: anything a hand did (that is `focused`/`opened`/`scrolled`).
   */
  onDialStatus?(status: DialStatus): void
  /** What a line of the dial's log says of its start, for the counts: never the line. */
  onDialHeard?(heard: DialHeard): void
  /** The computer slept between these two wall-clock times, or this process stood still as long. */
  onSlept?(from: number, to: number): void
  log(line: string): void
}

/**
 * The settings a device owns and an app may change, exactly as they cross the cable.
 *
 * Named booleans rather than the firmware's NVS bitmask: those bit positions are the device's private
 * arrangement, and an app that knew them would have to ship in step with a header it cannot see.
 *
 * `round` is not a preference — it is the face. A square device has no curved title, so the app HIDES
 * that row rather than greying out a control for a setting that does not exist there.
 */
export interface DeviceSettings {
  brightness: number
  character: number
  /** The glass, in pixels across. Informational: a support line reads it, nobody chooses it. */
  face: number
  muted: boolean
  quiet: boolean
  straightTitle: boolean
  focusFace: boolean
  scrollReversed: boolean
  round: boolean
  /** Harness Pro only: which interface the screen shows. Absent from round dials and older Pro firmware. */
  uiSkin?: 'classic' | 'console'
  voiceLang: string
  /** Presence advertises companion.set support. Omitted by older firmware. */
  followCompanion?: boolean
  /** Active transient companion; null means the saved device skin is showing. */
  companion?: string | null
  companionProtocol?: number
  companionDetails?: CompanionIdentity | null
}

/** The fields a `settings.set` may name. Absent means unchanged — see handle_settings_set on the device. */
export type DeviceSettingsPatch = Partial<Omit<DeviceSettings, 'round' | 'face' | 'companion' | 'companionProtocol' | 'companionDetails'>>

/** What a window needs to draw the device row. `updating` names the version on its way over. */
export interface DialStatus {
  attached: boolean
  /**
   * Which device this is, when there is more than one. The fleet's key — the USB serial, or the port
   * path when the descriptor has none. Absent from a session running without a fleet around it.
   */
  id?: string
  /** The device's own address, from `hello.mac`. Survives being moved to another port; `id` may not. */
  mac?: string
  /**
   * What the device holds, as IT last reported — never what this computer last sent. Absent until the
   * first greeting, and from a firmware that does not carry settings at all (the LVGL build).
   */
  settings?: DeviceSettings
  fw?: string
  /** Which of the two dials this is — `cst9217+axp2101`, `cst816s`, … — as the firmware detected itself
   *  at boot (device: board.h). Absent from a firmware that predates the field. Informational. */
  hw?: string
  /** `hello.board`: `pro` or `max`, the ESP32-P4 boards; absent for a round dial. */
  board?: string
  updating?: string
  /** Something the person has to do about this device, in words shown as they are (cableFleet.ts: a silent Harness Pro or Max). */
  problem?: string
  /**
   * Every device on this computer, when a fleet is reporting. Present only on the primary status, and
   * the primary is one of these rows — the flat fields above repeat it so a window that predates this
   * still draws something true.
   *
   * It exists because one desk can hold two devices and the settings pane has to name which one it is
   * changing. Before this the fleet picked a row and threw the rest away, and the app drew one robot
   * however many were plugged in.
   */
  devices?: DialStatus[]
}

interface Message {
  t: string
  [key: string]: unknown
}

/**
 * The part of a port this layer uses. An interface rather than the class, so the protocol can be driven
 * by a loopback in tests — proving that `hello` gets a `welcome` should not require a dial on the desk.
 */
export interface CablePort {
  readonly path: string
  readonly isOpen: boolean
  write(bytes: Uint8Array): Promise<void>
  close(why?: string): Promise<void>
}

/** Open the dial's port, or null when it is not there. Both are ordinary answers. */
export type PortOpener = (
  onData: (chunk: Buffer) => void,
  onClosed: (why: string) => void,
) => Promise<CablePort | null>

/** The real one: find the tty by USB id, open it raw. */
export const openDialPort: PortOpener = async (onData, onClosed) => {
  const port = await findDialPort()
  if (!port) return null
  return SerialLink.open(port.path, onData, onClosed)
}

/**
 * Read a device's reported settings, or undefined.
 *
 * Every field must be there and be the right type. A partial object is refused whole rather than
 * filled with defaults: a default is a value this computer invented, and the pane would then show a
 * setting the device does not have — the exact failure `settings.state` exists to prevent.
 */
/** The optional settings a firmware may lack; a patch naming one the device did not report would be ignored by it. */
type ReportedKey = 'uiSkin'
const REPORTED_KEYS: readonly ReportedKey[] = ['uiSkin']
/** Which of those keys the device's settings carry at all. */
const reportedKeys = (value: unknown): ReportedKey[] =>
  typeof value === 'object' && value !== null ? REPORTED_KEYS.filter(key => key in value) : []

function readSettings(value: unknown): DeviceSettings | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const flags = ['muted', 'quiet', 'straightTitle', 'focusFace', 'scrollReversed', 'round'] as const
  for (const key of flags) if (typeof raw[key] !== 'boolean') return undefined
  if (typeof raw.brightness !== 'number' || !Number.isFinite(raw.brightness)) return undefined
  if (typeof raw.character !== 'number' || !Number.isFinite(raw.character)) return undefined
  if (typeof raw.face !== 'number' || !Number.isFinite(raw.face)) return undefined
  if (typeof raw.voiceLang !== 'string') return undefined
  return {
    brightness: Math.max(0, Math.min(100, Math.round(raw.brightness))),
    character: Math.round(raw.character),
    face: Math.round(raw.face),
    muted: raw.muted as boolean,
    quiet: raw.quiet as boolean,
    straightTitle: raw.straightTitle as boolean,
    focusFace: raw.focusFace as boolean,
    scrollReversed: raw.scrollReversed as boolean,
    round: raw.round as boolean,
    voiceLang: raw.voiceLang,
    ...(raw.uiSkin === 'classic' || raw.uiSkin === 'console' ? { uiSkin: raw.uiSkin as 'classic' | 'console' } : {}),
    ...(raw.companionProtocol === 2 ? {companionProtocol:2, companionDetails:readCompanionIdentity(raw.companionDetails)} : {}),
    ...(typeof raw.followCompanion === 'boolean' &&
        (raw.companion === null || typeof raw.companion === 'string')
      ? { followCompanion: raw.followCompanion, companion: raw.companion as string | null } : {}),
  }
}

/** A pet transfer with no pet.accept / pet.progress for this long is abandoned for the rest of the link. */
const PET_STALL_MS = 10_000
/** A firmware transfer whose acked byte count has not advanced for this long is over (the dial aborts at 10 s itself). */
const FW_STALL_MS = 30_000
/** A Pro that has accepted an image draws that first, and lost its port with the first of the image in the middle of it (usj.reset, #4851). */
const FW_DRAWS_MS = 300
/** Chief waits this long at most to hear whether a Pro that greets anew gets an image: a server may never say. */
const IMAGE_KNOWN_MS = 5_000
/** After an image that failed or was refused, a Pro with Chief is offered none for so long: Chief has waited behind it. */
const IMAGE_AGAIN_MS = 60_000
/** A Pro starts again within this of an image that was installed. */
const RESTART_MS = 10_000
/** How long a pet.done outranks a greeting that does not list the pack (see petDoneAt). */
const PET_DONE_TRUST_MS = 3_000
/** A dial that refused a pack for memory right after we dropped another is given the room a moment to free. */
const PET_RETRY_MS = 1500
/** Refusals that say nothing about the pack itself, so a later hello or a changed mapping may try again. */
const PET_TRANSIENT = new Set(['timeout', 'unreadable', 'memory', 'busy'])

/** Voice capture in flight: how many PCM bytes arrived, plus what `voice.begin` said about them. The audio itself goes to
 *  `voiceSegments`. */
type VoiceTurn = { agentId?: string; cmd?: string; lang: string; /** The dial named its language itself. */ langSaid: boolean; rate: number; bytes: number;
  selectionId?: string; selection?: Promise<SelectionResult>;
  carry?: CarryRead;
  reply?: { pin: ReplyPin; name: string };
  question?: { pin?: QuestionSpeech };
  draft?: { pin?: DraftPin };
  search?: { command?: SelectionCommand; pin: Promise<SelectionResult> };
  form?: { command?: FormCommand; pin: Promise<FormResult> };
  /** To Chief: its words go to Chief's process alone, never to an agent, the router, a window or a count. */
  chief?: true; /** Or a note on LIVE for this agent: through Chief's process as well. */ line?: string; /** And the talk it was begun in. */ talk?: object | null;
  /** The pause that they are in: who told of it, the Pro, or this computer as no word came for a while, and from where on nobody should speak in it. */
  pause?: { by: 'pause' | 'over'; fromMs: number }
  /** How far the transcriber had listened as it made out the last word of it so far. */
  wordMs?: number }

/** Words for a draft, a question, a field, a search or Chief: use of the dial, not voice to an agent's turn (its usage counts). */
/** The rate at which a Pro records what is said to Chief. */
const CHIEF_RATE = 16_000

/** A note to Chief from its end until Chief has its words. [before]: the one said before it, whose words go first. [known]: what
 *  Chief has of it already (chiefPro.ts `ended`). [isLate]: the microphone opened before its words were known. */
interface ChiefNote { uploadId: string; /** The talk it was recorded in, or what the devices know of it as a note for an agent. */ talk: object | null; /** The agent it is for. */ to?: string; over: Promise<void>; before?: ChiefNote; known?: string; isDropped?: true; isLate?: true }

const otherVoice = (turn: VoiceTurn) => !!(turn.draft || turn.question || turn.form || turn.search || turn.chief)

/** What a sent voice's counts keep of its recording, 16-bit mono: how long it was, and the language its dial named. */
const heardOf = (turn: VoiceTurn): { seconds: number; lang?: string } =>
  ({ seconds: turn.bytes / (turn.rate * 2), ...(turn.langSaid && { lang: turn.lang }) })

/** What a send's answer says of how long its words' turn may take to start. */
const lateOf = (sent: void | SendOutcome): { late?: true } => sent?.ok && sent.late ? { late: true } : {}

/** Numbers each session, for a key of its own that its port and greeting cannot change. */
let sessions = 0

/** The bursts of writes since the last `tx at alive` line (or the port's open): how many, the largest's bytes, the
 *  current one's bytes, and when the last write ended. */
const NO_BURSTS = { bursts: 0, largest: 0, burst: 0, wroteAt: -Infinity }

export class CableSession {
  private link: CablePort | null = null
  /** The write last asked of the port, while it is under way: the port takes them in order, so its end is all of theirs. */
  private writing: Promise<void> | null = null
  private decoder = new CableDecoder()
  /** This port's traffic since it opened, logged once a minute and when it closes (see logLink). */
  private traffic = { at: 0, tx: 0, txFrames: 0, rx: 0, rxFrames: 0, corrupt: 0, discarded: 0, run: 0, noise: 0, ...NO_BURSTS }
  /** When the last `tx at alive` line was written (see logTxAtAlive). */
  private txAtAliveAt = -Infinity
  /** The device's own lines among the bytes the decoder steps over, for its log (#5469); made at the first byte, as
   *  the dial's log names its cap. */
  private plainText: DialPlainText | null = null
  private get plain(): DialPlainText { return this.plainText ??= new DialPlainText(this.dialLog.dir) }
  private timer: NodeJS.Timeout | null = null
  private greetedMac: string | null = null
  /** The requests a ringing frame was written whole for, waiting for the dial's pong to the ping sent after it (#6157):
   *  a hello or a closed link in between says the dial lost it (a reboot, a pulled cable), and it is not kept. */
  private ringsHeard: string[] = []
  /** The Needs you row ids (questionRowId) of the requests dial-rang.json kept as told on this dial: each is told to
   *  NeedsDial as rung and left at the next frame, so it neither rings nor takes the screen (#6157). Emptied at each
   *  greeting and when the link closes. */
  private rangRows = new Set<string>()
  /** The link has said that a question waits for its first greeting: the core asks every open one again as the devices
   *  start, and a line each would say the same thing many times. */
  private heldSaid = false
  /** This session has spoken with a real dial at least once. Never reset: a port that has been a dial
   *  can go quiet (a hung firmware, a reboot) without ever becoming somebody else's. */
  private everGreeted = false
  /** The board this device says it is (`hello.hw`). Decides which firmware it may be offered. */
  private greetedHw: string | undefined
  /** `hello.board`: `pro` or `max`, the ESP32-P4 boards; absent for a round dial (and the old Player-1 Pro build). */
  private greetedBoard: string | undefined
  private greetedOta: string | undefined
  /** What the device last SAID its settings are. Never what this computer last asked for. */
  private greetedSettings: DeviceSettings | undefined
  private greetedFw: string | null = null
  private lastRx = 0
  private stopped = false
  /** A bad scroll report was logged in this stroke: a stream of them logs one line, not one each. */
  private scrollBadLogged = false

  /** What the dial was last told the agent list is. Empty = it has been told nothing. */
  private lastAgentsKey = ''
  /** Each agent of the last `agents.begin`..`agents.end` push: the ring the dial holds, which restores follow and the
   *  shown agent is read from. */
  private lastRing: Array<Pick<CableAgent, 'id' | 'name' | 'host'>> = []
  /** When a split's step 1 went down the cable, by performance.now(): its step 2 is held from then (holdsStep2). Null
   *  when no list can wait on it: the dial is known to hold no tile, or a voice opened after the hold ended. */
  private splitAt: number | null = null
  /** What the dial was last told the app list is: the shown app and each app's counts. Empty = none. */
  private lastAppsKey = ''
  /** When the agent list last went down the cable, by performance.now(): the machine list's pacing, which a wall clock set
   *  back would hold for as long. Never, at first. */
  private agentsPushedAt = -Infinity
  // What the hello NAMED. Each switches on only its own fields; a hello that names none gets the frames it
  // always got. A positive string match, per session (see hello).
  /** `swarms: 'members-v1'`: `agentIds` and `members` on the swarms items, and the window's swarms while the view is an
   *  app's ring (syncSwarmsNow). The Harness Pro and Max alone say it: its `agent.open` is its move, and its ring goes whole. */
  private swarmMembers = false
  /** `recap: 'long-v1'`: `full` on a summary. */
  private longRecap = false
  /** `activity: 'steps-v1'`: `action`, `elapsedSeconds` and `step` on turn.activity. */
  private stepsActivity = false
  /** `stats: 'turn-v1'`: the `turn.stats` frame before turn.done. */
  private statsTurn = false
  /** `player: 'library-v1'`: the paged `player.library`. */
  private playerCapable = false
  /** `appFilter: 'v1'` (the round dial, spec 2026-11-14-dial-app-filter): with no window, or a window and the app in
   *  front, it holds one app's ring, is sent `apps` and picks with `app.pick`. Any other device gets the single ring. */
  private appFilter = false
  /** `appFilter: 'all'` (the Harness Pro, live-talk.md): it holds every agent of every app, by its library, and filters
   *  them itself. Nothing it does turns the app the other dials show. */
  private everyApp = false
  /** `questionTier: 'v1'` (the round dial): it files a `question` sent with `tier: 'list'` as a silent row. A question it
   *  was told and no longer holds goes back on it that way, since a ring at every change of the window's list was a beep
   *  for nothing new (2026-11-18); a round dial that does not say it would beep, so it is sent nothing (giveQuestion). */
  private questionTier = false
  /** `questionLong: 'v1'` (the round dial, #6066): it keeps 1,000 bytes of a question's words and scrolls them, its
   *  answers after their end, so a command's card reaches it whole up to there (dialForm). Any other dial's is cut at
   *  the 255 bytes its screen keeps, and says yes in the app past them (#6063). */
  private questionLong = false
  /** `appCards: 'v1'` (the Harness Pro, docs/plans/2026-11-20-pro-app-data-daemon-design.md): `working` on each `apps`
   *  row, and a change of it alone pushes `apps`. Any other device gets today's `apps` frame byte for byte. */
  private appCards = false
  /** `needs: 'v1'` (the round dial, docs/plans/2026-11-30-notice-reply-design.md): it holds every card, wait and pane
   *  question as a row with a ring and a screen of its own, so it is neither asked a card or a wait nor sent one as a
   *  drawer row (isRow). Off with a host that has no rows: the dial then draws what it always did. */
  private needs = false
  /** `needsPick: 'v1'` beside `needs` (#5326): the dial picks a row of Claude Code's usage-limit menu and sends it
   *  (`needs.pick`), so it is shown the menu's row in place of the quota row it stands for. A dial that does not say it,
   *  today's Pro and Max among them, keeps the quota row as it was, and its `needs.pick` is refused. */
  private picks = false
  /** `needsAge: 'v1'` beside `needs` (#5735): the dial draws a row's age past a day, so it is told each row's own, up to 99
   *  days. A dial that does not say it, the round dial and an older Pro among them, is told a day at most, as before. */
  private ages = false
  /** `needsRows: 'v1'` beside `needs` (#5826): the dial keeps twenty rows and takes a list in several frames. A dial that
   *  does not say it is told eight, in one. */
  private rows20 = false
  /** The last list sent in several frames, by which the dial tells its frames from another's. */
  private needsList = 0
  private readonly needsDial = new NeedsDial()
  /** Each agent whose last turn's end this dial was told as news (turn.error, or a summary not silent), and whether it
   *  rang it, until its next turn starts: a quota stop's row told after it takes its place (quotaReplaced, #5343). The Max
   *  chimes no turn's end (max_feed.c). One an agent, the oldest out past ENDS_KEPT. */
  private readonly endsTold = new Map<string, boolean>()
  /** When the `needs.text` asks not dropped were taken, by performance.now(), oldest first: the last four. */
  private readonly needsTextAsks: number[] = []
  /** The same for the `needs.ignore` presses. */
  private readonly needsIgnoreAsks: number[] = []
  /** The same for the `needs.pick` presses (#5326). */
  private readonly needsPickAsks: number[] = []
  /** The same for a Pro's `ask` (#5643). */
  private readonly asks: number[] = []
  /** The answer owed to the `needs.ignore` presses refused as too fast: the dial's rows, once, as their second ends. */
  private ignoresOwed: ReturnType<typeof setTimeout> | undefined
  /** When each log line of those asks, and each of a Pro's refused ask count lines, was last written, by performance.now():
   *  a dial that loops writes a line a second. Their words are fixed, so it holds a few lines at most. */
  private readonly asksLogged = new Map<string, number>()
  /** Each press of Clarify's answer and the agent it reached, by its request, oldest first: one sent again gets the answer
   *  and presses nothing. Kept past the port, as an answer lost with it is why a dial would ask again. */
  private readonly clarifies = new Map<string, Promise<{ frame: Message; agentId?: string }>>()
  /** When the host was last asked for one, by performance.now(). Never, at first. */
  private clarifiedAt = -Infinity
  /** This dial, told by its toast what came of its words held for a busy agent outside a pane, keyed by a number of its own
   *  for its share of them (outsideHolds.ts). Awaited by no one: a toast that fails is said, never an unhandled rejection. */
  private readonly tell: DeviceTell = {
    device: `dial-${++sessions}`,
    say: (line) => { void this.toast(line).catch((error) => this.log(`cable: toast → failed · ${errorKind(error)}`)) },
  }
  private playerOffset = 0
  private playerRequest = 0
  private playerLibraryKey = ''
  private playerLibraryAt = 0
  private swarmsTrimmedKey = ''
  /** `hello.board` is a P4 board: every JSON frame to it carries a `seq` (a USB loss on its path is silent, and a hole in
   *  the count is how it notices). Per session: each welcome restarts it at 0. A round dial's frames stay as they were,
   *  but for one that shows Chief (roundChief). */
  private seqOn = false
  /** A round dial whose hello says `chief: 'v5'`, on a computer that has Chief: it is told all a Pro is (see hello). */
  private roundChief = false
  /** What this Pro's port gives is too little for a voice. */
  private isMute = false
  private seq = 0
  /** `hello.clock` is `v1` (every dial's; not a round dial's of #6330 up to #6433): it is sent the computer's time at the greeting, every CLOCK_EVERY_MS, and when the
   *  offset changes. When it was last sent, by Date.now(), and the offset it carried. */
  private clockOn = false
  private clockAt = -Infinity
  private clockOffset = 0
  /** `hello.wake` is `v1` (a Pro and, since #6433, a round dial; the Max ignores it, #5553): it is sent a bare `wake` when the computer
   *  unlocks, and wakes if it sleeps. */
  private wakeOn = false
  /** `hello.glass` is `v1` with `hello.wake` `v1` (#5553): its glass turns off only when the computer locks, so it is sent a
   *  bare `sleep` then. A Pro without both keeps its own idle sleep and is sent nothing. */
  private glassOn = false
  /** This port's welcome named `ask` (#5643): its Pro's asks are taken from then on. */
  private asksOn = false
  /** `chief: v5` from a Pro, on a host that has Chief (chiefPro.ts). */
  private chief?: ChiefPro
  /** The last note to Chief that is over and still being made out. What they record next does not end it: a "yes" was lost so. */
  private chiefNote?: ChiefNote
  /** Notes to an agent that are over and not answered yet: the Pro has one on its glass until then, and says nothing of Chief's. */
  private agentNotes = 0
  /** When each agent was last asked, by performance.now(), within ASK_REPEAT_MS, and Infinity while its words are on their
   *  way: a repeat is dropped. */
  private readonly askedAt = new Map<string, number>()
  private resyncAt = 0
  /** The frames sent with a seq, the last SENT_KEPT of them: a resync naming a lost range gets those again, and restores
   *  those agents' history (resync). Restarted with `seq`. */
  private readonly sentSeqs = new Map<number, Message>()
  /** From a dial's greeting to its push's walk of the open questions: a question asked meanwhile waits for that walk,
   *  which asks it after the drawer that would clear it. A dial that greets again inside the attach wait leaves the walk
   *  to the last greeting's push (#5257). */
  private greeting = false
  /** The last hello was a keepalive. A Pro that rebooted with its port open greets so, and its ask for the list that
   *  follows is what sends the time; after a new greeting, the greeting has sent them. */
  private keptAlive = false
  /** From a greeting anew to the start of its push: what a dial asks for meanwhile is that push's to send. A Pro that said
   *  its boot hello twice greeted the second time as a keepalive, and the first welcome's asks, after it, sent machines
   *  three times and swarms, the library and the drawer twice (#5236). */
  private greetWaits = false
  /** This session's machines.list sent the machines: the agents.list behind it leaves them out of its push (#5236). Not
   *  when its send failed: that push sends them. */
  private machinesAnswered = false
  /** The greetings waiting for the reads their attach started (awaitAttachReads): while any does, no list goes, as the
   *  last one's own push follows. A tick's list inside that wait lacked their rows and, with the agent the dial was on
   *  before a replug not in it, landed the first agent over that record. A count, not a flag: a dial back on new firmware
   *  greets again inside the first wait, and that wait's end let the first greeting's list go before the new reads. */
  private attachReading = 0
  /** The one rule for that wait: no list, drawer or clock goes, as the greeting's push sends each whole after it. A tick
   *  or a host's sync inside it sent the machines, swarms, library and drawer, and the push sent each again
   *  (#5238). Checked as a send starts and again after any read it awaits: one under way as a dial greets anew on its
   *  port ends inside the wait. */
  /** Or a talk with Chief is on, which has the cable to itself (#4851): [must], a list that has to go, does once it is over, as
   *  things are then, and the tick sends any other that changed. */
  private listsWait(must?: ListKind | false): boolean {
    const talks = this.chief?.hasCable === true
    if (talks && must) this.listsOwed.add(must)
    return talks || this.attachReading > 0
  }
  private readonly listsOwed = new Set<ListKind>()

  /** For the greeting's log line: which capabilities this hello named, or nothing. */
  private capabilitiesNamed(): string {
    const named = [this.swarmMembers && 'swarms', this.longRecap && 'recap', this.stepsActivity && 'activity', this.statsTurn && 'stats', this.playerCapable && 'player', this.appFilter && 'appFilter', this.questionTier && 'questionTier', this.questionLong && 'questionLong', this.appCards && 'appCards', this.needs && 'needs', this.clockOn && 'clock', this.wakeOn && 'wake', this.glassOn && 'glass', this.chief && 'chief']
      .filter(Boolean)
    return named.length ? ` caps ${named.join(',')}` : ''
  }

  private resetCapabilities(): void {
    this.swarmMembers = this.longRecap = this.stepsActivity = this.statsTurn = this.playerCapable = this.appFilter = this.everyApp = false
    this.questionTier = this.questionLong = this.appCards = this.needs = this.picks = this.ages = this.rows20 = this.clockOn = this.wakeOn = this.glassOn = false
    this.asksOn = this.roundChief = this.isMute = false
    this.endChief()
    this.clockAt = -Infinity
    this.seqOn = false
    this.seq = 0
    this.sentSeqs.clear()
    this.resyncAt = 0
    this.playerOffset = this.playerRequest = 0
    this.playerLibraryKey = ''
    this.playerLibraryAt = 0
  }
  /** Bytes and frames seen since this port opened — the evidence for the foreign-dial verdict. */
  private bytesSinceOpen = 0
  private framesSinceOpen = 0
  /** The first HEAD_BYTES of them: what a port let go as no dial is logged by (#5905). */
  private readonly head = Buffer.alloc(HEAD_BYTES)
  private headBytes = 0
  /** Ports written off as another product's, and when it becomes worth looking again. */
  private foreignPort: string | null = null
  private foreignRetryAt = 0
  /** Which images have already been written to which dial, and when. Survives the port, unlike `offered`. */
  private readonly written = new Set<string>()
  private readonly writeLog = new Map<string, number[]>()
  /**
   * THE agent both screens are meant to be on. One memory, written by whichever side moved last.
   *
   * There were two — where the dial was, and what the window last said — and they drifted apart in the
   * one case that matters most: when the WINDOW follows the DIAL, `followApp` returns early (the dial is
   * already there), so the window's memory was never updated and kept an older agent. Anything that then
   * re-asserted "where the window is" sent that stale agent, the dial jumped back to it, and the window's
   * next report pulled it forward again. Measured on the real dial as a tile going 3 → 4 → 3 → 4.
   *
   * A single field cannot disagree with itself. Both sides write it on a real move, the last write wins,
   * and it is the only thing the daemon ever re-asserts.
   */
  private get desiredFocus(): string { return this.focusRecord }
  /** Every write of the record comes through here, so none can move the dial without the host hearing what it shows. */
  private set desiredFocus(agentId: string) {
    this.focusRecord = agentId
    this.reportShown()
  }
  private focusRecord = ''
  /** The record, for the fleet to hand to this dial's next session: a replug is a new session (cableFleet.ts keepFocus). */
  focusRecorded(): string { return this.focusRecord }
  /**
   * This dial's record from its last session, before start(). The record only: the first push re-asserts it when the ring
   * names its agent, and lands the first agent as before when it does not. With no ring yet the host hears nothing.
   */
  recordFocus(agentId: string): void { this.desiredFocus = agentId }
  /** What this session last told the host its dial shows. */
  private shown: DialAgent | null = null
  private shownId: string | null = null
  /**
   * The record's agent as the ring last sent draws it, or none: the record alone outlives an unplug, can name an agent
   * on another tab, and is not cleared when its agent leaves. Told to the host only when it changed.
   */
  private reportShown(): void {
    const entry = this.lastRing.find((a) => a.id === this.focusRecord)
    // A host is outside text: only the table's own ids name an app, never a key every object has (`constructor`).
    const shown = entry
      ? { name: entry.name, app: entry.host !== undefined && APP_IDS.includes(entry.host) ? appDisplayName(entry.host) : appDisplayName('harness') }
      : null
    // The id too: a move between two agents of one name and app changes where the dial's scroll goes.
    const shownId = entry ? entry.id : null
    if (shown?.name === this.shown?.name && shown?.app === this.shown?.app && shownId === this.shownId) return
    this.shown = shown
    this.shownId = shownId
    // This dial's fault, never the move, the push or the close that got here: thrown out of a close, it would end the
    // whole devices process.
    try { this.host.dialShows?.(this, shown, shownId) } catch (error) { this.fault(error) }
  }
  /** A superseded list refresh can record the selection without ever writing its focus frame. */
  private appFocusUnsent = false
  /** Keep list-before-focus writes ordered, coalescing superseded desktop selections. */
  private appFocusTail: Promise<void> = Promise.resolve()
  /** A remote attachment can take seconds. It must not hold the next pane's focus behind it. */
  private appMachineTail: Promise<void> = Promise.resolve()
  private appFocusGeneration = 0
  /** The latest local follow, of any cause: one whose list read ends after a later follow came does nothing. */
  private followGeneration = 0
  /** A Pro's latest swipe. It ends an older follow's record and focus, never its machine: the wheel follows the window,
   *  and a swipe that moves no window brings no later follow. */
  private swipeGeneration = 0
  /** When the app-driven switch began — see APP_SWITCH_REPAINT_MS. */
  private drivingSince = 0
  /** While the app is rebuilding the dial's machine/list state, focus reports describe that rebuild. */
  private drivingAppFocus = false
  /** The last Stop pressed on each agent whose answer is out. */
  private readonly stops = new Map<string, object>()
  /** A hand's turn waiting out SWIPE_REST_MS. One per dial: a later turn ends it. */
  private swipeRest: { agentId: string; timer: ReturnType<typeof setTimeout> } | null = null
  /** The dial may echo a focus command after its write promise resolves; consume that one echo. */
  private expectedAppFocusEcho = ''
  private expectedAppFocusEchoUntil = 0
  /** The same, for the machine wheel. Both reset together on any new port — see `tryOpen`. */
  private lastMachinesKey = ''
  /** Throttle for the machine list, which costs an HTTP read where the agent list costs a map lookup. */
  private machinesAt = 0
  /** A recap lookup must not replay an older inbox over a newer clear. */
  private notificationReplay?: { seen: Set<string> }
  /**
   * Serialises every STREAMED push (begin / rows / end).
   *
   * ⚠️ NOT a precaution. `onMessage` is fired from the decoder callback and never awaited, so a dial that
   * greets and then asks for both lists has three pushes in flight at once — each awaiting a write
   * between every row. Their frames interleave, and the far end sees `begin, begin, 8 rows, end, end`:
   * it stages one machine list twice over and reports eight machines where the daemon sent four.
   *
   * Measured on hardware 2026-08-25, first plug-in of the proto-2 firmware. The dial's own hash gate does
   * not help here — it faithfully gates a list that was already shredded on the way in.
   */
  private pushChain: Promise<void> = Promise.resolve()

  /** Run `body` after every push already queued, and before any queued later. */
  private queued(body: () => Promise<void>): Promise<void> {
    const next = this.pushChain.then(body)
    // The tail swallows so one failed push cannot strand the ones behind it; the caller still sees it.
    this.pushChain = next.catch(() => {})
    return next
  }

  /** This port's welcome: true once it went out, false when the port closed first. Made at each open (tryOpen). */
  private welcomed = { done: Promise.resolve(false), settle: (_open: boolean) => {} }
  /** Bumped where the device's session starts over (a greeting anew, a rebooted Pro's machines.list): a list stream that
   *  sees it move between rows stops (cut). */
  private epoch = 0
  /** The send of each list kind waiting for its turn, not yet started. */
  private listSlots = new Map<string, { force: boolean; promise: Promise<void> }>()

  /**
   * A list's send, at most one waiting per kind: a call while one waits joins it, forced if either was, and the send reads
   * the host as it is when it starts. It waits for this port's welcome before it joins the chain, and a port that closed
   * first sends nothing. #5197: a Pro's boot sent agents and machines three times each, a list could go before the
   * welcome, and one split across a rebooted Pro's welcome (its session_up drops the build) came back torn, then resynced.
   */
  private listQueued(kind: string, force: boolean, body: (force: boolean) => Promise<void>): Promise<void> {
    const waiting = this.listSlots.get(kind)
    if (waiting) {
      waiting.force ||= force
      return waiting.promise
    }
    const welcomed = this.welcomed
    const slot = { force, promise: Promise.resolve() }
    const started = () => { if (this.listSlots.get(kind) === slot) this.listSlots.delete(kind) }
    slot.promise = welcomed.done.then((open) => {
      if (!open) return started()
      return this.queued(async () => {
        started()
        if (this.listsWait(slot.force && LISTS.find((list) => list === kind))) return
        // Queued on a port that has closed since: the next port's welcome starts its own sends.
        if (welcomed === this.welcomed) await body(slot.force)
      })
    })
    this.listSlots.set(kind, slot)
    return slot.promise
  }

  /** In what they say to Chief under way they pause, or no more, as [by] has it. What this computer said stands, as the Pro ends the recording on it. */
  private pauses(by: 'pause' | 'over', is: boolean): void {
    const turn = this.voice
    if (!turn?.chief) return
    if (by === 'pause') is ? this.voiceSegments?.paused?.() : this.voiceSegments?.wentOn?.()
    if (!is) { if (turn.pause?.by === by) turn.pause = undefined }
    else if (by === 'pause' || !turn.pause) turn.pause = { by, fromMs: turn.bytes / 2 / turn.rate * 1_000 - HUSH_MS }
  }

  /** What is asked of a transcriber for a recording to [to]. [isTalk]: in a talk with Chief, or on an agent's line, where one word may be all. */
  private recordingTo(to: string | undefined, lang: string, rate: number, isTalk = to === CHIEF): { rate: number; lang: string; terms: string[]; transcribe: SegmentTranscriber; short: boolean } {
    const terms = this.host.voiceTerms?.(to) ?? []
    return { rate, lang, terms, short: isTalk,
      transcribe: (pcm, signal, options) => this.host.transcribe(pcm, rate, lang, signal, terms.length > 0 ? { ...options, terms } : options) }
  }

  /** One that listens while they speak, where the backend has it. In a talk with Chief on a Vietnamese dial, two (voiceEars.ts). */
  private streamTo(to: string | undefined, lang: string, rate: number, isTalk = to === CHIEF): AheadRecording | undefined {
    const log = (line: string) => this.log(line)
    const more = () => this.chief?.listened()
    const opened = (limit?: VoiceLimit) => limit ? this.chief?.notHeard('limit', { until: limit.until, isAhead: true }) : this.host.chief?.hears()
    const streamIn = (language: string, isOther = false) => {
      const dial = this.host.voiceStreamDial?.(language, rate)
      return dial && new VoiceStream({ ...this.recordingTo(to, language, rate, isTalk), dial, timer: realTimer, againByMs: VOICE_RETRY_BY_MS,
        // Nothing is sent once more for the second of two: the first does that.
        ...(isOther && { transcribe: async () => ({ transcript: '', fallback: false }) }), ...(isTalk && { more, opened }), log })
    }
    const own = streamIn(lang), other = own && to === CHIEF && lang === 'vi' ? streamIn('en', true) : undefined
    return own && other ? new VoiceEars({ own, other, terms: this.host.voiceTerms?.(to) ?? [], timer: realTimer, more, log }) : own
  }

  /** The next recording to Chief has its stream open before its microphone is. */
  private readonly ahead = new VoiceAhead()
  private openAhead(): void {
    const lang = this.greetedSettings?.voiceLang ?? this.host.voiceLang()
    this.ahead.open(`${lang} ${CHIEF_RATE}`, () => this.streamTo(CHIEF, lang, CHIEF_RATE))
  }

  /** Whether the device's session started over since a stream began at `epoch`: it stops, and `forget` clears its last-sent
   *  key. No re-send of its own: every such start brings a push of that list (the greeting's, or the Pro's machines.list
   *  and agents.list), and a re-send started before that push asked could not join it, so the list went whole twice
   *  (#5215). That push failing, the cleared key lets the tick send it. */
  private cut(epoch: number, forget: () => void, kind?: ListKind): boolean {
    const isNew = epoch !== this.epoch, talks = kind !== undefined && this.chief?.hasCable === true
    if (!isNew && !talks) return false
    // A talk began on the way, and it goes whole after that. The device holds a list with no end for none.
    if (!isNew) this.listsOwed.add(kind!)
    forget()
    return true
  }

  /** A firmware transfer in flight, and the versions already tried this session. */
  private transfer: FirmwareTransfer | null = null
  /**
   * Custom pets. A transfer of its own, never `transfer`: the firmware one and this one must never be mistaken for each
   * other by fw.progress / pet.progress, and pets wait while a firmware image is in flight (see syncPets).
   * All of it is per LINK: a cut cable forgets it, and the next hello (its petIds without the pack) offers again.
   */
  private petTransfer: { id: string; xfer: FirmwareTransfer; size: number; written: number } | null = null
  /** `hello.pets`: the newest pack version the dial understands (a number >= 1). Absent means old firmware: no pet traffic of any kind. */
  private petDialMax = 0
  private petsSupported = false
  /** A pet.drop went out on this link: the dial's memory may still be settling, so a memory refusal is retried once. */
  private petDropSent = false
  private petRetried = new Set<string>()
  /** The pack whose latest offer had a spare pack dropped just before it: a memory refusal of it only needs time, not a second drop. */
  private petRoomMadeFor: string | null = null
  private petRetryTimers = new Set<ReturnType<typeof setTimeout>>()
  /** Pack ids the dial holds: its hello's petIds, plus each pet.done, minus each pet.drop we sent. */
  private petHeld = new Set<string>()
  /**
   * Own packs: those this link sent (pet.done, or a hello that lists the pack in flight) and every held pack the mapping
   * named at a sync. Only these are dropped once unmapped; any other held pack is another computer's (spare), kept
   * until the dial needs its slot. In memory per link: PetStore.sweep deletes a replaced pet's files, so disk cannot tell.
   */
  private petOwn = new Set<string>()
  /**
   * When each pack's pet.done arrived. A greeting the dial assembled while a pack was still arriving can land after its
   * pet.done and list it as missing — seen 2026-10-08, when both packs went over twice. A pack confirmed this recently
   * is believed over such a greeting.
   */
  private petDoneAt = new Map<string, number>()
  /** Packs the dial refused on this link, by reason. Not offered again until the link comes back. */
  private petErrors = new Map<string, string>()
  /** The last `pet.map` sent on this link, so a keepalive hello does not repeat it. */
  private petMapSent = ''
  /** Runs one sync at a time: hello, pet.done and a changed mapping can all ask for one at once. */
  private petChain: Promise<void> = Promise.resolve()
  /** Fires when a pet transfer has made no progress (offer, accept, progress) for PET_STALL_MS. */
  private petStall: ReturnType<typeof setTimeout> | null = null
  /** `<mac>:<version>` already offered on this port. The durable, cross-port guard is `mayOffer`. */
  private offered = new Set<string>()
  /** `<mac>:<version>` of the firmware transfer in flight, so fw.done can record it and a failure can free it. */
  private offeringKey = ''
  /** The last acked byte count of that transfer, and the timer that fires when it stops advancing. */
  private fwAcked = 0
  private fwStall: ReturnType<typeof setTimeout> | null = null
  /** Devices already logged as having no image channel this session (the hello repeats every ~15 s). */
  private noChannelLogged = new Set<string>()

  /** The voice turn in flight. Every open and close comes through here: the dial applies no list while it records, and a
   *  split's step 2 waits that out (holdsStep2). */
  private get voice(): VoiceTurn | null { return this.voiceTurn }
  private set voice(turn: VoiceTurn | null) {
    const now = performance.now()
    if (!turn && this.voiceTurn) this.voiceClosedAt = now
    // A hold already over is not brought back by a voice that opens after it.
    else if (turn && !this.holdsStep2(now)) this.splitAt = null
    if (turn) this.voiceOpenedAt = now
    this.voiceTurn = turn
    this.sayVoiceOpen()
  }
  /** The recordings being answered, and the reviewed words being sent; and until when the last of them may take. */
  private voiceSends = 0
  private voiceSendBy = 0
  /** Runs [send], which counts as an open voice message until it settles: also after the dial was pulled out, as the
   *  words still go. */
  private async whileSending<T>(send: () => Promise<T>): Promise<T> {
    this.voiceSends++
    this.voiceSendBy = performance.now() + VOICE_SEND_MAX_MS
    this.sayVoiceOpen()
    try {
      return await send()
    } finally {
      this.voiceSends--
      this.sayVoiceOpen()
    }
  }
  /** Until when the voice was last told to be open, 0 for not, by performance.now(). */
  private voiceOpenUntil = 0
  /** Tells the host when that changed (CableHost.voiceOpen). */
  private sayVoiceOpen(): void {
    const draftAt = Math.max(this.voiceDraft.waitingSince() ?? 0, this.questionInbox.waitingSince() ?? 0)
    const sending = this.voiceSends > 0 ? this.voiceSendBy : 0
    const until = this.stopped ? sending : Math.max(sending, this.voice ? this.voiceOpenedAt + VOICE_MAX_MS : 0,
      draftAt > 0 ? draftAt + DRAFT_WAIT_MS : 0)
    if (until === this.voiceOpenUntil) return
    this.voiceOpenUntil = until
    try { this.host.voiceOpen?.(this, Math.max(0, until - performance.now())) }
    catch (error) { this.log(`cable: voice open not told · ${errorKind(error)}`) }
  }
  private voiceTurn: VoiceTurn | null = null
  /** When the dial's voice last opened and last closed, by performance.now(). Never, at first. */
  private voiceOpenedAt = -Infinity
  private voiceClosedAt = -Infinity
  /** When its last audio came, by performance.now(). */
  private voiceHeardAt = -Infinity
  private voiceSearch?: SelectionCommand
  private voiceForm?: FormCommand
  private voiceCarryId?: string
  private readonly passageCarry = new PassageCarry({
    select: command => this.host.selectPassage?.(command) ??
      Promise.resolve({ ok: false, error: 'Update Harness to carry text.' }),
    // The single ring, like the voice turn's candidates: a carry must not hang on the app in front.
    name: async id => (await this.host.listAgents()).find(a => a.id === id)?.name ?? 'Harness',
  })
  private readonly voiceDraft = new VoiceDraft(() => this.sayVoiceOpen())
  private voiceDraftCreation?: { uploadId: string; id: string }
  private readonly questionInbox = new QuestionInbox(() => this.sayVoiceOpen())
  private voiceGeneration = 0
  /** The current recording's uploads, from `voice.begin` until its `voice.end` is answered. Kept apart from `voice`,
   *  which `voice.end` clears at once, so an abort, a new recording or the port closing still stops what is in flight. */
  private voiceSegments?: VoiceRecording
  private voiceUploadId = ''
  /** The last recording to Chief, or note on LIVE, that is over. */
  private chiefEnded?: string
  /** The last frame a voice was answered with, and when, by performance.now(): a resync sends it once more (resync).
   *  Cleared by the next voice.begin, so it never answers a newer voice. */
  private voiceAnswer?: { frame: Message; at: number }
  /** A recording refused at `voice.begin` (its agent has no `v`, the card it answers is gone), said on `voice.end`: today's
   *  firmware drops a voice error that arrives before the person lets go. Any later turn, abort or close moves the
   *  generation on and drops it. `rows`: the desk did not pin its card, so the dial's rows are said first (rowsFirst). */
  private voiceRefusal?: { generation: number; message: string; code: DialVoiceFailure; agentId?: string; rows?: boolean }

  constructor(
    private readonly host: CableHost,
    /** The dial's console, as a file: framed device logs and this side's `cable:` events, one day each. */
    private readonly dialLog: DialLog,
    private readonly openPort: PortOpener = openDialPort,
  ) {}

  /**
   * Every `cable:` event goes two ways: to the daemon's console as before, and into the dial's log with a
   * `[daemon]` prefix — the stuck-dial report is read end to end from ONE file, device lines and what the
   * desk did to it interleaved.
   */
  private log(line: string): void {
    this.host.log(line)
    this.dialLog.daemon(line.replace(/^cable: /, ''))
  }

  /** Waits out the echo of a focus the daemon commands, read from the latest greeting: a dial updated in place greets
   *  again on its new firmware. */
  private armFocusEcho(agentId: string): void {
    if (!echoesCodeMoves(this.greetedFw, this.greetedBoard)) return
    this.expectedAppFocusEcho = agentId
    this.expectedAppFocusEchoUntil = Date.now() + APP_FOCUS_SETTLE_MS
  }

  get isConnected(): boolean {
    return this.link?.isOpen === true && this.greetedMac !== null
  }

  start(): void {
    this.stopped = false
    this.timer = setInterval(() => this.ticked(), 1_000)
    this.ticked()
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    // Now, not when the link says it closed: the serial link says so only once its stream has.
    this.endRest()
    this.endIgnores()
    if (this.writing) await this.lastWrites()
    await this.link?.close('daemon stopping')
    this.link = null
    this.sayVoiceOpen()
  }

  /** Nothing is being written any more, or LAST_WRITE_MS passed: the serial link drops what is not written yet as it closes
   *  (serial.ts), and what the core said of the dial's last words may be in it (#6058). */
  private async lastWrites(): Promise<void> {
    let late = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const bound = new Promise<void>((resolve) => { timer = setTimeout(() => { late = true; resolve() }, LAST_WRITE_MS) })
    while (this.writing && !late) {
      // Its failure is its sender's (`send`).
      await Promise.race([this.writing.catch(() => {}), bound])
      // A card's answer is written after its rows: one turn of the loop lets the frame that follows begin.
      await new Promise<void>((resolve) => { setImmediate(resolve) })
    }
    clearTimeout(timer)
  }

  /** One tick, its failure this dial's: a rejection left unhandled would end the whole devices process. */
  private ticked(): void {
    void this.tick().catch((error: unknown) => this.fault(error))
  }

  /** This dial's fault, told to whoever owns the session (CableHost.onFault). A flood is said in our own counts, which
   *  tell the budget it broke; any other fault by its kind alone. */
  private fault(error: unknown, flood?: string): void {
    this.log(flood ? `cable: flooded · ${flood}` : `cable: fault · ${errorKind(error)}`)
    this.host.onFault?.(error, flood !== undefined)
  }

  // ── port lifecycle ────────────────────────────────────────────────────────────────────────────────

  private reportForeign(path: string, why: string): void {
    if (this.everGreeted) return
    this.host.onForeignPort?.(path, why)
  }

  private async tick(): Promise<void> {
    if (this.stopped) return
    // The firmware beats once a minute; the gap is marked in the dial's own log, where it is read.
    this.dialLog.tick(this.isConnected)
    if (this.isConnected && Date.now() - this.traffic.at >= LINK_LOG_MS) this.logLink('link')
    if (!this.link?.isOpen) {
      await this.tryOpen()
      return
    }
    // BYTES BUT NO FRAMES = SOMEBODY ELSE'S DIAL. Nothing we can read has arrived, and something is
    // plainly talking — which is what the sibling product's panel looks like from here now that the two
    // framings no longer overlap. Holding the port would leave both daemons reading one tty and taking
    // turns stealing each other's bytes, so this side lets go and remembers not to come back for it.
    if (this.link?.isOpen
        && this.framesSinceOpen === 0
        && this.bytesSinceOpen > 0
        && Date.now() - this.openAt > FOREIGN_AFTER_MS) {
      this.foreignPort = this.link.path
      // Long enough not to fight over it, short enough to notice a swap. In practice the other daemon
      // takes the port the moment this one lets go and a tty is exclusive on macOS, so the next probes
      // fail to open rather than steal it back — this interval only decides how soon we would find OUR
      // dial if the user unplugged theirs and plugged ours into the same socket.
      this.foreignRetryAt = Date.now() + 60_000
      this.log(`cable: ${serialPortName(this.link.path)} is not a Harness dial (${this.bytesSinceOpen} B, no frames) — releasing it`)
      // Once a port in this process, as the fleet tries it again and again: a board in a boot loop or a panic, which
      // never greets, says why (#5905). In the dial's log alone and redacted, as its plain lines are.
      if (headOnce(this.dialLog.dir)) {
        this.dialLog.daemon(`start of what it sent (${this.headBytes} of ${this.bytesSinceOpen} B): ${plainHead(this.head.subarray(0, this.headBytes), this.bytesSinceOpen > this.headBytes)}`)
      }
      this.logPlain(true)
      this.reportForeign(this.link.path, `${this.bytesSinceOpen} B, no frames`)
      await this.link.close('not ours')
      this.link = null
      return
    }
    // Rule 2. The read never fails on a dead handle, so silence is the only symptom there is.
    if (Date.now() - this.lastRx > SILENCE_MS) {
      // Silent since the moment it opened and never a dial: a board with nothing to say to us. Reopening
      // it every few seconds for ever is how a second ESP32 on the desk gets its serial port stolen
      // mid-flash, so say so instead of retrying.
      if (this.framesSinceOpen === 0 && !this.everGreeted) this.reportForeign(this.link.path, 'silent')
      this.log('cable: silent, reopening the port')
      // close() runs onClosed, which is where onDialGone fires — one path for "the dial is not there",
      // whether the cable was pulled or the far end simply stopped answering.
      await this.link.close('silence')
      this.link = null
      return
    }
    // The cadence is the contract: the dial reads a gap as absence, and the tick that watches for that
    // gap runs far more often than the ping that prevents it.
    if (Date.now() - this.lastPing >= PING_EVERY_MS) {
      this.lastPing = Date.now()
      await this.send({ t: 'ping' })
    }

    // "Say nothing when nothing changed" has to be paired with "say something when something did".
    // Without this the list was sent ONCE per session and never corrected — and a daemon that has just
    // restarted greets the dial before its registry has finished loading, so the one thing it ever said
    // was "no agents". The dial removed both tiles and sat empty while the daemon knew about two.
    if (this.greetedMac !== null) {
      // Machines FIRST. The dial paints its Overview eyebrow from the machine list, so an agent list that
      // lands first shows a nameless "Machine" for a frame.
      if (Date.now() - this.machinesAt >= MACHINES_POLL_MS) {
        this.machinesAt = Date.now()
        await this.syncMachines()
      }
      // Tabs BEFORE agents: a tab switch is a new tab line and a new ring, and the line naming
      // the tab should not lag the tiles that belong to it.
      await this.syncSwarms()
      await this.syncAgents()
      await this.syncPlayerLibrary()
      await this.syncNeeds()
      await this.syncClock()
      void this.refreshFocusedActivity()
    }
  }

  private openAt = 0
  private opening = false
  /**
   * The version an OTA is moving TO, or '' when none is in flight.
   *
   * Read by the device row the window draws — see onDialStatus. A dial that is
   * taking an update is neither simply present nor absent, and the row says so.
   */
  private offeringTo = ''
  /**
   * What the person has to do before this account can open the port, as last shown on the row, or ''.
   *
   * Before this the refusal was a log line every 2 s and nothing was shown. Kept so the row and the log say
   * it once, and the row is cleared when the cause is gone.
   */
  private openProblem = ''

  private lastPing = 0

  /**
   * Open the dial's port, at most ONE attempt at a time.
   *
   * ⚠️ THE `opening` FLAG IS THE FIX FOR A BUG THAT LOOKED LIKE BROKEN HARDWARE. `tick()` is fired by
   * setInterval and never awaited, so runs overlap freely, and opening a port is not instant — it spawns
   * `stty` and waits for it before it opens the descriptor. Under load that outlasts REOPEN_EVERY_MS, the
   * next tick walks straight past the throttle below, and a second open begins while the first is still in
   * flight. Only the last one is stored in `this.link`. The others are orphaned WITH THEIR READ LOOPS
   * STILL RUNNING.
   *
   * That is not a descriptor quietly wasted. Every orphan reads the SAME tty and feeds the SAME decoder,
   * so one byte stream arrives interleaved from several readers: frames are shredded, CRCs fail, and the
   * dial's greetings disappear into the noise.
   *
   * Measured 2026-08-24 — five descriptors open on one port inside one process (`lsof` names them all),
   * the daemon receiving 4 of the dial's 22 greetings in 45s, and a 20-byte ping taking 15 SECONDS to
   * write. That last number is the dial's own silence deadline, so the session died and restarted forever
   * and the screen sat on "0 agents" while this side logged, truthfully, that it had sent two.
   *
   * The dial was never at fault: sniffed directly with the daemon stopped, it emits one clean 71-byte
   * greeting every 2.0s, indefinitely.
   */
  private async tryOpen(): Promise<void> {
    if (this.opening) return
    if (this.foreignPort && Date.now() < this.foreignRetryAt) return
    if (Date.now() - this.openAt < REOPEN_EVERY_MS) return
    this.opening = true
    this.openAt = Date.now()
    let opened: CablePort | null
    try {
      // A late port must not be left running: the attempt we gave up on can still succeed afterwards, and
      // an unowned open port with a live read loop is exactly the stranded reader this guard exists to
      // prevent. So the loser of the race is closed rather than dropped.
      const attempt = this.openPort(
        (chunk) => this.onBytes(chunk),
        (why) => this.onClosed(why),
      )
      let timer: ReturnType<typeof setTimeout> | undefined
      const expiry = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`open timed out after ${OPEN_TIMEOUT_MS}ms`)), OPEN_TIMEOUT_MS)
      })
      try {
        opened = await Promise.race([attempt, expiry])
      } catch (err) {
        void attempt.then((late) => late?.close('abandoned — open timed out')).catch(() => {})
        throw err
      } finally {
        clearTimeout(timer)
      }
    } catch (err) {
      if (err instanceof PortAccessError) {
        if (err.problem !== this.openProblem) {
          this.openProblem = err.problem
          this.log(`cable: cannot open the dial: ${err.problem}`)
          this.host.onDialStatus?.({ attached: false, problem: err.problem })
        }
        return
      }
      // A port that another process holds is the ordinary case, not a fault: esptool, a serial monitor,
      // or a second daemon. Say so and try again on the next tick.
      this.log(`cable: cannot open the dial: ${errorKind(err)}`)
      this.clearOpenProblem()
      return
    } finally {
      this.opening = false
    }
    if (!opened) return   // no dial plugged in — this daemon's resting state
    if (this.stopped) { await opened.close('stopped while opening'); return }
    this.clearOpenProblem()
    // Nothing reaches this line holding a live port — tick() only calls in when the link is closed — but
    // assigning over one would strand it exactly as above, and the cost of being sure is one branch.
    if (this.link) await this.link.close('replaced')
    // A port that earned the verdict once is presumed foreign until it proves otherwise, but the evidence
    // is gathered fresh every time: a dial that was replaced behind the same path gets a clean hearing.
    if (opened.path !== this.foreignPort) this.foreignPort = null
    this.bytesSinceOpen = 0
    this.framesSinceOpen = 0
    this.headBytes = 0
    this.traffic = {
      at: Date.now(), tx: 0, txFrames: 0, rx: 0, rxFrames: 0,
      corrupt: this.decoder.corruptFrames, discarded: this.decoder.discardedBytes, run: 0, noise: 0, ...NO_BURSTS,
    }
    this.link = opened
    let settle!: (open: boolean) => void
    this.welcomed = { done: new Promise<boolean>((resolve) => { settle = resolve }), settle }
    // A send queued for the last port is that port's: one asked for now must not join it.
    this.listSlots.clear()
    // Leftover bytes belong to a session that has ended; carrying them across would put a stale
    // half-frame in front of the first real frame of the new one.
    this.decoder.reset()
    this.greetedMac = null
    this.greetedFw = null
    this.ringsHeard = []
    this.heldSaid = false
    this.appFocusGeneration += 1
    this.drivingAppFocus = false
    this.expectedAppFocusEcho = ''
    this.expectedAppFocusEchoUntil = 0
    this.endRest()
    // A new port is a new dial until proven otherwise; tell it everything.
    this.lastAgentsKey = ''
    this.lastRing = []
    this.splitAt = null
    this.lastAppsKey = ''
    this.lastMachinesKey = ''
    this.resetCapabilities()
    // INCLUDING which images it has been offered. `offered` holds bare version strings and named no dial,
    // so without this it outlived the session its comment claims it belongs to and became per-DAEMON:
    // offer 0.0.42 to one dial, unplug it, plug in a second still on 0.0.41, and the second is refused
    // because the version — not the board — had already been offered. It sat there on the old image with
    // nothing in the log to say why.
    //
    // Clearing it does NOT reopen the flash loop this guards against. That is `mayOffer`'s job, and it is
    // keyed by MAC and outlives the port precisely so this one does not have to.
    this.offered.clear()
    this.lastRx = Date.now()
    this.log(`cable: open on ${serialPortName(opened.path)}`)
    if (this.host.isKnownPro?.()) this.askGreeting()
  }

  /** A Pro in a session greets once in 15 s. After Harness started again a tap on it went to nobody for as long: asked, it greets at once
   *  (from firmware 0.1.6423; one from before within half a second, as the frame has no number: its Harness is another one). */
  private askGreeting(): void {
    if (this.greetedMac !== null || Date.now() - this.greetingAskedAt < 1_000) return
    this.greetingAskedAt = Date.now()
    this.send({ t: 'hello' }).catch((error: unknown) => this.fault(error))
  }
  private greetingAskedAt = 0

  private clearOpenProblem(): void {
    if (!this.openProblem) return
    this.openProblem = ''
    this.host.onDialStatus?.({ attached: false })
  }

  private onClosed(why: string): void {
    if (this.traffic.rx || this.traffic.tx) this.logLink('link at close')
    this.log(`cable: closed (${why})`)
    this.welcomed.settle(false)
    this.cancelFormVoice()
    this.cancelSearchVoice()
    this.passageCarry.clear()
    this.voiceDraft.clear()
    this.voiceDraftCreation = undefined
    this.voiceCarryId = undefined
    this.host.onDialGone?.()
    this.activityReads.clear()
    this.activityRefreshAt = 0
    this.activityRefreshAgent = ''
    this.activityLabels.clear()
    // Unplugged, but not forgotten: the mac and the last settings ride along so the app can show the
    // device's rows read-only rather than emptying the pane. The settings are kept on the session too —
    // a device that comes back on the same port should not make the pane blink through empty.
    this.host.onDialStatus?.({
      attached: false,
      ...(this.greetedMac ? { mac: this.greetedMac } : {}),
      ...(this.greetedSettings ? { settings: this.greetedSettings } : {}),
    })
    this.link = null
    this.greetedMac = null
    this.greetedFw = null
    this.ringsHeard = []
    this.rangRows.clear()
    this.appFocusGeneration += 1
    // The generation above ends a follow in flight before its focus, and nothing else would clear its mark: kept, the next
    // attach would read a follow still in flight and land nothing, leaving the dial on "Choose a pane" (syncAgentsNow).
    this.appFocusUnsent = false
    this.expectedAppFocusEcho = ''
    this.expectedAppFocusEchoUntil = 0
    this.endRest()
    this.endIgnores()
    this.lastAgentsKey = ''
    this.lastRing = []
    this.splitAt = null
    this.lastAppsKey = ''
    this.lastMachinesKey = ''
    this.resetCapabilities()
    this.dropRecording()
    this.voice = null
    this.voiceGeneration++
    this.abortVoiceSegments()
    // The dial keeps its running image; the half-written slot is erased again by the next accepted offer.
    this.endFirmware('interrupted by the port closing')
    // The dial discards a half-received pack when the link drops (it keeps showing the old pet), so there
    // is nothing to resume: the next hello says what it holds and the missing pack is offered from byte 0.
    this.petTransfer?.xfer.finish('interrupted by the port closing')
    this.petTransfer = null
    this.clearPetStall()
    this.petsSupported = false
    this.petHeld.clear()
    this.petOwn.clear()
    this.petDoneAt.clear()
    this.petErrors.clear()
    this.petMapSent = ''
    this.petDialMax = 0
    this.petDropSent = false
    this.petRetried.clear()
    this.petRoomMadeFor = null
    for (const timer of this.petRetryTimers) clearTimeout(timer)
    this.petRetryTimers.clear()
    // Last, with the ring emptied above: a host that hears it reads a session already closed.
    this.reportShown()
  }

  // ── inbound ───────────────────────────────────────────────────────────────────────────────────────

  /**
   * What a dial may send in a second before it reads as hostile: a byte stream that is mostly not frames, a
   * flood of frames, or bytes that take the decoder longer than it may spend. A dial sends a few dozen
   * frames a second at most (voice is 16-bit PCM at 16 kHz, about 32 KB/s in frames of up to 8 KB), and its
   * boot noise is a few hundred bytes; the decoder's worst case is a CRC over 8 KB for every eight bytes of
   * a crafted stream, which at USB speed would hold the event loop for seconds at a time.
   */
  static readonly BUDGET = { garbageBytes: 64 * 1024, frames: 2_000, decodeMs: 500 }
  private budget = { since: 0, garbage: 0, frames: 0, ms: 0 }

  /**
   * This port's counters in the dial's log, to read beside the firmware's own `alive` line: a gap between
   * what one side wrote and the other decoded is the lossy link. Plus how much of what the decoder stepped
   * over was text (a boot or a panic), never the text: a frame of the dial's that arrives broken is stepped
   * over too, and its words are the person's.
   */
  private logLink(label: string): void {
    const t = this.traffic
    this.keepRun()
    const plain = this.plain.keptSince()
    this.log(`cable: ${label} · tx ${t.tx} B in ${t.txFrames} frames · rx ${t.rx} B in ${t.rxFrames} frames · corrupt ${this.decoder.corruptFrames - t.corrupt} · discarded ${this.decoder.discardedBytes - t.discarded} B${t.noise ? ` · non-frame text ${t.noise} chars` : ''}${plain ? ` · plain lines ${plain}` : ''}`)
    t.at = Date.now()
    t.noise = 0
    this.logPlain(label === 'link at close')
  }

  /** The device's own plain lines since the last time, when its bound lets them in: a boot loop's or a panic's, which
   *  come as no frame and were only counted (#5469). Redacted and bounded in DialPlainText. */
  private logPlain(last: boolean): void {
    // Only a dial of ours, which greeted in this process: another product's port keeps its text to itself.
    if (!this.plain.ours()) { this.plainText = null; return }
    if (last) this.plain.flush()
    const tail = this.plain.take(Date.now())
    if (!tail) return
    // The dial's log alone: the device's own text is read there, beside its frames, and not in the devices process's.
    this.dialLog.daemon(`plain text from the dial, last ${tail.lines.length} lines${tail.held ? ` (${tail.held} held back)` : ''}:`)
    for (const line of tail.lines) this.dialLog.daemon(`| ${line}`)
  }

  /** Count the current run of printable discarded bytes into the minute's text, if it is long enough to read. */
  private keepRun(): void {
    const t = this.traffic
    if (t.run >= NOISE_RUN_MIN) t.noise += t.run
    t.run = 0
  }

  private noted = (bytes: Uint8Array): void => {
    this.plain.feed(bytes)
    for (const b of bytes) {
      if (b >= 0x20 && b < 0x7f) {
        this.traffic.run++
      } else this.keepRun()
    }
  }

  /**
   * The write count beside the dial's own `alive` line, to read against the Pro's `isr_rx`/`link_rx` in it (#5191):
   * numbers only, nothing of the dial's line. The tx counts are the bytes the OS took since the port opened, read as
   * the line arrives here: a frame still being written then, or written after the Pro took its counts, shows in the next
   * minute's line. A minute's difference of about a frame that the next minute gives back is that; lost bytes stay.
   */
  private logTxAtAlive(): void {
    const now = Date.now()
    if (now - this.txAtAliveAt < TX_AT_ALIVE_MIN_MS) return
    this.txAtAliveAt = now
    const t = this.traffic
    // The dial's log alone: it is read beside the alive line, which only that log has.
    this.dialLog.daemon(`tx at alive · ${t.tx} B in ${t.txFrames} frames · ${t.bursts} bursts, largest ${t.largest} B`)
    Object.assign(t, NO_BURSTS)
  }

  /** One frame to the dial, counted. */
  private async put(link: CablePort, bytes: Uint8Array): Promise<void> {
    const at = Date.now()
    const writing = link.write(bytes)
    this.writing = writing
    try { await writing }
    finally { if (this.writing === writing) this.writing = null }
    const t = this.traffic
    t.tx += bytes.length
    t.txFrames++
    if (at - t.wroteAt >= BURST_GAP_MS) {
      t.bursts++
      t.burst = 0
    }
    t.burst += bytes.length
    t.largest = Math.max(t.largest, t.burst)
    // Its end, not its start: a write takes as long as the dial takes the bytes, and the next one right after it is
    // the same run. One asked for while this one was still going (queued behind it) is before this end.
    t.wroteAt = Date.now()
  }

  private onBytes(chunk: Buffer): void {
    const started = performance.now()
    const discarded = this.decoder.discardedBytes
    let frames = 0
    try {
      this.decode(chunk, () => { frames++ })
    } catch (error) {
      // A throw inside the decoder's callback (the console log's write, the voice buffer) is this dial's
      // fault: thrown out of the port's `data` event it would end the whole devices process.
      this.fault(error)
    }
    const now = Date.now()
    if (now - this.budget.since >= 1_000) this.budget = { since: now, garbage: 0, frames: 0, ms: 0 }
    this.budget.garbage += this.decoder.discardedBytes - discarded
    this.budget.frames += frames
    this.budget.ms += performance.now() - started
    const over = this.budget.garbage > CableSession.BUDGET.garbageBytes ? `${this.budget.garbage} B that are no frames`
      : this.budget.frames > CableSession.BUDGET.frames ? `${this.budget.frames} frames`
      : this.budget.ms > CableSession.BUDGET.decodeMs ? `${Math.round(this.budget.ms)} ms of decoding` : ''
    if (over) {
      this.budget = { since: now, garbage: 0, frames: 0, ms: 0 }
      const flood = `${over} in a second, more than a dial sends`
      this.fault(new Error(flood), flood)
    }
  }

  private decode(chunk: Buffer, counted: () => void): void {
    this.lastRx = Date.now()
    this.bytesSinceOpen += chunk.length
    if (this.headBytes < HEAD_BYTES) this.headBytes += chunk.copy(this.head, this.headBytes)
    this.traffic.rx += chunk.length
    this.decoder.onDiscard = this.noted
    this.decoder.feed(chunk, (frame) => {
      counted()
      this.traffic.rxFrames++
      this.framesSinceOpen += 1
      if (frame.type === CableType.Json) {
        let msg: Message
        try {
          msg = JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Message
        } catch {
          return // unreadable payloads are counted by the decoder, never fatal
        }
        // Its failure is this dial's: a rejection left unhandled would end the whole devices process.
        void this.onMessage(msg).catch((error: unknown) => this.fault(error))
        return
      }
      if (frame.type === CableType.Log) {
        // The dial's console. It shares its one USB port with this protocol, so these frames are the only
        // way its log survives at all while the daemon holds the port.
        const line = Buffer.from(frame.payload).toString('utf8')
        if (this.dialLog.device(line)) this.logTxAtAlive()
        const heard = dialHeard(line)
        if (heard) this.host.onDialHeard?.(heard)
        return
      }
      if (frame.type === CableType.Pcm) {
        this.onPcm(Buffer.from(frame.payload))
        return
      }
      // An unknown type is a dial running ahead of this daemon. Visible, never fatal.
      this.log(`cable: unknown frame type 0x${frame.type.toString(16)}`)
    })
  }

  private async onMessage(msg: Message): Promise<void> {
    const str = (key: string): string | undefined =>
      typeof msg[key] === 'string' ? (msg[key] as string) : undefined
    // A refusal's words are the firmware's own text: the log says a code, or only how long it is.
    const refusal = (key: string): string => {
      const said = str(key)
      return said === undefined ? 'no reason given' : codeOrLength(said)
    }
    this.heard(msg.t)

    // What only a Pro says, and it has not greeted: its session is with the Harness from before this one.
    if (msg.t === 'chief.control' || msg.agentId === CHIEF) this.askGreeting()
    switch (msg.t) {
      case 'hello': {
        // ⚠️ A POSITIVE MATCH, AND ABSENCE MEANS NO. The framing magic already stops the sibling product's
        // dial from ever getting this far, so reaching here with the wrong product means something changed
        // that this code cannot see — a re-unified magic, a fork of this firmware, a third product. The
        // safe reading of "I do not recognise you" is never "you are probably mine".
        //
        // Answered with nothing at all: a `welcome` is what starts a session, and there is no session to
        // have with a dial that is not ours. The port is released on the next tick by the same rule that
        // handles a dial we cannot decode.
        const product = str('product')
        if (product !== CABLE_PRODUCT) {
          if (this.foreignPort !== this.link?.path) {
            this.log(`cable: greeted by a '${product ?? 'nameless'}' dial, not a ${CABLE_PRODUCT} one — releasing the port`)
          }
          this.foreignPort = this.link?.path ?? null
          this.foreignRetryAt = Date.now() + 60_000
          if (this.link) this.reportForeign(this.link.path, `greeted as '${product ?? 'nameless'}'`)
          await this.link?.close('another product')
          this.link = null
          return
        }
        // Named before the welcome, which advertises the library only to a device that asked for it.
        // A round dial that shows Chief runs the Pro's own screens on a computer that has Chief, and is told all a Pro is.
        // On any other it is the round dial of today, so its hello names what that one does.
        // It has a face of today's too, so there he must be able to answer (chiefFace.ts).
        const had = this.roundChief
        this.roundChief = str('chief') === CHIEF_V5 && isRoundDial(str('hw'), str('board')) && this.host.chief?.roundAsks() === true
        // He came or went on a dial that says all else as before: it shows its other face now, with nothing in it.
        const turned = had !== this.roundChief
        const names = (key: string, value: string): boolean => this.roundChief || str(key) === value
        this.swarmMembers = names('swarms', 'members-v1')
        this.longRecap = names('recap', 'long-v1')
        this.stepsActivity = names('activity', 'steps-v1')
        this.statsTurn = names('stats', 'turn-v1')
        this.playerCapable = names('player', 'library-v1')
        this.appFilter = !this.roundChief && str('appFilter') === 'v1'
        this.everyApp = names('appFilter', 'all')
        this.questionTier = names('questionTier', 'v1')
        this.questionLong = str('questionLong') === 'v1'
        this.appCards = names('appCards', 'v1')
        this.needs = str('needs') === NEEDS_V1 && this.host.needRows !== undefined
        this.picks = this.needs && names('needsPick', 'v1') && this.host.needsPick !== undefined
        this.ages = this.needs && names('needsAge', 'v1')
        this.rows20 = this.needs && names('needsRows', 'v1')
        this.clockOn = str('clock') === 'v1' && this.host.localClock !== undefined
        this.wakeOn = str('wake') === 'v1'
        // Only with `wake`: a glass put to sleep on a lock must be woken on the unlock, or it stays dark.
        this.glassOn = str('glass') === 'v1' && this.wakeOn
        this.seqOn = this.roundChief || isP4Board(str('board'))
        this.seq = 0
        this.sentSeqs.clear()
        const mac = str('mac') ?? ''
        // A greeting anew cuts a list in flight: the device rebooted and drops rows that come without a begin. A keepalive
        // keeps the list it builds, the round dial's (cable_client.c session_up) and the Pro's alike, whose session_up returns
        // before it drops anything (pro_cable.c): its welcome every 15 s cut a Pro's list and sent it again (#5215). A Pro
        // rebooted with its port open greets as a keepalive too: its machines.list, below, is what cuts.
        if (turned || mac !== this.greetedMac || (str('fw') ?? '?') !== this.greetedFw) this.epoch++
        // Rule 1: every greeting is answered, but only an unfamiliar dial gets the full state.
        await this.send({
          t: 'welcome',
          proto: CABLE_PROTO_VERSION,
          app: this.host.appName(),
          // The CABLED computer's identity — no longer "the one machine". It was the dial's own mac here
          // until proto 2, which was simply wrong: a mac is not a machine id and nothing could select it.
          machine: this.host.localMachine(),
          // Stated up front so the ✓ is correct from the first frame, before any list arrives — which
          // matters after a dial reboot that lands mid-session on a remote selection.
          selected: this.host.selectedMachine(),
          voiceLang: this.host.voiceLang(),
          // Optional controls must be advertised: a new dial can remain useful
          // with an older daemon instead of waiting on commands it ignores.
          features: [
            'voice.draft',
            'agents.refresh',
            ...(this.playerCapable && this.host.playerLibrary ? ['player.library'] : []),
            // Only a P4 board, or a round dial that shows Chief, numbers its frames and asks for `resync`, and only a Pro
            // offers its held pet's Status and Needs me when told `ask`, so one on an older daemon never sends an ask nobody
            // reads (#5643). Any other round dial's list stays as it was, and the Max reads `ask` as nothing.
            ...(this.seqOn ? ['resync', 'ask'] : []),
            ...(this.host.form ? ['form'] : []),
            ...(this.host.selectPassage ? ['selection'] : []),
            ...(this.host.visit ? ['visit'] : []),
            ...(this.host.answerReviewed ? ['question.review'] : []),
            // The dial shows its TABS | APPS switch only when told, so a list kept from an earlier machine view
            // never becomes a control nothing answers.
            ...(this.appFilter && this.host.pickApp ? ['apps.switch'] : []),
            // The dial files a `tier: 'list'` question silently only when told, so a daemon that does not name it never
            // mutes a ring: such a frame stays an alert.
            ...(this.questionTier ? ['question.tier'] : []),
            // The dial takes the rows, and leaves its own screens for them, only when told. It asks a card's whole text
            // only when told this daemon answers it, and clears a row with ✕ only when told this host clears it: else
            // its ✕ sets the row aside.
            ...(this.needs ? ['needs', 'needsText'] : []),
            ...(this.needs && this.host.needsIgnore ? ['needsIgnore'] : []),
            // A round dial turns to Chief's screens only when told. A Pro has no others, and hears of Chief by `chief.ready`.
            ...(this.roundChief ? ['chief'] : []),
            // The desktop will carry this device's preferences. A device that does not see this keeps
            // its own settings screens and never reports.
            'settings',
          ],
        })
        this.welcomed.settle(true)
        this.asksOn = this.seqOn
        // Log a dial that is new OR that came back running something else. The version half of that test
        // is not decoration: a dial reboots into its new image after an update and greets with the SAME
        // mac, so keying the line on the mac alone suppresses the one line anybody wants after an OTA —
        // "it came back, and on which version". Losing it left a successful 0.0.37 install unverifiable
        // from the log on 2026-08-24.
        const fw = str('fw') ?? '?'
        const hw = str('hw')
        const board = str('board')
        this.greetedHw = hw || undefined
        this.greetedBoard = board || undefined
        this.greetedOta = str('ota') || undefined
        // Read before the change test below, so a device that only changed a setting still corrects the
        // pane: its fw and mac are the same, and without this the greeting would be treated as a keepalive.
        const settings = readSettings(msg.settings)
        const settingsChanged = JSON.stringify(settings) !== JSON.stringify(this.greetedSettings)
        this.greetedSettings = settings
        this.reported = new Set(reportedKeys(msg.settings))
        const keepalive = !turned && mac === this.greetedMac && fw === this.greetedFw
        this.keptAlive = keepalive
        this.greetChief(msg, keepalive)
        // Asked for at once, though it is offered after the lists: Chief begins nothing until it is known whether one comes.
        const image = this.askImage(str('fw') ?? '', mac, keepalive)
        this.machinesAnswered = false
        if (settingsChanged && keepalive) this.report()
        if (!keepalive) {
          this.playerOffset = this.playerRequest = 0
          this.playerLibraryKey = ''
          const returning = mac === this.greetedMac
          this.greetedMac = mac
          this.everGreeted = true
          this.greetedFw = fw
          // A dial greeting anew has redrawn from nothing, so no echo of a focus commanded before it is coming. A window
          // opened for its old firmware would outlive an update in place (0.0.58 to 0.0.94 on the same port) and drop the
          // first turns on the new one; the push below opens one again only for a dial that echoes.
          this.expectedAppFocusEcho = ''
          this.expectedAppFocusEchoUntil = 0
          this.log(`cable: dial ${mac} ${returning ? 'back ' : ''}on fw ${fw} proto ${msg.proto}${hw ? ` hw ${hw}` : ''}${board ? ` board ${board}` : ''}${this.capabilitiesNamed()}`)
          this.dialLog.greeted()
          this.plain.greeted()
          this.report({ fw })
          // BEFORE the state push, not after: the push reads the selected machine, and for a remote one
          // that means an RPC over a lane this is what re-opens.
          // The host asks again, as the dial arrives, what it should hold (a pending notice, a wait, an open
          // question): those wait for the push below. Its RAM held every question it was asked, and they went with it.
          this.greeting = true
          this.greetWaits = true
          this.questionInbox.forget()
          this.rangRows.clear()
          let told = 0
          for (const { agentId, id } of this.questionInbox.open()) if (this.toldBefore(agentId, id)) told++
          if (told > 0) this.log(`cable: told before the restart · ${told}`)
          this.needsDial.greeted(performance.now())
          // Before the push, which leaves the frame in line ahead of the lists.
          await this.replayGlass()
          try {
            const reads = this.host.onDialAttached?.()
            if (reads) await this.awaitAttachReads(reads)
            // Both halves of the test above mean the same thing to this line: a dial with nothing on its
            // screen. A repeat greeting from the same dial on the same image is a keepalive and is skipped,
            // which is the whole reason the branch exists.
            await this.pushAgents(true)
          } catch (error) {
            // Only here, not as the greeting starts: cleared then, a tick inside the attach wait sent swarms twice.
            this.forgetSent()
            throw error
          } finally {
            // The push's drawer, sent even by a push that failed (pushAgents), left its questions to here, after it; or
            // the push never ran, and every open question is asked now. Not inside a later greeting's wait: its push's
            // drawer is yet to go, and its own end asks them, each once (#5257).
            if (this.greeting && !this.listsWait()) await this.resendQuestions()
          }
          // It shows no time until told one.
          await this.syncClock('session')
          const focused = this.host.appFocus?.(this.asItself)
          if (focused) await this.followApp(focused.machineId, focused.agentId)
        }
        // Offered on every greeting, but only ONCE per version per session: accepting makes the dial erase
        // a flash slot before it answers, so a cadence of retries would spend erase cycles on the user's
        // hardware every fifteen seconds, and nothing about the next greeting changes what went wrong.
        await this.offerImage(image, keepalive)
        // AFTER the firmware offer, so a pending image is already `this.transfer` and the pets wait for it.
        this.readPetHello(msg)
        await this.syncPets()
        return
      }
      case 'supply':
        // 0 of 60: not a word is safe (devices/harness-pro/docs/chief.md).
        if (typeof msg.volume !== 'number') return
        this.isMute = msg.volume === 0
        this.chief?.mute(this.isMute)
        return
      case 'pong':
        return
      case 'agents.list': {
        // A dial asks for the list only when it holds none (its 15 s silence rule empties it while the port stays
        // open), so the answer is a push after an empty list, which no split's hold waits on. The record stays: one in the
        // ring is re-asserted.
        this.lastRing = []
        this.splitAt = null
        // Nor does it hold a row or the time. One that rebooted with its port open greets as a keepalive, so
        // this is what says them. Not while it greets: that push is yet to say them, and what came since the greeting must
        // ring there. The time not after a new greeting either, which has said them. Nor its lists while it
        // greets: the greeting's push sends them all after the welcome this ask answers. A Pro asks as it greets (pro_cable.c
        // session_up), and with the attach reads held, this push's lists went ahead of the greeting's, which could not join
        // them: machines, swarms, agents and the library went twice (#5215). Unless it greeted again since: one that rebooted
        // after the greeting's lists went greets as a keepalive, and only this push says them to it; not one whose greeting's
        // push has yet to start, which says them all (#5236). The machines a machines.list just sent are left out (they went
        // twice, #5236), unless that send still waits for its turn: the push joins it, which keeps them ahead of its lists.
        const machines = !this.machinesAnswered || this.listSlots.has('machines')
        this.machinesAnswered = false
        try {
          if (this.greeting) {
            if (this.keptAlive && !this.greetWaits) await this.pushAgents(false, machines)
            return
          }
          this.needsDial.greeted(performance.now())
          await this.pushAgents(false, machines)
        } catch (error) {
          // The dial asked because it holds none: as a greeting's, what this push failed to say is the tick's (#5236).
          this.forgetSent()
          throw error
        }
        if (!this.keptAlive) return
        await this.syncClock('session')
        return
      }
      case 'agents.refresh':
        // A workspace receipt needs the roster, not machines, notices and history.
        await this.syncAgents(true)
        return
      case 'machines.list':
        this.dropLostRecording()
        // While a dial greets, its push sends the list after the welcome this ask answers, unless it greeted again since, as
        // agents.list says.
        if (this.greeting && !this.keptAlive) return
        // A Pro or Max asks for it only at a new session (pro_cable.c session_up), which drops the list it was building:
        // after a keepalive-looking hello, its session started again with its port open (a reboot, or its link lost and
        // back: the host gone 300 ms or more, as a Mac sleeping and waking while locked, or 15 s of silence), and a list
        // in flight stops. Not after a greeting anew, whose epoch moved at its welcome and whose own push must go on. Rows
        // written between that welcome and this ask land without a begin: the one torn list the Pro then resyncs.
        if (this.keptAlive) {
          // A round dial's list goes on: its frames carry no number, and it asks here at a new session too.
          if (this.seqOn) this.epoch++
          // A reboot lit its glass; a link lost and back left it as it was, and may have missed a lock or an unlock. It
          // takes the last state again, harmless where the glass already holds it. One a person lit by a touch while
          // locked may be cut short when the link comes back, which is accepted: the unlock follows and lights it.
          await this.replayGlass()
        }
        // A keepalive while the first greeting's push has yet to start: that push sends the machines (#5236).
        if (this.greeting && this.greetWaits) return
        this.machinesAnswered = true
        try {
          await this.syncMachines(true)
        } catch (error) {
          // It sent nothing, and the key still names the list before the reboot: the agents.list behind it sends them, or,
          // already pushing without them, the poll (#5236).
          this.machinesAnswered = false
          this.lastMachinesKey = ''
          throw error
        }
        return
      case 'machine.select':
        await this.selectMachine(str('machineId') ?? '')
        return
      case 'swarms.list':
        await this.syncSwarms(true)
        return
      case 'resync':
        this.chief?.lost()
        await this.resync(lostRange(msg.lost))
        return
      case 'swarm.select':
        // Not answered here: the window switches, its desk changes, and the new `swarms` and ring
        // pushes are the answer — the same shape as `machine.select`, minus the refusal, because the
        // window never refuses to show a tab it has.
        this.host.selectSwarm(str('swarmId') ?? '')
        return
      case 'models.list': {
        // The one round trip in this protocol: the dial cannot draw a picker until the catalog is in hand,
        // so it waits on this — briefly, and off its own UI task.
        const agentId = str('agentId') ?? ''
        let items: string[] = []
        if (this.outsideHarness(agentId)) {
          await this.toast({ kind: 'model_in_app', app: this.hostId(agentId) })
        } else {
          try {
            items = await this.host.listModels(agentId)
          } catch (err) {
            this.log(`cable: models for ${agentId} failed (${errorKind(err)})`)
          }
        }
        // Answered either way. An empty catalog closes the dial's picker cleanly; silence strands it on a
        // spinner until its own timeout, which reads as a hang rather than "this engine has no choices".
        // Additive correlation: older firmware ignores this and older hosts
        // still identify replies by agentId. Never echo an unbounded value.
        const serial = msg.request
        const request = typeof serial === 'number' && Number.isInteger(serial)
          && serial > 0 && serial <= 0x7fffffff ? serial : undefined
        // One frame, as the dial keeps it: the model it has selected first, then the catalog in order, up to the 48 its
        // picker holds and only while the frame stays within the cap (bytes, and tokens as cable_json_guard.c counts
        // them). A Kilo agent lists about 325 ids, about 32 KB against the 8 KB cap (Diego, 2026-11-03).
        const selected = str('selected')
        const ordered = selected && items.includes(selected) ? [selected, ...items.filter((id) => id !== selected)] : items
        const reply: Message = { t: 'models', agentId, ...(request === undefined ? {} : { request }), items: [] as Array<{ id: string }> }
        const kept = reply.items as Array<{ id: string }>
        for (const id of ordered) {
          if (kept.length >= MODELS_MAX) break
          kept.push({ id })
          // An id that does not fit is left out; a shorter one after it may still.
          if (!fitsFrame(reply)) kept.pop()
        }
        if (kept.length < ordered.length) this.log(`cable: models for ${agentId}: ${kept.length} of ${ordered.length} fit one frame`)
        await this.send(reply)
        return
      }
      case 'focus':
        if (str('agentId')) {
          const agentId = str('agentId')!
          const now = Date.now()
          const expectationActive = this.expectedAppFocusEcho !== ''
            && now <= this.expectedAppFocusEchoUntil
          if (expectationActive) {
            // Until the commanded tile echoes, every other focus is from the carousel/list repaint that
            // command caused. Do not even update the record: the daemon already commanded the newer truth.
            if (agentId === this.expectedAppFocusEcho) {
              this.expectedAppFocusEcho = ''
              this.expectedAppFocusEchoUntil = 0
            } else {
              // SAID OUT LOUD. A dropped report is a dial and a window on different agents, and dropping
              // it silently is how that state became impossible to explain from the log.
              this.log(`cable: dropped dial focus ${agentId} — waiting for ${this.expectedAppFocusEcho}`)
            }
            return
          }
          if (now > this.expectedAppFocusEchoUntil) {
            this.expectedAppFocusEcho = ''
            this.expectedAppFocusEchoUntil = 0
          }
          // A machine switch re-paints the carousel and may report its OLD tile while the new list is in
          // flight. That one report is not a hand and must not drive the window back.
          //
          // ONLY that one. This used to drop everything for as long as the switch took, and a remote
          // machine's switch takes seconds — measured at ten. Every swipe made in that window vanished,
          // so the dial walked on and the window stayed where it was, with the two screens naming
          // different agents and nothing left to correct them. A dial that reports a move it did not make
          // is fixed at the source now (carousel_goto in the firmware), which leaves only the stale repeat
          // of the tile the dial was already on to guard against.
          if (this.drivingAppFocus && now - this.drivingSince < APP_SWITCH_REPAINT_MS) {
            this.log(`cable: dropped dial focus ${agentId} — repaint from the switch in flight`)
            return
          }
          // Remember where the dial IS, not just that it said so: followApp() compares against this to
          // avoid echoing the dial's own move back at it.
          this.desiredFocus = agentId
          this.appFocusUnsent = false
          // The dial sends focus on every swipe, so an agent it cannot bring forward is passed over without a toast,
          // which would fire on each turn of the carousel. Turning to it still means its answer was seen, and the record
          // above still names it: the next list push re-asserts it rather than turning the dial back.
          if (this.lacks(agentId, 'f')) this.host.markSeen?.(agentId, this.asItself)
          else this.host.focus(agentId)
          this.host.turned?.()
          this.restOn(agentId)
        }
        return
      case 'notif.read': {
        const agentId = str('agentId')
        const token = notificationReadToken(msg.readToken)
        if (agentId && token) this.host.readNotification?.(agentId, token)
        return
      }
      case 'player.library.get': {
        if (!this.playerCapable || !Number.isSafeInteger(msg.offset) || (msg.offset as number) < 0 ||
            (msg.offset as number) > 1_000_000 || !Number.isSafeInteger(msg.request) ||
            (msg.request as number) < 0 || (msg.request as number) > 0xffffffff) return
        this.playerOffset = msg.offset as number
        this.playerRequest = msg.request as number
        await this.syncPlayerLibrary(true)
        return
      }
      case 'app.pick': {
        const app = str('app')
        if (!this.appFilter || !app || app.length > 16 || !this.host.pickApp) return
        // The Pro's pick is the round dial's: its ring is the scope the round reads (O19, #4862).
        const picked = this.host.pickApp(app)
        if (picked === 'switched') {
          await this.syncAgents(true)
          // Where the dial lands on the new ring: the agent it showed, which the push steers it back to, when the ring
          // holds it; else its first row, where the round dial and the Pro land after a pick (spec §5). The record follows
          // it: kept on the agent the dial left, the host heard none and skipped the first scroll until the first swipe
          // (#4686 plan proposal 1). A swipe during the push already moved the record into the ring, so it is kept. Only
          // on the picked app's ring, whose rows name it as their host: a push the hold kept (holdsStep2) leaves the ring
          // the dial is leaving, and a record put on its first row moved the dial there once the picked app's page, which
          // also listed that agent, went down.
          const focus = this.desiredFocus
          const landed = this.lastRing.some((a) => a.id === focus) ? focus : this.lastRing[0]?.id
          if (landed !== undefined && landed !== focus && this.lastRing[0]?.host === app) this.desiredFocus = landed
          this.host.pickLanded?.(app, landed)
        }
        // The dial picked from a list that moved under it: it is told the list again, and keeps the ring it holds.
        else if (picked === 'ignored') await this.queued(() => this.syncAgentsNow(true, false))
        // `tabs` sends nothing here: the view's change sends every such dial its tabs before its list (viewChanged).
        return
      }
      case 'agent.open': {
        // Only the one reason the window knows; anything else but a Pro's swipe reads as a tap, the older frame's meaning.
        const agentId = str('agentId'), reason = str('reason') === 'question' ? 'question' as const : undefined
        if (!agentId) return
        const id = str('id')
        const row: [rowId?: string] = id && Buffer.byteLength(id) <= ROW_ID_MAX ? [id] : []
        // A swipe that names a row is a tap on that row: the row is what the person touched.
        const swipe = str('reason') === 'swipe' && !row.length
        // The Pro says agent.open for a swipe, where the round dial says focus; it names it with reason "swipe", and its open
        // with no reason, an older Pro's swipe or (#4844) a tap on its agent screen's header, is read as its move and a tap.
        // 2026-11-30: a failed open left the record on the agent before, and the next list moved the Pro back after 4 s. A
        // follow still under way is older than the swipe and ends here: the Pro drops its focus, so the record it wrote would
        // do the same. One with a row id is a tap on a Needs you card, which leaves the Pro where it was.
        // A swipe onto an agent of another app is the round dial's focus: seen at once, and at the rest its pane shown inside
        // the app, which stays where it is (on tmux's or herdr's page the rest brings it, spec §4). Opened as a tap, a Pro
        // swipe between Orca tabs raised Orca (Diego's Pro eval PR4, 2026-12-07). So is one onto an agent the ring last sent
        // lacks, which a list the Pro kept while the daemon's changed still names: as a tap it also turned the page. The Pro
        // shows the agent already, so no focus goes back to it. Unlike the round dial's, it stops a tap still opening, with
        // nothing brought: that tap's app came forward after the swipe (PM 2026-12-07); a Desktop start it leaves waiting.
        const rests = swipe && this.swarmMembers && this.outsideHarness(agentId)
        const moved = rests || (!reason && !row.length && this.swarmMembers && this.lastRing.some((a) => a.id === agentId))
        if (moved) {
          this.swipeGeneration++
          this.desiredFocus = agentId
          this.appFocusUnsent = false
          this.host.turned?.()
          if (rests) {
            this.host.supersedeTap?.()
            if (this.lacks(agentId, 'f')) this.host.markSeen?.(agentId, this.asItself)
            else this.host.focus(agentId)
            this.restOn(agentId)
            return
          }
        }
        // The round dial shows a tapped card's agent at once (#4764). With the record left on the agent before, the next
        // ring push moved the face back and the dial's scroll went to that agent's terminal (Diego 2026-12-06). A tap is
        // no swipe, so the host hears no turn; the Pro's card tap leaves it where it was. Its focus counts as unsent: the
        // round firmware before #4764 moves only on the focus the window's follow sends. A tap on the card of the agent the
        // record names moves no face, and leaves its focus as it was.
        else if (!this.swarmMembers && row.length && !reason && agentId !== this.desiredFocus && this.lastRing.some((a) => a.id === agentId)) {
          this.desiredFocus = agentId
          this.appFocusUnsent = true
        }
        // A tapped notice for an agent of another app turns the dial to that app's ring, on the agent (decision 7, A). A
        // question that opened by itself never moves it. A Harness agent's, on an app's ring, turns the dials to the
        // window's tab (`tabs`): the window then opens the agent, and the dial follows the window's focus.
        const app = reason || !this.appFilter ? undefined : this.host.appOf?.(agentId, this.asItself)
        if (app && this.host.pickApp?.(app, 'notice') === 'switched') {
          this.desiredFocus = agentId
          await this.syncAgents(true)
          // The dial is on its face now: one the dial cannot bring forward would only add a toast.
          if (this.lacks(agentId, 'f')) return
        }
        const opening = swipe ? this.host.openAgent(agentId, undefined, undefined, true)
          // Only the Pro and the Max have a ✕ on a row: a card their tap cannot open stays for it (#6459).
          : row.length && !reason && this.swarmMembers ? this.host.openAgent(agentId, undefined, row[0], false, true)
            : this.host.openAgent(agentId, reason, ...row)
        void Promise.resolve(opening).then((result) => {
          // A later tap or Pro swipe replaced this one before it acted: that one toasts or moves the face for itself.
          if (result === 'superseded') return
          if (result && !result.ok) return this.toast(result.line)
          // Another app moves no window, so no window focus will bring the dial to this agent's face: the tap's own
          // open says it. The dial does not answer a focus with one, and its echo of a swipe only marks the agent seen.
          // An open that ends after the Pro's next swipe would take the record back.
          if (!reason && this.outsideHarness(agentId) && (!moved || this.desiredFocus === agentId)) return this.focusAgent(agentId)
        }).catch((error) => this.log(`cable: agent.open → failed · ${errorKind(error)}`))
        return
      }
      case 'agent.fork': {
        // The dial's Fork action. The host opens the new agent in the window itself; the dial only needs
        // to hear a refusal, as a toast, so a press that did nothing is not a press that was lost.
        const id = str('agentId')
        if (!id) return
        // A refusal's detail and a thrown error's message can be another program's words: the dial shows a listed line by
        // the refusal's code, and the log names only the code or the error's kind (#5352, #5364).
        void this.host.forkAgent(id).then((result): ToastLine | undefined => {
          if (result.ok) return undefined
          this.log(`cable: fork refused code=${codeOrLength(result.error)}`)
          return this.notForked(id, result.error)
        }, (err): ToastLine => {
          this.log(`cable: fork failed kind=${errorKind(err)}`)
          return { kind: 'fork_failed' }
        }).then((line) => line && this.toast(line))
          .catch((error) => this.log(`cable: toast → failed · ${errorKind(error)}`))
        return
      }
      case 'scroll': {
        // Forwarded verbatim, including the reports carrying no travel: the two ends of a stroke are the
        // whole point of the message. A `down` with nothing in it stops a fling still running, and an `up`
        // with nothing in it is a finger that came to rest before it lifted and must not be thrown.
        const phase = str('phase')
        if (phase !== 'down' && phase !== 'move' && phase !== 'up') return
        // `"dy":1e999` parses to Infinity: a value that is not a finite number is no travel, and the phase still goes.
        const dy = bounded(msg.dy, SCROLL_DY_MAX), v = bounded(msg.v, SCROLL_V_MAX)
        if (phase === 'down') this.scrollBadLogged = false
        const bad = (typeof msg.dy === 'number' && dy !== msg.dy) || (typeof msg.v === 'number' && v !== msg.v)
        if (bad && !this.scrollBadLogged) {
          this.scrollBadLogged = true
          this.log('cable: scroll report out of bounds, bounded')
        }
        this.host.scrolled(phase, dy, v)
        return
      }
      case 'selection': {
        const agentId = str('agentId')
        const op = str('op')
        const requestId = str('requestId')
        if (!agentId || !requestId || requestId.length > 64 || !op || !['begin', 'step', 'extend', 'cancel', 'match', 'lines'].includes(op)) return
        const command: SelectionCommand = { agentId, op: op as SelectionCommand['op'],
          selectionId: str('selectionId'), revision: typeof msg.revision === 'number' ? msg.revision : undefined,
          delta: typeof msg.delta === 'number' ? msg.delta : undefined, extend: typeof msg.extend === 'boolean' ? msg.extend : undefined }
        const link = this.link
        const result = await (this.host.selectPassage?.(command) ?? Promise.resolve({ ok: false as const, error: 'Update Harness to select text.' }))
        if (this.link === link) await this.send({ t: 'selection.state', requestId, ...result })
        return
      }
      case 'carry.prepare': {
        const id = str('carryId') ?? '', requestId = str('requestId')
        if (!requestId || requestId.length > 64) return
        const link = this.link
        const result = await this.passageCarry.prepare(id, { op: 'pin', agentId: str('agentId') ?? '',
          selectionId: str('selectionId'), revision: typeof msg.revision === 'number' ? msg.revision : undefined })
        if (this.link === link) await this.send({ t: 'carry.state', requestId, carryId: id, ...result })
        return
      }
      case 'carry.cancel': {
        const id = str('carryId')
        if (!id) return
        this.passageCarry.clear(id)
        if (this.voiceCarryId === id) {
          this.dropRecording()
          this.voiceGeneration++
          this.abortVoiceSegments()
          this.voice = null
          this.voiceCarryId = undefined
        }
        return
      }
      case 'form': {
        const op = str('op'), formId = str('formId'), requestId = str('requestId')
        if (!formId || !requestId || requestId.length > 64 || !op ||
            !['open', 'state', 'move', 'activate', 'back', 'close'].includes(op)) return
        const link = this.link
        const result = await (this.host.form?.({ op: op as FormCommand['op'], formId,
          ...(msg.surface !== undefined ? { surface: msg.surface as FormCommand['surface'] } : {}),
          revision: typeof msg.revision === 'number' ? msg.revision : undefined,
          delta: typeof msg.delta === 'number' ? msg.delta : undefined }) ??
          Promise.resolve({ ok: false, active: false, error: 'Update Harness for New Harness.' }))
        if (this.link === link) await this.send({ t: 'form.state', requestId, formId, ...result })
        return
      }
      case 'visit': {
        const op = str('op'), visitId = str('visitId'), requestId = str('requestId')
        if (!visitId || !requestId || requestId.length > 64 || !op ||
          !['open', 'latest', 'back', 'cancel'].includes(op)) return
        const link = this.link
        const result = await (this.host.visit?.({ op: op as VisitCommand['op'], visitId, agentId: str('agentId') }) ??
          Promise.resolve({ ok: false, active: false, error: 'Update Harness to visit an alert.' }))
        if (this.link === link) await this.send({ t: 'visit.state', requestId, visitId, ...result })
        return
      }
      case 'turn.send': {
        const agentId = str('agentId'), text = str('text')
        if (!agentId || !text) return
        // Not awaited: the dial asks for no answer, and a send that waits on its agent must not hold the next
        // frame. Told only the router's refusal, the one outcome with a `reason` for a Harness agent (#5598): its
        // words went nowhere and the dial took them for sent. The pane delivery's has a `message` alone: its
        // `unknown` may be in the pane, where "Not sent" would have them said twice, and a held refusal has a line
        // of its own (paneDelivery.ts). Decided before the words go, as voice's: an agent that leaves the list while
        // its source refuses them is still another app's. A window's tab names no app (hostOf), yet the dial may hold
        // an outside agent from the machine list, whose send answers with its source's reason: the host is asked too.
        const outside = this.outsideHarness(agentId) || this.host.runsOutside?.(agentId) === true
        void Promise.resolve(this.host.sendTurn(agentId, text, undefined, this.tell))
          .then((sent) => sent && !sent.ok && sent.reason !== undefined && !outside
            ? this.notAnswered(agentId) : undefined)
          .catch((error) => this.log(`cable: turn.send → failed · ${errorKind(error)}`))
        return
      }
      case 'turn.stop': {
        const agentId = str('agentId')
        if (!agentId) return
        if (this.outsideHarness(agentId)) {
          await this.toast({ kind: 'stop_in_app', app: this.hostId(agentId) })
          return
        }
        // Not awaited, as `turn.send`: it answers once the turn is seen to end, or not. Told once: pressed again
        // meanwhile, the last press speaks for them all.
        const press = {}
        this.stops.set(agentId, press)
        void Promise.resolve(this.host.stopTurn(agentId))
          .catch((error: unknown) => { this.log(`cable: turn.stop → failed · ${errorKind(error)}`); return false })
          .then((stopped) => {
            if (this.stops.get(agentId) !== press) return
            this.stops.delete(agentId)
            return stopped ? undefined : this.notAnswered(agentId, 'not_stopped')
          })
          .catch((error: unknown) => this.fault(error))
        return
      }
      case 'draft.command': {
        const id = str('draftId'), requestId = str('requestId'), op = str('op'), revision = msg.revision
        if (!id || !requestId || requestId.length > 64 || !op || !Number.isSafeInteger(revision)) return
        const link = this.link
        const state = await this.voiceDraft.command(id, revision as number, op,
          typeof msg.delta === 'number' ? msg.delta : 0)
        if (this.link === link) await this.send({ t: 'draft.state', requestId, ...state })
        return
      }
      case 'question.read': {
        const agentId = str('agentId'), requestId = str('requestId')
        if (!agentId || !requestId || requestId.length > 64) return
        const picks = this.rowToPick(agentId)
        const state = picks ? { ok: true as const, id: picks.id, token: picks.id, submitted: false,
          questions: [{ key: picks.id, q: picks.text, options: picks.opts.map(({ label }) => label), multi: false, canText: false }] }
          : this.questionInbox.read(agentId)
        if (state.ok && !this.host.canSpeakQuestion?.(agentId))
          state.questions = state.questions.map(q => ({ ...q, canText: false }))
        // The round dial opens a pane row by this read, and a quota stop's row (#5343), a dialog's (#5479) or a stopped
        // turn's (#5545) is one with no question: its line is the answer, shown where a read failed. A question open beside
        // it is read, as the answer acts on it alone, and a quota or dialog row before a stop's: a shell taken again keeps
        // the stop's row until a list reads it. Another computer's row is read as the kind it is there (#5683).
        const rows = state.ok || !this.needs ? [] : this.host.needRows!().filter((row) => row.agentId === agentId)
        const ofKind = (...kinds: Array<RowKind | undefined>) => rows.find((row) => kinds.includes(row.remote ?? rowKindOf(row)))
        const lined = ofKind('quota', 'dialog') ?? ofKind('stopped')
        const { name, engine, machine } = this.whoIs(agentId)
        await this.send({ t: 'question.state', agentId, requestId, name, engine, machine,
          ...(lined ? { ok: false, error: lined.text } : state) })
        return
      }
      case 'answer.reviewed': {
        const agentId = str('agentId'), token = str('token'), requestId = str('requestId')
        if (!agentId || !token || !requestId || requestId.length > 64) return
        const link = this.link
        const picks = this.rowToPick(agentId)
        if (picks) {
          const sent: unknown[] = Array.isArray(msg.choices) && msg.choices.length === 1 ? msg.choices : []
          const choice = picks.opts.find((_, i) => sent[0] === 1 << i)
          const taken = picks.id === token && choice !== undefined && this.host.needsPick?.(token, choice.key) === true
          await this.send({ t: 'answer.receipt', agentId, token, requestId,
            ...(taken ? { ok: true } : { ok: false, error: 'This question changed. Open it again.' }) })
          return
        }
        // Refused before it is taken: a shown-only question taken as answered would read as sent on the dial.
        const open = this.questionInbox.read(agentId)
        const receipt = open.ok && open.id.startsWith(SHOWN_ONLY_PREFIX)
          ? { ok: false as const, error: `Answer it in ${this.hostName(agentId)}.` }
          : await this.questionInbox.submit(agentId, token, msg.choices,
            // Unsent, so the person may still pick its first or second row.
            answer => picksPastLimitMenu(answer.questions, answer.answers)
              ? Promise.resolve({ ok: false, error: MENU_LINES.upgrade, unsent: true })
              // A command too long for this dial: its yes, picked or spoken, is the app's, which shows it whole (#6063).
              : saysYesInApp(answer)
              ? (this.log('cable: answer refused · command past the dial'),
                Promise.resolve({ ok: false, error: `Allow it in ${this.hostName(agentId)}.`, unsent: true }))
              : this.whileSending(async () => await this.host.answerReviewed?.(answer) ?? { ok: false,
                error: 'Update Harness to answer this question.' }), msg.drafts)
        if (this.link === link) await this.send({ t: 'answer.receipt', agentId, token, requestId, ...receipt })
        return
      }
      case 'answer': {
        // `answers` is the dial's own object, one entry per question, keyed by the keys WE asked with. It
        // travels as the dial sent it, but for half an emoji it read as '?' (asAsked). Until proto 2 this case
        // demanded `{id, optionId}` — a shape the dial has never sent — so every answer from the question screen was
        // silently dropped on the floor.
        const agentId = str('agentId')
        const requestId = str('requestId')
        const answers = msg.answers
        if (agentId && requestId && answers && typeof answers === 'object' && !Array.isArray(answers)) {
          const flat: Record<string, string> = {}
          for (const [k, v] of Object.entries(answers as Record<string, unknown>)) {
            if (typeof v === 'string') flat[k] = v
          }
          if (this.lacks(agentId, 'a')) {
            // A shown question and one its app does not let the device answer say the same: answer it there (#5364).
            await this.toast({ kind: 'answer_in_app', app: this.hostId(agentId) })
            return
          }
          // Its agent may have gone from the list since: the id alone says nothing here answers it.
          if (requestId.startsWith(SHOWN_ONLY_PREFIX)) return
          const questions = this.questionInbox.asked(agentId, requestId), asked = asAsked(questions, flat)
          if (!asked || picksPastLimitMenu(questions, asked)) { await this.toast({ kind: 'answer_here' }); return }
          // A command too long for this dial is said yes to in the app, which shows it whole (#6063).
          if (answersYesInApp(questions, asked)) {
            this.log('cable: answer refused · command past the dial')
            await this.toast({ kind: 'answer_in_app', app: this.hostId(agentId) }); return
          }
          if (!await this.host.answer(agentId, requestId, asked)) await this.notAnswered(agentId)
        }
        return
      }
      case 'agent.update': {
        const id = str('agentId')
        if (!id) return
        // Not awaited: the engine is asked in its own pane, which takes seconds.
        void this.host.updateAgent(id, str('model'), str('effort')).then((result): ToastLine | undefined => {
          if (result.ok) return undefined
          this.log(`cable: model change refused code=${codeOrLength(result.error)}`)
          const name = result.error === 'BUSY' ? this.host.describe(id)?.name : undefined
          return name ? { kind: 'model_busy', name } : { kind: 'model_failed' }
        }, (err): ToastLine => {
          this.log(`cable: model change failed kind=${errorKind(err)}`)
          return { kind: 'model_failed' }
        }).then((line) => line && this.toast(line))
          .catch((error) => this.log(`cable: toast → failed · ${errorKind(error)}`))
        return
      }
      case 'clarify':
        await this.clarify(str('id') ?? '', str('requestId') ?? '')
        return
      case 'needs.text':
        await this.needsText(msg.id)
        return
      case 'needs.ignore':
        await this.needsIgnore(msg.id)
        return
      case 'needs.pick':
        await this.needsPick(msg.id, msg.key)
        return
      case 'ask':
        await this.ask(msg)
        return
      case 'voice.begin': {
        const toChief = this.chief !== undefined && str('agentId') === CHIEF
        // On LIVE it is for the agent whose tile they pressed, whatever they press meanwhile (devices/harness-pro/docs/live-talk.md).
        const line = toChief ? str('to') : undefined
        this.chief?.here()
        // Another key ends the note before it: where that end was lost on the wire, this tells it. What they had said was gone else.
        if (line !== undefined && this.voice?.line !== undefined && str('uploadId') !== this.voiceUploadId) {
          this.chief!.recorded(undefined)
          this.finishVoice().catch((error: unknown) => this.fault(error))
        }
        // In a talk Chief listens on by itself, right behind a note to an agent whose words are still being made out: each such
        // note was lost. One that is over goes on; one that is not is ended by it, as by any press.
        if (toChief && !this.voice && this.voiceRefusal?.generation !== this.voiceGeneration) this.voiceSegments = undefined
        else {
          this.voiceAnswer = undefined
          this.dropRecording()
          this.abortVoiceSegments()
          this.cancelFormVoice()
          this.cancelSearchVoice()
          this.voiceDraftCreation = undefined
          this.voiceGeneration++
          this.voiceCarryId = str('carryId')
        }
        this.voiceUploadId = str('uploadId') ?? ''
        this.chiefEnded = undefined
        // Presence, even malformed, selects this purpose. It can never fall back
        // to task routing or an agent's terminal.
        const formVoice = 'formId' in msg || 'formRevision' in msg
        const searchVoice = 'searchId' in msg || 'searchRevision' in msg
        const draftVoice = 'draftId' in msg || 'draftRevision' in msg || 'draftOp' in msg
        const questionVoice = 'questionToken' in msg || 'questionIndex' in msg
        const carryVoice = 'carryId' in msg
        // A press of Voice on a card (Diego, 2026-11-30): it answers that card, pinned now, or nothing. Refused, it counts
        // as carried text that was gone does: no agent was asked.
        let reply: VoiceTurn['reply']
        if ('replyId' in msg) {
          const id = str('replyId'), to = str('agentId')
          const alone = !formVoice && !searchVoice && !draftVoice && !questionVoice && !carryVoice && !('cmd' in msg) && !('selectionId' in msg)
          // A card's id, a quota stop's row's (#5343), whose words go as they are, or another computer's card's row (#5597).
          const pinned = id && (NOTICE_CARD_ID.test(id) || QUOTA_ROW_ID.test(id) || REMOTE_ROW_ID.test(id)) && to && alone
            ? this.host.replyPin?.(id, to) : undefined
          if (!pinned?.ok) {
            this.voice = null
            this.voiceRefusal = { generation: this.voiceGeneration, agentId: to, code: 'unlisted', message: pinned?.message ?? NOT_SENT,
              rows: pinned !== undefined }
            return
          }
          reply = { pin: pinned.pin, name: dialText(pinned.name, NAME_MAX) }
        }
        const carry: CarryRead | undefined = !formVoice && !questionVoice && !draftVoice && !searchVoice && carryVoice
          ? (typeof msg.carryId === 'string' && str('agentId') && !('cmd' in msg) && !('selectionId' in msg)
            ? this.passageCarry.read(msg.carryId)
            : { ok: false, error: 'Choose the carried text and its recipient again.' }) : undefined
        let draft: { pin?: DraftPin } | undefined
        if (draftVoice) {
          const id = str('draftId'), revision = msg.draftRevision
          draft = { pin: id && Number.isSafeInteger(revision) &&
            !formVoice && !questionVoice && !carryVoice && !searchVoice && !('agentId' in msg) && !('cmd' in msg) && !('selectionId' in msg)
            ? this.voiceDraft.pin(id, revision as number, msg.draftOp) : undefined }
        }
        let question: { pin?: QuestionSpeech } | undefined
        if (questionVoice) {
          const agentId = str('agentId'), token = str('questionToken'), index = msg.questionIndex
          const pin = agentId && token && Number.isInteger(index) &&
            !formVoice && !carryVoice && !draftVoice && !searchVoice && !('cmd' in msg) && !('selectionId' in msg)
            ? { agentId, token, index: index as number } : undefined
          question = { pin: pin && this.host.canSpeakQuestion?.(pin.agentId) &&
            this.questionInbox.canSpeak(pin) ? pin : undefined }
        }
        let form: { command?: FormCommand; pin: Promise<FormResult> } | undefined
        if (formVoice) {
          const formId = str('formId'), revision = msg.formRevision, queryId = this.voiceUploadId
          const valid = formId && /^[a-zA-Z0-9-]{1,48}$/.test(formId) &&
            /^[a-zA-Z0-9-]{1,64}$/.test(queryId) && Number.isSafeInteger(revision) &&
            (revision as number) >= 0 && !('agentId' in msg) && !('selectionId' in msg) && !('cmd' in msg) && !carryVoice && !questionVoice && !draftVoice && !searchVoice
          const command: FormCommand | undefined = valid
            ? { formId, op: 'query.begin', revision: revision as number, queryId } : undefined
          this.voiceForm = command
          form = { command, pin: (command && this.host.form ? this.host.form(command)
            : Promise.resolve({ ok: false, active: false, error: 'Open a field and say its name again.' }))
            .catch(() => ({ ok: false, active: false, error: 'Could not open voice search. Try again.' })) }
        }
        let search: { command?: SelectionCommand; pin: Promise<SelectionResult> } | undefined
        if (searchVoice) {
          const selectionId = str('searchId'), revision = msg.searchRevision, agentId = str('agentId')
          const valid = selectionId && /^[a-zA-Z0-9-]{1,48}$/.test(selectionId) && agentId && agentId.length <= 200 &&
            /^[a-zA-Z0-9-]{1,64}$/.test(this.voiceUploadId) && Number.isSafeInteger(revision) &&
            (revision as number) > 0 && (revision as number) <= 0x7fffffff &&
            !formVoice && !questionVoice && !draftVoice && !carryVoice && !('selectionId' in msg) && !('cmd' in msg)
          const command: SelectionCommand | undefined = valid ? { op: 'read', selectionId, revision: revision as number, agentId } : undefined
          this.voiceSearch = command
          search = { command, pin: (command && this.host.selectPassage ? this.host.selectPassage(command)
            : Promise.resolve({ ok: false, error: 'Choose a passage before searching.' } as const))
            .catch(() => ({ ok: false, error: 'Could not open output search. Try again.' })) }
        }
        // A round dial mirrors the window and can still name the previous pane while a focus frame is in flight, or
        // after the devices process restarted: its ordinary dictation belongs to the window's selection at capture
        // start. A Pro or Max names the agent on its own screen (a tile of LIVE, an agent's room), which the window need not
        // focus, so its words go to that agent (#4962), and the window goes to it as at a turn of the round dial. Quoted
        // text, carried text, questions, cards and edits already have their own pinned targets. On an app's ring the host
        // names no selection: the words go to the agent on the dial's face, as with no window.
        const plain = str('agentId') && !reply && !formVoice && !searchVoice && !draftVoice && !questionVoice && !carryVoice && !('selectionId' in msg)
        const focused = plain && !this.swarmMembers ? this.host.appFocus?.(this.asItself) : undefined
        const agentId = toChief ? undefined : reply?.pin.agentId ?? focused?.agentId ?? str('agentId')
        if (plain && this.swarmMembers && agentId) {
          this.desiredFocus = agentId
          this.appFocusUnsent = false
          this.host.focus(agentId)
        }
        // Words for an agent's terminal that the dial cannot type into (an agent outside Harness, or a Claude Code
        // session whose plugin or mod is not there yet): no audio is kept and nothing goes to the transcriber. A form,
        // a search, a draft or a question is not its terminal.
        const terminal = !formVoice && !searchVoice && !draftVoice && !questionVoice
        // A card's send waits up to 5 s for a Claude Code mod that may still poll (replySends.ts), so its press records:
        // refused here, the press right after the devices restarted heard the enable sentence for a plugin that was on
        // (#4829, the e2e: 140 ms after the list). Asked first, so such a press reads the settings once.
        const waits = reply !== undefined && this.host.routeMayCome?.(reply.pin.agentId, this.asItself) === true
        const sentence = agentId && terminal && !waits ? this.host.voiceRefusal?.(agentId, this.asItself) : undefined
        if (agentId && terminal && (sentence || this.lacks(agentId, 'v'))) {
          this.voice = null
          this.voiceRefusal = { generation: this.voiceGeneration, agentId, code: 'refused',
            message: sentence ?? `This agent is in ${this.hostName(agentId)}. Type your reply in ${this.hostName(agentId)}.` }
          return
        }
        this.voice = {
          agentId,
          cmd: str('cmd'),
          lang: str('lang') ?? this.host.voiceLang(),
          langSaid: str('lang') !== undefined,
          // The DIAL's rate, never this side's guess. Describing 8 kHz audio as 16 kHz does not make the
          // speech sound fast — the transcriber is handed a container that lies about itself and answers
          // with nothing at all.
          rate: typeof msg.sr === 'number' && msg.sr > 0 ? msg.sr : DEFAULT_VOICE_RATE,
          bytes: 0,
          form,
          carry,
          reply,
          question,
          draft,
          search,
          ...(toChief && { chief: true as const, ...(line !== undefined && { line }) }),
          ...(!formVoice && !carryVoice && !questionVoice && !draftVoice && !searchVoice && str('selectionId') ? {
            selectionId: str('selectionId'),
            selection: (str('agentId') && this.host.selectPassage
              ? this.host.selectPassage({ op: 'pin', agentId: str('agentId')!, selectionId: str('selectionId'),
                  revision: typeof msg.selectionRevision === 'number' ? msg.selectionRevision : undefined })
              : Promise.resolve({ ok: false as const, error: 'Choose the text again.' }))
                .catch(() => ({ ok: false as const, error: 'Could not attach that text. Choose it again.' })),
          } : {}),
        }
        // Missing its pin or its command already, the turn is refused at Done whatever is said: its audio would be
        // uploaded, and the person's voice seconds spent, for an answer the dial never gets.
        const refusedAtDone = (carry && !carry.ok) || (draft && !draft.pin) || (question && !question.pin) ||
          (search && !search.command) || (form && !form.command) ||
          (this.voice.selectionId && (!this.voice.agentId || !this.host.selectPassage))
        if (!refusedAtDone) {
          const { rate, lang } = this.voice
          // A Talk turn, to the agent on the screen or routed, or a card's Reply, which carries no other purpose
          // (`alone`, above): every other purpose keeps the segments (design §5.6, #5804). Widening the set is this one
          // condition. Every dial streams it, the Pro, the Max and the round dial alike, as nothing on the cable differs:
          // either way it is sent the final text alone (#5804, #5916).
          const streams = !formVoice && !searchVoice && !draftVoice && !questionVoice && !carryVoice &&
            !('selectionId' in msg) && !('cmd' in msg)
          const to = toChief ? line ?? CHIEF : agentId
          this.voiceSegments = (toChief && line === undefined ? this.ahead.take(`${lang} ${rate}`) : undefined) ??
            (streams ? this.streamTo(to, lang, rate, toChief) : undefined) ?? new VoiceSegments({ ...this.recordingTo(to, lang, rate, toChief), timer: realTimer })
        }
        if (toChief) {
          this.chief!.begun(line)
          this.voice.talk = this.chief!.current
          this.watchChiefSound(this.voice)
        }
        return
      }
      case 'voice.abort':
        // An abort queued for the previous recording must not cancel its replacement.
        if (str('uploadId') && str('uploadId') !== this.voiceUploadId) return
        this.abortRecording()
        return
      case 'voice.end':
        // One to Chief is over once: here already, where its sound had stopped and this came late.
        if (str('uploadId') && (str('uploadId') !== this.voiceUploadId || str('uploadId') === this.chiefEnded)) return
        // He may have gone meanwhile, on a dial that greeted again.
        if (this.voice?.chief) this.chief?.recorded(typeof msg.heard === 'boolean' ? msg.heard : undefined, msg.by === 'time')
        await this.finishVoice(msg.review === true)
        return
      case 'voice.confirm':
        if (str('routeId') && str('agentId')) this.host.focus(str('agentId')!)
        return
      case 'settings.state': {
        // The device's answer to a `settings.set`, and also what it sends unprompted after a change made
        // on the glass. Carries the values READ BACK, so a refusal corrects the pane rather than leaving
        // it hopeful — which is why the settings are taken even when `ok` is false.
        const settings = readSettings(msg.settings)
        if (settings) this.greetedSettings = settings
        for (const key of reportedKeys(msg.settings)) this.reported.add(key)
        if (msg.ok === false) this.log(`cable: device refused a settings change: ${refusal('error')}`)
        this.report()
        return
      }
      case 'fw.accept': {
        // The dial has erased its slot and is expecting bytes. Nothing was sent before this.
        // The window is told NOW rather than at the offer: an offer the dial refuses is nothing to
        // show, and the minute that matters — do not unplug it — starts here.
        this.report({ updating: this.offeringTo })
        this.armFwStall()
        const { transfer } = this
        await new Promise((resolve) => { setTimeout(resolve, FW_DRAWS_MS).unref() })
        if (this.transfer === transfer) await transfer?.pump()
        return
      }
      case 'fw.progress':
        // Not only a progress bar: this ack IS the credit that lets the next slices go.
        if (typeof msg.written === 'number') {
          if (msg.written > this.fwAcked) {
            this.fwAcked = msg.written
            this.armFwStall()
          }
          if (msg.resend === true && this.transfer) {
            // The device dropped a slice (CRC) and wants the image again from `written`.
            await this.transfer.onResend(msg.written)
            if (this.transfer.isDone) {
              this.endFirmware('too many resends')
              this.report()
              void this.syncPets()
            }
          } else await this.transfer?.onProgress(msg.written)
        }
        return
      case 'fw.done':
        // WHETHER AN UPDATE LANDS is not something the release process can see:
        // a version is published, and after that the only evidence is the next
        // `hello` from a dial that may never have taken it.
        this.endFirmware('installed — the dial is rebooting', true)
        // Still attached from the window's side: the reboot re-greets within seconds and the fw
        // field corrects itself then. Clearing `updating` is what matters.
        this.report()
        return
      case 'fw.error':
        // The outcome is `refused`, and the dial's message only by its code or length.
        this.endFirmware(`refused: ${refusal('message')}`)
        this.report()
        // Pets that waited behind the image go now.
        await this.syncPets()
        return
      case 'pet.accept':
        // Only for the pack in flight; a stale accept for another id must not start slices of this one.
        if (this.petTransfer && str('id') === this.petTransfer.id) {
          this.armPetStall()
          await this.petTransfer.xfer.pump()
        }
        return
      case 'pet.progress':
        // The credit that lets the next slices go, exactly as fw.progress is.
        if (this.petTransfer && str('id') === this.petTransfer.id && typeof msg.written === 'number') {
          this.petTransfer.written = msg.written
          this.armPetStall()
          await this.petTransfer.xfer.onProgress(msg.written)
        }
        return
      case 'pet.done': {
        const id = str('id')
        if (!id) return
        if (this.petTransfer?.id === id) {
          this.petTransfer.xfer.finish('stored')
          this.petTransfer = null
          this.clearPetStall()
        }
        this.petHeld.add(id)
        this.petOwn.add(id)
        this.petDoneAt.set(id, Date.now())
        // The next pack, one at a time.
        await this.syncPets()
        return
      }
      case 'pet.error': {
        const id = str('id')
        const reason = str('reason') ?? 'unknown'
        if (!id) return
        // memory and busy will not change within this link; crc, version and shape would fail identically on a
        // resend of the same bytes. All are recorded and none retried until the link comes back.
        this.petErrors.set(id, reason)
        this.log(`cable: dial refused pet ${id}: ${codeOrLength(reason)}`)
        if (this.petTransfer?.id === id) {
          this.petTransfer.xfer.finish(`refused: ${codeOrLength(reason)}`)
          this.petTransfer = null
          this.clearPetStall()
        }
        // A swap near full memory: the pack we dropped may not be freed yet. Once per pack and link, free another
        // computer's pack if one is held, and offer again; a later refusal of the same pack drops nothing more. A pack
        // a spare was just dropped for gets no second drop: the dial frees that memory at its next frame.
        const tight = reason === 'memory' || reason === 'busy'
        if (tight && !this.petRetried.has(id) && this.petRoomMadeFor !== id) await this.dropSpare()
        if (tight && this.petDropSent && !this.petRetried.has(id)) {
          this.petRetried.add(id)
          const timer = setTimeout(() => {
            this.petRetryTimers.delete(timer)
            if (this.petErrors.get(id) === reason) this.petErrors.delete(id)
            void this.syncPets()
          }, PET_RETRY_MS)
          timer.unref?.()
          this.petRetryTimers.add(timer)
        }
        await this.syncPets()
        return
      }
      default:
        if (msg.t === 'chief.control' && (msg.op === 'pause' || msg.op === 'resume')) this.pauses('pause', msg.op === 'pause')
        if (this.chief && typeof msg.t === 'string' && msg.t.startsWith('chief.')) return this.chief.frame(msg)
        this.log(`cable: unhandled message '${msg.t}'`)
    }
  }

  /** A Pro or a round dial that says `chief: v5` on a computer that has Chief is told so after each welcome; one that
   *  greets anew starts from nothing. Never awaited: the greeting's own order must not wait on it. */
  private greetChief(msg: Message, keepalive: boolean): void {
    const desk = this.roundChief || (msg.board === 'pro' && msg.chief === CHIEF_V5) ? this.host.chief : undefined
    if (!desk || !keepalive) this.endChief()
    if (!desk) return
    this.chief ??= desk.connect({
      mac: String(msg.mac ?? ''),
      send: (frame) => {
        if (frame.t === 'chief.heard' && frame.over) this.pauses('over', true)
        else if (frame.t === 'chief.heard' && this.voice?.chief) this.voice.wordMs = this.voiceSegments?.soFar?.()?.listenedMs
        return this.send(frame)
      },
      sound: async (packet) => {
        if (!this.link?.isOpen || this.transfer) throw new Error(this.transfer ? 'an update has the cable' : 'the port is closed')
        await this.put(this.link, encodeCableFrame(CableType.Pcm, packet))
      },
      talking: () => this.voice ? (this.voice.chief && this.voice.line === undefined ? 'chief' : 'agent') : this.agentNotes > 0 ? 'agent' : undefined,
      words: () => {
        const words = this.voice?.chief ? this.voiceSegments?.soFar?.() : undefined
        if (!words?.text) return words
        if (isLetter(words.text) && !this.voiceSegments!.level().heard) return { ...words, text: '' }
        // There is more in it than these: they are not all of it.
        return words.isFinal && isCutShort(words.text, this.voiceSegments!) ? { ...words, isFinal: false } : words
      },
      speaks: (wordMs) => this.voiceSegments?.speaks?.(wordMs) ?? false,
      isNear: (fromMs, toMs) => this.voiceSegments?.isNear?.(fromMs, toMs) ?? true,
      isNearAnew: (fromMs) => this.voiceSegments?.isNearAnew?.(fromMs) ?? true,
      mayHaveSpoken: (fromMs, toMs) => this.voiceSegments?.mayHaveSpoken(fromMs, toMs) ?? Infinity,
      isOneBreath: (fromMs, toMs) => this.voiceSegments?.isOneBreath?.(fromMs, toMs) ?? false,
      runsIn: (toMs) => this.voiceSegments?.runsIn?.(toMs) ?? false,
      behindNear: (fromMs, toMs) => this.voiceSegments?.behindNear?.(fromMs, toMs) ?? { share: 0, isPause: false },
      loud: () => this.voiceSegments && loudnessOf(this.voiceSegments.level().loud),
      hasSpeech: () => this.voiceSegments?.level().speech ?? true,
      lines: msg.lines === 'v4',
      focus: (agentId) => {
        this.desiredFocus = agentId
        this.appFocusUnsent = false
        this.host.focus(agentId)
      },
      asleep: this.glassOn && this.host.glassState?.() === 'sleep',
      updates: this.host.firmwareFor !== undefined,
      isMute: this.isMute,
      listens: () => this.openAhead(),
      over: () => {
        this.ahead.drop()
        const owed = [...this.listsOwed]
        this.listsOwed.clear()
        this.sendLists(owed).catch((error: unknown) => this.fault(error))
      },
      lang: () => this.greetedSettings?.voiceLang ?? this.host.voiceLang(),
      log: (line) => this.log(`cable: ${line}`),
    })
    if (!keepalive) {
      this.chief.greeted()
      // Just plugged in: they may tap it next.
      if (desk.there) this.openAhead()
    }
    this.chief.ready().catch((error: unknown) => this.fault(error))
  }

  private endChief(): void {
    this.ahead.drop()
    this.chief?.close()
    this.chief = undefined
  }

  /** Offer an update if there is one, the dial is not on it, and this session has not tried it already. */
  /**
   * May this version be written to this dial at all?
   *
   * DEFENCE IN DEPTH, AND IT IS THE LAYER THAT PROTECTS THE HARDWARE. Everything above decides whether a
   * dial is ours; this decides how badly a wrong answer can hurt. An OTA writes three megabytes and
   * reboots, so a pair of daemons that disagree about ownership do not merely argue — they take turns
   * flashing the same board every fifteen seconds, which is about 700 MB an hour into a flash rated in
   * erase cycles. The device is unusable throughout, and nothing about it looks like a loop from either
   * side: each daemon sees a dial on an unexpected version and does the reasonable thing.
   *
   * `offered` alone does not cover it: that set is per SESSION, and every one of those flashes ends in a
   * reboot that starts a new one. This memory is keyed by the dial and outlives the port.
   */
  private mayOffer(mac: string, version: string): boolean {
    const key = `${mac}:${version}`
    // `written` means INSTALLED (fw.done). A refused, interrupted or stalled offer is not in it and is offered
    // again at the next hello, but every attempt is in `writeLog`, so the hourly cap still bounds the retries.
    if (this.written.has(key)) {
      this.log(`cable: firmware ${version} already written to ${mac} — not offering it again`)
      return false
    }
    const now = Date.now()
    const recent = (this.writeLog.get(mac) ?? []).filter((at) => now - at < 60 * 60 * 1000)
    if (recent.length >= FW_WRITES_PER_HOUR) {
      this.log(`cable: ${mac} has taken ${recent.length} firmware writes this hour — holding off`)
      return false
    }
    this.writeLog.set(mac, [...recent, now])
    return true
  }

  /** Close the firmware transfer. Only `installed` makes the version final; anything else may be offered again. */
  private endFirmware(reason: string, installed = false): void {
    this.transfer?.finish(reason)
    this.transfer = null
    this.offeringTo = ''
    if (this.fwStall) clearTimeout(this.fwStall)
    this.fwStall = null
    if (this.offeringKey) {
      if (installed) this.written.add(this.offeringKey)
      else this.offered.delete(this.offeringKey)
      this.imageOverAt = performance.now()
    }
    this.offeringKey = ''
    // Installed, the Pro starts again: Chief waits until it is back.
    if (!installed) this.chief?.updates(false)
  }
  /** When the last image was over, installed or not. */
  private imageOverAt = -Infinity

  /** (Re)start the no-progress timer for the image in flight; a silently aborted one would block offers and pets forever. */
  private armFwStall(): void {
    if (this.fwStall) clearTimeout(this.fwStall)
    this.fwStall = null
    const t = this.transfer
    if (!t) return
    this.fwStall = setTimeout(() => {
      this.fwStall = null
      if (this.transfer !== t) return
      this.log(`cable: firmware ${t.version} stalled for ${FW_STALL_MS / 1000} s, giving up on this transfer`)
      this.endFirmware('timed out')
      this.report()
      void this.syncPets()
    }, FW_STALL_MS)
    this.fwStall.unref?.()
  }

  /** The image for the device that greets, null for none, and Chief is told of a new Pro once that is known. */
  private askImage(runningVersion: string, mac: string, keepalive: boolean): Promise<Awaited<ReturnType<NonNullable<CableHost['firmwareFor']>>>> {
    const { chief } = this, asked = this.imageFor(runningVersion, mac, keepalive)
    if (chief && !keepalive) {
      const none = (): void => { if (this.chief === chief && !this.transfer) chief.updates(false) }
      const late = setTimeout(none, IMAGE_KNOWN_MS).unref()
      void asked.then((image) => {
        clearTimeout(late)
        if (!image) none()
      })
    }
    return asked
  }

  private async imageFor(runningVersion: string, mac: string, keepalive: boolean): ReturnType<NonNullable<CableHost['firmwareFor']>> {
    // A pack in flight also holds it back: the reader task that writes flash is busy with the pack, and the
    // next hello (every fifteen seconds) asks again.
    if (!this.host.firmwareFor || this.transfer || this.petTransfer || !runningVersion) return null
    // Chief has a minute for what waited behind one that failed. A Pro that starts again after one greets anew, not as before.
    if (this.chief && keepalive && performance.now() - this.imageOverAt < IMAGE_AGAIN_MS) return null
    // Which manifest entry this device's image comes from is decided from its own hello, never defaulted —
    // see otaKeyFor. An unknown board, a Pro or Max that does not say `ota: "v1"` and an old Player-1 Pro get none.
    const key = otaKeyFor(this.greetedHw, this.greetedBoard, this.greetedOta)
    if (!key) {
      if (!this.noChannelLogged.has(mac)) {
        this.noChannelLogged.add(mac)
        this.log(`cable: not offering firmware — board "${this.greetedBoard ?? this.greetedHw}" has no image channel`)
      }
      return null
    }
    const link = this.link
    const ask = keepalive ? this.host.firmwareFor(runningVersion, key, true) : this.host.firmwareFor(runningVersion, key)
    const candidate = await ask.catch(() => null)
    // The read takes a while (a manifest fetch, a 2.7 MB image): a session stopped or a port closed meanwhile has no dial
    // to offer it to, and a transfer started then held its 30 s stall timer past the stop (CI, 2026-12-05).
    return this.stopped || this.link !== link || !link?.isOpen ? null : candidate
  }

  private async offerImage(image: ReturnType<CableSession['askImage']>, keepalive: boolean): Promise<void> {
    const { chief, link } = this
    try { await this.offer(await image, link) } finally {
      // Nothing goes over now. One more greeting right after an image was installed is from before the Pro starts again on it.
      const isBack = !keepalive || performance.now() - this.imageOverAt > RESTART_MS
      if (this.chief === chief && !this.transfer && isBack) chief?.updates(false)
    }
  }

  private async offer(candidate: Awaited<ReturnType<CableSession['askImage']>>, link: CablePort | null): Promise<void> {
    if (this.stopped || this.link !== link || !link?.isOpen) return
    // A pet transfer may have started while that await was parked (petsChanged); never start an image beside it.
    if (this.petTransfer || this.transfer) return
    // Keyed by DIAL as well as version. Holding bare version strings made this a statement about the
    // image rather than about the board: offer 0.0.42 to one dial, swap in a second still on 0.0.41, and
    // the second was refused because that version had been offered — to someone else. It then sat on the
    // old image with nothing in the log to say why, which is how it was found.
    if (!candidate) return
    const mac = this.greetedMac ?? 'unknown'
    const offerKey = `${mac}:${candidate.version}`
    if (this.offered.has(offerKey)) return
    // The Pro drops what is said as an image begins, refuses one while a voice is open, and starts again after it.
    if (this.chief && (this.chief.hasCable || this.voice)) {
      this.log(`cable: firmware ${candidate.version} waits for the talk to end`)
      return
    }
    if (!this.mayOffer(mac, candidate.version)) return
    this.offered.add(offerKey)

    this.log(`cable: offering firmware ${candidate.version} (${candidate.image.length} B)`)
    this.chief?.updates(true)
    this.offeringTo = candidate.version
    this.offeringKey = offerKey
    this.fwAcked = 0
    this.transfer = new FirmwareTransfer(
      candidate.image,
      candidate.version,
      async (slice) => {
        if (!this.link?.isOpen) throw new Error('port closed mid-transfer')
        await this.put(this.link, encodeCableFrame(CableType.Fw, slice))
      },
      (line) => this.log(line),
      { offsets: isP4Board(this.greetedBoard) && this.greetedOta === 'v1' },
    )
    this.armFwStall()
    await this.send({ t: 'fw.offer', version: candidate.version, size: candidate.image.length, sha256: candidate.sha256 })
  }

  // ── custom pets ───────────────────────────────────────────────────────────────────────────────────

  private readPetHello(msg: Message): void {
    const was = this.petHeld
    this.petDialMax = typeof msg.pets === 'number' && Number.isFinite(msg.pets) ? Math.floor(msg.pets) : 0
    this.petsSupported = this.petDialMax >= 1
    // Each greeting forgives what was only the moment's trouble; a pack the dial found wrong stays refused.
    this.clearTransientPetErrors()
    const ids = Array.isArray(msg.petIds) ? msg.petIds.filter((v): v is string => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v)) : []
    this.petHeld = new Set(this.petsSupported ? ids : [])
    const now = Date.now()
    for (const [id, at] of this.petDoneAt) {
      if (now - at >= PET_DONE_TRUST_MS) this.petDoneAt.delete(id)
      else if (this.petsSupported && was.has(id)) this.petHeld.add(id)
    }
    // A dial that holds less than it did has rebooted under a link that stayed open: it has forgotten the
    // map too, so it is sent again.
    const shrank = [...was].some((id) => !this.petHeld.has(id))
    if (shrank) this.petMapSent = ''
    // ...and it has forgotten a transfer in flight too (it reboots without the link closing): that one is over. A
    // hello that lists the pack in flight means it was stored and its pet.done went missing.
    const t = this.petTransfer
    if (t && (shrank || this.petHeld.has(t.id))) {
      if (this.petHeld.has(t.id)) this.petOwn.add(t.id)
      t.xfer.finish(this.petHeld.has(t.id) ? 'stored' : 'dial restarted')
      this.petTransfer = null
      this.clearPetStall()
    }
  }

  private clearTransientPetErrors(): void {
    for (const [id, reason] of this.petErrors) if (PET_TRANSIENT.has(reason)) this.petErrors.delete(id)
  }

  /** What the Devices tab shows for this dial's pets. */
  petDial(): PetDialState & { errors: Record<string, string> } {
    const t = this.petTransfer
    return {
      supported: this.petsSupported,
      held: [...this.petHeld],
      sending: t ? { id: t.id, percent: t.size > 0 ? Math.min(100, Math.floor((t.written / t.size) * 100)) : 0 } : null,
      errors: Object.fromEntries(this.petErrors),
    }
  }

  /** The mapping changed on this computer: tell the dial and send what it is missing. */
  async petsChanged(): Promise<void> {
    // A different mapping is a different question: whatever was refused before may be answered otherwise now.
    this.petErrors.clear()
    await this.syncPets()
  }

  private syncPets(): Promise<void> {
    const next = this.petChain.then(() => this.runPetSync())
    this.petChain = next.catch(() => {})
    // A failed sync is this dial's log line, never a failed hello.
    return next.catch((error: unknown) => this.log(`cable: pet sync failed: ${errorKind(error)}`))
  }

  private async runPetSync(): Promise<void> {
    const store = this.host.pets?.()
    if (!store || !this.petsSupported || !this.link?.isOpen || this.greetedMac === null) return
    const plan = planPetSync(store.mapping(), [...this.petHeld], this.petOwn)
    // A held pack the mapping names is ours from now on, so it is dropped at once if the pet changes on this link.
    for (const id of this.petHeld) if (!plan.drop.includes(id) && !plan.spare.includes(id)) this.petOwn.add(id)
    const mapKey = JSON.stringify(plan.map)
    if (mapKey !== this.petMapSent) {
      this.petMapSent = mapKey
      await this.send({ t: 'pet.map', all: plan.map.all, engines: plan.map.engines })
    }
    for (const id of plan.drop) {
      this.petHeld.delete(id)
      this.petDropSent = true
      await this.send({ t: 'pet.drop', id })
    }
    // ONE transfer at a time, and never beside a firmware image: both stream into the same reader task on the dial.
    // A firmware transfer ending (fw.error here, or the reboot after fw.done and its hello) runs this again.
    if (this.petTransfer || this.transfer) return
    for (const id of plan.send) {
      if (this.petErrors.has(id)) continue
      // The newest version both sides know: a dial that says pets:1 gets the version 1 pack of the very same id.
      const pack = await store.pack(id, Math.min(this.petDialMax, PACK_VERSION)).catch((error: unknown) => {
        this.log(`cable: pet ${id} unreadable: ${errorKind(error)}`)
        this.petErrors.set(id, 'unreadable')
        return null
      })
      if (!pack || pack.length < 22) continue
      // Never a pack newer than the dial reads (or than we write): it would only be refused as 'version'.
      if (pack[4] > Math.min(this.petDialMax, PACK_VERSION)) {
        this.log(`cable: pet ${id} is pack version ${pack[4]}, the dial reads up to ${this.petDialMax}`)
        continue
      }
      if (this.petTransfer || this.transfer || !this.link?.isOpen) return
      this.log(`cable: offering pet ${id} (${pack.length} B)`)
      this.petTransfer = {
        id,
        size: pack.length,
        written: 0,
        xfer: new FirmwareTransfer(
          pack,
          id,
          async (slice) => {
            if (!this.link?.isOpen) throw new Error('port closed mid-transfer')
            await this.put(this.link, encodeCableFrame(CableType.Pet, slice))
          },
          (line) => this.log(line.replace('firmware', 'pet')),
        ),
      }
      // A full dial has no slot for it: free another computer's pack now, never ahead of an offer that may not come.
      // Set or cleared at every offer, so an earlier offer of the same pack never spares a later one its drop.
      this.petRoomMadeFor = this.petHeld.size >= MAX_PACKS && (await this.dropSpare()) ? id : null
      // The CRC-32 is the pack's own header field (offset 18), so the dial checks what it received against it.
      this.armPetStall()
      await this.send({ t: 'pet.offer', id, size: pack.length, crc: pack.readUInt32LE(18) })
      return
    }
  }

  /** Frees one slot on the dial: the first spare pack (another computer's) in the order the dial listed them. True when one went. */
  private async dropSpare(): Promise<boolean> {
    const store = this.host.pets?.()
    if (!store) return false
    const id = planPetSync(store.mapping(), [...this.petHeld], this.petOwn).spare[0]
    if (!id) return false
    this.petHeld.delete(id)
    this.petDropSent = true
    this.log(`cable: pet ${id} dropped for room`)
    await this.send({ t: 'pet.drop', id })
    return true
  }

  private clearPetStall(): void {
    if (this.petStall) clearTimeout(this.petStall)
    this.petStall = null
  }

  /** (Re)start the no-progress timer for the pack in flight; a stalled one would block firmware offers forever. */
  private armPetStall(): void {
    this.clearPetStall()
    const t = this.petTransfer
    if (!t) return
    this.petStall = setTimeout(() => {
      this.petStall = null
      if (this.petTransfer !== t) return
      this.log(`cable: pet ${t.id} stalled for ${PET_STALL_MS / 1000} s, giving up on this link`)
      t.xfer.finish('timed out')
      this.petErrors.set(t.id, 'timeout')
      this.petTransfer = null
      // The dial keeps the partial pack until told otherwise; this frees it.
      void this.send({ t: 'pet.drop', id: t.id }).catch(() => undefined)
      void this.syncPets()
    }, PET_STALL_MS)
    this.petStall.unref?.()
  }

  private onPcm(chunk: Buffer): void {
    if (!this.voice) return // audio outside a turn is a dial that restarted mid-capture
    this.voice.bytes += chunk.length
    this.voiceHeardAt = performance.now()
    if (this.voice.bytes > VOICE_MAX_BYTES) {
      this.log('cable: voice over the length cap, dropped')
      this.cancelFormVoice()
      this.cancelSearchVoice()
      this.abortVoiceSegments()
      // Its voice.end is answered "Didn't catch that" with no turn left to say so.
      this.dropRecording('too_long')
      this.voice = null
      return
    }
    this.voiceSegments?.push(chunk)
  }

  /** Stops the current recording's uploads: wherever the voice generation moves on, its words are no longer wanted. */
  private abortVoiceSegments(): void {
    this.voiceSegments?.abort()
    this.voiceSegments = undefined
  }

  /** How a voice turn ended, for the dial's usage counts. A count never changes what the dial does or is told. */
  private voiceEnded(end: VoiceEnd): void {
    try { this.host.voiceEnded?.(end) } catch (error) { this.log(`cable: voice end not counted · ${errorKind(error)}`) }
  }

  /** The person's words reached that agent. What its cards do never changes what the dial is told. After voiceEnded: a
   *  card's wait ends by its close, and the count must hold these words already to call it the dial's. */
  private spoke(agentId: string): void {
    try { this.host.spoke?.(agentId) } catch (error) { this.log(`cable: cards not closed · ${errorKind(error)}`) }
  }

  /** The words reached: the dial's rows, without the card they answered or all of that agent's, before its answer, so that
   *  both agree. Before a refusal of a card's press too: a lost frame may have left it a card that is gone, its buttons on.
   *  What the rows do never changes the answer: a person told that the words did not reach would say them again. Not
   *  [always]: when they changed alone. */
  private async rowsFirst(always = true): Promise<void> {
    try { await this.syncNeeds(always) } catch (error) { this.log(`cable: needs not sent · ${errorKind(error)}`) }
  }

  /** Clarify, pressed on a Needs you card (Diego, 2026-11-30): answered whenever its request can be named, as the dial's
   *  page waits for it. Whether one is sent at all is the host's to say. Then its agent asks again in its own app
   *  (2026-12-01), which comes forward once, whether or not the dial could be told, and after it: a slow app holds no dial. */
  private async clarify(id: string, requestId: string): Promise<void> {
    if (!requestId || Buffer.byteLength(requestId) > CLARIFY_REQUEST_MAX) return
    const link = this.link
    let answer = this.clarifies.get(requestId)
    const asks = !answer
    if (!answer) {
      answer = this.askClarify(id).then(({ agentId, ...result }) =>
        ({ frame: { t: 'clarify.result', id: dialText(id, ROW_ID_MAX), requestId, ...result }, agentId }))
      this.clarifies.set(requestId, answer)
      if (this.clarifies.size > CLARIFIES_MAX) this.clarifies.delete(this.clarifies.keys().next().value!)
    }
    const { frame, agentId } = await answer
    if (this.link === link) await this.send(frame)
    if (asks && agentId) void this.bringClarified(agentId)
  }

  /** A card's whole text, asked by a dial that says `needs` for a card of the last frame it was sent (the page on its glass
   *  and the next): its `full`, else its line, so a short card is asked no more. Read from that frame alone, so the host is
   *  asked nothing. The log says fixed words, never the id. */
  private async needsText(id: unknown): Promise<void> {
    if (!this.needs) return
    const now = performance.now()
    if (!this.paced(this.needsTextAsks, NEEDS_TEXT_PER_SECOND, now)) {
      this.logAsk('cable: needs.text · fast', now)
      return
    }
    const text = typeof id === 'string' ? this.needsDial.text(id) : undefined
    if (text === undefined) {
      this.logAsk('cable: needs.text · unknown', now)
      return
    }
    await this.send({ t: 'needs.text', id, text })
  }

  /** ✕ on a Needs you row (docs/plans/2026-12-11-pro-needs-ignore-design.md): a row of the last frame this dial was sent,
   *  cleared by the host from every dial. Nothing reaches its agent. Taken or refused as unknown, the dial is told its rows
   *  at once, as a refused Clarify is: a refused press or a lost frame never leaves it without a row that is still there.
   *  Refused as too fast, as its second ends (oweIgnores). The log says fixed words, never the id. */
  private async needsIgnore(id: unknown): Promise<void> {
    const now = performance.now()
    if (!this.paced(this.needsIgnoreAsks, NEEDS_IGNORE_PER_SECOND, now)) {
      this.logAsk('cable: needs.ignore · fast', now)
      this.oweIgnores(this.needsIgnoreAsks, now)
      return
    }
    const kind = this.needs && typeof id === 'string' ? this.needsDial.kind(id) : undefined
    const cleared = typeof id === 'string' && kind !== undefined && this.host.needsIgnore?.(id, kind) === true
    this.logAsk(`cable: needs.ignore · ${cleared ? kind : 'unknown'}`, now)
    await this.rowsFirst()
  }

  /** That agent's row with choices (#5326, #5661), which the round dial opens as a question of them: none where its
   *  question has a row of its own, which is read as it was asked. */
  private rowToPick(agentId: string): (NeedRow & { opts: readonly MenuOpt[] }) | undefined {
    if (!this.needs) return undefined
    const rows = this.host.needRows!().filter((row) => row.agentId === agentId), open = this.questionInbox.read(agentId)
    if (open.ok && rows.some(({ id, theirs = id }) => theirs === questionRowId(open.id))) return undefined
    return rows.find((row): row is NeedRow & { opts: readonly MenuOpt[] } => row.pick === true && row.opts !== undefined)
  }

  /** Send on a usage-limit menu's row (#5326), from a dial that said it picks one: a choice on a pane row of the last frame this dial was sent, which the host
   *  does (an answer to the pane goes once, whichever dial sends it). Answered as ✕ is: with the dial's rows at once, taken
   *  or refused, and those refused as too fast as their second ends, from a budget of their own. The log says fixed
   *  words, never the id. */
  private async needsPick(id: unknown, key: unknown): Promise<void> {
    const now = performance.now()
    if (!this.paced(this.needsPickAsks, NEEDS_IGNORE_PER_SECOND, now)) {
      this.logAsk('cable: needs.pick · fast', now)
      this.oweIgnores(this.needsPickAsks, now)
      return
    }
    const taken = this.picks && typeof id === 'string' && isMenuKey(key) && this.needsDial.kind(id) === 'pane'
      && this.host.needsPick?.(id, key) === true
    this.logAsk(`cable: needs.pick · ${taken ? key : 'unknown'}`, now)
    await this.rowsFirst()
  }

  /** Status or Needs me on a Pro's held pet (#5643): its fixed prompt typed to that agent as the Pro's own words go, by
   *  sendTurn, and answered `ask.done`. Taken only as `{t, agentId, ask}`, after a welcome that named `ask`, for an agent of
   *  the list this dial was sent, and once an agent in ASK_REPEAT_MS, from the ask taken, held as long as its words are on
   *  their way (a pane can hold them well past it), ASK_SEND_MAX_MS at most: a double tap types it once. Words refused or
   *  thrown keep it too: a pane that did not answer and an outside source refuse words they may have typed. Refused past
   *  ASKS_PER_SECOND, before that welcome, from a dial not told, of another shape, or with an agentId past
   *  ASK_AGENT_ID_MAX, it is answered nothing, as the dial asked nothing this session reads. A port closed while it is on its way is answered nothing either, as form
   *  and Clarify are: a dial plugged in again asked nothing. Each is counted by the host with no id: never the agent, its
   *  name or the words. */
  private async ask(msg: Message): Promise<void> {
    const { agentId, ask } = msg
    const kind = ask === 'status' || ask === 'needs' ? ask : undefined
    const now = performance.now()
    if (!this.paced(this.asks, ASKS_PER_SECOND, now) || !kind || typeof agentId !== 'string'
      || Buffer.byteLength(agentId) > ASK_AGENT_ID_MAX || Object.keys(msg).length !== 3 || !this.asksOn) {
      this.countAsk(kind, 'refused')
      return
    }
    for (const [id, at] of this.askedAt) if (now - at >= ASK_REPEAT_MS) this.askedAt.delete(id)
    const link = this.link
    let ok = false
    if (this.lastRing.some((a) => a.id === agentId) && !this.askedAt.has(agentId)) {
      this.askedAt.set(agentId, Infinity)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), ASK_SEND_MAX_MS) })
        const sent = await Promise.race([this.host.sendTurn(agentId, ASK_PROMPTS[kind], undefined, this.tell), late])
        if (sent === 'late') this.log('cable: ask → late')
        else ok = !sent || sent.ok
      } catch (error) { this.log(`cable: ask → failed · ${errorKind(error)}`) } finally { clearTimeout(timer) }
      this.askedAt.set(agentId, now)
    }
    this.countAsk(kind, ok ? 'sent' : 'refused')
    if (this.link === link) await this.send({ t: 'ask.done', agentId, ask: kind, ok })
  }

  /** The presses refused as too fast at [now], by [asks], are answered once, with the dial's rows, when their second ends
   *  and a press is taken again: each answered at once let a dial that loops have the daemon build and queue a frame of up
   *  to 7,936 B for every press, some 2,000 a second (review of #5179). One timer at most, and none while no press is
   *  refused: it answers ✕'s and Send's alike. */
  private oweIgnores(asks: readonly number[], now: number): void {
    if (this.ignoresOwed) return
    this.ignoresOwed = setTimeout(() => {
      this.ignoresOwed = undefined
      void this.rowsFirst()
    }, asks[0] + 1_000 - now)
    this.ignoresOwed.unref?.()
  }

  /** The answer owed to presses refused as too fast goes with the dial, or the session. */
  private endIgnores(): void {
    clearTimeout(this.ignoresOwed)
    this.ignoresOwed = undefined
  }

  /** Whether a dial's ask at [now] is taken: at most [perSecond] of [asks] a second. One refused is not kept, so a dial
   *  that loops is taken again a second after its last taken. */
  private paced(asks: number[], perSecond: number, now: number): boolean {
    if (asks.length === perSecond && now - asks[0] < 1_000) return false
    asks.push(now)
    if (asks.length > perSecond) asks.shift()
    return true
  }

  /** A line about a dial's asks, at most once a second each: a dial that loops writes no more. */
  private logAsk(line: string, now: number): void {
    if (this.seldom(line, now)) this.log(line)
  }

  /** A Pro's ask told to the host to count: each sent, as the measure, which ASKS_PER_SECOND bounds; a refused one at most
   *  once a second, as logAsk's lines, so a dial that loops writes no more. */
  private countAsk(kind: AskKind | undefined, outcome: 'sent' | 'refused'): void {
    if (outcome === 'refused' && !this.seldom(askLine(kind, outcome), performance.now())) return
    this.host.asked?.(kind, outcome)
  }

  /** Whether [line] was last written a second or more before [now]: it is taken as written at [now]. */
  private seldom(line: string, now: number): boolean {
    if (now - (this.asksLogged.get(line) ?? -Infinity) < 1_000) return false
    this.asksLogged.set(line, now)
    return true
  }

  /** What came of it is the log's alone: Clarify was sent. */
  private async bringClarified(agentId: string): Promise<void> {
    try {
      const opened = await this.host.bringAgent?.(agentId)
      if (opened === undefined) return
      this.log(`cable: clarify open → ${opened === true ? 'ok' : opened === false ? 'not opened' : 'superseded'}`)
    } catch (error) {
      this.log(`cable: clarify open → failed · ${errorKind(error)}`)
    }
  }

  /** What became of it: never a throw. Its agent's own words for a refusal go to the dial and not to the log. */
  private async askClarify(id: string): Promise<{ ok: boolean; message?: string; agentId?: string }> {
    const now = performance.now()
    if (!NOTICE_CARD_ID.test(id) || now - this.clarifiedAt < CLARIFY_EVERY_MS) return { ok: false, message: NOT_SENT }
    this.clarifiedAt = now
    let sent: ClarifyOutcome | undefined
    try {
      sent = await this.host.clarify?.(id, this.tell)
    } catch (error) {
      // It may have reached its agent.
      this.log(`cable: clarify → failed · ${errorKind(error)}`)
      return { ok: false, message: 'Could not send. Check the terminal before trying again.' }
    }
    this.log(`cable: clarify → ${sent?.ok ? 'sent' : 'refused'}`)
    await this.rowsFirst()
    return sent?.ok ? { ok: true, agentId: sent.agentId } : { ok: false, message: dialText(sent?.message || NOT_SENT, CLARIFY_LINE_MAX) }
  }

  /** The current recording is over and its words are wanted no more: the dial's abort, or [code], why it failed. */
  private abortRecording(code?: DialVoiceFailure): void {
    // Nothing else of theirs ends with what they said to Chief.
    if (this.voice?.chief) {
      this.dropRecording(code, code === undefined)
      this.abortVoiceSegments()
      this.voice = null
      return
    }
    if (this.chiefNote?.uploadId === this.voiceUploadId) {
      this.chiefNote.isDropped = true
      this.chief?.dropped()
      return
    }
    if (this.voiceDraftCreation?.uploadId === this.voiceUploadId) {
      this.voiceDraft.cancelCreation(this.voiceDraftCreation.id)
      this.voiceDraftCreation = undefined
    }
    this.cancelFormVoice()
    this.cancelSearchVoice()
    if (this.voice?.selectionId && this.voice.agentId) void this.host.selectPassage?.({
      op: 'cancel', agentId: this.voice.agentId, selectionId: this.voice.selectionId })
    this.dropRecording(code)
    this.voiceGeneration++
    this.abortVoiceSegments()
    this.voice = null
    this.voiceCarryId = undefined
  }

  /** The dial starts a new session, which it asks its machines in, with its port open all along: a recording it was
   *  making went with its restart, or with a cable lost for a moment (#6430). One whose audio still comes goes on. Never
   *  on a hello alone, which it sends every 15 s, recording or not. */
  private dropLostRecording(): void {
    if (!this.voice) return
    const generation = this.voiceGeneration, heard = this.voiceHeardAt
    if (performance.now() - Math.max(this.voiceOpenedAt, heard) >= VOICE_LOST_MS) return this.loseRecording()
    // Its last audio may have come with the new session: the next second tells.
    setTimeout(() => {
      if (!this.voice || generation !== this.voiceGeneration || heard !== this.voiceHeardAt) return
      // A throw out of a timer would end the whole devices process.
      try { this.loseRecording() } catch (error) { this.fault(error) }
    }, VOICE_LOST_MS).unref()
  }

  private loseRecording(): void {
    this.log('cable: voice ended · the dial started anew while recording')
    this.abortRecording('unlisted')
    const link = this.link, generation = this.voiceGeneration
    setTimeout(() => {
      // Not over a newer recording, which the person would take it for.
      if (link !== this.link || generation !== this.voiceGeneration) return
      void this.toast({ kind: 'voice_lost' }).catch((error: unknown) => this.fault(error))
    }, VOICE_LOST_SAY_MS).unref()
  }

  /** Chief's recording [turn] ends here as its voice.end would, once no sound came for CHIEF_SILENT_MS: one timer a recording, not one a
   *  frame of sound. */
  private watchChiefSound(turn: VoiceTurn): void {
    // A computer that stood still for as long has their sound in the port, unread: only time in which it ran counts, so a look that comes late looks once more (2026-12-30: "How").
    let due = 0, since = 0
    const look = (ms: number): void => { due = performance.now() + ms; setTimeout(check, ms).unref() }
    const check = (): void => {
      if (this.voice !== turn) return
      if (performance.now() - due > LOOK_LATE_MS) since = performance.now()
      const quiet = performance.now() - Math.max(this.voiceOpenedAt, this.voiceHeardAt, since)
      if (quiet < CHIEF_SILENT_MS) return look(CHIEF_SILENT_MS - quiet)
      this.log('cable: Chief\'s recording ended here · no sound for 2 s, its voice.end lost')
      this.chief?.recorded(undefined)
      // A throw out of a timer would end the whole devices process.
      this.finishVoice().catch((error: unknown) => this.fault(error))
    }
    look(CHIEF_SILENT_MS)
  }

  /** A recording whose voice.end never came ends here, its one end said: a newer recording, an abort ([isTheirs]: the person's), a cancelled
   *  carry, the port closing or the length cap took it. A voice.end already taken says its own (finishVoice). */
  private dropRecording(code?: DialVoiceFailure, isTheirs = false): void {
    const turn = this.voice
    if (turn?.chief) this.chief?.dropped(isTheirs)
    const refused = this.voiceRefusal?.generation === this.voiceGeneration ? this.voiceRefusal : undefined
    if (!turn && !refused) return
    const agentId = turn?.agentId ?? refused?.agentId
    const end: VoiceEnd = turn && otherVoice(turn) ? { outcome: 'other' }
      : code ? { outcome: 'failed', code, agentId } : { outcome: 'cancelled', agentId }
    this.voiceEnded(end)
  }

  private async finishVoice(review = false): Promise<void> {
    // Only a turn's own: with no turn, the field holds a recording an earlier voice.end is still transcribing.
    const segments = this.voice ? this.voiceSegments : undefined
    // Read before the answer takes them: whether this voice.end ends a turn, and whether its words are for an agent.
    const turn = this.voice
    const refused = this.voiceRefusal?.generation === this.voiceGeneration ? this.voiceRefusal : undefined
    const before = this.chiefNote
    let note: ChiefNote | undefined, isOver = (): void => {}
    if (turn?.chief) {
      // Its own from here on.
      this.voiceSegments = undefined
      this.chiefEnded = this.voiceUploadId
      note = this.chiefNote = { uploadId: this.voiceUploadId, talk: turn.talk ?? null, ...(turn.line !== undefined && { to: turn.line }), over: new Promise((resolve) => { isOver = resolve }), before }
    }
    const isAgents = turn !== null && !note
    if (isAgents) this.agentNotes++
    // A voice.end with no turn ends none: its recording's end was said already.
    let ended = !turn && !refused
    const other = review || (!!turn && otherVoice(turn))
    // Said once, as soon as it is decided: the agent's turn the words start may come before the dial is answered.
    const end = (decided: VoiceEnd) => {
      if (ended) return
      ended = true
      this.voiceEnded(other ? { outcome: 'other' } : decided)
    }
    try {
      await this.whileSending(() => this.answerVoice(segments, review, end, note))
    } catch (error) {
      // This daemon's own error, not the person's cancel.
      end({ outcome: 'failed', code: 'unlisted', agentId: turn?.agentId })
      throw error
    } finally {
      // Every way out that did not use the transcript stops the uploads; once finish() has settled this does nothing.
      segments?.abort()
      if (this.voiceSegments === segments) this.voiceSegments = undefined
      isOver()
      if (this.chiefNote === note) this.chiefNote = undefined
      if (isAgents) this.agentNotes--
      // An exit that decided nothing returned because a newer recording, an abort or the port closing took the turn:
      // the words reached no agent.
      end({ outcome: 'cancelled', agentId: turn?.agentId })
    }
  }

  private async answerVoice(segments: VoiceRecording | undefined, review: boolean,
    decide: (end: VoiceEnd) => void, note?: ChiefNote): Promise<void> {
    const arrived = performance.now()
    const spoken = Date.now()
    const turn = this.voice
    const generation = this.voiceGeneration
    const uploadId = this.voiceUploadId
    const tell: DeviceTell = uploadId ? { ...this.tell, message: uploadId } : this.tell
    const chief = this.chief
    const isNewest = () => generation === this.voiceGeneration
    const current = () => note ? !note.isDropped && this.chief === chief : isNewest()
    // Nor does a note to Chief end what they opened after it.
    const cancelOthers = () => {
      if (note) return
      this.cancelFormVoice()
      this.cancelSearchVoice()
    }
    const reply = (message: Message, logged = `"${String(message.message)}"`) => {
      // Every way a turn ends in an error is logged, with the words the dial shows: several ended silently (Diego, 2026-11-04).
      if (message.t === 'voice.error' && current()) this.log(`cable: voice → error ${logged}`)
      if (!current()) return Promise.resolve(false)
      if (note && message.t === 'voice.error') return toChief('')
      const frame = { ...message, ...(uploadId ? { uploadId } : {}) }
      if (isNewest()) this.voiceAnswer = { frame, at: performance.now() }
      return this.send(frame)
    }
    const theirs = note?.to === undefined ? chief?.theirs(true) : undefined, doubted = note?.to === undefined ? chief?.doubted() : undefined
    /** A note to Chief is over on the Pro with no word of it on the glass, and what it says goes to Chief, in the order it was
     *  said: '' when nothing was made out of it, whatever the reason. [unsure]: the words of it that are doubted. */
    const toChief = async (words: string, unsure?: string[], tooMany = false): Promise<boolean> => {
      const ms = performance.now() - arrived
      clearTimeout(opens)
      await note?.before?.over
      // Nothing on the Pro waits for a note.
      const sent = note?.to !== undefined || note?.isLate || await isOver()
      if (!current()) return sent
      if (missed) chief?.notHeard(missed.why, { until: missed.until })
      const level = segments?.level(), loud = level && loudnessOf(level.loud), said = theirs?.(words, !!segments?.isOther) ?? words
      if (note?.to !== undefined) chief?.noteSaid(note.talk, words, { ms, loud, spokenMs: level?.spoken ?? 0, isHeard: level?.heard ?? false })
      else chief?.heard(said, ms, note?.known, doubted?.(said, !!segments?.isOther) ?? unsure, note?.isLate, loud, note?.talk, tooMany)
      chief?.tellsWhy()
      return sent
    }
    /** Why no word of it was made out, where nobody could: Chief says it. */
    let missed: { why: 'limit' | 'away'; until?: number } | undefined
    const isOver = () => reply({ t: 'voice.transcript', agentId: '', text: '', routeId: '' })
    /** They said something, no word of it has shown, and one is still looked for, which may take two seconds: the Pro is told that
     *  it is over, and its microphone opens meanwhile, so that what they add is heard. But as a talk begins, what waits is brought. */
    let opens: NodeJS.Timeout | undefined
    const openEarly = () => {
      if (!note || !current() || chief?.isPast(note.talk)) return
      chief?.unheard()
      if (!chief?.mayOpen || chief.leads()) return
      note.isLate = true
      void isOver()
      chief?.listensOn()
    }
    this.voice = null
    /** [words] are not all of it, by how long they spoke. */
    const isShort = (words: string | undefined) => !!words && !!segments && isCutShort(words, segments)
    /** Nor can so little sound have said so much: the recognizer made it up. What is said to an agent on LIVE goes to it as it was made out. */
    const isMadeUp = (words: string | undefined) => !!words && !!segments && note?.to === undefined && isTooMany(words, segments.mayHaveSpoken())
    /** They spoke on in the pause for which it was ended. */
    const isCutOff = () => turn?.pause !== undefined && (segments?.spokenFrom(turn.pause.fromMs, turn.wordMs) ?? 0) > CUT_OFF_MS
    // Words that are known already are told now, but behind those of a note before it, and not where they are not all.
    if (note?.to === undefined && note && !note.before && !isCutOff() && !isShort(segments?.soFar?.()?.text) && !isMadeUp(segments?.soFar?.()?.text)) note.known = chief?.ended()
    const isVoice = note !== undefined && chief?.hasVoice === true
    const refusal = this.voiceRefusal?.generation === generation ? this.voiceRefusal : undefined
    this.voiceRefusal = undefined
    if (refusal) {
      decide({ outcome: 'failed', code: refusal.code, agentId: refusal.agentId })
      if (refusal.rows) await this.rowsFirst()
      await reply({ t: 'voice.error', message: refusal.message }); return
    }
    if (turn?.draft && (!turn.draft.pin || !this.voiceDraft.current(turn.draft.pin))) {
      await reply({ t: 'voice.error', message: 'That draft changed. Review it again.' }); return
    }
    if (turn?.question && (!turn.question.pin || !this.questionInbox.canSpeak(turn.question.pin) ||
        !this.host.canSpeakQuestion?.(turn.question.pin.agentId))) {
      await reply({ t: 'voice.error', message: 'This question changed. Open it again.' })
      return
    }
    if (turn?.carry && !turn.carry.ok) {
      decide({ outcome: 'failed', code: 'unlisted', agentId: turn.agentId })
      await reply({ t: 'voice.error', message: turn.carry.error })
      return
    }
    const searchPin = await turn?.search?.pin
    if (!current()) return
    if (turn?.search && (!searchPin?.ok || !turn.search.command)) {
      this.cancelSearchVoice()
      await reply({ t: 'voice.error', message: searchPin && !searchPin.ok ? searchPin.error : 'Choose the passage again.' }); return
    }
    const formPin = await turn?.form?.pin
    if (!current()) return
    if (formPin && (!formPin.ok || !formPin.active || !formPin.canQuery)) {
      this.cancelFormVoice()
      await reply({ t: 'voice.error', message: formPin.error || 'Open the field and try again.' })
      return
    }
    const selection = await turn?.selection
    if (turn?.selectionId && turn.agentId) void this.host.selectPassage?.({
      op: 'cancel', agentId: turn.agentId, selectionId: turn.selectionId })
    if (!current()) return
    if (selection && (!selection.ok || !selection.text)) {
      decide({ outcome: 'failed', code: 'unlisted', agentId: turn?.agentId })
      await reply({ t: 'voice.error', message: selection.ok ? 'Choose the text again.' : selection.error })
      return
    }
    if (!turn || turn.bytes === 0 || !segments) {
      decide({ outcome: 'failed', code: 'no_audio', agentId: turn?.agentId })
      cancelOthers()
      await reply({ t: 'voice.error', message: "Didn't catch that" })
      return
    }

    const seconds = turn.bytes / (turn.rate * 2)
    this.log(`cable: voice ${seconds.toFixed(1)}s (${Math.round(turn.bytes / 1024)} KB) → stt`)

    const isWordless = segments.soFar?.()?.text === ''
    // Numbers only: how many segments went up while the person talked, and how long Done waited for the rest.
    const finished = segments.finish(isVoice).finally(() => {
      const { segments: uploaded, early, retries } = segments.counts()
      this.log(`cable: voice segments=${uploaded} early=${early} retries=${retries} ` +
        `tail=${Math.round(performance.now() - arrived)}ms`)
    })
    // The one before it may be looked for still: unless it was opened after too, its words are answered next.
    // Not for a note, whose microphone only a press opens.
    if (note && note.to === undefined && (!note.before || note.before.isLate) && isWordless && (isVoice || segments.level().heard)) opens = setTimeout(openEarly, NO_WORD_MS)
    // One line per turn, numbers only: whether an empty transcript was silence on the dial or words the
    // transcriber missed, and for which agent (OPENHARNES-18); and whether it went to transcription at all, as a short
    // recording with no speech in it does not (voiceSegments.ts). No audio and no text. The level is read once the
    // words are in: a stream that failed after the end reads today's path's (voiceStream.ts).
    const logTurn = (level: RecordingLevel, transcript: string) => this.log(`cable: voice turn agent=${turn.line ?? (turn.chief ? CHIEF : turn.agentId ?? 'none')} ` +
      `cmd=${turn.cmd || 'none'} lang=${turn.lang} sr=${turn.rate} peak=${level.peak} rms=${level.rms} ` +
      `clip=${level.clip} heard=${level.heard ? 1 : 0} speech=${level.speech ? 1 : 0} ` +
      `voice=${level.voice} floor=${level.floor} ${turn.chief ? `loud=${level.loud} spoken=${level.spoken} may=${segments.mayHaveSpoken()} after=${segments.spokenAfter?.() ?? 0} ended=${turn.pause?.by ?? 'else'} cut=${isCutOff() ? 1 : 0} ` : ''}gain=${level.gain} ` +
      `sent=${segments.counts().segments > 0 ? 1 : 0} transcript=${transcript}`)
    let transcript: string
    try {
      transcript = await finished
    } catch (err) {
      logTurn(segments.level(), 'failed')
      // Any error's message can hold another program's words (a provider's, a proxy's page), and only a DeviceLine is
      // this daemon's own: the dial shows that line or a fixed one, and the log names only the kind (#5352).
      const { line, kind } = shownLine(err, VOICE_FAILED)
      // An abort stops the uploads as well: that turn ends cancelled, not failed.
      if (current()) {
        this.log(`cable: voice stt failed kind=${kind}`)
        decide({ outcome: 'failed', code: 'transcribe_failed', agentId: turn.agentId })
        cancelOthers()
      }
      if (err instanceof VoiceLimit) missed = { why: 'limit', until: err.until }
      else if (segments.level().speech) missed = { why: 'away' }
      await reply({ t: 'voice.error', message: line })
      return
    }
    const level = segments.level()
    logTurn(level, String(transcript.length))
    if (!current()) return
    // A note that nobody ended, with the room behind it: how far it is theirs is known of the words that were followed, and nobody else is asked.
    const followed = note?.to === undefined ? undefined : chief?.followed(note.talk)
    transcript ||= followed ?? ''
    // Speech the transcriber returned nothing for: sent once more as the dial recorded it, unraised,
    // when it went up raised (#5173: Diego's 6 s Vietnamese Reply, heard=1 gain=4 transcript=0) or when the answer offered
    // the backend's fallback, which it then asks for (#5574). One that went up as it came with none offered, here or in
    // a stream before it, is not, as it would be the same request (#5340). Lengths only in the log.
    const retry = !transcript && (level.speech || turn.chief) ? segments.again(turn.chief ? CHIEF_RETRY_MS : VOICE_RETRY_BY_MS - (performance.now() - arrived)) : undefined
    let isSecond = retry !== undefined
    if (retry) {
      const again = await retry
      transcript = again.text
      // How it ended: a cut at the deadline or an abort is not the transcriber's miss.
      this.log(`cable: voice retry · ${again.end === 'answered' ? `transcript=${transcript.length}` : again.end}`)
      if (!current()) return
    }
    if (note && isLetter(transcript) && !level.heard) transcript = ''
    // Words that are far too few for what was said never count as they are: a "Yes, but not today." was "Yes," to the first transcriber.
    // The second one hears all of it; where it knows no better, each word is doubted, and Chief asks back.
    let isDoubted = false
    if (note && transcript && followed === undefined && (retry ? isTooFew(transcript, level.spoken) : isShort(transcript))) {
      const again = retry ? undefined : await segments.again(CHIEF_RETRY_MS, true)
      if (!retry) this.log(`cable: voice too few · ${!again ? 'nobody else to ask' : again.end === 'answered' ? `transcript=${again.text.length}` : again.end}`)
      if (!current()) return
      // Somebody spoke behind those that were known: no more letters are no more words.
      isDoubted = !again?.text || isTooFew(again.text, level.spoken) || lettersOf(again.text) <= lettersOf(transcript)
      if (again?.text) { transcript = again.text; isSecond = true }
    }
    // "Yes" may have been "Yes, but …": nobody has the rest, so Chief asks back.
    isDoubted ||= isCutOff()
    const tooMany = !!note && isMadeUp(transcript)
    if (tooMany) transcript = ''
    if (!transcript) {
      // Speech with no word in the transcript is the transcriber's miss (language, noise, clipping), not a press with
      // nothing said; that one is told apart at a second, under which segments upload none (voiceSegments.ts, #6372).
      decide({ outcome: 'failed', code: level.speech ? 'speech_no_words' : seconds < 1 ? 'too_short' : 'silent', agentId: turn.agentId })
      cancelOthers()
      // Two seconds of speech to Chief came back as no word, and they heard nothing (2026-12-31): it asks for them once more. A cough, or one word, is shorter.
      // Where nobody spoke there is nothing to ask for: a sound of which it made words up is no word.
      if (level.speech && (tooMany || (note && note.to === undefined && level.spoken >= CHIEF_UNREAD_MS))) await toChief('', undefined, true)
      else await reply({ t: 'voice.error', message: "Didn't catch that" })
      return
    }

    if (note) {
      // Asked for once more, they are another transcriber's, which doubts none.
      await toChief(transcript, isDoubted ? transcript.split(/\s+/) : isSecond ? undefined : segments.unsure())
      return
    }
    if (turn.search) {
      // Speech service punctuation is not part of a remembered phrase. Preserve
      // all internal punctuation (paths, identifiers, and code) literally.
      const query = transcript.replace(/[.!?]$/, '').trim()
      if (!query || Buffer.byteLength(query, 'utf8') > 120 || /[\x00-\x1f\x7f-\x9f]/.test(query)) {
        this.cancelSearchVoice()
        await reply({ t: 'voice.error', message: 'Say a short phrase to find.' }); return
      }
      const result = await this.host.selectPassage!({ ...turn.search.command!, op: 'search', query })
        .catch(() => ({ ok: false, error: 'Search did not finish. Try again.' } as const))
      if (!current()) return
      if (!result.ok) { this.cancelSearchVoice(); await reply({ t: 'voice.error', message: result.error }); return }
      this.voiceSearch = undefined
      await reply({ t: 'voice.search', agentId: turn.search.command!.agentId, ...result }); return
    }
    if (turn.draft) {
      const state = this.voiceDraft.edit(turn.draft.pin!, transcript)
      if (!state.ok) { await reply({ t: 'voice.error', message: state.error }); return }
      await reply({ t: 'voice.draft', ...state }); return
    }
    if (turn.question) {
      const pin = turn.question.pin!
      const draft = this.host.canSpeakQuestion?.(pin.agentId) ? this.questionInbox.draft(pin, transcript)
        : { ok: false as const, error: 'Use the terminal to answer this question.' }
      if (!draft.ok) { await reply({ t: 'voice.error', message: draft.error }); return }
      await reply({ t: 'voice.question', agentId: pin.agentId, token: pin.token,
        questionIndex: pin.index, draftId: draft.draftId, text: draft.text })
      return
    }

    if (turn.form) {
      const command = turn.form.command
      if (!command || transcript.length > 240) {
        this.cancelFormVoice()
        await reply({ t: 'voice.error', message: 'Say a short harness or project name.' })
        return
      }
      const result = await this.host.form!({ ...command, op: 'query', text: transcript })
        .catch(() => ({ ok: false, active: false, error: 'Search did not finish. Try again.' }))
      if (!current()) return
      this.cancelFormVoice()
      await reply({ t: 'voice.form', formId: command.formId, ...result })
      return
    }

    // Named an agent: the dial was on a tile and there is nothing to decide.
    let agentId = turn.agentId
    let agentName = turn.reply?.name ?? ''
    // The single ring, never the shown app's: who a voice turn may reach must not hang on the app in front, and the
    // backend routing over these candidates must not learn which app that is.
    const agents: CableAgent[] = turn.reply ? [] : await this.host.listAgents()
    if (!current()) return
    if (review && !agentId) {
      await reply({ t: 'voice.error', message: 'Choose a recipient before drafting.' }); return
    }
    if (!agentId) {
      // Only Harness agents the dial may talk to: the router sends each one's id and name to the backend, and nothing of
      // an agent outside Harness leaves this computer, though it may take voice (an Orca handle, its mod's poll). Taken
      // with the list, before the window decides: an entry that drops meanwhile is no longer known as outside.
      const routable = agents.filter((a) => !this.lacks(a.id, 'v') && !this.outsideHarness(a.id))
      // NOBODY NAMED, SO THE WINDOW DECIDES. It opens its palette with these words already in the field
      // and runs the route a typed task would have run — the same fifteen candidates, the same trimmed
      // recaps, the same threshold, and the same picker when the answer is not good enough to act on.
      //
      // The window DELIVERS what it picks, so there is nothing left to send here: a `sent` outcome is
      // already on its way to an agent, and calling sendTurn on it would deliver the sentence twice.
      // Taken before: the window answers only after it delivered, by when the agent's turn may have started.
      const since = Date.now()
      const inWindow = this.host.routeInWindow
        ? await this.host.routeInWindow(transcript, turn.cmd)
        : ({ t: 'unavailable' } as const)
      // Sent whatever happened here meanwhile: an abort or a newer recording does not take back what the window delivered.
      if (inWindow.t === 'sent') {
        decide({ outcome: 'sent', agentId: inWindow.agentId, since, spoken, ...heardOf(turn) })
        this.spoke(inWindow.agentId)
        if (this.wantsNeeds) await this.rowsFirst(false)
      }
      if (!current()) return
      if (inWindow.t === 'sent') {
        this.log(`cable: the window routed the spoken task → ${inWindow.agentId.slice(0, 8)}`)
        await reply(this.withinCap({
          t: 'voice.transcript',
          routeId: '',
          text: transcript,
          agentId: inWindow.agentId,
          // Only a name the DIAL's own list knows: it draws this, and an agent the window reached on a
          // machine the carousel has not been told about yet has no tile here to put a name on. The ring
          // that follows the window's focus brings both along a moment later.
          agentName: agents.find((a) => a.id === inWindow.agentId)?.name ?? '',
          needsConfirm: false,
        }))
        return
      }
      if (inWindow.t === 'cancelled') {
        // A person closed the palette. Nothing was sent and nothing should be — but the dial is still
        // showing the sending overlay, so it has to be told, or it sits there until its own watchdog.
        decide({ outcome: 'cancelled' })
        await reply({ t: 'voice.error', message: 'Cancelled in the window' })
        return
      }
      if (inWindow.t === 'abandoned') {
        // It took the words and went quiet. Routing here now would race a pick that may still be coming,
        // and two turns from one sentence is worse than none — so say where the words went instead.
        decide({ outcome: 'failed', code: 'window_busy' })
        await reply({ t: 'voice.error', message: 'Still waiting on the window' })
        return
      }
      try {
        const decision = await this.host.route(transcript, routable)
        if (!current()) return
        agentId = decision.agentId
        // The router's reason paraphrases the spoken sentence, so the log keeps only the pick and how sure it was.
        this.log(`cable: routed → ${agentId} (confidence ${decision.confidence.toFixed(2)})`)
      } catch (err) {
        // The router's error can carry a model provider's words: only a DeviceLine's reach the dial (#5352).
        const { line, kind } = shownLine(err, VOICE_FAILED)
        if (current()) this.log(`cable: voice route failed kind=${kind}`)
        decide({ outcome: 'failed', code: 'route_failed' })
        await reply({ t: 'voice.error', message: line })
        return
      }
    }
    agentName = agents.find((a) => a.id === agentId)?.name ?? agentName

    if (!agentId) {
      decide({ outcome: 'failed', code: 'no_agent' })
      await reply({ t: 'voice.error', message: 'No harness to send that to' })
      return
    }
    const instruction = turn.cmd ? `/${turn.cmd} ${transcript}` : transcript
    const carried = turn.carry?.ok ? turn.carry.passage : undefined
    // An explicit target that vanished never becomes an inferred recipient. Looked for in the list this dial holds: on an
    // app's ring with a window open, its agent is on no tile of the window's tab.
    if (carried) {
      const held = (await this.agentSnapshot()).agents
      if (!current()) return
      if (!held.some(a => a.id === agentId)) {
        decide({ outcome: 'failed', code: 'no_agent', agentId })
        await reply({ t: 'voice.error', message: 'That recipient is no longer available. Choose it again.' })
        return
      }
    }
    if (review) {
      const recipient = agentId
      const state = this.voiceDraft.create({ agentId: recipient, name: agentName || 'Harness', text: transcript,
        context: carried ? `With text from ${carried.sourceName}` : selection?.ok && selection.text ? 'With selected text' : '',
        carryId: carried?.id,
        submit: words => this.whileSending(async () => {
          const edited = turn.cmd ? `/${turn.cmd} ${words}` : words
          const text = carried ? withCarriedPassage(edited, carried)
            : selection?.ok && selection.text ? withSelectedPassage(edited, selection.text) : edited
          // Taken before, as a voice's is below.
          const since = Date.now()
          const result = await (turn.reply ? this.host.sendReply!(turn.reply.pin, text, tell)
            : this.host.sendTurn(recipient, text, undefined, tell))
          if (result && !result.ok) return { ok: false, error: result.message ?? 'Could not reach that harness. Check its connection.' }
          this.voiceEnded({ outcome: 'draft_sent', agentId: recipient, since, ...(turn.reply && { card: true }), ...lateOf(result) })
          if (!turn.reply) this.spoke(recipient)
          if (carried) this.passageCarry.clear(carried.id)
          if (turn.reply) await this.rowsFirst()
          else if (this.wantsNeeds) await this.rowsFirst(false)
          return { ok: true }
        }) })
      if (!state.ok) { await reply({ t: 'voice.error', message: state.error }); return }
      this.voiceDraftCreation = { uploadId, id: state.id }
      await reply({ t: 'voice.draft', ...state }); return
    }
    const text = carried ? withCarriedPassage(instruction, carried)
      : selection?.ok && selection.text ? withSelectedPassage(instruction, selection.text) : instruction
    // Another app's words name its agent by the name the person gave its session or the folder it runs in, which no log
    // line carries: only the app is logged. Decided before the words go: a window that opens or an entry that drops
    // while they are on their way leaves the list without the agent by the time it refuses. A card's agent is another
    // app's always, which a dial on a window's tab has no name of.
    const refusedIn = this.outsideHarness(agentId) ? `(refused in ${this.hostName(agentId)})` : turn.reply && '(refused)'
    // Taken before: a send can return after its words started the turn (`codex queue` exits after an idle Codex began it).
    const since = Date.now()
    let submitted: void | SendOutcome
    try {
      submitted = await (turn.reply ? this.host.sendReply!(turn.reply.pin, text, tell)
        : this.host.sendTurn(agentId, text, undefined, tell))
      if (submitted && !submitted.ok) {
        decide({ outcome: 'failed', code: 'refused', agentId })
        await reply({ t: 'voice.error', message: submitted.message ?? (carried
          ? 'Could not reach that harness. Your carried text is still here.'
          : 'Could not reach that harness. Check its connection and try again.') }, refusedIn)
        return
      }
    } catch (_) {
      decide({ outcome: 'failed', code: 'send_failed', agentId })
      await reply({ t: 'voice.error', message: 'Could not send. Check the terminal before trying again.' })
      return
    }
    decide({ outcome: 'sent', agentId, since, spoken, ...(turn.reply && { card: true }), ...lateOf(submitted), ...heardOf(turn) })
    if (!turn.reply) this.spoke(agentId)
    if (turn.agentId && !turn.reply && !turn.cmd && !carried && !selection) this.chief?.noted(agentId, transcript)
    if (carried) {
      this.passageCarry.clear(carried.id)
      this.voiceCarryId = undefined
    }
    if (turn.reply) await this.rowsFirst()
    else if (this.wantsNeeds) await this.rowsFirst(false)
    await reply(this.withinCap({ t: 'voice.transcript', routeId: '', text: transcript, agentId, agentName, needsConfirm: false,
      ...(carried ? { carryId: carried.id } : {}) }))
  }

  private cancelSearchVoice(): void {
    const command = this.voiceSearch
    this.voiceSearch = undefined
    if (command) void this.host.selectPassage?.({ ...command, op: 'cancel' }).catch(() => {})
  }

  private cancelFormVoice(): void {
    const command = this.voiceForm
    this.voiceForm = undefined
    if (command) void this.host.form?.({ ...command, op: 'query.cancel' }).catch(() => {})
  }

  // ── outbound ──────────────────────────────────────────────────────────────────────────────────────

  /**
   * Every status line this session emits. It exists so identity and settings ride on all of them: a
   * window that learned the settings from the greeting and then received a bare `{attached:true}` from
   * a firmware transfer would blank the pane in the middle of an update.
   */
  private report(extra: Partial<DialStatus> = {}): void {
    this.host.onDialStatus?.({
      attached: true,
      fw: this.greetedFw ?? undefined,
      ...(this.greetedHw ? { hw: this.greetedHw } : {}),
      ...(this.greetedBoard ? { board: this.greetedBoard } : {}),
      ...(this.greetedMac ? { mac: this.greetedMac } : {}),
      ...(this.greetedSettings ? { settings: this.greetedSettings } : {}),
      ...extra,
    })
  }

  /**
   * Ask the device to change the named settings. Absent fields are not sent, so two windows open on the
   * same device cannot overwrite each other with the values each last saw.
   *
   * Resolves when the frame is on the wire, NOT when the device has agreed: the answer is a
   * `settings.state`, which arrives as a status update like any other. A caller that waited here would
   * be waiting on a device that may be asleep.
   */
  private reported = new Set<ReportedKey>()

  async setSettings(patch: DeviceSettingsPatch): Promise<boolean> {
    // `id` addresses the DEVICE; it is not one of its settings and must not be sent as one.
    const fields = Object.entries(patch).filter(([key, value]) => value !== undefined && key !== 'id' && key !== 'companion' && key !== 'companionDetails' && key !== 'companionProtocol')
    if (!fields.length) return true
    if (patch.uiSkin !== undefined && !this.reported.has('uiSkin')) {
      this.log('cable: uiSkin not written — this device did not report one (older firmware)')
      return false
    }
    const sent = await this.send({ t: 'settings.set', ...Object.fromEntries(fields) })
    if (!sent) this.log('cable: settings change not written — the device is not on the wire')
    return sent
  }

  private async send(msg: Message): Promise<boolean> {
    if (!this.link?.isOpen) return false
    // An agent's line as it works waits for no talk: the next one comes by itself.
    if (msg.t === 'turn.activity' && this.chief?.hasCable) return true
    // A message over the frame cap is this side's bug, never a dead port: it is dropped and said, and the link stays up.
    // Closing over it took the whole dial down on every tap of a long model list (Diego, 2026-11-03).
    let frame: Uint8Array
    try {
      const framed = this.seqOn ? { ...msg, seq: this.seq } : msg
      frame = encodeCableFrame(CableType.Json, Buffer.from(dialJson(framed), 'utf8'))
    } catch (err) {
      this.log(`cable: dropped a ${String(msg.t)} frame (${errorKind(err)})`)
      return false
    }
    if (this.seqOn) {
      this.sentSeqs.set(this.seq, msg)
      if (this.sentSeqs.size > SENT_KEPT) this.sentSeqs.delete(this.sentSeqs.keys().next().value!)
      this.seq++
    }
    try {
      await this.put(this.link, frame)
      const breath = this.swarmMembers && UNHURRIED.has(String(msg.t)) ? this.host.listBreath : undefined
      if (breath) await new Promise((resolve) => setTimeout(resolve, Math.max(breath.ms, frame.length / breath.bytesPerMs)))
      return true
    } catch (err) {
      this.log(`cable: write failed (${errorKind(err)})`)
      await this.link.close('write failed')
      return false
    }
  }

  /**
   * Push the agent list, STREAMED — begin, one message per agent, end.
   *
   * A frame is capped at 8 KB and a hundred agents do not fit in it. One agent per message needs no chunk
   * arithmetic on either side and bounds the message length by construction rather than by hoping the
   * names stay short.
   */
  /** What the dial has been told, as one comparable string. */
  private static agentsKey(agents: CableAgent[]): string {
    // `machine` is in the key, not just `machineId`: the dial DRAWS the name, so a machine being renamed
    // has to reach the screen even though not one agent has changed.
    return agents.map((a) => `${a.id}:${a.name}:${a.engine ?? ''}:${a.model ?? ''}:${a.effort ?? ''}:${a.machineId ?? ''}:${a.machine ?? ''}:${a.host ?? ''}:${a.caps ?? ''}`).join('|')
  }


  /**
   * Send the agent list IF it differs from what the dial was last told.
   *
   * Called on attach and on every tick. The tick is not belt-and-braces: the list can be wrong through no
   * fault of the dial — a daemon restarting answers `hello` before its registry has finished loading, and
   * the honest answer at that instant is "no agents". Something has to say the true one a second later.
   */
  async syncAgents(force = false): Promise<void> {
    return this.listQueued('agents', force, (forced) => this.syncAgentsNow(forced))
  }

  /** `{ full }` for a `recap: 'long-v1'` device and an answer with something to say; nothing otherwise. */
  private fullField(fullText?: string): { full?: string } {
    const full = this.longRecap && fullText ? deriveLongRecap(fullText) : null
    return full ? { full } : {}
  }

  /** One page of the library for a `player: 'library-v1'` device, when it differs or ten seconds have passed. */
  async syncPlayerLibrary(force = false): Promise<void> {
    return this.listQueued('player.library', force, async (forced) => {
      if (!this.playerCapable || !this.host.playerLibrary) return
      const offset = this.playerOffset, request = this.playerRequest, size = this.everyApp ? EVERY_APP_PAGE_SIZE : PLAYER_PAGE_SIZE
      const sessions = (await this.host.playerLibrary(this.everyApp ? { everyApp: true } : undefined)).map((row) => {
        const live = this.liveTurns.get(row.id)
        return live ? { ...row, status: live } : row
      })
      // The device has asked for another page while this one was being read; its reply is the one that counts.
      if (request !== this.playerRequest || this.listsWait()) return
      const page = playerPage(sessions, offset, undefined, size)
      const machines = new Set(sessions.map((row) => row.machineId)).size
      // The age advances on the device, so an unchanged page is refreshed at most every 10 s.
      const key = JSON.stringify([page.offset, page.total, machines, sessions.slice(page.offset, page.offset + size)])
      if (!forced && key === this.playerLibraryKey && Date.now() - this.playerLibraryAt < 10_000) return
      if (await this.send({ t: 'player.library', request, ...page, machines })) {
        this.playerOffset = page.offset
        this.playerLibraryKey = key
        this.playerLibraryAt = Date.now()
      }
    })
  }

  /** The list this dial is sent: the shown app's ring for a dial that says `appFilter`, the single ring for one that does
   *  not, the tab's while a window holds it. A dial that says `appCards` (the Pro and the Max) lists Harness among the
   *  tab's apps (#5087): the Max's Apps page draws that row as its first card, the Harness card on the window's tab
   *  (`pod_apps_cards`); the Pro's Pets build their Harness card from the tabs and skip the row. */
  private async agentSnapshot() {
    const opts = this.everyApp ? { everyApp: true } : this.appCards ? { ...this.asItself, withHarness: true } : this.asItself
    return this.host.listAgentSnapshot ? await this.host.listAgentSnapshot(opts) : {
      agents: await this.host.listAgents(), tab: this.host.activeSwarm(this.asItself), total: this.host.agentTotal(),
    }
  }

  /**
   * Whether a list naming an agent the dial does not hold waits: for AGENTS_PUSH_GAP_MS after a split's step 1, and
   * while the dial's voice is open and as long after it closes. The firmware applies a list on its refresh task, woken by
   * the list's agents.end, and none while its voice upload runs (app_main.c refresh_task, audio_client_active()), and an
   * agents.begin before then empties the buffer step 1 waits in (cable_client.c handle_agents_begin): the ring would
   * meet the old tiles there and lose its new agents again. A voice holds at most VOICE_MAX_MS from its begin, as long
   * as a dial records: a turn whose voice.end was lost on the cable stays open here, and would hold the ring, on step
   * 1's tiles or none, until the next voice.
   */
  private holdsStep2(now: number): boolean {
    return this.splitAt !== null && (now - this.splitAt < AGENTS_PUSH_GAP_MS ||
      (this.voice !== null && now - this.voiceOpenedAt < VOICE_MAX_MS) || now - this.voiceClosedAt < AGENTS_PUSH_GAP_MS)
  }

  /** `ring` false: only the app list, which a pick the host ignored is answered with. */
  private async syncAgentsNow(force: boolean, ring = true): Promise<void> {
    // Not even read: on a dial that says appFilter, a read without the app's rows turns the shown app away from it.
    if (this.listsWait()) return
    const { agents: full, tab, total, view, apps } = await this.agentSnapshot()
    // A read under way as the dial greeted lacks the rows the greeting waits for.
    if (this.listsWait(force && 'agents')) return
    // A ring that, with the tiles the dial holds, is more than RING_PLACES goes in two steps. The firmware adds a list's
    // agents before it removes the tiles the list no longer names, and refuses one past RING_PLACES (app_main.c
    // refresh_projects, ui_habitat.c ensure): such a list lost every agent the dial did not hold. Diego, 2026-11-20
    // 17:32:40: Orca's one agent refused, the 16 stale tiles removed, the dial on "Choose a pane". Step 1 is the ring's
    // agents the dial holds, in the ring's order, which adds nothing and removes the rest; step 2, the ring, then fits,
    // and the hold below sends it. Only the first RING_PLACES rows of a list count, the dial's and the ring's: the
    // firmware keeps no more (cable_client.c handle_agent). A dial that holds none never splits, and a Pro never does: it
    // replaces its whole list at agents.end and holds 32.
    const held = new Set(this.lastRing.slice(0, RING_PLACES).map((a) => a.id))
    const front = full.slice(0, RING_PLACES)
    const split = !this.swarmMembers && held.size > 0 && new Set([...held, ...front.map((a) => a.id)]).size > RING_PLACES
    const agents = split ? front.filter((a) => held.has(a.id)) : full
    // WHETHER there is a window is in the key, not WHICH tab: an empty tab after the window shut sends the
    // same zero rows and draws a different screen, so that flip has to push. The tab's id does not — the
    // dial names the tab from the `swarms` frame — and keying on it made every tab switch push twice,
    // once when `app_swarms` named the new tab over the old panes and again when `app_panes` arrived.
    const key = `${tab ? 'window' : view ?? ''}|${CableSession.agentsKey(agents)}`
    // The name is the id's, so the counts and the shown app are all that can change what the dial draws. Only a dial
    // that says appCards is sent `working` and pushed on its change: any other dial's frames and their cadence stay byte
    // for byte as they were (PM 2026-11-20).
    const cards = this.appCards
    const appsKey = apps ? `${apps.shown}|${apps.who ?? ''}|${apps.apps.map((a) => `${a.id}:${a.count}:${a.waiting}${cards ? `:${a.working}` : ''}`).join('|')}` : ''
    const sendRing = ring && (force || key !== this.lastAgentsKey)
    const sendApps = apps !== undefined && (force || appsKey !== this.lastAppsKey)
    if (!sendRing && !sendApps) return
    // The hold (holdsStep2): a list naming an agent the dial does not hold waits as the gap below does, its apps too, and
    // the tick sends it. One naming only held agents (a shrink, another split's step 1) goes at once.
    if (sendRing && agents.some((a) => !held.has(a.id)) && this.holdsStep2(performance.now())) return
    // The machine list goes at most once a second after the last push: a window opening and closing quickly would
    // otherwise swap whole lists down the cable on every flip. The tick sends what was held. Forced pushes (an attach, a
    // refresh) and a window's lists go at once, as before, its opening too: a new ring must beat its focus.
    if (!force && view === 'machine' && performance.now() - this.agentsPushedAt < AGENTS_PUSH_GAP_MS) return
    this.lastAppsKey = appsKey
    this.agentsPushedAt = performance.now()
    // Before the ring, which the dial draws under the app it names. Each row is picked by name, in the contract's order,
    // and only when it goes: the wire is the session's whatever else a host's entry carries, and a tick that sends
    // nothing builds nothing.
    if (sendApps) {
      const rows = apps.apps.map(({ id, name, count, waiting, working }) => cards ? { id, name, count, waiting, working } : { id, name, count, waiting })
      await this.send({ t: 'apps', shown: apps.shown, apps: rows })
    }
    if (!sendRing) return
    // A dial that says `appFilter` back on the window's tab from an app's ring (its last list a machine list, by the key):
    // the record still names the agent it left the tab on, and the window's agent is where it lands (viewChanged follows
    // it). Re-asserting the record stepped the dial onto it on the way. The read that turns the view is often this push's
    // own (the shown ring left empty), before viewChanged runs, so the record is moved here, for whichever push brings
    // the tab back. Against the whole tab, not a split's step 1: step 2's key no longer starts with machine|.
    if (this.appFilter && tab && this.lastAgentsKey.startsWith('machine|')) {
      const landing = this.host.appFocus?.(this.asItself)?.agentId
      if (landing && landing !== this.desiredFocus && full.some((a) => a.id === landing)) {
        this.desiredFocus = landing
        this.appFocusUnsent = true
      }
    }
    this.lastAgentsKey = key
    // Counts only: an id or a name would put what is on the person's screen in the log.
    if (split) this.log(`cable: agents split · ${agents.length} kept · ${full.length} in ring`)
    // Every push, and only pushes. The dial showing a different number from the daemon is a question this
    // line answers in one look: either the daemon never said it, or it said it and the dial disagreed.
    this.log(`cable: agents → ${agents.length} of ${total}${force ? ' (requested)' : ''}`)

    const epoch = this.epoch
    // The key cleared: a hold (holdsStep2) that keeps the push's list back leaves it to the tick, which sends a new key.
    const forget = () => { this.lastAgentsKey = '' }
    await this.send({ t: 'agents.begin' })
    for (const a of agents) {
      if (this.cut(epoch, forget, 'agents')) return
      await this.send({
        t: 'agent',
        id: a.id,
        name: a.name,
        engine: a.engine ?? '',
        model: a.model ?? '',
        effort: a.effort ?? '',
        // Where it lives. The id is what the dial sends back for every action, the name is what it draws
        // under the agent's, and the id is also how a machine row finds its first agent.
        machineId: a.machineId ?? '',
        machine: a.machine ?? '',
        ...(a.host ? { host: a.host } : {}),
        // '' says the dial may do nothing with it; left out, the firmware would read everything (svfa).
        ...(a.caps !== undefined ? { caps: a.caps } : {}),
      })

    }
    // Every agent sent is walked. What travels beside them: `total`, the account-wide count the overview
    // prints (the rows behind it stay here), and `tab`, the active tab's id — '' with no window, which is
    // how the dial tells "the app is shut" from "this tab is empty" when both send zero agents. `view`:
    // with no window, rows that are this computer's agents rather than nothing.
    // A port that closed under the push holds no ring: kept, it would show the host an agent after the close said none,
    // and the re-assert and the restores below would read it.
    if (this.cut(epoch, forget) || !await this.send({ t: 'agents.end', total, tab, ...(view ? { view } : {}) })) return
    if (split) this.splitAt = performance.now()
    // Read before the ring takes this push's agents: whether the dial held none until this list.
    const heldNone = this.lastRing.length === 0
    this.lastRing = agents.map(({ id, name, host }) => ({ id, name, host }))
    // An agent the ring left has lost its recaps on a Pro or a Max, which drops what its list no longer names, so the
    // push that brings it back restores it. Diego 2026-12-07: a Pro on the Claude app's page, the front app went to
    // Orca and back, and "ga" showed "z z z". Against the whole ring, not a split's step 1, which leaves out agents the
    // ring keeps. A P4 board only (members-v1): the round dial keeps each agent's recaps after its ring drops it (128
    // in ui_habitat.c's PANE_MEMORY_MAX), so restoring it again would put up to 48 summaries and 16 history reads ahead
    // of the next focus on every app switch, the pattern that delayed one by 1.7 s ([restored]).
    if (this.swarmMembers) {
      const inRing = new Set(full.map((a) => a.id))
      for (const id of this.restored.keys()) if (!inRing.has(id)) this.restored.delete(id)
    }
    // A rename, or the shown agent leaving the ring, reaches the host with no move of the dial.
    this.reportShown()

    // The list just changed shape under the dial, so say again which agent both screens are on.
    //
    // The record is the only thing the daemon sends here, and it is the current record rather than a
    // second memory of it — see desiredFocus. A re-anchor after a push is silent by design (the dial
    // reports nothing it did not do itself), so without this a dial that landed on the wrong tile would
    // sit there with nobody to notice. A dial that holds no agent has the record written first (below).
    //
    // Only for an agent the list just sent. The record can name one on another tab — the window focused
    // it there, then switched — and a focus the dial cannot land is a frame it holds for five seconds and
    // a warning per push; the tab switch is what un-focused it, and the next click sets a new record.
    if (this.desiredFocus && agents.some((a) => a.id === this.desiredFocus)) {
      this.armFocusEcho(this.desiredFocus)
      await this.focusAgent(this.desiredFocus)
    } else if (view === 'machine' && heldNone && agents.length > 0 && !this.appFocusUnsent) {
      // A machine list that follows none (an attach, an emptied list, the dial's own agents.list, a split's empty
      // step 1) leaves the dial on no agent. Any other keeps one on its face: the firmware adds a list's agents before
      // it removes the old ones, and the split sees that the two fit. The firmware lands a face only on a pick of
      // another app, a focus or a swipe. Seen as "Choose a pane" on a ChatGPT dial after a reattach, with its app
      // picked and nothing to land it (docs/plans/2026-11-18-dial-chatgpt-pick-and-voice-design.md). Its first agent
      // goes on the face, as a picked app's does. Not while a follow is in flight: it wrote its record before this push
      // and sends its own focus after it, and a landing first would step the dial through the first agent. A window's
      // tab never lands: the window says where the dial goes.
      this.armFocusEcho(agents[0].id)
      await this.focusAgent(agents[0].id)
    }

    // A tile that has just appeared has no history on the dial. The usual case is a remote machine: its
    // agents reach the cache seconds after the greeting, long after the attach pushed everyone else's.
    // Cheap to say on every change — [restored] makes it a no-op for every tile already carrying one.
    this.restoreInBackground()
  }

  /**
   * What each agent was last doing.
   *
   * A tile with a name and no recap has forgotten the work it belongs to, and that is what a dial shows
   * every time it is replugged or the daemon restarts — the summaries were on disk the whole time, nobody
   * had sent them.
   *
   * `restore: true` is the load-bearing part: history, not news. No beep, no notification, no busy state.
   * Without it, plugging the cable in announces every turn that finished while it was unplugged.
   *
   * Sent once a tile: on attach, and when an agent joins the ring or, on a Pro or a Max, comes back to it. The list is
   * re-sent whenever it changes; the history behind it is not, or every rename would replay a week of recaps.
   */
  /**
   * Agents whose history the dial has already been given.
   *
   * THE DIAL KEEPS WHAT IT IS TOLD. Re-sending a tile's recaps buys nothing and costs 55 frames down a
   * cable that the `focus` somebody just clicked has to share — measured: a switch every second kept the
   * link saturated, and the focus, written in 20 ms, reached the glass 1.7 s later.
   *
   * Cleared on attach, which is the one moment the dial genuinely has nothing: a replug, a reboot, an OTA. An agent the
   * ring leaves is dropped from it by that push on a Pro or a Max (syncAgentsNow), which forgets its recaps with its
   * tile.
   *
   * Each names the walk that asked for its history (pushRestores), which sends it only while it is still that walk's.
   */
  private readonly restored = new Map<string, number>()
  /** The last restore walk's number, as [restored] names it. */
  private restoreWalks = 0

  /** A background restore already walking the list, so a second trigger joins it rather than racing it. */
  private restoring = false
  /** A trigger that found a walk running: the ring may have changed under it, so it walks again once it ends. */
  private restoreAgain = false

  async pushRestores(): Promise<void> {
    // READ FIRST, QUEUE SECOND, and the split is the whole point. A remote agent's history is a cloud
    // round trip and there is one per agent; asking for them from INSIDE the push chain holds every frame
    // behind them — including the `focus` the person who just clicked is waiting for. Measured on the
    // desk: a click from a local agent to a remote one took 1.5 s, of which 0.7 s was this loop waiting
    // on the first `agent_recent` while the dial sat on the old tile.
    const rows: Array<{ id: string; past: Array<{ recap: string; text: string; fullText?: string }> }> = []
    const walk = ++this.restoreWalks
    // The ring last sent, not a fresh read: the read runs the app filter, which can switch the shown app, and an agent
    // marked restored before the dial holds its tile would never get its recaps. One left out is restored by the push
    // that puts it in the ring.
    for (const { id } of this.lastRing) {
      // Marked as it is ASKED FOR, not as it is sent: the answer is a cloud round trip, and a tick
      // arriving mid-loop would otherwise start a second walk over the same agents.
      if (this.restored.has(id)) continue
      this.restored.set(id, walk)
      rows.push({ id, past: await this.host.recentSummaries(id) })
    }
    if (!rows.length) return
    return this.queued(async () => {
      // The ring can have moved while the reads were out. A tile the dial no longer holds would drop its recaps, so it
      // is not sent and not marked: the push that brings it back restores it.
      const held = new Set(this.lastRing.map((a) => a.id))
      for (const row of rows) {
        // Unmarked since it was asked for: it left the ring (and may be back), or the dial greeted. The walk the push
        // that brings it, or the greeting, starts restores it; sent here too, the Pro got its history twice when the
        // front app went to another app and back while this read was out.
        if (this.restored.get(row.id) !== walk) continue
        if (!held.has(row.id)) { this.restored.delete(row.id); continue }
        // Oldest first, so the newest ends up on top of the tile's stack.
        for (const s of [...row.past].reverse()) {
          if (!s.recap && !s.text) continue
          await this.send(this.withinCap({ t: 'summary', agentId: row.id, recap: s.recap, text: s.text, ...this.fullField(s.fullText), restore: true }))
        }
      }
    })
  }

  /**
   * The same history, off the critical path.
   *
   * A machine switch owes the person two things and they are not equally urgent: the tile they clicked,
   * NOW, and what every tile was last doing, eventually. `restore: true` says the second one is history —
   * no beep, no notification — so nothing about it is worth a second of staring at the old tile.
   */
  private restoreInBackground(): void {
    if (this.restoring) { this.restoreAgain = true; return }
    this.restoring = true
    this.restoreAgain = false
    void this.pushRestores()
      .catch((err) => this.log(`cable: restores failed (${errorKind(err)})`))
      .finally(() => {
        this.restoring = false
        if (this.restoreAgain) this.restoreInBackground()
      })
  }

  /** The reads an attach started, waited for at most ATTACH_READS_MS: one that fails or is late is pushed without, a late
   *  one said, as its rows miss the first list. */
  private async awaitAttachReads(reads: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), ATTACH_READS_MS) })
    this.attachReading++
    try {
      if (await Promise.race([reads.then(() => false, () => false), late])) this.log('cable: attach reads · late · pushed without them')
    } finally {
      this.attachReading--
      clearTimeout(timer)
    }
  }

  /**
   * A push to a dial that holds none of what it says (a greeting's, an agents.list's) failed. The keys still name what was
   * sent before, and the tick sends only what differs from them: cleared, it sends the lists, the apps and the time, which
   * it would hold for its period or, first sent by the greeting, never send (#5236). Only on a failure: more bytes on
   * purpose. Not the library, which goes again every ten seconds, nor the Needs you rows, which start over as the
   * dial greets or asks (needsDial.greeted).
   */
  private forgetSent(): void {
    this.lastMachinesKey = this.lastSwarmsKey = this.lastAgentsKey = this.lastAppsKey = ''
    this.clockAt = 0
  }

  /** Attach: tell the dial everything, whether or not any of it looks unchanged from here. `greets`: the push a greeting
   *  makes, which alone says the Needs you rows while the dial greets. `machines`: false when the dial's machines.list has
   *  just sent them. */
  async pushAgents(greets = false, machines = true): Promise<void> {
    if (greets) this.greetWaits = false
    // A dial that has just greeted us has no history at all — it rebooted, or the cable was out. This is
    // the one place that says so; everywhere else, [restored] is what keeps the link quiet.
    this.restored.clear()
    // Attach owns this walk. Held across the list push so the trigger inside it does not start the same
    // one from the other end and leave the caller awaiting a restore that has nothing left to send.
    this.restoring = true
    try {
      try {
        if (machines) await this.syncMachines(true)
        await this.syncSwarms(true)
        await this.syncAgents(true)
        await this.syncPlayerLibrary(true)
      } finally {
        this.restoring = false
        // The walk below covers the ring those pushes sent.
        this.restoreAgain = false
      }
      await this.pushRestores()
    } catch (error) {
      // The drawer below is the one send no tick repeats: a read failed ahead of it left the dial with no rows (#5257).
      // Here, not at the caller: one that failed after it (the Needs you rows) sent it once already. Inside another
      // greeting's wait it sends nothing, and that greeting's push sends it.
      await this.replaceNotifications().catch(() => {})
      throw error
    }
    // …and the drawer, which is the one thing a dial that has just greeted us is KNOWN to have lost:
    // its rows live in RAM. Last, because it names agents the pushes above put on the carousel. Its questions with it:
    // see replaceNotifications.
    await this.replaceNotifications()
    await this.syncNeeds(true, greets)
  }

  /**
   * The Needs you rows, to a dial that says `needs`: when they changed but for their ages (NeedsDial), or `always`. In the
   * push chain's turn, so the rows are read as they are then, and their frame follows what was pushed before it. Not while
   * the dial greets, but by its greeting's own push: the rows come after the lists and the drawer.
   */
  async syncNeeds(always = false, greets = false): Promise<void> {
    if (!this.wantsNeeds) return
    // The greeting's own push is a kind of its own: joined to a send that waits out the greeting, its rows would go unsaid.
    await this.listQueued(greets ? 'greeting needs' : 'needs', always, async (forced) => {
      if (!this.wantsNeeds || (this.greeting && !greets)) return
      const rows = this.host.needRows!()
      if (this.rangRows.size > 0) {
        for (const row of rows) if (row.newAt !== undefined && this.rangRows.delete(row.id)) this.needsDial.rangBefore(row.id, row.newAt)
      }
      const frame = this.needsDial.frame(rows, (id) => this.whoIs(id), performance.now(), Date.now(), forced,
        this.picks, this.ages, this.rows20)
      if (!frame) return
      this.needsList = this.needsList % 999 + 1
      let whole = true
      for (const part of needsFrames(frame, this.needsList)) whole = await this.send(part) && whole
      if (!whole) return
      // A pane request's row that rang is kept by its request's id, as its question frame is: no other row is.
      const requests = new Map(this.questionInbox.open().map(({ id }) => [questionRowId(id), id]))
      // NeedsDial.frame's items, each with its id and, when it rings, `ring`.
      const rang: string[] = []
      for (const item of frame.items as ReadonlyArray<{ id: string; ring?: true }>) {
        const request = item.ring ? requests.get(item.id) : undefined
        if (request !== undefined) rang.push(request)
      }
      await this.ringsWritten(rang)
    })
  }

  /** Every open, owed question the dial does not hold, given to it by giveQuestion's rule: rung if it was never told,
   *  else back as a row with no ring. Each once, here or by an ask that overtakes this walk. */
  private async resendQuestions(): Promise<void> {
    this.greeting = false
    for (const { agentId, id, questions } of this.questionInbox.open()) {
      if (this.owed(agentId, id)) await this.giveQuestion(agentId, id, coreWords(agentId, id, questions[0].q))
    }
  }

  /**
   * The one rule for a question the dial does not hold. One it was never told is rung. One it was told
   * since it last lost everything (a drawer cut its row, its turn moved on) is never rung again: a ring at every change
   * of the window's list was a beep for nothing new (2026-11-18). It goes back as a silent `tier: 'list'` row of `words`
   * to a dial that says questionTier, as the plain frame to a Pro or Max (pro_cable.c mutes a question sent again by its
   * id and words), and not at all to an older round dial, which would beep, nor for an id the dial cannot keep. A held one
   * is never given to a Pro or Max: it mutes a repeat only by a hash in its RAM, and the restart that held it may have
   * cleared that too.
   * Each mark is set before its frame is written, so two paths cannot both send it. A card or a wait of a dial that says
   * `needs` is marked the same and written nowhere: it is one of its rows, and nothing rings it later.
   *
   * Every frame carries only what the firmware reads of it, the first question's words as its drawer row shows them: a
   * question with kilobytes in fields the dial never reads passed the frame cap and was dropped (2026-11-19). The words
   * are the same at each send, so a Pro's mute by id and words holds. The dial reads the whole of it by question.read.
   */
  private async giveQuestion(agentId: string, id: string, words: string): Promise<void> {
    // Not before the link's first greeting: the dial is known only by its hello.mac, so nothing says yet whether it was
    // told this one before a restart, and the greeting's walk gives every open question (#6157).
    if (this.greetedMac === null) return
    // The dial drops a frame of an id it cannot keep: a question never on it is neither asked nor told.
    if (!this.dialKeeps(agentId, id)) return
    const inbox = this.questionInbox
    // Read only for a frame: every drawer change walks each open question here, and most send nothing.
    const send = async (tier: Record<string, unknown>) => {
      if (this.isRow(id)) return
      const { name, machine } = this.whoIs(agentId)
      const sent = await this.send({ t: 'question', agentId, name, machine, id, ...tier,
        questions: [{ key: '', q: noticeSummary(words), options: [] }] })
      if (sent && tier.tier !== 'list') await this.ringsWritten([id])
    }
    if (!inbox.told(agentId, id)) {
      if (inbox.ask(agentId, id)) await send({})
    } else if ((this.questionTier || (this.seqOn && !inbox.held(agentId, id))) && inbox.refile(agentId, id)) {
      await send(this.questionTier ? { tier: 'list' } : {})
    }
  }

  /** Whether that open question rang on this dial before the devices restarted: if so it is told, so giveQuestion gives it
   *  back with no ring, and its Needs you row is told as rung and left. */
  private toldBefore(agentId: string, id: string): boolean {
    // An older round dial (no `questionTier`, no P4 board) files no silent row and mutes nothing by id: told, the question
    // would give it no frame at all, and its card would be gone. In doubt it rings, as before.
    if (!this.questionTier && !this.seqOn) return false
    if (this.greetedMac === null || !this.host.rang?.knows(this.greetedMac, id)) return false
    this.questionInbox.rang(agentId, id)
    this.rangRows.add(questionRowId(id))
    return true
  }

  /** A ringing frame for requests [ids] was written whole: each is kept once the dial pongs the ping sent right after it
   *  (heard). The dial answers in order, so that pong says it read the frame; a round dial's or a Pro's keepalive hello,
   *  which says it lost what rang, comes every 15 s, and the cadence's ping alone (5 s) could meet it first. One ping a
   *  ringing frame, and none with no file to keep it in. */
  private async ringsWritten(ids: readonly string[]): Promise<void> {
    if (ids.length === 0 || !this.host.rang) return
    // Not by the dial's `muted` or `quiet`: the first is its Sound setting (the card still pins and the glass wakes), the
    // second stills its companion's artwork alone, so either way the person had it.
    for (const id of ids) {
      if (this.ringsHeard.includes(id)) continue
      this.ringsHeard.push(id)
      if (this.ringsHeard.length > RINGS_HEARD) this.ringsHeard.shift()
    }
    this.lastPing = Date.now()
    await this.send({ t: 'ping' })
  }

  /** The dial sent a frame of type [t]: a pong says what rang before it was heard, a hello that the dial lost it. Any other
   *  says neither: what the dial sends on its own (a change on its glass, a finger on it) can cross the ring on the wire. */
  private heard(t: unknown): void {
    if (this.ringsHeard.length === 0 || (t !== 'pong' && t !== 'hello')) return
    const heard = this.ringsHeard
    this.ringsHeard = []
    if (t === 'hello' || this.greetedMac === null) return
    // Only a request still open: the file was told of a close (or of a new id in its place) at once, and an entry written
    // after it would outlive its request.
    const open = new Set(this.questionInbox.open().map(({ id }) => id))
    for (const id of heard) if (open.has(id)) this.host.rang?.rang(this.greetedMac, id)
  }

  /** Whether a question is a Needs you row of this dial, in place of its frame and its drawer row: a card or a wait, on one
   *  that says `needs`. A pane question is a row too and keeps both. The inbox holds every one whole: owedQuestions fills a
   *  dial of any kind plugged in beside this one. */
  private isRow(id: string): boolean {
    return this.needs && id.startsWith(SHOWN_ONLY_PREFIX)
  }

  /** Whether this dial keeps a question: its agent's drawer row (dialKeepsId), and on a Pro or Max its id, which it
   *  closes nothing by when its strlen is 0 or 64 bytes on (pro_cable.c handle_question_close): one rung with it rang
   *  until its agent's next turn. cJSON keeps a `\u0000`, so strlen stops there, and an id with one is not sent. */
  private dialKeeps(agentId: string, id: string): boolean {
    return dialKeepsId(agentId) && (!this.seqOn || (Buffer.byteLength(id, 'utf8') < 64 && !id.includes('\u0000')))
  }

  /** Whether a dial that lost its questions is asked this one again. A real question whose turn moved on without a close
   *  is not. A notice or a wait is: its owner closes it, and it stays on the dial after its turn ends. One whose id no
   *  drawer row carries is not either (dialKeepsId), and it was sent again for nothing at each drawer: the dial drops an
   *  id of 48 B or more and gets half an emoji as '?', no agent's id, and a control character, six bytes of JSON, is
   *  left out here. */
  private owed(agentId: string, id: string): boolean {
    return dialKeepsId(agentId) && (id.startsWith(SHOWN_ONLY_PREFIX) || this.liveTurns.get(agentId) === 'question')
  }

  /**
   * A Pro or Max saw a hole in `seq` (or a frame that failed its CRC): resend what a lost frame could have carried. The attach
   * push minus the whole history replay, its drawer carrying the open questions — every agent's `summary` replayed is
   * heavy, and a second burst on a link that just dropped bytes is what the rate limit (once per 2 s, here and on the
   * device) is there to avoid. Then its Needs you rows whole: a list is said only when it changed, so a lost one would
   * stay lost. A ring already told is not told again.
   *
   * `lost`, the lowest and highest seq its gaps skipped: the agents whose `summary` went out in it get their history again,
   * and only they, off the critical path. A lost restore summary left the Pro showing "z z z" for that agent until it
   * re-entered the ring or the cable was replugged (#4771). Before the rate limit: a few agents' restore is cheap, and a
   * range dropped inside the window would never be asked for again.
   *
   * The last voice answer, once, sent within the dial's 65 s wait and with no voice begun since: lost, it left the Pro on
   * "Sending" for 65 s and then "No response yet", though the words had reached the agent (#5173). Whatever `lost` says,
   * as the frames that carried it may have been the ones the Pro could not number, and before the rate limit for the
   * same reason as `lost`. The Pro drops an answer no open voice of that upload waits for (`pro_app_voice_result`).
   */
  private async resync(lost?: [number, number]): Promise<void> {
    if (lost) {
      const [from, to] = lost
      let any = false
      for (const [seq, { t, agentId }] of this.sentSeqs) {
        if (seq < from || seq > to || t !== 'summary') continue
        any = this.restored.delete(agentId as string) || any
      }
      if (any) this.restoreInBackground()
    }
    const answer = this.voiceAnswer
    this.voiceAnswer = undefined
    if (answer && performance.now() - answer.at < VOICE_WAIT_MS && await this.send(answer.frame)) {
      this.log('cable: voice result replayed')
    }
    const frames = lost && this.sentIn(lost)
    this.log(`cable: resync · ${lost ? `${lost[1] - lost[0] + 1} lost${frames ? ` · ${[...new Set(frames.map(([, { t }]) => t))].join(' ')}` : ', not known any more'}` : 'no number'}`)
    if (frames) return this.sendAgain(frames)
    // Most often a broken frame of the clip, which is sent again by itself. If one with a number is missing, the ping's shows it.
    if (this.chief?.hasCable) { await this.send({ t: 'ping' }); return }
    const now = Date.now()
    if (now - this.resyncAt < 2_000) return
    this.resyncAt = now
    await this.sendLists(LISTS)
  }

  /** The frames that went out in that range; undefined when one of them is not known any more. */
  private sentIn([from, to]: [number, number]): Array<[number, Message]> | undefined {
    const frames: Array<[number, Message]> = []
    for (let seq = from; seq <= Math.min(to, this.seq - 1); seq++) {
      const msg = this.sentSeqs.get(seq)
      if (!msg || msg.t === 'welcome') return undefined
      frames.push([seq, msg])
    }
    return frames
  }

  /** What was lost, once more: of a list the whole of it, and any other frame that is still so. */
  private async sendAgain(frames: ReadonlyArray<[number, Message]>): Promise<void> {
    await this.sendLists(new Set(frames.flatMap(([, { t }]) => LIST_OF[t] ?? [])))
    if (frames.some(([, { t }]) => t === 'chief.list')) await this.chief?.list()
    for (const [seq, msg] of frames) {
      if (LIST_OF[msg.t] || msg.t === 'chief.list' || BY_ITSELF.test(msg.t)) continue
      if (![...this.sentSeqs].some(([later, other]) => later > seq && groupOf(other) === groupOf(msg))) await this.send(msg)
    }
  }

  /** Those of the device's lists anew, in their order. */
  private async sendLists(of: Iterable<ListKind>): Promise<void> {
    const kinds = new Set(of)
    if (kinds.has('machines')) await this.syncMachines(true)
    if (kinds.has('swarms')) await this.syncSwarms(true)
    if (kinds.has('agents')) await this.syncAgents(true)
    if (kinds.has('drawer')) await this.replaceNotifications()
    if (kinds.has('needs')) await this.syncNeeds(true)
    if (kinds.has('clock')) await this.syncClock('resync')
  }

  /**
   * The computer's time, to a dial that says `clock`: at once when [forced], at a session the dial starts (its greeting,
   * or its ask for the list after a reboot with the port open) or a resync (the lost frame may have been the clock); then
   * every CLOCK_EVERY_MS, and at the tick after the offset changes (a daylight-saving change, or the computer moved). The
   * period is checked first, so a frame sent for both is named for the period. The greeting sends the first: a tick while
   * it waits for the attach's reads sends none.
   */
  private async syncClock(forced?: 'session' | 'resync'): Promise<void> {
    if (!this.clockOn) return
    await this.queued(async () => {
      // A greeting anew in this session has a clockAt: its tick inside the wait would go ahead of the push's.
      if (!this.clockOn || this.listsWait(forced !== undefined && 'clock') || (!forced && this.clockAt === -Infinity)) return
      const { offsetMin, h24 } = this.host.localClock!()
      const now = Date.now()
      const why = forced
        ?? (now - this.clockAt >= CLOCK_EVERY_MS ? 'tick' : offsetMin !== this.clockOffset ? 'offset' : null)
      if (!why) return
      this.clockAt = now
      this.clockOffset = offsetMin
      if (await this.send(clockFrame(now, offsetMin, h24))) this.log(`cable: clock · ${why}`)
    })
  }

  /** The computer unlocked: a bare `wake` to a dial that said `wake`, on a link that is up. Whether it was sent, so the
   *  fleet counts the dials it woke. */
  async wake(): Promise<boolean> {
    if (!this.wakeOn || !this.isConnected) return false
    this.chief?.sleep(false)
    return this.send({ t: 'wake' })
  }

  /** The computer locked: a bare `sleep` to a dial that said `glass`, on a link that is up. Whether it was sent, so the
   *  fleet counts the dials it slept. */
  async sleep(): Promise<boolean> {
    if (!this.glassOn || !this.isConnected) return false
    this.chief?.sleep(true)
    return this.send({ t: 'sleep' })
  }

  /** A glass dial whose session starts, greeting anew or a Pro whose session starts again with its port open, is sent
   *  the fleet's last glass state. A reboot lit its glass; a link lost and back left it as it was, and may have missed a
   *  lock or an unlock. A glass dial has no idle sleep and never lights on its own, so it would stay lit all night after
   *  a lock, or dark after an unlock until touched. Either frame is harmless where the glass already holds it: a wake to
   *  a lit glass and a sleep to a dark one are no-ops in the firmware. Accepted: a glass the person turned off with the
   *  button lights again when its link comes back while unlocked (rare; the Desktop's re-post to a new devices
   *  process, #5553 PR 3, does the same). Never at a keepalive, which comes every 15 s and would cut short the
   *  firmware's minute awake on a touch while locked. This dial alone: the fleet's last state stays as it is. The
   *  fleet counts it with no dial's id; the dial's own log keeps its trace. */
  private async replayGlass(): Promise<void> {
    const state = this.glassOn ? this.host.glassState?.() : undefined
    if (!state) return
    if (!await (state === 'sleep' ? this.sleep() : this.wake())) return
    this.dialLog.daemon(glassLine(state, 'greeted'))
    this.host.glassReplayed?.(state)
  }

  // ── swarms ────────────────────────────────────────────────────────────────────────────────────────

  private lastSwarmsKey = ''

  /** Push the window's swarms IF they differ from what the dial was last told. Same rule as the wheel:
   *  the diff is what keeps the link idle while nothing changes. */
  async syncSwarms(force = false): Promise<void> {
    return this.listQueued('swarms', force, (forced) => this.syncSwarmsNow(forced))
  }

  private async syncSwarmsNow(force: boolean): Promise<void> {
    // A Pro (members-v1) that says appFilter draws its Tabs cards from `swarms`: asked as itself, they would vanish
    // whenever an app's ring is shown. It asks as a dial on the window; the ring and focus still ask as itself
    // (PM, 2026-11-20).
    const { selected, swarms, tiles } = this.host.listSwarms(this.swarmMembers ? {} : this.asItself)
    const meta = await this.memberMeta(swarms)
    if (this.listsWait(force && 'swarms')) return
    // `panes` belongs in the key as much as `agents` does. Opening a terminal on a tab that holds no
    // agent moves only the tile count, and a key blind to it would swallow that push and leave the
    // dial showing a tab it still believes is empty — the very row this field exists to keep.
    // The active tab's SHAPE belongs in the key too, and it is the only part of this that can change
    // with no row changing at all: re-arranging four panes moves every tile and leaves the counts
    // exactly where they were, which a key blind to it would swallow — leaving the device drawing the
    // shape the tab used to have.
    const shape = tiles.map((t) => `${t.x1},${t.y1},${t.x2},${t.y2},${t.agentId}`).join(';')
    // A device that asked for members is also told when WHO sits in a tab changes (a reorder moves no count),
    // and when a member's machine goes offline. One that did not keeps the key it always had.
    const members = this.swarmMembers
      ? `|${swarms.map((s) => (s.agentIds ?? []).join(',')).join(';')}|${[...meta].map(([id, m]) => `${id}=${m.name}/${m.engine}/${m.machine}/${m.online ? 1 : 0}`).join(',')}`
      : ''
    const key = `${selected}|${swarms.map((s) => `${s.id}:${s.name}:${s.agents}:${s.panes}`).join('|')}|${shape}${members}`
    if (!force && key === this.lastSwarmsKey) return
    this.lastSwarmsKey = key
    this.log(`cable: swarms → ${swarms.length}${selected ? ` (on ${selected})` : ''}${force ? ' [push]' : ''}`)
    // ONE frame, not a begin/row/end stream: two dozen rows of an id, a name and a count fit in a
    // kilobyte, and the dial replaces the whole list on arrival either way.
    await this.send(this.swarmsMessage(selected, swarms, tiles, key, meta))
  }

  /**
   * What the daemon knows about every member of every tab: name, engine, machine and whether that machine
   * is online. A tab can hold an agent of a machine that is offline: it is in the window's `agentIds` but in
   * nobody's roster, so the device had only an id to draw. Empty for a device that did not ask for members,
   * and an id the daemon has never heard of simply has no entry.
   */
  private async memberMeta(swarms: CableSwarm[]): Promise<Map<string, SwarmMemberMeta>> {
    const out = new Map<string, SwarmMemberMeta>()
    if (!this.swarmMembers) return out
    let machines: CableMachine[] = []
    try { machines = (await this.host.listMachines()).machines } catch { /* unknown liveness reads as online */ }
    for (const sw of swarms) {
      for (const id of sw.agentIds ?? []) {
        if (out.has(id)) continue
        const who = this.host.describe(id)
        if (!who || (!who.name && !who.machine)) continue
        const m = who.machine ? machines.find((x) => x.name === who.machine) : undefined
        out.set(id, { id, name: who.name, engine: who.engine, machine: who.machine, online: !m || m.state !== 'offline' })
      }
    }
    return out
  }

  /**
   * Build the swarms frame, member ids only for a device that asked for them and only as many as fit.
   * `encodeCableFrame` throws over 8192 bytes, `send` treats that as a dead link and closes it, and the
   * reconnect would send the same frame again: one oversized frame is a loop. For such a device the frame shrinks in
   * this order, each tried at every tab count before a tab is left out: every tab's ids and member names, every tab's
   * ids, every tab's ids without the tiles, the selected tab's ids, no ids.
   */
  private swarmsMessage(selected: string, swarms: CableSwarm[], tiles: CableTile[], key: string,
                        meta: Map<string, SwarmMemberMeta>): Message {
    // Flat quads plus an id, rather than objects: this is read by a C parser on a device, and four
    // numbers in a row cost it nothing to walk.
    const flatTiles = tiles.map((t) => ({ x1: t.x1, y1: t.y1, x2: t.x2, y2: t.y2, a: t.agentId }))
    const build = (list: CableSwarm[], withIds: (s: CableSwarm) => boolean, withMeta = false, withTiles = true): Message => ({
      t: 'swarms', selected,
      items: list.map((s) => {
        const ids = (s.agentIds ?? []).slice(0, SWARM_IDS_MAX)
        const members = withMeta && withIds(s) ? ids.flatMap((id) => meta.get(id) ?? []) : []
        return {
          id: s.id, name: s.name, agents: s.agents, ...(withIds(s) ? { agentIds: ids } : {}),
          ...(members.length ? { members } : {}), panes: s.panes,
        }
      }),
      tiles: withTiles ? flatTiles : [],
    })
    if (!this.swarmMembers) return build(swarms, () => false)
    // No window: the empty list is the whole answer, not a trim. Falling through to the guard below logged "too large"
    // at every window close and every Pro reconnect with the window closed (Diego's nine lines, 2026-12-08).
    if (!swarms.length) return build([], () => false)
    // Both of the device's limits (fitsFrame): a frame over the JSON guard is refused WHOLE, leaving the Tabs screen empty.
    const selectedRow = swarms.find((s) => s.id === selected)
    const capped = swarms.length <= SWARMS_MAX ? swarms
      : swarms.slice(0, SWARMS_MAX).some((s) => s === selectedRow) || !selectedRow ? swarms.slice(0, SWARMS_MAX)
      : [...swarms.slice(0, SWARMS_MAX - 1), selectedRow]
    // Fewer tabs only once nothing smaller per tab fits. Names go first: ids are what the device lists,
    // names only cover the ones it cannot find elsewhere. The tiles go before the other tabs' ids (decision 11,
    // #4860): without its tab's ids the Pro cannot place a back tab's agent (it opens in the front tab, on older
    // firmware Recent), while a selected tab with ids and no tiles only draws its grid from the count, as for a window
    // that predates tiles.
    const labels = ['', 'member names', 'tiles', 'ids of the other tabs', 'member ids']
    for (let n = capped.length; n >= 1; n--) {
      const others = capped.filter((s) => s !== selectedRow).slice(0, selectedRow ? n - 1 : n)
      const list = capped.filter((s) => s === selectedRow || others.includes(s))
      const attempts = [build(list, () => true, true), build(list, () => true), build(list, () => true, false, false),
        build(list, (s) => s.id === selected), build(list, () => false)]
      const at = attempts.findIndex(fitsFrame)
      if (at < 0) continue
      const parts = [...(at > 0 ? [`${labels[at]} dropped`] : []), ...(n < capped.length ? [`${capped.length - n} tab(s) left out`] : [])]
      if (parts.length) this.noteTrimmed(key, parts.join(', '))
      return attempts[at]
    }
    // A guard: a listed tab never reaches it under the window's ceilings. At n = 1 the selected tab with no ids and
    // its tiles is at most 9 + 9 + 24 × 11 tokens and about 2.6 KB (the window sends 24 tiles at most).
    this.noteTrimmed(key, 'tiles dropped, selected tab only')
    return build(selectedRow ? [selectedRow] : capped.slice(0, 1), () => false, false, false)
  }

  private noteTrimmed(key: string, what: string): void {
    if (this.swarmsTrimmedKey === key) return
    this.swarmsTrimmedKey = key
    this.log(`cable: swarms too large for one frame — ${what}`)
  }

  // ── machines ──────────────────────────────────────────────────────────────────────────────────────

  /** What the dial has been told about the wheel, as one comparable string. Order counts: it is render
   *  order, so two lists that differ only by a swap are a real change. */
  private static machinesKey(machines: CableMachine[], source: string, selected: string): string {
    return `${source}|${selected}|${machines
      .map((m) => `${m.id}:${m.name}:${m.state}:${m.local ? 1 : 0}`)
      .join('|')}`
  }

  /**
   * Push the machine wheel IF it differs from what the dial was last told.
   *
   * The diff is not an optimisation. `ui_local_machine_set` on the dial once rebuilt its wheel on every
   * arriving greeting, on the USB reader task, and that measured out at 31 session restarts an hour with
   * the agent list wiped each time — the screen sat on "0 agents" while the daemon believed it had said
   * otherwise. The dial hashes the rows again on its side; this is the half that stops the bytes leaving.
   */
  async syncMachines(force = false): Promise<void> {
    return this.listQueued('machines', force, (forced) => this.syncMachinesNow(forced))
  }

  private async syncMachinesNow(force: boolean): Promise<void> {
    const { machines, source } = await this.host.listMachines()
    if (this.listsWait(force && 'machines')) return
    const selected = this.host.selectedMachine()
    const key = CableSession.machinesKey(machines, source, selected)
    if (!force && key === this.lastMachinesKey) return
    this.lastMachinesKey = key
    this.log(`cable: machines → ${machines.length} (${source})${force ? ' [push]' : ''}`)

    const epoch = this.epoch
    // The key cleared, as the agents' cut does: a push that cannot read leaves the list to the tick's poll.
    const forget = () => { this.lastMachinesKey = '' }
    await this.send({ t: 'machines.begin' })
    for (const m of machines) {
      if (this.cut(epoch, forget, 'machines')) return
      await this.send({ t: 'machine', id: m.id, name: m.name, state: m.state, local: m.local })
    }
    if (this.cut(epoch, forget)) return
    await this.send({ t: 'machines.end', selected, source })
  }

  /**
   * Switch the dial to another machine.
   *
   * Always answered, including for the machine already selected: silence strands the dial on a spinner
   * until its own deadline, which reads as a hang rather than as "done, nothing changed" — the same rule
   * `models.list` follows.
   */
  private async selectMachine(machineId: string, isCurrent = () => true): Promise<void> {
    if (!machineId) return
    // Not while a pick is on its way elsewhere: this one replaces it, so the host has to hear of it. Answered here alone,
    // the slow pick landed afterwards and moved the check mark to a machine the person had left (Diego, 11-02).
    if (machineId === this.host.selectedMachine() && !this.host.pendingPick?.()) {
      await this.send({ t: 'machine.selected', machineId })
      await this.syncAgents()
      this.restoreInBackground()
      return
    }
    const result = await this.host.selectMachine(machineId)
    // An app selection may have moved again, or its cable closed, during the remote attachment.
    // The next queued selection corrects the host; never publish this obsolete acknowledgement.
    if (!isCurrent()) return
    if (!result.ok) {
      this.log(`cable: machine.select ${machineId} refused (${result.code})`)
      await this.send({ t: 'machine.error', machineId, code: result.code, message: result.message })
      return
    }
    this.log(`cable: machine.select → ${machineId}`)
    await this.send({ t: 'machine.selected', machineId })
    // NOT FORCED, and that is the fix for a switch that felt slow at random.
    //
    // Forcing both was right when the carousel showed ONE machine at a time: selecting another machine
    // replaced every tile, so the list and its history had to be re-streamed. The carousel now spans every
    // machine — `listAgentsFlat` reads the same 22 agents whichever row wears the ✓ — so a forced push
    // re-sends a list and a history the dial already has, 55 frames of it, and the `focus` the person is
    // waiting on queues behind them on the wire. Measured: 20 ms to write the focus, 1.7 s to land it.
    //
    // The diff still sends anything that GENUINELY changed, including a machine whose agents have only
    // just arrived in the cache — and [restored] means those, and only those, bring their history along.
    await this.syncAgents()
    await this.syncMachines()   // the ✓ moved: `machinesKey` carries the selection, so this pushes
    this.restoreInBackground()
  }

  /** One row changed — liveness, a rename, a count. Cheaper than re-streaming the wheel. */
  async machineState(machine: CableMachine): Promise<void> {
    await this.send({ t: 'machine.updated', id: machine.id, name: machine.name, state: machine.state, local: machine.local })
  }

  // Turn state is UNSOLICITED: the daemon reports every turn in every agent, including ones started at the
  // keyboard. A dial that only saw answers to its own sends would sit idle through most of what the
  // machine actually does.
  /**
   * `text` is the status line the tile draws — "Working…", the tool that is running, what it is waiting on.
   * It travels because without it the dial gets a card with a state and nothing to render: the tile knows
   * a turn is live and shows the user nothing that says so.
   */
  async turnStarted(agentId: string, text = '', update?: string): Promise<void> {
    this.activityEndedAt.delete(agentId)
    this.endsTold.delete(agentId)
    this.markLive(agentId)
    const read = {}
    this.activityReads.set(agentId, read)
    await this.send({ t: 'turn.started', agentId, text })
    await this.reholdNotice(agentId)
    // The paragraph the agent last wrote, so the working screen has a sentence before the footer is read.
    if (this.stepsActivity && update) await this.send({ t: 'turn.activity', agentId, text, action: clipUtf8(update, ACTION_MAX_BYTES) })
    if (!this.link?.isOpen || !this.canReadActivity()) { this.activityReads.delete(agentId); return }
    let activity: ActivitySnapshot | null = null
    try { activity = await this.readActivity(agentId) } catch { /* unavailable is not a status */ }
    // A terminal capture must never revive a completed turn or overwrite a newer heartbeat.
    if (this.activityReads.get(agentId) !== read) return
    this.activityReads.delete(agentId)
    await this.sendActivity(agentId, activity)
  }
  /** Whether there is any footer to read for this device: a round dial reads `activityText`, as it always did. */
  private canReadActivity(): boolean {
    return !!this.host.activityText || (this.stepsActivity && !!this.host.activitySnapshot)
  }
  private async readActivity(agentId: string): Promise<ActivitySnapshot | null> {
    // The snapshot is a newer door than the footer; only the device that asks for its extras depends on it,
    // and if it fails (an older core) that device still gets the footer.
    if (this.stepsActivity && this.host.activitySnapshot) {
      try { return await this.host.activitySnapshot(agentId) } catch { if (!this.host.activityText) throw new Error('no activity') }
    }
    const text = await this.host.activityText?.(agentId)
    return text ? { text } : null
  }
  /** The footer, and for a `steps-v1` device the agent's own sentence and the footer's timer beside it. */
  private async sendActivity(agentId: string, activity: ActivitySnapshot | null): Promise<void> {
    const steps = this.stepsActivity
    const seconds = activity?.elapsedSeconds
    await this.send({ t: 'turn.activity', agentId, text: activity?.text ?? '',
      ...(steps && activity?.action ? { action: clipUtf8(activity.action, ACTION_MAX_BYTES) } : {}),
      ...(steps && Number.isSafeInteger(seconds) && seconds! >= 0 && seconds! <= 2_592_000 ? { elapsedSeconds: seconds } : {}) })
  }
  private readonly activityReads = new Map<string, object>()
  /**
   * The turns this session has seen start and not end, and the questions still open: laid over the library's status for
   * a `player: 'library-v1'` device. The host's status comes from this computer's own cards alone; this also covers
   * another machine's agents and a turn found live by its footer. A page that said `idle` every ten seconds put a working
   * agent to rest on the device until its next event.
   */
  private readonly liveTurns = new Map<string, 'working' | 'question'>()
  private markLive(agentId: string): void {
    if (this.liveTurns.get(agentId) === 'question') return
    if (!this.liveTurns.has(agentId) && this.liveTurns.size >= 256) this.liveTurns.delete(this.liveTurns.keys().next().value!)
    this.liveTurns.set(agentId, 'working')
  }
  private readonly activityEndedAt = new Map<string, number>()
  private readonly activityLabels = new Map<string, string>()
  private activityRefreshAt = 0
  private activityRefreshAgent = ''
  private activityRefreshPending = false

  /** A turn may predate this bridge, or continue through a transcript compaction. */
  private async refreshFocusedActivity(): Promise<void> {
    const agentId = this.desiredFocus
    const link = this.link
    const now = Date.now()
    if (this.stopped || !this.isConnected || this.chief?.hasCable || !agentId || !this.canReadActivity()
        || this.activityRefreshPending || this.activityReads.has(agentId)
        || now - (this.activityEndedAt.get(agentId) ?? -Infinity) < 3_000
        || (this.activityRefreshAgent === agentId && now - this.activityRefreshAt < 3_000)) return
    this.activityRefreshAt = now
    this.activityRefreshAgent = agentId
    this.activityRefreshPending = true
    const read = {}
    this.activityReads.set(agentId, read)
    const current = () => !this.stopped && this.isConnected && this.link === link
      && this.desiredFocus === agentId && this.activityReads.get(agentId) === read
    try {
      const activity = await this.readActivity(agentId)
      if (!current()) return
      // A visible engine footer is direct evidence of work. Recover liveness even
      // when the transcript's turn.started happened before we attached.
      if (activity) this.markLive(agentId)
      if (activity) await this.send({ t: 'turn.started', agentId, text: activity.text })
      if (!current()) return
      await this.sendActivity(agentId, activity)
      if (this.activityLabels.get(agentId) !== (activity?.text ?? '')) {
        this.activityLabels.set(agentId, activity?.text ?? '')
        // The footer is the agent's screen text, which can quote the person's work; its length still shows a change.
        this.log(`cable: terminal activity ${agentId}: ${activity?.text ? `footer ${activity.text.length} chars` : 'no live footer'}`)
      }
    } catch { /* A capture failure says nothing about whether the turn ended. */ }
    finally {
      if (this.activityReads.get(agentId) === read) this.activityReads.delete(agentId)
      this.activityRefreshPending = false
    }
  }
  /** The tool the turn just started, as one line for a `steps-v1` device's working screen. Nobody else is told. */
  async turnStep(agentId: string, step: string): Promise<void> {
    this.markLive(agentId)
    if (!this.stepsActivity) return
    await this.send({ t: 'turn.activity', agentId, text: '', step })
  }
  /** The agent's reply as it streams: its latest paragraph as `action`, for a `steps-v1` device's working screen. Nobody else is told. */
  async turnReply(agentId: string, action: string): Promise<void> {
    if (!this.stepsActivity || !action) return
    await this.send({ t: 'turn.activity', agentId, text: '', action: clipUtf8(action, ACTION_MAX_BYTES) })
  }
  /** A connected device that wants `turn.stats`: the token reads are only worth doing for one. */
  get wantsStats(): boolean { return this.statsTurn && this.isConnected }
  /** A connected dial that says `appFilter`: only its reads should drive the app filter's choices. */
  get wantsApps(): boolean { return this.appFilter && this.isConnected }
  /** A connected dial that says `needs`: the rows are read for one alone. */
  get wantsNeeds(): boolean { return this.needs && this.isConnected }
  /** What this dial asks the host as, wherever the answer differs by dial: one that says `appFilter` can hold an app's
   *  ring while a window is open, any other holds the window's tab. */
  private get asItself(): { apps: boolean } { return { apps: this.appFilter } }
  /** The turn's test and commit counts, for a `stats: 'turn-v1'` device; nothing when none were seen. */
  async turnStats(agentId: string, stats: TurnStatsFields): Promise<void> {
    if (!this.statsTurn || !Object.keys(stats).length) return
    await this.send({ t: 'turn.stats', agentId, ...stats })
  }
  async turnDone(agentId: string): Promise<void> {
    this.endLive(agentId)
    this.activityReads.delete(agentId)
    this.activityEndedAt.set(agentId, Date.now())
    await this.send({ t: 'turn.done', agentId })
    await this.reholdNotice(agentId)
  }
  /**
   * A finished turn's recap.
   *
   * `tier` is how loudly to tell (lib/notifyTier.ts): `alert` beeps and wakes; `list` is a drawer entry only (`quiet`);
   * `silent` draws the tile only (`silent`). `quiet`/`silent` ride along as well as
   * `tier`, so firmware that predates `tier` still behaves. `subagent`: a sub-agent's end is not its main agent's.
   * `quota`: its turn ended on its account's quota, in that row's line (#5343).
   */
  async summary(agentId: string, recap: string, text: string, tier: Tier = 'alert', fullText?: string, subagent = false, quota?: string): Promise<void> {
    // The tile alone (#5343): its agent's quota row stands for it on a dial that says `needs`, and its failed turn in the
    // row's words follows on one whose firmware is older.
    if (quota !== undefined) tier = 'silent'
    if (!subagent) this.endLive(agentId)   // a sub-agent's end is not its main agent's
    if (!subagent && tier !== 'silent') this.endTold(agentId, tier === 'alert')
    this.activityReads.delete(agentId)
    this.activityEndedAt.set(agentId, Date.now())
    recap = extendShortRecap(recap, text)
    const { name, engine, machine } = this.whoIs(agentId)
    // The card carries the answer; the host is asked only when it did not, and not for long. The card's is the stored
    // copy as written, masked here; the host's comes masked already, and a second pass would drop another word at its cut.
    const full = this.fullField(this.longRecap ? (fullText !== undefined ? maskFullText(fullText) : await this.storedFullText(agentId, text)) : undefined)
    await this.send(this.withinCap({ t: 'summary', agentId, name, engine, machine, recap, text, ...full, tier, ...(tier === 'list' ? { quiet: true } : {}), ...(tier === 'silent' ? { silent: true } : {}) }))
    if (quota !== undefined && !this.needs) return this.turnError(agentId, quota)
    await this.reholdNotice(agentId)
  }

  /**
   * Pro firmware before 0.1.19, which the Max runs too, drops an agent's question whenever that agent leaves the asking
   * state (pod_model.c set_state): at a turn start, a turn's end or failure, and a live summary, which ends the turn
   * there. A turn no longer closes a notice card (2026-11-27): the card stayed open, off the Pro. It goes back held, a
   * drawer row, which the firmware's later sweeps keep; once a card, as those frames come again and again. From 0.1.19
   * (#4766) the firmware keeps a question until its close, and a notice card is a row of the `needs` frame: there this
   * only marks the inbox entry held and sends the drawer again. Never a question
   * frame, and nothing to a round dial: it keeps the card through them, and any question frame rings it. Never a prompt
   * an outside agent waits on, shown only as well: it goes with its wait, and its row would stay after the agent moved on.
   */
  private async reholdNotice(agentId: string): Promise<void> {
    const open = this.questionInbox.read(agentId)
    if (this.seqOn && open.ok && open.id.startsWith(SHOWN_ONLY_PREFIX) && open.questions[0].key === NOTICE_KEY
      && this.questionInbox.rehold(agentId, open.id)) await this.replaceNotifications()
  }

  /**
   * A frame over the cap makes `encodeCableFrame` throw and `send` drops it, so the dial never hears the message.
   * `full` is the one optional part of a summary, so it is what goes. A `voice.transcript`'s `text` goes too: neither
   * firmware reads it (round `cable_client.c`, Pro `pro_cable.c` `handle_voice_transcript`), and a long recording's
   * words would otherwise cost the dial its "sent". The margin holds the `uploadId` a voice reply adds and the `seq`
   * `send` adds.
   */
  private withinCap(msg: Message): Message {
    const drop = msg.t === 'voice.transcript' ? 'text' : 'full'
    if (!(drop in msg) || Buffer.byteLength(JSON.stringify(msg), 'utf8') <= CABLE_MAX_PAYLOAD - 256) return msg
    const { [drop]: _dropped, ...rest } = msg
    return rest as Message
  }

  /** The whole answer behind a card, from the host's newest stored turn, if that turn IS this card's. */
  private async storedFullText(agentId: string, text: string): Promise<string | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const wait = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 750) })
      const newest = (await Promise.race([this.host.recentSummaries(agentId), wait]))?.[0]
      // The host's text was masked as a stored body is: this card's text, masked the same way, is it when they match.
      return newest && newest.text === maskRecapText(text) ? newest.fullText : undefined
    } catch { return undefined } finally { clearTimeout(timer) }
  }

  /**
   * The name, engine and machine that ride on every `summary`, and the name and machine on every `question`.
   *
   * The dial holds ONE TAB's agents, and a turn can finish on any of them — the drawer row and the
   * question card for an agent off this tab have nobody to ask but the frame. Sent on every card rather
   * than only the off-tab ones: the dial then has one path, and a tab switch mid-flight cannot strand a
   * card with an id and no name.
   *
   * Name and machine are cut to what the dial keeps: they are the host's words, of any length, and a frame of a few KB
   * of them passed the cable cap and was dropped, the card with it.
   */
  private whoIs(agentId: string): { name: string; engine: string; machine: string } {
    const who = this.host.describe(agentId)
    if (!who) return { name: '', engine: '', machine: '' }
    return { name: dialText(who.name, NAME_MAX), engine: who.engine, machine: dialText(who.machine, NAME_MAX) }
  }
  /**
   * Replace the dial's whole drawer with what the window still has unread.
   *
   * Sent once per attach, because that is the one moment the dial is known to have nothing: its rows
   * live in RAM and an OTA, a replug or a flash takes them. Measured on a flash: a turn ended at
   * 17:46:19, the dial came back at 17:46:26, a question arrived at 17:46:28 — and the pill read 1
   * against the window's 2 from then on, with nothing to bring them back together.
   *
   * The window sends ids and kinds; the name, machine and recap are filled in HERE, from what this
   * daemon already knows, so those never have a second source that can disagree.
   *
   * With no list given the dial asks for its own: one that says `needs` is told fewer rows than the dial beside it.
   */
  async replaceNotifications(items?: UnreadNotification[]): Promise<void> {
    // Before the read: a drawer that waits out a greeting's attach reads read the window's unread list for nothing (#5257).
    if (this.listsWait('drawer')) return
    items ??= this.host.listUnread({ needs: this.needs })
    const replay = { seen: new Set<string>() }
    this.notificationReplay = replay
    const link = this.link
    const kept = items.filter((item) => dialKeepsId(item.agentId)).slice(0, 8)
    const rows = await Promise.all(kept.map(async (item) => {
      const who = this.whoIs(item.agentId)
      // A QUESTION BRINGS ITS OWN WORDS; a finished turn takes the recap this daemon summarised. The
      // dial cannot supply either after a reboot, and a row with neither renders as the word its type
      // used to assume — "done", on a question nobody has answered.
      let summary = item.text
      if (!item.question && summary.trim().length < 20) {
        try {
          const saved = (await this.host.recentSummaries(item.agentId))[0]
          summary = summary ? extendShortRecap(summary, saved?.text ?? '') : saved?.recap ?? ''
        } catch { /* keep the supplied text if history cannot be read */ }
      }
      return { agentId: item.agentId, name: who.name, machine: who.machine, summary: noticeSummary(summary),
        question: item.question, ...(notificationReadToken(item.readToken) ? { readToken: item.readToken } : {}) }
    }))
    if (this.notificationReplay !== replay) return
    this.notificationReplay = undefined
    if (this.link !== link || this.stopped || this.listsWait('drawer')) return
    // The round dial is rung a failed turn once, as turn.error, and its drawer goes with its RAM: one that failed while it
    // was unplugged never showed on it. Its drawer carries them, `failed` on the row (ui_notif_replace, which neither
    // rings nor wakes it). A Pro or Max is told nothing of it, nor a dial that has not said hello yet, which may be one.
    // Read after the history: a turn that started or a tap while it was read ended the failure, and a drawer read before
    // it brought the failure back after its turn.started.
    const round = this.greetedMac !== null && !this.swarmMembers
    const failed = new Map((round ? this.host.failedRows?.({ needs: this.needs }) ?? [] : []).map(({ agentId, text }) => [agentId, text] as const))
    // Reading clears the notice, not the underlying question. Versioned clears
    // cannot eat a newer turn whose history happened to take longer to load.
    const unseen = (row: { agentId: string; question: boolean; readToken?: string }): boolean =>
      (row.question || !replay.seen.has(row.agentId)) && !replay.seen.has(`${row.agentId}\0${row.readToken}`)
    const listed = rows.filter(unseen).map((row) => !row.question && failed.has(row.agentId) ? { ...row, failed: true } : row)
    // A failed agent the window lists no row of gets one of its own; a row of the window's, a question too, stays its one.
    const named = new Set(kept.map((item) => item.agentId))
    const added = [...failed].filter(([agentId]) => !named.has(agentId) && dialKeepsId(agentId)).slice(0, 8)
      .map(([agentId, text]) => {
        const { name, machine } = this.whoIs(agentId)
        // An outside agent's failure carries no words, and the round draws a news row of no summary as done: it gets
        // the words the round itself shows for a turn.error with none (ui_turn_error).
        const summary = text.trim() ? noticeSummary(text) : 'The turn failed'
        return { agentId, name, machine, summary, question: false, failed: true }
      }).filter(unseen)
    // The dial keeps a question as a row of this drawer, and the drawer replaces them all. A live dial was asked its
    // questions already: one the window's list leaves out (its mark turned into news, the person looked, the eight-row
    // cap) goes back on it as a row, first, in place of that agent's news (2026-11-18). An ask would beep and wake it
    // at every change of that list. A greeting dial lost them with its RAM, and its push asks them after this drawer.
    const carried = new Set(listed.filter((row) => row.question).map((row) => row.agentId))
    // Owed is this dial's own rule here (dialKeeps); owedQuestions stays the same for any kind of dial beside it.
    const open = this.greeting ? []
      : this.owedQuestions().filter(({ agentId, id }) => !carried.has(agentId) && this.dialKeeps(agentId, id) && !this.isRow(id))
    const back = new Set(open.map(({ agentId }) => agentId))
    const rest = listed.filter((row) => !back.has(row.agentId))
    // Questions before news within the eight: a question cut for a news row was asked again, a beep, at every change. A
    // failed turn's own row goes before the window's news, as a failure rings where a finished turn may not.
    const eight = [
      ...open.map(({ agentId, questions }) => {
        const { name, machine } = this.whoIs(agentId)
        return { agentId, name, machine, summary: noticeSummary(questions[0].q), question: true }
      }),
      ...rest.filter((row) => row.question),
      ...added.filter((row) => !back.has(row.agentId)),
      ...rest.filter((row) => !row.question),
    ].slice(0, 8)
    const drawer = fitDrawer(eight)
    if (drawer.length < eight.length) this.log(`cable: notif.replace over the cap, dropped ${eight.length - drawer.length} rows`)
    // Before the frame, so an ask that overtakes it stays marked.
    this.questionInbox.forget(new Set(drawer.filter((row) => row.question).map((row) => row.agentId)))
    await this.send({ t: 'notif.replace', items: drawer })
    // One the eight rows could not hold is given back now, by giveQuestion's rule. A greeting gives them as its push ends.
    if (!this.greeting) await this.resendQuestions()
  }

  /**
   * A harness the window has now looked at — drop its drawer row on the dial.
   *
   * The dial's own gesture is a tap, which already reaches the window as
   * `agent.open`. This is the other direction, and without it the two counts
   * separate the moment somebody switches to the tab a notification was about.
   *
   * Fire and forget, like every other card: a dial that predates the message
   * counts it as unknown and drops it, which is the behaviour it has today.
   */
  async agentSeen(agentId: string, readToken?: string): Promise<void> {
    if (!agentId) return
    if (readToken !== undefined && !notificationReadToken(readToken)) return
    this.notificationReplay?.seen.add(readToken ? `${agentId}\0${readToken}` : agentId)
    await this.send({ t: 'notif.seen', agentId, ...(readToken ? { readToken } : {}) })
  }
  /** A failed turn. [quota]: it failed on its account's quota, in that row's line (#5343). A dial that says `needs` has its
   *  agent's Needs you row in the card's place, so the turn ends there with no card; one whose firmware is older, which gets
   *  no row, is told the failure in the row's words. */
  async turnError(agentId: string, message: string, quota?: string): Promise<void> {
    if (quota !== undefined && this.needs) return this.turnDone(agentId)
    this.endLive(agentId)
    this.activityReads.delete(agentId)
    this.activityEndedAt.set(agentId, Date.now())
    this.endTold(agentId, true)
    await this.send({ t: 'turn.error', agentId, message: quota ?? message })
    await this.reholdNotice(agentId)
  }
  /** That agent's turn's end was told as news: [alert], whether it sounds where a dial sounds one. */
  private endTold(agentId: string, alert: boolean): void {
    this.endsTold.delete(agentId)
    this.endsTold.set(agentId, alert && this.greetedBoard !== 'max')
    if (this.endsTold.size > ENDS_KEPT) this.endsTold.delete(this.endsTold.keys().next().value!)
  }
  /**
   * That agent's quota row ([row], made now) stands for the end of its turn: one entry and one ring a stop (#5343). [ends]:
   * the end this dial was just told, within QUOTA_TURN_MS; otherwise no card of that turn was told nor is to come. On a
   * dial that says `needs`, the card's news row goes, as a window's look takes it (`notif.seen`: the round dial's drawer
   * row, the Pro's Notices entry; the Max takes none and keeps its bell's), and where the card rang the row rings no second
   * time. Marked before the first wait, so the rows' frame the devices send next reads it. One whose firmware is older than
   * `needs` gets no row: it is told the failed turn in the row's words, which takes the place of the card it was told (its
   * drawer keeps one row an agent, round ui_turn_error and Pro pod_model_unread_add), within the 30 s its beep is
   * coalesced in. Another computer's row has no [line]: that dial was told its card, and is told the stop once (#5683).
   */
  async quotaReplaced(agentId: string, row: Pick<QuotaNew, 'id'> & Partial<QuotaNew>, ends: boolean): Promise<void> {
    const rang = this.endsTold.get(agentId)
    this.endsTold.delete(agentId)
    if (!this.needs) return row.line === undefined ? undefined : this.turnError(agentId, row.line)
    if (!ends || rang === undefined) return
    if (rang && row.newAt !== undefined) this.needsDial.rang(row.id, row.newAt)
    await this.agentSeen(agentId)
  }
  /**
   * That agent's engine stopped mid-turn with no end (#5545): a dial that says `needs` holds it as the row the needs frame
   * carries, and one whose firmware is older is told it as one failed turn in the row's words, which rings and is its
   * drawer's failed row.
   */
  async stoppedMidTurn(agentId: string, line: string): Promise<void> {
    if (this.needs) return
    await this.turnError(agentId, line)
  }
  /**
   * An agent stopped to ask.
   *
   * NO `quiet` HERE, and the reason is that a question is a job rather than news. A summary's `quiet`
   * asks "is somebody looking at this right now" and that is the whole of what a finished turn needed.
   * A question outlives the glance: it is answered or it is not, and until it is answered it is still
   * owed (owner, 2026-09-24).
   *
   * Asking it anyway was self-defeating besides. Showing a question asks the window to bring that agent
   * forward, so by the time anyone could answer "is it on screen" the answer was yes — every question
   * came through quiet, no row was ever recorded, and looking away later left nothing behind.
   */
  async question(agentId: string, id: string, questions: unknown, worded = false): Promise<void> {
    // Nobody could close it: it would stay on the dial for good.
    if (!agentId || !id) return
    this.questionInbox.set(agentId, id, dialForm(agentId, id, questions, this.questionLong))
    // [worded]: the words of a wait told as a dialog before, whose Needs you row rang here: told, so the round dial files
    // them with no second beep (#6222). One with no such row was told nothing yet.
    if (worded && this.needs && this.questionTier) this.questionInbox.rang(agentId, id)
    // During a greeting too: the core asks its open questions again while the dial greets, after its marking ran. Not one
    // this dial was told since it greeted: telling its row as rung again would drop what NeedsDial keeps of it, and a row
    // the person set aside would come back opening by itself.
    if (this.greetedMac !== null && !this.questionInbox.told(agentId, id)) this.toldBefore(agentId, id)
    this.liveTurns.set(agentId, 'question')
    // The dial beeps at each ask, and the devices and the core ask again what a dial should hold as it arrives or they
    // reconnect: it goes by giveQuestion's rule, rung once and never again after the dial was told it, and during a
    // greeting it waits for the walk. One the inbox cannot hold whole is kept as its summary, and rung in its words.
    const open = this.questionInbox.read(agentId)
    if (!open.ok || this.greeting) return
    if (this.greetedMac === null && !this.heldSaid) {
      this.heldSaid = true
      this.log('cable: question · held for the greeting')
    }
    await this.giveQuestion(agentId, id, coreWords(agentId, id, open.questions[0].q))
  }
  /** A question the dial reads when its row is opened and is never asked: a notice restored after the devices process
   *  restarted rang before it (cable/notices.ts), or the next of an agent's queued questions in the same turn (#5520).
   *  [replaces]: it takes the place of the agent's open pane question, which no close will name. */
  async hold(agentId: string, id: string, questions: unknown, replaces = false): Promise<void> {
    const open = this.questionInbox.read(agentId)
    // A quiet prompt of Clarify's turn (Diego, 2026-12-01) takes the place of a card with no frame of its own, and that
    // card's close is dropped from here on: an older round dial kept its screen up. A pane question's only when the next
    // replaces it, as every dial kept the first's frame and words: a card held over a stale one closes nothing.
    const closed = open.ok && open.id !== id && (replaces || open.id.startsWith(SHOWN_ONLY_PREFIX)) && this.shows(agentId, open.id)
    this.questionInbox.set(agentId, id, dialForm(agentId, id, questions, this.questionLong), true)
    if (closed) await this.sendClose(agentId, open.id)
  }
  /** Whether the dial has that open question as a frame or a drawer row. `refile` says whether one it was told is off it,
   *  and marks it: for a question on its way out alone. */
  private shows(agentId: string, id: string): boolean {
    return !this.isRow(id) && this.questionInbox.told(agentId, id) && !this.questionInbox.refile(agentId, id)
  }
  /** What this dial would be asked again had it lost its questions, by the same rule: for a dial plugged in beside this
   *  one, which nothing else asks. */
  owedQuestions(): ReturnType<QuestionInbox['open']> {
    return this.questionInbox.open().filter(({ agentId, id }) => this.owed(agentId, id))
  }
  /** A turn ended: its agent is no longer live. */
  private endLive(agentId: string): void {
    this.liveTurns.delete(agentId)
  }

  /**
   * That question is no longer waiting — answered in the app, or in the pane by hand.
   *
   * Carries the id so a dial showing a DIFFERENT question cannot be closed by a stale message: the two
   * screens are minutes apart on a slow question, and closing the wrong one loses an answer the user was
   * halfway through giving.
   */
  async questionClose(agentId: string, id: string): Promise<void> {
    if (!this.questionInbox.close(agentId, id)) return
    // Answered: the turn goes on (its end clears it).
    if (this.liveTurns.get(agentId) === 'question') this.liveTurns.set(agentId, 'working')
    await this.sendClose(agentId, id)
  }
  /** Its close's frame. A close of an id the dial cannot keep, or one that does not fit a frame, names a question no frame
   *  carried (giveQuestion; a question's frame is the larger): the dial never had it, and send would drop an over-cap one
   *  as this side's bug. The inbox keeps no id past 6500 bytes; the close came anyway. */
  private async sendClose(agentId: string, id: string): Promise<void> {
    const close = { t: 'question.close', agentId, id }
    if (this.dialKeeps(agentId, id) && fitsFrame(close)) await this.send(close)
  }

  async focusAgent(agentId: string): Promise<void> {
    this.desiredFocus = agentId
    const sent = await this.send({ t: 'focus', agentId })
    if (sent && this.desiredFocus === agentId) this.appFocusUnsent = false
  }

  /**
   * The desktop window moved to an agent — bring the dial with it.
   *
   * A dial on an app's ring (it says `appFilter` and holds no tab) is not moved to an agent its last list lacks: it walks
   * that app, and a focus off its ring would land on nothing. Nothing is sent and the record keeps the agent the dial is
   * on; the tab coming back lands it on the window's agent (viewChanged).
   */
  async followApp(machineId: string, agentId: string): Promise<void> {
    if (this.appFilter && !this.lastRing.some((a) => a.id === agentId) && this.host.activeSwarm(this.asItself) === '') return
    await this.follow(machineId, agentId)
  }

  /**
   * Bring the dial to an agent: the window's follow, and a local one.
   *
   * ⚠️ THE `desiredFocus` GUARD IS WHAT KEEPS THIS FROM OSCILLATING. The two screens drive each other: the
   * dial's own carousel reports `focus` up, the daemon hands that to the app, the app opens that agent's
   * terminal, and the app opening a terminal is exactly what calls this. Answering it with another `focus`
   * closes the ring. So: say nothing when the record already names that agent.
   *
   * The record is one field written by both sides (see desiredFocus). It used to be two, and the ring
   * closed through the gap between them.
   *
   * The list comes first, but attaching to the machine does not. The dial now holds the active tab's
   * panes across all machines. Waiting for the separate remote attachment held even a newer LOCAL
   * selection behind the network, leaving the round unit on the old pane. Update the machine wheel
   * separately, still in order, so a slow attachment cannot block the selected pane.
   */
  private async follow(machineId: string, agentId: string): Promise<void> {
    if (!this.link?.isOpen || this.greetedMac === null) return
    if (!agentId) return

    // Read now: the focus step below writes the record. Desktop re-sends the same focus whenever its visible panes change,
    // and a dial's own turn comes back as an echo: neither is anyone choosing anything (review of #2504).
    const moved = agentId !== this.desiredFocus || this.appFocusUnsent
    const generation = ++this.appFocusGeneration
    const swipe = this.swipeGeneration
    const task = this.appFocusTail.then(async () => {
      // A newer desktop selection, or a Pro's swipe, made this queued one obsolete before it started.
      if (generation !== this.appFocusGeneration || swipe !== this.swipeGeneration) return
      this.drivingSince = Date.now()
      this.drivingAppFocus = true
      try {
        // Already where the window is: nothing to command. The record is right either way — this is the
        // window FOLLOWING the dial, and the dial's own report wrote it.
        if (agentId === this.desiredFocus && !this.appFocusUnsent) return
        // Said before the frame goes out, not after: the frame itself succeeds either way.
        const unknown = this.host.knows?.(agentId) === false
        this.log(`cable: following the app to agent ${agentId}${unknown ? ' — NOT in this daemon\'s list, the dial has no tile for it' : ''}`)
        this.armFocusEcho(agentId)
        // THE LIST FIRST, THEN THE FOCUS — the fix for "clicking a rail agent that has no tile does not
        // move the dial".
        //
        // A focus names a tile the dial has to CENTRE, and the dial can only centre what its ring walks.
        // The click that brought us here is usually the very thing that changed the ring: opening an
        // agent that had no tile puts it on the desk, and until that list is pushed the dial is still
        // walking a ring where that agent sits off it — where the device drops the focus, by design, with
        // no column to move to. Racing the two produced exactly the reported symptom: mostly it worked
        // (the tick's push arrived first), sometimes it did not, and nothing in either log said which.
        //
        // The record is written BEFORE the push so the re-assert at the end of syncAgents names the agent
        // we are moving to, not the one we are leaving — otherwise the dial visibly steps onto the old
        // tile on its way. Cheap when nothing changed: syncAgents returns without sending a frame.
        this.desiredFocus = agentId
        this.appFocusUnsent = true
        await this.syncAgents()
        if (generation !== this.appFocusGeneration || swipe !== this.swipeGeneration) return
        await this.focusAgent(agentId)   // writes the record
      } finally {
        this.drivingAppFocus = false
      }
    })
    // Keep the queue usable after one transport failure. The local websocket intentionally
    // fire-and-forgets followApp, so the session log is the only place an unexpected rejection would
    // otherwise be visible; consume it here rather than creating an unhandled rejection.
    const focused = this.appFocusTail = task.catch((err) => {
      this.log(`cable: could not follow app focus (${errorKind(err)})`)
    })
    const machineTask = this.appMachineTail.then(async () => {
      await focused
      const isCurrent = () => generation === this.appFocusGeneration
      if (!isCurrent() || !machineId) return
      // Only a focus that really moved replaces a pick on its way elsewhere (see selectMachine).
      if (machineId === this.host.selectedMachine() && !(moved && this.host.pendingPick?.())) {
        // An older attachment to this same machine may have finished without acknowledging it,
        // because a newer pane superseded that request. The wheel still needs its selection.
        await this.syncMachines()
        return
      }
      this.log(`cable: following the app to machine ${machineId}`)
      await this.selectMachine(machineId, isCurrent)
    })
    const selected = this.appMachineTail = machineTask.catch((err) => {
      this.log(`cable: could not follow app machine (${errorKind(err)})`)
    })
    await Promise.all([focused, selected])
  }

  /**
   * A person's prompt, or another local cause, in the app in front: the dial turns to its agent the way it follows the
   * window, so the move keeps its queue, its list before its focus and its echo guard (no swipe rest starts from the
   * echo). Not through followApp: the list read here holds the agent, and a tile the dial has not been sent yet must
   * still be reached.
   *
   * Only a dial whose ring holds the agent moves. One that walks another app's ring (a pick on the dial), a window's tab
   * or a second dial's other ring keeps its place and its record: a focus it has no tile for would land on nothing.
   */
  async followLocal(agentId: string, cause: FollowCause): Promise<void> {
    if (!this.isConnected) return
    // Taken before the read: reads can end out of order, and an earlier follow's must not land after a later one's, of
    // any cause, even a later one for the agent already shown.
    const generation = ++this.followGeneration
    const swipe = this.swipeGeneration
    // Already there: a stuck engine repeating its event costs no list read. Still told, as a host gives each thread report
    // one outcome.
    if (agentId === this.desiredFocus && !this.appFocusUnsent) return this.host.localFollowed?.(cause, 'shown')
    const { agents } = await this.agentSnapshot()
    // Unplugged during the read: the move would send nothing, and a move that never happened is not counted.
    if (!this.isConnected || generation !== this.followGeneration || swipe !== this.swipeGeneration) return
    if (!agents.some((a) => a.id === agentId)) return this.host.localFollowed?.(cause, 'no-tile')
    this.host.localFollowed?.(cause, 'moved')
    await this.follow(this.host.localMachine().id, agentId)
  }

  /**
   * The cable host turned the view of the dials that say `appFilter` while a window is open: its tab, or the shown app's
   * ring. Such a dial is sent its tabs, then its list, at once rather than on the next tick; back on the tab it lands on
   * the window's agent after the list. On an app's ring the host names no window focus.
   */
  async viewChanged(): Promise<void> {
    if (!this.wantsApps) return
    await this.syncSwarms()
    // At once: a machine list is otherwise held a second after the last push. The gap is opened in the queue, just before
    // this push, as a push still in flight when the view turned would close it again. Let through, not forced, so a list
    // that did not change is not sent twice. Back on the tab, the push that brings it lands on the window's agent when the
    // tab holds it (syncAgentsNow); the follow after it brings the machine, and the focus for one the tab does not hold.
    await this.queued(() => {
      this.agentsPushedAt = -Infinity
      return this.syncAgentsNow(false)
    })
    const focused = this.host.appFocus?.(this.asItself)
    if (focused) await this.followApp(focused.machineId, focused.agentId)
  }

  /** A listed line, never text: the dial, the Pro and the Max show the same words (toastLine.ts, #5364). */
  async toast(line: ToastLine): Promise<void> {
    await this.send({ t: 'toast', text: toastText(line) })
  }

  /** Words or an answer the router refused, as its agent's machine could not be reached (#5598); or a Stop refused so, or
   *  that failed on its computer, its key gone in or not (#6216). A Stop the core gave no answer to counts as failed.
   *  An agent the host cannot describe (the fleet off) is named by the ring the dial holds; one the ring lacks too is
   *  refused by Harness, never "Not sent:  did not answer." with no name (#5598 review). */
  private notAnswered(agentId: string, kind: 'no_answer' | 'not_stopped' = 'no_answer'): Promise<void> {
    const name = this.whoIs(agentId).name || this.lastRing.find((a) => a.id === agentId)?.name
    return this.toast(name ? { kind, name } : { kind: 'refused', app: 'harness' })
  }

  /** A hand turned the dial to `agentId`: a turn still resting on another agent ends there, and this one rests if a rest
   *  on it switches a pane. */
  private restOn(agentId: string): void {
    const pending = this.swipeRest
    this.endRest()
    if (pending && pending.agentId !== agentId) this.host.swipeEnded?.(pending.agentId, 'superseded', this.asItself)
    if (!this.host.swipeSwitches?.(agentId, this.asItself)) return
    const timer = setTimeout(() => {
      this.swipeRest = null
      // The app may have moved the dial since (a prompt, a tapped notice): the dial rests only on the agent it still shows.
      try {
        if (this.desiredFocus === agentId) this.host.swipeEnded?.(agentId, 'rest', this.asItself, this.tell)
        else this.host.swipeEnded?.(agentId, 'superseded', this.asItself)
      }
      // Thrown out of a timer, it would end the whole devices process.
      catch (error) { this.fault(error) }
    }, SWIPE_REST_MS)
    timer.unref?.()
    this.swipeRest = { agentId, timer }
  }

  /** Ends a pending rest without telling the host: the caller says why, if anyone is to hear it. */
  private endRest(): void {
    if (this.swipeRest) clearTimeout(this.swipeRest.timer)
    this.swipeRest = null
  }

  /** The agent's host says the dial may not do this with it. A host that says nothing (an older one, a window's tab)
   *  allows it. */
  private lacks(agentId: string, cap: 'v' | 'f' | 'a'): boolean {
    const caps = this.host.capsOf?.(agentId, this.asItself)
    return caps !== undefined && !caps.includes(cap)
  }

  /** The agent runs in another app or terminal. A host that names no app for it (an older one, a window's tab) holds
   *  Harness agents only. */
  private outsideHarness(agentId: string): boolean {
    const host = this.host.hostOf?.(agentId, this.asItself)
    return host !== undefined && host !== 'harness'
  }

  private hostName(agentId: string): string {
    return hostDisplayName(this.hostId(agentId))
  }

  /** What a refused fork shows, by its code alone (#5364): a turn in progress names the agent when the host can. */
  private notForked(agentId: string, code: string): ToastLine {
    if (code === 'AGENT_NOT_FOUND') return { kind: 'fork_gone' }
    if (NEVER_FORKS.has(code)) return { kind: 'fork_never' }
    const name = code === 'AGENT_BUSY' ? this.host.describe(agentId)?.name : undefined
    return name ? { kind: 'fork_after_turn', name } : { kind: 'fork_failed' }
  }

  /** The app an agent runs in, by id: '' for a host that names none. */
  private hostId(agentId: string): string {
    return this.host.hostOf?.(agentId, this.asItself) ?? ''
  }
}
