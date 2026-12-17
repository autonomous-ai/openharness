// Past [deskMaxArrangedTiles] tiles a tab is Main left or List (#5612): Main
// left is the default there and is never written, List stays the tab's,
// nothing is sized by hand, and a close back to 20 finds the shape chosen for
// 20 where it was. Signed out, where the window's own cap lets a tab pass 20.
import 'dart:convert';
import 'dart:ui' show Size;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';

import 'support/desk_api.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show MemoryStore, createApp;

/// [count] harnesses `a0`… in the active tab, each with a session.
List<TerminalPane> _harnesses(AppNotifier app, int count) => [
  for (var i = 0; i < count; i++) app.adoptSessionForTest(terminal('a$i', [])),
];

/// The presets this window saved for the tab [id], as the state file holds
/// them.
Future<Map<String, Object?>> _savedPresets(
  AppNotifier app,
  MemoryStore store,
  String id,
) async {
  app.persistLayoutForTest();
  await app.flushPaneLayout();
  final saved = jsonDecode(store.values['swarm_layout_v1']!) as Map;
  final tab = (saved['swarms'] as List).cast<Map>().singleWhere(
    (tab) => tab['id'] == id,
  );
  return (tab['presets'] as Map).cast<String, Object?>();
}

/// A shape laid out the way the grid leaves it, so split and resize have
/// something to work on.
void _laidOut(AppNotifier app, PanePreset preset) {
  final count = app.panes.length;
  app.activeSwarm
    ..arranged = PaneArrangement(preset.tilesFor(count))
    ..arrangedKey = '$count:manual'
    ..arrangedMinimum = const Size(.01, .01);
}

/// Every desk write this window started has been answered.
Future<void> _settle(AppNotifier app) async {
  await Future<void>.delayed(Duration.zero);
  await app.deskFlushForTest();
  await Future<void>.delayed(Duration.zero);
}

Map<String, dynamic> _agentFrame(String id, {String? viewerUrl}) => {
  'id': id,
  'name': 'Harness $id',
  'engine': 'codex',
  'status': 'active',
  'createdAt': DateTime.utc(2026, 12, 17).toIso8601String(),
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
  test('a tab of 25 shows Main left with nothing stored', () {
    final app = createApp();
    addTearDown(app.dispose);
    _harnesses(app, 25);

    expect(app.presetFor(25), PanePreset.mainAndGrid);
    expect(app.activeSwarm.presets, isNot(contains(25)));
  });

  test('Main left chosen past 20 is never written', () async {
    final store = MemoryStore();
    final app = createApp(store: store);
    addTearDown(app.dispose);
    _harnesses(app, 25);
    final tab = app.activeSwarm;

    app.setPreset(25, PanePreset.mainAndGrid);

    expect(tab.presets, isNot(contains(25)));
    expect(app.presetFor(25), PanePreset.mainAndGrid);
    expect(await _savedPresets(app, store, tab.id), isNot(contains('25')));

    // A grid shape of the full palette is not offered past 20.
    app.setPreset(25, PanePreset.balanced3);
    expect(tab.presets, isEmpty);
    expect(app.presetFor(25), PanePreset.mainAndGrid);
  });

  test('List past 20 is the tab\'s List', () async {
    final store = MemoryStore();
    final app = createApp(store: store);
    addTearDown(app.dispose);
    _harnesses(app, 25);
    final tab = app.activeSwarm;

    app.setPreset(25, PanePreset.list);

    // Written as every Desktop writes it, 2 to 20: an older one clears that
    // when a grid card leaves List.
    expect(tab.presets, {
      for (var n = 2; n <= deskMaxArrangedTiles; n++) n: PanePreset.list,
    });
    expect(app.presetFor(25), PanePreset.list);
    expect(app.paneListShown, isTrue);

    // A restart finds the tab in List at every count it holds.
    await _savedPresets(app, store, tab.id);
    final restarted = createApp(store: store);
    addTearDown(restarted.dispose);
    await restarted.restorePaneLayoutForTest();
    final again = restarted.swarms.singleWhere((s) => s.id == tab.id);
    expect(again.inList, isTrue);
    restarted.selectSwarm(tab.id);
    expect(restarted.presetFor(25), PanePreset.list);
    expect(restarted.presetFor(deskMaxPanes), PanePreset.list);

    // Main left leaves List for every count and writes nothing for 25.
    app.setPreset(25, PanePreset.mainAndGrid);

    expect(tab.presets, isEmpty);
    expect(app.presetFor(25), PanePreset.mainAndGrid);
    expect(app.paneListShown, isFalse);
    expect(await _savedPresets(app, store, tab.id), isEmpty);
  });

  test('nothing past 20 is sized by hand', () {
    final app = createApp();
    addTearDown(app.dispose);
    final p = _harnesses(app, 25);
    final tab = app.activeSwarm;
    _laidOut(app, PanePreset.mainAndGrid);
    final shape = tab.arranged!;
    final divider = shape.dividers.first;
    final dragged = shape.resize(
      divider,
      divider.position + .1,
      minimum: const Size(.01, .01),
    );
    expect(identical(dragged, shape), isFalse, reason: 'a real drag');

    expect(app.resizePanes(tab.id, '25:manual', dragged), isFalse);
    expect(tab.paneSizes, isEmpty);
    expect(tab.arranged, same(shape));

    final resize = app.paneResizeRequest;
    app.beginPaneResize();
    expect(app.paneResizeRequest, resize);

    // Q2: no Split and no edge drop past 20.
    app.focusPane(p[3].id);
    expect(app.preparePaneSplit(PaneResizeAxis.x), isNull);
    expect(app.preparePaneSplit(PaneResizeAxis.y), isNull);
    expect(app.canMovePaneBeside(p[3].id, p[0].id, PaneSide.left), isFalse);
    expect(app.movePaneBeside(p[3].id, p[0].id, PaneSide.left), isFalse);
    expect(tab.paneSizes, isEmpty);

    // A drop off the edge still moves the pane: the two trade places.
    app.reorderPane(p[3].id, p[0].id);
    expect(app.panes.first, p[3]);
    expect(app.panes[3], p[0]);
    expect(tab.paneSizes, isEmpty);
  });

  test('Split and an edge drop stop where the result would pass 20', () {
    final app = createApp();
    addTearDown(app.dispose);
    final p = _harnesses(app, 19);

    // 19 split is 20: still laid out by hand.
    _laidOut(app, PanePreset.balanced4);
    app.focusPane(p[0].id);
    expect(app.preparePaneSplit(PaneResizeAxis.x), isNotNull);

    // 20 split would be 21.
    p.add(app.adoptSessionForTest(terminal('a19', [])));
    _laidOut(app, PanePreset.balanced4);
    app.focusPane(p[0].id);
    expect(app.preparePaneSplit(PaneResizeAxis.x), isNull);

    // An edge drop at 20 keeps 20 tiles, so it lands.
    expect(app.movePaneBeside(p[3].id, p[0].id, PaneSide.left), isTrue);
    expect(app.activeSwarm.manualLayout?.tiles, hasLength(20));

    // At 21 it would make an arrangement of 21.
    p.add(app.adoptSessionForTest(terminal('a20', [])));
    app.activeSwarm.arranged = null;
    expect(app.canMovePaneBeside(p[4].id, p[0].id, PaneSide.left), isFalse);
    expect(app.movePaneBeside(p[4].id, p[0].id, PaneSide.left), isFalse);
  });

  test(
    'a saved layout from an older build restores as Main left past 20',
    () async {
      final store = MemoryStore();
      final old = createApp(store: store);
      addTearDown(old.dispose);
      _harnesses(old, 25);
      // What an older build kept for a tab of 25: a shape from the full
      // palette and two arrangements, one dragged and one of that shape; and
      // a shape for 26 that is still offered past 20, which nothing here
      // stores.
      old.activeSwarm.presets[25] = PanePreset.balanced3;
      old.activeSwarm.presets[26] = PanePreset.mainAndGrid;
      old.activeSwarm.paneSizes
        ..['25:manual'] = PaneArrangement(PanePreset.cols5.tilesFor(25))
        ..['25:balanced3:0:balanced3'] = PaneArrangement(
          PanePreset.balanced3.tilesFor(25),
        );
      final saved = await _savedPresets(old, store, old.activeSwarm.id);
      expect(saved, {
        '25': 'balanced3',
        '26': 'mainAndGrid',
      }, reason: 'the older build\'s file');

      final again = createApp(store: store);
      addTearDown(again.dispose);
      await again.restorePaneLayoutForTest();

      expect(again.panes, hasLength(25));
      expect(again.activeSwarm.presets, isEmpty);
      expect(again.presetFor(25), PanePreset.mainAndGrid);
      expect(again.activeSwarm.paneSizes, isEmpty);
    },
  );

  test('a saved arrangement of more than 20 tiles is not read', () {
    final tiles = PaneArrangement(PanePreset.balanced3.tilesFor(21)).toJson();
    final twenty = PaneArrangement(PanePreset.balanced4.tilesFor(20)).toJson();

    expect(PaneArrangement.readSaved({'21:manual': tiles}), isEmpty);
    expect(PaneArrangement.readSaved({'20:manual': twenty}).keys, [
      '20:manual',
    ]);
  });

  test('no arrangement of more than 20 tiles is kept', () {
    final app = createApp();
    addTearDown(app.dispose);
    _harnesses(app, 21);
    final tab = app.activeSwarm;

    tab.savePaneSizes(
      '21:manual',
      PaneArrangement(PanePreset.balanced3.tilesFor(21)),
    );

    expect(tab.paneSizes, isEmpty);
  });

  test('back to 20, the earlier shape returns', () async {
    final app = createApp();
    addTearDown(app.dispose);
    _harnesses(app, 20);
    final tab = app.activeSwarm;
    app.setPreset(20, PanePreset.balanced4);
    tab.savePaneSizes(
      '20:manual',
      PaneArrangement(PanePreset.balanced4.tilesFor(20)),
    );

    // The 21st, as a person adds one.
    await app.addAgentToSwarm('m', 'a20');
    expect(app.panes, hasLength(21));

    await app.closePane(app.panes.last.id);

    expect(app.panes, hasLength(20));
    expect(app.presetFor(20), PanePreset.balanced4);
    // Its hand sizes go, as any close's do.
    expect(tab.paneSizes.keys.where((key) => key.startsWith('20:')), isEmpty);

    // Below 20 a close goes back to the count's default, as before.
    app.setPreset(19, PanePreset.balanced3);
    await app.closePane(app.panes.last.id);
    await app.closePane(app.panes.last.id);
    expect(app.presetFor(18), PanePreset.defaultFor(18));
    expect(tab.presets, {20: PanePreset.balanced4});
  });

  test('on the desk, a viewer closed from 21 tiles to 20 keeps the shape for 20 there too', () async {
    final api = DeskApi();
    final app = createApp()..api = api;
    addTearDown(app.dispose);
    _harnesses(app, 20);
    await app.deskStartForTest();
    final tab = app.activeSwarm;
    app.setPreset(20, PanePreset.balanced4);
    await _settle(app);
    expect(api.tab(tab.id)!.layout!.presets, {'20': 'balanced4'});
    api.batches.clear();

    await app.handleMachineEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': _agentFrame('a0', viewerUrl: 'http://127.0.0.1:4179/'),
      },
    });
    await _settle(app);
    expect(app.panes, hasLength(21));

    await app.closePane(app.panes.firstWhere((pane) => pane.isWeb).id);
    await _settle(app);

    expect(app.panes, hasLength(20));
    expect(app.presetFor(20), PanePreset.balanced4);
    expect(api.tab(tab.id)!.layout!.presets, {'20': 'balanced4'});
    for (final op in api.batches.expand((batch) => batch)) {
      if (op['op'] != 'tab.layout') continue;
      expect((op['layout'] as Map)['presets'], {'20': 'balanced4'});
    }
  });
}
