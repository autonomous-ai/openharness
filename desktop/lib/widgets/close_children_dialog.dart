import 'dart:async';

import 'package:flutter/material.dart';

import '../core/models.dart';
import '../logging/app_log.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shortcuts/app_keymap.dart';
import '../state/app_state.dart';
import '../state/close_children.dart';
import 'desktop_chrome.dart';
import 'desktop_prompt_surface.dart';
import 'terminal_prompt.dart';

/// What the person chose before a close that stops an agent that started
/// harnesses (#5704). [none]: nothing to warn about, close as before.
enum CloseChildren { none, all, only, cancel }

class CloseChildrenResult {
  const CloseChildrenResult(this.choice, {this.notKept = const []});
  final CloseChildren choice;

  /// After Only, a line for each other computer that did not keep them: their
  /// harnesses there close with the agent, so the close says it where it says
  /// its own error.
  final List<String> notKept;
}

/// A close's first answers, read before anything holds the screen: the live
/// agents it stops and each of their computers' answers.
class ChildrenWarning {
  const ChildrenWarning._(this.parents, this.answers);
  final List<(String machineId, Agent agent)> parents;
  final Map<String, ChildrenAnswer> answers;
}

/// What holds the screen while a close's prompts are open (the workspace's
/// dialog hold). It runs them, or does not when the screen is already held.
typedef PromptHold = Future<void> Function(Future<void> Function() prompts);

/// Before a close that stops [targets]: each computer is asked once,
/// together. Null when nothing warns: no children, or only older computers
/// and computers shared with the person as a guest.
/// Asked before the prompt's hold, so the terminal keeps its keys meanwhile.
Future<ChildrenWarning?> askChildrenWarning(
  AppNotifier app,
  List<(String machineId, Agent agent)> targets,
) async {
  // A stopped harness's close stops nothing, so it closes no children.
  final parents = [
    for (final target in targets)
      if (!target.$2.isStopped) target,
  ];
  final ids = <String, List<String>>{};
  for (final (machineId, agent) in parents) {
    (ids[machineId] ??= []).add(agent.id);
  }
  final closing = _closing(parents);
  final asked = await Future.wait([
    for (final MapEntry(key: machineId, value: agentIds) in ids.entries)
      app.childrenOf(machineId, agentIds, closing: closing),
  ]);
  // An older computer or a guest's (null) cannot keep, and its parents close
  // as before.
  final answers = <String, ChildrenAnswer>{
    for (final (i, machineId) in ids.keys.indexed) machineId: ?asked[i],
  };
  if (!answers.values.any((answer) => answer.any)) return null;
  return ChildrenWarning._(parents, answers);
}

/// Every harness the close stops, on every computer: each computer counts
/// none of them as a child left behind.
List<String> _closing(List<(String, Agent)> parents) => [
  for (final (_, agent) in parents) agent.id,
];

/// Opens [warning] at once, an unchecked answer included; the other
/// computers' counts fill in as they answer. Only keeps before it returns.
Future<CloseChildrenResult> showChildrenWarning(
  BuildContext context,
  AppNotifier app,
  ChildrenWarning warning, {
  AppKeymap? keymap,
}) async {
  // Children never close without a warning: with nowhere to show it, the
  // close does not go on.
  final chosen = context.mounted
      ? await showTerminalPrompt<CloseChildrenResult>(
          context,
          keymap: keymap,
          builder: (_) => CloseChildrenPrompt(
            app: app,
            parents: warning.parents,
            answers: warning.answers,
          ),
        )
      : null;
  final result = chosen ?? const CloseChildrenResult(CloseChildren.cancel);
  appLog.info('close', 'children: ${result.choice.name}');
  return result;
}

/// The warning itself; [showChildrenWarning] opens it. Public for the elements
/// gallery, which draws it with its answers given.
class CloseChildrenPrompt extends StatefulWidget {
  const CloseChildrenPrompt({
    super.key,
    required this.app,
    required this.parents,
    required this.answers,
  });
  final AppNotifier app;

  /// The live agents the close stops.
  final List<(String machineId, Agent agent)> parents;

  /// `children`'s first answer from each parents' computer that knows it.
  final Map<String, ChildrenAnswer> answers;

  @override
  State<CloseChildrenPrompt> createState() => _CloseChildrenPromptState();
}

class _CloseChildrenPromptState extends State<CloseChildrenPrompt> {
  final _keys = FocusNode(debugLabel: 'Close children');
  final _cancelFocus = FocusNode(debugLabel: 'Cancel close children');
  final _body = ScrollController();
  late final _answers = Map.of(widget.answers);
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    // On Cancel, so Return cancels: Close all is a click away.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && ModalRoute.of(context)?.isCurrent != false) {
        _cancelFocus.requestFocus();
      }
    });
    for (final MapEntry(key: machineId, value: answer) in _answers.entries) {
      if (answer.away.any((computer) => computer.count == null)) {
        unawaited(_countAway(machineId));
      }
    }
  }

  @override
  void dispose() {
    _keys.dispose();
    _cancelFocus.dispose();
    _body.dispose();
    super.dispose();
  }

  AppNotifier get _app => widget.app;

  List<String> _idsOn(String machineId) => [
    for (final (on, agent) in widget.parents)
      if (on == machineId) agent.id,
  ];

  String _name(String machineId) =>
      _app.stateOf(machineId)?.machine.displayName ?? machineId;

  String get _who => widget.parents.length == 1
      ? widget.parents.single.$2.displayName
      : 'these harnesses';

  /// The second answer, from each other computer; one that fails leaves the
  /// computers still counting as not answered.
  Future<void> _countAway(String machineId) async {
    final answer = await _app.childrenOf(
      machineId,
      _idsOn(machineId),
      closing: _closing(widget.parents),
      away: true,
    );
    if (!mounted) return;
    setState(() {
      if (answer != null && !answer.unchecked) {
        _answers[machineId] = answer;
        return;
      }
      final first = _answers[machineId]!;
      _answers[machineId] = ChildrenAnswer(
        here: first.here,
        away: [
          for (final computer in first.away)
            if (computer.count != null) computer,
        ],
        notAsked: [
          ...first.notAsked,
          for (final computer in first.away)
            if (computer.count == null) computer,
        ],
      );
    });
  }

  /// Every parents' computer's answer as one: each one's own count is one
  /// more computer's, so the counts add up computer by computer. Any
  /// unchecked computer leaves the whole warning unchecked (R7).
  ChildrenAnswer get _total {
    if (_answers.values.any((answer) => answer.unchecked)) {
      return const ChildrenAnswer.unchecked();
    }
    final counted = <String, ChildrenComputer>{};
    final notAsked = <String, ChildrenComputer>{};
    void add(ChildrenComputer computer) {
      final was = counted[computer.machineId];
      final (a, b) = (was?.count, computer.count);
      counted[computer.machineId] = was == null
          ? computer
          : ChildrenComputer(
              machineId: computer.machineId,
              name: was.name,
              count: a == null || b == null ? null : a + b,
              more: was.more || computer.more,
            );
    }

    for (final MapEntry(key: machineId, value: answer) in _answers.entries) {
      add(
        ChildrenComputer(
          machineId: machineId,
          name: _name(machineId),
          count: answer.here,
        ),
      );
      answer.away.forEach(add);
      for (final computer in answer.notAsked) {
        notAsked.putIfAbsent(computer.machineId, () => computer);
      }
    }
    return ChildrenAnswer(
      here: 0,
      away: [...counted.values],
      notAsked: [...notAsked.values],
    );
  }

  /// Held while a keep or its drop is in flight, so none lands after Cancel.
  void _cancel() {
    if (_busy) return;
    Navigator.pop(context, const CloseChildrenResult(CloseChildren.cancel));
  }

  /// D2: any keep an earlier Only left is dropped first. A drop that fails
  /// only keeps children, never closes one, so the close goes on (R6).
  Future<void> _closeAll() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    await Future.wait([
      for (final machineId in _answers.keys)
        _app.keepChildren(machineId, _idsOn(machineId), keep: false),
    ]);
    if (!mounted) return;
    Navigator.pop(context, const CloseChildrenResult(CloseChildren.all));
  }

  /// Keeps them on every parents' computer before anything closes; a keep
  /// that fails there closes nothing and says so (D7).
  Future<void> _only() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final kept = await Future.wait([
      for (final machineId in _answers.keys)
        _app.keepChildren(machineId, _idsOn(machineId)),
    ]);
    if (!mounted) return;
    if (kept.any((outcome) => outcome.error != null)) {
      setState(() {
        _busy = false;
        _error = 'Could not keep its harnesses. Nothing was closed.';
      });
      return;
    }
    Navigator.pop(
      context,
      CloseChildrenResult(
        CloseChildren.only,
        // One line a computer, however many parents' computers name it.
        notKept: [
          for (final computer in {
            for (final outcome in kept) ...outcome.notKept,
          })
            '$computer did not keep them: they close with $_who.',
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final total = _total;
    final line = childrenLine(
      total,
      isHere: (machineId) => _app.stateOf(machineId)?.isLocalMachine == true,
    );
    final single = widget.parents.length == 1;
    final onlyLabel = single
        ? 'Only ${widget.parents.single.$2.displayName}'
        : 'Only these';
    return TerminalPromptKeys(
      focusNode: _keys,
      cancel: _cancel,
      // A click outside is a Cancel too: held with it.
      child: PopScope(
        canPop: !_busy,
        child: DesktopPromptSurface(
          body: DesktopPromptScrollBody(
            controller: _body,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  single
                      ? 'Close ${widget.parents.single.$2.displayName}?'
                      : 'Close ${widget.parents.length} harnesses?',
                  style: DesktopChrome.heading(),
                ),
                if (line.isNotEmpty) ...[
                  const SizedBox(height: DesktopChrome.groupGap),
                  Text(line, style: DesktopChrome.text(size: 13)),
                ],
                for (final computer in total.notAsked) ...[
                  const SizedBox(height: 8),
                  Text(
                    notAnsweredLine(computer.name),
                    style: DesktopChrome.text(
                      size: 13,
                      color: DesktopChrome.muted,
                    ),
                  ),
                ],
              ],
            ),
          ),
          footer: _error == null
              ? null
              : Semantics(
                  liveRegion: true,
                  child: DesktopPromptMessage(
                    _error!,
                    color: Theme.of(context).colorScheme.error,
                  ),
                ),
          actions: [
            // One row, Only taking what the other two leave: a long name is
            // cut with an ellipsis, and the heading says it whole.
            Row(
              mainAxisSize: MainAxisSize.min,
              spacing: DesktopChrome.controlGap,
              children: [
                Tooltip(
                  message:
                      'Cancel · ${terminalPromptHint(context, 'picker.cancel', 'esc')}',
                  child: TextButton(
                    focusNode: _cancelFocus,
                    onPressed: _busy ? null : _cancel,
                    child: const Text('Cancel'),
                  ),
                ),
                Flexible(
                  child: TextButton(
                    onPressed: _busy ? null : () => unawaited(_only()),
                    child: Text(
                      onlyLabel,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
                FilledButton(
                  onPressed: _busy ? null : () => unawaited(_closeAll()),
                  style: grid.dangerButtonStyle(),
                  child: const Text('Close all'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
