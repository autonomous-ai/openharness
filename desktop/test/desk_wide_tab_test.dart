// #5612: a desk tab holds up to [deskMaxPanes] harnesses. Whatever the person
// does here, no write may take a harness out of such a tab that the person did
// not close, at any count up to the cap. The same checks run on main's code
// (`4d63f6f420`, the research run) are the evidence that an older Desktop
// keeps every pane too; here they hold this Desktop to it. Past
// [deskMaxArrangedTiles] the desk carries only what the design stores: List,
// written for every count, and nothing for Main left, the default.
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/pane_preset.dart';

import 'support/desk_api.dart';
import 'swarm_state_test.dart' show MemoryStore, createApp;

final _wideId = 'a' * 32;
final _smallId = 'b' * 32;

DeskTab _tab(
  String id,
  String name,
  Iterable<String> agents, {
  DeskLayout? layout,
}) => DeskTab(
  id: id,
  name: name,
  nameIsCustom: true,
  panes: [for (final a in agents) DeskPaneRef(machineId: 'm', agentId: a)],
  layout: layout,
);

List<String> _wide(int count) => [for (var i = 0; i < count; i++) 'w$i'];

/// List, as [AppNotifier.setPreset] writes it: for every count 2 to 20, as
/// every Desktop writes it, and List at every count the tab holds.
final _listEverywhere = {
  for (var n = 2; n <= deskMaxArrangedTiles; n++) '$n': PanePreset.list.id,
};

/// A window of main's code (`4d63f6f420`), as far as a tab's presets go: its
/// `_applyDeskLayout` clears its own presets up to 20 only, takes the desk's
/// for every count up to its own cap of 64, and `Swarm.inList` is List at
/// every count.
class _OlderWindow {
  final presets = <int, String>{};

  bool get inList => presets.containsValue(PanePreset.list.id);

  void apply(DeskLayout? layout) {
    presets.removeWhere((count, _) => count <= 20);
    for (final e in layout?.presets.entries ?? <MapEntry<String, String>>[]) {
      final count = int.tryParse(e.key);
      if (count != null && count >= 2 && count <= 64) presets[count] = e.value;
    }
  }
}

/// The counts of every preset this window sent for the wide tab.
Iterable<int> _presetCountsSent(DeskApi api) => [
  for (final op in _layouts(api))
    for (final key in ((op['layout'] as Map)['presets'] as Map? ?? {}).keys)
      int.parse(key as String),
];

/// A window on a machine that lists every harness the desk names, joined to a
/// desk of a [count]-harness tab and a tab of two.
Future<(AppNotifier, DeskApi)> _joined(
  int count, {
  MemoryStore? store,
  DeskApi? api,
  DeskLayout? layout,
  void Function(AppNotifier app)? restored,
}) async {
  api ??= DeskApi()
    ..doc = DeskDoc(
      revision: 7,
      tabs: [
        _tab(_wideId, 'Wide', _wide(count), layout: layout),
        _tab(_smallId, 'Small', ['s0', 's1']),
      ],
    );
  final app = createApp(store: store)..api = api;
  addTearDown(app.dispose);
  app.machineStates['m']!.agents = [
    for (final id in [..._wide(deskMaxPanes), 's0', 's1', 's2'])
      Agent(
        id: id,
        name: 'Agent $id',
        engine: 'codex',
        terminalAvailable: true,
      ),
  ];
  if (store != null) {
    await app.restorePaneLayoutForTest();
    restored?.call(app);
  }
  await app.deskStartForTest();
  await pumpEventQueue();
  return (app, api);
}

Future<void> _settle(AppNotifier app) async {
  await pumpEventQueue();
  await app.deskFlushForTest();
  await pumpEventQueue();
}

Iterable<Map<String, dynamic>> _sent(DeskApi api) =>
    api.batches.expand((batch) => batch);

/// Every op this window sent that takes a harness or a tab off the desk.
List<Map<String, dynamic>> _losses(DeskApi api) => [
  for (final op in _sent(api))
    if (op['op'] == 'pane.remove' || op['op'] == 'tab.close') op,
];

/// Every `tab.layout` this window sent for the wide tab. (The tab of two
/// has its arrangement frozen on join, which is no part of these checks.)
List<Map<String, dynamic>> _layouts(DeskApi api) => [
  for (final op in _sent(api))
    if (op['op'] == 'tab.layout' && op['id'] == _wideId) op,
];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  for (final count in [21, 25, 64, 65, 100, 128]) {
    group('a desk tab of $count harnesses', () {
      test('joined, it shows every harness and sends no removal', () async {
        final (app, api) = await _joined(count);
        final wide = app.swarms.singleWhere((s) => s.id == _wideId);
        expect(wide.panes.where((p) => p.agentId != null), hasLength(count));
        expect(_losses(api), isEmpty);
        expect(api.tab(_wideId)!.panes, hasLength(count));
      });

      test('a rename, a harness added elsewhere, a reorder and a preset keep every harness', () async {
        final (app, api) = await _joined(count);
        final wide = app.swarms.singleWhere((s) => s.id == _wideId);

        app.renameSwarm(_wideId, 'Team');
        await app.addAgentToSwarm('m', 's2', swarmId: _smallId);
        app.selectSwarm(_wideId);
        final panes = wide.panes.where((p) => p.agentId != null).toList();
        app.reorderPane(panes.last.id, panes.first.id);
        app.setPreset(wide.panes.length, PanePreset.list);
        app.setPreset(wide.panes.length, PanePreset.mainAndGrid);
        await _settle(app);

        expect(_losses(api), isEmpty);
        expect(api.tab(_wideId)!.panes, hasLength(count));
        expect(api.tab(_wideId)!.name, 'Team');
        expect(api.tab(_smallId)!.panes, hasLength(3));
        expect(wide.panes.where((p) => p.agentId != null), hasLength(count));
      });

      test('closing one harness removes that one only', () async {
        final (app, api) = await _joined(count);
        app.selectSwarm(_wideId);
        final wide = app.activeSwarm;
        final closed = wide.panes.firstWhere((p) => p.agentId == 'w3');
        await app.closePane(closed.id);
        await _settle(app);

        expect(_losses(api).map((op) => op['agentId']), ['w3']);
        expect(api.tab(_wideId)!.panes, hasLength(count - 1));
      });

      test(
        'a restart restores every harness and joins again without a removal',
        () async {
          final store = MemoryStore();
          final (first, api) = await _joined(count, store: store);
          first.persistLayoutForTest();
          await pumpEventQueue();
          api.batches.clear();

          int? restoredCount;
          final (app, _) = await _joined(
            count,
            store: store,
            api: api,
            restored: (app) => restoredCount = app.swarms
                .singleWhere((s) => s.id == _wideId)
                .panes
                .length,
          );
          expect(restoredCount, count, reason: 'restored as saved');
          final wide = app.swarms.singleWhere((s) => s.id == _wideId);
          await _settle(app);

          expect(_losses(api), isEmpty);
          expect(api.tab(_wideId)!.panes, hasLength(count));
          expect(wide.panes.where((p) => p.agentId != null), hasLength(count));
        },
      );

      test(
        'List chosen here is stored for 2 to 20 and is List at every count',
        () async {
          final (app, api) = await _joined(count);
          app.selectSwarm(_wideId);
          app.setPreset(count, PanePreset.list);
          await _settle(app);

          final layout = api.tab(_wideId)!.layout!;
          expect(layout.presets, _listEverywhere);
          expect(
            layout.sizes.values.where((t) => t.length > deskMaxArrangedTiles),
            isEmpty,
          );
          expect(_losses(api), isEmpty);
          expect(app.presetFor(count), PanePreset.list);
          expect(app.paneListShown, isTrue);
        },
      );

      test(
        'List and then a grid card here leave an older window out of List',
        () async {
          final (app, api) = await _joined(count);
          final older = _OlderWindow()..apply(api.tab(_wideId)!.layout);
          app.selectSwarm(_wideId);

          app.setPreset(count, PanePreset.list);
          await _settle(app);
          older.apply(api.tab(_wideId)!.layout);
          expect(older.inList, isTrue);

          app.setPreset(count, PanePreset.mainAndGrid);
          await _settle(app);
          older.apply(api.tab(_wideId)!.layout);
          expect(older.inList, isFalse);

          // Every preset this window writes is one a desk from before the cap
          // of 128 takes, and one an older window clears.
          expect(
            _presetCountsSent(api),
            everyElement(lessThanOrEqualTo(deskMaxArrangedTiles)),
          );
        },
      );

      test('an older window\'s write, presets 2 to 20 only, leaves the tab in List here', () async {
        final (app, api) = await _joined(
          count,
          layout: DeskLayout(
            presets: {
              for (var n = 2; n <= deskMaxArrangedTiles; n++)
                '$n': PanePreset.list.id,
            },
          ),
        );
        app.selectSwarm(_wideId);
        await _settle(app);

        expect(app.presetFor(count), PanePreset.list);
        expect(app.paneListShown, isTrue);
        expect(_layouts(api), isEmpty);
      });

      test('Main left past 20 is never written', () async {
        // A fresh wide tab: Main left is its default, so choosing it says
        // nothing to the desk.
        final (fresh, freshApi) = await _joined(count);
        fresh.selectSwarm(_wideId);
        fresh.setPreset(count, PanePreset.mainAndGrid);
        await _settle(fresh);
        expect(fresh.presetFor(count), PanePreset.mainAndGrid);
        expect(_layouts(freshApi), isEmpty);

        // From List, Main left leaves List for every count and writes
        // nothing in its place.
        final (app, api) = await _joined(
          count,
          layout: DeskLayout(presets: _listEverywhere),
        );
        app.selectSwarm(_wideId);
        expect(app.presetFor(count), PanePreset.list);
        app.setPreset(count, PanePreset.mainAndGrid);
        await _settle(app);

        expect(app.presetFor(count), PanePreset.mainAndGrid);
        expect(api.tab(_wideId)!.layout?.presets ?? const {}, isEmpty);
      });

      test(
        'a preset past 20 on the desk is not taken, nor sent back',
        () async {
          // What a window that seeded the desk from an older build's file may
          // have put there.
          final (app, api) = await _joined(
            count,
            layout: const DeskLayout(
              presets: {'2': 'rows', '25': 'mainAndGrid'},
            ),
          );
          app.selectSwarm(_wideId);
          app.renameSwarm(_wideId, 'Team');
          app.setPreset(3, PanePreset.rows);
          await _settle(app);

          expect(app.activeSwarm.presets.keys, unorderedEquals([2, 3]));
          expect(
            _presetCountsSent(api),
            everyElement(lessThanOrEqualTo(deskMaxArrangedTiles)),
          );
        },
      );

      test('a shape chosen elsewhere for up to 20 is kept', () async {
        const layout = DeskLayout(presets: {'2': 'rows'});
        final (app, api) = await _joined(count, layout: layout);
        app.selectSwarm(_wideId);
        await _settle(app);

        expect(app.presetFor(count), PanePreset.mainAndGrid);
        expect(api.tab(_wideId)!.layout?.presets, layout.presets);
        expect(_layouts(api), isEmpty);
      });
    });
  }

  group('a desk tab of 21 harnesses closed to 20 (Q1)', () {
    const shape = DeskLayout(presets: {'20': 'balanced4'});

    test('a close here keeps the shape chosen for 20 on the desk', () async {
      final (app, api) = await _joined(21, layout: shape);
      app.selectSwarm(_wideId);
      await _settle(app);
      api.batches.clear();

      await app.closePane(app.panes.last.id);
      await _settle(app);

      expect(app.presetFor(20), PanePreset.balanced4);
      expect(api.tab(_wideId)!.layout?.presets, shape.presets);
      for (final op in _layouts(api)) {
        expect((op['layout'] as Map)['presets'], shape.presets);
      }
    });

    test(
      'a close from another window keeps the shape chosen for 20 on the desk',
      () async {
        final (app, api) = await _joined(21, layout: shape);
        app.selectSwarm(_wideId);
        await _settle(app);
        api.batches.clear();

        // Another window closes w20: its `pane.remove` reaches the desk, and
        // this window reads the desk again.
        api.doc = DeskDoc(
          revision: api.doc.revision + 1,
          tabs: applyBackendDeskOps(api.doc.tabs, [
            {
              'op': 'pane.remove',
              'tabId': _wideId,
              'machineId': 'm',
              'agentId': 'w20',
            },
          ]),
        );
        await app.deskFetchForTest();
        await _settle(app);

        expect(app.panes, hasLength(20));
        expect(app.presetFor(20), PanePreset.balanced4);
        expect(api.tab(_wideId)!.layout?.presets, shape.presets);
        for (final op in _layouts(api)) {
          expect((op['layout'] as Map)['presets'], shape.presets);
        }
      },
    );
  });
}
