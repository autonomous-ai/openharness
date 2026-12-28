import 'dart:async';

import 'package:flutter/material.dart';

import '../core/relative_time.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/widgets/app_dialog.dart';
import '../shared/widgets/fingerprint_text.dart';
import '../state/account_devices.dart';
import '../state/app_state.dart';
import '../state/machine_devices.dart'
    show deviceUnsavedMessage, removalAskedMessage;
import '../theme/app_theme.dart';

/// What removing a device does, said in the confirm and nowhere else so the two entry points (the list
/// row and the detail) cannot word it differently.
const removeDeviceDetail =
    'It stops reaching your machines on every device, and is signed out. '
    'Signing in on it again adds it back as a new device.';

/// A yes/no question in the app's dialog. True only on the confirming button.
Future<bool> confirmDeviceAction(
  BuildContext context,
  String title,
  String detail,
  String action, {
  bool destructive = false,
}) async =>
    await showAppDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: SizedBox(
          width: 360,
          child: Text(detail, style: grid.AppType.body(height: 1.4)),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            style: TextButton.styleFrom(
              foregroundColor: grid.AppPalette.textSecondary,
              overlayColor: grid.AppSurface.hoverFill,
            ),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('account-device-confirm'),
            style: destructive
                ? FilledButton.styleFrom(
                    backgroundColor: grid.AppPalette.dangerFill,
                    overlayColor: const Color(0x1FFFFFFF),
                  )
                : null,
            onPressed: () => Navigator.pop(context, true),
            child: Text(action),
          ),
        ],
      ),
    ) ??
    false;

/// One device in full: its facts, its whole key code to compare on that device, and what to do about
/// it.
Future<void> showAccountDeviceDetail(
  BuildContext context,
  AppNotifier app, {
  required String pub,
}) => showAppDialog<void>(
  context: context,
  builder: (context) => _AccountDeviceDetail(app: app, pub: pub),
);

class _AccountDeviceDetail extends StatefulWidget {
  const _AccountDeviceDetail({required this.app, required this.pub});

  final AppNotifier app;
  final String pub;

  @override
  State<_AccountDeviceDetail> createState() => _AccountDeviceDetailState();
}

class _AccountDeviceDetailState extends State<_AccountDeviceDetail> {
  AccountDevice? _device;
  AccountDevices? _list;

  /// What it was called when it was last on the list.
  String _name = 'this device';
  bool _loading = true, _failed = false, _saving = false;
  int _revision = 0;
  bool _removing = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    widget.app.addListener(_changed);
    unawaited(_load());
  }

  @override
  void dispose() {
    widget.app.removeListener(_changed);
    super.dispose();
  }

  void _changed() {
    if (widget.app.devicesRevision != _revision) unawaited(_load());
  }

  /// Read again as the account's devices change. One that is gone says so; a list that cannot be read
  /// changes nothing on screen, and says so when nothing is.
  Future<void> _load() async {
    final revision = _revision = widget.app.devicesRevision;
    AccountDevices? devices;
    try {
      devices = await widget.app.loadDevices();
    } catch (_) {
      devices = null;
    }
    if (!mounted || revision != _revision) return;
    setState(() {
      _loading = false;
      _failed = devices == null;
      if (devices != null) {
        _list = devices;
        _device = devices.devices.where((d) => d.pub == widget.pub).firstOrNull;
        final name = _device?.label.trim() ?? '';
        if (name.isNotEmpty) _name = name;
      }
    });
  }

  Future<void> _remove(String name) async {
    final confirmed = await confirmDeviceAction(
      context,
      'Remove $name?',
      removeDeviceDetail,
      'Remove',
      destructive: true,
    );
    if (!confirmed || !mounted) return;
    setState(() {
      _removing = true;
      _error = null;
    });
    final error = await widget.app.removeDevice(
      widget.pub,
      machineId: _device?.machineId ?? '',
    );
    if (!mounted) return;
    if (error == null) {
      Navigator.pop(context);
      return;
    }
    setState(() {
      _removing = false;
      // Said for as long as the list leaves it open.
      if (error == AppNotifier.removalUnconfirmed) return;
      _error = 'Couldn’t remove $name ($error). Try again.';
    });
  }

  Future<void> _mine() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    final saved = await widget.app.dismissNewDevice(
      widget.pub,
      liftSuspension: _device?.suspended == true,
    );
    if (!mounted) return;
    if (saved) {
      // Closed while it was being saved: what is under it stays.
      if (ModalRoute.of(context)?.isCurrent ?? false) Navigator.pop(context);
      return;
    }
    setState(() {
      _saving = false;
      _error = deviceUnsavedMessage;
    });
  }

  void _retry() {
    setState(() => _loading = true);
    unawaited(_load());
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final device = _device;
    final closeButton = TextButton(
      key: const Key('device-detail-close'),
      onPressed: () => Navigator.pop(context),
      style: TextButton.styleFrom(
        foregroundColor: grid.AppPalette.textSecondary,
        overlayColor: grid.AppSurface.hoverFill,
      ),
      child: const Text('Close'),
    );
    if (device == null) {
      final asked =
          !_loading && !_failed && widget.app.removalAsked(widget.pub, _list);
      return AlertDialog(
        title: const Text('Device'),
        content: SizedBox(
          width: 420,
          child: Text(
            _loading
                ? 'Loading…'
                : _failed
                ? 'Couldn’t load this device. Try again.'
                : asked
                ? removalAskedMessage(_name)
                : 'This device is no longer on your account.',
            key: const Key('device-detail-gone'),
            style: grid.AppType.body(
              color: asked
                  ? grid.AppPalette.warn
                  : grid.AppPalette.textSecondary,
            ),
          ),
        ),
        actions: [
          closeButton,
          if (_failed && !_loading)
            TextButton(
              key: const Key('device-detail-retry'),
              onPressed: _retry,
              child: const Text('Try again'),
            ),
        ],
      );
    }
    final name = device.label.trim().isEmpty
        ? 'Unnamed device'
        : device.label.trim();
    final isMachine = device.isMachine;
    final waits = widget.app.waitsForLink(device);
    final fp = device.fingerprint;
    final machineId = device.machineId;
    final lastSeen = device.lastSeen;
    final now = DateTime.now();
    return AlertDialog(
      title: Text(name),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _Fact('Kind', isMachine ? 'Computer' : 'App'),
              _Fact('Added', fullDateTime(device.addedAt)),
              if (lastSeen != null)
                _Fact('Last active', relativeAgo(lastSeen, now)),
              if (isMachine && machineId.isNotEmpty)
                _Fact(
                  'Machine',
                  machineId.substring(
                    0,
                    machineId.length < 8 ? machineId.length : 8,
                  ),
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
                  fingerprintHowToCompare(computer: isMachine),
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
                  style: grid.AppType.body(
                    color: grid.AppPalette.warn,
                    height: 1.4,
                  ),
                ),
              ],
              if (waits) ...[
                const SizedBox(height: 12),
                Text(
                  device.waitsSentence(name),
                  style: grid.AppType.body(color: grid.AppPalette.warn),
                ),
              ],
              if (_error == null &&
                  !_removing &&
                  widget.app.removalAsked(widget.pub, _list)) ...[
                const SizedBox(height: 12),
                Text(
                  removalAskedMessage(name),
                  key: const Key('device-detail-asked'),
                  style: grid.AppType.body(color: grid.AppPalette.warn),
                ),
              ],
              if (_error case final error?) ...[
                const SizedBox(height: 12),
                Text(
                  error,
                  key: const Key('device-detail-error'),
                  // A failure to remove is red; only a state to review again is amber.
                  style: grid.AppType.body(color: AppColors.danger),
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        closeButton,
        if (device.pending && !device.self && !waits)
          TextButton(
            key: const Key('device-detail-mine'),
            onPressed: _removing || _saving ? null : () => unawaited(_mine()),
            child: const Text('It’s mine'),
          ),
        if (!device.self)
          FilledButton(
            key: const Key('device-detail-remove'),
            style: FilledButton.styleFrom(
              backgroundColor: grid.AppPalette.dangerFill,
              overlayColor: const Color(0x1FFFFFFF),
            ),
            onPressed: _removing || _saving
                ? null
                : () => unawaited(_remove(name)),
            child: Text(_removing ? 'Removing…' : 'Remove'),
          ),
      ],
    );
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
