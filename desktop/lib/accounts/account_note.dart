/// The line under a pane's header about its agent's account: a limit with what can be done, a switch under way, or how one
/// ended (docs/plans/2026-12-18-account-switch-plan.md, task 4.6). [PaneNote] draws it.
library;

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';

import '../core/models.dart';
import '../shared/theme/app_icons.dart';
import '../state/app_state.dart';
import '../widgets/pane_note.dart';
import 'account_lines.dart';
import 'accounts_models.dart';

class AccountNote extends StatelessWidget {
  const AccountNote({
    super.key,
    required this.notifier,
    required this.machine,
    required this.agent,
    required this.onResized,
  });

  final AppNotifier notifier;
  final MachineState machine;
  final Agent agent;

  /// It takes another height, by what it has to say now.
  final VoidCallback onResized;

  @override
  Widget build(BuildContext context) =>
      NotificationListener<SizeChangedLayoutNotification>(
        onNotification: (_) {
          onResized();
          return true;
        },
        child: SizeChangedLayoutNotifier(
          child: machine.isOwnComputer
              ? ListenableBuilder(
                  listenable: notifier.accounts,
                  builder: (context, _) => _ownersLine(context),
                )
              // Whose accounts those are is the owner's to know.
              : agent.accountState?.show == AgentAccountShow.moved
              ? const PaneNote(
                  icon: AppIcons.arrowRightLeft,
                  text: kSwitchedAccounts,
                )
              : const SizedBox.shrink(),
        ),
      );

  Widget _ownersLine(BuildContext context) {
    final choice = notifier.accounts.choice(
      machine.machine.machineId,
      agent.id,
    );
    if (choice == null) return const SizedBox.shrink();
    final line =
        choice.error ??
        agentAccountLine(
          choice.state,
          engine: choice.engine,
          computer: machine.machine.displayName,
          from: choice.from,
          to: choice.to,
          now: clock.now(),
          h24: MediaQuery.alwaysUse24HourFormatOf(context),
        );
    if (line == null) return const SizedBox.shrink();
    return PaneNote(
      icon: switch (choice.state.show) {
        AgentAccountShow.waiting ||
        AgentAccountShow.moving ||
        AgentAccountShow.moved => AppIcons.arrowRightLeft,
        _ => AppIcons.triangleAlert,
      },
      text: line,
      wraps: true,
      actions: [
        for (final (label, act) in _actions(choice))
          // By what it says: a press is never finished by another that took its place meanwhile.
          PaneNoteAction(
            key: ValueKey(label),
            label: label,
            onPressed: choice.busy ? null : act,
          ),
      ],
    );
  }

  List<(String, VoidCallback)> _actions(AccountChoice choice) {
    final AccountChoice(:state, :machineId, :agentId) = choice;
    (String, VoidCallback) tap(String label, SwitchTap tap) =>
        (label, () => notifier.accounts.answer(choice, tap));
    final leave = tap(
      state.stop == null || state.why == SwitchWhy.unsure ? kDismiss : kWait,
      state.stop == null ? SwitchTap.cancel : SwitchTap.wait,
    );
    final openAccounts = notifier.openAccounts;
    final go = !choice.engine.switchesAgents || state.isAlone
        ? null
        : !choice.signsIn
        // Not before it can say where to.
        ? (choice.isNaming ? null : tap(switchToLabel(choice.to), SwitchTap.go))
        : openAccounts == null
        ? null
        : (
            kSignIn,
            () => openAccounts(
              machineId,
              signInTo: notifier.accounts.signInOffered(choice),
            ),
          );
    final openAgentPicker = notifier.openAgentPicker;
    return switch (state.show) {
      AgentAccountShow.choice => [?go, leave],
      AgentAccountShow.none => [
        leave,
        if (choice.codex && openAgentPicker != null)
          (kUseCodex, () => openAgentPicker(machineId, agentId)),
      ],
      AgentAccountShow.waiting => [tap(kCancelSwitch, SwitchTap.cancel)],
      AgentAccountShow.moving || AgentAccountShow.moved => const [],
      AgentAccountShow.refused => switch (state.why) {
        SwitchWhy.labRefused => [tap(goBackLabel(choice.from), SwitchTap.back)],
        SwitchWhy.noRoom || SwitchWhy.unsure => [leave],
        _ => [?go, leave],
      },
    };
  }
}
