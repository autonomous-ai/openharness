import 'dart:async';

import 'package:flutter/services.dart';

/// Whether this computer's session is locked, and each lock and unlock.
abstract interface class SessionLock {
  /// Locked now, or null where nothing says.
  Future<bool?> locked();

  /// True at each lock, false at each unlock.
  Stream<bool> get changes;
}

/// The session lock as the runner hears it, on `harness/session_lock`.
class ChannelSessionLock implements SessionLock {
  ChannelSessionLock([
    this._channel = const MethodChannel('harness/session_lock'),
  ]);

  // ignore: unused_field
  final MethodChannel _channel;

  @override
  Future<bool?> locked() async => null;

  @override
  Stream<bool> get changes => const Stream.empty();
}
