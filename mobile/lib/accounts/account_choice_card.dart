/// What an agent's page says of its account, over the mic or the input: a limit with what can be done, a switch under way,
/// or how one ended (docs/plans/2026-12-18-account-switch-plan.md, task 4.10).
library;

import 'dart:async';

import 'package:flutter/material.dart';

import '../core/models.dart';
import '../phone/accounts_page.dart';
import '../phone/phone_navigation.dart';
import '../phone/terminal_title.dart' show TerminalTitle;
import '../phone/tty.dart';
import '../phone/tty_controls.dart';
import '../state/app_state.dart';
import 'account_lines.dart';
import 'accounts_models.dart';
import 'now_line.dart';

class AccountChoiceCard extends StatefulWidget {
  const AccountChoiceCard({
    super.key,
    required this.notifier,
    required this.machineId,
    required this.agentId,
    required this.onUseCodex,
  });

  final AppNotifier notifier;
  final String machineId, agentId;

  /// Moves the conversation to Codex: the page's own Change agent.
  final void Function(Agent agent) onUseCodex;

  static const _buttonHeight = 44.0;

  @override
  State<AccountChoiceCard> createState() => _AccountChoiceCardState();
}

class _AccountChoiceCardState extends State<AccountChoiceCard> {
  AppNotifier get notifier => widget.notifier;

  /// What the card said as the finger went down on it: the account it names, how many background commands end, and the rows
  /// of the menu `Wait` waits at. Each can be another by the release, and be on the card.
  ({String? to, int mayEnd, List<String>? menu})? _pressed;

  @override
  Widget build(BuildContext context) =>
      ListenableBuilder(listenable: notifier, builder: (context, _) => _card());

  Widget _card() {
    final machine = notifier.stateOf(widget.machineId);
    final agent = machine?.agents
        .where((each) => each.id == widget.agentId)
        .firstOrNull;
    final line = agent == null
        ? null
        : notifier.accountLine(
            widget.machineId,
            agent,
            h24: MediaQuery.alwaysUse24HourFormatOf(context),
          );
    if (line == null) return const SizedBox.shrink();
    final choice = machine!.machine.isOwn
        ? notifier.accounts.choice(widget.machineId, widget.agentId)
        : null;
    // The rows of Claude Code's own menu at its limit, while that is open in the pane.
    final menu = choice?.engine == AccountEngine.claude
        ? machine.blockedAgents[widget.agentId]?.limitMenu
        : null;
    final tty = Tty.of(context);
    final actions = choice == null
        ? const <_Action>[]
        : _actions(choice, agent!, menu);
    final buttons = actions.isEmpty
        ? null
        : Wrap(
            alignment: WrapAlignment.center,
            spacing: 8,
            children: [
              for (final action in actions)
                _Button(
                  // By what it says and at which limit: a press is never finished by another that took its place
                  // meanwhile. The two that leave the limit are one, which does what it said at the press.
                  key: ValueKey((
                    action.label == kWait ? kNotNow : action.label,
                    choice!.state.stop,
                  )),
                  label: action.label,
                  isMain: action.isMain,
                  onTap: choice.busy ? null : action.act,
                ),
            ],
          );
    final offersNow = actions.any((each) => each.label == kNow);
    return Listener(
      onPointerDown: (_) => _pressed = choice == null
          ? null
          : (to: choice.state.to, mayEnd: choice.state.mayEnd, menu: menu),
      // After the tap itself, which this event also makes.
      onPointerUp: (_) => scheduleMicrotask(() => _pressed = null),
      onPointerCancel: (_) => _pressed = null,
      child: ColoredBox(
        key: const ValueKey('account-choice'),
        color: TerminalTitle.groundOf(context, tty),
        child: ConstrainedBox(
          // At the largest text on the smallest phone it scrolls, rather than take the page.
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(context).height * 0.35,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Flexible(
                child: SingleChildScrollView(
                  padding: EdgeInsets.fromLTRB(
                    Tty.origin,
                    8,
                    Tty.origin,
                    offersNow ? 0 : 6,
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Semantics(
                        liveRegion: true,
                        child: Text(
                          line,
                          textAlign: TextAlign.center,
                          style: tty.style(
                            size: TtySize.meta,
                            color: choice?.state.asks ?? false
                                ? tty.yellow
                                : tty.text,
                          ),
                        ),
                      ),
                      if (!offersNow) ?buttons,
                    ],
                  ),
                ),
              ),
              // Wherever Now can be pressed: it says what the press costs. Neither scrolls, so the one is never there
              // without the other (#6398).
              if (offersNow)
                Padding(
                  padding: const EdgeInsets.fromLTRB(
                    Tty.origin,
                    0,
                    Tty.origin,
                    6,
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      ?buttons,
                      NowLine(
                        alignment: WrapAlignment.center,
                        style: tty.style(size: TtySize.meta, color: tty.faint),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  /// Its computer's accounts, where the person signs in. The sign-in begins there only for an account that has no folder on
  /// that computer: one that has is that page's to sign in to.
  void _openAccounts(AccountChoice choice) {
    // Asked once: it reads that computer's list again where it doesn't have the account yet.
    final signInTo = notifier.accounts.signInOffered(choice);
    unawaited(
      Navigator.of(context).push(
        phoneRoute(
          (_) => AccountsPage(
            notifier: notifier,
            opensOn: (machineId: widget.machineId, accountId: choice.state.to),
            signInTo: signInTo,
          ),
        ),
      ),
    );
  }

  List<_Action> _actions(
    AccountChoice choice,
    Agent agent,
    List<String>? menu,
  ) {
    final state = choice.state;
    _Action tap(String label, SwitchTap tap, {bool isMain = false}) => (
      label: label,
      isMain: isMain,
      act: () => notifier.accounts.answer(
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
            label: menu == null ? kNotNow : kWait,
            isMain: false,
            act: () {
              final pressed = _pressed;
              final rows = pressed == null ? menu : pressed.menu;
              notifier.accounts.answer(
                choice,
                rows == null ? SwitchTap.dismiss : SwitchTap.wait,
                menu: rows,
              );
            },
          );
    // None without where to, which a sign-in on another computer says by its name alone.
    final go = !choice.switchesAgents || state.to == null && !choice.signsIn
        ? null
        : choice.signsIn
        ? (label: kSignIn, isMain: true, act: () => _openAccounts(choice))
        // Not before it can say where to.
        : choice.isNaming
        ? null
        : tap(switchToLabel(choice.to), SwitchTap.go, isMain: true);
    return switch (state.show) {
      AgentAccountShow.choice => [?go, leave],
      AgentAccountShow.none => [
        if (choice.codex && notifier.offersChangeAgent(widget.machineId, agent))
          (label: kUseCodex, isMain: true, act: () => widget.onUseCodex(agent)),
        leave,
      ],
      AgentAccountShow.waiting => [
        if (choice.switchesAgents) tap(kNow, SwitchTap.now),
        tap(kCancelSwitch, SwitchTap.cancel),
      ],
      // What a Now left behind: it is only to be read.
      AgentAccountShow.moved when state.why == null => [
        tap('Dismiss', SwitchTap.dismissLeft),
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

typedef _Action = ({String label, bool isMain, VoidCallback act});

/// A capsule as the first task's Send is, in a target of 44 points. Its words wrap rather than be cut: they name an account.
class _Button extends StatelessWidget {
  const _Button({
    super.key,
    required this.label,
    required this.isMain,
    required this.onTap,
  });

  final String label;
  final bool isMain;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final tty = Tty.of(context);
    final enabled = onTap != null, isFilled = isMain && enabled;
    return Semantics(
      button: true,
      enabled: enabled,
      label: label,
      excludeSemantics: true,
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(
            minHeight: AccountChoiceCard._buttonHeight,
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Container(
              constraints: const BoxConstraints(minHeight: 36, minWidth: 64),
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              decoration: BoxDecoration(
                color: isFilled ? tty.green : null,
                // On both, so that their words stand on one line.
                border: Border.all(color: isFilled ? tty.green : tty.dim),
                borderRadius: BorderRadius.circular(18),
              ),
              child: Text(
                label,
                textAlign: TextAlign.center,
                style: tty.style(
                  size: TtySize.meta,
                  weight: isFilled ? FontWeight.w600 : FontWeight.w400,
                  color: isFilled
                      ? tty.onFill(tty.theme.black)
                      : enabled
                      ? tty.text
                      : tty.faint,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
