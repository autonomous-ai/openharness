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
/// How long after a pass ends a focus skips its own: switching windows
/// quickly must not stack passes that take most of a second on a big tree.
const kRescanQuiet = Duration(seconds: 5);

class WatchRescans {
  WatchRescans({DateTime Function()? now}) : _now = now ?? DateTime.now;

  final DateTime Function() _now;
  final _rescans = <WatchRescan>[];
  Future<void>? _running;
  DateTime? _lastEnded;

  /// Adds [rescan] until the returned function is called.
  void Function() add(WatchRescan rescan) {
    _rescans.add(rescan);
    return () => _rescans.remove(rescan);
  }

  /// Runs a pass each time the window comes to the front, until the returned
  /// listener is disposed.
  AppLifecycleListener followFocus() =>
      AppLifecycleListener(onResume: () => unawaited(focused()));

  /// The window came to the front: a pass, unless one runs (it absorbs this)
  /// or the last ended less than [kRescanQuiet] ago.
  Future<void> focused() {
    final last = _lastEnded;
    if (_running == null &&
        last != null &&
        _now().difference(last) < kRescanQuiet) {
      return Future.value();
    }
    return run();
  }

  /// Runs every rescan once, or joins the pass already running.
  Future<void> run() => _running ??= _pass().whenComplete(() {
    _running = null;
    _lastEnded = _now();
  });

  Future<void> _pass() async {
    final rescans = List.of(_rescans);
    if (rescans.isEmpty) return;
    final clock = Stopwatch()..start();
    var entries = 0, changed = 0, failed = 0;
    // One after another: run together, a Finder's `git status` and the Git
    // metadata reads held the UI isolate up to 33 ms; apart, each stays under
    // a frame (#5528).
    for (final rescan in rescans) {
      try {
        final count = await rescan();
        entries += count.entries;
        changed += count.changed;
      } catch (failure) {
        failed++;
        appLog.warn('watch', 'rescan failed: ${failure.runtimeType}');
      }
    }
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
