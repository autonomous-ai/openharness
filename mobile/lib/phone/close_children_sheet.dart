import 'dart:async';

import 'package:flutter/material.dart';

import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/close_children.dart';

import 'phone_sheet.dart';
import 'tty.dart';
import 'tty_controls.dart';

/// What the person picked for the harnesses a closing agent started. [none]: it started none, or
/// its computer is too old to say, and the close goes as before.
enum CloseChildren { none, all, only, cancel }

class CloseChildrenResult {
  const CloseChildrenResult(this.choice, {this.notKept = const []});
  final CloseChildren choice;

  /// After Only, a line for each other computer that did not keep them: their harnesses there
  /// close with the agent, so the caller says it once its close went, and not if it did not.
  final List<String> notKept;
}

/// Before a close that stops [agentId]: `none` for a harness already stopped or gone from its
/// computer's list (its close stops nothing), with no children, or on an older computer; no sheet.
/// Otherwise, an unchecked answer included (children never close without a warning), a sheet that
/// says how many it started and where, whose lines read again as the other computers answer.
/// Close all, `Only <name>`, and Cancel; a tap outside is Cancel too. Only keeps before it returns;
/// a failure is a snackbar, and the answer is `cancel`.
Future<CloseChildrenResult> warnChildren(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
  String agentId,
) async {
  final agent = notifier
      .stateOf(machineId)
      ?.agents
      .where((agent) => agent.id == agentId)
      .firstOrNull;
  if (agent == null || agent.isStopped) {
    return const CloseChildrenResult(CloseChildren.none);
  }
  final name = agent.name;
  final first = await notifier.childrenOf(machineId, [agentId]);
  if (first == null || !first.any) {
    return const CloseChildrenResult(CloseChildren.none);
  }
  // The page went while it asked: nothing was warned, so nothing closes.
  if (!context.mounted) return const CloseChildrenResult(CloseChildren.cancel);
  final messenger = ScaffoldMessenger.maybeOf(context);
  final parents = notifier.stateOf(machineId)?.machine.displayName ?? machineId;
  final answer = ValueNotifier(first);
  var open = true;
  // The first answer is at once; the other computers' counts come within 12 s, so the sheet does
  // not wait for them.
  if (first.away.any((computer) => computer.count == null)) {
    unawaited(
      notifier.childrenOf(machineId, [agentId], away: true).then((second) {
        if (!open) return;
        answer.value = second == null || second.unchecked
            ? _unanswered(answer.value)
            : second;
      }),
    );
  }
  CloseChildren? choice;
  await Navigator.of(context, rootNavigator: true).push(
    phoneSheetRoute<void>(
      context,
      builder: (sheet) => SafeArea(
        child: ValueListenableBuilder(
          valueListenable: answer,
          builder: (_, now, _) => _Warning(
            title: 'Close $name?',
            lines: [
              childrenLine(now, parents: parents),
              for (final computer in now.notAsked)
                notAnsweredLine(computer.name),
            ].where((line) => line.isNotEmpty).toList(),
            only: 'Only $name',
            onChoose: (picked) {
              choice = picked;
              Navigator.of(sheet).pop();
            },
          ),
        ),
      ),
    ),
  );
  open = false;
  final picked = choice ?? CloseChildren.cancel;
  appLog.info('close', 'children: ${picked.name}');
  if (picked == CloseChildren.all) {
    // Drops any keep an earlier Only left. Its failure is logged by [AppNotifier.keepChildren] and
    // the close goes on: a keep it could not drop only keeps children.
    await notifier.keepChildren(machineId, [agentId], keep: false);
  } else if (picked == CloseChildren.only) {
    final (:error, :notKept) = await notifier.keepChildren(machineId, [
      agentId,
    ]);
    if (error != null) {
      messenger?.showSnackBar(SnackBar(content: Text(error)));
      return const CloseChildrenResult(CloseChildren.cancel);
    }
    return CloseChildrenResult(
      picked,
      notKept: [
        for (final computer in notKept)
          '$computer did not keep them: they close with $name.',
      ],
    );
  }
  return CloseChildrenResult(picked);
}

/// [answer] with each computer still counting moved to the ones that did not answer.
ChildrenAnswer _unanswered(ChildrenAnswer answer) => ChildrenAnswer(
  here: answer.here,
  away: [
    for (final computer in answer.away)
      if (computer.count != null) computer,
  ],
  notAsked: [
    ...answer.notAsked,
    for (final computer in answer.away)
      if (computer.count == null) computer,
  ],
);

/// The sheet: the title, its lines, then the three choices in the face of every phone sheet.
///
/// Its own content in [phoneSheetRoute], not [showPhoneSheet]'s rows: those captions are one line,
/// cut at the edge and lowercased, and these sentences are the warning.
class _Warning extends StatelessWidget {
  const _Warning({
    required this.title,
    required this.lines,
    required this.only,
    required this.onChoose,
  });

  final String title, only;
  final List<String> lines;
  final void Function(CloseChildren choice) onChoose;

  @override
  Widget build(BuildContext context) {
    final tty = Tty.of(context);
    Widget choice(String label, CloseChildren picked, Color color) => TtyTap(
      onTap: () => onChoose(picked),
      semanticsLabel: label,
      minHeight: 52,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: Tty.origin),
        child: TtyText(
          label,
          color: color,
          size: TtySize.row,
          weight: FontWeight.w500,
        ),
      ),
    );
    return SingleChildScrollView(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Tty.origin, 10, Tty.origin, 2),
            child: Text(
              title,
              style: tty.style(size: TtySize.title, weight: FontWeight.w600),
            ),
          ),
          for (final line in lines)
            Padding(
              padding: const EdgeInsets.fromLTRB(Tty.origin, 4, Tty.origin, 0),
              child: Text(
                line,
                style: tty.style(size: TtySize.meta, color: tty.faint),
              ),
            ),
          Padding(
            padding: const EdgeInsets.only(top: 10, bottom: 4),
            child: Container(height: 1, color: tty.dim.withValues(alpha: 0.6)),
          ),
          choice('Close all', CloseChildren.all, tty.red),
          choice(only, CloseChildren.only, tty.text),
          choice('Cancel', CloseChildren.cancel, tty.faint),
        ],
      ),
    );
  }
}
