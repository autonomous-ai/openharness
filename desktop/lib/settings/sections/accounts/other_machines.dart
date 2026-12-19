import 'dart:async';

import 'package:flutter/material.dart';

import '../../../accounts/account_lines.dart';
import '../../../accounts/accounts_controller.dart';
import '../../../shared/theme/app_icons.dart';
import '../../../shared/theme/app_theme.dart';
import '../../../widgets/desktop_chrome.dart';
import 'computer_accounts.dart';

/// The accounts of the person's other computers, folded under their names, with the same rows as this one's.
class OtherMachines extends StatefulWidget {
  const OtherMachines({
    super.key,
    required this.accounts,
    required this.computers,
    required this.now,
    required this.slots,
    required this.startsOpen,
    this.opensOn,
  });

  final AccountsController accounts;
  final List<AccountsComputer> computers;
  final DateTime now;
  final AccountSlots slots;
  final bool startsOpen;

  /// Unfolded and brought into view, when it is among [computers].
  final String? opensOn;

  @override
  State<OtherMachines> createState() => _OtherMachinesState();
}

class _OtherMachinesState extends State<OtherMachines> {
  bool _opensOn(AccountsComputer computer) => computer.id == widget.opensOn;

  late bool _open = widget.startsOpen || widget.computers.any(_opensOn);

  /// Until every list is read, what is over it grows and it is brought into view again.
  late bool _follows = widget.computers.any(_opensOn);
  final _part = GlobalKey();

  /// Where it was last scrolled to: anywhere else, the person has scrolled since.
  double? _at;

  void _follow() => WidgetsBinding.instance.addPostFrameCallback((_) {
    final part = _part.currentContext;
    if (!_follows || part == null) return;
    final position = Scrollable.of(context).position;
    if (_at != null && position.pixels != _at) {
      _follows = false;
      return;
    }
    unawaited(position.ensureVisible(part.findRenderObject()!));
    _at = position.pixels;
    _follows = widget.accounts.computers.any(
      (each) => widget.accounts.statusOf(each.id) == AccountsStatus.reading,
    );
  });

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    if (_follows) _follow();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: AppDesktop.controlGap,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            DesktopPill(
              key: const ValueKey('accounts-other-machines'),
              label: kOtherMachines,
              icon: _open ? AppIcons.chevronDown : AppIcons.chevronRight,
              compact: true,
              quiet: true,
              onPressed: () => setState(() => _open = !_open),
            ),
            Text(
              widget.computers.map((each) => each.name).join(' · '),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppType.body(color: AppPalette.textSecondary),
            ),
          ],
        ),
        if (_open) ...[
          const SizedBox(height: AppDesktop.groupGap),
          for (final computer in widget.computers)
            KeyedSubtree(
              key: _opensOn(computer) ? _part : null,
              child: ComputerAccounts(
                key: ValueKey('accounts-of:${computer.id}'),
                accounts: widget.accounts,
                computer: computer,
                now: widget.now,
                slots: widget.slots,
              ),
            ),
        ],
      ],
    );
  }
}
