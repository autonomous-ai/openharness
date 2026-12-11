// The List layout's column (#5144): a row per pane, its name, its mark and
// one line `<state> · <how long> · <computer>`; ages moved by one shared
// minute clock; a tap selects and only the handle drags.
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/shared/theme/app_icons.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/theme/appearance_prefs_store.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/pending_question.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_theme.dart';
import 'package:harness/terminal/terminal_theme_store.dart';
import 'package:harness/widgets/harness_activity_mark.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/widgets/pane_list.dart';
import 'package:harness/widgets/pane_name.dart';

import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

const _studio = Machine(
  machineId: 'm',
  authMode: MachineAuthMode.remote,
  name: 'Studio',
);

/// An app on a computer named Studio with [count] harnesses `a0`… in a List
/// tab, and the agents' last activity from [lastActive].
(AppNotifier, List<TerminalPane>) _listApp(
  int count, {
  Map<String, DateTime> lastActive = const {},
}) {
  final app = createApp(connected: true);
  addTearDown(app.dispose);
  app.machines = [_studio];
  app.machineStates['m'] = MachineState(_studio)
    ..nodeOnline = true
    ..connectionStatus = ConnectionStatus.connected
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..agents = [
      for (var i = 0; i < 20; i++)
        Agent(
          id: 'a$i',
          name: 'Agent $i',
          engine: 'codex',
          terminalAvailable: true,
          lastActivityAt: lastActive['a$i'],
        ),
    ];
  final panes = [
    for (var i = 0; i < count; i++)
      app.adoptSessionForTest(terminal('a$i', [])),
  ];
  app.setPreset(count, PanePreset.list);
  return (app, panes);
}

PendingQuestion _question(String agentId, DateTime since) => PendingQuestion(
  machineId: 'm',
  agentId: agentId,
  requestId: 'q-$agentId',
  answerKey: 'Continue?',
  prompt: 'Continue?',
  options: const ['Yes', 'No'],
  multi: false,
  since: since,
);

Future<void> _mount(
  WidgetTester tester,
  AppNotifier app, {
  MinuteClock? clock,
}) => tester.pumpWidget(
  MaterialApp(
    theme: grid.buildAppTheme(brightness: Brightness.dark),
    home: Scaffold(
      body: Align(
        alignment: Alignment.topLeft,
        child: SizedBox(
          width: kPaneListWidth,
          height: 600,
          child: PaneListColumn(app: app, clock: clock),
        ),
      ),
    ),
  ),
);

Finder _row(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-row:${pane.id}'));
Finder _handle(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-handle:${pane.id}'));
Finder _alert(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-alert:${pane.id}'));
Finder _lineOf(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-line:${pane.id}'));
String? _line(WidgetTester tester, TerminalPane pane) =>
    tester.widget<Text>(_lineOf(pane)).data;

/// Drags from [from] by [dy] in small steps, a frame each, as a hand does.
Future<void> _dragBy(WidgetTester tester, Offset from, double dy) async {
  final gesture = await tester.startGesture(from);
  await tester.pump();
  for (var i = 0; i < 12; i++) {
    await gesture.moveBy(Offset(0, dy / 12));
    await tester.pump();
  }
  await gesture.up();
  await tester.pumpAndSettle();
}

void main() {
  test(
    'a line is state · age · computer, from the time each state has',
    () async {
      final now = DateTime(2026, 12, 11, 10);
      final (app, p) = _listApp(
        3,
        lastActive: {'a2': now.subtract(const Duration(hours: 3, minutes: 4))},
      );
      final machine = app.stateOf('m')!;

      // Working: since the turn started.
      await app.handleMachineEventForTest('m', {
        'type': 'turn_started',
        'payload': {'agentId': 'a0'},
      });
      addTearDown(
        () => app.handleMachineEventForTest('m', {
          'type': 'turn_ended',
          'payload': {'agentId': 'a0'},
        }),
      );
      final started = app.agentWorkingSince('m', 'a0')!;
      final working = paneListStatus(
        app,
        p[0],
        started.add(const Duration(minutes: 5, seconds: 10)),
      );
      expect(working.activity, HarnessActivity.working);
      expect(working.line, 'Working · 5m · Studio');
      expect(working.needsPerson, isFalse);

      // Needs the person: since the question, with the alert.
      machine.blockedAgents['a1'] = _question(
        'a1',
        now.subtract(const Duration(minutes: 2)),
      );
      final asked = paneListStatus(app, p[1], now);
      expect(asked.activity, HarnessActivity.needsInput);
      expect(asked.line, 'Needs your input · 2m · Studio');
      expect(asked.needsPerson, isTrue);

      // Idle: since the agent's last activity.
      expect(paneListStatus(app, p[2], now).line, 'Idle · 3h · Studio');

      // Finished and unread: one state word, as every other state has.
      app.agentUnread.mark('m', 'a2', AlertKind.done);
      expect(paneListStatus(app, p[2], now).activity, HarnessActivity.done);
      expect(paneListStatus(app, p[2], now).line, 'Finished · 3h · Studio');
      app.markAgentSeen('m', 'a2');

      // Working with no known start: the state and the computer.
      machine.processingAgentIds.add('a2');
      expect(paneListStatus(app, p[2], now).line, 'Working · Studio');

      // A pane with no agent activity (a shell): age and computer, no mark.
      machine.agents = [
        for (final agent in machine.agents)
          agent.id == 'a1'
              ? Agent(
                  id: 'a1',
                  name: 'Shell',
                  engine: 'terminal',
                  lastActivityAt: now.subtract(const Duration(days: 3)),
                )
              : agent,
      ];
      final shell = paneListStatus(app, p[1], now);
      expect(shell.activity, isNull);
      expect(shell.line, '3d · Studio');
      expect(shell.needsPerson, isFalse);
    },
  );

  test('a row is named as its pane header names it', () {
    final (app, p) = _listApp(2);
    expect(paneName(app, p[0]), 'Session a0');
    // Before a session: the agent's name; with neither: Untitled Pane.
    expect(
      paneName(app, TerminalPane(id: 900, machineId: 'm', agentId: 'a5')),
      'Agent 5',
    );
    // Its agent gone from a ready machine: the header names the agent's id.
    expect(
      paneName(app, TerminalPane(id: 901, machineId: 'm', agentId: 'zz')),
      'zz',
    );
    expect(
      paneName(
        app,
        TerminalPane(
          id: 902,
          machineId: 'm',
          kind: PaneKind.web,
          ownerAgentId: 'a9',
        ),
      ),
      'Viewer',
    );
    expect(
      paneName(
        app,
        TerminalPane(
          id: 903,
          machineId: 'm',
          kind: PaneKind.finder,
          finderRoot: '/work/repo',
          ownerAgentId: 'a9',
        ),
      ),
      'repo',
    );
    expect(
      paneName(
        app,
        TerminalPane(
          id: 904,
          machineId: 'm',
          kind: PaneKind.browser,
          ownerAgentId: 'a9',
        ),
      ),
      'Browser',
    );
    expect(
      paneName(
        app,
        TerminalPane(id: 905, machineId: 'm', kind: PaneKind.companion),
      ),
      'Companion',
    );
    expect(
      paneName(
        app,
        TerminalPane(id: 906, machineId: 'm', kind: PaneKind.devices),
      ),
      'Devices',
    );
  });

  testWidgets('a pane without its agent has its header name in its row', (
    tester,
  ) async {
    final (app, _) = _listApp(1);
    const laptop = Machine(
      machineId: 'off',
      authMode: MachineAuthMode.remote,
      name: 'Laptop',
    );
    app.machines = [_studio, laptop];
    app.machineStates['off'] = MachineState(laptop)..nodeOnline = false;
    // Its agent gone from a ready machine, on an offline machine, on a
    // machine this account no longer has, and a machine's own pane.
    final cases = {
      TerminalPane(id: 900, machineId: 'm', agentId: 'zz'): 'zz',
      TerminalPane(id: 901, machineId: 'off', agentId: 'a1'): 'Laptop',
      TerminalPane(id: 902, machineId: 'gone', agentId: 'a1'): kUntitledPane,
      TerminalPane(id: 903, machineId: 'm'): 'Studio',
    };
    app.panes.addAll(cases.keys);
    app.setPreset(app.panes.length, PanePreset.list);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1600, 1000);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Material(child: PaneGrid(notifier: app, swarmMode: true)),
      ),
    );
    for (final MapEntry(key: pane, value: name) in cases.entries) {
      await tester.tap(_row(pane));
      await tester.pump();
      final header = find.byKey(ValueKey('pane-frame:${pane.id}'));
      expect(
        find.descendant(of: header, matching: find.text(name)),
        findsOneWidget,
        reason: 'header of ${pane.id}',
      );
      expect(
        tester
            .widgetList<Text>(
              find.descendant(of: _row(pane), matching: find.byType(Text)),
            )
            .first
            .data,
        name,
        reason: 'row of ${pane.id}',
      );
    }
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a row reads its name, its mark, and state · age · computer', (
    tester,
  ) async {
    final now = DateTime(2026, 12, 11, 10);
    final (app, p) = _listApp(
      3,
      lastActive: {'a2': now.subtract(const Duration(hours: 3))},
    );
    final machine = app.stateOf('m')!;
    machine.processingAgentIds.add('a0');
    machine.blockedAgents['a1'] = _question(
      'a1',
      now.subtract(const Duration(minutes: 2)),
    );
    await _mount(tester, app, clock: MinuteClock(now: () => now));

    expect(find.byKey(const ValueKey('pane-list')), findsOneWidget);
    for (final (i, pane) in p.indexed) {
      expect(
        find.descendant(of: _row(pane), matching: find.text('Session a$i')),
        findsOneWidget,
      );
    }
    expect(_line(tester, p[0]), 'Working · Studio');
    expect(_line(tester, p[1]), 'Needs your input · 2m · Studio');
    expect(_line(tester, p[2]), 'Idle · 3h · Studio');

    ActivityMark mark(TerminalPane pane) => tester.widget<ActivityMark>(
      find.descendant(of: _row(pane), matching: find.byType(ActivityMark)),
    );
    expect(mark(p[0]).activity, HarnessActivity.working);
    expect(mark(p[1]).activity, HarnessActivity.needsInput);
    expect(mark(p[2]).activity, HarnessActivity.idle);
    expect(mark(p[2]).showIdle, isTrue, reason: 'a row shows idle too');

    // The alert is an icon in the needs-input colour, never an emoji.
    final alert = tester.widget<Icon>(_alert(p[1]));
    expect(alert.icon, AppIcons.circleAlert);
    expect(alert.color, mark(p[1]).color);
    expect(
      find.descendant(of: _row(p[1]), matching: _alert(p[1])),
      findsOneWidget,
    );
    expect(_alert(p[0]), findsNothing, reason: 'only where it is needed');
    expect(_alert(p[2]), findsNothing, reason: 'only where it is needed');
    expect(find.text('❗'), findsNothing);
  });

  testWidgets('a screen reader hears each row once: its name and its line', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final now = DateTime(2026, 12, 11, 10);
    final (app, p) = _listApp(2);
    app.stateOf('m')!.blockedAgents['a1'] = _question(
      'a1',
      now.subtract(const Duration(minutes: 2)),
    );
    app.focusPane(p[0].id);
    await _mount(tester, app, clock: MinuteClock(now: () => now));

    var root = tester.getSemantics(_row(p[1]));
    while (root.parent != null) {
      root = root.parent!;
    }
    final spoken = <SemanticsNode>[];
    bool visit(SemanticsNode node) {
      final data = node.getSemanticsData();
      if ('${data.label} ${data.value}'.contains('Session a1')) {
        spoken.add(node);
      }
      node.visitChildren(visit);
      return true;
    }

    visit(root);
    expect(spoken, hasLength(1), reason: 'one node per row');
    expect(
      spoken.single,
      isSemantics(
        label: 'Session a1',
        value: 'Needs your input · 2m · Studio',
        isButton: true,
        hasSelectedState: true,
        isSelected: false,
        hasTapAction: true,
      ),
    );
    // Its parent keeps the list's own move actions.
    expect(
      spoken.single.parent!.getSemanticsData().customSemanticsActionIds,
      isNotEmpty,
    );

    await tester.tap(find.text('Session a1'));
    await tester.pump();
    expect(app.paneListSelected, p[1]);
    semantics.dispose();
  });

  testWidgets(
    'a mark takes its colour from the terminal theme and the colour setting',
    (tester) async {
      final appearance = appearancePrefsStore.value;
      final scheme = terminalThemeStore.value;
      addTearDown(() {
        appearancePrefsStore.value = appearance;
        terminalThemeStore.value = scheme;
      });
      appearancePrefsStore.value = appearance.copyWith(
        prompt: appearance.prompt.copyWith(color: true),
      );
      terminalThemeStore.value = TerminalThemeChoice.fallback;
      final (app, p) = _listApp(2);
      app.stateOf('m')!.processingAgentIds.add('a0');
      await _mount(tester, app, clock: MinuteClock(now: DateTime.now));

      Color shown() => tester
          .widget<ActivityMark>(
            find.descendant(
              of: _row(p[0]),
              matching: find.byType(ActivityMark),
            ),
          )
          .color;
      Color expected() => activityColor(
        HarnessActivity.working,
        terminalThemeFor(grid.AppTheme.palette.value, terminalThemeStore.value),
        color: appearancePrefsStore.value.prompt.color,
      );
      expect(shown(), expected());

      terminalThemeStore.value = TerminalThemeChoice.tango;
      await tester.pump();
      expect(shown(), expected(), reason: 'a new terminal theme');

      appearancePrefsStore.value = appearancePrefsStore.value.copyWith(
        prompt: appearancePrefsStore.value.prompt.copyWith(color: false),
      );
      await tester.pump();
      expect(shown(), expected(), reason: 'the colour setting off');
    },
  );

  testWidgets(
    'an unowned viewer is a row with its header\'s name and no line',
    (tester) async {
      final (app, p) = _listApp(2);
      final viewer = TerminalPane(
        id: 9001,
        machineId: 'm',
        kind: PaneKind.finder,
        finderRoot: '/work/repo',
        ownerAgentId: 'a9',
      );
      app.activeSwarm.panes.add(viewer);
      await _mount(tester, app, clock: MinuteClock(now: DateTime.now));

      expect(_row(viewer), findsOneWidget);
      expect(
        find.descendant(of: _row(viewer), matching: find.text('repo')),
        findsOneWidget,
      );
      expect(_lineOf(viewer), findsNothing);
      expect(
        find.descendant(of: _row(viewer), matching: find.byType(ActivityMark)),
        findsNothing,
      );
      expect(_lineOf(p[0]), findsOneWidget);
    },
  );

  testWidgets(
    'ages move on the minute from one clock, and no clock runs without a list',
    (tester) async {
      var now = DateTime(2026, 12, 11, 10, 0, 30);
      final clock = MinuteClock(now: () => now);
      final (app, p) = _listApp(
        2,
        lastActive: {
          'a0': DateTime(2026, 12, 11, 9, 57),
          'a1': DateTime(2026, 12, 11, 9, 40),
        },
      );
      expect(clock.running, isFalse);
      await _mount(tester, app, clock: clock);
      expect(clock.running, isTrue);
      expect(_line(tester, p[0]), 'Idle · 3m · Studio');
      expect(_line(tester, p[1]), 'Idle · 20m · Studio');

      // Not before the minute turns.
      now = DateTime(2026, 12, 11, 10, 0, 59);
      await tester.pump(const Duration(seconds: 29));
      expect(_line(tester, p[0]), 'Idle · 3m · Studio');

      // At the minute, every row moves.
      now = DateTime(2026, 12, 11, 10, 1);
      await tester.pump(const Duration(seconds: 1));
      expect(_line(tester, p[0]), 'Idle · 4m · Studio');
      expect(_line(tester, p[1]), 'Idle · 21m · Studio');

      await tester.pumpWidget(const SizedBox());
      expect(clock.running, isFalse);

      // The column's own clock is the one shared clock.
      expect(paneListClock.running, isFalse);
      await _mount(tester, app);
      expect(paneListClock.running, isTrue);
      await tester.pumpWidget(const SizedBox());
      expect(paneListClock.running, isFalse);
    },
  );

  testWidgets(
    'the clock stops in the background, and ages move at once on coming back',
    (tester) async {
      var now = DateTime(2026, 12, 11, 10, 0, 30);
      final clock = MinuteClock(now: () => now);
      final (app, p) = _listApp(
        1,
        lastActive: {'a0': DateTime(2026, 12, 11, 9, 57)},
      );
      addTearDown(
        () => tester.binding.handleAppLifecycleStateChanged(
          AppLifecycleState.resumed,
        ),
      );
      await _mount(tester, app, clock: clock);
      expect(clock.running, isTrue);
      expect(_line(tester, p[0]), 'Idle · 3m · Studio');

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      expect(clock.running, isFalse, reason: 'no timer in the background');
      now = DateTime(2026, 12, 11, 10, 7, 10);
      await tester.pump(const Duration(minutes: 7));
      expect(_line(tester, p[0]), 'Idle · 3m · Studio');

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      expect(clock.running, isTrue);
      await tester.pump();
      expect(_line(tester, p[0]), 'Idle · 10m · Studio', reason: 'at once');

      // And on the minute from there.
      now = DateTime(2026, 12, 11, 10, 8);
      await tester.pump(const Duration(seconds: 50));
      expect(_line(tester, p[0]), 'Idle · 11m · Studio');
    },
  );

  testWidgets('a tap selects a row, and the handle drags it', (tester) async {
    final (app, p) = _listApp(4);
    app.focusPane(p[0].id);
    await _mount(tester, app, clock: MinuteClock(now: DateTime.now));
    expect(
      tester.getSemantics(_row(p[0])),
      isSemantics(isSelected: true, isButton: true),
    );

    await tester.tap(
      find.descendant(of: _row(p[2]), matching: find.text('Session a2')),
    );
    await tester.pump();
    expect(app.focusedPaneId, p[2].id);
    expect(app.paneListSelected, p[2]);
    expect(tester.getSemantics(_row(p[2])), isSemantics(isSelected: true));
    expect(tester.getSemantics(_row(p[0])), isSemantics(isSelected: false));

    // A drag that starts on a name moves nothing.
    final step =
        tester.getCenter(_row(p[2])).dy - tester.getCenter(_row(p[0])).dy;
    await _dragBy(
      tester,
      tester.getCenter(
        find.descendant(of: _row(p[0]), matching: find.text('Session a0')),
      ),
      step + 4,
    );
    expect(app.panes, p);

    // The handle moves row 0 below row 2: a move, not a swap.
    await _dragBy(tester, tester.getCenter(_handle(p[0])), step + 4);
    expect(app.panes, [p[1], p[2], p[0], p[3]]);
    expect(app.paneListSelected, p[2], reason: 'a drag selects nothing');
    expect(
      [for (final pane in app.panes) tester.getCenter(_row(pane)).dy],
      orderedEquals(
        [for (final pane in app.panes) tester.getCenter(_row(pane)).dy]..sort(),
      ),
      reason: 'the rows read in the new order',
    );
  });

  testWidgets(
    'the selected row stays in view however far the keys walk or move it',
    (tester) async {
      final (app, p) = _listApp(20);
      app.focusPane(p[0].id);
      await _mount(tester, app, clock: MinuteClock(now: DateTime.now));
      final column = tester.getRect(find.byKey(const ValueKey('pane-list')));

      Future<void> expectInView(TerminalPane pane, String reason) async {
        await tester.pump();
        await tester.pump();
        expect(app.paneListSelected, pane, reason: reason);
        expect(_row(pane), findsOneWidget, reason: '$reason: built');
        final row = tester.getRect(_row(pane));
        expect(
          row.top >= column.top && row.bottom <= column.bottom,
          isTrue,
          reason: '$reason: $row inside $column',
        );
      }

      // Down past the fold, a row at a time.
      for (var i = 1; i < 20; i++) {
        app.focusPaneVertically(1);
        await expectInView(p[i], 'next to row $i');
      }
      // Round to the top, and back up round to the bottom.
      app.focusPaneVertically(1);
      await expectInView(p[0], 'next wraps to the top');
      app.focusPaneVertically(-1);
      await expectInView(p[19], 'previous wraps to the bottom');

      // The selected row moved up past the top of what is in view.
      for (var i = 0; i < 19; i++) {
        app.movePaneDirection(dx: 0, dy: -1);
        await expectInView(p[19], 'moved up $i');
      }
      expect(app.panes.first, p[19]);

      // A row chosen from elsewhere, far from the one in view.
      app.focusPane(p[10].id, reveal: true);
      await expectInView(p[10], 'focused from elsewhere');
    },
  );

  testWidgets(
    'a row closed elsewhere mid-drag ends the drag, and the next drag works',
    (tester) async {
      final (app, p) = _listApp(5);
      app.focusPane(p[0].id);
      await _mount(tester, app, clock: MinuteClock(now: DateTime.now));
      final step =
          tester.getCenter(_row(p[1])).dy - tester.getCenter(_row(p[0])).dy;

      // The last row up by one, and the first row closes on the way.
      final gesture = await tester.startGesture(
        tester.getCenter(_handle(p[4])),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump();
      for (var i = 0; i < 12; i++) {
        await gesture.moveBy(Offset(0, -(step + 4) / 12));
        await tester.pump();
        if (i == 5) {
          await app.closePane(p[0].id);
          await tester.pump();
        }
      }
      await gesture.up();
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(app.panes, [p[1], p[2], p[3], p[4]], reason: 'nothing moved');
      expect(_row(p[0]), findsNothing);

      await _dragBy(tester, tester.getCenter(_handle(p[4])), -(step + 4));
      expect(app.panes, [p[1], p[2], p[4], p[3]]);
    },
  );

  testWidgets(
    'the list does not move when an agent starts needing the person',
    (tester) async {
      final (app, p) = _listApp(4);
      app.focusPane(p[1].id);
      await _mount(tester, app, clock: MinuteClock(now: DateTime.now));
      final before = [for (final pane in p) tester.getTopLeft(_row(pane))];

      await app.handleMachineEventForTest('m', {
        'type': 'commander_question',
        'agentId': 'a3',
        'payload': {
          'requestId': 'q-a3',
          'questions': [
            {
              'key': 'Continue?',
              'q': 'Continue?',
              'options': ['Yes', 'No'],
              'multi': false,
            },
          ],
        },
      });
      await tester.pump();

      expect(_alert(p[3]), findsOneWidget);
      expect(app.panes, p);
      expect([for (final pane in p) tester.getTopLeft(_row(pane))], before);
      expect(app.paneListSelected, p[1]);
      expect(app.focusedPaneId, p[1].id);
    },
  );
}
