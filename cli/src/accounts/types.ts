/**
 * The person's Claude Code and Codex accounts on this computer, as the accounts service keeps and answers them
 * (docs/plans/2026-12-18-account-switch-design.md). An account is known by its key, the same on every computer; an email
 * or an organization is only ever read to show it, and is in no file, log or frame between computers.
 */

import type { ACCOUNT_SWITCH_WHYS } from '../lib/productUsageContract.js'

export type AccountEngine = 'claude' | 'codex'

/** One account folder. `home` null: System default, the engine's normal login here. `id`: `profileId`, opaque. `made`:
 *  Harness made the folder. `key`: whose it was when last read. `name`, and `number` for `Account <n>`, are the
 *  account's, the same on every linked computer. System default has no number, and its `name` is the one its account has
 *  where it was added, or null. */
export interface Account {
  id: string
  engine: AccountEngine
  home: string | null
  name: string | null
  made: boolean
  key: string | null
  number: number | null
  /** Harness made the folder for `Add account`, and nobody has signed in there yet: no list shows it (#5798). */
  adding?: true
}

/** Who a folder is signed in as. `apiKey`: not a subscription, by its login or its own settings. */
export type Identity =
  | { state: 'in'; key: string; email: string | null; organization: string | null; plan: string | null }
  | { state: 'out' | 'apiKey' | 'missing' }
  /** [unknownLine]: why, as the apps show it where the daemon knows more than they do (accounts/identity.ts). */
  | { state: 'unknown'; unknownLine?: string }

/** The account's two limits, and a model's own weekly one. */
export type LimitWindow = 'five_hour' | 'seven_day' | 'model'

/** One window of an account's last usage report, however old. `resetsAt`, `at`: epoch ms. */
export interface UsageWindow {
  window: LimitWindow
  model?: string
  usedPercent: number
  resetsAt: number | null
  at: number
}

/** An agent stopped at its account's limit. `id`: a hash of the agent and the stop's own time, so it can go in a frame.
 *  `resetsAt`, `at`: epoch ms. */
export interface Stop {
  id: string
  agentId: string
  engine: AccountEngine
  window: LimitWindow
  model: string | null
  resetsAt: number | null
  at: number
}

/** An account at a limit. `ended`: when a later reading showed room. Such a one is kept until `until`, so that an older
 *  word of the limit from another computer doesn't bring it back. */
export interface Cooldown {
  engine: AccountEngine
  key: string
  window: LimitWindow
  model?: string
  until: number
  hitAt: number
  ended?: number
}

/** What is the account's own, by its key: the same on every linked computer. `at`: when that was changed. */
export interface SharedAccount {
  engine: AccountEngine
  key: string
  /** `value` null: taken off. Left out: never named. */
  name?: { value: string | null; at: number }
  /** Sorts the order. `at` 0: nobody has dragged it. */
  place: { value: number; at: number }
  /** The first it was given, and when. */
  number: { value: number; at: number }
  /** True: the person keeps it out of every "next" (#5904). Left out: never paused. */
  paused?: { value: boolean; at: number }
}

/** What a linked computer last said of the accounts signed in there. `windows`: its last reading of each. */
export interface Heard {
  machineId: string
  at: number
  accounts: { engine: AccountEngine; key: string; windows: UsageWindow[] }[]
}

/** Why an agent was not switched, or what to know about its switch. Each one is a thing the person can do: `busy`, the agent is
 *  at work; `asks`, it waits on the person's answer in its terminal, a menu or a permission, so trying again won't help before
 *  that (#6023); `not_ready`, something couldn't be read just now, so try again; `home_unknown`, no account lists the folder
 *  the agent runs in, or a key takes the place of a login there, which another try won't change (#5993). One where nobody
 *  was ever signed in goes where it is sent (#6005). */
export type SwitchWhy = typeof ACCOUNT_SWITCH_WHYS[number]

/** Who asked, the first in this order going first: the person, an agent, the automatic setting. */
export type SwitchBy = 'tap' | 'agent' | 'auto'
/** What a switch that has touched nothing of its agent yet waits for: the end of the agent's `turn`, which may never be heard of,
 *  or its place in the `queue`, which always comes. */
export type SwitchWaits = 'turn' | 'queue'

/** What an agent's row says of its account. A guest or a shared tab may see it, so it holds ids and codes only. `moved`
 *  has `stop` after a limit alone. `commands`: of `waiting`, the background commands that run now, which a Now stops; of
 *  `moved`, those it stopped. `uncounted`: of `waiting`, its background commands can't be counted here (Windows), and a Now
 *  stops any it runs. `stoppedTurn`: a Now stopped its turn to switch it. `survivors`: commands that still ran after.
 *  `paused`: of `none`, only a Pause kept an account from being offered, so not every account is at its limit (#5904); its
 *  `resetsAt` is then the agent's own, and it has no `to`. `back`: of `refused` `lab_refused`, it is on `from` again, as Codex
 *  refused the conversation on `to` (#5900): nothing to go back to. `messageLost`, `commandNotRun`: a message, or a command of
 *  the engine's own, waited in its queue as a Now stopped it, and was not sent again (#6398). */
export interface AccountState {
  show: 'choice' | 'none' | 'waiting' | 'moving' | 'moved' | 'refused'
  stop?: string
  why?: SwitchWhy
  from?: string
  to?: string
  resetsAt?: number
  commands?: number
  uncounted?: true
  stoppedTurn?: true
  survivors?: number
  messageLost?: true
  commandNotRun?: true
  paused?: true
  back?: true
}

/** When an engine started, at the earliest and at the latest, in ms since the epoch: `ps` on a Mac says the second alone. */
export interface Start { from: number; to: number }
/** An engine that was ended: when it had started, and the [next] one, once there is one. Null: that isn't known. The last one
 *  without a [next] was only about to be ended, by the restart of the record's `creationId`. */
export interface Cut {
  engine: string; start: Start | null; next?: Start | null
  /** The conversation it was in. */
  conversation?: string
  /** Of a Codex, the folder it ran in, where it writes down what is typed (heldByCodex.ts). */
  home?: string
}

/** A switch under way, saved before each step. */
export interface SwitchRecord {
  agentId: string
  engine: AccountEngine
  /** Null: not at a limit, a silent move unless `self`. */
  stop: string | null
  from: string
  /** Of a tap, the account its button named: that one or nowhere. Of an automatic one, `from` until one is chosen. */
  to: string
  by: SwitchBy
  /** `to` was picked by name, whatever is offered: it is waited for, and a refusal says why. */
  named: boolean
  /** The agent asked for itself. */
  self: boolean
  /** How many of its background commands may end: those the person was told of. */
  mayEnd: number
  step: 'waiting' | 'copying' | 'restarting' | 'saying'
  /** The person said Now: its turn is stopped for it, and nothing is typed for it after. */
  now?: true
  /** Esc was pressed for that, or may have been: never again. */
  interrupted?: true
  /** The engines that a person's Now ended on the old account, or was about to (#6398): one, or more where a message had begun a
   *  turn on the next by then. */
  cuts?: Cut[]
  /** The message was left for the core. */
  said: boolean
  /** It goes on from an account whose login no longer works (#6030): the accounts that stop has been on, which it goes to
   *  none of. */
  tried?: string[]
  creationId: string
  inputId: string
  at: number
}

export type SwitchEnd = 'done' | 'went_back' | 'refused' | 'server_refused' | 'no_account'

/** A Move all as it is kept, so that a daemon that restarts goes on with it (store.ts, automatic.ts). [to]: the account's id.
 *  [waiting]: those not asked for yet, in order. [asked]: the one whose switch is under way. A [stayed] one's `from`: the
 *  account it is back on, as Codex refused it on [to] (`AccountState.back`, #5900). */
export interface Batch {
  /** [now]: the person said Now, and a working agent's turn is stopped rather than waited for. */
  engine: AccountEngine; moveId: string; to: string; at: number; now: boolean
  /** [asked]: those under way. */
  waiting: string[]; asked: string[]; moved: string[]; stayed: { agentId: string; why: SwitchWhy; from?: string }[]
}
