import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/state/pane_list_widths.dart';

import 'swarm_state_test.dart' show MemoryStore, createApp;

class _MemoryStore implements LocalKeyValueStore {
  final values = <String, String>{};

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;

  @override
  Future<void> delete(String key) async => values.remove(key);
}

class _UnreadableStore extends _MemoryStore {
  @override
  Future<String?> read(String key) async => throw StateError('locked');
}

void main() {
  late _MemoryStore store;
  PaneListWidths widths() => PaneListWidths(() => store);

  setUp(() => store = _MemoryStore());

  test(
    'a width set is read back by the next run, and a forgotten one is not',
    () async {
      widths()
        ..set('m', 'a', 0.55)
        ..set('m', 'b', 0.4)
        ..forget('m', 'b');
      await pumpEventQueue();
      final next = widths();
      await next.load();
      expect(next.of('m', 'a'), 0.55);
      expect(next.of('m', 'b'), isNull);
    },
  );

  test(
    'a width set again becomes the newest, and the oldest go past capacity',
    () async {
      final full = widths();
      for (var i = 0; i <= 200; i++) {
        full.set('m', '$i', 0.5);
      }
      expect(full.of('m', '0'), isNull);
      expect(full.of('m', '1'), 0.5);
      expect(full.of('m', '200'), 0.5);

      store = _MemoryStore();
      final kept = widths();
      for (var i = 0; i < 200; i++) {
        kept.set('m', '$i', 0.5);
      }
      kept
        ..set('m', '0', 0.6)
        ..set('m', '200', 0.5);
      expect(kept.of('m', '0'), 0.6);
      expect(kept.of('m', '1'), isNull);
      expect(kept.of('m', '200'), 0.5);

      await pumpEventQueue();
      final next = widths();
      await next.load();
      expect(next.of('m', '0'), 0.6);
      expect(next.of('m', '1'), isNull);
      expect(next.of('m', '2'), 0.5);
      expect(next.of('m', '200'), 0.5);
    },
  );

  test('a moved width is the new agent\'s', () async {
    final kept = widths()
      ..set('m', 'old', 0.45)
      ..set('m', 'other', 0.6)
      ..move('m', 'old', 'new');
    expect(kept.of('m', 'old'), isNull);
    expect(kept.of('m', 'new'), 0.45);
    expect(kept.of('m', 'other'), 0.6);
    await pumpEventQueue();
    final next = widths();
    await next.load();
    expect(next.of('m', 'old'), isNull);
    expect(next.of('m', 'new'), 0.45);
  });

  test(
    'with no store, widths are kept for this run and nothing throws',
    () async {
      final kept = PaneListWidths(() => null);
      await kept.load();
      kept
        ..set('m', 'a', 0.5)
        ..set('m', 'b', 0.6)
        ..move('m', 'a', 'c')
        ..forget('m', 'b');
      expect(kept.of('m', 'c'), 0.5);
      expect(kept.of('m', 'a'), isNull);
      expect(kept.of('m', 'b'), isNull);
    },
  );

  test('a damaged note restores nothing and breaks nothing', () async {
    for (final raw in ['{not json', '{}', '"x"', '[1, "x", null]']) {
      store.values[PaneListWidths.storageKey] = raw;
      final next = widths();
      await next.load();
      expect(next.of('m', 'a'), isNull, reason: raw);
    }

    store.values[PaneListWidths.storageKey] = jsonEncode([
      {'machineId': 1, 'agentId': 'a', 'block': 0.5},
      {'machineId': 'm', 'agentId': null, 'block': 0.5},
      for (final block in [0, 1, -0.2, 1.5, '0.5', null])
        {'machineId': 'm', 'agentId': 'bad-$block', 'block': block},
      {'machineId': 'm', 'agentId': 'good', 'block': 0.5},
    ]);
    final next = widths();
    await next.load();
    for (final block in [0, 1, -0.2, 1.5, '0.5', null]) {
      expect(next.of('m', 'bad-$block'), isNull, reason: '$block');
    }
    expect(next.of('m', 'good'), 0.5);

    store = _UnreadableStore()
      ..values[PaneListWidths.storageKey] = jsonEncode([
        {'machineId': 'm', 'agentId': 'a', 'block': 0.5},
      ]);
    final unreadable = widths();
    await unreadable.load();
    expect(unreadable.of('m', 'a'), isNull);
  });

  test(
    'a width it cannot use is never kept, and the note stays writable',
    () async {
      final kept = widths()..set('m', 'a', 0.5);
      for (final block in [double.nan, double.infinity, 0.0, 1.0, -0.2, 1.5]) {
        kept.set('m', 'a', block);
        expect(kept.of('m', 'a'), 0.5, reason: '$block');
      }
      kept.set('m', 'b', 0.6);
      await pumpEventQueue();
      final next = widths();
      await next.load();
      expect(next.of('m', 'a'), 0.5);
      expect(next.of('m', 'b'), 0.6);
    },
  );

  test(
    'a width saved by the last run is read before the layout comes back',
    () async {
      final saved = MemoryStore()
        ..values[PaneListWidths.storageKey] = jsonEncode([
          {'machineId': 'm', 'agentId': 'a0', 'block': 0.42},
        ]);
      final app = createApp(store: saved);
      addTearDown(app.dispose);
      await app.restorePaneLayoutForTest();
      expect(app.paneListWidths.of('m', 'a0'), 0.42);
    },
  );

  test('a removed agent\'s width is dropped', () async {
    final saved = MemoryStore();
    final app = createApp(store: saved);
    addTearDown(app.dispose);
    await app.addAgentToSwarm('m', 'a0');
    app.paneListWidths
      ..set('m', 'a0', 0.5)
      ..set('m', 'a1', 0.6);
    await app.handleEventForTest('m', {
      'type': 'agent_deleted',
      'payload': {'agentId': 'a0'},
    });
    await pumpEventQueue();
    expect(app.paneListWidths.of('m', 'a0'), isNull);
    expect(app.paneListWidths.of('m', 'a1'), 0.6);
    final note = jsonDecode(saved.values[PaneListWidths.storageKey]!) as List;
    expect(note.map((entry) => (entry as Map)['agentId']), ['a1']);
  });
}
