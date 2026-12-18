import 'dart:async';

import 'package:flutter/material.dart';

import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/clone_follow.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/widgets/engine_identity.dart'
    show engineIdentity;

import 'find_row.dart';
import 'tty.dart';
import 'tty_controls.dart';

/// A tab's clone tile in Find (#5664): the Desktop's tile at a thumb's scale,
/// in the place the tile has among the tab's harnesses.
///
/// ```
/// Cloning owner/big-repo                     Cancel
/// 48% · 1.3 GB · 2m left
/// ▓▓▓▓▓▓▓▓▓░░░░░░░░░
/// ```
///
/// Line 1 is the tile's line, line 2 its numbers (or why it failed), and a
/// thin bar under them while it receives. Cancel at the end of line 1 while it
/// clones; once failed, or while its machine cannot be reached to stop it,
/// Close, which takes the tile off the desk. No Retry and
/// no Choose folder: a start on the phone is its New page (the spec says why).
/// It follows the start only while it is drawn ([AppNotifier.holdClone]).
class CloneRow extends StatefulWidget {
  const CloneRow({super.key, required this.notifier, required this.clone});

  final AppNotifier notifier;
  final DeskCloneRef clone;

  @override
  State<CloneRow> createState() => _CloneRowState();
}

class _CloneRowState extends State<CloneRow> {
  PhoneCloneFollow? _follow;

  @override
  void initState() {
    super.initState();
    _hold();
  }

  @override
  void didUpdateWidget(CloneRow old) {
    super.didUpdateWidget(old);
    if (old.clone.key != widget.clone.key) {
      _release(old.clone);
      _hold();
    }
  }

  void _hold() {
    _follow = widget.notifier.holdClone(widget.clone)?..addListener(_changed);
  }

  void _release(DeskCloneRef clone) {
    _follow?.removeListener(_changed);
    _follow = null;
    widget.notifier.releaseClone(clone);
  }

  void _changed() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _release(widget.clone);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tty = Tty.of(context);
    final clone = widget.clone;
    final follow = _follow;
    final failure = follow?.failure;
    final progress = follow?.progress;
    final numbers = follow != null && follow.supportsCancel;
    final machine = widget.notifier.stateOf(clone.machineId);
    final unreachable =
        follow == null ||
        follow.silent ||
        machine == null ||
        machine.nodeOnline == false;
    final String? detail;
    if (failure != null) {
      detail = cloneFailureLine(
        code: failure.code,
        detail: failure.detail,
        accessDenied: failure.accessDenied,
        machine: machine?.machine.displayName ?? clone.machineId,
        repository: clone.repository,
      );
    } else {
      detail = numbers && progress != null ? cloneDetail(progress) : null;
    }
    final Widget? action = failure != null || unreachable
        ? TtyTextButton(
            key: const Key('clone-row-close'),
            label: 'Close',
            size: TtySize.meta,
            onPressed: () => widget.notifier.closeClone(clone),
          )
        : numbers
        ? TtyTextButton(
            key: const Key('clone-row-cancel'),
            label: 'Cancel',
            size: TtySize.meta,
            // Its agent made, and waiting for the desk: there is nothing left
            // to stop, and the row goes rather than become the agent's.
            onPressed: follow.cancelling
                ? null
                : () => follow.following || follow.waiting
                      ? unawaited(follow.cancel())
                      : widget.notifier.closeClone(clone),
          )
        : null;
    final phase = progress?.phase;
    final percent = progress?.percent;
    // Determinate only on the machine's own percent; still while it waits.
    final bar =
        failure != null ||
            !numbers ||
            follow.waiting ||
            phase == ClonePhase.waiting ||
            phase == ClonePhase.done
        ? null
        : switch (phase) {
            ClonePhase.receiving ||
            ClonePhase.resolving when percent != null => percent / 100,
            _ => double.nan,
          };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        FindRow(
          title: failure != null
              ? clone.repository
              : cloneHeadline(
                  progress,
                  clone.repository,
                  engineIdentity(clone.engine).label,
                ),
          detail: detail,
          detailColor: failure != null ? tty.red : null,
          detailLines: failure != null ? 3 : 1,
          accessory: action,
          accessoryRoom: action == null ? 0 : 72,
        ),
        if (bar != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(Tty.origin, 0, Tty.origin, 8),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(1),
              child: LinearProgressIndicator(
                minHeight: 2,
                value: bar.isNaN ? null : bar,
                backgroundColor: tty.dim.withValues(alpha: 0.25),
                color: tty.green,
              ),
            ),
          ),
      ],
    );
  }
}
