/// Settings ▸ Agents ▸ Accounts: the Claude Code and Codex accounts of the person's computers, what is used of each, and
/// the order agents take them in.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../../../accounts/account_lines.dart';
import '../../../accounts/accounts_controller.dart';
import '../../../shared/theme/app_theme.dart';
import '../../../shared/widgets/section_scaffold.dart';
import '../../../state/app_state.dart';
import '../../../widgets/pane_list.dart';
import 'computer_accounts.dart';
import 'other_machines.dart';
import 'switch_toggle.dart';

export 'computer_accounts.dart'
    show
        AccountMenuSlot,
        AccountMoves,
        AccountSignInSlot,
        AddAccountSlot,
        MoveAllRow;

class AccountsSection extends StatefulWidget {
  const AccountsSection({
    super.key,
    required this.notifier,
    this.addAccount,
    this.menu,
    this.onSignIn,
    this.adding = false,
    this.clock,
    this.opensOn,
  });

  final AppNotifier notifier;

  /// Beside each engine's name.
  final AddAccountSlot? addAccount;

  /// At the end of each account's row.
  final AccountMenuSlot? menu;

  /// What `Sign in` does, on a row that is signed out or on another computer only.
  final AccountSignInSlot? onSignIn;

  /// An account is being added: no sign-in starts meanwhile.
  final bool adding;

  /// What the resets are counted by; [paneListClock] unless a test gives one.
  final MinuteClock? clock;

  /// The computer whose part it opens on, by its id. Null, or this one's: its top.
  final String? opensOn;

  @override
  State<AccountsSection> createState() => _AccountsSectionState();
}

class _AccountsSectionState extends State<AccountsSection> {
  late final AccountsController _accounts = widget.notifier.accounts;
  late final MinuteClock _clock = widget.clock ?? paneListClock;
  late List<AccountsComputer> _computers = _accounts.computers;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    widget.notifier.addListener(_appChanged);
    _accounts.pageOpened();
    _lifecycle = AppLifecycleListener(
      onResume: () => unawaited(_accounts.refreshAll()),
    );
    unawaited(_accounts.refreshAll());
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _accounts.pageClosed();
    widget.notifier.removeListener(_appChanged);
    super.dispose();
  }

  /// The app says every event of every agent: only a computer that came, went or was renamed is drawn.
  void _appChanged() {
    final computers = _accounts.computers;
    if (listEquals(computers, _computers)) return;
    setState(() => _computers = computers);
  }

  @override
  Widget build(BuildContext context) => SectionScaffold(
    title: 'Accounts',
    child: ListenableBuilder(
      listenable: Listenable.merge([_accounts, _clock]),
      builder: (context, _) {
        final now = _clock.now();
        final slots = (
          addAccount: widget.addAccount,
          menu: widget.menu,
          onSignIn: widget.onSignIn,
          adding: widget.adding,
        );
        final here = _computers.where((each) => each.here);
        final others = [
          for (final each in _computers)
            if (!each.here &&
                _accounts.statusOf(each.id) != AccountsStatus.unsupported)
              each,
        ];
        // Every part is laid out, so that the one it opens on can be brought into view.
        return SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SwitchAccountsToggle(store: widget.notifier.experimentalFeatures),
              for (final computer in here) ...[
                if (_accounts.statusOf(computer.id) !=
                    AccountsStatus.unsupported)
                  Padding(
                    padding: const EdgeInsets.only(
                      bottom: AppDesktop.controlGap,
                    ),
                    child: Text(
                      kThisMachine,
                      style: AppType.caption(color: AppPalette.textSecondary),
                    ),
                  ),
                ComputerAccounts(
                  key: ValueKey('accounts-of:${computer.id}'),
                  accounts: _accounts,
                  computer: computer,
                  now: now,
                  slots: slots,
                ),
              ],
              if (others.isNotEmpty)
                OtherMachines(
                  accounts: _accounts,
                  computers: others,
                  now: now,
                  slots: slots,
                  startsOpen: here.isEmpty,
                  opensOn: widget.opensOn,
                ),
            ],
          ),
        );
      },
    ),
  );
}
