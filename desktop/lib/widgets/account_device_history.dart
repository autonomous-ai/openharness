import 'dart:async';

import 'package:flutter/material.dart';

import '../core/relative_time.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/widgets/app_dialog.dart';
import '../state/app_state.dart';
import '../state/machine_devices.dart' show deviceUnsavedMessage;
import '../theme/app_theme.dart';
import '../viewer/device_history.dart';
import 'account_device_detail.dart';

/// Machines ▸ History… — every device added to or removed from the account, newest
/// first, as this end verified the log. A device that was removed stays in it, named as it was.
Future<void> showAccountDeviceHistory(BuildContext context, AppNotifier app) =>
    showAppDialog<void>(
      context: context,
      builder: (context) => AccountDeviceHistory(app: app),
    );

class AccountDeviceHistory extends StatefulWidget {
  const AccountDeviceHistory({super.key, required this.app});

  final AppNotifier app;

  @override
  State<AccountDeviceHistory> createState() => _AccountDeviceHistoryState();
}

class _AccountDeviceHistoryState extends State<AccountDeviceHistory> {
  /// What is on screen, and the last that was read.
  DeviceLogHistory? _history, _read;
  bool _failed = false;

  /// The last "Got it" could not be saved.
  bool _unsaved = false;

  /// [AppNotifier.devicesRevision] when the last read began, and whether one is out.
  int _revision = 0;
  bool _reading = false;

  /// The flags "Got it" took off here ([_id], and whether it was the red one): gone at once, whatever the
  /// read after it takes.
  final Set<(Object, bool)> _closed = {};

  /// Removals read while the list was frozen are outside its order: one's seq can be another row's.
  static Object _id(DevLogHistoryRow r) => (r.seq, r.op, r.pub, r.whileFrozen);

  AppNotifier get _app => widget.app;

  @override
  void initState() {
    super.initState();
    _app.addListener(_changed);
    unawaited(_load());
  }

  @override
  void dispose() {
    _app.removeListener(_changed);
    super.dispose();
  }

  void _changed() {
    if (_app.devicesRevision != _revision) unawaited(_load());
  }

  /// Reads the history, and again while the devices changed meanwhile. What is on screen stays until
  /// the read lands, and when it fails, with the removals this app itself keeps.
  Future<void> _load() async {
    if (_reading) return;
    _reading = true;
    do {
      _revision = _app.devicesRevision;
      DeviceLogHistory? history;
      try {
        history = await _app.loadDeviceHistory();
      } catch (_) {
        // Said below.
      }
      final failed = history == null;
      if (history == null) {
        final held = await _app.heldDeviceRemovals();
        if (_read != null || held.isNotEmpty) {
          history = DeviceLogHistory.flagged(
            _read?.rows ?? const [],
            complete: false,
            byNew: held,
          );
        }
      } else {
        _read = history;
      }
      if (!mounted) return;
      setState(() {
        _history = history;
        _failed = failed;
      });
    } while (_app.devicesRevision != _revision);
    _reading = false;
  }

  void _retry() {
    setState(() => _failed = false);
    unawaited(_load());
  }

  void _open(String pub) => unawaited(
    showAccountDeviceDetail(
      context,
      _app,
      pub: pub,
      machineId:
          _history!.rows
              .where((r) => r.pub == pub && r.kind == 'machine')
              .firstOrNull
              ?.machineId ??
          '',
    ),
  );

  /// The one a red removal is about: who signed it while that one is new, as only it vouches for the
  /// other; else who told of it, when that is the one to doubt and it is still on the account.
  String _toReview(DevLogHistoryRow row) {
    final signer = row.by!.pub, told = row.toldBy;
    final here = _history!.rows.where((r) => r.active);
    return told != null &&
            told.flagged &&
            here.any((r) => r.pub == told.pub) &&
            !here.any((r) => r.pub == signer && r.pending)
        ? told.pub
        : signer;
  }

  Widget _row(DevLogHistoryRow row) {
    final red =
        _history!.red.contains(row) && !_closed.contains((_id(row), true));
    final left =
        row.pending && !row.active && !_closed.contains((_id(row), false));
    return _HistoryRow(
      key: ValueKey(_id(row)),
      row: row,
      red: red,
      left: left,
      onOpen: row.active ? () => _open(row.pub) : null,
      onReview: red ? () => _open(_toReview(row)) : null,
      onGotIt: red || (left && (row.op == 'removed' || row.op == 'signedOut'))
          ? () => unawaited(_gotIt(row, red: red, left: left))
          : null,
    );
  }

  Future<void> _gotIt(
    DevLogHistoryRow row, {
    required bool red,
    required bool left,
  }) async {
    // It has the flag on each of its rows.
    final leftRows = [
      if (left)
        for (final other in _history!.rows)
          if (other.pub == row.pub) (_id(other), false),
    ];
    setState(() {
      _unsaved = false;
      _closed.addAll([if (red) (_id(row), true), ...leftRows]);
    });
    if (red) unawaited(_app.dismissDeviceRemoval(row.pub));
    if (!left || await _app.dismissDeparted(row.pub) || !mounted) return;
    setState(() {
      _unsaved = true;
      _closed.removeAll(leftRows);
    });
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final history = _history;
    final Widget body;
    if (history == null && !_failed) {
      body = Text(
        'Loading…',
        style: grid.AppType.body(color: grid.AppPalette.textSecondary),
      );
    } else {
      body = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (_unsaved)
            Text(
              deviceUnsavedMessage,
              key: const Key('device-history-unsaved'),
              style: grid.AppType.body(color: AppColors.danger),
            ),
          for (final row in history?.rows ?? const <DevLogHistoryRow>[])
            _row(row),
          if (history != null && history.rows.isEmpty && history.complete)
            Text(
              'No history yet.',
              key: const Key('device-history-empty'),
              style: grid.AppType.body(color: grid.AppPalette.textSecondary),
            ),
          if (_failed) ...[
            Text(
              'Couldn’t load the history. Try again.',
              key: const Key('device-history-error'),
              style: grid.AppType.body(color: AppColors.danger),
            ),
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerLeft,
              child: OutlinedButton(
                key: const Key('device-history-retry'),
                onPressed: _retry,
                child: const Text('Try again'),
              ),
            ),
          ] else if (history != null && !history.complete)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                'Older history needs a connection.',
                key: const Key('device-history-incomplete'),
                style: grid.AppType.body(color: grid.AppPalette.textSecondary),
              ),
            ),
        ],
      );
    }
    return AlertDialog(
      title: const Text('Device history'),
      content: SizedBox(
        width: 460,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'Every device added to or removed from your account, newest first, as this device verified it.',
                style: grid.AppType.body(
                  color: grid.AppPalette.textSecondary,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: 14),
              body,
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          key: const Key('device-history-close'),
          onPressed: () => Navigator.pop(context),
          style: TextButton.styleFrom(
            foregroundColor: grid.AppPalette.textSecondary,
            overlayColor: grid.AppSurface.hoverFill,
          ),
          child: const Text('Close'),
        ),
      ],
    );
  }
}

class _HistoryRow extends StatelessWidget {
  const _HistoryRow({
    super.key,
    required this.row,
    required this.red,
    required this.left,
    required this.onOpen,
    required this.onReview,
    required this.onGotIt,
  });

  final DevLogHistoryRow row;

  /// Removed by a new device, and nobody closed that yet.
  final bool red;

  /// It was new and is gone again, and nobody said they saw it.
  final bool left;
  final VoidCallback? onOpen;
  final VoidCallback? onReview;
  final VoidCallback? onGotIt;

  @override
  Widget build(BuildContext context) {
    final when = fullDateTime(signedTime(row.at));
    final what = row.kind == 'machine' ? 'Computer' : 'App';
    final detail =
        '$when · $what${row.fingerprint.isEmpty ? '' : ' · ${row.fingerprint}'}';
    final sentence = historySentence(row);
    final content = Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // The flags go under a sentence that leaves them no room.
          Wrap(
            spacing: 6,
            runSpacing: 2,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(
                sentence,
                style: grid.AppType.body(color: grid.AppPalette.textPrimary),
              ),
              if (row.thisDevice)
                Text(
                  '(this device)',
                  style: grid.AppType.caption(
                    color: grid.AppPalette.textSecondary,
                  ),
                ),
              if (red) _Flag('Removed by a new device', AppColors.danger),
              if (row.pending && row.active) _Flag('New', grid.AppPalette.warn),
              if (left) _Flag('Left before you looked', grid.AppPalette.warn),
            ],
          ),
          Text(
            detail,
            style: grid.AppType.caption(color: grid.AppPalette.textSecondary),
          ),
        ],
      ),
    );
    // A device still on the account opens its page — by keyboard too (Tab, then Enter or Space).
    final body = onOpen == null
        ? content
        : InkWell(
            onTap: onOpen,
            borderRadius: BorderRadius.circular(4),
            hoverColor: grid.AppSurface.hoverFill,
            child: content,
          );
    if (onReview == null && onGotIt == null) return body;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        body,
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Wrap(
            spacing: 6,
            children: [
              for (final (label, onPressed) in [
                ('Review', onReview),
                ('Got it', onGotIt),
              ])
                if (onPressed != null)
                  TextButton(
                    onPressed: onPressed,
                    child: Text(label, semanticsLabel: '$label: $sentence'),
                  ),
            ],
          ),
        ),
      ],
    );
  }
}

class _Flag extends StatelessWidget {
  const _Flag(this.text, this.color);

  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => DecoratedBox(
    decoration: BoxDecoration(
      color: color.withValues(alpha: 0.12),
      borderRadius: BorderRadius.circular(4),
    ),
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      child: Text(text, style: grid.AppType.caption(color: color)),
    ),
  );
}
