import 'dart:async';
import 'dart:convert';

import '../core/local_key_value_store.dart';

/// How wide each agent's viewers are in List, by machine and agent, once the
/// person has dragged the divider: the viewers' block as a fraction of the
/// List's right side. Viewers are never in the saved layout, so this is the
/// List's own note, kept in this computer's small preferences store and never
/// synced. Modelled on `FinderRoots`.
class PaneListWidths {
  PaneListWidths(this._storage);

  static const storageKey = 'paneList.widths';

  /// Old entries go first once this many are kept: an agent stopped while
  /// the app was closed never says so here.
  static const capacity = 200;

  final LocalKeyValueStore? Function() _storage;
  final _blocks = <(String, String), double>{};
  Future<void>? _loading;
  var _loaded = false;

  /// Forgotten before [load] landed: what it reads must not bring them back.
  final _forgotten = <(String, String)>{};

  double? of(String machineId, String agentId) => _blocks[(machineId, agentId)];

  /// Reads the saved widths once. A width set or forgotten before it lands
  /// wins.
  Future<void> load() => _loading ??= _load().whenComplete(() {
    _loaded = true;
    _forgotten.clear();
  });

  Future<void> _load() async {
    final String? raw;
    try {
      raw = await _storage()?.read(storageKey);
    } catch (_) {
      return; // unreadable: every List opens at its default, nothing breaks
    }
    if (raw == null) return;
    final Object? entries;
    try {
      entries = jsonDecode(raw);
    } on FormatException {
      return;
    }
    if (entries is! List) return;
    // Widths set before the read landed are newer than the saved ones: they
    // win, and stay last so the oldest still go first past capacity.
    final newer = Map.of(_blocks);
    _blocks.clear();
    var dropped = false;
    for (final entry in entries) {
      if (entry is! Map) continue;
      final machine = entry['machineId'], agent = entry['agentId'];
      final block = entry['block'];
      if (machine is! String || agent is! String || block is! num) continue;
      final value = block.toDouble();
      if (!_usable(value)) continue;
      if (_forgotten.contains((machine, agent))) {
        dropped = true;
      } else {
        _blocks[(machine, agent)] = value;
      }
    }
    for (final MapEntry(:key, :value) in newer.entries) {
      _blocks.remove(key);
      _blocks[key] = value;
    }
    _trim();
    if (dropped) _save();
  }

  /// [block] outside (0, 1) is ignored: it could not be drawn, and NaN or
  /// infinity would make every later save fail to encode.
  void set(String machineId, String agentId, double block) {
    if (!_usable(block)) return;
    _blocks.remove((machineId, agentId));
    _blocks[(machineId, agentId)] = block;
    _trim();
    _save();
  }

  void forget(String machineId, String agentId) {
    if (!_loaded) {
      // It may still be in the saved note: the read leaves it out and writes
      // the note without it.
      _forgotten.add((machineId, agentId));
      unawaited(load());
    }
    if (_blocks.remove((machineId, agentId)) != null) _save();
  }

  static bool _usable(double block) => block > 0 && block < 1;

  void _trim() {
    while (_blocks.length > capacity) {
      _blocks.remove(_blocks.keys.first);
    }
  }

  Future<void> _save() async {
    // Written before the saved widths are read, the note would keep only this
    // run's.
    await load();
    final store = _storage();
    if (store == null) return;
    final value = jsonEncode([
      for (final MapEntry(key: (machine, agent), value: block)
          in _blocks.entries)
        {'machineId': machine, 'agentId': agent, 'block': block},
    ]);
    store.write(storageKey, value).catchError((Object _) {});
  }
}
