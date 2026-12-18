// A large repository clones in its own pane, and the Desktop never locks
// (#5664): Start closes New Harness at once, the new pane says it is cloning
// with Cancel, and the rest of the app is used while the machine clones.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/gestures.dart' show kDoubleTapTimeout;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/shared/widgets/app_choice_picker.dart';
import 'package:harness/widgets/agent_drag.dart' show PaneCloseButton;
import 'package:harness/widgets/agent_picker.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_interactions_test.dart' show chord;
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show MemoryStore, createApp;

/// A machine whose clone of a large repository takes as long as the test
/// says: its `agent_create` for a repository is answered only when the test
/// completes it. Every other create or read answers at once.
class _SlowCloneMachine extends WsConn {
  _SlowCloneMachine()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// The creates that clone, each held until the clone ends.
  final clones = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];

  /// The watches and status checks of those clones, each held until answered.
  final watches = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];
  final statuses = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];

  /// Every request, in order.
  final asked = <(String, Map<String, dynamic>)>[];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    asked.add((type, Map.of(payload)));
    if (type == 'agent_create' && payload['projectSource'] == 'remote') {
      final clone = Completer<Map<String, dynamic>>();
      clones.add((Map.of(payload), clone));
      return clone.future;
    }
    // A clone moves only when the test says: each watch is held.
    if (type == 'project_clone_watch') {
      final watch = Completer<Map<String, dynamic>>();
      watches.add((Map.of(payload), watch));
      return watch.future;
    }
    if (type == 'agent_create_status') {
      final status = Completer<Map<String, dynamic>>();
      statuses.add((Map.of(payload), status));
      return status.future;
    }
    return switch (type) {
      'engines_probe' => Future.value({'engines': []}),
      'dsh_list' => Future.value({'dsh': []}),
      'codex_profiles_list' => Future.value({'profiles': []}),
      // A clone runs for every start here, so a Cancel finds it.
      'project_clone_cancel' => Future.value({'cancelled': true}),
      'fs_list_dir' => Future.value({'path': '/home/dev', 'entries': []}),
      _ => Future.value(const {}),
    };
  }

  /// Ends every clone still running, as a refused one, so nothing waits on.
  void endClones() {
    for (final (payload, clone) in clones) {
      if (clone.isCompleted) continue;
      clone.complete({
        'creationId': payload['creationId'],
        'state': 'failed',
        'failure': {'code': 'CLONE_FAILED'},
      });
    }
    for (final (_, held) in [...watches, ...statuses]) {
      if (!held.isCompleted) held.completeError(TimeoutException('ended'));
    }
  }
}

void main() {
  testWidgets(
    'Start from a large repository closes New Harness at once; its pane clones '
    'with Cancel while the rest of the app is used',
    (tester) async {
      final machine = _SlowCloneMachine();
      final app = createApp(connectionForTest: (_) => machine);
      final typed = <TerminalBinaryFrame>[];
      final other = app.adoptSessionForTest(terminal('a0', typed));
      await mount(tester, app);
      addTearDown(() async {
        machine.endClones();
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      });

      // New Harness, from a GitHub repository, as a person picks it.
      await chord(tester, LogicalKeyboardKey.keyN);
      await tester.pumpAndSettle();
      final git = find.byKey(const Key('new-agent-project-git'));
      await tester.ensureVisible(git);
      await tester.tap(git);
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('new-agent-git-url')),
        'owner/big-repo',
      );
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('create-agent-submit')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      // The machine is still cloning.
      expect(machine.clones, hasLength(1));
      expect(machine.clones.single.$2.isCompleted, isFalse);

      // The dialog is gone at once: nothing of it waits on the clone.
      expect(
        find.byKey(const ValueKey('create-agent-submit')),
        findsNothing,
        reason: 'Start closes New Harness while the repository clones',
      );

      // The new pane says what it is doing, and can be stopped.
      expect(find.textContaining('Cloning owner/big-repo'), findsOneWidget);
      expect(find.text('Cancel'), findsOneWidget);

      // The rest of the app works meanwhile: the other pane takes a click and
      // its keys.
      await tester.tap(find.byKey(ValueKey('pane-frame:${other.id}')));
      await tester.pump();
      expect(app.focusedPane, same(other));
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pump();
      expect(typed.single.bytes, [27, 91, 66]);
      expect(machine.clones.single.$2.isCompleted, isFalse);
      // The terminal holds a tap for its double-tap window (fake time).
      await tester.pump(kDoubleTapTimeout);
    },
  );

  testWidgets("this computer's repository start goes to its daemon, which "
      'clones', (tester) async {
    final machine = _SlowCloneMachine();
    final app = createApp(
      connectionForTest: (_) => machine,
      // Nothing is cloned by the app: its own preparation never runs.
      prepareFolder: (request) =>
          fail('the app prepared ${request.payload} itself'),
    );
    app.machineStates['m']!.localOnly = true;
    await mount(tester, app);
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });

    await _startFromRepository(tester);

    final create = machine.clones.single.$1;
    expect(create['projectSource'], 'remote');
    expect(create['repositoryUrl'], 'https://github.com/owner/big-repo.git');
    expect(create.containsKey('cwd'), isFalse);
    expect(find.byKey(const ValueKey('create-agent-submit')), findsNothing);
    expect(find.textContaining('Cloning owner/big-repo'), findsOneWidget);
  });

  testWidgets('the agent fills the same tile', (tester) async {
    final machine = _SlowCloneMachine();
    final app = createApp(connectionForTest: (_) => machine);
    await mount(tester, app);
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });

    await _startFromRepository(tester);
    final tile = app.panes.singleWhere((pane) => pane.clone != null);
    expect(tile.agentId, isNull);

    final (payload, clone) = machine.clones.single;
    clone.complete({
      'creationId': payload['creationId'],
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

    final filled = app.panes.singleWhere((pane) => pane.id == tile.id);
    expect(identical(filled, tile), isTrue);
    expect(filled.agentId, 'big');
    expect(filled.clone, isNull);
    expect(find.textContaining('Cloning owner/big-repo'), findsNothing);
    expect(app.stateOf('m')!.agents.any((agent) => agent.id == 'big'), isTrue);
  });

  testWidgets('a clone tile is never taken for its machine', (tester) async {
    final machine = _SlowCloneMachine();
    final app = createApp(connectionForTest: (_) => machine);
    const other = Machine(
      machineId: 'm2',
      authMode: MachineAuthMode.remote,
      name: 'Other host',
    );
    app.machines = [...app.machines, other];
    app.machineStates['m2'] = MachineState(other);
    await mount(tester, app);
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });

    await _startFromRepository(tester);
    final tile = app.panes.singleWhere((pane) => pane.clone != null);
    expect(app.focusedPane, same(tile));

    // Showing another machine opens its own tile, beside the clone's.
    app.showMachinePane('m2');
    expect(tile.machineId, 'm');
    expect(tile.clone, isNotNull);
    expect(
      app.panes.where((pane) => pane.machineId == 'm2' && pane.clone == null),
      hasLength(1),
    );
    // Showing the clone's own machine is not the clone either.
    app.showMachinePane('m');
    expect(
      app.panes.where((pane) => pane.machineId == 'm' && pane.clone == null),
      hasLength(1),
    );
  });

  group('Cancel', () {
    late _SlowCloneMachine machine;
    late AppNotifier app;
    late TerminalPane other;

    Future<TerminalPane> started(WidgetTester tester) async {
      machine = _SlowCloneMachine();
      app = createApp(connectionForTest: (_) => machine);
      other = app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      addTearDown(() async {
        machine.endClones();
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      });
      await _startFromRepository(tester);
      return app.panes.singleWhere((pane) => pane.clone != null);
    }

    List<Map<String, dynamic>> cancels() => [
      for (final (type, payload) in machine.asked)
        if (type == 'project_clone_cancel') payload,
    ];

    /// The machine stops the clone: its create ends cancelled.
    Future<void> cancelledThere(WidgetTester tester) async {
      final (payload, clone) = machine.clones.last;
      clone.complete({
        'creationId': payload['creationId'],
        'state': 'failed',
        'failure': {'code': 'CLONE_CANCELLED'},
      });
      await tester.pump();
      await tester.pump();
      await _settleResizes(tester);
    }

    Finder close(TerminalPane tile) => find.descendant(
      of: find.byKey(ValueKey('pane-frame:${tile.id}')),
      matching: find.byType(PaneCloseButton),
    );

    testWidgets('stops the clone and closes the tile', (tester) async {
      final tile = await started(tester);
      await tester.tap(find.byKey(const Key('clone-pane-cancel')));
      await tester.pump();
      expect(cancels(), [
        {'repositoryUrl': 'https://github.com/owner/big-repo.git'},
      ]);
      expect(app.panes, contains(tile), reason: 'open until the create ends');
      await cancelledThere(tester);
      expect(app.panes, isNot(contains(tile)));
      expect(app.focusedPane, same(other));
      expect(find.textContaining('Cloning owner/big-repo'), findsNothing);
    });

    testWidgets('× cancels the same way, with no dialog', (tester) async {
      final tile = await started(tester);
      await tester.tap(close(tile));
      await tester.pump();
      expect(cancels(), hasLength(1));
      expect(find.byType(Dialog), findsNothing);
      await cancelledThere(tester);
      expect(app.panes, isNot(contains(tile)));
    });

    testWidgets('a double Cancel sends one request', (tester) async {
      final tile = await started(tester);
      await tester.tap(find.byKey(const Key('clone-pane-cancel')));
      await tester.pump();
      await tester.tap(close(tile));
      await tester.pump();
      expect(cancels(), hasLength(1));
    });

    testWidgets('a clone cancelled elsewhere closes the tile', (tester) async {
      final tile = await started(tester);
      await cancelledThere(tester);
      expect(cancels(), isEmpty);
      expect(app.panes, isNot(contains(tile)));
    });

    // #5664 review M4: a tile hidden while its clone goes on would start an
    // agent nobody sees, whichever way it left.
    testWidgets('closing its tab stops the clone', (tester) async {
      machine = _SlowCloneMachine();
      app = createApp(connectionForTest: (_) => machine);
      app.adoptSessionForTest(terminal('a0', []));
      app.newSwarm(name: 'Clone');
      await mount(tester, app);
      addTearDown(() async {
        machine.endClones();
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      });
      await _startFromRepository(tester);
      final tab = app.activeSwarmId;
      expect(app.activeSwarm.panes.single.clone, isNotNull);
      await chord(tester, LogicalKeyboardKey.keyW);
      await tester.pumpAndSettle();
      expect(app.swarms.map((each) => each.id), isNot(contains(tab)));
      expect(cancels(), [
        {'repositoryUrl': 'https://github.com/owner/big-repo.git'},
      ]);
    });

    testWidgets('another agent dropped on it stops the clone', (tester) async {
      final tile = await started(tester);
      app.machineStates['m']!
        ..nodeOnline = true
        ..agents = [
          ...app.machineStates['m']!.agents,
          const Agent(
            id: 'dropped',
            name: 'Dropped',
            engine: 'codex',
            terminalAvailable: true,
          ),
        ];
      await app.assignAgentToPane(tile.id, 'm', 'dropped');
      await tester.pump();
      await _settleResizes(tester);
      expect(app.panes, isNot(contains(tile)));
      expect(cancels(), [
        {'repositoryUrl': 'https://github.com/owner/big-repo.git'},
      ]);
    });

    testWidgets('× with an older CLI closes the tile and ends its follow', (
      tester,
    ) async {
      final tile = await started(tester);
      final (payload, clone) = machine.clones.single;
      clone.complete({'creationId': payload['creationId'], 'state': 'pending'});
      await tester.pump();
      machine.watches.single.$2.completeError(
        const WsRequestFailure(
          responseType: 'project_clone_watch_result',
          code: 'UNSUPPORTED',
        ),
      );
      await tester.pump();
      expect(find.byKey(const Key('clone-pane-cancel')), findsNothing);
      await tester.tap(close(tile));
      await tester.pump();
      await _settleResizes(tester);
      expect(cancels(), isEmpty);
      expect(app.panes, isNot(contains(tile)));
      expect(app.cloneFollow(tile.id), isNull);
    });
  });

  group('a failed clone', () {
    late _SlowCloneMachine machine;
    late AppNotifier app;

    Future<TerminalPane> failed(
      WidgetTester tester,
      Map<String, dynamic> failure,
    ) async {
      machine = _SlowCloneMachine();
      app = createApp(connectionForTest: (_) => machine);
      app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      addTearDown(() async {
        machine.endClones();
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      });
      await _startFromRepository(tester);
      final (payload, clone) = machine.clones.single;
      clone.complete({
        'creationId': payload['creationId'],
        'state': 'failed',
        'failure': failure,
      });
      await tester.pump();
      return app.panes.singleWhere((pane) => pane.clone != null);
    }

    testWidgets('shows its line; Retry fills the same tile', (tester) async {
      final tile = await failed(tester, {
        'code': 'CLONE_FAILED',
        'detail': 'Could not access this repository.',
        'access': 'denied',
      });
      expect(
        find.text('No access to owner/big-repo on Test host.'),
        findsOneWidget,
      );
      expect(find.byKey(const Key('clone-pane-cancel')), findsNothing);

      await tester.tap(find.byKey(const Key('clone-pane-retry')));
      await tester.pump();
      expect(machine.clones, hasLength(2));
      final first = machine.clones.first.$1, second = machine.clones.last.$1;
      expect(second['creationId'], isNot(first['creationId']));
      expect(second['engine'], first['engine']);
      expect(second['repositoryUrl'], first['repositoryUrl']);
      expect(find.textContaining('No access'), findsNothing);
      expect(find.textContaining('Cloning owner/big-repo'), findsOneWidget);

      machine.clones.last.$2.complete({
        'creationId': second['creationId'],
        'state': 'created',
        'agent': {
          'id': 'big',
          'name': 'big-repo',
          'engine': first['engine'],
          'terminalAvailable': true,
        },
      });
      await tester.pump();
      await tester.pump();
      expect(tile.agentId, 'big');
      expect(app.panes.where((pane) => pane.id == tile.id).single, same(tile));
    });

    // #5664 review M6: an agent this app could not read left the tile saying
    // Cloning, with no follow, and Retry did nothing.
    testWidgets(
      'an agent made but unreadable shows its line, and Retry works',
      (tester) async {
        machine = _SlowCloneMachine();
        app = createApp(connectionForTest: (_) => machine);
        app.adoptSessionForTest(terminal('a0', []));
        await mount(tester, app);
        addTearDown(() async {
          machine.endClones();
          await tester.pumpWidget(const SizedBox());
          app.dispose();
        });
        await _startFromRepository(tester);
        final tile = app.panes.singleWhere((pane) => pane.clone != null);
        final (payload, clone) = machine.clones.single;
        clone.complete({
          'creationId': payload['creationId'],
          'state': 'created',
          'agent': 'unreadable',
        });
        await tester.pump();
        await tester.pump();
        expect(
          find.text('This harness started but is no longer available.'),
          findsOneWidget,
        );
        expect(tile.clone, isNotNull);
        await tester.tap(find.byKey(const Key('clone-pane-retry')));
        await tester.pump();
        expect(machine.clones, hasLength(2));
      },
    );

    testWidgets('Choose folder opens New Harness on the folder choice', (
      tester,
    ) async {
      final tile = await failed(tester, {'code': 'CLONE_UNREACHABLE'});
      expect(
        find.text(
          'Could not reach GitHub from Test host. Check the connection, '
          'then retry.',
        ),
        findsOneWidget,
      );
      final engine = machine.clones.single.$1['engine'];

      await tester.tap(find.byKey(const Key('clone-pane-choose-folder')));
      await tester.pumpAndSettle();
      expect(app.panes, isNot(contains(tile)));
      expect(find.byKey(const ValueKey('create-agent-submit')), findsOneWidget);
      expect(
        tester
            .widget<AppChoiceTile>(
              find.byKey(const Key('new-agent-project-browse')),
            )
            .selected,
        isTrue,
      );
      expect(
        tester
            .widget<AgentPicker>(
              find.byKey(const Key('new-agent-agent-picker')),
            )
            .value,
        engine,
      );
    });
  });

  // #5664 review M5: a tile that was its tab's only pane closed its tab as
  // Choose folder opened New Harness, and Start then met "This tab was
  // closed".
  testWidgets('Choose folder from a tab\'s only pane, then Start starts the '
      'agent in the folder', (tester) async {
    final machine = _SlowCloneMachine();
    final app = createApp(connectionForTest: (_) => machine);
    app.adoptSessionForTest(terminal('a0', []));
    app.newSwarm(name: 'Clone');
    await mount(tester, app);
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
    await _startFromRepository(tester);
    final tile = app.panes.singleWhere((pane) => pane.clone != null);
    expect(app.activeSwarm.panes, [tile]);
    final (payload, clone) = machine.clones.single;
    clone.complete({
      'creationId': payload['creationId'],
      'state': 'failed',
      'failure': {'code': 'CLONE_UNREACHABLE'},
    });
    await tester.pump();
    await tester.tap(find.byKey(const Key('clone-pane-choose-folder')));
    await tester.pumpAndSettle();
    expect(app.panes, isNot(contains(tile)));

    // The folder that is there already, from the machine's own folders.
    final browse = find.byKey(const Key('new-agent-project-browse'));
    await tester.ensureVisible(browse);
    await tester.tap(browse);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Select this folder'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('create-agent-submit')));
    await tester.pumpAndSettle();
    expect(find.text('This tab was closed'), findsNothing);
    final started = machine.asked.where(
      (asked) => asked.$1 == 'agent_create' && asked.$2['cwd'] == '/home/dev',
    );
    expect(started, hasLength(1));
  });

  testWidgets('a restart restores the tile and follows it', (tester) async {
    // The app the person quit while it cloned.
    final store = MemoryStore();
    final first = _SlowCloneMachine();
    final before = createApp(store: store, connectionForTest: (_) => first);
    await before.restorePaneLayoutForTest();
    before.adoptSessionForTest(terminal('a0', []));
    await mount(tester, before);
    await _startFromRepository(tester);
    final creationId = first.clones.single.$1['creationId'];
    final engine = first.clones.single.$1['engine'];
    final index = before.panes.indexWhere((pane) => pane.clone != null);
    await tester.pumpWidget(const SizedBox());
    first.endClones();
    before.dispose();
    await tester.pump();

    // The app opens again: the tile is where it was, and asks how the start
    // went rather than starting it again.
    final machine = _SlowCloneMachine();
    final app = createApp(store: store, connectionForTest: (_) => machine);
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
    await app.restorePaneLayoutForTest();
    await mount(tester, app);
    await tester.pump();
    final tile = app.panes.singleWhere((pane) => pane.clone != null);
    expect(app.panes.indexOf(tile), index);
    expect(find.textContaining('Cloning owner/big-repo'), findsOneWidget);
    expect(machine.clones, isEmpty);
    expect(machine.statuses.single.$1, {'creationId': creationId});

    // The machine no longer knows it: Retry starts it again from what the
    // record kept.
    machine.statuses.single.$2.complete({
      'creationId': creationId,
      'state': 'missing',
    });
    await tester.pump();
    expect(find.text('This start is no longer on Test host.'), findsOneWidget);
    await tester.tap(find.byKey(const Key('clone-pane-retry')));
    await tester.pump();
    final retried = machine.clones.single.$1;
    expect(retried['engine'], engine);
    expect(retried['projectSource'], 'remote');
    expect(retried['repositoryUrl'], 'owner/big-repo');
    expect(retried['creationId'], isNot(creationId));

    // Its agent fills the same tile, and the record goes.
    machine.clones.single.$2.complete({
      'creationId': retried['creationId'],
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
    expect(jsonDecode(store.values['clone_panes_v1']!), isEmpty);
  });

  testWidgets('a restored tile whose agent was made is filled by it', (
    tester,
  ) async {
    final store = MemoryStore();
    store.values['swarm_layout_v1'] = jsonEncode({
      'version': 1,
      'activeId': 'swarm-1',
      'swarms': [
        {
          'id': 'swarm-1',
          'name': 'Tab',
          'panes': [
            {'machineId': 'm', 'agentId': 'a0'},
          ],
        },
      ],
    });
    store.values['clone_panes_v1'] = jsonEncode([
      {
        'machineId': 'm',
        'swarmId': 'swarm-1',
        'index': 0,
        'creationId': 'c1',
        'repository': 'owner/big-repo',
        'engine': 'codex',
      },
      // A tab that is not on the desk any more takes its record with it.
      {
        'machineId': 'm',
        'swarmId': 'swarm-gone',
        'index': 0,
        'creationId': 'c2',
        'repository': 'owner/other',
        'engine': 'codex',
      },
    ]);
    final machine = _SlowCloneMachine();
    final app = createApp(store: store, connectionForTest: (_) => machine);
    addTearDown(() async {
      machine.endClones();
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
    await app.restorePaneLayoutForTest();
    await mount(tester, app);
    await tester.pump();
    expect(app.panes.map((pane) => pane.clone?.repository), [
      'owner/big-repo',
      null,
    ]);
    final tile = app.panes.first;
    machine.statuses.single.$2.complete({
      'creationId': 'c1',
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
    expect(app.panes.first, same(tile));
  });

  for (final thisComputer in [false, true]) {
    testWidgets(
      'a person clones a large repository on '
      '${thisComputer ? 'this computer' : 'another machine'}, works '
      'elsewhere meanwhile, cancels, retries a failure and chooses a folder',
      (tester) => _clickThrough(tester, thisComputer: thisComputer),
    );
  }
}

/// New Harness from a GitHub repository, as a person picks it, then Start.
/// A pane's resize is coalesced over 50 ms of the real clock
/// (`TerminalSession.resize`): a tile that closed at the end of a test can
/// leave the other pane's resize on a timer, pending when the test ends as
/// often as the machine is fast. Fake time runs it.
Future<void> _settleResizes(WidgetTester tester) =>
    tester.pump(const Duration(milliseconds: 100));

Future<void> _startFromRepository(WidgetTester tester) async {
  await chord(tester, LogicalKeyboardKey.keyN);
  await tester.pumpAndSettle();
  final git = find.byKey(const Key('new-agent-project-git'));
  await tester.ensureVisible(git);
  await tester.tap(git);
  await tester.pumpAndSettle();
  await tester.enterText(
    find.byKey(const Key('new-agent-git-url')),
    'owner/big-repo',
  );
  await tester.testTextInput.receiveAction(TextInputAction.done);
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const ValueKey('create-agent-submit')));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
}

/// The whole clone pane as a person uses it, with a slow fake repository:
/// the machine answers each held watch with the script's next step.
Future<void> _clickThrough(
  WidgetTester tester, {
  required bool thisComputer,
}) async {
  final machine = _SlowCloneMachine();
  final app = createApp(
    connectionForTest: (_) => machine,
    // This computer clones in its daemon too: the app prepares nothing.
    prepareFolder: (request) =>
        fail('the app prepared ${request.payload} itself'),
  );
  app.machineStates['m']!.localOnly = thisComputer;
  // Tab 1 holds the work; the clone starts in tab 2.
  final typed = <TerminalBinaryFrame>[];
  final other = app.adoptSessionForTest(terminal('a0', typed));
  app.newSwarm(name: 'Clone');
  await mount(tester, app);
  addTearDown(() async {
    machine.endClones();
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  var revision = 0;
  // The machine's next answer to the watch it holds.
  Future<void> step(
    String phase, [
    Map<String, Object> numbers = const {},
  ]) async {
    final (_, watch) = machine.watches.last;
    expect(watch.isCompleted, isFalse, reason: 'the tile is watching');
    watch.complete({
      'revision': ++revision,
      'clone': {'repository': 'owner/big-repo', 'phase': phase, ...numbers},
    });
    // The answer, then the frame it asks for: with nothing on screen
    // moving (a still bar), no frame is due when the answer lands.
    await tester.pump();
    await tester.pump();
  }

  // The machine answers the create as it does after 5 s: still going.
  Future<void> pending() async {
    final (payload, create) = machine.clones.last;
    create.complete({'creationId': payload['creationId'], 'state': 'pending'});
    await tester.pump();
  }

  Finder words(String text) => find.text(text);

  // Start: New Harness closes at once, and the tile follows the clone.
  await _startFromRepository(tester);
  final create = machine.clones.single.$1;
  expect(create['projectSource'], 'remote');
  expect(create.containsKey('cwd'), isFalse);
  expect(find.byKey(const ValueKey('create-agent-submit')), findsNothing);
  final tile = app.panes.singleWhere((pane) => pane.clone != null);
  await pending();
  await step('waiting', {'ahead': 1});
  expect(words('Waiting to clone owner/big-repo'), findsOneWidget);
  expect(words('1 ahead'), findsOneWidget);
  await step('connecting');
  expect(words('Cloning owner/big-repo'), findsOneWidget);
  await step('receiving', {
    'percent': 10,
    'bytes': 270000000,
    'secondsLeft': 600,
  });
  expect(words('10% · 270 MB · 10m left'), findsOneWidget);

  // Meanwhile the person works in the other tab, and comes back.
  await chord(tester, LogicalKeyboardKey.digit1);
  expect(app.activeSwarm.panes, contains(other));
  await tester.tap(find.byKey(ValueKey('pane-frame:${other.id}')));
  await tester.pump();
  await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
  await tester.pump();
  expect(typed.single.bytes, [27, 91, 66]);
  await step('receiving', {
    'percent': 48,
    'bytes': 1300000000,
    'secondsLeft': 120,
  });
  await tester.pump(kDoubleTapTimeout);
  await chord(tester, LogicalKeyboardKey.digit2);
  expect(app.activeSwarm.panes, contains(tile));
  expect(words('48% · 1.3 GB · 2m left'), findsOneWidget);

  // Cancel: the machine stops the clone, and the tile goes.
  await tester.tap(find.byKey(const Key('clone-pane-cancel')));
  await tester.pump();
  expect(
    machine.asked.where((asked) => asked.$1 == 'project_clone_cancel'),
    hasLength(1),
  );
  final (_, status) = machine.statuses.last;
  status.complete({
    'creationId': create['creationId'],
    'state': 'failed',
    'failure': {'code': 'CLONE_CANCELLED'},
  });
  await tester.pump();
  await tester.pump();
  expect(app.panes, isNot(contains(tile)));
  expect(find.textContaining('owner/big-repo'), findsNothing);

  // Start again: the disk is full; Choose folder opens New Harness on
  // Existing folder instead.
  await _startFromRepository(tester);
  final second = app.panes.singleWhere((pane) => pane.clone != null);
  final (secondCreate, refused) = machine.clones.last;
  refused.complete({
    'creationId': secondCreate['creationId'],
    'state': 'failed',
    'failure': {'code': 'CLONE_DISK_FULL'},
  });
  await tester.pump();
  expect(
    words("Test host's disk is full. Free some space, then retry."),
    findsOneWidget,
  );
  await tester.tap(find.byKey(const Key('clone-pane-choose-folder')));
  await tester.pumpAndSettle();
  expect(app.panes, isNot(contains(second)));
  expect(
    tester
        .widget<AppChoiceTile>(
          find.byKey(const Key('new-agent-project-browse')),
        )
        .selected,
    isTrue,
  );
  await tester.sendKeyEvent(LogicalKeyboardKey.escape);
  await tester.pumpAndSettle();

  // A third start: GitHub is out of reach, so the line says so; Retry, and
  // the agent fills the same tile.
  await _startFromRepository(tester);
  final again = app.panes.singleWhere((pane) => pane.clone != null);
  final (failedCreate, failing) = machine.clones.last;
  failing.complete({
    'creationId': failedCreate['creationId'],
    'state': 'failed',
    'failure': {
      'code': 'CLONE_UNREACHABLE',
      'detail': 'Could not reach GitHub.',
    },
  });
  await tester.pump();
  expect(
    words(
      'Could not reach GitHub from Test host. Check the connection, then '
      'retry.',
    ),
    findsOneWidget,
  );
  await tester.tap(find.byKey(const Key('clone-pane-retry')));
  await tester.pump();
  final retried = machine.clones.last.$1;
  expect(retried['creationId'], isNot(failedCreate['creationId']));
  expect(retried['repositoryUrl'], failedCreate['repositoryUrl']);
  await pending();
  await step('receiving', {
    'percent': 90,
    'bytes': 2400000000,
    'secondsLeft': 30,
  });
  expect(words('90% · 2.4 GB · 1m left'), findsOneWidget);
  await step('resolving', {'percent': 95, 'bytes': 2600000000});
  expect(words('Resolving · 95%'), findsOneWidget);
  await step('done', {'bytes': 2600000000});
  expect(find.textContaining('Starting'), findsOneWidget);
  // Done: the tile asks how the start went, and the agent fills it.
  final (asked, started) = machine.statuses.last;
  expect(asked, {'creationId': retried['creationId']});
  started.complete({
    'creationId': retried['creationId'],
    'state': 'created',
    'agent': {
      'id': 'big',
      'name': 'big-repo',
      'engine': retried['engine'],
      'terminalAvailable': true,
    },
  });
  await tester.pump();
  await tester.pump();
  expect(app.panes.singleWhere((pane) => pane.id == again.id), same(again));
  expect(again.agentId, 'big');
  expect(again.clone, isNull);
}
