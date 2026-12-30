/// The line under a pane's header about its agent's account: a limit with what can be done, a switch under way, or how one
/// ended (docs/plans/2026-12-18-account-switch-plan.md, task 4.6). [PaneNote] draws it.
library;

import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';

import '../core/models.dart';
import '../shared/theme/app_icons.dart';
import '../state/app_state.dart';
import '../widgets/pane_note.dart';
import 'account_lines.dart';
import 'accounts_models.dart';

class AccountNote extends StatefulWidget {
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
  State<AccountNote> createState() => _AccountNoteState();
}

class _AccountNoteState extends State<AccountNote> {
  AppNotifier get notifier => widget.notifier;
  MachineState get machine => widget.machine;
  Agent get agent => widget.agent;

  /// What the line said as the pointer went down on it: the account it names, how many background commands end, and the rows
  /// of the menu `Wait` waits at. Each can be another by the release, and be on the line.
  ({String? to, int mayEnd, List<String>? menu})? _pressed;

  final _nowLine = GlobalKey();

  /// Scrolls Now's line whole into view. Whether an edge of the pane area hid some of it: that press only shows it (#6398).
  bool _revealsNowLine() {
    final line = _nowLine.currentContext!;
    final box = line.findRenderObject()! as RenderBox;
    final before = box.localToGlobal(Offset.zero);
    for (final edge in const [
      ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
      ScrollPositionAlignmentPolicy.keepVisibleAtStart,
    ]) {
      Scrollable.ensureVisible(line, alignmentPolicy: edge);
    }
    return box.localToGlobal(Offset.zero) != before;
  }

  /// The rows of Claude Code's own menu at its limit, while that is open in the pane.
  List<String>? _menuOf(AccountChoice choice) =>
      choice.engine == AccountEngine.claude
      ? machine.blockedAgents[agent.id]?.limitMenu
      : null;

  @override
  Widget build(BuildContext context) =>
      NotificationListener<SizeChangedLayoutNotification>(
        onNotification: (_) {
          widget.onResized();
          return true;
        },
        child: SizeChangedLayoutNotifier(
          child: machine.isOwnComputer
              ? ListenableBuilder(
                  listenable: notifier.accounts,
                  builder: (context, _) => _ownersLine(context),
                )
              // Whose accounts those are is the owner's to know (#5852).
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
          switches: choice.switches,
          computer: machine.machine.displayName,
          from: choice.from,
          to: choice.to,
          now: clock.now(),
          h24: MediaQuery.alwaysUse24HourFormatOf(context),
          asks: machine.blockedAgents.containsKey(agent.id),
        );
    if (line == null) return const SizedBox.shrink();
    final actions = _actions(choice);
    final note = PaneNote(
      icon: switch (choice.state.show) {
        AgentAccountShow.waiting ||
        AgentAccountShow.moving ||
        AgentAccountShow.moved => AppIcons.arrowRightLeft,
        _ => AppIcons.triangleAlert,
      },
      text: line,
      wraps: true,
      // Wherever Now can be pressed: it says what the press costs.
      actionsLine: actions.any((each) => each.$1 == kNow) ? nowLine() : null,
      actionsLineKey: _nowLine,
      actions: [
        for (final (label, act) in actions)
          // By what it says and at which limit: a press is never finished by another that took its place meanwhile. The two
          // that leave the limit are one, which does what it said at the press.
          PaneNoteAction(
            key: ValueKey((
              label == kWait ? kNotNow : label,
              choice.state.stop,
            )),
            label: label,
            onPressed: choice.busy ? null : act,
          ),
      ],
    );
    return Listener(
      onPointerDown: (_) => _pressed = (
        to: choice.state.to,
        mayEnd: choice.state.mayEnd,
        menu: _menuOf(choice),
      ),
      // After the tap itself, which this event also makes.
      onPointerUp: (_) => scheduleMicrotask(() => _pressed = null),
      onPointerCancel: (_) => _pressed = null,
      child: note,
    );
  }

  List<(String, VoidCallback)> _actions(AccountChoice choice) {
    final AccountChoice(:state, :machineId, :agentId) = choice;
    (String, VoidCallback) tap(String label, SwitchTap tap) => (
      label,
      () => notifier.accounts.answer(
        choice,
        tap,
        to: _pressed?.to,
        mayEnd: _pressed?.mayEnd,
      ),
    );
    final leave = state.stop == null
        ? tap(kNotNow, SwitchTap.cancel)
        : state.why == SwitchWhy.unsure
        ? tap(kNotNow, SwitchTap.dismiss)
        : (
            _menuOf(choice) == null ? kNotNow : kWait,
            () {
              final pressed = _pressed;
              final menu = pressed == null ? _menuOf(choice) : pressed.menu;
              notifier.accounts.answer(
                choice,
                menu == null ? SwitchTap.dismiss : SwitchTap.wait,
                menu: menu,
              );
            },
          );
    final openAccounts = notifier.openAccounts;
    // None without where to, which a sign-in on another computer says by its name alone.
    final go = !choice.switches || state.to == null && !choice.signsIn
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
        if (choice.codex && openAgentPicker != null)
          (kUseCodex, () => openAgentPicker(machineId, agentId)),
        leave,
      ],
      AgentAccountShow.waiting => [
        if (choice.switches)
          (
            kNow,
            () => _revealsNowLine() ? null : tap(kNow, SwitchTap.now).$2(),
          ),
        tap(kCancelSwitch, SwitchTap.cancel),
      ],
      // What a Now left behind: it is only to be read.
      AgentAccountShow.moved when state.why == null => [
        tap(kDismiss, SwitchTap.dismissLeft),
      ],
      AgentAccountShow.moving || AgentAccountShow.moved => const [],
      AgentAccountShow.refused => switch (state.why) {
        // Back where it was already, it has nothing to go back to (#5900).
        SwitchWhy.labRefused when state.back => [leave],
        SwitchWhy.labRefused => [tap(goBackLabel(choice.from), SwitchTap.back)],
        // Each would only be refused again, or isn't known to be one.
        SwitchWhy.noRoom ||
        SwitchWhy.otherCopy ||
        SwitchWhy.historyApart ||
        SwitchWhy.paused ||
        SwitchWhy.homeUnknown ||
        SwitchWhy.unsure => [leave],
        _ => [?go, leave],
      },
    };
  }
}
