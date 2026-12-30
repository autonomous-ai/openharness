/// Every word the app says about an account (docs/plans/2026-12-18-account-switch-plan.md, "Copy, exact").
library;

import '../usage/usage_account_key.dart';
import '../usage/usage_window.dart';
import '../state/machine_reach.dart' show computerOfflineLine;
import 'accounts_models.dart';

const kThisMachine = 'This machine';
const kActive = 'Active';
const kSignIn = 'Sign in';
const kDismiss = 'Dismiss';
const kTryAgain = 'Try again';
const kOtherMachines = 'Other machines';
const kSearchAccounts = 'Search';
const kAddAccount = 'Add account';
const kAdding = 'Adding…';
const kUse = 'Use';
const kSwitchPane = 'Switch this pane';
const kSwitchAnyway = 'Switch anyway';
const kOwnAccount = 'Its own account';
const kRename = 'Rename';
const kPause = 'Pause';
const kResume = 'Resume';
const kPaused = 'Paused';

/// Why a stopped agent's row offers no account: the others are paused, not at their limit.
const kOthersPaused = 'Others are paused';
const kMoveUp = 'Move up';
const kMoveDown = 'Move down';
const kSignInAgain = 'Sign in again';
const kRemove = 'Remove';
const kRemoving = 'Removing…';

/// An agent that holds an account being removed: to System default.
const kSwitch = 'Switch';
const kSwitching = 'Switching…';
const kRenameAccount = 'Rename Account';
const kAccountName = 'Account name';
const kNoAccountsMatch = 'No accounts match';
const kManageAccounts = 'Manage accounts…';

const kUsageUnavailable = 'Usage unavailable';

const kSystemDefault = 'System default';

/// Why an account nobody is signed in to can't be picked: the Models menu's words, and every account picker's.
const kNotSignedIn = 'Not signed in';

const kFolderNotFound = 'Folder not found';

/// Why a new agent won't start on the account picked for it: [why] nobody can use it ([unusableLine]), or, null, it is
/// no account there any more.
String pickedAccountLine(String? why) =>
    '${why ?? 'This account is unavailable'}. Choose an account.';

/// Why nobody can pick [account] for an agent, as Settings and the Models menu grey it; null when somebody can.
String? unusableLine(EngineAccount account) => account.canUse
    ? null
    : account.state == AccountState.signedOut
    ? kNotSignedIn
    : kFolderNotFound;

/// An account as its row names it. One the person gave no name, or an email as its name, also says its number: that is
/// what agents call it.
String accountTitle(EngineAccount account) => account.isDefault
    ? [kSystemDefault, ?account.name].join(' · ')
    : _title(account.name, account.number);

String elsewhereTitle(AccountElsewhere account) =>
    _title(account.name, account.number);

/// An account as another line names it: never by an email.
String accountName(EngineAccount account) =>
    account.isDefault ? kSystemDefault : _name(account.name, account.number);

/// The added account an agent of [engine] runs on, by its folder [home], as a row about the agent names it. [accounts] are
/// its computer's of [engine]. Null on System default, which no row of an agent names (#6156): its id is no folder's
/// ([accountId]). Null also for a folder that is no listed account's: the account was removed, and its agent goes back to
/// System default (#5895), or the list isn't read yet.
String? agentAccountLabel(
  List<EngineAccount> accounts,
  AccountEngine engine,
  String? home,
) {
  if (home == null) return null;
  final id = _folderId(engine, home);
  final account = accounts.where((each) => each.id == id).firstOrNull;
  return account == null ? null : accountName(account);
}

/// Each folder's account id, hashed once: a catalog of thousands of agents has a few folders among them, and a hash for
/// each row tripled its rebuild. At most [_folderIdsKept].
final _folderIds = <(AccountEngine, String), String>{};
const _folderIdsKept = 256;

String _folderId(AccountEngine engine, String home) {
  final key = (engine, home);
  if (_folderIds[key] case final id?) return id;
  if (_folderIds.length >= _folderIdsKept) _folderIds.clear();
  return _folderIds[key] = accountId(engine.name, home);
}

String _title(String? name, int? number) {
  final said = _name(name, number);
  return name == null || name == said ? said : '$name · $said';
}

String _name(String? name, int? number) =>
    name != null && !name.contains('@') ? name : ['Account', ?number].join(' ');

String elsewhereName(AccountElsewhere account) =>
    _name(account.name, account.number);

/// Who is signed in there, for the account's owner alone.
String? identityLine(EngineAccount account) {
  final plan = account.plan;
  final said = [
    ?account.email,
    ?account.organization,
    if (plan != null) plan[0].toUpperCase() + plan.substring(1),
  ].join(' · ');
  return said.isEmpty ? null : said;
}

/// What is used of [account]'s week, by [usage] ([AccountUsage.shown]), with its reset; or why it isn't known. Null: nothing has read it yet, or a CLI too old to say that it did.
String? usageLine(EngineAccount account, AccountUsage? usage, DateTime now) {
  switch (account.state) {
    case AccountState.signedOut:
      return 'Sign in to see usage';
    case AccountState.apiKey:
      return 'Uses an API key';
    case AccountState.missing:
      return kFolderNotFound;
    case AccountState.unknown:
      return account.unknownLine ?? "Couldn't check the sign-in";
    case AccountState.signedIn:
  }
  if (limitedUntil(account, usage, now) case final until?) {
    return withReset('Limited', until, now);
  }
  final shown = usage?.shown(now);
  if (shown == null) {
    return (usage?.isOfAccount ?? false) || account.usageUnavailable
        ? kUsageUnavailable
        : null;
  }
  // However old, it says its reset: an hour count beside it read as nothing a person could use (#6267).
  return withReset(figureUsed(shown), shown.resetsAt, now);
}

/// Until when [account] is Limited as of [now] (#6267): an agent stopped at its limit there ([EngineAccount.limitedUntil]),
/// or its 5-hour window or week is spent by [usage] ([AccountUsage.limitedUntil]). With both, the later reset, as it runs
/// again only once both have. Null while neither stands.
DateTime? limitedUntil(
  EngineAccount account,
  AccountUsage? usage,
  DateTime now,
) {
  final recorded = account.limitedUntil, spent = usage?.limitedUntil(now);
  final until = recorded == null || spent != null && spent.isAfter(recorded)
      ? spent
      : recorded;
  return until != null && until.isAfter(now) ? until : null;
}

bool isLimited(EngineAccount account, AccountUsage? usage, DateTime now) =>
    limitedUntil(account, usage, now) != null;

/// Whether [account]'s computer recorded an agent stopped at its limit there, until a time ahead of [now]. Only this takes a
/// button away (a switch, Move all): a spent reading says Limited ([limitedUntil]) but is no refusal, as one who pays for
/// more goes on past it, and the computer answers the rest (#6267).
bool stoppedThere(EngineAccount account, DateTime now) =>
    account.limitedUntil?.isAfter(now) ?? false;

String useHereLine(EngineAccount account) =>
    'Use ${accountName(account)} on this machine';

String signInOnLine(AccountElsewhere account, String computer) =>
    _signInTo(elsewhereName(account), computer);

String _signInTo(String name, String computer) =>
    'Sign in to $name on $computer';

/// In the sign-in panel, for an account that is one already: a browser may be signed in to another.
String useAccountLine(String name) => 'Use $name.';

/// Codex signs a folder out before its page opens.
String signsOutLine(String name) => 'This signs $name out until you finish.';

String menuLabel(EngineAccount account) => 'More for ${accountName(account)}';

/// What Remove says goes of [account], and where this window knows agents run on it, that their background commands stop
/// as with Move all as they move to System default (#5895).
String removeLine(EngineAccount account) {
  final line = account.made ? kRemoveLine : kRemoveLinkedLine;
  return (account.agents ?? const []).isEmpty ? line : '$line $kCommandsStop';
}

String removeTitle(EngineAccount account) => 'Remove ${accountName(account)}?';

/// Of a folder Harness made. Its conversations stay where they are: shared history in System default's folder, history
/// kept apart in the account's folder, which Remove leaves.
const kRemoveLine =
    'Its folder and sign-in are deleted. Its conversations stay.';

/// Of a folder the person linked, which Remove neither signs out nor deletes: only Harness's links in it go.
const kRemoveLinkedLine = 'Its files stay.';

const kAccountRemoved = 'That account was removed.';

/// A sign-in into a new account as a login another added account has: that folder is taken away (#5899).
const kAccountAlreadyAdded = 'This account is already added.';

const kNameTooLong = 'Use at most $kNameMax characters.';

/// Of an account's name, in code points, as the computer counts them (cli/src/accounts/shared.ts `isName`).
const kNameMax = 64;

String refreshLabel(EngineAccount account) => 'Refresh ${accountName(account)}';

String sameAccountLine(EngineAccount other) =>
    'Same account as ${accountName(other)}';

String accountsCount(int count) => count == 1 ? '1 account' : '$count accounts';

// Move all (#5820): the running agents go to one account too.
const kNewOnly = 'New only',
    kMoveAll = 'Move all',
    kMove = 'Move',
    kStop = 'Stop';
const kWhenIdle = 'When idle', kNow = 'Now';

/// What a Now costs, under its button, true whatever the agent does. [agents]: how many it moves.
String nowLine([int agents = 1]) =>
    'Stops everything ${agents == 1 ? 'it runs' : 'they run'}. Unsent text is lost.';

const kMoveAllHere = 'Move all agents here';

/// An agent that stayed, whose name this window doesn't know: it has gone since.
const kAnAgent = 'An agent';
const kCommandsStop =
    'Background commands stop; each agent is told to start them again.';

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

/// Why an agent of [engine] stayed, after its name. [to]: the account it was to go to; [back]: the one it is back on.
String stayedWhy(
  SwitchWhy? why,
  String to, {
  required AccountEngine engine,
  String? back,
}) => switch (why) {
  SwitchWhy.draft => 'Unsent text',
  SwitchWhy.commands => 'Background commands',
  SwitchWhy.otherCopy => 'Another copy is there',
  SwitchWhy.twoPanes => 'Open in two places',
  SwitchWhy.signedOut || SwitchWhy.loginExpired => '$to is signed out',
  SwitchWhy.busy || SwitchWhy.waited => 'Still working',
  SwitchWhy.asks => 'Asking you',
  SwitchWhy.disk => 'Not enough disk space',
  SwitchWhy.wentBack => "$to didn't start",
  // As its agent's line says it (#5900).
  SwitchWhy.labRefused => [
    "${engine.label} can't continue this conversation on $to",
    if (back != null) 'Still on $back.',
  ].join('. '),
  SwitchWhy.stopped => 'Stopped',
  SwitchWhy.noRoom => '$to hit its limit',
  SwitchWhy.historyApart => 'Own history',
  SwitchWhy.notReady => 'Not ready just now',
  SwitchWhy.paused => '$to is paused',
  SwitchWhy.homeUnknown => "Can't tell its account",
  SwitchWhy.unsure || SwitchWhy.newer || null => "Couldn't switch",
};

/// Agents still to move to another account by themselves, beside their engine's name: what they do, in the accounts' words.
String movingAgents(int count) =>
    count == 1 ? 'Moving 1 agent' : 'Moving $count agents';

String unreadLine(String computer) =>
    "Couldn't read the accounts on $computer.";

String folderGoneLine(String? name, int? number) =>
    "${_name(name, number)}'s folder is gone.";

/// Why a new agent was not started: the folder of the account in use is gone.
String startGoneLine(String? name, int? number) =>
    '${folderGoneLine(name, number)} Choose another account.';

/// Why a new agent was not started: its account isn't known.
String startUnreadLine(String computer) => '${unreadLine(computer)} Try again.';

String updateLine(String computer) => 'Update Harness on $computer.';

/// Why a new agent's account can't be picked on [computer]: its CLI lists none, or starts none in an account's folder.
String pickUpdateLine(String computer) =>
    'Update Harness CLI on $computer to choose an account.';

/// The folder of the account [name] is on a disk that doesn't answer, and may the next time.
String notAnsweringLine(String name) =>
    "Couldn't reach $name's folder. Try again.";

/// The same of a folder that is no named account's yet.
const kNotAnswering = "Couldn't reach that folder. Try again.";

/// Why nobody could sign in: the person's own login may be in that folder, by what the shell sets. [computer]: another
/// one.
String shellUnreadLine(String? computer) => [
  "Couldn't read your shell's setup",
  if (computer != null) ' on $computer',
  '. Try again.',
].join();

/// Why an account was not added. [answer]: the refusal.
String addError(
  Map<String, dynamic> answer,
  AccountEngine engine,
  String computer,
) => switch (answer['error']) {
  'TOO_MANY' => '${engine.label} has 32 accounts already.',
  _ =>
    _computerError(answer, computer) ?? "Couldn't add the account. Try again.",
};

/// Why [account] was not removed. [agentName]: what the window calls an agent, or null for one it doesn't list.
String removeError(
  Map<String, dynamic> answer,
  EngineAccount account,
  String computer,
) {
  final name = accountName(account), agents = answer['agents'];
  return switch (answer['error']) {
    // Each that holds it is said on its own line under this one (`heldLine`).
    'AGENT_STAYS' when agents is List && agents.isNotEmpty => _inUse(
      name,
      agents.length,
    ),
    // An older Harness, which keeps an account its agents are on.
    'IN_USE' => _inUse(name, agents is List ? agents.length : 0),
    'SIGN_OUT_FAILED' => '$name is still signed in, so it stays. Try again.',
    'FOLDER_NOT_REMOVED' =>
      "Couldn't delete $name's folder. Close any program using it, then try again.",
    _ =>
      _computerError(answer, computer) ?? "Couldn't remove $name. Try again.",
  };
}

/// What a refusal says of one agent that holds [account] in its removal (#5895): [held], an entry of its `agents`, by name,
/// with the switch's own reason, and when System default's limit ends, as [resetTime] says it at [now]. `commands`: one
/// started after Remove read them, which it would not end unasked; the switch's own line for them would ask to end them.
String heldLine(
  Map<String, dynamic> held,
  EngineAccount account,
  String? Function(String agentId) agentName, {
  required DateTime now,
  required bool h24,
}) {
  final id = held['agentId'];
  final agent = (id is String ? agentName(id) : null) ?? 'An agent';
  final why = SwitchWhy.values
      .where((each) => each.code == held['why'])
      .firstOrNull;
  final commands = held['commands'] is int ? held['commands'] as int : 0;
  final resetsAt = held['resetsAt'];
  final line = why == null
      ? null
      // Its own sign-in is told below: no computer is named.
      : switchWhyLine(
          why,
          engine: account.engine,
          computer: '',
          from: accountName(account),
          to: 'System default',
          reset: resetsAt is int
              ? resetTime(
                  DateTime.fromMillisecondsSinceEpoch(resetsAt),
                  now,
                  h24: h24,
                )
              : null,
        );
  return switch (held['why']) {
    // `working`: an older Harness's name for it.
    'busy' || 'working' => busyLine(agent),
    'asks' => _asksYou(agent),
    'signed_out' => 'System default is signed out.',
    'commands' => '$agent has $commands background ${_noun(commands)} running.',
    _ when line != null => '$agent: ${line.endsWith('.') ? line : '$line.'}',
    _ => "$agent can't go to System default now.",
  };
}

/// What stays in [account]'s folder after its removal: [count] conversations of stopped agents that couldn't go to System
/// default (#5895).
String staysLine(int count, EngineAccount account) =>
    '$count ${count == 1 ? 'conversation stays' : 'conversations stay'} in ${accountName(account)}\'s folder.';

String _inUse(String name, int count) => switch (count) {
  0 => '$name is in use.',
  1 => '$name is in use by 1 agent.',
  _ => '$name is in use by $count agents.',
};

/// Why a rename, a drag, a pick or a dismissal was not kept.
String updateError(Map<String, dynamic> answer, String computer) =>
    switch (answer['error']) {
      'NOT_FOUND' => kAccountRemoved,
      _ => _computerError(answer, computer) ?? "Couldn't save that. Try again.",
    };

/// Why a Pause or a Resume was not kept: a computer whose Harness is older takes neither.
String pauseError(Map<String, dynamic> answer, String computer) =>
    answer['error'] == 'INVALID_REQUEST'
    ? updateLine(computer)
    : updateError(answer, computer);

String? _computerError(Map<String, dynamic> answer, String computer) =>
    switch (answer['error']) {
      'UNREACHABLE' => computerOfflineLine(computer),
      'UNSUPPORTED' => updateLine(computer),
      _ => null,
    };

/// Leaves a limit as it is: with Claude Code's own menu open in the pane, which then goes on by itself at the reset, and
/// anywhere else. The second also takes a line away that is about none.
const kWait = 'Wait', kNotNow = 'Not now';

/// What the agent at work is told to do, by the switch and by Remove alike: one line for one state (#6005). Another try
/// at once would only be refused again.
String busyLine(String agent) => "$agent is still working. Try when it's done.";

/// Of an agent whose account nobody can tell: its folder is none's, and neither a restart nor another try tells it (#6416).
const kAccountUnknown = "Can't tell which account this agent is on.";
const kUseCodex = 'Use Codex';
const kCancelSwitch = 'Cancel';

/// What a Now's line says of the account it switched to where that one has no name here.
const kSwitchedAccounts = 'Switched accounts';

/// [to]: the account's name, or null for one nobody can name.
String switchToLabel(String? to) =>
    ['Switch', if (to != null) 'to $to'].join(' ');

String goBackLabel(String? from) =>
    ['Go back', if (from != null) 'to $from'].join(' ');

/// What the pane of an agent of [engine] on [computer] says of its account, to its owner. [from], [to]: what the state's
/// two accounts are called, or null for one nobody can name. [asks]: a question is open in its terminal now, which a switch that
/// waits waits for (#6023). [switches]: its computer switches it ([AccountChoice.switches]). Null: nothing.
String? agentAccountLine(
  AgentAccountState state, {
  required AccountEngine engine,
  bool switches = true,
  required String computer,
  required String? from,
  required String? to,
  required DateTime now,
  required bool h24,
  required bool asks,
}) {
  final resetsAt = state.resetsAt, why = state.why;
  final reset = resetsAt == null ? null : resetTime(resetsAt, now, h24: h24);
  final limit = _atLimit(_hitLimit(state.isAlone ? engine.label : from), reset);
  if (state.show == AgentAccountShow.choice && !switches) return limit;
  if (why == SwitchWhy.unsure && state.show == AgentAccountShow.moved) {
    return _withLeft(
      'Switched to ${to ?? 'the next account'}. Check that it went on.',
      state,
    );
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
    // Codex refused it there, and it is where it was (#5900).
    if (state.back && said != null) {
      return _withLeft('$said. Still on ${from ?? 'this account'}.', state);
    }
    // Also where more commands run than it had said: that one asks again.
    return state.show == AgentAccountShow.choice ||
            why == SwitchWhy.commands && state.stop != null
        ? [limit, ?said].join(' · ')
        : _withLeft(said, state);
  }
  return switch (state.show) {
    AgentAccountShow.choice => [
      limit,
      if (state.commands > 0) _commandsLine(state.commands),
    ].join(' · '),
    AgentAccountShow.none when state.paused => [
      limit,
      kOthersPaused,
    ].join(' · '),
    AgentAccountShow.none => [
      _everyLimited(engine),
      if (reset != null)
        to == null ? 'first reset $reset' : '$to resets $reset',
    ].join(' · '),
    AgentAccountShow.waiting => [
      'Switches',
      if (to != null) 'to $to',
      asks ? 'once you answer' : 'when this turn ends',
    ].join(' '),
    AgentAccountShow.moving =>
      '${['Switching', if (to != null) 'to $to'].join(' ')}…',
    // One that went through asks nothing (#5852), a Now's too: only a command that outlived it is said (#6380), and what
    // waited and didn't go with it (#6398).
    AgentAccountShow.moved when !state.isDone => [
      to == null ? kSwitchedAccounts : 'On $to',
      ?_survivors(state),
      ?_unsent(state),
    ].join(' · '),
    AgentAccountShow.moved || AgentAccountShow.refused => null,
  };
}

/// The background commands that outlived a Now.
String? _survivors(AgentAccountState state) =>
    state.survivors > 0 ? "${_commands(state.survivors)} didn't stop" : null;

/// What waited in the engine's own queue at a Now and was not sent again (#6398).
String? _unsent(AgentAccountState state) =>
    state.messageLost || state.commandNotRun
    ? [
        if (state.messageLost) 'A waiting message was lost.',
        if (state.commandNotRun) 'A waiting command was not run.',
      ].join(' ')
    : null;

/// [said], or nothing, then what the Now before it left behind (#6398), each a sentence of its own.
String? _withLeft(String? said, AgentAccountState state) {
  final survivors = _survivors(state), unsent = _unsent(state);
  if (survivors == null && unsent == null) return said;
  return [
    if (said != null) said.endsWith('.') ? said : '$said.',
    if (survivors != null) '$survivors.',
    ?unsent,
  ].join(' ');
}

/// Of an agent that waits on the person: trying again won't help before they answer it.
String _asksYou(String subject) =>
    '$subject is asking you something. Answer it first.';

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
    // A login that no longer works there is as one signed out (#6030).
    SwitchWhy.signedOut || SwitchWhy.loginExpired => _signInTo(name, computer),
    SwitchWhy.busy => busyLine('The agent'),
    SwitchWhy.asks => _asksYou('The agent'),
    SwitchWhy.waited => "Its turn didn't end in 30 minutes. Try again.",
    SwitchWhy.disk => 'Not enough disk space to switch',
    SwitchWhy.wentBack =>
      '$first did not start. Still on ${from ?? 'this account'}.',
    SwitchWhy.labRefused =>
      "${engine.label} can't continue this conversation on $name",
    // It may be on either.
    SwitchWhy.unsure => "Couldn't switch to $name. Check the agent.",
    // The pane of a stopped agent says that itself.
    SwitchWhy.stopped => null,
    SwitchWhy.noRoom =>
      '${_atLimit(_hitLimit(first), reset)} · Still on ${from ?? 'this account'}',
    SwitchWhy.historyApart =>
      '$first keeps its own history. Still on ${from ?? 'this account'}.',
    // Something couldn't be read just now, or its history is linked at the next try.
    SwitchWhy.notReady => "Couldn't switch just now. Try again.",
    SwitchWhy.paused => '$first is paused',
    SwitchWhy.homeUnknown => kAccountUnknown,
    SwitchWhy.newer => "Couldn't switch. Try again.",
  };
}

/// What Needs you says of an agent at a limit that has no answer yet: the same through a switch that was not made.
String limitNeed(AccountChoice? choice) =>
    choice != null &&
        choice.state.show == AgentAccountShow.none &&
        !choice.state.paused
    ? _everyLimited(choice.engine)
    : _hitLimit(
        choice != null && choice.state.isAlone
            ? choice.engine.label
            : choice?.from,
      );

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

/// Why an agent on a model that is no account's is not switched: it goes on with another account only from [own], or from
/// its row [kOwnAccount] where that can't be told.
String backFirstLine(String? own) =>
    'Back to ${own ?? 'its own account'} first';

/// Why a tap on an agent's account was not taken, where its [answer] gives no [SwitchWhy].
String switchError(Map<String, dynamic> answer, String computer) =>
    _computerError(answer, computer) ??
    "Couldn't switch the account. Try again.";
