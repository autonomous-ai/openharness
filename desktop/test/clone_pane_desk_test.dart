// A clone tile is the tab's own on the desk (#5664, AGENTS.md 14): every
// Desktop of the person's shows it in that tab and follows it, Cancel works
// from any of them, and the agent fills the same tile everywhere. Only the
// Desktop that pressed Start brings it to front.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/github_repository.dart';
import 'package:harness/core/project_folder.dart';
import 'package:harness/shared/widgets/app_choice_picker.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/harness_placement.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/widgets/agent_drag.dart' show PaneCloseButton;
import 'package:harness/widgets/agent_picker.dart';
import 'package:harness/ws/ws_conn.dart'
    show WsRequestFailure, WsRequestTimeout;

import 'clone_pane_test.dart' show startFromRepository;
import 'support/desk_api.dart';
import 'support/slow_clone_machine.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show MemoryStore, createApp;

/// A desk that answers no write past [most], so a window that writes without
/// end fails its test rather than hanging it.
class _BoundedDesk extends DeskApi {
  static const most = 50;

  /// A backend from before clone tiles: it refuses a write with any clone op,
  /// or a seeded tab's clones (400), whole.
  bool takesClones = true;

  static bool _names(Map<String, dynamic> op) =>
      '${op['op']}'.startsWith('clone.') ||
      (op['tabs'] as List? ?? const []).any(
        (tab) => (tab as Map).containsKey('clones'),
      );

  /// The daemon has no session: a write is answered null, and the window
  /// keeps its tabs to itself until it joins the desk again.
  bool signedOut = false;

  @override
  Future<Map<String, dynamic>?> deskOps(List<Map<String, dynamic>> ops) {
    if (signedOut) return Future.value();
    if (!takesClones && ops.any(_names)) {
      refusals.add(400);
    }
    if (batches.length < most) return super.deskOps(ops);
    batches.add(ops);
    return Completer<Map<String, dynamic>?>().future;
  }
}

/// One of the person's Desktops on [desk], with its own fake of machine `m`.
Future<(AppNotifier, SlowCloneMachine)> _desktop(
  WidgetTester tester,
  DeskApi desk, {
  String? agent,
  MemoryStore? store,
}) async {
  final machine = SlowCloneMachine();
  final app = createApp(store: store, connectionForTest: (_) => machine)
    ..api = desk;
  if (store != null) await app.restorePaneLayoutForTest();
  if (agent != null) app.adoptSessionForTest(terminal(agent, []));
  await app.deskStartForTest();
  await tester.pump();
  return (app, machine);
}

/// Every write still out, sent, and the desk read again.
Future<void> _sync(WidgetTester tester, AppNotifier app) async {
  await tester.pump();
  await app.deskFlushForTest();
  await app.deskFetchForTest();
  await tester.pump();
}

TerminalPane? _cloneTile(AppNotifier app, String tabId) => app.swarms
    .firstWhere((tab) => tab.id == tabId)
    .panes
    .where((pane) => pane.clone != null)
    .firstOrNull;

/// The tab's tiles as [app] shows them, in order: an agent by its id, a clone
/// tile as `clone`.
List<String> _order(AppNotifier app, String tabId) => [
  for (final pane in app.swarms.firstWhere((tab) => tab.id == tabId).panes)
    pane.clone != null ? 'clone' : '${pane.agentId}',
];

/// Desktops A and B on one desk, both with the tab where A holds [agents] and
/// then started a clone, shown in front on each.
Future<
  ({
    AppNotifier a,
    AppNotifier b,
    SlowCloneMachine ma,
    SlowCloneMachine mb,
    String tabId,
  })
>
_cloningOnTwo(
  WidgetTester tester,
  DeskApi desk, {
  List<String> agents = const ['a0'],
  String? engine,
}) async {
  final (a, ma) = await _desktop(tester, desk, agent: agents.first);
  for (final agent in agents.skip(1)) {
    a.adoptSessionForTest(terminal(agent, []));
  }
  final (b, mb) = await _desktop(tester, desk, agent: 'b0');
  addTearDown(() async {
    ma.endClones();
    mb.endClones();
    await tester.pumpWidget(const SizedBox());
    a.dispose();
    b.dispose();
  });
  if (engine != null) await a.agentPreference.remember(engine);
  a.persistLayoutForTest();
  await _sync(tester, a);
  final tabId = a.activeSwarmId;
  await mount(tester, a);
  await startFromRepository(tester);
  await tester.pumpWidget(const SizedBox());
  await _sync(tester, a);
  await _sync(tester, b);
  b.selectSwarm(tabId);
  await tester.pump();
  expect(_order(b, tabId), [...agents, 'clone']);
  return (a: a, b: b, ma: ma, mb: mb, tabId: tabId);
}

/// A start from a repository in a tab of its own on [app]: the tab's id.
Future<String> _startInNewTab(WidgetTester tester, AppNotifier app) async {
  unawaited(
    app.createAgent(
      'm',
      engine: 'codex',
      folder: '',
      projectFolder: ProjectFolderRequest.remote(
        GitHubRepository.parse('owner/big-repo')!,
      ),
      swarmId: app.activeSwarmId,
      placement: HarnessPlacement.newTab,
    ),
  );
  await tester.pump();
  return app.activeSwarmId;
}

/// The end of a test whose agents the fixture's machine cannot attach: the
/// windows close in its body, and every timer theirs runs out.
Future<void> _quit(
  WidgetTester tester,
  List<(AppNotifier, SlowCloneMachine)> desktops,
) async {
  for (final (_, machine) in desktops) {
    machine.endClones();
  }
  await tester.pump();
  for (final (app, _) in desktops) {
    app.dispose();
  }
  await tester.pump(const Duration(minutes: 1));
}

/// Presses Move on [app]'s tile that [_order] calls [tile], [by] places.
void _move(AppNotifier app, String tile, int by) {
  app.focusPane(app.panes[_order(app, app.activeSwarmId).indexOf(tile)].id);
  app.movePaneBy(by);
}

/// A dialog opened or closed is drawn; a terminal still connecting beside it
/// turns for as long as it waits, so nothing here settles.
Future<void> _drawn(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
}

/// What a machine answers for a start whose agent is made.
Map<String, dynamic> _created(Object? creationId) => {
  'creationId': creationId,
  'state': 'created',
  'agent': {
    'id': 'big',
    'name': 'big-repo',
    'engine': 'codex',
    'terminalAvailable': true,
  },
};

String _creationId(int n) =>
    'c${n.toString().padLeft(4, '0')}'.padRight(32, 'x');

void main() {
  testWidgets('A starts a clone; B shows its tile in that tab without focus; '
      "B cancels, and A's tile goes", (tester) async {
    final desk = DeskApi();
    final (a, machineA) = await _desktop(tester, desk, agent: 'a0');
    final (b, machineB) = await _desktop(tester, desk, agent: 'a1');
    addTearDown(() async {
      machineA.endClones();
      machineB.endClones();
      await tester.pumpWidget(const SizedBox());
      a.dispose();
      b.dispose();
    });
    await _sync(tester, a);
    final tabId = a.activeSwarmId;

    // Desktop A: New Harness from a repository, Start.
    await mount(tester, a);
    await startFromRepository(tester);
    final tileA = _cloneTile(a, tabId)!;
    expect(a.focusedPane, same(tileA), reason: 'A pressed Start');
    await tester.pumpWidget(const SizedBox());
    await _sync(tester, a);
    final entry = desk.tab(tabId)!.clones.single;
    expect(entry.repository, 'owner/big-repo');
    expect(entry.creationId, machineA.clones.single.$1['creationId']);
    expect(entry.toJson().values, isNot(contains(contains('https'))));
    expect(desk.tab(tabId)!.panes.map((p) => p.agentId), ['a0']);

    // Desktop B hears the desk: the tile is in that tab, at its place, and
    // B's own view stays where the person left it.
    final bTab = b.activeSwarmId;
    final bFocus = b.focusedPane;
    await _sync(tester, b);
    final tileB = _cloneTile(b, tabId)!;
    expect(b.swarms.firstWhere((t) => t.id == tabId).panes.indexOf(tileB), 1);
    expect(b.activeSwarmId, bTab, reason: 'no tab comes to front on B');
    expect(b.focusedPane, same(bFocus), reason: 'no focus moves on B');
    expect(tileB.clone!.repository, 'owner/big-repo');
    // B follows the start itself: it asks how it goes.
    expect(machineB.statuses.single.$1, {'creationId': entry.creationId});
    expect(machineB.clones, isEmpty, reason: 'B starts nothing');

    // The person, at B, opens that tab and presses Cancel; the machine, which
    // the fixture has as offline, is there.
    b.machineStates['m']!.nodeOnline = null;
    await mount(tester, b);
    b.selectSwarm(tabId);
    await tester.pump();
    expect(find.textContaining('Cloning owner/big-repo'), findsOneWidget);
    await tester.tap(find.byKey(const Key('clone-pane-cancel')));
    await tester.pump();
    final cancel = machineB.asked.where(
      (asked) => asked.$1 == 'project_clone_cancel',
    );
    expect(cancel.single.$2, {'repositoryUrl': 'owner/big-repo'});
    machineB.statuses.last.$2.complete({
      'creationId': entry.creationId,
      'state': 'failed',
      'failure': {'code': 'CLONE_CANCELLED'},
    });
    await tester.pump();
    await tester.pump();
    expect(_cloneTile(b, tabId), isNull);
    await tester.pumpWidget(const SizedBox());
    await _sync(tester, b);
    expect(desk.tab(tabId)!.clones, isEmpty);

    // A hears it: its tile goes, and A sends no Cancel of its own.
    await _sync(tester, a);
    expect(_cloneTile(a, tabId), isNull);
    expect(a.panes, isNot(contains(tileA)));
    expect(
      machineA.asked.where((asked) => asked.$1 == 'project_clone_cancel'),
      isEmpty,
    );
  });

  // Only the window where the person pressed Cancel, × or Close closes a tab
  // with its last tile: what another window last read of the tab may be old,
  // and a close takes every agent in it off every computer.
  for (final (why, answers) in [
    (
      'the start was cancelled',
      <Map<String, dynamic>>[
        {
          'state': 'failed',
          'failure': {'code': 'CLONE_CANCELLED'},
        },
      ],
    ),
    (
      'its computer lost track of a start whose clone was cancelled',
      <Map<String, dynamic>>[
        {'state': 'unconfirmed'},
        {
          'revision': 3,
          'clone': {'phase': 'cancelled'},
        },
        {'state': 'unconfirmed'},
      ],
    ),
    (
      'its computer no longer knows the start',
      <Map<String, dynamic>>[
        {'state': 'missing'},
      ],
    ),
  ]) {
    testWidgets('B wakes and hears $why before it reads the desk: the tab, and '
        'the agents A added to it, stay', (tester) async {
      final desk = DeskApi();
      final (a, ma) = await _desktop(tester, desk, agent: 'a0');
      final (b, mb) = await _desktop(tester, desk, agent: 'b0');
      await _sync(tester, a);
      final tabId = await _startInNewTab(tester, a);
      await _sync(tester, a);
      await _sync(tester, b);
      expect(_order(b, tabId), ['clone']);

      // B sleeps. On A agents join the tab, then the person presses Cancel.
      for (final id in ['a1', 'a2', 'a3']) {
        await a.assignAgentToPane(null, 'm', id, swarmId: tabId);
      }
      a.machineStates['m']!.nodeOnline = null;
      unawaited(a.requestClosePane(_cloneTile(a, tabId)!.id));
      await tester.pump();
      ma.clones.single.$2.complete({
        'creationId': ma.clones.single.$1['creationId'],
        'state': 'failed',
        'failure': {'code': 'CLONE_CANCELLED'},
      });
      await tester.pump();
      await _sync(tester, a);
      expect(desk.tab(tabId)!.clones, isEmpty);

      // B wakes: its machine answers before its desk read.
      for (final answer in answers) {
        final asked = answer.containsKey('revision') ? mb.watches : mb.statuses;
        asked.last.$2.complete(answer);
        await tester.pump();
        await tester.pump();
      }
      await _sync(tester, b);
      await _sync(tester, a);
      expect(
        desk.batches.expand((batch) => batch).map((op) => op['op']),
        isNot(contains('tab.close')),
      );
      for (final app in [a, b]) {
        expect(_order(app, tabId), ['a1', 'a2', 'a3']);
      }
      await _quit(tester, [(a, ma), (b, mb)]);
    });
  }

  testWidgets("Cancel on a tab's only tile closes the tab where it was "
      'pressed; a Cancel from another screen takes the tile alone', (
    tester,
  ) async {
    final desk = DeskApi();
    final (a, ma) = await _desktop(tester, desk, agent: 'a0');
    final (b, mb) = await _desktop(tester, desk, agent: 'b0');
    await _sync(tester, a);
    final cancelled = {
      'state': 'failed',
      'failure': {'code': 'CLONE_CANCELLED'},
    };

    // Pressed here.
    final pressed = await _startInNewTab(tester, a);
    await _sync(tester, a);
    a.machineStates['m']!.nodeOnline = null;
    unawaited(a.requestClosePane(_cloneTile(a, pressed)!.id));
    await tester.pump();
    ma.clones.last.$2.complete(cancelled);
    await tester.pump();
    await _sync(tester, a);
    expect(desk.tab(pressed), isNull);

    // Pressed on the phone: both Desktops hear it from the machine.
    final elsewhere = await _startInNewTab(tester, a);
    await _sync(tester, a);
    await _sync(tester, b);
    ma.clones.last.$2.complete(cancelled);
    mb.statuses.last.$2.complete(cancelled);
    await tester.pump();
    await _sync(tester, a);
    await _sync(tester, b);
    expect(desk.tab(elsewhere)!.tiles, isEmpty);
    for (final app in [a, b]) {
      expect(_order(app, elsewhere), isEmpty);
    }
    await _quit(tester, [(a, ma), (b, mb)]);
  });

  testWidgets('the clone finishes: A and B both get the agent in the same '
      'tile', (tester) async {
    final desk = DeskApi();
    final (a, machineA) = await _desktop(tester, desk, agent: 'a0');
    final (b, machineB) = await _desktop(tester, desk, agent: 'a1');
    addTearDown(() async {
      machineA.endClones();
      machineB.endClones();
      await tester.pumpWidget(const SizedBox());
      a.dispose();
      b.dispose();
    });
    await _sync(tester, a);
    final tabId = a.activeSwarmId;
    await mount(tester, a);
    await startFromRepository(tester);
    final tileA = _cloneTile(a, tabId)!;
    await _sync(tester, a);
    await _sync(tester, b);
    final tileB = _cloneTile(b, tabId)!;

    // A's machine says the agent is made.
    final (create, created) = machineA.clones.single;
    created.complete({
      'creationId': create['creationId'],
      'state': 'created',
      'agent': {
        'id': 'big',
        'name': 'big-repo',
        'engine': 'codex',
        'terminalAvailable': true,
      },
    });
    await tester.pump();
    await tester.pump();
    expect(tileA.agentId, 'big');
    expect(tileA.clone, isNull);
    await tester.pumpWidget(const SizedBox());
    await _sync(tester, a);
    expect(desk.tab(tabId)!.clones, isEmpty);
    expect(desk.tab(tabId)!.panes.map((p) => p.agentId), ['a0', 'big']);

    // B: the agent arrives in B's tile, the same tile at the same place.
    await _sync(tester, b);
    final bTab = b.swarms.firstWhere((t) => t.id == tabId);
    expect(bTab.panes.map((p) => p.agentId), ['a0', 'big']);
    expect(bTab.panes[1], same(tileB));
    expect(tileB.clone, isNull);
    expect(machineB.clones, isEmpty);
  });

  testWidgets('a restart brings the tile back from the desk', (tester) async {
    final desk = DeskApi();
    final store = MemoryStore();
    final (before, first) = await _desktop(
      tester,
      desk,
      agent: 'a0',
      store: store,
    );
    await _sync(tester, before);
    final tabId = before.activeSwarmId;
    await mount(tester, before);
    await startFromRepository(tester);
    final creationId = first.clones.single.$1['creationId'];
    await tester.pumpWidget(const SizedBox());
    await _sync(tester, before);
    first.endClones();
    before.dispose();
    await tester.pump();
    expect(store.values.containsKey('clone_panes_v1'), isFalse);

    // The app opens again and joins the desk: the tile is where it was, and
    // asks how the start went rather than starting it again.
    final (app, machine) = await _desktop(tester, desk, store: store);
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
    final tab = app.swarms.firstWhere((t) => t.id == tabId);
    final tile = _cloneTile(app, tabId)!;
    expect(tab.panes.indexOf(tile), 1);
    expect(machine.clones, isEmpty);
    expect(machine.statuses.single.$1, {'creationId': creationId});

    machine.statuses.single.$2.complete({
      'creationId': creationId,
      'state': 'created',
      'agent': {
        'id': 'big',
        'name': 'big-repo',
        'engine': 'codex',
        'terminalAvailable': true,
      },
    });
    await tester.pump();
    await tester.pump();
    expect(tile.agentId, 'big');
    await _sync(tester, app);
    expect(desk.tab(tabId)!.clones, isEmpty);
    expect(desk.tab(tabId)!.panes.map((p) => p.agentId), ['a0', 'big']);
  });

  testWidgets('a Desktop follows at most 19 clone tiles at once; the next is '
      'followed when one ends', (tester) async {
    final tabId = 'd' * 32;
    final desk = DeskApi()
      ..doc = DeskDoc(
        revision: 1,
        tabs: [
          DeskTab(
            id: tabId,
            name: 'Clones',
            nameIsCustom: true,
            panes: const [DeskPaneRef(machineId: 'm', agentId: 'a0')],
            clones: [
              for (var i = 0; i < 20; i++)
                DeskCloneRef(
                  machineId: 'm',
                  creationId: _creationId(i),
                  repository: 'owner/repo-$i',
                  engine: 'codex',
                  index: i + 1,
                ),
            ],
          ),
        ],
      );
    final (app, machine) = await _desktop(tester, desk);
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
    final tab = app.swarms.firstWhere((t) => t.id == tabId);
    expect(tab.panes.where((p) => p.clone != null), hasLength(20));
    expect(machine.statuses, hasLength(19));
    final followed = {
      for (final (asked, _) in machine.statuses) asked['creationId'],
    };
    expect(followed, isNot(contains(_creationId(19))));

    // One ends cancelled: its tile goes, and the 20th is followed.
    machine.statuses.first.$2.complete({
      'creationId': _creationId(0),
      'state': 'cancelled',
    });
    await tester.pump();
    await tester.pump();
    expect(tab.panes.where((p) => p.clone != null), hasLength(19));
    expect(machine.statuses.last.$1, {'creationId': _creationId(19)});
  });

  for (final moved in ['clone', 'a0']) {
    testWidgets('B moves ${moved == 'clone' ? 'the clone tile' : 'the agent '
                  'beside it'}: A shows the same order, and nothing is written '
        'after that', (tester) async {
      final desk = DeskApi();
      final (:a, :b, ma: _, mb: _, :tabId) = await _cloningOnTwo(tester, desk);
      final tile = _cloneTile(a, tabId);
      final before = desk.batches.length;
      _move(b, moved, moved == 'clone' ? -1 : 1);
      for (var round = 0; round < 4; round++) {
        await _sync(tester, b);
        await _sync(tester, a);
      }
      expect(_order(b, tabId), ['clone', 'a0']);
      expect(_order(a, tabId), ['clone', 'a0']);
      expect(_cloneTile(a, tabId), same(tile), reason: 'moved, not made again');
      expect(desk.batches.length - before, 1, reason: "B's move, once");
    });
  }

  for (final (aTile, aBy, bTile, bBy) in [
    ('clone', -1, 'clone', -2),
    ('clone', -2, 'a0', 1),
    ('a0', 2, 'a1', 1),
  ]) {
    testWidgets('A moves $aTile by $aBy as B moves $bTile by $bBy: both '
        'settle on one order, in a bounded number of writes', (tester) async {
      final desk = DeskApi();
      final (:a, :b, ma: _, mb: _, :tabId) = await _cloningOnTwo(
        tester,
        desk,
        agents: ['a0', 'a1'],
      );
      final before = desk.batches.length;
      _move(a, aTile, aBy);
      _move(b, bTile, bBy);
      for (var round = 0; round < 3; round++) {
        await _sync(tester, a);
        await _sync(tester, b);
      }
      expect(_order(a, tabId), _order(b, tabId));
      expect(_order(a, tabId), unorderedEquals(['a0', 'a1', 'clone']));
      final settled = desk.batches.length;
      expect(settled - before, lessThanOrEqualTo(3));
      for (var round = 0; round < 3; round++) {
        await _sync(tester, a);
        await _sync(tester, b);
      }
      expect(desk.batches, hasLength(settled), reason: 'settled for good');
    });
  }

  testWidgets('a clone back on the desk after its agent filled the tile (a '
      'write sent again, its first answer lost): the tab keeps the agent '
      'once, and the desk is left alone', (tester) async {
    final desk = _BoundedDesk();
    final (:a, :b, :ma, mb: _, :tabId) = await _cloningOnTwo(tester, desk);
    final entry = desk.tab(tabId)!.clones.single;
    ma.clones.single.$2.complete(_created(entry.creationId));
    await tester.pump();
    await _sync(tester, a);
    expect(_order(a, tabId), ['a0', 'big']);

    await desk.deskOps([
      {'op': 'clone.add', 'tabId': tabId, ...entry.toJson()},
    ]);
    await _sync(tester, a);
    expect(_order(a, tabId), ['a0', 'clone', 'big']);
    ma.statuses.last.$2.complete(_created(entry.creationId));
    for (var round = 0; round < 3; round++) {
      await _sync(tester, a);
      await _sync(tester, b);
    }
    expect(_order(a, tabId), ['a0', 'big']);
    expect(_order(b, tabId), ['a0', 'big']);
    expect(desk.tab(tabId)!.clones, isEmpty);
    expect(
      ma.asked.where((asked) => asked.$1 == 'project_clone_cancel'),
      isEmpty,
    );
    final settled = desk.batches.length;
    await _sync(tester, a);
    await _sync(tester, b);
    expect(desk.batches, hasLength(settled));
  });

  testWidgets('A and B hear the agent is made at once: one pane each, at the '
      "tile's place, and one on the desk", (tester) async {
    final desk = DeskApi();
    final (:a, :b, :ma, :mb, :tabId) = await _cloningOnTwo(tester, desk);
    final tileA = _cloneTile(a, tabId)!, tileB = _cloneTile(b, tabId)!;
    final id = desk.tab(tabId)!.clones.single.creationId;
    final before = desk.batches.length;
    // Neither write lands before both have heard.
    final gate = desk.writeGate = Completer<void>();
    ma.clones.single.$2.complete(_created(id));
    mb.statuses.single.$2.complete(_created(id));
    await tester.pump();
    await tester.pump();
    expect(tileA.agentId, 'big');
    expect(tileB.agentId, 'big');
    expect(desk.batches.length - before, 2, reason: 'both writes are out');
    desk.writeGate = null;
    gate.complete();
    for (var round = 0; round < 3; round++) {
      await _sync(tester, a);
      await _sync(tester, b);
    }
    for (final (app, tile) in [(a, tileA), (b, tileB)]) {
      expect(_order(app, tabId), ['a0', 'big']);
      expect(app.swarms.firstWhere((t) => t.id == tabId).panes[1], same(tile));
    }
    expect(desk.tab(tabId)!.clones, isEmpty);
    expect(desk.tab(tabId)!.panes.map((p) => p.agentId), ['a0', 'big']);
    expect(
      [
        for (final op in desk.batches.skip(before).expand((ops) => ops))
          if (op['op'] != 'tab.layout') op['op'],
      ],
      ['clone.remove', 'pane.add', 'clone.remove', 'pane.add'],
      reason: 'the same fill twice, nothing after',
    );
  });

  /// One Desktop, signed in to [desk], that just pressed Start for a
  /// repository in its tab.
  Future<(AppNotifier, SlowCloneMachine, String)> startedOn(
    WidgetTester tester,
    DeskApi desk, {
    void Function(String tabId)? beforeStart,
  }) async {
    final (app, machine) = await _desktop(tester, desk, agent: 'a0');
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
    await _sync(tester, app);
    final tabId = app.activeSwarmId;
    beforeStart?.call(tabId);
    await mount(tester, app);
    await startFromRepository(tester);
    return (app, machine, tabId);
  }

  group('the desk does not take the tile', () {
    for (final (why, refuse) in [
      (
        'a backend that refuses it (400)',
        (_BoundedDesk desk, String tabId) => desk.takesClones = false,
      ),
      (
        'a tab another computer just filled, answered 200',
        (_BoundedDesk desk, String tabId) => desk.doc = DeskDoc(
          revision: desk.doc.revision + 1,
          tabs: [
            for (final tab in desk.doc.tabs)
              tab.id != tabId
                  ? tab
                  : tab.copyWith(
                      panes: [
                        ...tab.panes,
                        for (var i = 1; i < deskMaxPanes; i++)
                          DeskPaneRef(machineId: 'm', agentId: 'other$i'),
                      ],
                    ),
          ],
        ),
      ),
    ]) {
      testWidgets("$why: it stays this window's, its Cancel works, and it is "
          'not written again', (tester) async {
        final desk = _BoundedDesk();
        final (app, machine, tabId) = await startedOn(
          tester,
          desk,
          beforeStart: (tabId) => refuse(desk, tabId),
        );
        await tester.pumpWidget(const SizedBox());
        for (var round = 0; round < 3; round++) {
          await _sync(tester, app);
        }
        final tile = _cloneTile(app, tabId);
        expect(tile, isNotNull, reason: 'its clone is running');
        expect(desk.tab(tabId)!.clones, isEmpty);
        expect(
          [
            for (final op in desk.batches.expand((ops) => ops))
              if ('${op['op']}'.startsWith('clone.')) op['op'],
          ],
          ['clone.add'],
          reason: 'asked once, never again',
        );
        expect(
          machine.asked.where((asked) => asked.$1 == 'project_clone_cancel'),
          isEmpty,
        );

        // The person moves it, then presses its ×: the clone stops and the
        // tile goes, with nothing of it on the desk.
        app.machineStates['m']!.nodeOnline = null;
        final writes = desk.batches.length;
        app.focusPane(tile!.id);
        app.movePaneBy(-1);
        await _sync(tester, app);
        await app.requestClosePane(tile.id);
        await tester.pump();
        expect(
          machine.asked
              .where((asked) => asked.$1 == 'project_clone_cancel')
              .length,
          1,
        );
        machine.clones.single.$2.complete({
          'creationId': tile.clone!.creationId,
          'state': 'cancelled',
        });
        await _sync(tester, app);
        expect(_cloneTile(app, tabId), isNull);
        expect(desk.batches, hasLength(writes));
      });
    }

    testWidgets('its agent fills it all the same, and goes on the desk', (
      tester,
    ) async {
      final desk = _BoundedDesk()..takesClones = false;
      final (app, machine, tabId) = await startedOn(tester, desk);
      await tester.pumpWidget(const SizedBox());
      await _sync(tester, app);
      final tile = _cloneTile(app, tabId);
      expect(tile, isNotNull);
      final (create, created) = machine.clones.single;
      created.complete(_created(create['creationId']));
      await tester.pump();
      await _sync(tester, app);
      expect(tile!.agentId, 'big');
      expect(_order(app, tabId), ['a0', 'big']);
      expect(desk.tab(tabId)!.panes.map((p) => p.agentId), ['a0', 'big']);
    });

    testWidgets('a start in a new tab keeps its tab: the rest of the refused '
        'write goes without the tile', (tester) async {
      final desk = _BoundedDesk()..takesClones = false;
      final (app, machine) = await _desktop(tester, desk, agent: 'a0');
      addTearDown(() async {
        machine.endClones();
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      });
      await _sync(tester, app);
      final refused = await app.createAgent(
        'm',
        engine: 'codex',
        folder: '',
        projectFolder: ProjectFolderRequest.remote(
          GitHubRepository.parse('owner/big-repo')!,
        ),
        swarmId: app.activeSwarmId,
        placement: HarnessPlacement.newTab,
      );
      expect(refused, isNull);
      final tabId = app.activeSwarmId;
      for (var round = 0; round < 3; round++) {
        await _sync(tester, app);
      }
      expect(app.activeSwarmId, tabId);
      expect(_cloneTile(app, tabId), isNotNull);
      expect(desk.tab(tabId), isNotNull, reason: 'the tab is on the desk');
    });
  });

  for (final (backend, takesClones) in [
    ('the desk read meanwhile', true),
    ('a backend that refuses clone tiles', false),
  ]) {
    testWidgets('a clone cancelled while its add is out, $backend: an agent '
        'and a name queued behind it are sent, each once', (tester) async {
      final desk = _BoundedDesk()..takesClones = takesClones;
      final (app, machine) = await _desktop(tester, desk, agent: 'a0');
      await _sync(tester, app);
      final tabId = app.activeSwarmId;
      final before = desk.batches.length;
      final gate = desk.writeGate = Completer<void>();
      unawaited(
        app.createAgent(
          'm',
          engine: 'codex',
          folder: '',
          projectFolder: ProjectFolderRequest.remote(
            GitHubRepository.parse('owner/big-repo')!,
          ),
          swarmId: tabId,
        ),
      );
      await tester.pump();
      expect(desk.batches.skip(before).single.single['op'], 'clone.add');

      // Behind it: an agent joins, the clone is cancelled, the tab is named.
      await app.assignAgentToPane(null, 'm', 'a7', swarmId: tabId);
      app.machineStates['m']!.nodeOnline = null;
      unawaited(app.requestClosePane(_cloneTile(app, tabId)!.id));
      await tester.pump();
      machine.clones.single.$2.complete({
        'state': 'failed',
        'failure': {'code': 'CLONE_CANCELLED'},
      });
      await tester.pump();
      app.renameSwarm(tabId, 'Mine');
      await tester.pump();
      expect(_order(app, tabId), ['a0', 'a7']);
      await app.deskFetchForTest();
      desk.writeGate = null;
      gate.complete();
      await tester.pump();
      for (var round = 0; round < 3; round++) {
        await _sync(tester, app);
      }

      expect(_order(app, tabId), ['a0', 'a7']);
      expect(desk.tab(tabId)!.panes.map((p) => p.agentId), ['a0', 'a7']);
      expect(desk.tab(tabId)!.clones, isEmpty);
      expect(desk.tab(tabId)!.name, 'Mine');
      expect(
        [
          for (final op in desk.batches.skip(before).expand((ops) => ops))
            if (op['op'] == 'pane.add' || op['op'] == 'tab.rename') op['op'],
        ],
        ['pane.add', 'tab.rename'],
      );
      await _quit(tester, [(app, machine)]);
    });
  }

  testWidgets('a new tab holding a clone, joining a backend that refuses '
      'clone tiles: the tab goes on the desk without it', (tester) async {
    final desk = _BoundedDesk()..takesClones = false;
    final (app, machine) = await _desktop(tester, desk, agent: 'a0');
    await _sync(tester, app);
    desk.signedOut = true;
    final tabId = await _startInNewTab(tester, app);
    await tester.pump();
    desk.signedOut = false;
    await app.deskStartForTest();
    for (var round = 0; round < 3; round++) {
      await _sync(tester, app);
    }
    expect(_order(app, tabId), ['clone'], reason: 'its clone is running');
    expect(desk.tab(tabId), isNotNull);
    await app.assignAgentToPane(null, 'm', 'a7', swarmId: tabId);
    await _sync(tester, app);
    expect(desk.tab(tabId)!.panes.map((p) => p.agentId), ['a7']);
    await _quit(tester, [(app, machine)]);
  });

  testWidgets('a tab that reads full while the add is out, and has room when '
      'it lands: one tile, and it goes with the desk', (tester) async {
    final desk = _BoundedDesk();
    final (app, machine) = await _desktop(tester, desk, agent: 'a0');
    await _sync(tester, app);
    final tabId = app.activeSwarmId;
    void fill(int agents) => desk.doc = DeskDoc(
      revision: desk.doc.revision + 1,
      tabs: [
        for (final tab in desk.doc.tabs)
          tab.id != tabId
              ? tab
              : tab.copyWith(
                  panes: [
                    const DeskPaneRef(machineId: 'm', agentId: 'a0'),
                    for (var i = 1; i < agents; i++)
                      DeskPaneRef(machineId: 'm', agentId: 'other$i'),
                  ],
                ),
      ],
    );
    final gate = desk.writeGate = Completer<void>();
    unawaited(
      app.createAgent(
        'm',
        engine: 'codex',
        folder: '',
        projectFolder: ProjectFolderRequest.remote(
          GitHubRepository.parse('owner/big-repo')!,
        ),
        swarmId: tabId,
      ),
    );
    await tester.pump();
    fill(deskMaxPanes);
    await app.deskFetchForTest();
    fill(1);
    desk.writeGate = null;
    gate.complete();
    await tester.pump();
    await _sync(tester, app);
    expect(desk.tab(tabId)!.clones, hasLength(1));
    expect(_order(app, tabId), ['a0', 'clone']);

    // Another computer cancelled it: the tile goes here too.
    desk.doc = DeskDoc(
      revision: desk.doc.revision + 1,
      tabs: [for (final tab in desk.doc.tabs) tab.copyWith(clones: [])],
    );
    await _sync(tester, app);
    expect(_order(app, tabId), ['a0']);
    expect(desk.tab(tabId)!.clones, isEmpty);
    await _quit(tester, [(app, machine)]);
  });

  // The read takes the clone's own op out of the queue while its write is out:
  // counted from the front, the answer would take the new tab with it.
  testWidgets('a tab opened while the add into a tab that fills up is out is '
      'on the desk, with its agent', (tester) async {
    final desk = DeskApi();
    final (app, machine) = await _desktop(tester, desk, agent: 'a0');
    await _sync(tester, app);
    final tabId = app.activeSwarmId;
    final gate = desk.writeGate = Completer<void>();
    unawaited(
      app.createAgent(
        'm',
        engine: 'codex',
        folder: '',
        projectFolder: ProjectFolderRequest.remote(
          GitHubRepository.parse('owner/big-repo')!,
        ),
        swarmId: tabId,
      ),
    );
    await tester.pump();
    expect(desk.batches.last.map((op) => op['op']), ['clone.add']);
    app.newSwarm();
    final own = app.activeSwarmId;
    await app.assignAgentToPane(null, 'm', 'a7', swarmId: own);
    await tester.pump();
    desk.doc = DeskDoc(
      revision: desk.doc.revision + 1,
      tabs: [
        for (final tab in desk.doc.tabs)
          tab.copyWith(
            panes: [
              const DeskPaneRef(machineId: 'm', agentId: 'a0'),
              for (var i = 1; i < deskMaxPanes; i++)
                DeskPaneRef(machineId: 'm', agentId: 'other$i'),
            ],
          ),
      ],
    );
    await app.deskFetchForTest();
    desk.writeGate = null;
    gate.complete();
    await tester.pump();
    for (var round = 0; round < 2; round++) {
      await _sync(tester, app);
    }
    expect(desk.tab(own)?.panes.map((p) => p.agentId), ['a7']);
    expect(desk.addsOf('a7'), hasLength(1));
    await _quit(tester, [(app, machine)]);
  });

  for (final late in ['another Desktop', 'the Desktop that started it']) {
    testWidgets('$late hears late that the agent is made, after the person '
        'moved it to another tab: it is not put back', (tester) async {
      final desk = DeskApi();
      final (a, ma) = await _desktop(tester, desk, agent: 'a0');
      final (b, mb) = await _desktop(tester, desk, agent: 'b0');
      await _sync(tester, a);
      final tabId = a.activeSwarmId;
      unawaited(
        a.createAgent(
          'm',
          engine: 'codex',
          folder: '',
          projectFolder: ProjectFolderRequest.remote(
            GitHubRepository.parse('owner/big-repo')!,
          ),
          swarmId: tabId,
        ),
      );
      await tester.pump();
      await _sync(tester, a);
      await _sync(tester, b);
      final id = desk.tab(tabId)!.clones.single.creationId;
      final other = desk.doc.tabs.firstWhere((t) => t.id != tabId).id;
      void hears(AppNotifier app) =>
          (app == a ? ma.clones : mb.statuses).last.$2.complete(_created(id));

      final (awake, asleep) = late == 'another Desktop' ? (a, b) : (b, a);
      hears(awake);
      await tester.pump();
      await _sync(tester, awake);
      final made = awake.allPanes.firstWhere((p) => p.agentId == 'big');
      expect(
        awake.movePaneToSwarm(
          made.id,
          other,
          sourceSwarmId: tabId,
          follow: false,
        ),
        isTrue,
      );
      await _sync(tester, awake);
      expect(_order(asleep, tabId), ['a0', 'clone'], reason: 'asleep');

      hears(asleep);
      await tester.pump();
      for (var round = 0; round < 2; round++) {
        await _sync(tester, asleep);
        await _sync(tester, awake);
      }
      for (final app in [a, b]) {
        expect(_order(app, tabId), ['a0']);
        expect(_order(app, other), ['b0', 'big']);
      }
      await _quit(tester, [(a, ma), (b, mb)]);
    });
  }

  testWidgets('the desk cannot be read: the agent fills its tile all the '
      'same', (tester) async {
    final desk = DeskApi();
    final (a, ma) = await _desktop(tester, desk, agent: 'a0');
    await _sync(tester, a);
    final tabId = a.activeSwarmId;
    unawaited(
      a.createAgent(
        'm',
        engine: 'codex',
        folder: '',
        projectFolder: ProjectFolderRequest.remote(
          GitHubRepository.parse('owner/big-repo')!,
        ),
        swarmId: tabId,
      ),
    );
    await tester.pump();
    await _sync(tester, a);
    final reads = desk.readGate = Completer<void>();
    ma.clones.single.$2.complete(_created(ma.clones.single.$1['creationId']));
    await tester.pump(const Duration(seconds: 6));
    expect(_order(a, tabId), ['a0', 'big']);
    desk.readGate = null;
    reads.complete();
    await _sync(tester, a);
    expect(desk.tab(tabId)!.panes.map((p) => p.agentId), ['a0', 'big']);
    await _quit(tester, [(a, ma)]);
  });

  testWidgets('× while the agent waits for the desk: the tile goes, and the '
      'agent stays in its machine\'s list alone', (tester) async {
    final desk = DeskApi();
    final (:a, :b, :ma, mb: _, :tabId) = await _cloningOnTwo(tester, desk);
    a.machineStates['m']!.nodeOnline = null;
    await mount(tester, a);
    final tile = _cloneTile(a, tabId)!;
    final reads = desk.readGate = Completer<void>();
    ma.clones.single.$2.complete(_created(ma.clones.single.$1['creationId']));
    await tester.pump();
    expect(_order(a, tabId), ['a0', 'clone'], reason: 'the desk is read first');
    await tester.tap(
      find.descendant(
        of: find.byKey(ValueKey('pane-frame:${tile.id}')),
        matching: find.byType(PaneCloseButton),
      ),
    );
    await tester.pump();
    expect(_order(a, tabId), ['a0']);
    expect(
      ma.asked.where((asked) => asked.$1 == 'project_clone_cancel'),
      isEmpty,
      reason: 'its clone is over',
    );
    await tester.pump(const Duration(seconds: 6));
    desk.readGate = null;
    reads.complete();
    await tester.pumpWidget(const SizedBox());
    for (var round = 0; round < 2; round++) {
      await _sync(tester, a);
      await _sync(tester, b);
    }
    expect(_order(a, tabId), ['a0']);
    expect(_order(b, tabId), ['a0']);
    expect(desk.tab(tabId)!.clones, isEmpty);
    expect(desk.addsOf('big'), isEmpty);
    expect(a.machineStates['m']!.agents.map((x) => x.id), contains('big'));
  });

  for (final held in [false, true]) {
    testWidgets('a tab with a clone tile the desk '
        '${held ? 'holds' : 'never took'}, closed on another Desktop: '
        '${held ? 'that one stops the clone' : 'its own window stops it'}', (
      tester,
    ) async {
      final desk = _BoundedDesk()..takesClones = held;
      final (a, ma) = await _desktop(tester, desk, agent: 'a0');
      final (b, mb) = await _desktop(tester, desk, agent: 'b0');
      await _sync(tester, a);
      final tabId = a.activeSwarmId;
      unawaited(
        a.createAgent(
          'm',
          engine: 'codex',
          folder: '',
          projectFolder: ProjectFolderRequest.remote(
            GitHubRepository.parse('owner/big-repo')!,
          ),
          swarmId: tabId,
        ),
      );
      await tester.pump();
      await _sync(tester, a);
      await _sync(tester, b);
      expect(_order(a, tabId), ['a0', 'clone']);
      expect(_order(b, tabId), ['a0', if (held) 'clone']);

      await b.closeSwarm(tabId);
      await _sync(tester, b);
      await _sync(tester, a);
      expect(a.swarms.where((tab) => tab.id == tabId), isEmpty);
      List<Object?> cancels(SlowCloneMachine machine) => [
        for (final (type, payload) in machine.asked)
          if (type == 'project_clone_cancel') payload['repositoryUrl'],
      ];
      expect(cancels(ma), held ? isEmpty : hasLength(1));
      expect(cancels(mb), held ? hasLength(1) : isEmpty);
      await _quit(tester, [(a, ma), (b, mb)]);
    });
  }

  List<Object?> cloneOps(DeskApi desk, {int from = 0}) => [
    for (final op in desk.batches.skip(from).expand((ops) => ops))
      if ('${op['op']}'.startsWith('clone.')) op['op'],
  ];

  group('the desk takes a tile once its computer holds the start', () {
    testWidgets('no clone.add while the computer does not know it; then '
        'exactly one', (tester) async {
      final desk = _BoundedDesk();
      final (app, machine) = await _desktop(tester, desk, agent: 'a0');
      machine.holdsStarts = false;
      addTearDown(() async {
        machine.endClones();
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      });
      await _sync(tester, app);
      final tabId = app.activeSwarmId;
      await mount(tester, app);
      await startFromRepository(tester);
      await _sync(tester, app);
      expect(_cloneTile(app, tabId), isNotNull, reason: 'shown at once');
      expect(find.textContaining('Cloning owner/big-repo'), findsOneWidget);
      expect(desk.tab(tabId)!.clones, isEmpty);
      expect(cloneOps(desk), isEmpty);

      machine.holdsStarts = true;
      await tester.pump(const Duration(seconds: 1));
      for (var round = 0; round < 3; round++) {
        await _sync(tester, app);
      }
      expect(
        desk.tab(tabId)!.clones.single.creationId,
        machine.clones.single.$1['creationId'],
      );
      expect(cloneOps(desk), ['clone.add']);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('the connection drops just after Start: the tile goes on the '
        'desk once it is back, while the clone runs', (tester) async {
      final desk = _BoundedDesk();
      final (app, machine) = await _desktop(tester, desk, agent: 'a0');
      await _sync(tester, app);
      final tabId = app.activeSwarmId;
      machine.holdsEarly = true;
      unawaited(
        app.createAgent(
          'm',
          engine: 'codex',
          folder: '',
          projectFolder: ProjectFolderRequest.remote(
            GitHubRepository.parse('owner/big-repo')!,
          ),
          swarmId: tabId,
        ),
      );
      await tester.pump();
      // The start had arrived; neither answer did.
      final dropped = Exception('WS disconnected');
      machine.clones.single.$2.completeError(dropped);
      machine.early.single.$2.completeError(dropped);
      await tester.pump();
      for (var i = 1; i <= 3; i++) {
        machine.watches.last.$2.complete({
          'revision': i,
          'clone': {'phase': 'receiving', 'percent': i},
        });
        await tester.pump(const Duration(milliseconds: 100));
      }
      await _sync(tester, app);
      expect(_order(app, tabId), ['a0', 'clone']);
      expect(cloneOps(desk), isEmpty);

      await tester.pump(const Duration(milliseconds: 500));
      final id = machine.clones.single.$1['creationId'];
      machine.statuses.single.$2.complete({
        'creationId': id,
        'state': 'pending',
      });
      await _sync(tester, app);
      expect(desk.tab(tabId)!.clones.single.creationId, id);
      expect(cloneOps(desk), ['clone.add']);
      await tester.pump(const Duration(minutes: 1));
      expect(machine.statuses, hasLength(1), reason: 'held: asked no more');
      await _quit(tester, [(app, machine)]);
    });

    testWidgets('an answer asked before the add cannot drop the new entry', (
      tester,
    ) async {
      final desk = _BoundedDesk();
      final (app, machine) = await _desktop(tester, desk, agent: 'a0');
      machine.holdsEarly = true;
      addTearDown(() async {
        machine.endClones();
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      });
      await _sync(tester, app);
      final tabId = app.activeSwarmId;
      await mount(tester, app);
      await startFromRepository(tester);
      await _sync(tester, app);
      expect(cloneOps(desk), isEmpty);
      final (create, answer) = machine.clones.single;
      final id = create['creationId'];
      answer.complete({'creationId': id, 'state': 'pending'});
      await _sync(tester, app);
      expect(desk.tab(tabId)!.clones.single.creationId, id);
      // The first status, asked before the create reached the computer.
      machine.early.first.$2.complete({'creationId': id, 'state': 'missing'});
      await _sync(tester, app);
      expect(desk.tab(tabId)!.clones.single.creationId, id);
      expect(find.textContaining('Cloning owner/big-repo'), findsOneWidget);
      expect(cloneOps(desk), ['clone.add']);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('a start that never reached its computer keeps its line and '
        'Retry here, and is never on the desk', (tester) async {
      final desk = _BoundedDesk();
      final (app, machine) = await _desktop(tester, desk, agent: 'a0');
      machine.holdsStarts = false;
      addTearDown(() async {
        machine.endClones();
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      });
      await _sync(tester, app);
      final tabId = app.activeSwarmId;
      await mount(tester, app);
      await startFromRepository(tester);
      final (create, answer) = machine.clones.single;
      answer.completeError(TimeoutException('agent_create'));
      await tester.pump();
      machine.watches.last.$2.complete({'revision': 0, 'clone': null});
      await tester.pump();
      machine.statuses.last.$2.complete({
        'creationId': create['creationId'],
        'state': 'missing',
      });
      await _sync(tester, app);
      expect(
        find.text('This start is no longer on Test host.'),
        findsOneWidget,
      );
      expect(cloneOps(desk), isEmpty);

      // Retry, the computer back: the new start goes on the desk, once.
      machine.holdsStarts = true;
      await tester.tap(find.byKey(const Key('clone-pane-retry')));
      await _sync(tester, app);
      expect(
        desk.tab(tabId)!.clones.single.creationId,
        machine.clones.last.$1['creationId'],
      );
      expect(cloneOps(desk), ['clone.add']);
      await tester.pumpWidget(const SizedBox());
    });

    for (final closed in [false, true]) {
      testWidgets('a Retry goes on the desk once the computer holds it'
          '${closed ? ', its old entry closed elsewhere meanwhile' : ', in '
                    'the place of its old entry'}', (tester) async {
        final desk = _BoundedDesk();
        final (:a, :b, :ma, mb: _, :tabId) = await _cloningOnTwo(tester, desk);
        final (create, answer) = ma.clones.single;
        final first = create['creationId'];
        answer.complete({
          'creationId': first,
          'state': 'failed',
          'failure': {'code': 'CLONE_UNREACHABLE'},
        });
        await _sync(tester, a);
        final tileA = _cloneTile(a, tabId)!, tileB = _cloneTile(b, tabId)!;
        final before = desk.batches.length;
        ma.holdsStarts = false;
        a.retryClonePane(tileA.id);
        await _sync(tester, a);
        expect(desk.tab(tabId)!.clones.single.creationId, first);
        expect(cloneOps(desk, from: before), isEmpty);
        if (closed) {
          await b.closePane(tileB.id, swarmId: tabId);
          await _sync(tester, b);
          await _sync(tester, a);
          expect(desk.tab(tabId)!.clones, isEmpty);
          expect(_cloneTile(a, tabId), same(tileA), reason: 'it starts still');
        }
        ma.holdsStarts = true;
        await tester.pump(const Duration(seconds: 10));
        await _sync(tester, a);
        final second = ma.clones.last.$1['creationId'];
        expect(second, isNot(first));
        expect(desk.tab(tabId)!.clones.single.creationId, second);
        expect(cloneOps(desk, from: before), ['clone.remove', 'clone.add']);
        await _sync(tester, b);
        expect(_cloneTile(b, tabId)!.clone!.creationId, second);
        if (!closed) expect(_cloneTile(b, tabId), same(tileB));
      });
    }
  });

  testWidgets('an entry its computer no longer knows ends with its line on '
      'every Desktop, and stays until it is closed', (tester) async {
    final desk = _BoundedDesk();
    final (:a, :b, ma: _, :mb, :tabId) = await _cloningOnTwo(tester, desk);
    final before = desk.batches.length;
    final id = desk.tab(tabId)!.clones.single.creationId;
    mb.statuses.single.$2.complete({'creationId': id, 'state': 'missing'});
    await mount(tester, b);
    expect(find.text('This start is no longer on Test host.'), findsOneWidget);
    expect(find.byKey(const Key('clone-pane-retry')), findsOneWidget);
    for (var round = 0; round < 3; round++) {
      await _sync(tester, b);
      await _sync(tester, a);
    }
    expect(desk.batches, hasLength(before));
    expect(desk.tab(tabId)!.clones, hasLength(1));

    await b.requestClosePane(_cloneTile(b, tabId)!.id);
    await tester.pumpWidget(const SizedBox());
    await _sync(tester, b);
    await _sync(tester, a);
    expect(desk.tab(tabId)!.clones, isEmpty);
    expect(_order(a, tabId), ['a0']);
  });

  for (final (why, error) in <(String, Object)>[
    ('times out', TimeoutException('status')),
    (
      'answers an error',
      const WsRequestFailure(
        responseType: 'agent_create_status_result',
        code: 'CREATION_STORAGE_FAILED',
      ),
    ),
  ]) {
    testWidgets('a computer that $why leaves the entry alone', (tester) async {
      final desk = _BoundedDesk();
      final (a: _, :b, ma: _, :mb, :tabId) = await _cloningOnTwo(tester, desk);
      final before = desk.batches.length;
      mb.statuses.single.$2.completeError(error);
      await _sync(tester, b);
      expect(_order(b, tabId), ['a0', 'clone']);
      expect(b.cloneFollow(_cloneTile(b, tabId)!.id)!.failure, isNull);
      expect(desk.batches, hasLength(before));
      expect(desk.tab(tabId)!.clones, hasLength(1));
      // Asked again, later: the computer may be back.
      await tester.pump(const Duration(seconds: 10));
      expect(mb.watches, hasLength(1));
    });
  }

  final dropped = Exception('WS disconnected');
  for (final (why, closes, error) in <(String, bool, Object?)>[
    ('is offline', true, null),
    ('never answers', true, const WsRequestTimeout('project_clone_cancel')),
    ('goes offline before it answers', true, dropped),
    ('loses its connection before it answers', false, dropped),
    (
      'answers that it could not',
      false,
      const WsRequestFailure(
        responseType: 'project_clone_cancel_result',
        code: 'SERVICE_UNAVAILABLE',
      ),
    ),
  ]) {
    testWidgets("× on a clone tile whose computer $why "
        '${closes ? 'takes it off the desk' : 'leaves it, to press again'}', (
      tester,
    ) async {
      final desk = _BoundedDesk();
      final (:a, :b, ma: _, :mb, :tabId) = await _cloningOnTwo(tester, desk);
      b.machineStates['m']!.nodeOnline = error == null ? false : null;
      final answer = mb.cancelAnswer = Completer();
      await mount(tester, b);
      final tile = _cloneTile(b, tabId)!;
      await tester.tap(
        find.descendant(
          of: find.byKey(ValueKey('pane-frame:${tile.id}')),
          matching: find.byType(PaneCloseButton),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(
        mb.asked.where((asked) => asked.$1 == 'project_clone_cancel'),
        hasLength(1),
      );
      if (error == null) {
        expect(_order(b, tabId), ['a0'], reason: 'at once');
      } else {
        expect(_order(b, tabId), ['a0', 'clone'], reason: 'it may answer yet');
        if (why.startsWith('goes')) b.machineStates['m']!.nodeOnline = false;
        answer.completeError(error);
        await tester.pump();
      }
      await tester.pumpWidget(const SizedBox());
      await _sync(tester, b);
      await _sync(tester, a);
      expect(desk.tab(tabId)!.clones, closes ? isEmpty : hasLength(1));
      expect(_order(b, tabId), ['a0', if (!closes) 'clone']);
      expect(_order(a, tabId), ['a0', if (!closes) 'clone']);
      if (closes) {
        expect(b.cloneFollow(tile.id), isNull);
      } else {
        expect(b.cloneFollow(tile.id)!.cancelling, isFalse);
      }
    });
  }

  for (final gone in ['its entry', 'its whole tab']) {
    testWidgets('a Desktop back on the desk with an old tile does not put it '
        'back once $gone left', (tester) async {
      final desk = _BoundedDesk();
      final (:a, :b, ma: _, mb: _, :tabId) = await _cloningOnTwo(tester, desk);
      expect(_order(a, tabId), ['a0', 'clone']);
      // A's daemon loses its session: A keeps its tabs to itself.
      desk.signedOut = true;
      a.renameSwarm(tabId, 'Mine');
      await _sync(tester, a);
      desk.signedOut = false;
      if (gone == 'its entry') {
        await b.closePane(_cloneTile(b, tabId)!.id, swarmId: tabId);
      } else {
        await b.closeSwarm(tabId);
      }
      await _sync(tester, b);
      expect(desk.tab(tabId)?.clones ?? const [], isEmpty);
      final before = desk.batches.length;

      await a.deskStartForTest();
      await _sync(tester, a);
      await _sync(tester, b);
      expect(desk.tab(tabId)?.clones ?? const [], isEmpty);
      expect(cloneOps(desk, from: before), isNot(contains('clone.add')));
      expect(
        '${desk.batches.skip(before).toList()}',
        isNot(contains('creationId')),
      );
      expect(_cloneTile(a, tabId), isNull);
    });
  }

  testWidgets("Retry where the start's choices are not held opens New Harness "
      'on its repository and agent; its Start takes the tile away, and the '
      'computer that had them follows the new start as its own', (
    tester,
  ) async {
    final desk = DeskApi();
    final (:a, :b, :ma, :mb, :tabId) = await _cloningOnTwo(
      tester,
      desk,
      engine: 'codex',
    );
    expect(desk.tab(tabId)!.clones.single.engine, 'codex');
    expect(b.agentPreference.value, isNot('codex'));
    final tile = _cloneTile(b, tabId)!;
    final first = tile.clone!.creationId;
    final failure = {
      'state': 'failed',
      'failure': {'code': 'CLONE_UNREACHABLE'},
    };
    ma.clones.single.$2.complete({'creationId': first, ...failure});
    mb.statuses.single.$2.complete({'creationId': first, ...failure});
    await tester.pump();

    // B never had the task or the model: the person sees what will start.
    await mount(tester, b);
    await tester.tap(find.byKey(const Key('clone-pane-retry')));
    await tester.pump();
    expect(mb.clones, isEmpty, reason: 'nothing starts unseen');
    await _drawn(tester);
    expect(
      tester
          .widget<AppChoiceTile>(find.byKey(const Key('new-agent-project-git')))
          .detail,
      'big-repo',
    );
    expect(
      tester
          .widget<AgentPicker>(find.byKey(const Key('new-agent-agent-picker')))
          .value,
      'codex',
    );
    // Closed without a start, the tile is still there.
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await _drawn(tester);
    expect(_cloneTile(b, tabId), same(tile));

    await tester.tap(find.byKey(const Key('clone-pane-retry')));
    await _drawn(tester);
    await tester.enterText(
      find.descendant(
        of: find.byKey(const Key('new-agent-task')),
        matching: find.byType(EditableText),
      ),
      'Fix the build',
    );
    await tester.tap(find.byKey(const ValueKey('create-agent-submit')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    final create = mb.clones.single.$1;
    expect(create['prompt'], 'Fix the build');
    expect(create['engine'], 'codex');
    expect(create['repositoryUrl'], 'https://github.com/owner/big-repo.git');
    expect(b.swarms.firstWhere((t) => t.id == tabId).panes, hasLength(2));
    expect(_cloneTile(b, tabId)!.clone!.creationId, create['creationId']);
    expect(
      mb.asked.where((asked) => asked.$1 == 'project_clone_cancel'),
      isEmpty,
    );
    await tester.pumpWidget(const SizedBox());
    await _sync(tester, b);
    final entry = desk.tab(tabId)!.clones.single;
    expect(entry.creationId, create['creationId']);
    expect('${desk.doc.tabs.map((t) => t.toJson())}', isNot(contains('Fix')));

    // A's tile is the new start, not A's: failed again, A asks too.
    await _sync(tester, a);
    expect(_order(a, tabId), ['a0', 'clone']);
    ma.statuses.last.$2.complete({'creationId': entry.creationId, ...failure});
    await tester.pump();
    await mount(tester, a);
    await tester.tap(find.byKey(const Key('clone-pane-retry')));
    await _drawn(tester);
    expect(ma.clones, hasLength(1), reason: "A's old task is not sent");
    expect(find.byKey(const ValueKey('create-agent-submit')), findsOneWidget);
  });
}
