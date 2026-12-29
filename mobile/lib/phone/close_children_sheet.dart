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
/// Close all, `Only <name>`, and Cancel; a tap outside is Cancel too. The sheet stays, its rows
/// off and a tap outside, Back and a drag held, while Close all drops an earlier keep or Only keeps
/// them, so none lands after a Cancel; a keep that failed is said on it, and the person chooses
/// again.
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
  // As its row and its page name it: an auto-named one by its title, as the Desktop's warning does.
  final name = agent.displayName;
  final first = await notifier.childrenOf(machineId, [agentId]);
  if (first == null || !first.any) {
    return const CloseChildrenResult(CloseChildren.none);
  }
  // The page went while it asked: nothing was warned, so nothing closes.
  if (!context.mounted) return const CloseChildrenResult(CloseChildren.cancel);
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
  final sheet = phoneSheetRoute<CloseChildrenResult>(
    context,
    builder: (_) => SafeArea(
      child: ValueListenableBuilder(
        valueListenable: answer,
        builder: (_, now, _) => _Warning(
          notifier: notifier,
          machineId: machineId,
          agentId: agentId,
          name: name,
          lines: [
            childrenLine(now, parents: parents),
            for (final computer in now.notAsked) notAnsweredLine(computer.name),
          ].where((line) => line.isNotEmpty).toList(),
        ),
      ),
    ),
  );
  // Held, and taken away when the page that opened it goes: a choice there would close a harness
  // from a page no longer on screen. Taken away, the answer is Cancel.
  unawaited(
    ModalRoute.of(context)?.popped.then((_) {
      if (sheet.isActive) sheet.navigator?.removeRoute(sheet);
    }),
  );
  final chosen = await Navigator.of(context, rootNavigator: true).push(sheet);
  open = false;
  // The sheet's closing slide may still listen: a disposed notifier lets it go, and `open` keeps
  // the late count from setting it.
  answer.dispose();
  final result = chosen ?? const CloseChildrenResult(CloseChildren.cancel);
  appLog.info('close', 'children: ${result.choice.name}');
  return result;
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
class _Warning extends StatefulWidget {
  const _Warning({
    required this.notifier,
    required this.machineId,
    required this.agentId,
    required this.name,
    required this.lines,
  });

  final AppNotifier notifier;
  final String machineId, agentId, name;
  final List<String> lines;

  @override
  State<_Warning> createState() => _WarningState();
}

class _WarningState extends State<_Warning> {
  /// Close all's drop or Only's keep is out: every row is off, so nothing is asked twice and
  /// nothing closes before it lands.
  bool _busy = false;
  String? _error;

  Future<void> _choose(CloseChildren picked) async {
    if (picked == CloseChildren.cancel) {
      Navigator.of(context)
          .pop(const CloseChildrenResult(CloseChildren.cancel));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    // Close all drops any keep an earlier Only left. Its failure is logged by
    // [AppNotifier.keepChildren] and the close goes on: a keep it could not drop only keeps
    // children.
    final only = picked == CloseChildren.only;
    final (:error, :notKept) = await widget.notifier.keepChildren(
      widget.machineId,
      [widget.agentId],
      keep: only,
    );
    if (!mounted) return;
    if (only && error != null) {
      setState(() {
        _busy = false;
        _error = error;
      });
      return;
    }
    Navigator.of(context).pop(
      CloseChildrenResult(
        picked,
        notKept: [
          if (only)
            for (final computer in notKept)
              '$computer did not keep them: they close with ${widget.name}.',
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final tty = Tty.of(context);
    Widget choice(String label, CloseChildren picked, Color color) => TtyTap(
      onTap: _busy ? null : () => unawaited(_choose(picked)),
      semanticsLabel: label,
      minHeight: 52,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: Tty.origin),
        // Not [TtyText], which clips: a long name in Only is cut with an ellipsis, as a name in a
        // harness row is.
        child: Text(
          label,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: tty.style(
            color: _busy ? tty.dim : color,
            size: TtySize.row,
            weight: FontWeight.w500,
          ),
        ),
      ),
    );
    Widget line(String text, Color color) => Padding(
      padding: const EdgeInsets.fromLTRB(Tty.origin, 4, Tty.origin, 0),
      child: Text(
        text,
        style: tty.style(size: TtySize.meta, color: color),
      ),
    );
    final sheet = SingleChildScrollView(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Tty.origin, 10, Tty.origin, 2),
            child: Text(
              'Close ${widget.name}?',
              style: tty.style(size: TtySize.title, weight: FontWeight.w600),
            ),
          ),
          for (final text in widget.lines) line(text, tty.faint),
          if (_error case final error?)
            Semantics(liveRegion: true, child: line(error, tty.red)),
          Padding(
            padding: const EdgeInsets.only(top: 10, bottom: 4),
            child: Container(height: 1, color: tty.dim.withValues(alpha: 0.6)),
          ),
          choice('Close all', CloseChildren.all, tty.red),
          choice('Only ${widget.name}', CloseChildren.only, tty.text),
          choice('Cancel', CloseChildren.cancel, tty.faint),
        ],
      ),
    );
    // A tap outside and Back ask the route, which waits while a keep is out; a drag closes the
    // sheet without asking it, so the sheet takes the drag itself meanwhile.
    return PopScope(
      canPop: !_busy,
      child: GestureDetector(
        onVerticalDragUpdate: _busy ? (_) {} : null,
        child: sheet,
      ),
    );
  }
}
