import '../accounts/account_lines.dart';
import '../accounts/accounts_models.dart';

/// A reference to an existing Codex state folder, reported by the harness CLI running on the
/// machine an agent will launch on (`AppNotifier.listCodexProfiles`). This app never scans a
/// filesystem itself: discovery runs on that machine, which is what makes it work for a remote
/// machine too. No credentials are copied — this is a path and a display label only.
class LocalCodexProfile {
  const LocalCodexProfile(
    this.path,
    this.label, {
    this.id,
    this.signedOut = false,
  });

  final String path;
  final String label;

  /// The account's id on that machine, or null from a CLI that says none.
  final String? id;

  /// Nobody is signed in to the account: offered, but not to be picked, as the Desktop's other account pickers show one.
  final bool signedOut;

  factory LocalCodexProfile.fromJson(Map<String, dynamic> json) =>
      LocalCodexProfile(
        json['path'] as String,
        json['label'] as String? ?? json['path'] as String,
        id: json['id'] as String?,
      );
}

/// Why a signed-out account can't be picked: the words of the Models menu's accounts (`modelUseReason`).
const kNotSignedIn = 'Not signed in';

/// The added Codex accounts of a computer ([engines], its accounts) that a new agent can start on, each named as its
/// account is and in the folder [folders] (its `codex_profiles_list`) gives that account's id. A person picks an
/// account, never a folder: one no account has is not offered, nor an account the list has no folder for. System
/// default needs none, so it is not here.
List<LocalCodexProfile> codexAccountFolders(
  List<EngineAccounts> engines,
  Iterable<LocalCodexProfile> folders,
) {
  final byId = {for (final folder in folders) ?folder.id: folder};
  return [
    for (final engine in engines)
      if (engine.engine == AccountEngine.codex)
        for (final account in engine.accounts)
          if (!account.isDefault)
            if (byId[account.id] case final folder?)
              LocalCodexProfile(
                folder.path,
                accountName(account),
                id: account.id,
                signedOut: account.state == AccountState.signedOut,
              ),
  ];
}
