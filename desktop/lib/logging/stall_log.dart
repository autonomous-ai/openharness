import 'dart:async';

import 'package:flutter/services.dart';

import '../core/runtime_platform.dart';
import '../core/test_run.dart';
import 'app_log.dart';
import 'log_file.dart';

/// Starts the Mac runner's stall line (`MainThreadStallLog.swift`, #6256):
/// when the main thread, which this app's Dart runs on, is held for over
/// 250 ms, a line in the app log says how long and where, written from a
/// thread of its own while main is still held.
///
/// macOS only; a test never starts it, as it would watch the test's own
/// thread and write into the real log folder.
void startStallLog() {
  if (!RuntimePlatform.isMacOS || kUnderTest) return;
  unawaited(
    const MethodChannel('harness/stall_log')
        .invokeMethod<void>('start', DailyLogFile.defaultDirectory.path)
        .catchError((Object error) {
          appLog.warn('stall', 'stall log · not started', error: error);
        }),
  );
}
