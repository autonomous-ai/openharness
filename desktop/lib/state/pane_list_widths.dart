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

  double? of(String machineId, String agentId) => _blocks[(machineId, agentId)];

  /// Reads the saved widths once. A width set before it lands wins.
  Future<void> load() => _loading ??= _load();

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
    for (final entry in entries) {
      if (entry is! Map) continue;
      final machine = entry['machineId'], agent = entry['agentId'];
      final block = entry['block'];
      if (machine is! String || agent is! String || block is! num) continue;
      final value = block.toDouble();
      if (_usable(value)) _blocks.putIfAbsent((machine, agent), () => value);
    }
  }

  /// [block] outside (0, 1) is ignored: it could not be drawn, and NaN or
  /// infinity would make every later save fail to encode.
  void set(String machineId, String agentId, double block) {
    if (!_usable(block)) return;
    _blocks.remove((machineId, agentId));
    _blocks[(machineId, agentId)] = block;
    while (_blocks.length > capacity) {
      _blocks.remove(_blocks.keys.first);
    }
    _save();
  }

  void forget(String machineId, String agentId) {
    if (_blocks.remove((machineId, agentId)) != null) _save();
  }

  /// A chat that became another agent (Change agent) keeps its width.
  void move(String machineId, String from, String to) {
    final block = _blocks.remove((machineId, from));
    if (block != null) set(machineId, to, block);
  }

  static bool _usable(double block) => block > 0 && block < 1;

  void _save() {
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
