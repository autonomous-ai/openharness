// The List layout's column (#5144): a row per pane, its engine mark (#5292),
// its name and one line `<state> · <how long> · <computer>`, the state in the
// activity colour; ages moved by one shared minute clock; a tap selects and
// only the handle drags.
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
import 'package:harness/widgets/desktop_chrome.dart';
import 'package:harness/widgets/engine_identity.dart';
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
    paneListLineInks(tester, pane).map((run) => run.$1).join();

/// [pane]'s line as it is drawn: each run of its text and the colour it is in.
List<(String, Color?)> paneListLineInks(
  WidgetTester tester,
  TerminalPane pane,
) {
  final text = tester.widget<Text>(
    find.byKey(ValueKey('pane-list-line:${pane.id}')),
  );
  final runs = <(String, Color?)>[];
  void visit(InlineSpan span, TextStyle? inherited) {
    final style = inherited?.merge(span.style) ?? span.style;
    if (span is! TextSpan) return;
    if (span.text case final run? when run.isNotEmpty) {
      runs.add((run, style?.color));
    }
    for (final child in span.children ?? const <InlineSpan>[]) {
      visit(child, style);
    }
  }

  visit(text.textSpan ?? TextSpan(text: text.data), text.style);
  return runs;
}

/// The colour [activity] is drawn in, as the pane header's mark has it.
Color paneListActivityInk(HarnessActivity activity) => activityColor(
  activity,
  terminalThemeFor(grid.AppTheme.palette.value, terminalThemeStore.value),
  color: appearancePrefsStore.value.prompt.color,
);

/// The engine mark in [row], if it has one.
EngineMark? _engineMark(WidgetTester tester, Finder row) {
  final mark = find.descendant(of: row, matching: find.byType(EngineMark));
  return mark.evaluate().isEmpty ? null : tester.widget<EngineMark>(mark);
}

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
      expect(working.state, 'Working');
      expect(working.line, 'Working · 5m · Studio');
      expect(working.needsPerson, isFalse);

      // Needs the person: since the question, with the alert.
      machine.blockedAgents['a1'] = _question(
        'a1',
        now.subtract(const Duration(minutes: 2)),
      );
      final asked = paneListStatus(app, p[1], now);
      expect(asked.activity, HarnessActivity.needsInput);
      expect(asked.state, 'Needs your input');
      expect(asked.line, 'Needs your input · 2m · Studio');
      expect(asked.needsPerson, isTrue);

      // Idle: since the agent's last activity.
      expect(paneListStatus(app, p[2], now).line, 'Idle · 3h · Studio');

      // Finished and unread: one state word, as every other state has, and
      // the word the row colours is that one, never its label's two parts.
      app.agentUnread.mark('m', 'a2', AlertKind.done);
      expect(paneListStatus(app, p[2], now).activity, HarnessActivity.done);
      expect(paneListStatus(app, p[2], now).state, 'Finished');
      expect(paneListStatus(app, p[2], now).line, 'Finished · 3h · Studio');
      app.markAgentSeen('m', 'a2');

      // Working with no known start: the state and the computer.
      machine.processingAgentIds.add('a2');
      expect(paneListStatus(app, p[2], now).line, 'Working · Studio');

      // A pane with no agent activity (a shell): age and computer, no state.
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
      expect(shell.state, isNull);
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

  testWidgets(
    'a row reads its engine mark, its name, and state · age · computer',
    (tester) async {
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
        // The engine's mark, 16 points, where the ring was: no ring.
        final mark = _engineMark(tester, _row(pane));
        expect(mark?.engine, 'codex', reason: 'row $i');
        expect(mark?.size, 16, reason: 'row $i');
        expect(
          find.descendant(of: _row(pane), matching: find.byType(ActivityMark)),
          findsNothing,
          reason: 'row $i has no ring',
        );
      }
      expect(_line(tester, p[0]), 'Working · Studio');
      expect(_line(tester, p[1]), 'Needs your input · 2m · Studio');
      expect(_line(tester, p[2]), 'Idle · 3h · Studio');

      // The state word in the activity colour, the rest in metadata ink:
      // idle shown too.
      final ink = DesktopChrome.metadata().color;
      expect(paneListLineInks(tester, p[0]), [
        ('Working', paneListActivityInk(HarnessActivity.working)),
        (' · Studio', ink),
      ]);
      expect(paneListLineInks(tester, p[1]), [
        ('Needs your input', paneListActivityInk(HarnessActivity.needsInput)),
        (' · 2m · Studio', ink),
      ]);
      expect(paneListLineInks(tester, p[2]), [
        ('Idle', paneListActivityInk(HarnessActivity.idle)),
        (' · 3h · Studio', ink),
      ]);

      // The alert is an icon in the needs-input colour, never an emoji.
      final alert = tester.widget<Icon>(_alert(p[1]));
      expect(alert.icon, AppIcons.circleAlert);
      expect(alert.color, paneListActivityInk(HarnessActivity.needsInput));
      expect(
        find.descendant(of: _row(p[1]), matching: _alert(p[1])),
        findsOneWidget,
      );
      expect(_alert(p[0]), findsNothing, reason: 'only where it is needed');
      expect(_alert(p[2]), findsNothing, reason: 'only where it is needed');
      expect(find.text('❗'), findsNothing);
    },
  );

  testWidgets(
    'a row draws its pane header\'s identity in the ring\'s cell, and names '
    'keep their place',
    (tester) async {
      final now = DateTime(2026, 12, 11, 10);
      final (app, p) = _listApp(4);
      final machine = app.stateOf('m')!;
      machine.agents = [
        for (final agent in machine.agents)
          switch (agent.id) {
            'a0' => Agent(
              id: 'a0',
              name: 'Agent 0',
              engine: 'claude',
              terminalAvailable: true,
            ),
            // A harness is drawn as itself, never as its coding agent.
            'a2' => Agent(
              id: 'a2',
              name: 'Agent 2',
              engine: 'claude',
              dsh: 'autonomous/kicad',
              dshName: 'KiCad',
              terminalAvailable: true,
            ),
            'a3' => Agent(
              id: 'a3',
              name: 'Agent 3',
              engine: 'terminal',
              terminalAvailable: true,
              lastActivityAt: now.subtract(const Duration(days: 3)),
            ),
            _ => agent,
          },
      ];
      // An agent this machine does not list: its live session's engine.
      final unlisted = app.adoptSessionForTest(terminal('gone', []));
      // Nothing known: no agent listed and no session.
      final unknown = TerminalPane(id: 900, machineId: 'm', agentId: 'zz');
      // The machine's own pane: no agent, so no engine.
      final machinePane = TerminalPane(id: 901, machineId: 'm');
      final viewer = TerminalPane(
        id: 9001,
        machineId: 'm',
        kind: PaneKind.finder,
        finderRoot: '/work/repo',
        ownerAgentId: 'a9',
      );
      app.activeSwarm.panes.addAll([unknown, machinePane, viewer]);
      app.setPreset(app.panes.length, PanePreset.list);
      await _mount(tester, app, clock: MinuteClock(now: () => now));

      expect(_engineMark(tester, _row(p[0]))?.engine, 'claude');
      expect(
        find.descendant(
          of: _row(p[0]),
          matching: find.byKey(const ValueKey('engine-icon-claude')),
        ),
        findsOneWidget,
      );
      expect(_engineMark(tester, _row(p[1]))?.engine, 'codex');
      expect(_engineMark(tester, _row(p[2]))?.engine, 'autonomous/kicad');
      expect(_engineMark(tester, _row(p[2]))?.displayName, 'KiCad');
      expect(_engineMark(tester, _row(p[3]))?.engine, 'terminal');
      expect(
        find.descendant(
          of: _row(p[3]),
          matching: find.byKey(const ValueKey('engine-icon-terminal')),
        ),
        findsOneWidget,
      );
      // A shell has no state: its whole line is metadata ink.
      expect(paneListLineInks(tester, p[3]), [
        ('3d · Studio', DesktopChrome.metadata().color),
      ]);
      expect(_engineMark(tester, _row(unlisted))?.engine, 'codex');
      expect(_engineMark(tester, _row(unknown)), isNull);
      expect(_engineMark(tester, _row(machinePane)), isNull);
      expect(_engineMark(tester, _row(viewer)), isNull);
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('pane-list')),
          matching: find.byType(ActivityMark),
        ),
        findsNothing,
      );

      // Every name starts at one x, mark or empty cell, and every mark is
      // centred on one x before it.
      final names = {
        p[0]: 'Session a0',
        p[1]: 'Session a1',
        p[2]: 'Session a2',
        p[3]: 'Session a3',
        unlisted: 'Session gone',
        unknown: 'zz',
        machinePane: 'Studio',
        viewer: 'repo',
      };
      final nameX = {
        for (final MapEntry(key: pane, value: name) in names.entries)
          tester
              .getTopLeft(
                // The name, above a line that may read the same (`Studio`).
                find
                    .descendant(of: _row(pane), matching: find.text(name))
                    .first,
              )
              .dx,
      };
      expect(nameX, hasLength(1), reason: 'names line up: $nameX');
      final markX = {
        for (final pane in [p[0], p[1], p[2], p[3], unlisted])
          tester
              .getCenter(
                find.descendant(
                  of: _row(pane),
                  matching: find.byType(EngineMark),
                ),
              )
              .dx,
      };
      expect(markX, hasLength(1), reason: 'marks line up: $markX');
      expect(markX.single, lessThan(nameX.single));
      expect(
        markX.single,
        greaterThan(tester.getCenter(_handle(p[0])).dx),
        reason: 'after the handle',
      );
      expect(tester.takeException(), isNull);
    },
  );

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
    'a state word takes its colour from the terminal theme and the colour '
    'setting',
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

      (String, Color?) shown() => paneListLineInks(tester, p[0]).first;
      (String, Color?) expected() =>
          ('Working', paneListActivityInk(HarnessActivity.working));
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
      expect(_engineMark(tester, _row(viewer)), isNull);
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
