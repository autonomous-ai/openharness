import 'dart:async';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';

import '../../../accounts/account_lines.dart';
import '../../../accounts/accounts_controller.dart';
import '../../../accounts/accounts_models.dart';
import '../../../core/desktop_window.dart';
import '../../../state/app_state.dart';
import 'account_menu.dart';
import 'accounts_section.dart';
import 'add_account.dart';
import 'sign_in_panel.dart';

/// The accounts, with what the person does there: adds one, signs in to it, uses, renames and removes it.
class AccountsScreen extends StatefulWidget {
  const AccountsScreen({
    super.key,
    required this.notifier,
    this.opensOn,
    this.signInTo,
  });

  final AppNotifier notifier;

  /// The computer whose accounts it opens on, by its id.
  final String? opensOn;

  /// The account it begins to sign in to, as that row's `Sign in` does: as it opens, or once a list has it.
  final SignInFinder? signInTo;

  @override
  State<AccountsScreen> createState() => _AccountsScreenState();
}

class _AccountsScreenState extends State<AccountsScreen> {
  AccountsController get _accounts => widget.notifier.accounts;

  /// From a press until what it started is over, the panel too: a second press starts nothing.
  bool _busy = false;

  /// Where an account is being added. Nothing else can be pressed meanwhile, so that its panel opens over no dialog.
  (String, AccountEngine)? _adding;

  /// Why the last one was not added, beside its button.
  ((String, AccountEngine), String)? _error;

  /// The sign-in the page was opened for, until it or another thing is started here.
  late SignInFinder? _asked = widget.signInTo;

  @override
  void initState() {
    super.initState();
    _accounts.addListener(_beginAsked);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _beginAsked();
    });
  }

  @override
  void dispose() {
    _accounts.removeListener(_beginAsked);
    super.dispose();
  }

  /// Begins it once its account is found, unless Settings is closing.
  void _beginAsked() {
    final asked = _asked?.call();
    if (asked == null || ModalRoute.of(context)?.isCurrent == false) return;
    final (:computer, :engine, :account) = asked;
    unawaited(
      _fromButton(
        computer,
        engine,
        () => _signIn(computer, engine, AccountNotHere(account)),
      ),
    );
  }

  Future<String?> _once(Future<String?> Function() start) async {
    if (_busy) return null;
    _busy = true;
    _asked = null;
    final pressed = FocusManager.instance.primaryFocus;
    setState(() => _error = null);
    try {
      return await start();
    } finally {
      _busy = false;
      _focusAgain(pressed);
    }
  }

  /// A button that could not be pressed meanwhile lost the focus.
  void _focusAgain(FocusNode? pressed) =>
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final now = FocusManager.instance.primaryFocus;
        if (mounted &&
            (now == null || now is FocusScopeNode) &&
            pressed?.context != null) {
          pressed!.requestFocus();
        }
      });

  Future<({String? id, String? error})> _add(
    AccountsComputer computer,
    AccountEngine engine, {
    String? path,
    String? forKey,
  }) async {
    setState(() => _adding = (computer.id, engine));
    final added = await _accounts.add(
      computer.id,
      engine,
      path: path,
      forKey: forKey,
    );
    if (mounted) setState(() => _adding = null);
    return added;
  }

  /// Signs in to [account], or with none to a new one. An account that has no folder there gets one first.
  Future<String?> _signIn(
    AccountsComputer computer,
    AccountEngine engine, [
    AccountToSignIn? account,
  ]) async {
    final String id;
    final String? name;
    if (account case AccountHere(:final account)) {
      if (engine == AccountEngine.codex &&
          account.state != AccountState.signedOut &&
          !await confirmSignsOut(context, computer, account)) {
        return null;
      }
      id = account.id;
      // Nobody has signed in there yet: it is still being added.
      name = account.key == null ? null : accountName(account);
    } else {
      final elsewhere = account is AccountNotHere ? account.account : null;
      final added = await _add(computer, engine, forKey: elsewhere?.key);
      if (added.id == null) return added.error;
      id = added.id!;
      name = elsewhere == null ? null : elsewhereName(elsewhere);
    }
    if (!mounted) return null;
    await showSignInPanel(
      context,
      signIn: _accounts.signIn(computer.id, engine, id),
      machineName: computer.name,
      accountName: name,
    );
    return null;
  }

  Future<String?> _pickFolder(
    AccountsComputer computer,
    AccountEngine engine,
  ) async {
    final path = await whileNativePicker(
      () => getDirectoryPath(confirmButtonText: 'Add'),
    );
    if (path == null || !mounted) return null;
    return (await _add(computer, engine, path: path)).error;
  }

  /// An error of `Add account`, or of the sign-in the page began, is said beside that button.
  Future<void> _fromButton(
    AccountsComputer computer,
    AccountEngine engine,
    Future<String?> Function() start,
  ) async {
    final error = await _once(start);
    if (error != null && mounted) {
      setState(() => _error = ((computer.id, engine), error));
    }
  }

  Widget _addAccount(AccountsComputer computer, EngineAccounts accounts) {
    final engine = accounts.engine, place = (computer.id, engine);
    void start(Future<String?> Function() start) =>
        unawaited(_fromButton(computer, engine, start));
    return AddAccount(
      offered: accounts.offered,
      enabled: _adding == null,
      adding: _adding == place,
      error: _error?.$1 == place ? _error!.$2 : null,
      onSignIn: () => start(() => _signIn(computer, engine)),
      onFolder: (folder) => start(
        () async => (await _add(computer, engine, path: folder.path)).error,
      ),
      onPickFolder: computer.here
          ? () => start(() => _pickFolder(computer, engine))
          : null,
    );
  }

  /// None for System default while it can't be used: there is nothing else to do with it.
  Widget? _menu(
    AccountsComputer computer,
    EngineAccount account,
    AccountMoves moves,
    VoidCallback? onUse,
  ) => account.isDefault && onUse == null
      ? null
      : AccountMenu(
          account: account,
          moves: moves,
          enabled: _adding == null,
          onUse: onUse,
          onRename: () => unawaited(
            showRenameAccount(context, _accounts, computer, account),
          ),
          onSignIn: () => unawaited(
            _once(
              () => _signIn(computer, account.engine, AccountHere(account)),
            ),
          ),
          onRemove: () => unawaited(
            showRemoveAccount(context, _accounts, computer, account),
          ),
        );

  @override
  Widget build(BuildContext context) => AccountsSection(
    notifier: widget.notifier,
    addAccount: _addAccount,
    menu: _menu,
    onSignIn: (computer, engine, account) =>
        _once(() => _signIn(computer, engine, account)),
    adding: _adding != null,
    opensOn: widget.opensOn,
  );
}
