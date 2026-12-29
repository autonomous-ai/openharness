import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart' show LinkAsk;
import 'package:harness_mobile/viewer/direct_link.dart' show tooManyDevices;
import 'package:harness_mobile/viewer/link_words.dart';

import '../devices_page.dart';
import '../phone_navigation.dart' show phoneRoute;
import '../remove_machine.dart';
import '../tty.dart';
import '../tty_controls.dart';
import 'scan_to_connect.dart';

/// Why this phone can't open a computer, and what to do about it — the page behind a locked
/// computer's row.
///
/// ```
/// M2 needs a new sign-in
/// Its access was removed by Phone, a device you haven’t confirmed. Check your
/// devices, then scan M2’s code, or remove M2 and sign in on it again.
/// [          Scan its code           ]
///             Your devices
///                Remove
/// ```
///
/// The words are `viewer/link_words.dart`'s. The first button is the filled one, but for Remove. A code
/// is scanned from the computer's own Add Phone, the way the first one was added.
class UnlockComputer extends StatefulWidget {
  const UnlockComputer({
    super.key,
    required this.notifier,
    required this.machineState,
    this.onUnlocked,
    this.scanCamera,
  });

  final AppNotifier notifier;
  final MachineState machineState;

  /// Stands in for the camera on the scan page, in tests. Null opens the real one.
  final Widget? scanCamera;

  /// Called once the computer is unlocked.
  final VoidCallback? onUnlocked;

  @override
  State<UnlockComputer> createState() => _UnlockComputerState();
}

/// What the page says, and the buttons under it, the first of them filled.
typedef _Says = ({String? title, String text, String? small, List<_Way> ways});

enum _Way { scan, devices, remove, retry }

class _UnlockComputerState extends State<UnlockComputer> {
  /// Pairing by a scanned code.
  bool _pairing = false;

  /// Trying again ([AppNotifier.retryLink]).
  bool _retrying = false;

  /// Why the last scan did not link it.
  String? _error;

  /// The camera is up for [_scan]. ⚠️ [_pairing] is only set once a code is back: a quick second
  /// tap before that opened a second camera, and paired a second time by the same one-time code.
  bool _scanning = false;

  String get _machineId => widget.machineState.machine.machineId;

  _Says _says(String name) {
    final ask = widget.machineState.linkAsk;
    if (ask == LinkAsk.setUpAgain) {
      return (
        title: needsNewSignIn(name),
        text: heldBackReason(name, widget.machineState.waitingRow, scan: true),
        small: null,
        ways: const [_Way.scan, _Way.devices, _Way.remove],
      );
    }
    _Says says(String text, List<_Way> ways, {String? small}) =>
        (title: null, text: text, small: small, ways: ways);
    if (ask == LinkAsk.removed)
      return says(removedFromAccount(name), const [_Way.remove]);
    // The list is what keeps every computer out then, this one's own reason or not — but a review
    // links none that was unlinked here.
    if (widget.notifier.deviceListNeedsReview && ask != LinkAsk.notLinked) {
      return says('Your device list needs a review.', const [_Way.devices]);
    }
    if (widget.notifier.deviceListTooMany) {
      return says(
        'This device couldn’t join: your account has too many devices. '
        'Remove ones you no longer use.',
        const [_Way.devices],
      );
    }
    return switch (ask) {
      LinkAsk.noRoom => says(tooManyDevices, const [_Way.devices]),
      LinkAsk.otherCode => says(answersWithAnotherCode(name), const [
        _Way.retry,
      ], small: whereItsCodeIs(name)),
      LinkAsk.refused => says(doesNotKnowThisPhone(name), const [
        _Way.scan,
        _Way.retry,
      ]),
      LinkAsk.notLinked => says(isNotLinked(name), const [_Way.scan]),
      _ => says(cantReachYet(name), const [_Way.retry]),
    };
  }

  /// The camera, over this page; a code of this computer's pairs the phone with it, the way the
  /// first one was added — its one-time code, armed by its Add Phone dialog.
  Future<void> _scan() async {
    if (_pairing || _scanning) return;
    _scanning = true;
    final code = await scanForCode(
      context,
      fallbackLabel: 'Not now',
      camera: widget.scanCamera,
    ).whenComplete(() => _scanning = false);
    if (!mounted || code == null) return;
    final machine = widget.machineState.machine;
    final pairCode = code.pairCode;
    if (code.machineId == null || pairCode == null) {
      setState(() => _error = 'That’s not the Add Phone code.');
      return;
    }
    if (code.machineId != machine.machineId) {
      setState(
        () => _error =
            'That code is for another computer. Scan the one on ${machine.displayName}.',
      );
      return;
    }
    setState(() {
      _pairing = true;
      _error = null;
    });
    final error = await widget.notifier.connectWithCode(
      machine.machineId,
      pairCode,
    );
    if (!mounted) return;
    setState(() {
      _pairing = false;
      // No room for it is the whole page's to say.
      _error = widget.machineState.linkAsk == LinkAsk.noRoom ? null : error;
    });
    if (error == null) {
      HapticFeedback.mediumImpact();
      widget.onUnlocked?.call();
    } else {
      HapticFeedback.heavyImpact();
    }
  }

  Future<void> _retry() async {
    if (_retrying) return;
    setState(() {
      _retrying = true;
      _error = null;
    });
    await widget.notifier.retryLink(_machineId);
    if (mounted) setState(() => _retrying = false);
  }

  /// The account's devices: who took a computer out is judged there, one removed makes room, and a
  /// frozen list is reviewed.
  void _openDevices() => unawaited(
    Navigator.of(context)
        .push(phoneRoute((_) => DevicesPage(notifier: widget.notifier))),
  );

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.notifier,
    builder: (context, _) => _page(context),
  );

  Widget _page(BuildContext context) {
    final tty = Tty.of(context);
    final name = widget.machineState.machine.displayName;
    final says = _says(name);
    final asked = widget.notifier.machineRemovalAsked(_machineId);
    return ListView(
      padding: const EdgeInsets.fromLTRB(Tty.origin, 12, Tty.origin, 24),
      children: [
        // Texts, not one-line TtyTexts: a long computer name wraps instead of being cut off.
        Text(
          says.title ?? computerName(name),
          style: tty.style(size: 24, weight: FontWeight.w600),
        ),
        const SizedBox(height: 12),
        Text(says.text, style: tty.style(size: TtySize.row)),
        if (says.small case final small?) ...[
          const SizedBox(height: 12),
          Text(
            small,
            style: tty.style(size: TtySize.meta, color: tty.faint),
          ),
        ],
        if (asked) ...[
          const SizedBox(height: 12),
          Text(
            removalAskedLine(name),
            style: tty.style(size: TtySize.meta, color: tty.yellow),
          ),
        ],
        if (_error case final error? when says.ways.contains(_Way.scan)) ...[
          const SizedBox(height: 12),
          Text(
            '✗ $error',
            style: tty.style(size: TtySize.meta, color: tty.red),
          ),
        ],
        const SizedBox(height: 18),
        for (final (index, way) in says.ways.indexed)
          // Remove is never the filled one, on a page where it is alone too.
          _button(tty, way, primary: index == 0 && way != _Way.remove),
      ],
    );
  }

  Widget _button(Tty tty, _Way way, {required bool primary}) {
    final removing = widget.notifier.machineRemoving(_machineId);
    final (key, label, busyLabel, onPressed) = switch (way) {
      _Way.scan => (
        const ValueKey('unlock-scan'),
        'Scan its code',
        _pairing ? 'Pairing…' : null,
        () => unawaited(_scan()),
      ),
      _Way.devices => (
        const ValueKey('device-list-review'),
        'Your devices',
        null,
        _openDevices,
      ),
      _Way.remove => (
        const ValueKey('unlock-remove'),
        'Remove',
        removing ? 'Removing…' : null,
        () => unawaited(
          confirmRemoveMachine(context, widget.notifier, _machineId),
        ),
      ),
      _Way.retry => (
        const ValueKey('unlock-retry'),
        'Try again',
        _retrying ? 'Trying…' : null,
        () => unawaited(_retry()),
      ),
    };
    if (primary) {
      return TtyPrimaryButton(
        key: key,
        label: label,
        busy: busyLabel != null,
        busyLabel: busyLabel,
        onPressed: removing ? null : onPressed,
      );
    }
    return Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Center(
        // On one line at the largest text too.
        child: FittedBox(
          fit: BoxFit.scaleDown,
          child: TtyTextButton(
            key: key,
            label: busyLabel ?? label,
            color: way == _Way.remove ? tty.red : null,
            onPressed: removing || _pairing || busyLabel != null
                ? null
                : onPressed,
          ),
        ),
      ),
    );
  }
}
