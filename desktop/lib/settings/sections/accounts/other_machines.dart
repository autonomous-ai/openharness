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
  });

  final AccountsController accounts;
  final List<AccountsComputer> computers;
  final DateTime now;
  final AccountSlots slots;
  final bool startsOpen;

  @override
  State<OtherMachines> createState() => _OtherMachinesState();
}

class _OtherMachinesState extends State<OtherMachines> {
  late bool _open = widget.startsOpen;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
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
            ComputerAccounts(
              key: ValueKey('accounts-of:${computer.id}'),
              accounts: widget.accounts,
              computer: computer,
              now: widget.now,
              slots: widget.slots,
            ),
        ],
      ],
    );
  }
}
