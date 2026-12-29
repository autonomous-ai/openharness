import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../shortcuts/app_keymap.dart';
import '../state/account_devices.dart' show LinkStep, removeComputerQuestion;
import '../state/app_state.dart';
import '../state/machine_devices.dart';
import '../shared/theme/app_theme.dart' as grid;
import 'desktop_chrome.dart';
import 'desktop_prompt_surface.dart';
import 'device_list_review.dart' show showDeviceListReview;
import 'box_chrome.dart' show BoxAnnouncer;
import 'terminal_prompt.dart';

/// Asks once, then takes a computer out of the account: its key, then its record
/// ([MachineDevices.removeComputer]). [devices] is the page's own list, which says a removal that failed
/// or is not confirmed yet; without one the question says it. A pending request stays with the model if
/// the question is closed. [pub] is the key it is asked about, on that key's own page: with another one
/// listed by then, nothing is removed.
Future<void> confirmRemoveComputer(
  BuildContext context,
  AppNotifier notifier, {
  required String machineId,
  required String displayName,
  MachineDevices? devices,
  AppKeymap? keymap,
  String? pub,
}) => showTerminalPrompt<void>(
  context,
  keymap: keymap,
  builder: (_) => _RemoveComputerPrompt(
    notifier: notifier,
    machineId: machineId,
    displayName: displayName,
    devices: devices,
    pub: pub,
  ),
);

/// What a button of [LinkWords] does on a dialog about a computer; ends when it is done.
Future<void> runLinkStep(
  BuildContext context,
  AppNotifier notifier,
  LinkStep step, {
  required String machineId,
  required String displayName,
  required MachineDevices devices,
}) async {
  switch (step) {
    case LinkStep.devices:
      showDeviceListReview(context, notifier);
    case LinkStep.retry:
      await notifier.connectTrusted(machineId);
    case LinkStep.remove:
      await confirmRemoveComputer(
        context,
        notifier,
        machineId: machineId,
        displayName: displayName,
        devices: devices,
      );
  }
}

/// Return does nothing on [child]: a removal is pressed, or Space's.
class NotByReturn extends StatelessWidget {
  const NotByReturn({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => Focus(
    canRequestFocus: false,
    skipTraversal: true,
    onKeyEvent: (_, event) =>
        event.logicalKey == LogicalKeyboardKey.enter ||
            event.logicalKey == LogicalKeyboardKey.numpadEnter
        ? KeyEventResult.handled
        : KeyEventResult.ignored,
    child: child,
  );
}

class _RemoveComputerPrompt extends StatefulWidget {
  const _RemoveComputerPrompt({
    required this.notifier,
    required this.machineId,
    required this.displayName,
    required this.devices,
    required this.pub,
  });
  final AppNotifier notifier;
  final String machineId, displayName;
  final String? pub;
  final MachineDevices? devices;
  @override
  State<_RemoveComputerPrompt> createState() => _RemoveComputerPromptState();
}

class _RemoveComputerPromptState extends State<_RemoveComputerPrompt> {
  final _cancel = FocusNode(debugLabel: 'Cancel removal');
  final _remove = FocusNode(debugLabel: 'Remove computer');
  final _promptFocus = FocusNode(debugLabel: 'Computer removal');
  final _announcer = BoxAnnouncer();
  late final _devices = widget.devices ?? MachineDevices(widget.notifier);
  bool _removing = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    if (widget.notifier.pendingMachineDelete(widget.machineId)
        case final pending?) {
      _removing = true;
      unawaited(_finish(pending));
    } else {
      _focusCancel();
    }
  }

  void _focusCancel() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (mounted && ModalRoute.of(context)?.isCurrent != false) {
      _cancel.requestFocus();
    }
  });

  @override
  void dispose() {
    _cancel.dispose();
    _remove.dispose();
    _promptFocus.dispose();
    if (widget.devices == null) _devices.dispose();
    super.dispose();
  }

  void _close() => Navigator.pop(context);

  void _accept() {
    if (!_remove.hasFocus) activatePromptControl();
  }

  void _submit() {
    if (_removing) return;
    setState(() {
      _removing = true;
      _error = null;
    });
    // The focused Remove button is removed while waiting. Keep keyboard input
    // on this prompt so Escape can close it without reaching the panel behind.
    _promptFocus.requestFocus();
    unawaited(
      _finish(
        _devices.removeComputer(
          machineId: widget.machineId,
          name: widget.displayName,
          pub: widget.pub,
        ),
      ),
    );
  }

  Future<void> _finish(Future<String?> request) async {
    String? error;
    try {
      error = await request;
    } catch (_) {
      error = 'Could not finish. Try again.';
    }
    if (!mounted) return;
    if (widget.devices == null) error ??= _devices.error;
    // What the page says itself is said there alone.
    if (error == null || error == widget.devices?.error) {
      Navigator.pop(context);
      return;
    }
    setState(() {
      _removing = false;
      _error = error;
    });
    _announcer.row(context, error);
    _focusCancel();
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final danger = Theme.of(context).colorScheme.error;
    final closeLabel = _removing ? 'Close' : 'Cancel';
    final question = removeComputerQuestion(widget.displayName);
    return TerminalPromptKeys(
      focusNode: _promptFocus,
      cancel: _close,
      accept: _accept,
      child: DesktopPromptSurface(
        key: const Key('machine-remove'),
        body: DesktopPromptScrollBody(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Semantics(
                header: true,
                child: Text(question.title, style: DesktopChrome.heading()),
              ),
              const SizedBox(height: DesktopChrome.groupGap),
              Text(question.text, style: DesktopChrome.text(size: 13)),
            ],
          ),
        ),
        footer: _error != null || _removing
            ? Semantics(
                liveRegion: true,
                child: DesktopPromptMessage(
                  _error ?? 'Removing…',
                  color: _error == null ? DesktopChrome.muted : danger,
                ),
              )
            : null,
        actions: [
          Tooltip(
            message:
                '$closeLabel · ${terminalPromptHint(context, 'picker.cancel', 'esc')}',
            child: TextButton(
              focusNode: _removing ? null : _cancel,
              onPressed: _close,
              child: Text(closeLabel),
            ),
          ),
          if (!_removing)
            NotByReturn(
              child: FilledButton(
                key: const Key('machine-remove-confirm'),
                focusNode: _remove,
                onPressed: _submit,
                style: grid.dangerButtonStyle(),
                child: const Text('Remove'),
              ),
            ),
        ],
      ),
    );
  }
}
