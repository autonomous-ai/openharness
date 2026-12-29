import 'dart:convert';

import '../core/local_key_value_store.dart';
import '../logging/app_log.dart';
import '../viewer/device_history.dart';

/// The removals by a device that was itself new when this app read them, until "Got it": the History
/// flags them red ([DeviceLogHistory.flagged]). The daemon says one once, so they are kept here, over a
/// restart, each under the id this computer had ([on]): it has another one under each account.
class RemovalsByNew {
  RemovalsByNew(this._store);

  final LocalKeyValueStore? _store;

  static const _key = 'device_removals_by_new', _most = 32;

  /// Oldest first.
  List<({String on, DeviceLogDeparted removal})> _held = [];

  /// Changes the record has not taken yet: made again on what it says, once it can be read.
  final _unread = <void Function()>[];
  bool _read = false;
  Future<void> _last = Future.value();

  Future<List<DeviceLogDeparted>> of(String on) async {
    await _change(null);
    return [
      for (final h in _held)
        if (h.on == on) h.removal,
    ];
  }

  Future<void> add(String on, DeviceLogDeparted removal) => _change(() {
    _drop(on, removal.pub);
    _held.add((on: on, removal: removal));
    if (_held.length > _most) _held.removeAt(0);
  });

  Future<void> close(String on, String pub) => _change(() => _drop(on, pub));

  void _drop(String on, String pub) =>
      _held.removeWhere((h) => h.on == on && h.removal.pub == pub);

  /// One at a time. What cannot be read is not written over, and holds here until it can.
  Future<void> _change(void Function()? change) =>
      _last = _last.then((_) async {
        if (change != null) change();
        try {
          if (!_read) {
            if (change != null) _unread.add(change);
            final record = _parse(await _store?.read(_key));
            _read = true;
            _held = record;
            for (final made in _unread) {
              made();
            }
            if (_unread.isEmpty) return;
            _unread.clear();
          } else if (change == null) {
            return;
          }
          await _store?.write(
            _key,
            jsonEncode([
              for (final h in _held) {...h.removal.toJson(), 'on': h.on},
            ]),
          );
        } catch (error) {
          appLog.warn(
            'devices',
            'the removals by a new device were not saved',
            error: error.runtimeType,
          );
        }
      });

  static List<({String on, DeviceLogDeparted removal})> _parse(String? raw) {
    if (raw == null) return [];
    final Object? record;
    try {
      record = jsonDecode(raw);
    } on FormatException {
      return [];
    }
    return [
      if (record is List)
        for (final h in record)
          if (h case {'on': final String on})
            if (DeviceLogDeparted.fromJson(h) case final removal?)
              (on: on, removal: removal),
    ];
  }
}
