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
import 'computer_accounts.dart' show AccountMoves, MoveAllRow, kNoMoves;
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
    this.moveAll,
    this.enabled = true,
  });

  final EngineAccount account;

  /// Null: it is in use already, or can't be.
  final VoidCallback? onUse;

  /// Pauses it, or resumes one that is paused. Null: nobody has signed in to it, so it is no account yet.
  final VoidCallback? onPause;
  final VoidCallback onRename, onSignIn, onRemove;
  final AccountMoves moves;

  /// Null: no agent runs on another account, or the Harness there is too old to say.
  final MoveAllRow? moveAll;
  final bool enabled;

  @override
  Widget build(BuildContext context) => KeyedMenu(
    rows: (first) => [
      if (onUse case final use?)
        AppMenuItem(label: kUse, focusNode: first, onPressed: use),
      if (moveAll case final moveAll?)
        AppMenuItem(
          label: kMoveAllHere,
          focusNode: onUse == null ? first : null,
          detail: moveAll.detail,
          onPressed: moveAll.run,
        ),
      if (!account.isDefault)
        AppMenuItem(
          label: kRename,
          focusNode: onUse == null && moveAll == null ? first : null,
          onPressed: onRename,
        ),
      if (onPause case final pause?)
        AppMenuItem(
          label: account.paused ? kResume : kPause,
          focusNode: onUse == null && moveAll == null && account.isDefault
              ? first
              : null,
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
  builder: (_) => AccountConfirm(
    title: removeTitle(account),
    computer: computer.name,
    line: removeLine(account),
    action: kRemove,
    working: kRemoving,
    danger: true,
    run: () => accounts.remove(computer.id, account),
    refused: _Held(accounts: accounts, computer: computer, account: account),
  ),
);

/// The agents that held [account] as its removal was refused (#5895), each with what stands in the way and a Switch to
/// System default, the pane's own: it ends no background command, and waits for a turn that runs. Its row says the rest;
/// Remove is pressed again once they are off it.
class _Held extends StatefulWidget {
  const _Held({
    required this.accounts,
    required this.computer,
    required this.account,
  });

  final AccountsController accounts;
  final AccountsComputer computer;
  final EngineAccount account;

  @override
  State<_Held> createState() => _HeldState();
}

class _HeldState extends State<_Held> {
  /// What came of each Switch pressed: null while it is asked.
  final _pressed = <String, HeldSwitch?>{};

  Future<void> _switch(String agentId) async {
    setState(() => _pressed[agentId] = null);
    final came = await widget.accounts.switchHeld(
      widget.computer.id,
      widget.account,
      agentId,
    );
    if (mounted) setState(() => _pressed[agentId] = came);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.accounts,
    builder: (context, _) {
      final held = widget.accounts.held(widget.computer.id, widget.account.id);
      // A new refusal is a new list: what was pressed before says nothing of it.
      _pressed.removeWhere((id, _) => !held.any((each) => each.agentId == id));
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [for (final agent in held) _row(context, agent)],
      );
    },
  );

  Widget _row(BuildContext context, HeldAgent agent) {
    final pressed = _pressed.containsKey(agent.agentId);
    final came = _pressed[agent.agentId];
    // Asked, or on its way: its row says the rest.
    final switching = pressed && came?.error == null && came?.said == null;
    final line =
        came?.error ??
        heldLine(
          came?.said ?? agent.said,
          widget.account,
          (id) => widget.accounts.agentName(widget.computer.id, id),
          now: DateTime.now(),
          h24: MediaQuery.alwaysUse24HourFormatOf(context),
        );
    return Padding(
      padding: const EdgeInsets.only(top: DesktopChrome.controlGap),
      child: Row(
        children: [
          Expanded(child: Text(line, style: DesktopChrome.text(size: 13))),
          if (agent.switches)
            switching
                ? Text(kSwitching, style: DesktopChrome.metadata())
                : TextButton(
                    onPressed: () => unawaited(_switch(agent.agentId)),
                    child: const Text(kSwitch),
                  ),
        ],
      ),
    );
  }
}

/// Whether to sign in to [account] all the same, as Codex signs it out first.
Future<bool> confirmSignsOut(
  BuildContext context,
  AccountsComputer computer,
  EngineAccount account,
) async =>
    await showTerminalPrompt<bool>(
      context,
      builder: (_) => AccountConfirm(
        title: kSignInAgain,
        computer: computer.name,
        line: signsOutLine(accountName(account)),
        action: kSignIn,
      ),
    ) ==
    true;

/// How the running agents go with a Use or a Move all (#5820).
enum MoveWay {
  /// Use alone: new agents start on it.
  newOnly,

  /// Each once its turn ended.
  whenIdle,

  /// At once: everything they run stops.
  now,
}

/// Asks, on Use of [account] on [computer] while [count] agents run there on other accounts, whether they go too: null,
/// Cancel. Return is New only, as a move can't be taken back for free.
Future<MoveWay?> askUse(
  BuildContext context,
  AccountsController accounts,
  String computer,
  EngineAccount account,
  int count,
) => showTerminalPrompt<MoveWay>(
  context,
  builder: (_) => MoveAllPrompt(
    title: useOnTitle(account, computer),
    lines: [?usageLine(account, accounts.usageOf(account), DateTime.now())],
    line: runningElsewhereLine(count, account),
    choices: const [(kNewOnly, MoveWay.newOnly), (kMoveAll, MoveWay.whenIdle)],
  ),
);

/// Asks whether [count] agents move to [account], [working] of them working: they may wait for their turns, or not.
/// Return cancels.
Future<MoveWay?> askMoveAll(
  BuildContext context,
  AccountsComputer computer,
  EngineAccount account, {
  required int count,
  required int working,
}) => showTerminalPrompt<MoveWay>(
  context,
  builder: (_) => MoveAllPrompt(
    title: moveAllTitle(count, account),
    lines: [computer.name],
    line: workingLine(working),
    choices: working == 0
        ? const [(kMove, MoveWay.whenIdle)]
        : const [(kWhenIdle, MoveWay.whenIdle), (kNow, MoveWay.now)],
    nowLine: working == 0 ? null : nowLine(count),
    returns: false,
  ),
);

/// Use's and Move all's question (#5820): pops the choice pressed, or null for Cancel. [returns]: Return is the first
/// choice; otherwise Cancel.
class MoveAllPrompt extends StatefulWidget {
  const MoveAllPrompt({
    super.key,
    required this.title,
    required this.lines,
    required this.line,
    required this.choices,
    this.nowLine,
    this.returns = true,
  });

  final String title, line;
  final List<String> lines;
  final List<(String, MoveWay)> choices;

  /// What Now costs, where it is the last of [choices].
  final String? nowLine;
  final bool returns;

  @override
  State<MoveAllPrompt> createState() => _MoveAllPromptState();
}

class _MoveAllPromptState extends State<MoveAllPrompt> {
  final _first = FocusNode(debugLabel: 'First');

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _first.requestFocus();
    });
  }

  @override
  void dispose() {
    _first.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final returns = widget.returns;
    return TerminalPromptKeys(
      cancel: () => Navigator.pop(context),
      child: DesktopPromptSurface(
        actionsLine: widget.nowLine,
        body: DesktopPromptScrollBody(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(widget.title, style: DesktopChrome.heading()),
              for (final line in widget.lines) ...[
                const SizedBox(height: 4),
                Text(line, style: DesktopChrome.metadata()),
              ],
              const SizedBox(height: DesktopChrome.groupGap),
              Text(widget.line, style: DesktopChrome.text(size: 13)),
            ],
          ),
        ),
        actions: [
          TextButton(
            focusNode: returns ? null : _first,
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          for (final (i, (label, way)) in widget.choices.indexed)
            i == widget.choices.length - 1
                ? FilledButton(
                    focusNode: returns && i == 0 ? _first : null,
                    onPressed: () => Navigator.pop(context, way),
                    child: Text(label),
                  )
                : OutlinedButton(
                    focusNode: returns && i == 0 ? _first : null,
                    onPressed: () => Navigator.pop(context, way),
                    child: Text(label),
                  ),
        ],
      ),
    );
  }
}

/// Pops true once [action] was pressed and [run] answered no error. Public for the elements gallery.
class AccountConfirm extends StatefulWidget {
  const AccountConfirm({
    super.key,
    required this.title,
    required this.computer,
    required this.line,
    required this.action,
    this.working,
    this.danger = false,
    this.run,
    this.refused,
  });

  final String title, computer, line, action;

  /// Drawn under a refusal of [run].
  final Widget? refused;

  /// What it says while [run] goes on, which it does when the dialog is closed.
  final String? working;
  final bool danger;
  final Future<String?> Function()? run;

  @override
  State<AccountConfirm> createState() => _AccountConfirmState();
}

class _AccountConfirmState extends State<AccountConfirm> {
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
        final said? => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              liveRegion: true,
              child: DesktopPromptMessage(
                said,
                color: _error == null
                    ? DesktopChrome.muted
                    : Theme.of(context).colorScheme.error,
              ),
            ),
            if (_error != null) ?widget.refused,
          ],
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
