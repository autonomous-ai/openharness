import 'dart:async';

import 'package:flutter/material.dart';

import 'package:harness_mobile/core/relative_time.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_history.dart';

import 'devices_page.dart' show openDeviceFromLog;
import 'tty.dart';
import 'tty_controls.dart';

/// Settings ▸ Your devices ▸ History — every device added to or removed from the account, newest
/// first, as this phone verified it. An active device opens its page. A removal by a new device, and a
/// device that left before anyone looked, are flagged on their rows until "Got it".
class DeviceHistoryPage extends StatefulWidget {
  const DeviceHistoryPage({super.key, required this.notifier});

  final AppNotifier notifier;

  @override
  State<DeviceHistoryPage> createState() => _DeviceHistoryPageState();
}

class _DeviceHistoryPageState extends State<DeviceHistoryPage> {
  DeviceLogHistory? _history;
  bool _failed = false;

  /// [AppNotifier.devicesRevision] as of the last read, and the read in flight: the page re-reads when
  /// the log changes under it (a device joins, or goes), and only the newest read is shown.
  int _revision = 0;
  int _loads = 0;

  AppNotifier get _app => widget.notifier;

  /// The flags "Got it" took off here ([_id], and whether it was the red one): gone at once, whatever the
  /// read after it takes.
  final Set<(Object, bool)> _closed = {};

  /// Removals read while the list was frozen are outside its order: one's seq can be another row's.
  static Object _id(DevLogHistoryRow r) => (r.seq, r.op, r.pub, r.whileFrozen);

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
    if (_app.devicesRevision != _revision) unawaited(_load(quiet: true));
  }

  /// [quiet]: a refresh keeps what is on screen until the new read lands (and keeps it if that fails).
  Future<void> _load({bool quiet = false}) async {
    _revision = _app.devicesRevision;
    final load = ++_loads;
    if (!quiet) setState(() => _failed = false);
    try {
      final history = await _app.deviceHistory();
      if (!mounted || load != _loads) return;
      setState(() {
        _history = history;
        _failed = false;
      });
    } catch (_) {
      // A refresh that fails keeps what is on screen; with nothing on screen yet, it says so.
      if (mounted && load == _loads && (!quiet || _history == null)) {
        setState(() => _failed = true);
      }
    }
  }

  void _open(String pub) =>
      unawaited(openDeviceFromLog(Navigator.of(context), _app, pub));

  void _gotIt(DevLogHistoryRow r, {required bool red, required bool left}) {
    setState(
      () => _closed.addAll([
        if (red) (_id(r), true),
        // It has the flag on each of its rows.
        if (left)
          for (final other in _history!.rows)
            if (other.pub == r.pub) (_id(other), false),
      ]),
    );
    if (red) unawaited(_app.dismissDeviceRemoval(r.pub));
    if (left) unawaited(_app.dismissDeparted(r.pub));
  }

  /// The one a red removal is about: who signed it while that one is new, as only it vouches for the
  /// other; else who told of it, when that is the one to doubt and it is still on the account.
  String _toReview(DevLogHistoryRow r) {
    final signer = r.by!.pub, told = r.toldBy;
    final here = _history!.rows.where((o) => o.active);
    return told != null &&
            told.flagged &&
            here.any((o) => o.pub == told.pub) &&
            !here.any((o) => o.pub == signer && o.pending)
        ? told.pub
        : signer;
  }

  Widget _row(DevLogHistoryRow r) {
    final red = _history!.red.contains(r) && !_closed.contains((_id(r), true));
    final left = r.pending && !r.active && !_closed.contains((_id(r), false));
    return _HistoryRow(
      key: ValueKey(_id(r)),
      sentence: historySentence(r),
      when: fullDateTime(signedTime(r.at)),
      fingerprint: r.fingerprint,
      red: red,
      flag: left
          ? 'Left before you looked'
          : r.pending && r.active
          ? 'New'
          : null,
      thisDevice: r.thisDevice,
      onTap: r.active && !r.thisDevice ? () => _open(r.pub) : null,
      onReview: red ? () => _open(_toReview(r)) : null,
      onGotIt: red || (left && (r.op == 'removed' || r.op == 'signedOut'))
          ? () => _gotIt(r, red: red, left: left)
          : null,
    );
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final tty = Tty.of(context);
    final history = _history;
    return Scaffold(
      backgroundColor: tty.ground,
      body: SafeArea(
        bottom: false,
        child: ListView(
          padding: EdgeInsets.fromLTRB(
            Tty.origin,
            12,
            Tty.origin,
            MediaQuery.paddingOf(context).bottom + 24,
          ),
          children: [
            const TtyText(
              'Device history',
              size: TtySize.title,
              weight: FontWeight.w600,
            ),
            const SizedBox(height: 8),
            Text(
              'Every device added to or removed from your account, newest first, as this device verified it.',
              style: tty.style(color: tty.dim),
            ),
            const SizedBox(height: 12),
            if (_failed)
              Row(
                children: [
                  Expanded(
                    child: Text(
                      'Couldn’t load the history. Try again.',
                      key: const Key('device-history-failed'),
                      style: tty.style(color: tty.red),
                    ),
                  ),
                  TextButton(
                    onPressed: () => unawaited(_load()),
                    child: const Text('Try again'),
                  ),
                ],
              )
            else if (history != null) ...[
              for (final r in history.rows) _row(r),
              if (history.rows.isEmpty && history.complete)
                Text(
                  'No history yet.',
                  key: const Key('device-history-empty'),
                  style: tty.style(),
                ),
              if (!history.complete) ...[
                const SizedBox(height: 8),
                Text(
                  'Older history needs a connection.',
                  key: const Key('device-history-incomplete'),
                  style: tty.style(color: tty.dim),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

class _HistoryRow extends StatelessWidget {
  const _HistoryRow({
    super.key,
    required this.sentence,
    required this.when,
    required this.fingerprint,
    required this.red,
    required this.flag,
    required this.thisDevice,
    this.onTap,
    this.onReview,
    this.onGotIt,
  });

  final String sentence;
  final String when;
  final String fingerprint;

  /// Removed by a device nobody had looked at.
  final bool red;
  final String? flag;
  final bool thisDevice;
  final VoidCallback? onTap;
  final VoidCallback? onReview;
  final VoidCallback? onGotIt;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final tty = Tty.of(context);
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        // The flag sits under the date, not beside the sentence: a long one ("Left before you looked")
        // would squeeze the sentence into a column.
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              thisDevice ? '$sentence (this device)' : sentence,
              style: tty.style(),
            ),
            const SizedBox(height: 2),
            Text(
              fingerprint.isEmpty ? when : '$when · $fingerprint',
              style: tty.style(color: tty.dim),
            ),
            if (red) ...[
              const SizedBox(height: 2),
              Text('Removed by a new device', style: tty.style(color: tty.red)),
            ],
            if (flag != null) ...[
              const SizedBox(height: 2),
              Text(
                flag!,
                key: const Key('device-history-flag'),
                style: tty.style(color: tty.yellow),
              ),
            ],
            // Wraps: at large text the two do not fit beside each other.
            if (onReview != null || onGotIt != null)
              Wrap(
                spacing: 16,
                children: [
                  for (final (label, onPressed) in [
                    ('Review', onReview),
                    ('Got it', onGotIt),
                  ])
                    if (onPressed != null)
                      TextButton(
                        // Its label in line with the row's text.
                        style: TextButton.styleFrom(
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(44, 44),
                          alignment: Alignment.centerLeft,
                        ),
                        onPressed: onPressed,
                        child: Text(label),
                      ),
                ],
              ),
          ],
        ),
      ),
    );
  }
}
