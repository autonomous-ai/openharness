/// An agent's accounts, from its page's menu (#5897): a tap on another moves it there, as the Desktop's `Switch this pane`
/// does. Its page's account card then says the rest: when its turn ends, `Now` and `Cancel`.
library;

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../accounts/account_lines.dart';
import '../accounts/accounts_models.dart';
import '../accounts/agent_account_line.dart';
import '../state/app_state.dart';
import 'accounts_page.dart';
import 'phone_sheet.dart';
import 'phone_navigation.dart';

/// The person's own agent [agentId] of [engine] at [machineId]: its computer's accounts of that engine, the one it is on,
/// and the door to Settings ▸ Accounts. Those it can't go on with are listed dimmed, with why. [line]: its menu's, which
/// knows already which account it runs on, so nothing is asked again and every row can be tapped at once; closed with the
/// sheet.
Future<void> showAgentAccounts(
  BuildContext context, {
  required AppNotifier notifier,
  required String machineId,
  required String agentId,
  required AccountEngine engine,
  required AgentAccountLine line,
}) async {
  final computer =
      notifier.stateOf(machineId)?.machine.displayName ?? 'that computer';
  await showPhoneSheet(
    context,
    title: 'Account',
    place: '${engine.label} · $computer',
    rebuildOn: line,
    rows: () {
      final now = DateTime.now();
      final from = line.accounts.where(line.isOn).firstOrNull;
      return (
        actions: [
          for (final account in line.accounts)
            PhoneSheetAction(
              id: account.id,
              icon: LucideIcons.userRound300,
              label: accountTitle(account),
              value: line.isOn(account)
                  ? kInUse
                  : usageLine(account, notifier.accounts.usageOf(account), now),
              enabled: line.takes(account, now),
              onTap: () => _switch(
                context,
                notifier,
                machineId,
                agentId,
                to: account,
                from: from,
                computer: computer,
              ),
            ),
        ],
        sections: [
          PhoneSheetSection(
            actions: [
              PhoneSheetAction(
                icon: LucideIcons.userRound300,
                label: kAllAccounts,
                chevron: true,
                onTap: () => Navigator.of(context).push(
                  phoneRoute(
                    (_) => AccountsPage(
                      notifier: notifier,
                      opensOn: (machineId: machineId, accountId: from?.id),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ],
      );
    },
  );
  line.close();
}

/// Asks [agentId]'s computer to move it to [to], and says why it didn't. Where its background commands would stop, the
/// person is asked first: `Switch anyway` lets them, as the Desktop's second press does.
Future<void> _switch(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
  String agentId, {
  required EngineAccount to,
  required EngineAccount? from,
  required String computer,
  int mayEnd = 0,
}) async {
  final (:refused, :error) = await notifier.accounts.switchAgent(
    machineId,
    agentId,
    to: to,
    mayEnd: mayEnd,
  );
  if (!context.mounted) return;
  final why = refused?.why;
  final line = why == null
      ? error
      : switchWhyLine(
          why,
          engine: to.engine,
          computer: computer,
          from: from == null ? null : accountName(from),
          to: accountName(to),
          reset: switch (refused!.resetsAt) {
            final at? => resetTime(
              at,
              DateTime.now(),
              h24: MediaQuery.alwaysUse24HourFormatOf(context),
            ),
            null => null,
          },
          commands: refused.commands,
        );
  if (line == null) return;
  if (why == SwitchWhy.commands && refused!.mayEnd > 0) {
    final goes = await confirmPhoneAction(
      context,
      title: switchToLabel(accountName(to)),
      message: '$line.',
      confirmLabel: kSwitchAnyway,
      icon: LucideIcons.userRound300,
    );
    if (!goes || !context.mounted) return;
    return _switch(
      context,
      notifier,
      machineId,
      agentId,
      to: to,
      from: from,
      computer: computer,
      mayEnd: refused.mayEnd,
    );
  }
  ScaffoldMessenger.maybeOf(context)
      ?.showSnackBar(SnackBar(content: Text(line)));
}
