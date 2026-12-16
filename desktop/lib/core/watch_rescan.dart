import 'dart:async';

import 'package:flutter/widgets.dart';

import '../logging/app_log.dart';

/// What one rescan read: the [entries] it went through and how many of them
/// had [changed] without the watcher saying so.
typedef RescanCount = ({int entries, int changed});

/// Reads again what a lost file-system event would have left stale.
typedef WatchRescan = Future<RescanCount> Function();

/// A directory watch can lose a change and never say so. Under fseventsd load
/// raw FSEvents lost 14 of 30 writes for 180 s on a Mac Studio, and Dart's
/// macOS watcher drops the flag that marks a loss (#5528). So each watcher also
/// registers a rescan, and the app runs them when its window comes to the
/// front: what someone is about to look at is read again first.
class WatchRescans {
  final _rescans = <WatchRescan>[];
  Future<void>? _running;
  bool _again = false;

  /// Adds [rescan] until the returned function is called.
  void Function() add(WatchRescan rescan) {
    _rescans.add(rescan);
    return () => _rescans.remove(rescan);
  }

  /// Runs a pass each time the window comes to the front, until the returned
  /// listener is disposed.
  AppLifecycleListener followFocus() =>
      AppLifecycleListener(onResume: () => unawaited(run()));

  /// Runs every rescan once. A call while a pass runs asks for one more pass
  /// after it, however many calls come, and completes with that pass.
  Future<void> run() {
    if (_running case final running?) {
      _again = true;
      return running;
    }
    return _running = _passes();
  }

  Future<void> _passes() async {
    try {
      do {
        _again = false;
        await _pass();
      } while (_again);
    } finally {
      _running = null;
    }
  }

  Future<void> _pass() async {
    final rescans = List.of(_rescans);
    if (rescans.isEmpty) return;
    final clock = Stopwatch()..start();
    var entries = 0, changed = 0, failed = 0;
    await Future.wait([
      for (final rescan in rescans)
        rescan().then(
          (count) {
            entries += count.entries;
            changed += count.changed;
          },
          onError: (Object failure) {
            failed++;
            appLog.warn('watch', 'rescan failed: ${failure.runtimeType}');
          },
        ),
    ]);
    final ms = clock.elapsedMilliseconds;
    // Every focus change runs a pass; only one that found a missed change,
    // failed or took long is worth a line.
    if (changed > 0 || failed > 0 || ms >= 100) {
      appLog.info(
        'watch',
        'rescan watchers=${rescans.length} entries=$entries changed=$changed '
            'failed=$failed ms=$ms',
      );
    }
  }
}

/// The app's one set of rescans: the Finder tiles, the keyboard config and
/// the local agents' Git metadata each add theirs.
final watchRescans = WatchRescans();
