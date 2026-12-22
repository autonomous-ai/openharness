import 'dart:async';

import 'package:flutter/material.dart';

import '../../../accounts/account_lines.dart';
import '../../../accounts/accounts_controller.dart';
import '../../../accounts/accounts_models.dart';
import '../../../shared/theme/app_icons.dart';
import '../../../shared/theme/app_theme.dart' show dangerButtonStyle;
import '../../../shared/widgets/app_icon_button.dart';
import '../../../shared/widgets/app_menu.dart';
import '../../../widgets/desktop_chrome.dart';
import '../../../widgets/desktop_prompt_surface.dart';
import '../../../widgets/terminal_name_prompt.dart';
import '../../../widgets/terminal_prompt.dart';
import 'computer_accounts.dart' show AccountMoves, kNoMoves;
import 'keyed_menu.dart';

/// The ⋯ of an account. System default can be used and paused, and nothing else: it has no name of its own, can't be
/// removed, and the computer signs it in nowhere.
class AccountMenu extends StatelessWidget {
  const AccountMenu({
    super.key,
    required this.account,
    required this.onUse,
    required this.onPause,
    required this.onRename,
    required this.onSignIn,
    required this.onRemove,
    this.moves = kNoMoves,
    this.enabled = true,
  });

  final EngineAccount account;

  /// Null: it is in use already, or can't be.
  final VoidCallback? onUse;

  /// Pauses it, or resumes one that is paused. Null: nobody has signed in to it, so it is no account yet.
  final VoidCallback? onPause;
  final VoidCallback onRename, onSignIn, onRemove;
  final AccountMoves moves;
  final bool enabled;

  @override
  Widget build(BuildContext context) => KeyedMenu(
    rows: (first) => [
      if (onUse case final use?)
        AppMenuItem(label: kUse, focusNode: first, onPressed: use),
      if (!account.isDefault)
        AppMenuItem(
          label: kRename,
          focusNode: onUse == null ? first : null,
          onPressed: onRename,
        ),
      if (onPause case final pause?)
        AppMenuItem(
          label: account.paused ? kResume : kPause,
          focusNode: onUse == null && account.isDefault ? first : null,
          onPressed: pause,
        ),
      if (!account.isDefault) ...[
        // One whose folder is gone has nowhere to sign in.
        if (account.state != AccountState.missing)
          AppMenuItem(label: kSignInAgain, onPressed: onSignIn),
        if (moves.up case final up?) AppMenuItem(label: kMoveUp, onPressed: up),
        if (moves.down case final down?)
          AppMenuItem(label: kMoveDown, onPressed: down),
        const AppMenuDivider(),
        AppMenuItem(label: '$kRemove…', danger: true, onPressed: onRemove),
      ],
    ],
    button: (toggle) => AppIconButton(
      icon: AppIcons.ellipsis,
      tooltip: menuLabel(account),
      onPressed: enabled ? toggle : null,
    ),
  );
}

Future<void> showRenameAccount(
  BuildContext context,
  AccountsController accounts,
  AccountsComputer computer,
  EngineAccount account,
) => showTerminalPrompt<String>(
  context,
  builder: (_) => TerminalNamePrompt(
    title: kRenameAccount,
    // The field shows its name, when it has one.
    detail: [
      if (account.name == null) accountName(account),
      computer.name,
    ].join(' · '),
    name: account.name ?? '',
    fieldKey: const Key('account-rename-input'),
    fieldLabel: kAccountName,
    maxLength: kNameMax,
    optional: true,
    save: (typed) async {
      // The computer takes no control character, and a tab can be pasted.
      final name = typed
          .replaceAll(RegExp(r'\p{Cc}+', unicode: true), ' ')
          .trim();
      if (name.runes.length > kNameMax) return kNameTooLong;
      if (name == (account.name ?? '')) return null;
      return accounts.rename(computer.id, account, name.isEmpty ? null : name);
    },
  ),
);

/// Asks, then takes [account] out. A refusal is said in the dialog, which stays.
Future<void> showRemoveAccount(
  BuildContext context,
  AccountsController accounts,
  AccountsComputer computer,
  EngineAccount account,
) => showTerminalPrompt<void>(
  context,
  builder: (_) => _Confirm(
    title: removeTitle(account),
    computer: computer.name,
    line: kRemoveLine,
    action: kRemove,
    working: kRemoving,
    danger: true,
    run: () => accounts.remove(computer.id, account),
  ),
);

/// Whether to sign in to [account] all the same, as Codex signs it out first.
Future<bool> confirmSignsOut(
  BuildContext context,
  AccountsComputer computer,
  EngineAccount account,
) async =>
    await showTerminalPrompt<bool>(
      context,
      builder: (_) => _Confirm(
        title: kSignInAgain,
        computer: computer.name,
        line: signsOutLine(accountName(account)),
        action: kSignIn,
      ),
    ) ==
    true;

/// Pops true once [action] was pressed and [run] answered no error.
class _Confirm extends StatefulWidget {
  const _Confirm({
    required this.title,
    required this.computer,
    required this.line,
    required this.action,
    this.working,
    this.danger = false,
    this.run,
  });

  final String title, computer, line, action;

  /// What it says while [run] goes on, which it does when the dialog is closed.
  final String? working;
  final bool danger;
  final Future<String?> Function()? run;

  @override
  State<_Confirm> createState() => _ConfirmState();
}

class _ConfirmState extends State<_Confirm> {
  final _cancel = FocusNode(debugLabel: 'Cancel');
  final _keys = FocusNode(debugLabel: 'Pending confirm');
  bool _running = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _focusCancel();
  }

  @override
  void dispose() {
    _cancel.dispose();
    _keys.dispose();
    super.dispose();
  }

  /// Enter on a dialog that has just opened cancels.
  void _focusCancel() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (mounted) _cancel.requestFocus();
  });

  void _close() => Navigator.pop(context, false);

  Future<void> _act() async {
    if (_running) return;
    final run = widget.run;
    if (run == null) return Navigator.pop(context, true);
    // The pressed button goes meanwhile, and Escape is still heard.
    _keys.requestFocus();
    setState(() {
      _running = true;
      _error = null;
    });
    final error = await run();
    if (!mounted) return;
    if (error == null) return Navigator.pop(context, true);
    setState(() {
      _running = false;
      _error = error;
    });
    _focusCancel();
  }

  @override
  Widget build(BuildContext context) => TerminalPromptKeys(
    focusNode: _keys,
    cancel: _close,
    child: DesktopPromptSurface(
      body: DesktopPromptScrollBody(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(widget.title, style: DesktopChrome.heading()),
            const SizedBox(height: 4),
            Text(widget.computer, style: DesktopChrome.metadata()),
            const SizedBox(height: DesktopChrome.groupGap),
            Text(widget.line, style: DesktopChrome.text(size: 13)),
          ],
        ),
      ),
      footer: switch (_error ?? (_running ? widget.working : null)) {
        final said? => Semantics(
          liveRegion: true,
          child: DesktopPromptMessage(
            said,
            color: _error == null
                ? DesktopChrome.muted
                : Theme.of(context).colorScheme.error,
          ),
        ),
        null => null,
      },
      actions: [
        TextButton(
          focusNode: _cancel,
          onPressed: _close,
          child: Text(_running ? 'Close' : 'Cancel'),
        ),
        if (!_running)
          FilledButton(
            onPressed: () => unawaited(_act()),
            style: widget.danger ? dangerButtonStyle() : null,
            child: Text(widget.action),
          ),
      ],
    ),
  );
}
