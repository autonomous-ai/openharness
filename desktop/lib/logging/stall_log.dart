import 'dart:async';

import 'package:flutter/services.dart';

import '../core/runtime_platform.dart';
import '../core/test_run.dart';
import 'app_log.dart';
import 'log_file.dart';

const _channel = MethodChannel('harness/stall_log');

final appStallWatch = StallWatch();

class StallWatch {
  bool _running = false;
  bool get running => _running;
  void Function(int ms, String place)? onVisibleStall;

  Future<void> start(String directory) async {
    // A completion can arrive before the reply, even if the reply fails.
    _channel.setMethodCallHandler(_handleCall);
    try {
      await _channel.invokeMethod<void>('start', directory);
      _running = true;
    } catch (error) {
      appLog.warn('stall', 'stall log · not started', error: error);
    }
  }

  Future<void> _handleCall(MethodCall call) async {
    if (call.method != 'stall') return;
    if (call.arguments
        case {'ms': int ms, 'place': String place, 'visible': bool visible}
        when ms >= 0) {
      _running = true;
      if (visible) onVisibleStall?.call(ms, place);
    }
  }
}

/// Starts the Mac runner's stall line (`MainThreadStallLog.swift`, #6256):
/// when the main thread, which this app's Dart runs on, is held for over
/// 250 ms, a line in the app log says how long and where, written from a
/// thread of its own while main is still held.
///
/// macOS only; a test never starts it, as it would watch the test's own
/// thread and write into the real log folder.
void startStallLog() {
  if (!RuntimePlatform.isMacOS || kUnderTest) return;
  unawaited(appStallWatch.start(DailyLogFile.defaultDirectory.path));
}
