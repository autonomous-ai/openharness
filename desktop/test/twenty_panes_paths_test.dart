// Every path that puts a harness into a full tab the desk holds refuses it
// (#4963, Task D2; 128 since #5612): the desk keeps [deskMaxPanes] harnesses a
// tab and drops a `pane.add` past them without a word, so a tile placed here
// past the cap would be gone at the desk's next reply. Each test is a full tab
// the desk holds, with the desk joined; the tab keeps its harnesses and no
// `pane.add` reaches the desk.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/swarm.dart';
import 'package:harness/state/swarm_navigation.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/desk_api.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

const _fullCopy = 'This tab holds 128 harnesses. Open another tab to add more.';

/// A harness the machine lists and no full tab shows.
const _outside = 'a$deskMaxPanes';

/// The machine as the daemon answers it: its list, a fork, and what was asked.
class _Machine extends WsConn {
  _Machine()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final calls = <String>[];

  /// Whether it says it streams terminals. Off by default: an attach would
  /// then wait on a handshake this machine never answers.
  bool terminals = false;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<void> connect() async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    calls.add(type);
    return switch (type) {
      'agents_list' => {
        'agents': [
          for (var i = 0; i < 2 * deskMaxPanes + 2; i++) _agent('a$i'),
        ],
      },
      'agent_fork' => {'agent': _agent('fork'), 'level': 'native'},
      'terminal_capabilities' when terminals => {
        'protocolVersion': TerminalSession.protocolVersion,
        'backend': 'tmux',
        'available': true,
        'features': {'noTakeover': true},
      },
      _ => {},
    };
  }
}

Map<String, dynamic> _agent(String id, {String? parent, String? viewerUrl}) => {
  'id': id,
  'name': 'Harness $id',
  'engine': 'codex',
  'status': 'active',
  'createdAt': DateTime.now().toUtc().toIso8601String(),
  'terminal': {
    'available': true,
    'primary': '',
    'runtimes': [
      {'backend': 'tmux', 'paneId': '%1'},
    ],
  },
  'parentAgentId': ?parent,
  'viewerUrl': ?viewerUrl,
};

class _Fixture {
  _Fixture(this.app, this.api, this.machine, this.full, this.count);
  final AppNotifier app;
  final DeskApi api;
  final _Machine machine;

  /// The tab of [count] harnesses, `a0` on.
  final Swarm full;
  final int count;

  int get harnesses => full.panes.where((p) => p.agentId != null).length;

  bool shows(String agentId) => full.panes.any((p) => p.agentId == agentId);

  /// Every `pane.add` the desk was sent into the full tab since it filled.
  List<Map<String, dynamic>> get addsHere => [
    for (final op in api.batches.expand((batch) => batch))
      if (op['op'] == 'pane.add' && op['tabId'] == full.id) op,
  ];

  /// The tab and the desk both still hold its [count].
  void holdsAll() {
    expect(harnesses, count);
    expect(api.tab(full.id)!.panes, hasLength(count));
    expect(addsHere, isEmpty);
  }
}

/// A tab of [harnesses] adopted harnesses, `a0` on, on a machine that lists
/// twice as many. With [joined], the desk holds it (a desk tab, the desk
/// joined).
Future<_Fixture> _tab({
  int harnesses = deskMaxPanes,
  bool joined = true,
}) async {
  final machine = _Machine();
  final api = DeskApi();
  final app = createApp(connectionForTest: (_) => machine, connected: true)
    ..api = api;
  addTearDown(app.dispose);
  await app.reloadMachineData('m');
  for (var i = 0; i < harnesses; i++) {
    app.adoptSessionForTest(terminal('a$i', []));
  }
  final full = app.activeSwarm;
  if (joined) await app.deskStartForTest();
  api.batches.clear();
  return _Fixture(app, api, machine, full, harnesses);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'moving a harness into a full tab is refused and it stays where it was',
    () async {
      final f = await _tab();
      final app = f.app;
      app.newSwarm(name: 'Other');
      final other = app.activeSwarm;
      await app.addAgentToSwarm('m', _outside, swarmId: other.id);
      final pane = other.panes.singleWhere((p) => p.agentId == _outside);

      expect(
        app.movePaneToSwarm(pane.id, f.full.id, sourceSwarmId: other.id),
        isFalse,
      );

      expect(
        app.lastError,
        'That tab holds 128 harnesses. Close one there to move this in.',
      );
      expect(other.panes, contains(pane));
      expect(f.shows(_outside), isFalse);
      f.holdsAll();
    },
  );

  test(
    'a closed harness does not reopen into a full tab and stays in the list',
    () async {
      final f = await _tab();
      final app = f.app;
      app.selectSwarm(f.full.id);
      await app.closePane(f.full.panes.firstWhere((p) => p.agentId == 'a0').id);
      final closed = app.closedHistory.single.historyId;
      await app.addAgentToSwarm('m', _outside, swarmId: f.full.id);
      expect(f.harnesses, deskMaxPanes);
      f.api.batches.clear();

      expect(app.canReopenClosed(closed), isFalse);
      expect(app.canReopenLastClosed, isFalse);
      expect(app.reopenClosed(historyId: closed), isFalse);

      expect(app.closedHistory.map((entry) => entry.historyId), [closed]);
      expect(f.shows('a0'), isFalse);
      f.holdsAll();
    },
  );

  test(
    'a closed tab does not reopen into a full tab and stays in the list',
    () async {
      final f = await _tab();
      final app = f.app;
      // A tab of two: one harness closed, then the tab; the harness reopened
      // brings the tab back with it, and the tab fills to the cap.
      app.newSwarm(name: 'Pair');
      final pair = app.activeSwarm;
      await app.addAgentToSwarm('m', _outside, swarmId: pair.id);
      await app.addAgentToSwarm('m', 'a${deskMaxPanes + 1}', swarmId: pair.id);
      await app.closePane(
        pair.panes.firstWhere((p) => p.agentId == _outside).id,
      );
      final harness = app.closedHistory.single.historyId;
      await app.closeSwarm(pair.id);
      final tab = app.closedSwarms.single.historyId;
      expect(app.reopenClosed(historyId: harness), isTrue);
      final back = app.swarms.singleWhere((s) => s.id == pair.id);
      for (var i = deskMaxPanes + 2; back.panes.length < deskMaxPanes; i++) {
        await app.addAgentToSwarm('m', 'a$i', swarmId: back.id);
      }
      await app.deskFlushForTest();
      expect(f.api.tab(back.id)!.panes, hasLength(deskMaxPanes));
      f.api.batches.clear();

      expect(app.canReopenClosed(tab), isFalse);
      expect(app.canReopenClosedSwarm, isFalse);
      expect(app.reopenClosed(historyId: tab), isFalse);

      expect(app.closedHistory.map((entry) => entry.historyId), [tab]);
      expect(
        back.panes.any((p) => p.agentId == 'a${deskMaxPanes + 1}'),
        isFalse,
      );
      expect(back.panes, hasLength(deskMaxPanes));
      expect(f.api.tab(back.id)!.panes, hasLength(deskMaxPanes));
      expect(f.api.addsOf('a${deskMaxPanes + 1}'), isEmpty);
    },
  );

  test('a closed tab of more harnesses than the desk keeps does not reopen and stays in the list', () async {
    // A tab past the cap from before the desk was joined: the desk reads it
    // whole.
    final f = await _tab(harnesses: deskMaxPanes + 1);
    final app = f.app;
    expect(f.api.tab(f.full.id)!.panes, hasLength(deskMaxPanes + 1));
    app.newSwarm(name: 'Other');
    await app.closeSwarm(f.full.id);
    await app.deskFlushForTest();
    final closed = app.closedSwarms.single.historyId;
    f.api.batches.clear();

    expect(app.canReopenClosed(closed), isFalse);
    expect(app.canReopenClosedSwarm, isFalse);
    expect(app.reopenClosed(historyId: closed), isFalse);
    await app.deskFlushForTest();

    expect(app.closedHistory.map((entry) => entry.historyId), [closed]);
    expect(app.swarms.any((s) => s.id == f.full.id), isFalse);
    expect(f.api.batches, isEmpty);
  });

  for (final way in ['Add here', 'Open']) {
    test(
      '$way on a stopped harness into a full tab resumes nothing, and the person is told',
      () async {
        final f = await _tab();
        final app = f.app;
        final machine = app.machineStates['m']!;
        machine.agents = [
          ...machine.agents,
          const Agent(
            id: 'saved',
            name: 'Saved work',
            engine: 'codex',
            sessionId: 'conversation',
            status: 'stopped',
          ),
        ];
        final row = swarmDestinations(app)
            .singleWhere((row) => row.agentId == 'saved');

        // The picker hears the refusal as the tab's; Open's other callers,
        // as nothing opened.
        final refused = way == 'Open'
            ? expectLater(
                activateSwarmDestination(
                  app,
                  row,
                  destinationSwarmId: f.full.id,
                ),
                completion(isFalse),
              )
            : expectLater(
                activateSwarmSearchSelection(
                  app,
                  SwarmSearchSelection(row, SwarmSearchAction.addHere),
                  destinationSwarmId: f.full.id,
                ),
                throwsA(isA<SwarmFull>()),
              );
        await pumpEventQueue();

        expect(f.machine.calls, isNot(contains('agent_resume')));
        expect(app.lastError, _fullCopy);
        await refused;
        expect(f.shows('saved'), isFalse);
        f.holdsAll();
      },
    );
  }

  test(
    'a harness started from a full tab is not placed, and the person is told',
    () async {
      final f = await _tab();
      final app = f.app;

      await app.handleMachineEventForTest('m', {
        'type': 'agent_synced',
        'payload': {'agent': _agent('kid', parent: 'a0')},
      });

      expect(app.lastError, _fullCopy);
      expect(app.allPanes.any((p) => p.agentId == 'kid'), isFalse);
      // Still the machine's, so ⌘O finds it.
      expect(app.machineStates['m']!.agents.any((a) => a.id == 'kid'), isTrue);
      f.holdsAll();
    },
  );

  test('a new harness is not created into a full tab', () async {
    final f = await _tab();
    final app = f.app;

    final error = await app.createAgent(
      'm',
      engine: 'codex',
      folder: '/work',
      swarmId: f.full.id,
    );

    expect(error, 'This tab is full. Open a new tab to start a harness.');
    expect(f.machine.calls, isNot(contains('agent_create')));
    f.holdsAll();
  });

  for (final joined in [true, false]) {
    testWidgets(
      joined ? 'a full tab offers no split' : 'signed out, a tab of 20 offers no split either, and one of 19 does',
      (tester) async {
        final f = await _tab(
          harnesses: joined ? deskMaxPanes : deskMaxArrangedTiles,
          joined: joined,
        );
        final app = f.app;
        await mount(tester, app);
        await tester.pump(const Duration(milliseconds: 100));

        expect(app.preparePaneSplit(PaneResizeAxis.x), isNull);
        expect(app.preparePaneSplit(PaneResizeAxis.y), isNull);
        if (joined) {
          f.holdsAll();
        } else {
          // A 21st tile would pass [deskMaxArrangedTiles] (#5612). With one
          // closed the same tab splits, so the refusal is not the room on
          // screen.
          await app.closePane(f.full.panes.last.id);
          await tester.pump(const Duration(milliseconds: 100));
          expect(app.preparePaneSplit(PaneResizeAxis.x), isNotNull);
        }
        await tester.pumpWidget(const SizedBox());
      },
    );
  }

  test('a fork from a full tab opens in a tab of its own', () async {
    final f = await _tab();
    final app = f.app;
    app.selectSwarm(f.full.id);
    app.focusPane(f.full.panes.firstWhere((p) => p.agentId == 'a0').id);

    // The pane's own Fork.
    final result = await app.forkAgent('m', 'a0');
    expect(result.error, isNull);
    expect(result.agentId, 'fork');
    expect(app.activeSwarm, isNot(same(f.full)));
    expect(app.activeSwarm.panes.map((p) => p.agentId), ['fork']);

    // The dial's fork, placed by the window.
    app.selectSwarm(f.full.id);
    await app.placeFork('m', _outside, sourceAgentId: 'a0');
    expect(app.activeSwarm, isNot(same(f.full)));
    expect(app.activeSwarm.panes.map((p) => p.agentId), [_outside]);

    expect(f.shows('fork'), isFalse);
    expect(f.shows(_outside), isFalse);
    f.holdsAll();
  });

  test('revealing a harness from a full tab opens a new tab', () async {
    final f = await _tab();
    final app = f.app;
    app.selectSwarm(f.full.id);

    await app.revealAgentFromAlert('m', _outside);

    expect(app.activeSwarm, isNot(same(f.full)));
    expect(app.activeSwarm.panes.map((p) => p.agentId), [_outside]);
    expect(f.shows(_outside), isFalse);
    f.holdsAll();
  });

  test(
    'a device turning to a harness from a full tab opens a new tab',
    () async {
      final f = await _tab();
      final app = f.app;
      app.selectSwarm(f.full.id);

      await app.focusAgentFromDevice('m', _outside);

      expect(app.activeSwarm, isNot(same(f.full)));
      expect(app.activeSwarm.panes.map((p) => p.agentId), [_outside]);
      expect(f.shows(_outside), isFalse);
      f.holdsAll();
    },
  );

  test(
    'a harness its machine brings back to a full tab opens in a new tab',
    () async {
      final f = await _tab();
      final app = f.app;
      app.selectSwarm(f.full.id);
      app.selectedMachineId = 'm';
      final machine = app.machineStates['m']!;
      await app.handleEventForTest('m', {
        'type': 'node_status',
        'payload': {'online': false},
      });
      // Selected while the machine was away, and shown in no tab yet.
      machine.pendingOfflineAgentId = _outside;
      f.machine.terminals = true;

      await app.handleEventForTest('m', {
        'type': 'node_status',
        'payload': {'online': true},
      });
      for (var i = 0; i < 100 && machine.pendingOfflineAgentId != null; i++) {
        await pumpEventQueue();
      }

      expect(machine.pendingOfflineAgentId, isNull);
      expect(app.activeSwarm, isNot(same(f.full)));
      expect(app.activeSwarm.panes.map((p) => p.agentId), [_outside]);
      expect(f.shows(_outside), isFalse);
      f.holdsAll();
    },
  );

  test(
    'a viewer takes a tile: with it, a tab of 127 harnesses is full',
    () async {
      // One count bounds a tab, its tiles, so the desk's count of harnesses
      // never binds first (#5612).
      final f = await _tab(harnesses: deskMaxPanes - 1);
      final app = f.app;

      await app.handleMachineEventForTest('m', {
        'type': 'agent_synced',
        'payload': {'agent': _agent('a0', viewerUrl: 'http://127.0.0.1:4179/')},
      });
      expect(f.full.panes.where((p) => p.isWeb), hasLength(1));
      expect(f.full.panes, hasLength(deskMaxPanes));

      await app.assignAgentToPane(null, 'm', _outside, swarmId: f.full.id);

      expect(app.lastError, _fullCopy);
      expect(f.shows(_outside), isFalse);
      expect(f.full.panes, hasLength(deskMaxPanes));
      f.holdsAll();
    },
  );

  test('twenty harnesses and a viewer are Main left: nothing of 21 tiles is kept or sent, and the desk\'s shape for 20 still applies', () async {
    final f = await _tab(harnesses: deskMaxArrangedTiles);
    final app = f.app;
    await app.handleMachineEventForTest('m', {
      'type': 'agent_synced',
      'payload': {'agent': _agent('a0', viewerUrl: 'http://127.0.0.1:4179/')},
    });
    final count = f.full.panes.length;
    expect(count, deskMaxArrangedTiles + 1);
    final key = '$count:manual';

    // A person's hand: a shape from the full palette and the 21 tiles sized.
    // Past [deskMaxArrangedTiles] neither is taken (#5612).
    app.setPreset(count, PanePreset.balanced4);
    f.full.savePaneSizes(
      key,
      PaneArrangement([
        for (var i = 0; i < count; i++)
          Rect.fromLTRB(i / count, 0, (i + 1) / count, 1),
      ]),
    );
    app.persistLayoutForTest();
    await app.deskFlushForTest();
    await app.deskFetchForTest();

    expect(f.full.paneSizes.keys, isNot(contains(key)));
    expect(f.full.presets, isNot(contains(count)));
    expect(app.presetFor(count), PanePreset.mainAndGrid);
    final layouts = [
      for (final op in f.api.batches.expand((batch) => batch))
        if (op['op'] == 'tab.layout') op['layout'] as Map,
    ];
    expect(
      layouts.expand((l) => (l['sizes'] as Map?)?.keys ?? const []),
      isNot(contains(key)),
    );
    expect(
      layouts.expand((l) => (l['presets'] as Map?)?.keys ?? const []),
      isNot(contains('$count')),
    );

    // Another window lays the tab out: the desk's layout replaces what it
    // holds here, and the 21 tiles stay Main left.
    final held = f.api.tab(f.full.id)!;
    f.api.doc = DeskDoc(
      revision: f.api.doc.revision + 1,
      tabs: [
        for (final t in f.api.doc.tabs)
          t.id == held.id
              ? t.copyWith(
                  layout: DeskLayout(
                    presets: {'$deskMaxArrangedTiles': PanePreset.balanced3.id},
                    sizes: held.layout?.sizes ?? const {},
                  ),
                )
              : t,
      ],
    );
    await app.deskFetchForTest();

    expect(f.full.presets[deskMaxArrangedTiles], PanePreset.balanced3);
    expect(app.presetFor(count), PanePreset.mainAndGrid);
  });

  test('a tab takes the 128th harness and refuses the 129th', () async {
    final f = await _tab(harnesses: deskMaxPanes - 1);
    final app = f.app;

    await app.assignAgentToPane(null, 'm', _outside, swarmId: f.full.id);
    await app.deskFlushForTest();

    expect(app.lastError, isNull);
    expect(f.shows(_outside), isTrue);
    expect(f.harnesses, deskMaxPanes);
    expect(f.api.tab(f.full.id)!.panes, hasLength(deskMaxPanes));

    const next = 'a${deskMaxPanes + 1}';
    await app.assignAgentToPane(null, 'm', next, swarmId: f.full.id);
    await app.deskFlushForTest();

    expect(app.lastError, _fullCopy);
    expect(f.shows(next), isFalse);
    expect(f.harnesses, deskMaxPanes);
    expect(f.api.addsOf(next), isEmpty);
  });
}
