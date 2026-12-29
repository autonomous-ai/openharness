import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../shared/widgets/app_dialog.dart';
import '../state/account_devices.dart' show LinkStep;
import '../state/app_state.dart';
import '../state/machine_devices.dart';
import '../shared/theme/app_theme.dart' as grid;
import 'desktop_chrome.dart';
import 'machine_actions.dart';

/// Opens [LinkMachineScreen] as a modal popup for [machineId]. It closes itself once the machine can be
/// opened or the prompt is dismissed (including a barrier tap/Escape, which counts as an implicit dismiss
/// so the caller's reactive gate doesn't just reopen it next frame).
///
/// This is a deliberate exception to the pane grid's normal "never block other tiles" rule (see
/// `AppNotifier.showMachinePane`'s doc comment) — a machine that can't be opened has nothing
/// else useful to show in its own tile, and a transient blocking prompt reads better here than a
/// permanent docked panel that looks like a second tab.
Future<void> showLinkMachineScreenDialog(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
) async {
  // Opening IS the answer to "was it dismissed?": a Cancel earlier marked the
  // machine so the reactive gates stop insisting, and the gates check that mark
  // before calling here — so anything that reaches this line is a person asking
  // to see it. Clear the mark, or the check inside pops the dialog on its first
  // frame and the row reads as dead.
  notifier.revisitLinkPrompt(machineId);
  final machine = notifier.stateOf(machineId);
  if (machine == null) return;
  await showAppDialog<void>(
    context: context,
    transitionDuration: Duration.zero,
    veilBlur: 0,
    builder: (context) => Dialog(
      backgroundColor: Colors.transparent,
      elevation: 0,
      shape: DesktopChrome.bareDialogShape,
      insetPadding: const EdgeInsets.all(20),
      child: LinkMachineScreen(
        notifier: notifier,
        machineState: machine,
        onClose: () => Navigator.of(context).pop(),
      ),
    ),
  );
  // Any close while it still can't be opened (barrier tap, Escape, the in-card Close button)
  // must count as a dismiss, or the caller's reactive gate would just reopen this next rebuild.
  final state = notifier.stateOf(machineId);
  if (state != null && state.needsLink) {
    notifier.dismissLinkPrompt(machineId);
  }
}

/// Why a computer can't be opened, and what to do ([AppNotifier.whyNotOpened]).
class LinkMachineScreen extends StatefulWidget {
  final AppNotifier notifier;
  final MachineState machineState;

  /// Null where the page stands in for the whole window: there is nothing to close it to. Else it is also
  /// called once the page has nothing left to say.
  final VoidCallback? onClose;
  const LinkMachineScreen({
    super.key,
    required this.notifier,
    required this.machineState,
    this.onClose,
  });

  @override
  State<LinkMachineScreen> createState() => _LinkMachineScreenState();
}

class _LinkMachineScreenState extends State<LinkMachineScreen> {
  /// The first button's.
  final _first = FocusNode(debugLabel: 'What to do');
  late final MachineDevices _devices;
  bool _trying = false;
  LinkStep? _main;

  String get _machineId => widget.machineState.machine.machineId;

  /// Null once its computer is off the account.
  MachineState? get _state => widget.notifier.stateOf(_machineId);

  bool get _needed => widget.onClose == null || _state?.needsLink == true;

  @override
  void initState() {
    super.initState();
    _devices = MachineDevices(widget.notifier)..start();
    _focusFirst();
  }

  @override
  void dispose() {
    _devices.dispose();
    _first.dispose();
    super.dispose();
  }

  // The dialog's fallback focus can win autofocus during route insertion.
  void _focusFirst() => WidgetsBinding.instance.addPostFrameCallback((_) {
    if (mounted && ModalRoute.of(context)?.isCurrent != false) {
      _first.requestFocus();
    }
  });

  void _close() {
    if (_needed) widget.notifier.dismissLinkPrompt(_machineId);
    widget.onClose?.call();
  }

  Future<void> _run(LinkStep step) async {
    final retry = step == LinkStep.retry;
    if (retry && _trying) return;
    if (retry) setState(() => _trying = true);
    await runLinkStep(
      context,
      widget.notifier,
      step,
      machineId: _machineId,
      displayName: widget.machineState.machine.displayName,
      devices: _devices,
    );
    if (retry && mounted) setState(() => _trying = false);
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return ListenableBuilder(
      listenable: Listenable.merge([widget.notifier, _devices]),
      builder: _build,
    );
  }

  Widget _build(BuildContext context, Widget? _) {
    // It stays under its question, which says on it what became of the removal.
    final current = ModalRoute.of(context)?.isCurrent != false;
    if (current &&
        widget.onClose != null &&
        (widget.notifier.isLinkPromptDismissed(_machineId) ||
            !_needed && _devices.error == null)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && ModalRoute.of(this.context)?.isCurrent != false) {
          widget.onClose!();
        }
      });
      return const SizedBox.shrink();
    }
    final machine = _state ?? widget.machineState;
    final words = _needed
        ? widget.notifier.whyNotOpened(
            _machineId,
            device: _devices.forMachine(_machineId),
          )
        : null;
    // Only off: there is nothing to do here.
    final state = _needed && words == null
        ? machine.outOfReach()
        : const <String>[];
    final steps = words?.steps ?? const <LinkStep>[];
    // Another reason, another first button: the keyboard goes to it, or past a Remove to Close.
    final main = steps.firstOrNull;
    if (main != _main) {
      _main = main;
      _focusFirst();
    }
    Widget button(int index, LinkStep step) => switch (step) {
      LinkStep.remove => NotByReturn(
        child: FilledButton(
          onPressed: () => _run(step),
          style: grid.dangerButtonStyle(),
          child: Text(step.label),
        ),
      ),
      _ => FilledButton(
        focusNode: index == 0 ? _first : null,
        onPressed: () => _run(step),
        child: Text(step.label),
      ),
    };
    Widget line(String text, {Color? color}) => Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Text(text, style: DesktopChrome.text(color: color)),
    );
    final said = _trying ? 'Connecting…' : _devices.error;
    return DesktopChrome(
      child: CallbackShortcuts(
        bindings: {const SingleActivator(LogicalKeyboardKey.escape): _close},
        child: SizedBox(
          width: 480,
          child: DesktopDialogSurface(
            child: Padding(
              padding: const EdgeInsets.all(DesktopChrome.panelPadding),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Flexible(
                    child: SingleChildScrollView(
                      child: Semantics(
                        liveRegion: true,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Semantics(
                              header: true,
                              child: Text(
                                words?.title ?? machine.machine.displayName,
                                style: DesktopChrome.heading(),
                              ),
                            ),
                            if (words != null) ...[
                              const SizedBox(height: 8),
                              line(words.text),
                              for (final more in words.more)
                                line(more, color: DesktopChrome.muted),
                            ],
                            if (state.isNotEmpty) line(state.join(' · ')),
                          ],
                        ),
                      ),
                    ),
                  ),
                  if (said != null) ...[
                    const SizedBox(height: DesktopChrome.groupGap),
                    Semantics(
                      liveRegion: true,
                      child: Text(
                        said,
                        style: DesktopChrome.control(
                          color: _trying || _devices.errorIsNotice
                              ? DesktopChrome.muted
                              : Theme.of(context).colorScheme.error,
                        ),
                      ),
                    ),
                  ],
                  if (steps.isNotEmpty || widget.onClose != null) ...[
                    const SizedBox(height: DesktopChrome.groupGap),
                    Wrap(
                      alignment: WrapAlignment.end,
                      spacing: DesktopChrome.controlGap,
                      runSpacing: DesktopChrome.controlGap,
                      children: [
                        for (final (index, step) in steps.indexed)
                          button(index, step),
                        if (widget.onClose != null)
                          TextButton(
                            focusNode: main == null || main == LinkStep.remove
                                ? _first
                                : null,
                            onPressed: _close,
                            child: const Text('Close'),
                          ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
