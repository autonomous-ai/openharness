import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../../accounts/account_lines.dart';
import '../../../state/machine_reach.dart' show computerOfflineLine;
import '../../../accounts/accounts_controller.dart';
import '../../../accounts/accounts_models.dart';
import '../../../shared/theme/app_icons.dart';
import '../../../shared/theme/app_theme.dart';
import '../../../shared/widgets/section_heading.dart';
import '../../../shared/widgets/skeleton.dart';
import '../../../usage/usage_window.dart';
import 'account_menu.dart';
import 'account_row.dart';

/// The `Add account` control of one engine on one computer.
typedef AddAccountSlot = Widget Function(
  AccountsComputer computer,
  EngineAccounts engine,
);

/// Moves an account one place. Null: it can't go there.
typedef AccountMoves = ({VoidCallback? up, VoidCallback? down});

const AccountMoves kNoMoves = (up: null, down: null);

/// `Move all agents here` of an account (#5820). [run] null: it is at its limit, which [detail] says with its reset.
typedef MoveAllRow = ({VoidCallback? run, String? detail});

/// The ⋯ of one account. [onUse] has new agents start on it; null: they do already, or it can't be used. [moveAll]: its
/// `Move all agents here`. [onPause] pauses or resumes it; null: it has no key. Null: there is nothing to do with it.
typedef AccountMenuSlot = Widget? Function(
  AccountsComputer computer,
  EngineAccount account,
  AccountMoves moves,
  VoidCallback? onUse,
  MoveAllRow? moveAll,
  VoidCallback? onPause,
);

/// Signs in to [account] on [computer]. Answers the error to show under the rows, or null.
typedef AccountSignInSlot = Future<String?> Function(
  AccountsComputer computer,
  AccountEngine engine,
  AccountToSignIn account,
);

/// What else the screen offers. Nothing is drawn for one that is not given.
typedef AccountSlots = ({
  AddAccountSlot? addAccount,
  AccountMenuSlot? menu,
  AccountSignInSlot? onSignIn,
  bool adding,
});

/// One computer's accounts, by engine, or why they can't be shown. Nothing for one whose Harness has no accounts.
class ComputerAccounts extends StatelessWidget {
  const ComputerAccounts({
    super.key,
    required this.accounts,
    required this.computer,
    required this.now,
    required this.slots,
  });

  final AccountsController accounts;
  final AccountsComputer computer;
  final DateTime now;
  final AccountSlots slots;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final status = accounts.statusOf(computer.id);
    final engines = accounts.of(computer.id);
    final quiet = AppType.body(color: AppPalette.textSecondary);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (status == AccountsStatus.away)
          Padding(
            padding: const EdgeInsets.only(bottom: AppDesktop.groupGap),
            child: Text(computerOfflineLine(computer.name), style: quiet),
          ),
        if (status == AccountsStatus.reading)
          const SkeletonBlock(child: SkeletonListTile()),
        if (status == AccountsStatus.failed)
          Padding(
            padding: const EdgeInsets.only(bottom: AppDesktop.groupGap),
            child: Wrap(
              spacing: AppDesktop.controlGap,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                Text(unreadLine(computer.name), style: quiet),
                TextButton(
                  onPressed: () => unawaited(accounts.refresh(computer.id)),
                  child: const Text(kTryAgain),
                ),
              ],
            ),
          ),
        for (final engine in engines)
          _Engine(
            key: ValueKey('accounts:${computer.id}:${engine.engine.name}'),
            accounts: accounts,
            computer: computer,
            engine: engine,
            now: now,
            slots: slots,
          ),
      ],
    );
  }
}

class _Engine extends StatefulWidget {
  const _Engine({
    super.key,
    required this.accounts,
    required this.computer,
    required this.engine,
    required this.now,
    required this.slots,
  });

  final AccountsController accounts;
  final AccountsComputer computer;
  final EngineAccounts engine;
  final DateTime now;
  final AccountSlots slots;

  @override
  State<_Engine> createState() => _EngineState();
}

class _EngineState extends State<_Engine> {
  final _search = TextEditingController();

  /// Each added row's box, to find the list a drag runs in.
  final _boxes = <String, GlobalKey>{};
  List<String> _ids = const [];

  /// Why the last change was not kept.
  String? _error;

  AccountEngine get _engine => widget.engine.engine;

  List<String> _idsNow() => [
    for (final engine in widget.accounts.of(widget.computer.id))
      if (engine.engine == _engine)
        for (final account in engine.accounts)
          if (!account.isDefault) account.id,
  ];

  @override
  void initState() {
    super.initState();
    _ids = _idsNow();
    widget.accounts.addListener(_listChanged);
  }

  @override
  void dispose() {
    widget.accounts.removeListener(_listChanged);
    _search.dispose();
    super.dispose();
  }

  /// A drag holds the places it started with, so a list that changes meanwhile ends it: else the wrong row drops.
  void _listChanged() {
    final ids = _idsNow();
    if (listEquals(ids, _ids)) return;
    _ids = ids;
    _boxes.removeWhere((id, _) => !ids.contains(id));
    for (final box in _boxes.values) {
      final row = box.currentContext;
      // The dragged row is drawn above the list, where no list is found.
      final list = row == null ? null : SliverReorderableList.maybeOf(row);
      if (list != null) {
        list.cancelReorder();
        return;
      }
    }
  }

  Future<void> _change(Future<String?> change) async {
    final error = await change;
    if (mounted) setState(() => _error = error);
  }

  /// Use, asking first whether the agents running on other accounts go too (#5820). With none, or a Harness too old to
  /// say, it asks nothing.
  Future<void> _use(EngineAccount account) async {
    final count = widget.engine.toMove(account).length;
    final way = count == 0
        ? MoveWay.newOnly
        : await askUse(
            context,
            widget.accounts,
            widget.computer.name,
            account,
            count,
          );
    if (way == null || !mounted) return;
    final accounts = widget.accounts, id = widget.computer.id;
    await _change(() async {
      final error = await accounts.use(id, account);
      if (error != null || way == MoveWay.newOnly) return error;
      return accounts.move(id, account);
    }());
  }

  Future<void> _moveAll(EngineAccount account, List<String> ids) async {
    final accounts = widget.accounts, id = widget.computer.id;
    final way = await askMoveAll(
      context,
      widget.computer,
      account,
      count: ids.length,
      working: accounts.workingOf(id, ids),
    );
    if (way == null || !mounted) return;
    await _change(accounts.move(id, account, now: way == MoveWay.now));
  }

  void _signIn(AccountToSignIn account) => unawaited(
    _change(widget.slots.onSignIn!(widget.computer, _engine, account)),
  );

  void _move(int from, int to) {
    final ids = [..._ids];
    ids.insert(to, ids.removeAt(from));
    unawaited(_change(widget.accounts.order(widget.computer.id, _engine, ids)));
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final engine = widget.engine, slots = widget.slots;
    final computer = widget.computer;
    final defaults = engine.accounts.where((each) => each.isDefault);
    final added = engine.accounts.where((each) => !each.isDefault).toList();
    // With no account added there is no field to clear.
    final query = added.isEmpty ? '' : _search.text.trim().toLowerCase();
    bool matches(List<String?> words) =>
        words.nonNulls.any((word) => word.toLowerCase().contains(query));
    final found = [
      for (final account in added)
        if (matches([accountTitle(account), identityLine(account)])) account,
    ];
    final elsewhere = [
      for (final account in engine.notHere)
        if (matches([elsewhereTitle(account)])) account,
    ];
    return Padding(
      padding: const EdgeInsets.only(bottom: AppDesktop.groupGap),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: AppDesktop.controlGap,
            runSpacing: AppDesktop.controlGap,
            children: [
              Wrap(
                spacing: AppDesktop.groupGap,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  SectionHeading(
                    _engine.label,
                    subtitle: computer.here ? null : computer.name,
                  ),
                  if (engine.left > 0)
                    Semantics(
                      liveRegion: true,
                      child: Text(
                        movingAgents(engine.left),
                        style: AppType.body(
                          color: AppPalette.textSecondary,
                          fontFeatures: AppFont.tabularFigures,
                        ),
                      ),
                    ),
                ],
              ),
              ?slots.addAccount?.call(computer, engine),
            ],
          ),
          const SizedBox(height: AppDesktop.controlGap),
          for (final account in defaults) _row(account),
          if (added.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(
                left: 24,
                bottom: AppDesktop.controlGap,
              ),
              child: Row(
                children: [
                  Text(
                    accountsCount(added.length),
                    style: AppType.body(
                      color: AppPalette.textSecondary,
                      fontFeatures: AppFont.tabularFigures,
                    ),
                  ),
                  const SizedBox(width: AppDesktop.groupGap),
                  Flexible(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 260),
                      child: TextField(
                        key: ValueKey('accounts-search:${_engine.name}'),
                        controller: _search,
                        onChanged: (_) => setState(() {}),
                        decoration: const InputDecoration(
                          hintText: kSearchAccounts,
                          prefixIcon: Icon(
                            AppIcons.search,
                            size: AppIcons.inlineSize,
                          ),
                          isDense: true,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          if (query.isEmpty)
            ReorderableListView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              buildDefaultDragHandles: false,
              itemCount: added.length,
              onReorderItem: _move,
              itemBuilder: (context, index) => KeyedSubtree(
                key: ValueKey(added[index].id),
                child: _row(
                  added[index],
                  box: _boxes.putIfAbsent(added[index].id, GlobalKey.new),
                  // One alone has nowhere to go.
                  handle: added.length < 2 ? null : _Handle(index),
                  moves: (
                    up: index == 0 ? null : () => _move(index, index - 1),
                    down: index == added.length - 1
                        ? null
                        : () => _move(index, index + 1),
                  ),
                ),
              ),
            )
          else ...[
            for (final account in found) _row(account),
            if (found.isEmpty && elsewhere.isEmpty)
              Padding(
                padding: const EdgeInsets.only(left: 24),
                child: Text(
                  kNoAccountsMatch,
                  style: AppType.body(color: AppPalette.textFaint),
                ),
              ),
          ],
          for (final account in elsewhere)
            AccountElsewhereRow(
              key: ValueKey('account-elsewhere:${account.key}'),
              account: account,
              computer: computer.name,
              adding: slots.adding,
              onSignIn: slots.onSignIn == null
                  ? null
                  : () => _signIn(AccountNotHere(account)),
            ),
          // What its last removal left in that account's folder (#5895).
          if (widget.accounts.staysNote(widget.computer.id, _engine)
              case final stays?)
            Semantics(
              liveRegion: true,
              child: Text(
                stays,
                style: AppType.body(color: AppPalette.textSecondary),
              ),
            ),
          if (_error case final error?)
            Semantics(
              liveRegion: true,
              child: Text(
                error,
                style: AppType.body(color: Theme.of(context).colorScheme.error),
              ),
            ),
        ],
      ),
    );
  }

  /// [moves]: none for a row whose place here is not its place in the list.
  Widget _row(
    EngineAccount account, {
    GlobalKey? box,
    Widget? handle,
    AccountMoves moves = kNoMoves,
  }) {
    final slots = widget.slots, computer = widget.computer;
    final (:same, :once) = _sameAs(account);
    final toMove = widget.engine.toMove(account);
    final usage = widget.accounts.usageOf(account);
    final limited = limitedUntil(account, usage, widget.now);
    final moving = widget.engine.moving;
    return KeyedSubtree(
      key: box,
      child: AccountRow(
        key: ValueKey('account:${account.id}'),
        account: account,
        usage: usage,
        now: widget.now,
        onRefresh: () => widget.accounts.refresh(computer.id, id: account.id),
        handle: handle,
        sameAs: same,
        onDismiss: once
            ? () => unawaited(
                _change(widget.accounts.dismiss(computer.id, _engine)),
              )
            : null,
        // The computer signs in to an added account alone.
        onSignIn: slots.onSignIn == null || account.isDefault
            ? null
            : () => _signIn(AccountHere(account)),
        adding: slots.adding,
        menu: slots.menu?.call(
          computer,
          account,
          moves,
          account.inUse || !account.canUse
              ? null
              : () => unawaited(_use(account)),
          toMove.isEmpty || !account.canUse
              ? null
              : (
                  // Its reset is said while it is Limited; only a recorded stop dims it.
                  run: stoppedThere(account, widget.now)
                      ? null
                      : () => unawaited(_moveAll(account, toMove)),
                  detail: limited == null
                      ? null
                      : withReset('Limited', limited, widget.now),
                ),
          account.key == null
              ? null
              : () => unawaited(
                  _change(
                    widget.accounts.pause(
                      computer.id,
                      account,
                      !account.paused,
                    ),
                  ),
                ),
        ),
        below: moving == null || moving.to != account.id
            ? null
            : MoveProgress(
                moving: moving,
                to: accountName(account),
                engine: widget.engine,
                nameOf: (agentId) =>
                    widget.accounts.agentNameOf(computer.id, agentId),
                onStop: () => unawaited(
                  _change(widget.accounts.stopMoving(computer.id, _engine)),
                ),
              ),
      ),
    );
  }

  /// The account that [account] is too, for its line. The first one added that is System default's has it [once]: the
  /// person dismisses it for good, and the computer then leaves it out of `sameAsDefault`.
  ({EngineAccount? same, bool once}) _sameAs(EngineAccount account) {
    final all = widget.engine.accounts;
    final same = all.where((each) => each.id == account.sameAs).firstOrNull;
    if (same == null) return (same: null, once: false);
    final first = all.where((each) => each.sameAs == same.id).first;
    if (!same.isDefault || first.id != account.id) {
      return (same: same, once: false);
    }
    return widget.engine.sameAsDefault == account.id
        ? (same: same, once: true)
        : (same: null, once: false);
  }
}

class _Handle extends StatelessWidget {
  const _Handle(this.index);

  final int index;

  @override
  Widget build(BuildContext context) => ReorderableDragStartListener(
    index: index,
    child: MouseRegion(
      cursor: SystemMouseCursors.grab,
      child: Align(
        alignment: Alignment.centerLeft,
        child: Icon(
          AppIcons.gripVertical,
          size: AppIcons.inlineSize,
          color: AppPalette.textFaint,
        ),
      ),
    ),
  );
}
