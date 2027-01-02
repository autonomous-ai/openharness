/**
 * What the parts of Chief hand each other (devices/harness-pro/docs/chief.md). Listen fills a Reader from the person's
 * agents; the brain reads it, hears the person and keeps the decisions; the devices process lights, speaks and delivers
 * (devices/chiefClient.ts).
 */
import type { Hands } from './brain/moment.js'
import type { Book } from './shared/book.js'

/** One thing written in an agent's conversation, as Listen keeps it: a line of `events/<machine>/<agent>.jsonl`. */
export interface ChiefMessage {
  /** Its number in that agent's file, higher for newer. Never reused, so a decision can name the message it came from. */
  n: number
  /** When it was written, ISO. */
  at: string
  /**
   * `person`: the person's own words, typed or spoken. `agent`: this agent's. `other`: another agent's words to it, or a
   * program's, never the person's. `harness`: a notice, such as a limit reached. What an agent ran is no message.
   */
  from: 'person' | 'agent' | 'other' | 'harness'
  /** Keys and tokens already taken out. */
  text: string
  /** It was longer than a message may be here: this is its start and its end. */
  cut?: true
  /** Of `agent`: told in passing, between two calls of its turn (listen/history.ts). What a turn ends with is its answer. */
  update?: true
  /** Of `agent`: read off its screen, before its history had it or because that never does. The same question may follow from there. */
  onScreen?: true
  /** Of `other`: words that answer nothing and are learnt from by nobody, as the agent still waits: a program's, a hook's or a
   *  schedule's, and what a guest typed while it held control, or what nobody can tell the person typed (listen/own/whose.ts). */
  program?: true
}

export type ChiefState = 'working' | 'idle' | 'asking' | 'failed' | 'stopped' | 'gone'

/** One of the person's agents, with no model involved: what code knows of it. */
export interface ChiefAgent {
  id: string
  machine: string
  machineName: string
  /** The conversation it is in, by its engine's id. None while it is between two. */
  conversation?: string
  name: string
  /** As people know it: Claude Code, Codex. */
  engine: string
  /** As a Pro knows its logo by: claude, codex. */
  engineId?: string
  folder: string
  state: ChiefState
  /** Of an agent outside Harness: the app it is in, by name. What it asks is answered there. */
  app?: string
  /** The question open on its screen, while `asking`. [isLeave]: it asks leave to run a command, which is answered on that computer and never through Chief. */
  question?: { id: string; text: string; options: string[]; isLeave?: true }
  /** The agent that started it, by name. */
  startedBy?: string
  /** Its newest message's number, 0 for none. */
  last: number
  /** The newest message to it, from the person or another agent. It may be the answer to what the agent asked before, or be
   *  about something else: only its words tell (brain/still.ts). */
  answered: number
  /** The newest message from the person themselves, 0 for none. */
  person: number
  /** When that was, ISO; empty for none. Live lists the agent they wrote to last first. */
  personAt: string
  /** When it last changed, ISO. */
  at: string
}

export interface ChiefChange {
  agent: ChiefAgent
  /** What was written since the last change, oldest first. */
  messages: ChiefMessage[]
  /** Its turn ended with this: it finished, asks or failed. */
  ended: boolean
  /** Said before what was already told: the rest of an agent's last day, read after its newest turn at the first start.
   *  Their numbers are lower than those told, and nothing in them is news. */
  older?: true
}

/** A Claude Code or Codex account of the person's, as `harness accounts` tells of it: what they call it and how much of its
 *  limits is used, and nothing else of it. One that several computers are signed in to is one. */
export interface ChiefAccount {
  /** Theirs once they gave it one. Until then it is `System default` on every computer, so one name may stand for several
   *  accounts: they are told apart by their computers. Never an e-mail address. */
  name: string
  /** As people know it: Claude Code, Codex. */
  engine: string
  /** The computers signed in to it, by name, this one first. */
  machines: string[]
  /**
   * What is used of each window its engine tells of: the five hours of a session, the week, and the week of one model alone
   * once that is spent. `used`: 0 to 100. `resetsAt`, and `at`, when it was read: ISO. One that has reset since is not here,
   * and none is where nobody could read them.
   */
  limits: Array<{ window: 'session' | 'week'; model?: string; used: number; resetsAt?: string; at: string }>
  /** While it is at its limit: until when, ISO. */
  atLimit?: string
}

/** Whether the person is at it, from what they do and nothing else: no screen, camera or list of windows is looked at. */
export interface Presence {
  /** In the last ten minutes they wrote to an agent on any computer of theirs, spoke to Chief, touched a Pro or unlocked this
   *  computer; and it is not locked. */
  there: boolean
  /** Since when that is so: as they came, or as they were last seen or locked it. ISO; empty when they were never seen. */
  since: string
  /** When they last did any of that, ISO; empty for never. */
  lastWord: string
  /** When this computer's keyboard or mouse, or a Pro, was last touched, ISO, where that is known: then [there] goes by it alone, as what they write to an agent
   *  comes from anywhere. */
  deskAt?: string
  /** They came back, after ten minutes away or more: when they had gone, ISO, as they last did something at any computer of
   *  theirs or locked this one. */
  wentAt?: string
}

/** What is new since the person went (listen/presence.ts `newSince`). */
export interface NewSince {
  /** Decisions that opened since and wait for them, the first opened first. */
  opened: Decision[]
  /** Those that ended since without them: their agent moved on. */
  decided: Decision[]
  /** What they had asked an agent for themselves and it has finished since: their words, and its last. The newest first. */
  finished: Array<{ agent: ChiefAgent; asked: ChiefMessage; said: ChiefMessage }>
  /** What they had asked for themselves and stopped on an error since, not on a limit of the account. The newest first. */
  broken: Array<{ agent: ChiefAgent }>
}

/** One thing the person typed to an agent, in a session of whatever age, and what stood there before it (decide/collect.ts). Keys and tokens are taken
 *  out already. */
export interface PastAnswer {
  /** The session, by its own id: Harness may never have had it. */
  agent: string
  machine: string
  /** The folder it ran in, by its name. */
  project: string
  /** When they wrote it, ISO. */
  at: string
  /** The end of what the agent had last said, and what they had begun that with, or nothing. */
  said: string
  began: string
  /** The end of their talk, both sides, the newest last: they write while it works, so any of what it told there may be what they answer. [message]: its number where Chief followed it, and 0 in an old session.
   *  None from a computer whose Harness is older. */
  talk?: Array<{ from: 'agent' | 'person'; message: number; at: string; text: string }>
  /** Their words. Of a form: what they took of it, or wrote in its place. */
  words: string
  /** It was a form of the agent's: what it asked, and what it offered. */
  form?: { question: string; options: Array<{ label: string; description: string }> }
}

/** Every agent of the person's, on every computer of theirs that answers. Another account's are never here. */
export interface Reader {
  /** Listen also reads conversations in other apps. Only then can Chief say so. */
  readonly readsOutside?: boolean
  /** The person was told so: it may read them now. Asked as often as that is known. */
  readOutside?(): void
  agents(): ChiefAgent[]
  agent(id: string): ChiefAgent | undefined
  /** One agent's messages, oldest first: the newest [limit], or those around a number. [by]: only what that one wrote. [since]: none from before that time, ISO. */
  read(id: string, options?: { before?: number; after?: number; limit?: number; by?: ChiefMessage['from']; since?: string }): Promise<ChiefMessage[]>
  /** The messages that come closest to the words, the best first (listen/search.ts). [agents]: only in these conversations. [by]: only
   *  what these wrote. [called]: what an answer would call it, which counts for more. `part`: how much of the words it has, 1 for all of them. */
  search(words: string, options?: { agents?: readonly string[]; since?: string; limit?: number; by?: ReadonlyArray<ChiefMessage['from']>; called?: RegExp }): Promise<Array<{ agent: ChiefAgent; message: ChiefMessage; part: number }>>
  /** How many commands the agent still runs though its turn is over, asked of its computer now. Null: nobody can tell. */
  runs(id: string): Promise<number | null>
  /** Told of a change once what it holds is on disk. */
  follow(changed: (change: ChiefChange) => void): () => void
  /** `isOld`: its Harness is from before computers told each other what their agents say, so nothing is known of those there. */
  machines(): Array<{ id: string; name: string; reachable: boolean; isOld?: true }>
  /** The person's accounts, as last read: at the start, every five minutes, and once an agent stops at a limit. None before
   *  the first computer has answered. */
  accounts(): ChiefAccount[]
  /** What they typed to the agents of one computer, over all the sessions it still has, the newest first: [limit] of it, from before [before], and all of
   *  the last moment (a form asks several things at once). `more`: there is older. Null while that computer is out of reach. */
  past?(machine: string, options: { before?: string; limit: number }): Promise<{ answers: PastAnswer[]; more: boolean } | null>
  /** They speak of these agents: what a start left unread of one is read now, and the next `read` of it waits for that. */
  asksAbout?(ids: readonly string[]): void
  presence(): Presence
  /** Told as they go and as they come, with `wentAt` where they were away. */
  followPresence(changed: (presence: Presence) => void): () => void
  /** Told as something at the desk is touched after a minute without. */
  followDesk?(touched: () => void): () => void
  /** Told how busy they are at the desk's keyboard and mouse, every five seconds while they are. */
  followHands?(did: (one: Hands) => void): () => void
  /** They spoke to Chief: told by Talk once their words were judged to be theirs, as what is heard may be anybody's in the room. [at]: when, as that is known only later. */
  spoke(at: number): void
  /** Each line of the devices' stream, for what it says of the person (main.ts). */
  line(line: ChiefLine): void
  close(): Promise<void>
}

export type Log = (line: string) => void

/** listen/reader.ts: `openReader`. [folder] is Chief's own for this account, and [past] the devices', which read it on each computer. [forgotten]: when the
 *  person last had everything forgotten. [wrote]: words of this computer's agents were written, for their other computers. [isAlone]: this
 *  computer's agents alone are read, as nobody here would hear of another's. Resolves once this computer's agents are read. */
export type OpenReader = (options: { folder: string; log: Log; past?: Reader['past']; forgotten: () => string | undefined; wrote: () => void; readsApps?: () => void; isAlone?: true }) => Promise<Reader>

/** [device] is the same digest used for the volume of the Pro that would speak next. */
export interface ProState { pro: boolean; quiet: boolean; isMute?: true; device?: string }

/** A line of the devices' stream `chief`. */
export type ChiefLine =
  /** [isMute]: one is there, and its port gives too little for a voice. Nothing is begun, and what they were to hear is kept until it has one again. */
  | ProState
  /** A Pro is plugged into this computer but cannot speak yet. */
  | { localPro: true }
  /** The voice went under clip [failed], after its `said` with `ok` false: no hand of theirs cut it off. What they did not hear of it is said again. [isSilent]: not a sound of it
   *  left the speaker. */
  | { failed: { id: number; isSilent?: true } }
  /** They touched a Pro, in any way, or were at another of their computers: once in 30 s at most. */
  | { seen: true }
  /** They went to that agent in a window of this computer's. For the count alone (opened.ts): the brain is told nothing of it. */
  | { opened: string }
  /** People began to talk near the Pro while nobody records, or are through: a yes or no, and no sound. No sign that the person is there. */
  | { voices: boolean }
  /** Whether this computer's screen is locked: as the stream opens, and on each change. */
  | { locked: boolean }
  /** They began to say something to Chief, or stopped with nothing to hear: `heard` follows otherwise. */
  | { speaking: boolean }
  /** They paused, and this may be all they say. It is thought about, and may be answered by its [id]: that is said once they
   *  are done. Nothing is sent, decided or kept on it. A `heard` under the same id: it was all, and what was begun stands.
   *  `speaking` again, or a `heard` under another id: it was not, and what was begun is dropped. [unsure], [loud]: as in `heard`,
   *  whose own hold. */
  | { perhaps: { id: string; text: string; /** How long they had been silent by then. */ silentMs?: number; /** Their twenty seconds are over, and this voice alone holds the talk; or nobody as near as they are has said it. Whether it is the room's is asked now (`room`). */ late?: true; unsure?: string[]; loud?: number; /** As in `heard`. */ speechless?: true } }
  /** Behind what `perhaps` [id] told somebody farther off is heard to say [text], or they do themselves, more softly: is it the same person going on? (`Devices.aside`) */
  | { aside: { id: string; n: number; text: string; /** It was heard before that, and not behind it: as they had not begun, or began softly. */ isBefore?: true } }
  /** [ms]: from the end of their words to the words read. [unsure]: words of [text] that the recognizer itself doubts. What
   *  rests on one is asked back, not sent. [loud]: how loud the voice in the recording was, in dB of full scale, to a tenth: who sits
   *  at the Pro is louder than the room, most of the time. [tooMany]: the recognizer gave too many words for the speech, or none.
   *  The words are discarded. Only the request to repeat may follow. [speechless]: words were made out, and nobody speaks in it by its sound
   *  alone: far off, or in a very low voice. [mayChange]: as it was at the pause; its last words are still being made out, and nothing goes by it before `sure`, or the same id told anew. */
  | { heard: { id: string; text: string; ms?: number; unsure?: string[]; loud?: number; mayChange?: true; /** A note for that agent, and not to Chief (docs/live-talk.md). Without words nothing of it was made out, though somebody spoke. */ to?: string; /** Nobody ended that note: whether it was for that agent is asked. */ isLeft?: true; tooMany?: true; speechless?: true } }
  /** The last words of `heard` [id] are the same that it was told with. */
  | { sure: { id: string } }
  /** `talk`: a light was tapped. They lead and the microphone is open, so Chief says nothing. `stop`: Chief was cut off, and
   *  listens. `shut`: they tapped as they spoke, which sends what they have said: before the `heard` of it, or after that where a pause
   *  had ended it a moment before. */
  | { touch: 'talk' | 'stop' | 'shut' }
  /** A row of DECISIONS was tapped: Chief says that one. */
  | { touch: 'next'; decision: string }
  /** A key of LIVE was pressed. `talk`: they record a note for that agent. `next`: it was green, and is to say what is new. */
  | { touch: 'talk' | 'next'; to: string }
  /** The screen they went to, and the one it is on as the stream opens. */
  | { screen: 'light' | 'live' | 'decisions' }
  /** That note is over, whatever comes of it. */
  | { recorded: true }
  /** A note from LIVE that an agent took, of a Pro with an older image. */
  | { note: { to: string; text: string } }
  /** An agent of another app, which nobody reads, ended the turn that a note or an order of theirs began: with [text], or on a failure. */
  | { outside: { agent: string; name: string; at: string; text: string; failed?: true } }
  /** They tapped the mode on a Pro: the one they went to. */
  | { mode: Mode }
  /** 2.5 s after `talk`, and nobody spoke: what waits first is brought, without `answers`. */
  | { nothing: true }
  /** The talk is over, told once for each, whoever began it. `end`: the clip that ends it was spoken. `lost`: the Pro sleeps,
   *  was set quiet or is gone. `elsewhere`: they took it over at another Pro, where it goes on. One begins with `talk`, a
   *  `next` with none on, or the first `speaks` of Chief's own. */
  | { over: 'silence' | 'tap' | 'end' | 'lost' | 'elsewhere' }
  /** What came of words that an agent did not have yet as `send` answered: it took them, or never will. Told once, also of
   *  words sent before Chief or Harness started again. `unknown`: nobody can tell whether it took them. `again`: it surely
   *  never did, and may the next time (talk/lost.ts). */
  | { sent: { id: string; agentId: string; ok: boolean; reason?: string; unknown?: true; again?: true } }
  /** The Pro has begun to speak a clip: [voice], from the asking until its sound was made, and [began], until the Pro had
   *  the first of it. */
  | { speaks: { id: number; voice: number; began: number } }
  | { said: { id: number; ok: boolean } }
  /** Whether this computer's Chief is the one that thinks. What is older than [from] was thought about elsewhere. */
  | { thinks: boolean; from?: string }
  /** Whether a Pro is plugged in at this computer or another of theirs, asleep or awake: with none, nothing is paid for that nobody would hear. */
  | { plugged: boolean }
  /** Another computer's lines were written in Chief's files. */
  | { shared: true }
  /** Words of the agents on that computer were written here (listen/others.ts). [tookBack]: the numbers of lines that are not the person's after all. */
  | { words: string; tookBack?: number[]; agents?: string[] }
  /** This decision is being answered on another computer. */
  | { taken: string }
  /** A talk is on at another computer, or no more: for as long, looks give way here too. */
  | { talks: boolean }
  /** Chief cannot answer them, since then: its voice is refused or keeps failing, or its model is out (`Devices.model`). The Pros
   *  show that it is not there, a talk is over (`lost`), and no clip is taken. Told as the stream opens too, while it is so. */
  | { out: string }
  /** It can again, and could not since then. */
  | { back: string }

export interface ChiefClip {
  id: number
  /** Whole sentences. */
  text: string
  /** The voice note this answers. Without it Chief begins a talk, or goes on in one while the microphone has heard nothing. */
  answers?: string
  /** The decision it is about: its row is lit until a clip about another or about none, or the talk's end. */
  about?: string
  /** The agent whose green key on LIVE it is for, and the voice it has (voices.ts). Chief's own have neither. */
  to?: string
  voice?: string
  /** The talk is over with it: a goodbye. After every other clip the microphone opens. Of a clip that comes in pieces, the last
   *  piece's counts. */
  ends?: true
  /** The clip goes on: the next one under the same [id] adds to it, and each is spoken as it comes. The last has none, and
   *  may have no text. One `said` tells the end of them all. */
  more?: true
  /** They told Chief to be quiet, and so it is until then at every computer of theirs, once this is said. */
  quiet?: string
  /** It came by itself in the middle of a talk. Not taken while somebody speaks: what they say is answered first. */
  news?: true
}

/** An idea of Chief's own; something that goes out to others; something to be careful with. */
export const ROW_ICONS = ['idea', 'ship', 'care'] as const
export type RowIcon = (typeof ROW_ICONS)[number]

/** A row of DECISIONS. [topic]: two to four words. It is cut to what a row holds. [since]: when it opened, in seconds since 1970:
 *  the row says how long ago that is. [urgent]: the time that makes it so, as the row says it: "by 18:00". [options]: their own words, without a yes or
 *  no before them, so that the person is heard right when they say one: no Pro shows them. [pick]: the one that Chief would take, in the option's own words, 40
 *  letters at most: the very one that it says in `advice` (decide/advice.ts). Left out in `ask`, and while there is none yet. [icon]: what kind of decision it is, before a word
 *  of it is read; none is a question. */
export interface ChiefRow { id: string; topic: string; agent: string; icon?: RowIcon; engine?: string; since?: number; urgent?: string; options?: string[]; pick?: string }

/** What Chief tells of words behind which they paused, each part as it is known: how likely it is, from 0 to 1, that they are through, again as their silence grows; that it has
 *  what comes next, and that they were a plain answer to its question; that they were for somebody else in the room, where that was asked (`late`). */
export interface ChiefRead { chance?: number; ready?: true; plain?: true; /** What was said is a question, with no order and no yes in it, and its answer is words alone; no more, once that calls a tool. */ asks?: boolean; room?: true; /** Whether that `aside` was theirs. */ aside?: { n: number; isTheirs: boolean } }

/** The devices process, as the brain uses it. */
export interface Devices {
  /** DECISIONS as it is now, whole, the most pressing first, and the mode that stands over it. */
  list(rows: ChiefRow[], mode?: Mode): Promise<void>
  /** The agents with news for them: their keys on LIVE are green. Whole each time. */
  news(ids: readonly string[]): Promise<void>
  /** How the keys of LIVE stand: the agent they had to do with last first. Whole each time. */
  keys(ids: readonly string[]): Promise<void>
  /** False: no Pro, asleep, quiet or already speaking; and of what adds to a clip, that the clip is over. */
  say(clip: ChiefClip): Promise<boolean>
  /** [text] may be said in a moment: its voice is made meanwhile, and kept until `say` has these very words. The Pro is told nothing of it. Without words, what was made and not said is thrown away. */
  makes(text?: string): Promise<void>
  /** How likely it is, from 0 to 1, that they were through with what `perhaps` [id] told, again as their silence grows: under 0.5 the microphone waits for the rest. */
  through(id: string, chance: number): Promise<void>
  /** On the light: Chief has what comes next to that, for which the microphone stays open. [isPlain]: it was a yes, a no or an option to a question of Chief's. [isAsking]: a question, with no order and no yes in it, and its answer is words alone; told once more where that calls a tool after all. */
  ready(id: string, isPlain?: true, isAsking?: boolean): Promise<void>
  /** A `late` one was for somebody else in the room: it is over at once, and the talk with it. */
  room(id: string): Promise<void>
  /** Whether the `aside` [n] was theirs, and goes with what they said. Untold for 0.7 s it does where they were in the middle of something, and else not. */
  aside(id: string, n: number, isTheirs: boolean): Promise<void>
  /** Nothing is said to what was heard, and Chief listens on. [renews]: it was for Chief, so for 20 s anew; else for what is left
   *  of them, which ran on meanwhile. */
  end(renews?: true, answers?: string): Promise<void>
  /** Another app took the computer's microphone: the talk that is on is over on every Pro, cut in the middle of a word. */
  over(): Promise<void>
  /** How loud Chief is on the Pro they spoke to, 1 to 10: sets [level], which is kept and holds from the next clip on, or only
   *  tells. The level that holds now; undefined with no Pro. */
  volume(level?: number): Promise<number | undefined>
  /** What really happened to words sent to an agent. `held`: it takes them when its turn ends. [machine]: where it is, for one
   *  on another computer just after a start. [decision]: the one they answered, whose row turns green with the light.
   *  `unknown`: nobody knows whether they arrived. [id]: they are not there yet, or nobody knows; a `sent` line under it
   *  tells their end. [about]: the question they answer; [over]: it was not open any more, and nothing was typed. Without it
   *  they are an order. Of one `asks`: that agent asks something on its screen, and gets it by itself once that is answered or gone.
   *  [rests]: only while that agent rests and nobody types to it, and refused else: held for later, Chief's own answer would come behind theirs.
   *  [stops]: they want what it is at stopped: its turn is, as by the Stop of a dial, and the words come behind that. `stop`: whether it rests by then (`over`) or is at work still (`on`);
   *  none where it was at nothing, or nobody knows. `inApp`: it is at work in that app, where nothing stops it. */
  send(to: { agentId: string; text: string; machine?: string; decision?: string; about?: About; rests?: true; stops?: true }): Promise<{ ok: boolean; held?: boolean; asks?: true; unknown?: true; again?: true; id?: string; over?: Over; reason?: string; stop?: 'over' | 'on'; inApp?: string }>
  /** They want an order that waits so no more. False: it went already, or is going. Undefined: nobody knows. */
  drop(id: string): Promise<boolean | undefined>
  /** Words for that decision are about to go: it leaves the light of the other Pros. False when they answered it at one of those. [forThem]: they are Chief's own, in the
   *  mode Auto. Then also false where another computer at which Chief is at work gives no answer, knows of another mode since, or has them in a talk. */
  take(id: string, forThem?: true): Promise<boolean>
  /** Chief wrote in its files, for every other computer. [to]: it has thought about everything until then. */
  wrote(to?: string): void
  /** The model is refused, or answers again. While it is [out], Chief is not there on the Pros. One that is only slow is not out.
   *  [until]: its day is used up, and it can answer again from then on, in ms. */
  model(out: boolean, until?: number): void
}

export const DECISION_KINDS = ['ship', 'design', 'scope', 'order', 'access', 'spend', 'delete', 'fix', 'other'] as const
/** `idea`: what Chief thought of itself (`Decision.order`). No look opens one, so it is not among those that a look may choose from. */
export type DecisionKind = (typeof DECISION_KINDS)[number] | 'idea'

/** How Chief goes about what waits for them (decide/mode.ts). `advice`: the question, and what it would do. `auto`: it answers itself where it is sure, and asks as in
 *  `advice` where it is not. `ask`: the question alone. */
export const MODES = ['advice', 'auto', 'ask'] as const
export type Mode = (typeof MODES)[number]

/** How Chief says a decision. The voice plays it, as `[curious] ` before the words, and nobody else is ever given it. */
export const TONES = ['curious', 'concerned', 'cheerful'] as const
export type Tone = (typeof TONES)[number]

/** A message of an agent's as any computer finds it in what it read itself (shared/saw.ts): when, and a digest of its words; and the
 *  conversation it was in, '' where that is not known. */
export interface Saw { at: string; text: string; conversation?: string }

/** What the person's words answer, as Chief had read it when they said them: the agent's computer takes them for that alone (cable/chiefAnswer.ts).
 *  Digests, which stay between the person's own computers and out of every log: a short question can be guessed from its own. */
export interface About {
  /** '' where it is not known: then the message that asked has to stand where its agent is now. */
  conversation: string
  /** The message that asked. */
  asked?: string
  /** The question on its screen: the core's id, where that is known to be this one's, and what stands there, as it may be drawn again under
   *  another. */
  screen?: { id?: string; words: string }
  /** Its agent asked the same once more since: these words on its screen are another's. */
  isOther?: true
  /** The newest messages that Chief had read there: what came after them it had not. */
  read: string[]
  /** The choice they made, where it stands beside that question: it is picked there. Words that go say what they answer. */
  option?: string
}
/** Why the words for a question were not sent: its agent asks something else, waits for no answer any more, or was given one. */
export type Over = 'changed' | 'closed' | 'answered'

/**
 * A line of `decisions.jsonl`. Of the lines with an id, from every computer of the person's, the one that says what they
 * said to Chief is how it stands; with none, the one written last (`w`).
 */
export interface Decision {
  /** `d142-k3f`: its number, and the letters of the computer it was opened on. */
  id: string
  /** When it opened, ISO. */
  t: string
  kind: DecisionKind
  agent: string
  machine: string
  /** The number of the agent's message that needs the person, as this computer counts them: 0 while it has not read it. */
  message: number
  /** The same message, for every other computer. */
  saw?: Saw
  /** Other agents that wait on the same answer: the person is asked once, and it goes to each. */
  also?: Array<{ agent: string; message: number; saw?: Saw; /** When it joined one that was open, ISO: they may have heard it before. */ since?: string }>
  /** How it is said for one of them, where [spoken] names them all. */
  alone?: string
  /** Nothing that was said to its agent, or by it, until then answers it, ISO: they wrote about something else. */
  still?: string
  /** The question on the agent's screen it is about (`ChiefAgent.question.id`): once that is gone, so is this. */
  screen?: string
  /** And its words and choices, as a digest: it may be drawn again under another id. */
  shows?: string
  /** Leave to run a command that its screen asks, or whatever one in another app does: answered there alone, so Chief tells where and asks
   *  nothing, and its row goes with that question (part 8), or once they wrote to it there. */
  isAtKeyboard?: true
  /** An idea of Chief's own, which nobody asked for and nobody waits for (brain/check.ts `isIdea`): what [agent] is asked to do on a yes, as the person
   *  would write it. */
  order?: string
  question: string
  options: string[]
  facts: string[]
  /** What Chief says to bring it: who or what, the one thing that matters, the question, in five seconds (brain/sound.ts).
   *  Ready before it is asked, and never its own pick. */
  spoken: string
  tone?: Tone
  /** What a person would call it, in two to four words: its own among those that wait, and the same for as long as it does.
   *  Older ones have none: brain/list.ts names them. */
  topic?: string
  /** Why it is theirs to decide, said when they ask why they are asked: one short sentence to them, as [why] is. */
  because?: string
  /** What it is about, said when they ask what that is, or what it is for: two sentences, written once it is open (brain/about.ts). */
  about?: string
  /** What comes of it once they choose [option], which cannot be taken back, as its agent told it (brain/comes.ts). */
  comes?: { option: number; said: string }
  /** The agent said what it plans to do. The time passing alone does not prove it happened. */
  isPlan?: true
  /** An instruction this plan would break. Only an agent's own report of the act makes it news instead of a choice. */
  warning?: { against: string; did?: string; plan?: string; action?: string; instruction?: string }
  /** When the agent says it will act, ISO. A warning can come even while the agent works on. */
  due?: string
  /** Which of [options] the agent itself proposes, -1 where it proposes none of them (decide/proposes.ts). Left out where nobody asked that. */
  proposed?: number
  /** Chief's own choice, written before the person answers: an index of [options]. */
  pick: number
  /** Which of [options] a bare yes, or a bare no, to the question in [spoken] takes. Left out when that names two ways. */
  yes?: number
  no?: number
  /** Why it would pick that, said when they ask what it would do: one sentence to them ("you"), 90 letters at most (brain/sound.ts). Empty where only
   *  their own model picked it: that gives no reason. */
  why: string
  /** Which model picked: Chief's, or `own`, the one that learned from this person's calls (decide/own.ts). */
  by: string
  /** How sure their own model was of [pick], 0 to 1: only where that one picked. */
  sure?: number
  /** Whoever picked finds it likeliest that they take none of [options]: Chief never takes it alone (decide/auto.ts). */
  other?: true
  /** The model says that it cannot simply be taken back (decide/final.ts), so Chief never takes it alone. Asked only of what it may take by all else. */
  final?: true
  /** What recalling picked, where their own model's pick took its place: which of the two is right more often is told by it (training/score.py). */
  recalled?: number
  /** Which text of the looks brought it (brain/look.ts): another one reads it anew at a start.
   *  'think' for what Think opened itself, 'again' for what a second look brought, 'them' for what they put off and want asked again, 'idea' for one of Chief's own, 'asked' for one that they had asked it for: those are not read anew.
   *  'back': read anew it was not theirs, and it was taken back; another look may bring it again. */
  brought?: string
  /** How many of their own past calls were beside the question when [pick] was made (decide/recall.ts). None: the look's pick. */
  beside?: number
  /** The person's call: an index of [options], or null for an answer that is none of them. */
  call?: number | null
  /** They heard Chief's pick on this decision before making their call. */
  afterView?: true
  words?: string
  /** What their words come to, in one sentence, as the model that read them has it (decide/read.ts). Only where that model thought it over: none where they took an option of a form, or said it to Chief. */
  settles?: string
  reason?: string
  /** `said` to Chief, `typed` to the agent, put off for `later`, the agent `moved_on` without it, or Chief took it itself, in their name (`auto`, decide/auto.ts): that is no
   *  call of theirs, and nothing learns from it. */
  how?: 'said' | 'typed' | 'later' | 'moved_on' | 'auto'
  /** Chief has sent its own choice, in their name, before anybody knew what came of that (decide/auto.ts). Where `how` is not there its agent did not take it, or nobody
   *  knows: then it is theirs, and Chief never sends it again. */
  tried?: true
  /** Put off: when it comes back, ISO. */
  until?: string
  /** They named that time themselves ("remind me at eight"), and it is kept at an empty desk too. Not where Chief chose it, or moved it before the deadline. */
  isSet?: true
  called?: string
  sent?: Array<{ agent: string; ok: boolean; held?: boolean; reason?: string }>
  outcome?: string
  /** From before Chief, brought in: it trains the person's model, and is never what that is scored on. */
  imported?: true
  /** Where and when this line was written (shared/book.ts). */
  on?: string
  n?: number
  w?: string
}

/** Chief's model, for a Claude Code session and for Chief's own process (chief/model.ts `modelAccess`). */
export interface ModelAccess {
  /** `ANTHROPIC_BASE_URL`; a request of Chief's own goes to its `/v1/messages`. */
  baseUrl: string
  /** Its name there: for every tier of the session, and `by` in a decision. */
  model: string
  /**
   * `apiKeyHelper` in the session's settings: the command that prints the key that is good now. Claude Code runs it again
   * every KEY_HELPER_TTL_MS and whenever the key is refused, so a session outlives every key. There is no key here to put
   * in the environment: one there wins over the helper, and the session would die with it.
   */
  keyHelper: string
  /**
   * The key that is good now, for a request of Chief's own process, as `x-api-key` or a bearer: held in memory, renewed
   * before it ends, and one renewal for all who ask at once. [refused]: the key a 401 came back for, which is not given
   * again when there is a newer. Rejects with `NoKey`, whose words are safe to log.
   */
  key(refused?: string): Promise<string>
  /** Another model for one of Chief's minds: where it is, and its name there. It is paid for by the word, and what it is told leaves for its
   *  maker. `word`: the talk's own, where it tells one word and how sure it is of it: with it nothing of the talk asks this one. A mind that is left out runs on this one. [isOurs]: one Harness
   *  chose, through its own relay, with this one's key: only such a one falls back to this one where it fails. [isTheirs]: one the person chose
   *  ("Your own model"), with its own key, which stops there instead: nothing goes where they did not choose. */
  minds?: Partial<Record<'talk' | 'word' | 'ideas' | 'think', OtherMind>>
  /** The way to the model that learns from what this person decides. None where they set Think to a model of their own: then nothing goes where they did not choose. */
  decide?: DecideAccess
}

/** One of Chief's minds on another model than Chief's own (`ModelAccess.minds`). */
export type OtherMind = Pick<ModelAccess, 'baseUrl' | 'model'> & ({ isOurs?: true; isTheirs?: never } | (Pick<ModelAccess, 'keyHelper' | 'key'> & { isTheirs: true; isOurs?: never }))

/** One request to the server that has that model, and its answer (decide/own.ts, decide/trainer.ts). It goes by this computer's sign-in, which says whose model is
 *  meant. It rejects where there is no answer, with what a log may say of that (`errorKind`). A [body] that is a Buffer is packed already. */
export type DecideAccess = (what: 'state' | 'calls' | 'pick' | 'forget', body: object | undefined, signal: AbortSignal) => Promise<unknown>

/** Chief's voice (chief/model.ts `voiceAccess`). */
export interface VoiceAccess {
  /** [text] said: 16 kHz mono PCM16, each piece as the voice makes it. [voice]: another than Chief's (voices.ts). Throws `VoiceFailed`, whose words are safe to log. */
  speak(text: string, signal: AbortSignal, voice?: string): AsyncIterable<Buffer>
  /** Something may be said within seconds: the way there is opened, which is a wait of its own. */
  opens?(): Promise<void>
}

/**
 * One step of Chief's brain, whole, for the person to watch it work (chief.md, "Watching it"): a line of `steps/<day>.jsonl`.
 * `message`: an agent stopped with this. `look`: the model reasoned about one agent. `think`: the session that keeps the
 * page. `decision`: one opened, changed or ended. `touch`, `heard`: the person. `talk`: the model answered them. `said`:
 * what the Pro spoke. `sent`: words to an agent, and what became of them. `page`, `rule`: what Chief knows changed.
 * `fault`: something went wrong, and what was done instead. `conversation`: one talk of the two from its start to its end,
 * there from its start, which every step in it names as [talk]. `held`: a decision came and Chief did not begin a talk about
 * it: the reason is the last line of [code], and the step is added to while the reason changes.
 */
export interface Step {
  id: string
  /** When it began, ISO, and how long it took. */
  at: string
  ms?: number
  /** Where that time went, in order, where the part that took it knows. */
  spent?: Array<{ what: string; ms: number }>
  /** Of a `talk` begun on a pause, before they were done: `stood`, it was all they said; `dropped`, they went on. */
  early?: 'begun' | 'stood' | 'dropped'
  kind: 'message' | 'look' | 'check' | 'think' | 'decision' | 'touch' | 'heard' | 'talk' | 'said' | 'sent' | 'page' | 'rule' | 'fault' | 'conversation' | 'held'
  /** What happened, in one plain line. */
  title: string
  /** The steps it came from: a decision's looks, a look's message, an answer's question. */
  from?: string[]
  agent?: string
  decision?: string
  /** The `conversation` it is part of. */
  talk?: string
  /** Of a `conversation`: who began it, and once it is over how it ended. Why it began is in [code]. */
  began?: 'person' | 'chief'
  ended?: 'goodbye' | 'silence' | 'touch' | 'later' | 'lost' | 'elsewhere'
  /** What went in, whole: all the model was told but its standing prompt, which [prompt] names. */
  in?: string
  prompt?: string
  /** What the model made of it, whole, each time it was asked: three for a look. [waited]: before the model was given it,
   *  apart from [ms]; [first]: from then to its first word. */
  runs?: Array<{ thought?: string; tools?: Array<{ name: string; in: string; out: string; ms: number }>; out: string; ms: number; waited?: number; first?: number; tokens?: number; usage?: { hit?: number; missed?: number; written?: number }; failed?: string; strayed?: boolean; /** It found the words for a look's yes, and is no look itself. */ isWords?: true }>
  /** What code did with that, a line each: the rule that held, what it changed, held back or refused. */
  code?: string[]
}

/**
 * Writes a step down and gives its id, for the steps that come from it. Never throws and never waits. With the [id] of an
 * earlier step it adds to that one, what is new in place of what was: a look is there from its start, and has its runs when
 * they land.
 */
export type Trace = ((step: (Omit<Step, 'id' | 'at'> & { at?: string; id?: undefined }) | ({ id: string } & Partial<Omit<Step, 'id' | 'at'>>)) => string) & {
  /** As a call to the model begins for [step] ([run]: which of a look's three, from 0): takes all it has thought and written so
   *  far, each time there is more, for whoever watches this moment. Undefined when nobody does. */
  words?: (step: string, run?: number) => ((soFar: string) => void) | undefined
  /** How fast the model is now, by all that was asked of it (watch/pace.ts). Undefined while there is too little to tell by. */
  pace?: () => 'usual' | 'slow' | 'silent' | undefined
}

/**
 * `list.json` in Chief's folder: DECISIONS as the Pro has it, in its order, written each time it is sent. [topic]: two to
 * four words. [why]: why it stands where it does, in one line. What is put off is not in it.
 */
export interface ChiefList { at: string; rows: Array<{ id: string; topic: string; agent: string; why: string }> }

/**
 * What the person said of a step, a line of `marks.jsonl`: Chief is tested and trained on it. The newest line of a step
 * stands. The step itself goes after seven days, so the mark keeps it: [of], whole; of a decision also the looks it [came]
 * from and its record as it stood. [cause]: where something wrong went wrong, as code found it or as the person said.
 */
export interface Mark { t: string; step: string; right: boolean; note?: string; of?: Step; came?: Step[]; decision?: Decision; cause?: { what: 'misheard' | 'not-told' | 'thought' | 'code' | 'late'; step?: string; text: string; by: 'code' | 'person' } }

export interface Brain {
  line(line: ChiefLine): void
  close(): Promise<void>
}

/** brain/brain.ts: `openBrain`. */
export type OpenBrain = (options: { book: Book; reader: Reader; devices: Devices; model: ModelAccess; log: Log; trace?: Trace; version?: string }) => Promise<Brain>
