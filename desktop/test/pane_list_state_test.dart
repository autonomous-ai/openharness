// The List layout in the window's model (#5144): entering and leaving it, the
// one order (`Swarm.panes`) it shares with the grid, how it travels on the
// desk, and that panes coming and going leave a List tab in List.
import 'dart:ui' show Rect;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_list.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';

import 'support/desk_api.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show MemoryStore, createApp;

/// What a tab in List holds in `presets`: `list` for every count 2 to 20, as
/// every Desktop writes it; it is List at every count.
final _listPresets = {
  for (var n = 2; n <= deskMaxArrangedTiles; n++) n: PanePreset.list,
};

/// [count] harnesses `a0`… in the active tab, each with a session.
List<TerminalPane> _harnesses(AppNotifier app, int count) => [
  for (var i = 0; i < count; i++) app.adoptSessionForTest(terminal('a$i', [])),
];

/// An app on a desk it has joined, with [count] harnesses in its tab.
Future<(AppNotifier, DeskApi, List<TerminalPane>)> _onDesk(
  int count, {
  MemoryStore? store,
}) async {
  final api = DeskApi();
  final app = createApp(store: store, agents: deskMaxPanes)..api = api;
  addTearDown(app.dispose);
  final panes = _harnesses(app, count);
  await app.deskStartForTest();
  return (app, api, panes);
}

/// Every desk write this window started has been answered.
Future<void> _settle(AppNotifier app) async {
  await Future<void>.delayed(Duration.zero);
  await app.deskFlushForTest();
  await Future<void>.delayed(Duration.zero);
}

List<Map<String, dynamic>> _ops(DeskApi api) => [
  for (final batch in api.batches) ...batch,
];

Map<String, dynamic> _agentFrame(String id, {String? viewerUrl}) => {
  'id': id,
  'name': 'Harness $id',
  'engine': 'codex',
  'status': 'active',
  'createdAt': DateTime.utc(2026, 12, 11).toIso8601String(),
  'terminal': {
    'available': true,
    'primary': '',
    'runtimes': [
      {'backend': 'tmux', 'paneId': '%1'},
    ],
  },
  'viewerUrl': ?viewerUrl,
};

void main() {
  test('entering List takes the grid\'s reading order, once', () async {
    final (app, api, p) = await _onDesk(4);
    final tab = app.activeSwarm;
    // p0 top right, p1 bottom right, p2 top left, p3 bottom left.
    final crossed = PaneArrangement(const [
      Rect.fromLTRB(.5, 0, 1, .5),
      Rect.fromLTRB(.5, .5, 1, 1),
      Rect.fromLTRB(0, 0, .5, .5),
      Rect.fromLTRB(0, .5, .5, 1),
    ]);
    tab.savePaneSizes('4:manual', crossed);
    expect(tab.panesInReadingOrder, [p[2], p[0], p[3], p[1]]);
    expect(app.paneListShown, isFalse);
    api.batches.clear();

    app.setPreset(4, PanePreset.list);

    expect(app.panes, [p[2], p[0], p[3], p[1]]);
    expect(tab.presets, _listPresets);
    expect(tab.inList, isTrue);
    expect(tab.arranged, isNull);
    expect(app.presetFor(4), PanePreset.list);
    expect(app.paneListShown, isTrue);
    expect(app.paneListSelected, p[3], reason: 'the focused pane\'s row');
    // The desk gets the List layout and the new order, as any reorder.
    await _settle(app);
    expect(_ops(api).map((op) => op['op']).toSet(), {
      'tab.layout',
      'pane.move',
    });
    expect(api.tab(tab.id)!.panes.map((ref) => ref.agentId), [
      'a2',
      'a0',
      'a3',
      'a1',
    ]);

    // Once: an arrangement that reads another way no longer orders the tab.
    api.batches.clear();
    tab.savePaneSizes('4:manual', crossed);
    app.setPreset(4, PanePreset.list);
    expect(app.panes, [p[2], p[0], p[3], p[1]]);
    expect(tab.panesInReadingOrder, [p[2], p[0], p[3], p[1]]);
    await _settle(app);
    expect(_ops(api).where((op) => op['op'] == 'pane.move'), isEmpty);
  });

  for (final rail in [false, true]) {
    test('a pin follows its pane into List (rail: $rail)', () async {
      final app = createApp()..hasNavigationRail = rail;
      addTearDown(app.dispose);
      final p = _harnesses(app, 4);
      app.activeSwarm.savePaneSizes(
        '4:manual',
        PaneArrangement(const [
          Rect.fromLTRB(.5, 0, 1, .5),
          Rect.fromLTRB(.5, .5, 1, 1),
          Rect.fromLTRB(0, 0, .5, .5),
          Rect.fromLTRB(0, .5, .5, 1),
        ]),
      );
      app.togglePinPane(p[0].id);
      expect(app.pinnedSlotFor(p[0]), 0);

      app.setPreset(4, PanePreset.list);

      expect(app.panes, [p[2], p[0], p[3], p[1]]);
      expect(app.pinnedSlotFor(p[0]), 1, reason: 'pinned where it landed');
      // A close settles the pins; the list keeps its order.
      await app.closePane(p[3].id);
      expect(app.panes, [p[2], p[0], p[1]]);
    });
  }

  for (final desk in [false, true]) {
    for (final chosen in [PanePreset.mainAndStack, PanePreset.defaultFor(4)!]) {
      test('a grid card leaves List in the current order, and is saved '
          '(${chosen.id}, desk: $desk)', () async {
        final store = MemoryStore();
        final AppNotifier app;
        final DeskApi? api;
        if (desk) {
          final joined = await _onDesk(4, store: store);
          app = joined.$1;
          api = joined.$2;
        } else {
          app = createApp(store: store);
          addTearDown(app.dispose);
          _harnesses(app, 4);
          api = null;
        }
        final tab = app.activeSwarm;
        app.setPreset(4, PanePreset.list);
        app.movePaneRow(app.panes.first.id, 2);
        final order = app.panes.toList();
        await _settle(app);
        api?.batches.clear();

        app.setPreset(4, chosen);
        await _settle(app);
        await app.flushPaneLayout();

        expect(tab.inList, isFalse);
        expect(tab.presets, {4: chosen});
        expect(app.presetFor(4), chosen);
        expect(app.panes, order);
        if (api != null) {
          expect(_ops(api).where((op) => op['op'] == 'tab.layout'), isNotEmpty);
          expect(api.tab(tab.id)!.layout!.presets, {'4': chosen.id});
          expect(
            _ops(api).where((op) => op['op'] == 'pane.move'),
            isEmpty,
            reason: 'leaving List keeps the order',
          );
        }
        // And in this window's own saved layout.
        final again = createApp(store: store);
        addTearDown(again.dispose);
        await again.restorePaneLayoutForTest();
        final restored = again.swarms.singleWhere((s) => s.id == tab.id);
        expect(restored.inList, isFalse);
        expect(restored.presets, {4: chosen});
        expect(restored.panes.map((p) => p.agentId), [
          for (final pane in order) pane.agentId,
        ]);
      });
    }
  }

  test('closing and opening panes keeps List and its order', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final p = _harnesses(app, 5);
    final tab = app.activeSwarm;
    app.setPreset(5, PanePreset.list);
    expect(app.panes, p);
    // A stale arrangement for five that reads right to left.
    tab.savePaneSizes(
      '5:manual',
      PaneArrangement([
        for (var i = 0; i < 5; i++)
          Rect.fromLTRB((4 - i) / 5, 0, (5 - i) / 5, 1),
      ]),
    );
    app.focusPane(p[2].id);

    await app.closePane(p[2].id);

    expect(app.panes, [p[0], p[1], p[3], p[4]]);
    expect(tab.inList, isTrue);
    expect(tab.presets, _listPresets);
    expect(app.focusedPaneId, p[3].id, reason: 'the row now in its place');

    // A harness opened into the tab by placement, which reflows a grid.
    await app.assignAgentToPane(null, 'm', 'a9', autoTile: true);
    expect(app.panes.map((pane) => pane.agentId), [
      'a0',
      'a1',
      'a3',
      'a4',
      'a9',
    ]);
    expect(tab.presets, _listPresets);
    expect(app.presetFor(5), PanePreset.list);

    // A harness moved in from another tab, which reflows a grid too.
    app.newSwarm(name: 'Other');
    final other = app.activeSwarm;
    await app.addAgentToSwarm('m', 'a8', swarmId: other.id);
    final a8 = other.panes.single;
    expect(app.movePaneToSwarm(a8.id, tab.id, sourceSwarmId: other.id), isTrue);
    expect(app.activeSwarm, tab);
    expect(app.panes.last, a8);
    expect(tab.presets, _listPresets);
    await app.closePane(a8.id);

    // A web viewer for a1 joins a1's row, and the rows stay as they were.
    final rows = paneListRows(app.panes);
    await app.handleMachineEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': _agentFrame('a1', viewerUrl: 'http://127.0.0.1:4179/'),
      },
    });
    final web = app.panes.singleWhere((pane) => pane.isWeb);
    expect(paneListRows(app.panes), rows);
    expect(paneListGroup(app.panes, p[1]), [p[1], web]);
    expect(tab.presets, _listPresets);
    expect(app.presetFor(app.panes.length), PanePreset.list);
    app.focusPane(web.id);
    expect(app.paneListSelected, p[1], reason: 'a viewer selects its owner');
  });

  test(
    'a row move removes and inserts, syncs as pane.move, and re-pins',
    () async {
      final (app, api, p) = await _onDesk(4);
      final tab = app.activeSwarm;
      app.setPreset(4, PanePreset.list);
      app.togglePinPane(p[0].id);
      app.togglePinPane(p[1].id);
      await _settle(app);
      final layout = api.tab(tab.id)!.layout!.fingerprint;
      api.batches.clear();

      app.movePaneRow(p[0].id, 2);
      await _settle(app);

      expect(app.panes, [p[1], p[2], p[0], p[3]]);
      expect(_ops(api).map((op) => op['op']).toSet(), {'pane.move'});
      expect(api.tab(tab.id)!.panes.map((ref) => ref.agentId), [
        'a1',
        'a2',
        'a0',
        'a3',
      ]);
      expect(api.tab(tab.id)!.layout!.fingerprint, layout);
      expect(app.pinnedSlotFor(p[0]), 2);
      expect(app.pinnedSlotFor(p[1]), 0);
      expect(tab.inList, isTrue);

      // To its own row: nothing happens, and nothing is said.
      api.batches.clear();
      var notified = 0;
      void count() => notified++;
      app.addListener(count);
      addTearDown(() => app.removeListener(count));
      app.movePaneRow(p[0].id, 2);
      await _settle(app);
      expect(app.panes, [p[1], p[2], p[0], p[3]]);
      expect(api.batches, isEmpty);
      expect(notified, 0);
    },
  );

  test(
    'a row moved after a reorder elsewhere lands where the rows say',
    () async {
      final (app, api, p) = await _onDesk(3);
      final tab = app.activeSwarm;
      await app.handleMachineEventForTest('m', {
        'type': 'agent_synced',
        'payload': {
          'agent': _agentFrame('a0', viewerUrl: 'http://127.0.0.1:4179/'),
        },
      });
      final web = app.panes.singleWhere((pane) => pane.isWeb);
      app.setPreset(app.panes.length, PanePreset.list);
      await _settle(app);
      expect(app.panes, [web, p[0], p[1], p[2]]);

      // Another computer put a2 first. Only the agent panes move, so a0's
      // viewer keeps its slot in front of a2.
      final onDesk = api.tab(tab.id)!;
      api.doc = DeskDoc(
        revision: api.doc.revision + 1,
        tabs: [
          onDesk.copyWith(
            panes: [onDesk.panes[2], onDesk.panes[0], onDesk.panes[1]],
          ),
        ],
      );
      await app.deskFetchForTest();
      expect(paneListRows(app.panes).map((row) => row.agentId), [
        'a2',
        'a0',
        'a1',
      ]);
      api.batches.clear();

      // ⇧⌘↑ on a1: one row up, past a0 and its viewer.
      app.focusPane(p[1].id);
      app.movePaneDirection(dx: 0, dy: -1);
      await _settle(app);

      expect(paneListRows(app.panes).map((row) => row.agentId), [
        'a2',
        'a1',
        'a0',
      ]);
      expect(paneListGroup(app.panes, p[0]), [p[0], web]);
      expect(api.tab(tab.id)!.panes.map((ref) => ref.agentId), [
        'a2',
        'a1',
        'a0',
      ]);
    },
  );

  test('a header drop in List saves no shape', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final p = _harnesses(app, 2);
    await app.handleMachineEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': _agentFrame('a0', viewerUrl: 'http://127.0.0.1:4179/'),
      },
    });
    final web = app.panes.singleWhere((pane) => pane.isWeb);
    final tab = app.activeSwarm;
    app.setPreset(app.panes.length, PanePreset.list);
    app.focusPane(p[0].id);
    final order = app.panes.toList();
    final sizes = tab.paneSizes['3:manual'];

    // a0 and its viewer are what List shows: a0's header dropped on the
    // viewer's left edge would change nothing on screen.
    expect(app.canMovePaneBeside(p[0].id, web.id, PaneSide.left), isFalse);
    expect(app.movePaneBeside(p[0].id, web.id, PaneSide.left), isFalse);

    expect(app.panes, order);
    expect(tab.paneSizes['3:manual'], sizes);
    expect(tab.arranged, isNull);
    expect(tab.arrangedKey, isNull);
    expect(tab.inList, isTrue);
  });

  test('List survives a restart', () async {
    final store = MemoryStore();
    final app = createApp(store: store);
    addTearDown(app.dispose);
    _harnesses(app, 3);
    app.setPreset(3, PanePreset.list);
    app.persistLayoutForTest();
    await app.flushPaneLayout();

    final again = createApp(store: store);
    addTearDown(again.dispose);
    await again.restorePaneLayoutForTest();

    expect(again.activeSwarm.inList, isTrue);
    expect(again.presetFor(3), PanePreset.list);
    expect(again.panes.map((p) => p.agentId), ['a0', 'a1', 'a2']);
  });

  test('List\'s desk write keeps N:manual from the default grid', () async {
    final (app, api, _) = await _onDesk(4);
    final tab = app.activeSwarm;

    app.setPreset(4, PanePreset.list);
    await _settle(app);

    final layout = api.tab(tab.id)!.layout!;
    expect(layout.presets, {
      for (var n = 2; n <= deskMaxArrangedTiles; n++) '$n': 'list',
    });
    expect(
      layout.sizes['4:manual'],
      PaneArrangement(PanePreset.quad.tilesFor(4)).fillRowEnds().toJson(),
    );
  });

  test('past the counts it stores, a List tab stays List here, and the desk keeps its entries', () async {
    // 127 harnesses and a viewer fill the tab; another window's 128th
    // harness reaches it through the desk (#5612).
    final (app, api, _) = await _onDesk(deskMaxPanes - 1);
    final tab = app.activeSwarm;
    app.setPreset(deskMaxPanes - 1, PanePreset.list);
    await _settle(app);
    api.batches.clear();

    await app.handleMachineEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': _agentFrame('a0', viewerUrl: 'http://127.0.0.1:4179/'),
      },
    });
    await _settle(app);
    expect(app.panes, hasLength(deskMaxPanes));
    api.doc = DeskDoc(
      revision: api.doc.revision + 1,
      tabs: applyBackendDeskOps(api.doc.tabs, [
        {
          'op': 'pane.add',
          'tabId': tab.id,
          'machineId': 'm',
          'agentId': 'a${deskMaxPanes - 1}',
        },
      ]),
    );
    await app.deskFetchForTest();
    await _settle(app);

    expect(app.panes, hasLength(deskMaxPanes + 1));
    expect(app.presetFor(deskMaxPanes + 1), PanePreset.list);
    expect(paneListRows(app.panes), hasLength(deskMaxPanes));
    expect(tab.presets, _listPresets);
    expect(
      api.tab(tab.id)!.layout!.presets,
      hasLength(deskMaxArrangedTiles - 1),
    );
    for (final op in _ops(api).where((op) => op['op'] == 'tab.layout')) {
      expect(
        (op['layout'] as Map)['presets'],
        hasLength(deskMaxArrangedTiles - 1),
      );
    }
  });

  test('a desk layout without list turns a List tab into the grid, in the desk\'s order', () async {
    final (app, api, p) = await _onDesk(4);
    final tab = app.activeSwarm;
    app.setPreset(4, PanePreset.list);
    await _settle(app);
    final focused = app.focusedPaneId;
    expect(focused, isNotNull);

    // A Desktop that does not know `list` writes its own reading back: the
    // default grid, and here the panes the other way round as well.
    final onDesk = api.tab(tab.id)!;
    api.doc = DeskDoc(
      revision: api.doc.revision + 1,
      tabs: [
        DeskTab(
          id: onDesk.id,
          name: onDesk.name,
          nameIsCustom: onDesk.nameIsCustom,
          panes: onDesk.panes.reversed.toList(),
          layout: const DeskLayout(presets: {'4': 'quad'}),
        ),
      ],
    );
    await app.deskFetchForTest();

    expect(tab.inList, isFalse);
    expect(tab.presets, {4: PanePreset.quad});
    expect(app.presetFor(4), PanePreset.quad);
    expect(app.panes, [p[3], p[2], p[1], p[0]]);
    expect(app.focusedPaneId, focused);
    expect(app.paneListShown, isFalse);
  });
}
