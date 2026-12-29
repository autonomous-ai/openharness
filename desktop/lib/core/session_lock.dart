import 'dart:async';

import 'package:flutter/services.dart';

import '../logging/app_log.dart';

/// Whether this computer's session is locked, and each lock and unlock: the
/// person stepping away and coming back (#5553).
abstract interface class SessionLock {
  /// Locked now, or null where nothing says: no lock source, as on Linux.
  Future<bool?> locked();

  /// True at each lock, false at each unlock.
  Stream<bool> get changes;
}

/// The session lock as the runner hears it, on `harness/session_lock`:
/// `SessionLock.swift` on macOS, `session_lock.cpp` on Windows. Linux's runner
/// has no such channel, so there it says nothing.
class ChannelSessionLock implements SessionLock {
  ChannelSessionLock([
    this._channel = const MethodChannel('harness/session_lock'),
  ]);

  final MethodChannel _channel;

  /// Whether `session lock · not heard` was logged: once is enough.
  bool _notHeardSaid = false;

  /// The runner's calls are heard only while someone listens.
  late final _changes = StreamController<bool>.broadcast(
    onListen: () => _channel.setMethodCallHandler(_heard),
    onCancel: () => _channel.setMethodCallHandler(null),
  );

  Future<void> _heard(MethodCall call) async {
    switch (call.method) {
      case 'locked':
        _changes.add(true);
      case 'unlocked':
        _changes.add(false);
    }
  }

  @override
  Future<bool?> locked() async {
    try {
      return await _channel.invokeMethod<bool>('state');
    } on MissingPluginException {
      return null;
    } on PlatformException catch (error) {
      // The Windows runner, while the session refuses its registration
      // (`session_lock.cpp`): no lock or unlock would be heard.
      if (error.code == 'not_heard' && !_notHeardSaid) {
        _notHeardSaid = true;
        appLog.warn('devices', 'session lock · not heard');
      }
      return null;
    }
  }

  @override
  Stream<bool> get changes => _changes.stream;
}
