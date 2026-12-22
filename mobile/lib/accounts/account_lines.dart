/// Every word the phone says about an account: the Desktop's own, for each case (`account_lines.dart` there,
/// docs/plans/2026-12-18-account-switch-plan.md, "Copy, exact"). In step with it.
library;

import '../usage/usage_window.dart';
import 'accounts_models.dart';

/// The account new agents start on.
const kActive = 'Active';
const kRename = 'Rename', kMoveUp = 'Move up', kMoveDown = 'Move down';
const kAccountName = 'Account name';
const kAccountsFooter = 'Add, sign in or remove on a computer.';
const kNameTooLong = 'Use at most $kNameMax characters.';

/// The account's automatic switch (the Desktop's `switch_toggle.dart` and `experimental_features.dart`).
const kSwitchAccounts = 'Switch accounts automatically';
const kSwitchAccountsLine =
    'At a usage limit, agents move to the next account in this order and carry on.';
const kSwitchWarning =
    'The labs may treat this as avoiding their limits and lock the account.';
const kBeta = 'Beta', kRefresh = 'Refresh';
const kSwitchUnsaved =
    'Couldn’t confirm the change. Refresh to check your saved setting.';
const kSwitchUnread =
    'Couldn’t read your account settings. Refresh to try again.';

/// An engine's agents still moving to another account on one computer.
String movingAgents(int count) =>
    count == 1 ? 'Moving 1 agent' : 'Moving $count agents';

/// Of an account's name, in code points, as the computer counts them (cli/src/accounts/shared.ts `isName`).
const kNameMax = 64;

const _systemDefault = 'System default';

/// An account as its row names it.
String accountTitle(EngineAccount account) {
  final name = account.name;
  return account.isDefault && name != null && !name.contains('@')
      ? '$_systemDefault · $name'
      : accountName(account);
}

/// An account as another line names it.
String accountName(EngineAccount account) => account.isDefault
    ? _systemDefault
    : _accountName(account.name, account.number);

/// What [account] is called with no name of its own.
String unnamedAccount(EngineAccount account) =>
    _accountName(null, account.number);

/// What is used of [account], by [usage], with its reset, or with its age once it is an old figure; or why it isn't
/// known. Null: nothing has read it yet, or a CLI too old to say that it did.
String? usageLine(EngineAccount account, AccountUsage? usage, DateTime now) {
  switch (account.state) {
    case AccountState.signedOut:
      return 'Signed out';
    case AccountState.apiKey:
      return 'Uses an API key';
    case AccountState.missing:
      return 'Folder not found';
    case AccountState.unknown:
      return "Couldn't check the sign-in";
    case AccountState.signedIn:
  }
  if (limitLine(account, now) case final limit?) return limit;
  final shown = usage?.shown(now);
  if (shown == null) {
    return (usage?.isOfAccount ?? false) || account.usageUnavailable
        ? 'Usage unavailable'
        : null;
  }
  final used = '${percentUsed(shown.usedPercent)} used';
  return switch (oldAge(shown.at, now)) {
    final age? => '$used · $age ago',
    null => withReset(used, shown.resetsAt, now),
  };
}

String useOnLabel(String computer) => 'Use on $computer';

/// `Limited · resets in 3h` while [account] is at its limit; null otherwise.
String? limitLine(EngineAccount account, DateTime now) =>
    account.limitedUntil?.isAfter(now) ?? false
    ? withReset('Limited', account.limitedUntil, now)
    : null;

// Move all (#5820): the running agents go to one account too. The Desktop's words.
const kNewOnly = 'New only',
    kMoveAll = 'Move all',
    kMove = 'Move',
    kStop = 'Stop';
const kWhenIdle = 'When idle', kNow = 'Now', kCancel = 'Cancel';
const kMoveAllHere = 'Move all agents here';
const kCommandsStop =
    'Background commands stop; each agent is told to start them again.';

/// An agent that stayed, whose name this phone doesn't know: it has gone since.
const kAnAgent = 'An agent';

String useOnTitle(EngineAccount account, String computer) =>
    'Use ${accountName(account)} on $computer';

/// What Move all costs, said on Use.
String runningElsewhereLine(int count, EngineAccount to) => count == 1
    ? "1 agent is running on another account. Moving it keeps its conversation, but uses some of ${accountName(to)}'s quota."
    : "$count agents are running on other accounts. Moving them keeps their conversations, but uses some of ${accountName(to)}'s quota.";

String moveAllTitle(int count, EngineAccount to) =>
    'Move ${count == 1 ? '1 agent' : '$count agents'} to ${accountName(to)}?';

String workingLine(int working) => switch (working) {
  0 => kCommandsStop,
  1 => '1 is working. $kCommandsStop',
  _ => '$working are working. $kCommandsStop',
};

String movingLeft(int left) => 'Moving · $left left';

String movedLine(int moved, int stayed) => '$moved moved · $stayed stayed';

/// Why an agent stayed where it was, after its name. [to]: the account it was to go to.
String stayedWhy(SwitchWhy? why, String to) => switch (why) {
  SwitchWhy.draft => 'Unsent text',
  SwitchWhy.commands => 'Background commands',
  SwitchWhy.otherCopy => 'Another copy is there',
  SwitchWhy.twoPanes => 'Open in two places',
  SwitchWhy.signedOut => '$to is signed out',
  SwitchWhy.busy || SwitchWhy.waited => 'Still working',
  SwitchWhy.disk => 'Not enough disk space',
  SwitchWhy.wentBack => "$to didn't start",
  SwitchWhy.labRefused => "Can't continue on $to",
  SwitchWhy.stopped => 'Stopped',
  SwitchWhy.noRoom => '$to hit its limit',
  SwitchWhy.historyApart => 'History on another disk',
  SwitchWhy.notReady => "$to isn't ready yet",
  SwitchWhy.unsure || null => "Couldn't switch",
};

/// Why a rename, a move or a pick was not kept.
String changeError(String computer) =>
    "Couldn't change it on $computer. Try again.";

/// Leaves a limit as it is: with Claude Code's own menu open in the pane, which then goes on by itself at the reset, and
/// anywhere else. The second also takes a line away that is about none.
const kWait = 'Wait', kNotNow = 'Not now';
const kUseCodex = 'Use Codex';
const kCancelSwitch = 'Cancel';

/// An agent's accounts, from its menu (#5897): the one it runs on, and the door to them all.
const kInUse = 'In use', kAllAccounts = 'All accounts';

/// Lets its background commands stop.
const kSwitchAnyway = 'Switch anyway';

/// Stops the turn a switch waits for and switches at once, ending [commands] background commands with it: the press is the
/// consent. Null where they can't be counted (Windows): the restart ends them all the same, so the button says so.
String nowLabel(int? commands) => [
  'Now',
  if (commands == null)
    'stops its commands'
  else if (commands > 0)
    'stops ${_commands(commands)}',
].join(' · ');

/// What a Now's line says of the account it switched to where that one has no name here.
const kSwitchedAccounts = 'Switched accounts';

/// [to]: the account's name, or null for one nobody can name.
String switchToLabel(String? to) =>
    ['Switch', if (to != null) 'to $to'].join(' ');

String goBackLabel(String? from) =>
    ['Go back', if (from != null) 'to $from'].join(' ');

String unreadLine(String computer) =>
    "Couldn't read the accounts on $computer.";

/// Why a new agent was not started: its account's folder is gone.
String startGoneLine(String? name, int? number) =>
    "${_accountName(name, number)}'s folder is gone. Choose another account.";

/// Why a new agent was not started: its account isn't known.
String startUnreadLine(String computer) => '${unreadLine(computer)} Try again.';

/// An account with no name of its own goes by the number it was given. An email is no name.
String _accountName(String? name, int? number) =>
    name != null && !name.contains('@') ? name : ['Account', ?number].join(' ');

/// What a notice says of an agent of [engine] at its limit. It is read on a lock screen, so it names no account.
String limitNoticeLine(
  AccountEngine engine,
  DateTime? resetsAt,
  DateTime now, {
  required bool h24,
}) => _atLimit(
  _hitLimit(engine.label),
  resetsAt == null ? null : resetTime(resetsAt, now, h24: h24),
);

/// What the row and the page of an agent of [engine] on [computer] says of its account, to its owner. [from], [to]: what the state's
/// two accounts are called, or null for one nobody can name. Null: nothing.
String? agentAccountLine(
  AgentAccountState state, {
  required AccountEngine engine,
  required String computer,
  required String? from,
  required String? to,
  required DateTime now,
  required bool h24,
}) {
  final resetsAt = state.resetsAt, why = state.why;
  final reset = resetsAt == null ? null : resetTime(resetsAt, now, h24: h24);
  final limit = _atLimit(_hitLimit(state.isAlone ? engine.label : from), reset);
  if (state.show == AgentAccountShow.choice && !engine.switchesAgents) {
    return limit;
  }
  if (why == SwitchWhy.unsure && state.show == AgentAccountShow.moved) {
    return 'Switched to ${to ?? 'the next account'}. Check that it went on.';
  }
  if (why != null) {
    final said = switchWhyLine(
      why,
      engine: engine,
      computer: computer,
      from: from,
      to: to,
      reset: reset,
      commands: state.commands,
    );
    // Also where more commands run than it had said: that one asks again.
    return state.show == AgentAccountShow.choice ||
            why == SwitchWhy.commands && state.stop != null
        ? [limit, ?said].join(' · ')
        : said;
  }
  return switch (state.show) {
    AgentAccountShow.choice => [
      limit,
      if (state.commands > 0) _commandsLine(state.commands),
    ].join(' · '),
    AgentAccountShow.none => [
      _everyLimited(engine),
      if (reset != null)
        to == null ? 'first reset $reset' : '$to resets $reset',
    ].join(' · '),
    AgentAccountShow.waiting => [
      'Switches',
      if (to != null) 'to $to',
      'when this turn ends',
    ].join(' '),
    AgentAccountShow.moving =>
      '${['Switching', if (to != null) 'to $to'].join(' ')}…',
    // Made by a Now, it stays: the agent rests at its prompt, and nothing was typed for the person.
    AgentAccountShow.moved when state.stoppedTurn => [
      to == null ? kSwitchedAccounts : 'On $to',
      'stopped its turn to switch',
      if (state.survivors > 0) "${_commands(state.survivors)} didn't stop",
    ].join(' · '),
    // One that went through asks nothing (#5852).
    AgentAccountShow.moved || AgentAccountShow.refused => null,
  };
}

/// Why an agent on [computer] was not switched to [to]. [reset]: when that one's limit ends, as [resetTime] says it.
String? switchWhyLine(
  SwitchWhy why, {
  required AccountEngine engine,
  required String computer,
  String? from,
  String? to,
  String? reset,
  int commands = 0,
}) {
  final name = to ?? 'the next account', first = to ?? 'The next account';
  return switch (why) {
    SwitchWhy.draft => 'Send or clear your text first',
    SwitchWhy.commands => _commandsLine(commands),
    SwitchWhy.otherCopy =>
      '$first already has another copy of this conversation',
    SwitchWhy.twoPanes =>
      'This conversation is open somewhere else. Close it first.',
    SwitchWhy.signedOut => 'Sign in to $name on $computer',
    SwitchWhy.busy => 'The agent is still working. Try again.',
    SwitchWhy.waited => "Its turn didn't end in 30 minutes. Try again.",
    SwitchWhy.disk => 'Not enough disk space to switch',
    SwitchWhy.wentBack =>
      '$first did not start. Still on ${from ?? 'this account'}.',
    SwitchWhy.labRefused =>
      "${engine.label} can't continue this conversation on $name",
    // It may be on either.
    SwitchWhy.unsure => "Couldn't switch to $name. Check the agent.",
    // The row of a stopped agent says that itself.
    SwitchWhy.stopped => null,
    SwitchWhy.noRoom =>
      '${_atLimit(_hitLimit(first), reset)} · Still on ${from ?? 'this account'}',
    SwitchWhy.historyApart =>
      '$first keeps its history on another disk. Still on ${from ?? 'this account'}.',
    // Its history is linked at the next try.
    SwitchWhy.notReady => "$first isn't ready yet. Try again.",
  };
}

/// [name]: the account's, or the engine's where there is no other account: nobody knows one by a name then.
String _hitLimit(String? name) => '${name ?? 'This account'} hit its limit';

/// Of one engine: the other's may have room, and is offered beside it.
String _everyLimited(AccountEngine engine) =>
    'Every ${switch (engine) {
      AccountEngine.claude => 'Claude',
      AccountEngine.codex => 'Codex',
    }} account hit its limit';

String _atLimit(String line, String? reset) =>
    reset == null ? line : '$line (resets $reset)';

String _commandsLine(int count) =>
    '$count background ${_noun(count)} will stop';

String _commands(int count) => '$count ${_noun(count)}';

String _noun(int count) => count == 1 ? 'command' : 'commands';

const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/// When a limit resets, where this computer is: the time alone within a day, the weekday with it within a week, else the
/// date, as a dial says it (cli/src/cable/quotaStop.ts `resetWhen`).
String resetTime(DateTime at, DateTime now, {required bool h24}) {
  final local = at.toLocal(), ahead = at.difference(now);
  final hour = local.hour, minute = '${local.minute}'.padLeft(2, '0');
  final time = h24
      ? '${'$hour'.padLeft(2, '0')}:$minute'
      : '${hour % 12 == 0 ? 12 : hour % 12}:$minute ${hour < 12 ? 'am' : 'pm'}';
  if (ahead < const Duration(days: 1)) return time;
  if (ahead < const Duration(days: 7)) {
    return '${_weekdays[local.weekday - 1]} $time';
  }
  return '${_months[local.month - 1]} ${local.day} $time';
}

String unreachableLine(String computer) => "$computer isn't reachable.";

/// Why [computer] did not switch the agent.
String switchError(Object? error, String computer) =>
    _computerError(error, computer) ??
    "Couldn't switch the account. Try again.";

/// Why [computer] did not take another answer.
String updateError(Object? error, String computer) => error == 'NOT_FOUND'
    ? 'That account was removed.'
    : _computerError(error, computer) ?? "Couldn't save that. Try again.";

String updateLine(String computer) => 'Update Harness on $computer.';

String? _computerError(Object? error, String computer) => switch (error) {
  'UNREACHABLE' => unreachableLine(computer),
  'UNSUPPORTED' => updateLine(computer),
  _ => null,
};
