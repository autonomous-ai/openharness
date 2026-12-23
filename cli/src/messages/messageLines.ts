/**
 * Every line the messages area tells a person or an agent, by kind (#5378): `harness send`, `harness keys`, shared tabs
 * and files between harnesses. A kind in UPPER is a code and its line, the one a code alone is told in, so it names no
 * slot; a lower kind is a variant of a code, which `CODE_OF` names. Another computer's refusal is worded here by its
 * code alone: its own words are another program's, and a code this table does not hold is told in the general line.
 */
import type { KnownLines } from '../lib/knownLine.js'
import { UNREACHABLE_LINES } from '../lib/unreachable.js'
import { SHARED_TAB_LINES, type SharedTabCode } from './sharedTabLines.js'

/** A code with a line of its own. */
export type MessageCodeKind = SharedTabCode
  | 'REFUSED' | 'GH_MISSING' | 'GH_SIGNED_OUT' | 'GH_FAILED' | 'FILE_READER_OLD' | 'INVALID_RESPONSE' | 'UNCONFIRMED'
  | 'CANCELLED' | 'REQUEST_TOO_LARGE' | 'NO_PEER_LINK' | 'DISCONNECTED' | 'MACHINE_UNAVAILABLE' | 'ONE_DIGIT'
  | 'NOT_IN_ACCOUNT' | 'NOT_YOURS' | 'DIRECTORY_UNAVAILABLE' | 'MESSAGES_OFF' | 'FILE_LOST' | 'FILE_CORRUPT'
  | 'FILE_NOT_BEGUN' | 'INVALID_MESSAGE' | 'TELL_OFF' | 'NOT_RUNNING' | 'REPLY_OFF' | 'NOT_IDLE' | 'UNKNOWN_ACTION'
  | 'NOT_SHARED' | 'NOT_A_TAB' | 'INVALID_RECORD' | 'UNKNOWN_HARNESS' | 'MAILBOX_FULL'
  | 'NO_TEAMMATES' | 'TOO_LARGE' | 'FILE_INCOMPLETE' | 'DISK_FULL' | 'RECEIVED_UNWRITABLE' | 'INVALID_FILE'
  | 'ACCOUNT_UNAVAILABLE' | 'OWNER_REQUIRED' | 'LOCAL_ONLY' | 'REMOTE_ONLY' | 'SHARES_UNAVAILABLE' | 'INVALID_HARNESS'
  | 'ROSTER_INVALID' | 'NOT_OWNER' | 'SHARE_ID_MISMATCH' | 'PEER_AWAY' | 'SHARED_TABS_UNSUPPORTED' | 'SHARED_ELSEWHERE'
  | 'NOT_IN_TAB' | 'INVALID_KEY' | 'NOT_OUR_MACHINE' | 'OWNER_KEY_MISMATCH' | 'RELAY_TAKEN' | 'DAEMON_TOO_OLD'
  | 'MESSAGES_UNAVAILABLE' | 'SERVICE_UNAVAILABLE'

/** Each variant's code: the one `--json` and the wire name, and a log line. */
const CODE_OF = {
  daemon_not_running: 'DAEMON_UNREACHABLE', daemon_sandboxed: 'DAEMON_UNREACHABLE', daemon_start_outside: 'DAEMON_UNREACHABLE',
  gh_rate_limited: 'RATE_LIMITED', gh_too_much: 'GH_FAILED', gh_timeout: 'TIMEOUT', gh_failed_exit: 'GH_FAILED',
  gh_unreadable: 'GH_FAILED', not_a_shared_tab: 'NOT_SHARED',
  send_usage: 'USAGE', keys_usage: 'USAGE', file_flag_off_computer: 'USAGE', text_file_flag_off_computer: 'USAGE',
  text_file_missing: 'TEXT_FILE', text_file_outside: 'TEXT_FILE', text_file_outside_unnamed: 'TEXT_FILE',
  file_unreadable: 'FILE_UNREADABLE', not_a_file: 'NOT_A_FILE', file_not_in_tmp: 'FILE_NOT_IN_TMP',
  file_not_in_tmp_unnamed: 'FILE_NOT_IN_TMP', file_too_large_path: 'FILE_TOO_LARGE',
  keys_usage_line: 'USAGE', bad_key: 'BAD_KEY', too_many_keys: 'TOO_MANY_KEYS', keys_rate_limited: 'RATE_LIMITED',
  unknown_recipient: 'UNKNOWN_RECIPIENT', other_account: 'OTHER_ACCOUNT', their_tab: 'THEIR_TAB', too_old: 'TOO_OLD',
  changed: 'CHANGED', offline: 'OFFLINE', keys_unconfirmed: 'UNCONFIRMED', keys_not_running: 'NOT_RUNNING',
  key_not_taken: 'KEY_NOT_TAKEN', pane_busy: 'PANE_BUSY', teammate_off: 'TEAMMATE_OFF',
  keys_unknown_pane: 'NOT_A_HARNESS', ambiguous_recipient: 'AMBIGUOUS_RECIPIENT', id_taken: 'REFUSED',
  chunk_out_of_order: 'FILE_CHUNK', chunk_not_whole: 'FILE_CHUNK', chunk_no_transfer: 'FILE_CHUNK', spool_full: 'FILE_BUDGET',
  not_a_message_id: 'INVALID_REQUEST', file_changed: 'FILE_CORRUPT', file_from_other_harness: 'REFUSED',
  received_full: 'RECEIVED_FULL', not_a_file_header: 'INVALID_FILE',
  tell_not_yours: 'NOT_YOURS', not_idle_working: 'NOT_IDLE',
  tab_sender_machine: 'REFUSED', tab_own_account: 'REFUSED', tab_other_tab: 'REFUSED', tab_sender_not_in_tab: 'REFUSED',
  tab_sender_other_account: 'REFUSED', tab_no_harness_here: 'REFUSED', tab_recipient_other_account: 'REFUSED',
  tab_recipient_not_put: 'NOT_IN_TAB',
  tell_not_a_pane: 'NOT_A_HARNESS', tell_no_from: 'INVALID_REQUEST', tell_from_pane: 'NOT_FROM_THERE',
  tell_no_name: 'USAGE', tell_no_work: 'USAGE', too_long: 'TOO_LONG', tell_rate_limited: 'RATE_LIMITED', reply_no_name: 'USAGE',
  reply_no_words: 'USAGE', reply_rate_limited: 'RATE_LIMITED', send_not_a_pane: 'NOT_A_HARNESS',
  send_unknown_pane: 'NOT_A_HARNESS', send_no_name: 'USAGE', send_no_text: 'USAGE', too_many_recipients: 'TOO_MANY_RECIPIENTS',
  messages_off_not_sent: 'MESSAGES_OFF', not_in_tab_not_sent: 'NOT_IN_TAB', too_old_not_sent: 'TOO_OLD', show_no_name: 'USAGE',
  send_rate_limited: 'RATE_LIMITED', send_unconfirmed: 'UNCONFIRMED', send_disconnected: 'DISCONNECTED', send_cancelled: 'CANCELLED',
  mailbox_full_here: 'MAILBOX_FULL', too_large_not_sent: 'TOO_LARGE',
  tab_rate_limited: 'RATE_LIMITED', file_budget: 'FILE_BUDGET', file_too_large: 'FILE_TOO_LARGE',
  invalid_file_not_sent: 'INVALID_FILE', shared_tabs_not_running: 'PEER_AWAY', no_shared_tab_with_id: 'NOT_SHARED',
  file_not_taken: 'INVALID_RESPONSE', file_damaged_twice: 'FILE_CORRUPT', not_file_progress: 'INVALID_RESPONSE',
  file_not_kept: 'FILE_NOT_BEGUN', not_a_key_command: 'INVALID_REQUEST', keys_from_here: 'NOT_FROM_THERE',
  message_from_here: 'NOT_FROM_THERE', message_from_other_account: 'NOT_FROM_THERE',
  directory_unavailable_later: 'DIRECTORY_UNAVAILABLE', for_no_harness_here: 'REFUSED', file_begun_as_other: 'REFUSED',
  files_arriving_from_harness: 'RATE_LIMITED', files_arriving: 'RATE_LIMITED', file_budget_received: 'FILE_BUDGET',
  file_from_other_machine: 'REFUSED', mailbox_full_later: 'MAILBOX_FULL', tab_frames_waiting: 'RATE_LIMITED',
  desk_tab_unknown: 'DIRECTORY_UNAVAILABLE', shares_file_unreadable: 'SHARES_UNAVAILABLE', notice_gone: 'NOT_FOUND',
  not_owner_account: 'NOT_OWNER', move_forbidden: 'FORBIDDEN', move_not_found: 'NOT_FOUND', roster_invalid_tab: 'INVALID_TAB',
  invite_usage: 'USAGE', not_this_machine_remove: 'NOT_THIS_MACHINE', not_your_harness: 'NOT_YOURS',
  machine_away_remove: 'MACHINE_AWAY', owner_pane_remove: 'OWNER_PANE', roster_too_large_for_members: 'TAB_FULL',
  shared_by_another: 'NOT_OWNER', roster_invalid_left: 'ROSTER_INVALID', owner_key_mismatch_left: 'OWNER_KEY_MISMATCH',
  roster_newer_here: 'STALE_ROSTER', is_owner_retrust: 'IS_OWNER', not_a_member: 'NOT_SHARED', owner_pane_add: 'OWNER_PANE',
  not_this_machine_add: 'NOT_THIS_MACHINE', machine_away_add: 'MACHINE_AWAY', machine_away_key: 'MACHINE_AWAY',
  is_owner_leave: 'IS_OWNER', too_large_for_tab: 'TOO_LARGE', computer_no_answer: 'UNCONFIRMED',
  computer_not_in_tab: 'NOT_IN_TAB', own_refused: 'REFUSED', delivery_expired: 'EXPIRED',
  delivery_working: 'AGENT_WORKING', delivery_in_turn: 'AGENT_IN_TURN', delivery_pane_not_ready: 'PANE_NOT_READY',
  delivery_prompt_unread: 'PROMPT_UNREAD',
  delivery_no_tool_call: 'NO_TOOL_CALL', delivery_news: 'NEWS_WAITS', delivery_news_until_read: 'NEWS_UNTIL_READ', delivery_draft: 'PANE_DRAFT',
  delivery_dialog: 'PANE_DIALOG', delivery_pane_unavailable: 'PANE_UNAVAILABLE', delivery_write_waiting: 'PANE_WRITE_WAITING',
  delivery_withheld: 'ENTER_WITHHELD', delivery_unconfirmed: 'PANE_UNCONFIRMED', delivery_lease: 'PANE_LEASE', delivery_stopped: 'STOPPED',
  delivery_off_there: 'OFF_THERE', delivery_off_held: 'OFF_HELD', delivery_off_ended: 'OFF_ENDED', delivery_no_tab: 'NO_TAB',
  delivery_no_tab_held: 'NO_TAB_HELD', delivery_no_tab_ended: 'NO_TAB_ENDED',
} as const satisfies Readonly<Record<string, string>>

/** A line that is a variant of its code's, which `CODE_OF` names. */
export type MessageVariantKind = keyof typeof CODE_OF
export type MessageLineKind = MessageCodeKind | MessageVariantKind

export const MESSAGE_LINES: KnownLines<MessageLineKind> = {
  // lib/unreachable.ts: daemon_not_running, daemon_sandboxed, daemon_start_outside
  ...UNREACHABLE_LINES,
  // messages/sharedTabLines.ts: the shared-tab routes' codes, in the backend's words
  ...SHARED_TAB_LINES,
  // Another computer's code this table does not hold (#5378)
  REFUSED: 'That computer refused it.',
  // This computer's own Harness's code this table does not hold: the core's (INTERNAL, UNSUPPORTED), or an older or
  // newer daemon's that sends no kind this build knows (rpc.ts `refusalOf`). Never "That computer": it is this one.
  own_refused: 'Harness refused it. Try again in a moment.',
  // A message or file that waited LIMITS.expiry (messages/model.ts), whichever computer ended it: a delivery's EXPIRED
  // and FILE_EXPIRED (`deliveryKindOfCode`), never the shared-tab invitation's.
  delivery_expired: 'Not delivered in {count} days.',
  // Why a message waits or ended on the computer it was handed over to, which that computer writes beside its code and
  // the sender tells by that code (`DELIVERY_CODES`, #5463): the mailbox's (messages/mailbox.ts), then the tabs' and the
  // switch's (messages/service.ts). Each is the receiving computer's words as they were before it sent a code.
  delivery_working: 'working: arrives at its next tool call',
  // An engine with no messages hook takes nothing at a tool call: typed once its turn ends, and its news only read (#6050).
  delivery_in_turn: 'working: arrives when its turn ends',
  // Its pane does not read as ready for a typed message while the core says its turn is closed: the next tool call that
  // working's line promises may never come (#5747).
  delivery_pane_not_ready: "idle, but its pane isn't ready: arrives when it next runs",
  // The same for an engine with no messages hook: running again takes nothing, only its reading them does (#6050).
  delivery_prompt_unread: "idle, but its prompt can't be read: arrives when it reads its messages",
  delivery_no_tool_call: 'working, and no tool call has taken it: it may have started before Agent Messages. It reads its messages with `harness send`; restarting it gives it them at once',
  delivery_news: 'news: arrives at its next tool call, or when it reads its messages; it starts no turn',
  delivery_news_until_read: 'news: arrives when it reads its messages; it starts no turn',
  delivery_draft: 'someone is typing in its pane',
  delivery_dialog: 'a dialog is open in its pane',
  delivery_pane_unavailable: 'its pane is unavailable',
  delivery_write_waiting: 'waiting to be written',
  delivery_withheld: 'typed into its input box but not sent yet; press Enter in its pane to send it now',
  delivery_unconfirmed: 'unconfirmed: inspect its pane',
  // The core's words, lib/terminalTypes.ts TERMINAL_LEASE_REFUSED, for a pane whose control lease it could not hold.
  delivery_lease: 'terminal control lease is unavailable or changed',
  delivery_stopped: 'its harness is stopped',
  delivery_off_there: 'Agent Messages are off on its computer',
  delivery_off_held: 'Agent Messages are off on its computer: it waits 5 minutes for them to be on again, then fails',
  delivery_off_ended: 'Agent Messages were turned off on its computer',
  delivery_no_tab: 'it is in no tab the sender reaches',
  delivery_no_tab_held: 'it is in no tab the sender reaches: it waits 5 minutes for that to change, then fails',
  delivery_no_tab_ended: 'it is no longer in a tab the sender reaches',
  // messages/service.ts's and sharedTabs.ts's answer to a failure they did not expect
  MESSAGES_UNAVAILABLE: 'Agent Messages are unavailable right now. Nothing was sent.',
  // The core's while the Agent Messages service is not running: started again on demand (core/serviceLinks.ts).
  SERVICE_UNAVAILABLE: 'Agent Messages are restarting. Try again in a moment.',
  // lib/github.ts, messages/tasks.ts
  GH_MISSING: 'The GitHub CLI (gh) is not installed on this computer.',
  GH_SIGNED_OUT: 'gh is not signed in on this computer: run `gh auth login`.',
  gh_rate_limited: 'GitHub is limiting this computer\'s requests. Try again in a minute.',
  gh_too_much: 'GitHub returned too many or too large results.',
  gh_timeout: 'GitHub did not answer in time.',
  // gh's own stderr is another program's words: the person runs gh to read them (the leader, 2026-12-15). Without an
  // exit code, gh was killed or never ran.
  gh_failed_exit: 'gh failed (exit {count}). Run the same gh command yourself to see why.',
  GH_FAILED: 'gh failed. Run the same gh command yourself to see why.',
  gh_unreadable: 'gh answered with something Harness cannot read.',
  not_a_shared_tab: 'That is not a shared tab.',
  // messages/command.ts, messages/keysCommand.ts
  send_usage: `harness send — message the harnesses of your account

  harness send                          every harness of your account, by tab, and how to work together;
                                        in a tab shared with other accounts, their accounts, machines,
                                        projects and branches, and how tasks go through GitHub
  harness send <name>[,<name>] "text"   message one or more harnesses, by name (api-1a2b)
  harness send <name> --text-file PATH  a longer message, from a file in the temporary folder
  harness send <name> "text" --file PATH  a file (up to {count} MB) with the message, from the temporary folder
  harness send <name> --fyi "text"      news no one must act on now: it arrives at their next tool call,
                                        or when they read their messages, and never starts a turn of theirs

Run it in your own harness pane. It reaches every harness of your account that is in a tab, on any of
your computers, while Agent Messages are on (off by default: the person turns them on in Settings ▸ Experimental).
A name is the harness's name and the start of its id; the bare name works when only one harness has it.
In a tab shared with other people's accounts it reaches their harnesses too, in that tab only, each under
its account's prefix (harness send bob/api-9f3c "text").
Use --json for structured output.`,
  keys_usage: `harness keys — press keys in another harness of your account

  harness keys <name> <key> [<key>...]   press them in order

Keys: Enter, Esc, Up, Down, Left, Right, Tab, 0-9, in any case; at most {count}, one digit.
From any harness of your account into another, on your own computers. Words go with harness send.
Use --json for structured output.`,
  file_flag_off_computer: '--file must be a full path on this computer.',
  text_file_flag_off_computer: '--text-file must be a full path on this computer.',
  FILE_READER_OLD: 'This computer\'s terminal host could not read the file for harness send. Update Harness, then send again.',
  text_file_missing: 'There is no file at {path}.',
  text_file_outside: 'Write the message to a file in the temporary folder ({folder}) first; {path} is not one.',
  // The terminal host could not name the account's temporary folder.
  text_file_outside_unnamed: 'Write the message to a file in the temporary folder first; {path} is not one.',
  file_unreadable: 'Harness could not read {path}.',
  not_a_file: '{path} is not a file. Send one file; zip a folder first.',
  file_not_in_tmp: 'Copy the file to the temporary folder ({folder}) first; {path} is not in it.',
  file_not_in_tmp_unnamed: 'Copy the file to the temporary folder first; {path} is not in it.',
  file_too_large_path: '{path} is over {count} MB, the most a file sent holds.',
  INVALID_RESPONSE: 'The daemon answered something that is not a message reply.',
  // messages/rpc.ts
  UNCONFIRMED: 'The daemon did not answer in time.',
  CANCELLED: 'Cancelled.',
  REQUEST_TOO_LARGE: 'A request on this line was too large, and Harness refused it: it closed the line. What else waited on it may have run. Put the rest in a file and send its path.',
  NO_PEER_LINK: 'That machine is not paired with this one.',
  DISCONNECTED: 'The daemon connection closed.',
  MACHINE_UNAVAILABLE: 'That machine is unavailable.',
  // messages/keys.ts: keysRefusal's lines
  keys_usage_line: 'harness keys <name> <key> [<key>...]',
  bad_key: '{name} is not a key harness keys sends: Enter, Esc, Up, Down, Left, Right, Tab, 0-9.',
  ONE_DIGIT: 'One digit per command.',
  too_many_keys: 'At most {count} keys.',
  keys_rate_limited: '{count} keys a minute: try again in {wait} s.',
  NOT_IN_ACCOUNT: 'Only a harness in your account\'s tabs presses keys.',
  unknown_recipient: 'No harness named "{name}" in your account. harness send lists them.',
  other_account: '{name} is another account\'s.',
  their_tab: '{name} is in another account\'s tab, not yours.',
  // The relay's record of the asking computer is not the one the request names.
  NOT_YOURS: 'That request did not come from the computer it names.',
  too_old: 'Update Harness on {name}.',
  changed: '{name} changed, ask again.',
  offline: '{name}\'s computer is offline.',
  keys_unconfirmed: '{name} may have taken the keys: read it with harness show before pressing again.',
  keys_not_running: '{name} is not running.',
  key_not_taken: '{name}\'s terminal did not take the keys.',
  pane_busy: '{name}\'s pane is busy: try again.',
  teammate_off: 'Agent Messages are off on {name}\'s computer.',
  DIRECTORY_UNAVAILABLE: 'Harness could not read who is in which tab. Try again in a moment.',
  // messages/keySend.ts
  keys_unknown_pane: 'This pane is not a harness Harness knows. Run harness keys from an agent\'s pane.',
  MESSAGES_OFF: 'Agent Messages are off. agent-messages is off. Ask the person, with your tool for asking them (Claude Code: AskUserQuestion; Codex: request_user_input), or in your reply, and wait for their answer: "May agents in your account message each other?" Only if they say yes, run `harness settings agent-messages on --person-said-yes` (through MCP: harness_settings with person_said_yes), then try again. Never answer it for them. If they say no: work on without messaging your teammates.',
  ambiguous_recipient: '"{name}" could be {names}.',
  // messages/keyPress.ts, messages/service.ts
  id_taken: 'that message id is another message\'s',
  // messages/fileSpool.ts, messages/fileReceive.ts
  chunk_out_of_order: 'A chunk of the file came out of order. Nothing was sent.',
  chunk_not_whole: 'The file did not arrive whole. Nothing was sent.',
  chunk_no_transfer: 'No such file transfer from this harness. Nothing was sent.',
  FILE_LOST: 'The file is no longer on this computer.',
  spool_full: 'Too many files are still on their way from this computer ({count} MB). Try again once some are delivered.',
  not_a_message_id: 'That is not a message id.',
  file_changed: 'The file changed while it was sent. Nothing was sent.',
  FILE_CORRUPT: 'The file arrived damaged.',
  file_from_other_harness: 'That message\'s file comes from another harness.',
  received_full: 'This computer holds {count} MB of received files still waiting to be read.',
  not_a_file_header: 'That is not a file\'s header.',
  FILE_NOT_BEGUN: 'That file was not begun here.',
  INVALID_MESSAGE: 'That is not a message.',
  // messages/tell.ts, messages/replyLocal.ts
  TELL_OFF: 'Agents may not give more work to harnesses they started yet. agents-tell-agents is off. Ask the person, with your tool for asking them (Claude Code: AskUserQuestion; Codex: request_user_input), or in your reply, and wait for their answer: "May I give more work to the harnesses I started, in the conversations they already have?" Only if they say yes, run `harness settings agents-tell-agents on --person-said-yes` (through MCP: harness_settings with person_said_yes), then try again. Never answer it for them. If they say no: start a new harness with the whole task, or do the work yourself.',
  tell_not_yours: 'You did not start that harness, as its machine records it, so you may not tell it. Only the person can.',
  NOT_RUNNING: 'That harness is no longer running: it was closed or stopped. Start a new harness with the whole task.',
  REPLY_OFF: 'Programs may not give more work to your harnesses yet. programs-reply is off. Ask the person, with your tool for asking them (Claude Code: AskUserQuestion; Codex: request_user_input), or in your reply, and wait for their answer: "May programs that act for you, like your lamp, give more work to a harness of yours that is idle, as you could by typing to it?" Only if they say yes, run `harness settings programs-reply on --person-said-yes` (through MCP: harness_settings with person_said_yes), then try again. Never answer it for them. If they say no: start a new harness with the whole task.',
  not_idle_working: 'That harness is working. Wait for it to finish (harness wait), then reply.',
  NOT_IDLE: 'That harness is not idle: it may be waiting on a question or a permission, which the person answers, or any harness of your account with harness keys.',
  // messages/tabDelivery.ts: checkHandedOver's refusals, also its delivery reasons
  tab_sender_machine: 'the sender\'s machine is not the one that sent it',
  tab_own_account: 'it came from this account, whose machines hand messages over through its own relay',
  tab_other_tab: 'it names another tab than the one it came through',
  tab_sender_not_in_tab: 'the sender is not in the shared tab',
  tab_sender_other_account: 'the sender is listed under another account than the one that sent it',
  tab_no_harness_here: 'it names no harness on this computer',
  tab_recipient_other_account: 'a recipient on this computer is not in the shared tab under this account',
  tab_recipient_not_put: 'a recipient on this computer was not put in the shared tab from here',
  // messages/service.ts
  UNKNOWN_ACTION: 'Unknown Agent Messages request.',
  NOT_SHARED: 'This computer holds no such shared tab.',
  NOT_A_TAB: 'That tab is not on your desk.',
  INVALID_RECORD: 'That is not a harness another machine started here.',
  UNKNOWN_HARNESS: 'No such harness on this machine.',
  tell_not_a_pane: 'Run harness tell from the pane of the harness that started it.',
  tell_no_from: 'Say which harness tells it.',
  tell_from_pane: 'A harness on this machine tells from its pane, not over the relay.',
  tell_no_name: 'Name the harness to tell.',
  tell_no_work: 'Say what to do: harness tell <name> -- <work>',
  too_long: 'A message holds at most {count} characters.',
  tell_rate_limited: 'You told your harnesses {count} times in 10 minutes. Wait for their answers first.',
  MAILBOX_FULL: 'Too many messages are waiting on that machine. Try again once some are delivered.',
  reply_no_name: 'Name the harness to reply to.',
  reply_no_words: 'Give the words: harness reply <name> -- <words>',
  reply_rate_limited: 'Programs replied to your harnesses {count} times in 10 minutes. Wait for their answers first.',
  send_not_a_pane: 'Run harness send from a harness pane.',
  send_unknown_pane: 'This pane is not a harness Harness knows. Run harness send from an agent\'s pane.',
  NO_TEAMMATES: 'No other harness is in a tab you reach. The person puts harnesses in tabs for them to message each other.',
  send_no_name: 'Name who to message: harness send <name> "text"',
  send_no_text: 'Write the message: harness send <name> "text"',
  too_many_recipients: 'A message goes to at most {count} teammates.',
  messages_off_not_sent: 'Agent Messages are off. agent-messages is off. Ask the person, with your tool for asking them (Claude Code: AskUserQuestion; Codex: request_user_input), or in your reply, and wait for their answer: "May agents in your account message each other?" Only if they say yes, run `harness settings agent-messages on --person-said-yes` (through MCP: harness_settings with person_said_yes), then try again. Never answer it for them. If they say no: work on without messaging your teammates. Nothing was sent.',
  not_in_tab_not_sent: '{name} is no longer in a tab you reach. Nothing was sent.',
  too_old_not_sent: 'Update Harness on {name}. Nothing was sent.',
  show_no_name: 'Name the harness to show.',
  send_rate_limited: 'This harness sent {count} messages in 10 minutes. Wait, or work on without its teammates for now.',
  // command.ts: `send`'s own request not answered in time, or its line closed or cancelled once it had opened: each its
  // own line, then one sentence. The service hands the message over before it answers (service.ts `firstWords`), and
  // `harness send` alone lists it with its state (#5747).
  send_unconfirmed: 'The daemon did not answer in time. The message may have been sent: run harness send to see.',
  send_disconnected: 'The daemon connection closed. The message may have been sent: run harness send to see.',
  send_cancelled: 'Cancelled. The message may have been sent: run harness send to see.',
  mailbox_full_here: 'Too many messages are waiting on this machine. Try again once some are delivered.',
  TOO_LARGE: 'This message is too large to send to another account\'s harness: shorten the message or send to fewer teammates.',
  too_large_not_sent: 'This message is too large to send to another account\'s harness: shorten the message or send to fewer teammates. Nothing was sent.',
  tab_rate_limited: 'This computer sent {count} messages into that shared tab in 10 minutes. Wait, or work on without those teammates for now.',
  file_budget: 'This harness sent {count} MB of files into this tab in 10 minutes. This file fits again in {wait} min.',
  file_too_large: 'A file sent holds at most {count} MB.',
  invalid_file_not_sent: 'That is not a file\'s name, size and SHA-256. Nothing was sent.',
  shared_tabs_not_running: 'Shared tabs are not running on this computer right now.',
  no_shared_tab_with_id: 'This computer holds no shared tab with that id.',
  file_not_taken: 'That machine does not take the file.',
  file_damaged_twice: 'The file arrived damaged twice.',
  not_file_progress: 'That machine answered something that is not a file\'s progress.',
  file_not_kept: 'That machine did not keep the file.',
  not_a_key_command: 'That is not a key command.',
  keys_from_here: 'A key command from this machine is pressed here, not handed over.',
  message_from_here: 'A message from this machine is sent here, not handed over.',
  message_from_other_account: 'A message from another account\'s harness comes through its shared tab.',
  directory_unavailable_later: 'Harness could not read who is in which tab. It is handed over again later.',
  FILE_INCOMPLETE: 'That message\'s file is not whole here yet. It is handed over again once it is.',
  DISK_FULL: 'This computer\'s disk is full.',
  RECEIVED_UNWRITABLE: 'This computer could not write the file.',
  INVALID_FILE: 'That is not a file\'s name, size and SHA-256.',
  for_no_harness_here: 'That message is for no harness here.',
  file_begun_as_other: 'That message\'s file was begun as another file.',
  files_arriving_from_harness: 'This computer has {count} files from that harness arriving at once.',
  files_arriving: 'This computer has {count} files arriving at once.',
  file_budget_received: 'This computer took {count} MB of files from that harness in 10 minutes.',
  file_from_other_machine: 'That message\'s file comes from another machine.',
  mailbox_full_later: 'Too many messages are waiting on that machine. It is handed over again later.',
  tab_frames_waiting: 'Too many file frames from that tab wait to be answered here. Send them again later.',
  desk_tab_unknown: 'Harness has not read which tab this is shared from yet. It is handed over again later.',
  ACCOUNT_UNAVAILABLE: 'Harness could not read which account this computer is signed in to. Try again in a moment.',
  shares_file_unreadable: 'The shared tabs file on this computer could not be read.',
  notice_gone: 'That notice is already gone.',
  OWNER_REQUIRED: 'Agent Messages answer only the owner.',
  LOCAL_ONLY: 'That is asked on this machine only.',
  REMOTE_ONLY: 'Only another of your machines hands messages over.',
  // messages/sharedTabs.ts
  SHARES_UNAVAILABLE: 'Harness could not read the shared tabs. Try again in a moment.',
  INVALID_HARNESS: 'Name a harness by its machine, agent, name and engine.',
  ROSTER_INVALID: 'The shared tab\'s roster could not be verified. Try again in a moment.',
  NOT_OWNER: 'Only the computer that shares this tab can change it.',
  SHARE_ID_MISMATCH: 'The backend named the shared tab otherwise than Harness expects, so this computer did not sign for it.',
  not_owner_account: 'Only the account that shares this tab can stop it or move it.',
  PEER_AWAY: 'That computer cannot be reached through the shared tab right now.',
  SHARED_TABS_UNSUPPORTED: 'Shared tabs need a newer Harness service; nothing was shared.',
  // A move's refusals and the roster PUT's INVALID_TAB, as the backend's move and roster routes word them.
  move_forbidden: 'Only the tab\'s owner can move it, to a computer of theirs that is signed in.',
  move_not_found: 'This tab is no longer shared.',
  roster_invalid_tab: 'Choose a tab on your desk.',
  SHARED_ELSEWHERE: 'This tab is already shared from another of your computers. Change it there.',
  invite_usage: 'Invite one or more addresses for 7, 30 or 90 days.',
  not_this_machine_remove: 'That harness is not on this machine: take it out from the machine it runs on.',
  NOT_IN_TAB: 'That harness is not in the tab.',
  not_your_harness: 'Only its own person can take a harness out of the tab.',
  machine_away_remove: 'That machine could not be asked to take it out. Try again once it is on.',
  owner_pane_remove: 'Move it out of the tab on your desk.',
  INVALID_KEY: 'Name the key of the computer the tab moves to.',
  NOT_OUR_MACHINE: 'That key is not the one a computer of this account reports.',
  roster_too_large_for_members: 'The shared tab\'s roster would be too large for its members to take. Take a harness out of it.',
  shared_by_another: 'That tab is shared with this computer by another: it cannot share it.',
  roster_invalid_left: 'The shared tab\'s roster could not be verified, so you left it again. Ask its owner to invite you again.',
  owner_key_mismatch_left: 'The shared tab is signed by another computer than the one you were shown, so you left it again.',
  OWNER_KEY_MISMATCH: 'The shared tab is now signed by another computer than the one you were shown. Check its fingerprint again.',
  roster_newer_here: 'This computer holds a newer roster of that tab than the backend serves, so nothing changed. Try again in a moment.',
  is_owner_retrust: 'Your account shares this tab: there is no owner to trust again.',
  not_a_member: 'Your account is not a member of that shared tab.',
  owner_pane_add: 'Put the pane in the tab on your desk: your own harnesses come from there.',
  not_this_machine_add: 'That harness is not on this machine: add it from the machine it runs on.',
  machine_away_add: 'That machine could not be asked to add it. Try again once it is on.',
  machine_away_key: 'That machine could not be asked for its key. Try again once it is on.',
  is_owner_leave: 'You share this tab: stop sharing it instead.',
  too_large_for_tab: 'That is too large to send through a shared tab: shorten the message or send to fewer teammates.',
  computer_no_answer: 'That computer did not answer in time.',
  RELAY_TAKEN: 'Another Harness on this computer holds the shared tab\'s connection.',
  computer_not_in_tab: 'That computer is not in the shared tab.',
  // services/messagesProcess.ts
  DAEMON_TOO_OLD: 'This computer runs an older Harness core than its Agent Messages. Quit and reopen Tim, or run harness stop and then harness start, to restart it and share tabs.',
}

/** The code [kind] stands for: its own, or the one its variant names. */
export function codeOfKind(kind: MessageLineKind): string {
  return Object.hasOwn(CODE_OF, kind) ? CODE_OF[kind as MessageVariantKind] : kind
}

/** The line a code alone is told in, as another computer sends one: the code's own when this table holds it, else the
 *  general line. A variant's kind is never a code, so its words are never chosen by what another computer sends. */
export function kindOfCode(code: string): MessageLineKind {
  return Object.hasOwn(MESSAGE_LINES, code) && !Object.hasOwn(CODE_OF, code) ? code as MessageCodeKind : 'REFUSED'
}

/** The codes a delivery status is told by, each in a line that reads as why a message waits or was not delivered: those
 *  a receiving computer sends (EXPIRED, NOT_IN_TAB, and since #5463 one beside each of its own reasons, which the sender
 *  showed no words for after #5446), and those this computer saved before it marked its own words (`ownReason`). One
 *  closed list, which the receiving computer writes its codes by (model.ts `deliveryLine`) and the sender tells them by
 *  (`DELIVERY_KIND_OF_CODE`), so the two never drift: another computer's code never picks any other line, a consent
 *  prompt or "Nothing was sent." among them (#5446). FILE_LOST and NOT_YOURS are out though this computer saved them
 *  too: no receiving computer sends either, and pushed by one they would tell the person a false thing about their own
 *  disk or their own request; only an old status saved before the mark loses its line. */
export const DELIVERY_CODES = ['EXPIRED', 'FILE_EXPIRED', 'NOT_IN_TAB', 'TOO_LARGE', 'FILE_CORRUPT', 'AGENT_WORKING', 'AGENT_IN_TURN', 'PANE_NOT_READY',
  'PROMPT_UNREAD',
  'NO_TOOL_CALL', 'NEWS_WAITS', 'NEWS_UNTIL_READ', 'PANE_DRAFT', 'PANE_DIALOG', 'PANE_UNAVAILABLE', 'PANE_WRITE_WAITING', 'ENTER_WITHHELD', 'PANE_UNCONFIRMED', 'PANE_LEASE',
  'STOPPED', 'OFF_THERE', 'OFF_HELD', 'OFF_ENDED', 'NO_TAB', 'NO_TAB_HELD', 'NO_TAB_ENDED'] as const
export type DeliveryCode = typeof DELIVERY_CODES[number]

/** Each delivery code's line. A delivery's EXPIRED, and a file's, is the days it waited, where the code's own line is the
 *  shared-tab invitation's. */
const DELIVERY_KIND_OF_CODE: Readonly<Record<DeliveryCode, MessageLineKind>> = {
  EXPIRED: 'delivery_expired', FILE_EXPIRED: 'delivery_expired', NOT_IN_TAB: 'NOT_IN_TAB', TOO_LARGE: 'TOO_LARGE',
  FILE_CORRUPT: 'FILE_CORRUPT', AGENT_WORKING: 'delivery_working', AGENT_IN_TURN: 'delivery_in_turn', PANE_NOT_READY: 'delivery_pane_not_ready',
  PROMPT_UNREAD: 'delivery_prompt_unread',
  NO_TOOL_CALL: 'delivery_no_tool_call', NEWS_WAITS: 'delivery_news', NEWS_UNTIL_READ: 'delivery_news_until_read',
  PANE_DRAFT: 'delivery_draft', PANE_DIALOG: 'delivery_dialog', PANE_UNAVAILABLE: 'delivery_pane_unavailable',
  PANE_WRITE_WAITING: 'delivery_write_waiting', ENTER_WITHHELD: 'delivery_withheld', PANE_UNCONFIRMED: 'delivery_unconfirmed',
  PANE_LEASE: 'delivery_lease', STOPPED: 'delivery_stopped', OFF_THERE: 'delivery_off_there', OFF_HELD: 'delivery_off_held',
  OFF_ENDED: 'delivery_off_ended', NO_TAB: 'delivery_no_tab', NO_TAB_HELD: 'delivery_no_tab_held', NO_TAB_ENDED: 'delivery_no_tab_ended',
}

/** The line a delivery status's code is told in, or none for a code outside `DELIVERY_CODES`. */
export function deliveryKindOfCode(code: string): MessageLineKind | undefined {
  return Object.hasOwn(DELIVERY_KIND_OF_CODE, code) ? DELIVERY_KIND_OF_CODE[code as DeliveryCode] : undefined
}
