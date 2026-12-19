/// Every word the app says about an account (docs/plans/2026-12-18-account-switch-plan.md, "Copy, exact").
library;

import '../usage/usage_window.dart';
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
const kUseFolder = 'Use a folder';
const kUse = 'Use';
const kRename = 'Rename';
const kMoveUp = 'Move up';
const kMoveDown = 'Move down';
const kSignInAgain = 'Sign in again';
const kRemove = 'Remove';
const kRemoving = 'Removing…';
const kRenameAccount = 'Rename Account';
const kAccountName = 'Account name';
const kNoAccountsMatch = 'No accounts match';
const kManageAccounts = 'Manage accounts…';

const kUsageUnavailable = 'Usage unavailable';

const _systemDefault = 'System default';

/// An account as its row names it. One the person gave no name, or an email as its name, also says its number: that is
/// what agents call it.
String accountTitle(EngineAccount account) => account.isDefault
    ? [_systemDefault, ?account.name].join(' · ')
    : _title(account.name, account.number);

String elsewhereTitle(AccountElsewhere account) =>
    _title(account.name, account.number);

/// An account as another line names it: never by an email.
String accountName(EngineAccount account) =>
    account.isDefault ? _systemDefault : _name(account.name, account.number);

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

/// What is used of [account], by [usage], with its reset, or with its age once it is an old figure; or why it isn't
/// known. Null: nothing has read it yet.
String? usageLine(EngineAccount account, AccountUsage? usage, DateTime now) {
  switch (account.state) {
    case AccountState.signedOut:
      return 'Sign in to see usage';
    case AccountState.apiKey:
      return 'Uses an API key';
    case AccountState.missing:
      return 'Folder not found';
    case AccountState.unknown:
      return "Couldn't check the sign-in";
    case AccountState.signedIn:
  }
  if (isLimited(account, now)) {
    return withReset('Limited', account.limitedUntil, now);
  }
  final shown = usage?.shown(now);
  if (shown == null) {
    return usage?.isOfAccount ?? false ? kUsageUnavailable : null;
  }
  final used = '${percentUsed(shown.usedPercent)} used';
  return switch (oldAge(shown.at, now)) {
    final age? => '$used · $age ago',
    null => withReset(used, shown.resetsAt, now),
  };
}

bool isLimited(EngineAccount account, DateTime now) =>
    account.limitedUntil?.isAfter(now) ?? false;

String useHereLine(EngineAccount account) =>
    'Use ${accountName(account)} on this machine';

String signInOnLine(AccountElsewhere account, String computer) =>
    'Sign in to ${elsewhereName(account)} on $computer';

/// In the sign-in panel, for an account that is one already: a browser may be signed in to another.
String useAccountLine(String name) => 'Use $name.';

/// Codex signs a folder out before its page opens.
String signsOutLine(String name) => 'This signs $name out until you finish.';

String menuLabel(EngineAccount account) => 'More for ${accountName(account)}';

String removeTitle(EngineAccount account) => 'Remove ${accountName(account)}?';

/// True of a folder Harness made and of one the person linked: a list doesn't tell them apart.
const kRemoveLine =
    'Its conversations stay on disk, and a folder Harness made is signed out.';

const kAccountRemoved = 'That account was removed.';

const kNameTooLong = 'Use at most $kNameMax characters.';

/// Of an account's name, in code points, as the computer counts them (cli/src/accounts/shared.ts `isName`).
const kNameMax = 64;

String refreshLabel(EngineAccount account) => 'Refresh ${accountName(account)}';

String sameAccountLine(EngineAccount other) =>
    'Same account as ${accountName(other)}';

String accountsCount(int count) => count == 1 ? '1 account' : '$count accounts';

String unreachableLine(String computer) => "$computer isn't reachable.";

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
  'NOT_FOUND' => "That isn't a folder.",
  'INVALID_PATH' => "Harness can't use that folder.",
  'NOT_ANSWERING' => kNotAnswering,
  'TOO_MANY' => '${engine.label} has 32 accounts already.',
  _ =>
    _computerError(answer, computer) ?? "Couldn't add the account. Try again.",
};

/// Why [account] was not removed. [agentName]: what the window calls an agent, or null for one it doesn't list.
String removeError(
  Map<String, dynamic> answer,
  EngineAccount account,
  String computer,
  String? Function(String agentId) agentName,
) {
  final name = accountName(account);
  return switch (answer['error']) {
    'IN_USE' => _inUse(name, answer['agents'], agentName),
    'SIGN_OUT_FAILED' => '$name is still signed in, so it stays. Try again.',
    _ =>
      _computerError(answer, computer) ?? "Couldn't remove $name. Try again.",
  };
}

String _inUse(
  String name,
  Object? agents,
  String? Function(String agentId) agentName,
) {
  final ids = agents is List ? agents : const [];
  final named = ids.whereType<String>().map(agentName).nonNulls.firstOrNull;
  final others = ids.length - 1;
  if (ids.isEmpty) return '$name is in use.';
  if (named == null) {
    return '$name is in use by ${ids.length} ${ids.length == 1 ? 'agent' : 'agents'}.';
  }
  return '$name is in use by $named${others == 0 ? '' : ' and $others more'}.';
}

/// Why a rename, a drag, a pick or a dismissal was not kept.
String updateError(Map<String, dynamic> answer, String computer) =>
    switch (answer['error']) {
      'NOT_FOUND' => kAccountRemoved,
      _ => _computerError(answer, computer) ?? "Couldn't save that. Try again.",
    };

String? _computerError(Map<String, dynamic> answer, String computer) =>
    switch (answer['error']) {
      'UNREACHABLE' => unreachableLine(computer),
      'UNSUPPORTED' => updateLine(computer),
      _ => null,
    };
