import '../accounts/account_lines.dart';
import '../accounts/accounts_controller.dart';
import '../accounts/accounts_models.dart';

/// A Codex account's folder, reported by the harness CLI running on the machine an agent will launch on
/// (`AppNotifier.listCodexProfiles`). This app never scans a filesystem itself: discovery runs on that machine, which is
/// what makes it work for a remote machine too. No credentials are copied, and the path is never shown: a person picks
/// the account by its name ([accountFolders]), and the agent starts in its folder.
class LocalCodexProfile {
  const LocalCodexProfile(
    this.path,
    this.label, {
    this.id,
    this.why,
    this.paused = false,
  });

  final String path;
  final String label;

  /// The account's id on that machine, or null from a CLI that says none.
  final String? id;

  /// Why nobody can pick the account now ([unusableLine]): offered greyed with it, never picked. Null: it can be.
  final String? why;

  /// The person paused it: kept off every next account, never off their own pick, so it is offered as any other (#5904).
  final bool paused;

  /// What its row says beside its name: [why] nobody can pick it, else Paused, as Settings ▸ Accounts says it.
  String? get note => why ?? (paused ? kPaused : null);

  factory LocalCodexProfile.fromJson(Map<String, dynamic> json) =>
      LocalCodexProfile(
        json['path'] as String,
        json['label'] as String? ?? json['path'] as String,
        id: json['id'] as String?,
      );
}

/// The added [engine] accounts of a computer ([engines], its accounts) that an agent can start on, each named as its
/// account is and in the folder [folders] (its `codex_profiles_list`) gives that account's id. A person picks an
/// account, never a folder: one no account has is not offered, nor an account the list has no folder for. System
/// default needs none, so it is not here. The Desktop's own rule (#5929).
List<LocalCodexProfile> accountFolders(
  List<EngineAccounts> engines,
  AccountEngine engine,
  Iterable<LocalCodexProfile> folders,
) {
  final byId = {for (final folder in folders) ?folder.id: folder};
  return [
    for (final each in engines)
      if (each.engine == engine)
        for (final account in each.accounts)
          if (!account.isDefault)
            if (byId[account.id] case final folder?)
              LocalCodexProfile(
                folder.path,
                accountName(account),
                id: account.id,
                why: unusableLine(account),
                paused: account.paused,
              ),
  ];
}

/// The ids of the added Codex accounts of a computer ([engines], its accounts).
Set<String> codexAccountIds(List<EngineAccounts> engines) => {
  for (final engine in engines)
    if (engine.engine == AccountEngine.codex)
      for (final account in engine.accounts)
        if (!account.isDefault) account.id,
};

/// Why [pick] would start no agent on [machineId] now, by that computer's [accounts] once read: it is no account there
/// any more, or nobody can use it, here or from another computer. Null: it can, or its accounts can't say yet.
String? codexPickProblem(
  AccountsController accounts,
  String machineId,
  LocalCodexProfile? pick,
) {
  if (pick == null || accounts.statusOf(machineId) != AccountsStatus.read) {
    return null;
  }
  final account = [
    for (final engine in accounts.of(machineId))
      if (engine.engine == AccountEngine.codex) ...engine.accounts,
  ].where((each) => !each.isDefault && each.id == pick.id).firstOrNull;
  if (account == null) return pickedAccountLine(null);
  return switch (unusableLine(account)) {
    final why? => pickedAccountLine(why),
    null => null,
  };
}
