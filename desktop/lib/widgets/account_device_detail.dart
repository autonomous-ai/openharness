import 'dart:async';

import 'package:flutter/material.dart';

import '../core/relative_time.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/widgets/app_dialog.dart';
import '../shared/widgets/fingerprint_text.dart';
import '../state/account_devices.dart';
import '../state/app_state.dart';
import '../state/machine_devices.dart';
import '../theme/app_theme.dart';
import 'machine_actions.dart';

/// What removing a phone or an app does, said in the confirm and nowhere else so the two entry points
/// (the list row and the detail) cannot word it differently.
const removeDeviceDetail =
    'It stops reaching your machines on every device, and is signed out. '
    'Signing in on it again adds it back as a new device.';

/// The question before [device], called [name], is removed.
({String title, String text}) removeDeviceQuestion(
  AccountDevice device,
  String name,
) => device.otherKey
    ? removeKeyQuestion(name)
    : device.isMachine
    ? removeComputerQuestion(name)
    : (title: 'Remove $name?', text: removeDeviceDetail);

/// A yes/no question in the app's dialog. True only on the confirming button, which Return does not press
/// when it is [destructive].
Future<bool> confirmDeviceAction(
  BuildContext context,
  String title,
  String detail,
  String action, {
  bool destructive = false,
}) async =>
    await showAppDialog<bool>(
      context: context,
      builder: (context) {
        final confirm = FilledButton(
          key: const Key('account-device-confirm'),
          style: destructive
              ? FilledButton.styleFrom(
                  backgroundColor: grid.AppPalette.dangerFill,
                  overlayColor: const Color(0x1FFFFFFF),
                )
              : null,
          onPressed: () => Navigator.pop(context, true),
          child: Text(action),
        );
        return AlertDialog(
          title: Text(title),
          content: SizedBox(
            width: 360,
            child: Text(detail, style: grid.AppType.body(height: 1.4)),
          ),
          actions: [
            _CancelButton(first: destructive),
            destructive ? NotByReturn(child: confirm) : confirm,
          ],
        );
      },
    ) ??
    false;

/// No, with the keyboard on it when it is [first].
class _CancelButton extends StatefulWidget {
  const _CancelButton({required this.first});
  final bool first;

  @override
  State<_CancelButton> createState() => _CancelButtonState();
}

class _CancelButtonState extends State<_CancelButton> {
  final _focus = FocusNode(debugLabel: 'Cancel');

  @override
  void initState() {
    super.initState();
    // The dialog's fallback focus wins an autofocus.
    if (widget.first) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _focus.requestFocus();
      });
    }
  }

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => TextButton(
    focusNode: _focus,
    onPressed: () => Navigator.pop(context, false),
    style: TextButton.styleFrom(
      foregroundColor: grid.AppPalette.textSecondary,
      overlayColor: grid.AppSurface.hoverFill,
    ),
    child: const Text('Cancel'),
  );
}

/// One device in full: its facts, its whole key code to compare on that device, and what to do about
/// it. A computer that can't be opened says why, with the buttons of that ([AppNotifier.whyNotOpened]), also
/// once its key is gone while its machine record stays. [machineId] is the computer's, when it is one.
Future<void> showAccountDeviceDetail(
  BuildContext context,
  AppNotifier app, {
  required String pub,
  String machineId = '',
}) => showAppDialog<void>(
  context: context,
  builder: (context) =>
      _AccountDeviceDetail(app: app, pub: pub, machineId: machineId),
);

class _AccountDeviceDetail extends StatefulWidget {
  const _AccountDeviceDetail({
    required this.app,
    required this.pub,
    required this.machineId,
  });

  final AppNotifier app;
  final String pub, machineId;

  @override
  State<_AccountDeviceDetail> createState() => _AccountDeviceDetailState();
}

class _AccountDeviceDetailState extends State<_AccountDeviceDetail> {
  /// Read again as the account's devices change; what the last press came to is its [MachineDevices.error].
  late final MachineDevices _devices;

  /// As it was when it was last on the list.
  AccountDevice? _last;
  bool _retrying = false, _saving = false, _trying = false;

  AppNotifier get _app => widget.app;
  AccountDevice? get _device => _devices.byPub(widget.pub);
  String get _machineId => _last?.machineId ?? widget.machineId;

  @override
  void initState() {
    super.initState();
    _devices = MachineDevices(_app)..start();
  }

  @override
  void dispose() {
    _devices.dispose();
    super.dispose();
  }

  Future<void> _step(LinkStep step, String name) async {
    setState(() => _trying = step == LinkStep.retry);
    await runLinkStep(
      context,
      _app,
      step,
      machineId: _machineId,
      displayName: name,
      devices: _devices,
    );
    if (mounted) setState(() => _trying = false);
  }

  Future<void> _remove(String name) async {
    final device = _device;
    final machine = _app.stateOf(_machineId);
    final inMachines =
        machine != null &&
        !machine.isLocalMachine &&
        _machineId != _app.ownDaemonMachineId;
    // Of a key that is gone, the record it left.
    if (device == null && inMachines) {
      await confirmRemoveComputer(
        context,
        _app,
        machineId: _machineId,
        displayName: name,
        devices: _devices,
        keyGone: true,
      );
      if (mounted && _app.stateOf(_machineId) == null) Navigator.pop(context);
      return;
    }
    if (device == null) return;
    // A computer's key goes alone: one set up again comes back with its new key, its tabs and shares kept.
    final question = device.isMachine
        ? removeKeyQuestion(name, inMachines: inMachines)
        : removeDeviceQuestion(device, name);
    final confirmed = await confirmDeviceAction(
      context,
      question.title,
      question.text,
      'Remove',
      destructive: true,
    );
    if (!confirmed || !mounted) return;
    if (await _devices.remove(device) == null && mounted) {
      Navigator.pop(context);
    }
  }

  Future<void> _mine(AccountDevice device) async {
    setState(() => _saving = true);
    await _devices.mine(device);
    if (!mounted) return;
    setState(() => _saving = false);
    // Closed while it was being saved: what is under it stays.
    if (_devices.error == null &&
        (ModalRoute.of(context)?.isCurrent ?? false)) {
      Navigator.pop(context);
    }
  }

  Future<void> _retry() async {
    setState(() => _retrying = true);
    await _devices.load();
    if (mounted) setState(() => _retrying = false);
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return ListenableBuilder(
      listenable: Listenable.merge([_app, _devices]),
      builder: _build,
    );
  }

  Widget _build(BuildContext context, Widget? _) {
    final device = _device;
    if (device != null) _last = device;
    final machine = _app.stateOf(_machineId);
    final loading = !_devices.loaded || _retrying;
    // Never read, or read before but without it.
    final failed =
        device == null && (_devices.unread || _devices.devices == null);
    final words = loading || failed || device?.self == true
        ? null
        : _app.whyNotOpened(
            _machineId,
            device: device ?? _devices.forMachine(_machineId),
            onKeyPage: device != null,
          );
    final name = switch (device ?? _last) {
      final known? => _app.deviceName(known),
      null => machine?.machine.displayName ?? 'this device',
    };
    final gone = device == null && words == null;
    final removing = _devices.removing.contains(widget.pub);
    final asked =
        !loading &&
        !failed &&
        !removing &&
        _app.removalAsked(widget.pub, _devices.devices);
    final said = _trying
        ? 'Connecting…'
        : _devices.error ?? (asked ? removalAskedMessage(name) : null);
    final busy = removing || _saving || _trying;
    Widget line(String text, Color color, {Key? key}) => Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Text(
        text,
        key: key,
        style: grid.AppType.body(color: color, height: 1.4),
      ),
    );
    return AlertDialog(
      title: Text(gone ? 'Device' : name),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (gone && said == null)
                Text(
                  loading
                      ? 'Loading…'
                      : failed
                      ? 'Couldn’t load this device. Try again.'
                      : 'This device is no longer on your account.',
                  key: const Key('device-detail-gone'),
                  style: grid.AppType.body(
                    color: grid.AppPalette.textSecondary,
                  ),
                ),
              if (device != null) ..._facts(device),
              if (words != null) ...[
                for (final text in [?words.title, words.text])
                  line(text, grid.AppPalette.warn),
                for (final text in words.more)
                  line(text, grid.AppPalette.textSecondary),
              ],
              if (said != null)
                line(
                  said,
                  // A failure to remove is red; only a state to review again is amber.
                  _trying
                      ? grid.AppPalette.textSecondary
                      : _devices.error == null || _devices.errorIsNotice
                      ? grid.AppPalette.warn
                      : AppColors.danger,
                  key: const Key('device-detail-error'),
                ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          key: const Key('device-detail-close'),
          onPressed: () => Navigator.pop(context),
          style: TextButton.styleFrom(
            foregroundColor: grid.AppPalette.textSecondary,
            overlayColor: grid.AppSurface.hoverFill,
          ),
          child: const Text('Close'),
        ),
        if (failed && !loading)
          TextButton(
            key: const Key('device-detail-retry'),
            onPressed: () => unawaited(_retry()),
            child: const Text('Try again'),
          ),
        if (device != null &&
            device.pending &&
            !device.self &&
            !_app.waitsForLink(device))
          TextButton(
            key: const Key('device-detail-mine'),
            onPressed: busy ? null : () => unawaited(_mine(device)),
            child: const Text('It’s mine'),
          ),
        for (final step in words?.steps ?? const <LinkStep>[])
          if (step != LinkStep.remove)
            TextButton(
              onPressed: busy ? null : () => unawaited(_step(step, name)),
              child: Text(step.label),
            ),
        // What is on the account can be taken off it here, whatever else is said of it. Of a key that is gone,
        // only the record it left: with another key its computer goes from Machines.
        if (device != null
            ? !device.self
            : _devices.forMachine(_machineId) == null &&
                  words?.steps.contains(LinkStep.remove) == true)
          FilledButton(
            key: const Key('device-detail-remove'),
            style: FilledButton.styleFrom(
              backgroundColor: grid.AppPalette.dangerFill,
              overlayColor: const Color(0x1FFFFFFF),
            ),
            onPressed: busy ? null : () => unawaited(_remove(name)),
            child: Text(removing ? 'Removing…' : 'Remove'),
          ),
      ],
    );
  }

  List<Widget> _facts(AccountDevice device) {
    final fp = device.fingerprint, machineId = device.machineId;
    return [
      _Fact('Kind', device.isMachine ? 'Computer' : 'App'),
      _Fact('Added', fullDateTime(device.addedAt)),
      if (device.lastSeen case final seen?)
        _Fact('Last active', relativeAgo(seen, DateTime.now())),
      if (device.isMachine && machineId.isNotEmpty)
        _Fact(
          'Machine',
          machineId.substring(0, machineId.length < 8 ? machineId.length : 8),
        ),
      // Another of the person's devices said "It's mine" for it while it was new here.
      if (device.confirmedOn case final on?)
        _Fact(
          'Confirmed',
          'on ${on.trim().isEmpty ? 'another device' : on.trim()}',
          key: const Key('device-detail-confirmed'),
        ),
      const SizedBox(height: 14),
      if (fp.isNotEmpty) ...[
        FingerprintText(
          fp,
          large: true,
          copyKey: const Key('device-detail-copy'),
        ),
        const SizedBox(height: 8),
        Text(
          fingerprintHowToCompare(computer: device.isMachine),
          style: grid.AppType.body(
            color: grid.AppPalette.textSecondary,
            height: 1.4,
          ),
        ),
      ],
      if (device.suspended) ...[
        const SizedBox(height: 12),
        Text(
          'Not trusted here: added after this device’s list and another’s split. '
          'Review the list to trust it again.',
          key: const Key('device-detail-suspended'),
          style: grid.AppType.body(color: grid.AppPalette.warn, height: 1.4),
        ),
      ],
    ];
  }
}

class _Fact extends StatelessWidget {
  const _Fact(this.label, this.value, {super.key});

  final String label, value;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 6),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.baseline,
      textBaseline: TextBaseline.alphabetic,
      children: [
        SizedBox(
          width: 96,
          child: Text(
            label,
            style: grid.AppType.caption(color: grid.AppPalette.textSecondary),
          ),
        ),
        Expanded(
          child: Text(
            value,
            style: grid.AppType.body(color: grid.AppPalette.textPrimary),
          ),
        ),
      ],
    ),
  );
}
