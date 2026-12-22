import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/accounts_controller.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';
import 'package:harness_mobile/accounts/automatic_setting.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/widgets/app_dialog.dart';
import 'package:harness_mobile/shared/widgets/skeleton.dart';
import 'package:harness_mobile/state/app_state.dart';

import 'phone_header.dart';
import 'phone_navigation.dart';
import 'phone_sheet.dart';
import 'phone_status.dart';
import 'settings_row.dart';
import 'tty.dart';

/// The Settings ▸ Accounts row. Null while no computer could show any.
Widget? buildAccountsSettingsRow(BuildContext context, AppNotifier notifier) =>
    notifier.accountsMachines.isEmpty
    ? null
    : SettingsRow(
        title: 'Accounts',
        onTap: () =>
            Navigator.of(context)
                .push(phoneRoute((_) => AccountsPage(notifier: notifier))),
      );

/// Settings ▸ Accounts: the Claude Code and Codex accounts on each of the person's computers, what is used of them, and
/// the one new agents start on. The Desktop has the same page, with what needs a browser or a folder: an account is added,
/// signed in to and removed there.
class AccountsPage extends StatefulWidget {
  const AccountsPage({super.key, required this.notifier});

  final AppNotifier notifier;

  @override
  State<AccountsPage> createState() => _AccountsPageState();
}

class _AccountsPageState extends State<AccountsPage>
    with WidgetsBindingObserver {
  /// Keeps the ages and countdowns right while the page is in front. It asks nobody.
  Timer? _redraw;

  AccountsController get _accounts => widget.notifier.accounts;
  AutomaticSwitch get _automatic => widget.notifier.automaticSwitch;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _comeInFront();
  }

  void _comeInFront() {
    _accounts.open();
    _automatic.open();
    _redraw ??= Timer.periodic(
      const Duration(minutes: 1),
      (_) => setState(() {}),
    );
  }

  void _goAway() {
    _accounts.close();
    _automatic.close();
    _redraw?.cancel();
    _redraw = null;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.hidden || AppLifecycleState.paused:
        _goAway();
      case AppLifecycleState.resumed:
        if (_redraw == null) _comeInFront();
      case AppLifecycleState.inactive || AppLifecycleState.detached:
        break;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _goAway();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return Scaffold(
      backgroundColor: AppPalette.windowBg,
      body: SafeArea(
        bottom: false,
        child: Column(
          children: [
            const PhoneHeader(title: 'Accounts'),
            Expanded(
              child: RefreshIndicator(
                onRefresh: () =>
                    Future.wait([_accounts.refresh(), _automatic.refresh()]),
                child: ListenableBuilder(
                  listenable: widget.notifier,
                  builder: (context, _) => ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: EdgeInsets.fromLTRB(
                      Tty.origin,
                      0,
                      Tty.origin,
                      MediaQuery.paddingOf(context).bottom + 24,
                    ),
                    children: [
                      _AutomaticChoice(_automatic),
                      for (final machine in widget.notifier.accountsMachines)
                        _ComputerAccounts(
                          key: ValueKey(
                            'accounts-${machine.machine.machineId}',
                          ),
                          accounts: _accounts,
                          machine: machine,
                        ),
                      const _Line(kAccountsFooter, top: 22),
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// One computer: its name, and its accounts or why there are none.
class _ComputerAccounts extends StatelessWidget {
  const _ComputerAccounts({
    super.key,
    required this.accounts,
    required this.machine,
  });

  final AccountsController accounts;
  final MachineState machine;

  String get _id => machine.machine.machineId;
  String get _name => machine.machine.displayName;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final engines = accounts.of(_id), status = accounts.statusOf(_id);
    final isAway = phoneMachineAway(machine);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 22, 4, 0),
          child: Semantics(
            container: true,
            header: true,
            child: Text(
              _name,
              style: TextStyle(
                color: AppPalette.textPrimary,
                fontSize: 17,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ),
        if (accounts.changeFailed(_id))
          Semantics(
            container: true,
            liveRegion: true,
            child: _Line(changeError(_name), isError: true),
          ),
        if (isAway)
          const _Line('Offline')
        else ...[
          if (status == AccountsStatus.unsupported)
            _Line(updateLine(_name))
          else if (status == AccountsStatus.failed)
            _Line(unreadLine(_name))
          else if (status == AccountsStatus.reading && engines.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 8),
              child: Skeleton(
                height: kSettingsRowHeight,
                radius: AppCard.radius,
              ),
            ),
          for (final engine in engines)
            if (engine.accounts.isNotEmpty) ...[
              _EngineLine(engine),
              SettingsGroup(
                children: [
                  for (final account in engine.accounts) ...[
                    // Heard as one, also where nothing can be done with it.
                    MergeSemantics(child: _row(context, engine, account)),
                    if (engine.moving case final moving?
                        when moving.to == account.id)
                      _MoveLine(
                        moving: moving,
                        to: accountName(account),
                        nameOf: (agentId) => accounts.agentNameOf(_id, agentId),
                        onStop: () =>
                            unawaited(accounts.stopMoving(_id, engine.engine)),
                      ),
                  ],
                ],
              ),
            ],
        ],
      ],
    );
  }

  Widget _row(
    BuildContext context,
    EngineAccounts engine,
    EngineAccount account,
  ) {
    final actions = _actions(context, engine, account);
    return SettingsRow(
      title: accountTitle(account),
      detail: usageLine(account, accounts.usageOf(account), DateTime.now()),
      value: account.id == engine.newAgents ? kActive : null,
      onTap: actions.isEmpty
          ? null
          : () => unawaited(
              showPhoneSheet(
                context,
                title: accountName(account),
                place: '${account.engine.label} · $_name',
                actions: actions,
              ),
            ),
    );
  }

  /// Use, asking first whether the agents running on other accounts go too (#5820). With none, or a Harness too old to
  /// name them, it asks nothing.
  Future<void> _use(
    BuildContext context,
    EngineAccounts engine,
    EngineAccount account,
  ) async {
    final count = engine.toMove(account).length;
    final move = count == 0
        ? false
        : await _ask(
            context,
            title: useOnTitle(account, _name),
            line: runningElsewhereLine(count, account),
            choices: const [(kNewOnly, false), (kMoveAll, true)],
          );
    if (move == null) return;
    await accounts.use(_id, account);
    if (move) await accounts.moveAllHere(_id, account);
  }

  Future<void> _moveAll(
    BuildContext context,
    EngineAccounts engine,
    EngineAccount account,
  ) async {
    final ids = engine.toMove(account);
    final working = accounts.workingOf(_id, ids);
    final now = await _ask(
      context,
      title: moveAllTitle(ids.length, account),
      line: workingLine(working),
      choices: working == 0
          ? const [(kMove, false)]
          : const [(kWhenIdle, false), (kNow, true)],
    );
    if (now == null) return;
    await accounts.moveAllHere(_id, account, now: now);
  }

  /// Null: Cancel.
  Future<bool?> _ask(
    BuildContext context, {
    required String title,
    required String line,
    required List<(String, bool)> choices,
  }) async {
    // Its computer may have left the account under the sheet.
    if (!context.mounted) return null;
    return showAppDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: Text(line),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text(kCancel),
          ),
          for (final (i, (label, value)) in choices.indexed)
            i == choices.length - 1
                ? FilledButton(
                    onPressed: () => Navigator.of(context).pop(value),
                    child: Text(label),
                  )
                : TextButton(
                    onPressed: () => Navigator.of(context).pop(value),
                    child: Text(label),
                  ),
        ],
      ),
    );
  }

  /// What can be done with [account] from here.
  List<PhoneSheetAction> _actions(
    BuildContext context,
    EngineAccounts engine,
    EngineAccount account,
  ) {
    final place = engine.accounts.indexOf(account);
    final limit = limitLine(account, DateTime.now());
    return [
      if (account.canUse && account.id != engine.newAgents)
        PhoneSheetAction(
          icon: LucideIcons.check300,
          label: useOnLabel(_name),
          onTap: () => unawaited(_use(context, engine, account)),
        ),
      if (account.canUse && engine.toMove(account).isNotEmpty)
        PhoneSheetAction(
          icon: LucideIcons.arrowRightLeft300,
          label: kMoveAllHere,
          // At its limit it is dimmed, with its reset.
          enabled: limit == null,
          value: limit,
          onTap: () => unawaited(_moveAll(context, engine, account)),
        ),
      if (!account.isDefault) ...[
        PhoneSheetAction(
          icon: LucideIcons.pencil300,
          label: kRename,
          onTap: () {
            // Its computer may have left the account under the sheet.
            if (!context.mounted) return;
            unawaited(
              showAppDialog<void>(
                context: context,
                builder: (_) => _AccountNameDialog(
                  account: account,
                  rename: (name) =>
                      unawaited(accounts.rename(_id, account, name)),
                ),
              ),
            );
          },
        ),
        // System default keeps the first place.
        if (place > 1)
          PhoneSheetAction(
            icon: LucideIcons.arrowUp300,
            label: kMoveUp,
            onTap: () => unawaited(accounts.move(_id, account, -1)),
          ),
        if (place < engine.accounts.length - 1)
          PhoneSheetAction(
            icon: LucideIcons.arrowDown300,
            label: kMoveDown,
            onTap: () => unawaited(accounts.move(_id, account, 1)),
          ),
      ],
    ];
  }
}

/// Move all's progress to one account, under its row, with Stop; once it ended, what it came to, with each agent that
/// stayed and why (#5820).
class _MoveLine extends StatelessWidget {
  const _MoveLine({
    required this.moving,
    required this.to,
    required this.nameOf,
    required this.onStop,
  });

  final MoveAll moving;
  final String to;
  final String? Function(String agentId) nameOf;
  final VoidCallback onStop;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final style = TextStyle(color: AppPalette.textSecondary, fontSize: 13);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 6, 12, 6),
      child: moving.ended
          ? Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  movedLine(moving.moved.length, moving.stayed.length),
                  style: style,
                ),
                for (final (:agentId, :why) in moving.stayed)
                  Text(
                    '${nameOf(agentId) ?? kAnAgent}: ${stayedWhy(why, to)}',
                    style: style,
                  ),
              ],
            )
          : Row(
              children: [
                Expanded(
                  child: Semantics(
                    liveRegion: true,
                    child: Text(movingLeft(moving.left), style: style),
                  ),
                ),
                TextButton(onPressed: onStop, child: const Text(kStop)),
              ],
            ),
    );
  }
}

/// A line of the page that is no row: an engine's name over its accounts, or what is to say of a computer.
class _Line extends StatelessWidget {
  const _Line(this.text, {this.top = 8, this.isError = false});

  final String text;
  final double top;
  final bool isError;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(4, top, 4, 0),
      child: Semantics(
        container: true,
        child: Text(
          text,
          style: TextStyle(
            color: isError
                ? AppPalette.usageCritical
                : AppPalette.textSecondary,
            fontSize: 13,
          ),
        ),
      ),
    );
  }
}

/// The name of one account, as `Phone name` asks for its own.
class _AccountNameDialog extends StatefulWidget {
  const _AccountNameDialog({required this.account, required this.rename});

  final EngineAccount account;

  /// Null takes the person's name off.
  final void Function(String? name) rename;

  @override
  State<_AccountNameDialog> createState() => _AccountNameDialogState();
}

class _AccountNameDialogState extends State<_AccountNameDialog> {
  late final _controller = TextEditingController(text: widget.account.name);
  String? _error;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    // The computer takes no control character, and a tab can be pasted.
    final name = _controller.text
        .replaceAll(RegExp(r'\p{Cc}+', unicode: true), ' ')
        .trim();
    if (name.runes.length > kNameMax) {
      setState(() => _error = kNameTooLong);
      return;
    }
    Navigator.of(context).pop();
    if (name != (widget.account.name ?? '')) {
      widget.rename(name.isEmpty ? null : name);
    }
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return AlertDialog(
      title: const Text(kAccountName),
      content: SizedBox(
        width: 360,
        child: TextField(
          controller: _controller,
          autofocus: true,
          decoration: InputDecoration(
            hintText: unnamedAccount(widget.account),
            helperText: 'Leave empty to use the name above.',
            errorText: _error,
          ),
          onChanged: (_) {
            if (_error != null) setState(() => _error = null);
          },
          onSubmitted: (_) => _submit(),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(onPressed: _submit, child: const Text('Save')),
      ],
    );
  }
}

/// The account's automatic switch, first on the page: one choice for all the person's computers. Nothing until it is
/// read, and nothing from a backend without it unless it is on there.
class _AutomaticChoice extends StatelessWidget {
  const _AutomaticChoice(this.choice);

  final AutomaticSwitch choice;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    if (!choice.shown) return const SizedBox.shrink();
    final error = choice.error;
    final small = TextStyle(fontSize: 12.5, height: 1.4);
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: SettingsGroup(
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Heard as one with its warning. The reason and Refresh stay apart, so that Refresh is a button a screen
              // reader reaches.
              MergeSemantics(
                child: SettingsRow(
                  title: kSwitchAccounts,
                  detail: kSwitchAccountsLine,
                  detailLines: null,
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const _Beta(),
                      const SizedBox(width: 8),
                      Switch.adaptive(
                        key: const ValueKey('switch-accounts'),
                        // What was asked shows at once; a refused write turns it back.
                        value: choice.on,
                        activeTrackColor: Tty.of(context).green,
                        onChanged: choice.saving
                            ? null
                            : (on) => unawaited(choice.set(on)),
                      ),
                    ],
                  ),
                  onTap: choice.saving
                      ? null
                      : () => unawaited(choice.set(!choice.on)),
                  below: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(top: 2, right: 6),
                        child: Icon(
                          LucideIcons.triangleAlert300,
                          size: 14,
                          color: AppPalette.warn,
                        ),
                      ),
                      Expanded(
                        child: Text(
                          kSwitchWarning,
                          style: small.copyWith(color: AppPalette.warn),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              if (error != null)
                Padding(
                  // Under the row's text, at its own 13-point inset (settings_row.dart).
                  padding: const EdgeInsets.fromLTRB(13, 0, 13, 8),
                  child: Wrap(
                    spacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Semantics(
                        liveRegion: true,
                        child: Text(
                          error,
                          style: small.copyWith(
                            color: AppPalette.usageCritical,
                          ),
                        ),
                      ),
                      TextButton(
                        onPressed: () => unawaited(choice.refresh()),
                        child: const Text(kRefresh),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// The amber tag of a choice that is still being tried.
class _Beta extends StatelessWidget {
  const _Beta();

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: AppPalette.warn.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
        child: Text(
          kBeta,
          style: TextStyle(
            color: AppPalette.warn,
            fontSize: 11,
            fontWeight: FontWeight.w600,
          ),
        ),
      ),
    );
  }
}

/// An engine's name over its accounts, and how many of its agents are still moving to another account, when any are.
class _EngineLine extends StatelessWidget {
  const _EngineLine(this.engine);

  final EngineAccounts engine;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final style = TextStyle(color: AppPalette.textSecondary, fontSize: 13);
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 8, 4, 8),
      child: Row(
        children: [
          Expanded(
            child: Semantics(
              container: true,
              child: Text(engine.engine.label, style: style),
            ),
          ),
          if (engine.left > 0)
            Semantics(
              container: true,
              liveRegion: true,
              child: Text(
                movingAgents(engine.left),
                style: style.copyWith(fontFeatures: AppFont.tabularFigures),
              ),
            ),
        ],
      ),
    );
  }
}
