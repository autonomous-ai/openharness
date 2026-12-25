// Background, where it shows (#6127): an agent whose turn is over while its
// commands still run reads `Background · 4m` where it read `Idle · 4m` or the
// time alone, in Cmd-P, New Tab, the start page, the List column, the preview,
// the tooltip and to a screen reader; an agent on another computer the same.
// It is quiet: no mark, no sound, no notice. In a list the word is whole or
// not there, and with the time never takes more than half of the row. A tab's
// people and Tab Activity: tab_people_test.dart, tab_activity_sidebar_test.dart.
import 'dart:math' as math;

import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/shared/theme/app_theme.dart' show AppPalette;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/swarm_navigation.dart';
import 'package:harness/state/swarm_search.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/widgets/desktop_chrome.dart';
import 'package:harness/widgets/harness_activity_mark.dart';
import 'package:harness/widgets/pane_list.dart';
import 'package:harness/widgets/session_activity_label.dart';
import 'package:harness/widgets/swarm_switcher.dart';
import 'package:harness/widgets/workspace_welcome.dart';

import 'keymap_host_test.dart' show key;
import 'pane_list_column_test.dart' show paneListActivityInk, paneListLineInks;
import 'session_search_rendering_test.dart' show TailConnection;
import 'support/open_harness.dart';
import 'support/real_fonts.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

const _name = 'Release build for every platform we ship';
const _second = Machine(
  machineId: 'm2',
  authMode: MachineAuthMode.remote,
  name: 'Second host',
);

/// This account's two computers, connected, with no agent yet.
AppNotifier _app() {
  final app = createApp(
    connected: true,
    agents: 0,
    connectionForTest: (_) => TailConnection(
      const {},
      tail: (_) => {'rows': <Object>[], 'hasMore': false, 'total': 0},
    ),
  );
  app.machines = [...app.machines, _second];
  app.machineStates['m2'] = MachineState(_second)
    ..nodeOnline = true
    ..connectionStatus = ConnectionStatus.connected
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..agents = [];
  return app;
}

/// [id]'s frame as its computer sends it: last active 4 minutes ago, with
/// [background] when the frame has one.
Future<void> _frame(
  AppNotifier app,
  String id, {
  String machine = 'm',
  String name = _name,
  String status = 'active',
  Object? launch,
  Object? background,
}) {
  final at = DateTime.now()
      .subtract(const Duration(minutes: 4, seconds: 20))
      .toUtc()
      .toIso8601String();
  return app.handleMachineEventForTest(machine, {
    'type': 'agent_synced',
    'payload': {
      'agent': {
        'id': id,
        'name': name,
        'engine': 'codex',
        'status': status,
        'launch': ?launch,
        'updatedAt': at,
        'lastOpenedAt': at,
        'project': {
          'name': 'workbench',
          'cwd': '/work/workbench',
          'branch': 'main',
        },
        'terminal': {
          'available': true,
          'runtimes': [
            {'backend': 'tmux', 'paneId': '%1'},
          ],
        },
        'background': ?background,
      },
    },
  });
}

/// The recent harnesses of New Tab ([composer]) or of the start page.
Widget _welcome(AppNotifier app, {required bool composer, double scale = 1}) =>
    MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context)
            .copyWith(textScaler: TextScaler.linear(scale)),
        child: child!,
      ),
      home: WorkspaceWelcome(
        app: app,
        onCommand: (_) {},
        onOpen: (_) {},
        composerBuilder: composer
            ? (recents) => recents ?? const SizedBox()
            : null,
      ),
    );

/// The end of a row [rowWidth] wide, for an agent in Background.
Widget _label({required String? age, required double rowWidth}) => MaterialApp(
  home: Center(
    child: SessionActivityLabel(
      activity: (at: null, status: HarnessActivity.background),
      age: age,
      style: const TextStyle(fontSize: 12),
      rowWidth: rowWidth,
    ),
  ),
);

/// Its lists are read after the first frame.
Future<void> _listed(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 50));
}

/// Before the test's own check for timers left running, which a teardown is
/// too late for.
Future<void> _end(WidgetTester tester, AppNotifier app) async {
  await tester.pumpWidget(const SizedBox());
  app.dispose();
}

final _word = find.text('Background · 4m');
final _preview = find.byKey(const ValueKey('swarm-search-preview'));
Finder _previewSays(String word) => find.descendant(
  of: _preview,
  matching: find.textContaining('$word · ', findRichText: true),
);

/// Cmd-P on [query], as a person opens and types it.
Future<void> _search(WidgetTester tester, String query) async {
  await openHarnessPicker(tester);
  await tester.enterText(
    find.byKey(const ValueKey('swarm-search-input')),
    query,
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
}

/// The word is drawn whole, and with its time takes at most half of [row].
void _expectWhole(WidgetTester tester, Finder row) {
  final text = tester.renderObject<RenderParagraph>(
    find.descendant(of: _word, matching: find.byType(RichText)),
  );
  expect(text.didExceedMaxLines, isFalse);
  expect(
    text.size.width,
    greaterThanOrEqualTo(text.getMaxIntrinsicWidth(double.infinity)),
  );
  expect(
    tester.getSize(_word).width,
    lessThanOrEqualTo(tester.getSize(row).width / 2),
  );
}

void main() {
  // The rules are about width: a font as wide as a real one.
  setUpAll(loadRealFonts);

  for (final composer in [true, false]) {
    testWidgets(
      '${composer ? 'New Tab' : 'The start page'} says Background · 4m where '
      'the agent was Idle',
      (tester) async {
        final app = _app();
        await _frame(app, 'a0');
        await tester.pumpWidget(_welcome(app, composer: composer));
        await _listed(tester);
        expect(find.text('4m'), findsOneWidget);
        expect(_word, findsNothing);
        final right = tester.getTopRight(find.text('4m')).dx;

        await _frame(app, 'a0', background: {'count': 1});
        await tester.pump();
        expect(_word, findsOneWidget);
        expect(find.text('4m'), findsNothing);
        expect(tester.getTopRight(_word).dx, closeTo(right, .5));
        expect(find.byType(ActivityMark), findsNothing);

        await _frame(app, 'a0');
        await tester.pump();
        expect(_word, findsNothing);
        expect(find.text('4m'), findsOneWidget);
        await _end(tester, app);
      },
    );
  }

  testWidgets(
    'Cmd-P says Background · 4m, its preview Background; picking the row opens '
    'the agent, whose header has no mark',
    (tester) async {
      final app = _app();
      await _frame(app, 'a0');
      await _frame(app, 'a1', name: 'Other work');
      await mount(tester, app);
      await _search(tester, 'Release build');
      expect(find.text('4m'), findsWidgets);
      expect(_word, findsNothing);
      expect(_previewSays('Idle'), findsOneWidget);

      await _frame(app, 'a0', background: {'count': 2});
      await tester.pump();
      expect(_word, findsOneWidget);
      expect(_previewSays('Background'), findsOneWidget);
      expect(_previewSays('Idle'), findsNothing);

      await key(tester, LogicalKeyboardKey.enter);
      await tester.pump(const Duration(milliseconds: 200));
      expect(app.panes.map((pane) => pane.agentId), ['a0']);
      final marks = find.byWidgetPredicate(
        (widget) =>
            widget is ActivityMark &&
            widget.activity == HarnessActivity.background,
      );
      expect(marks, findsWidgets);
      for (final text in tester.widgetList<Text>(
        find.descendant(of: marks, matching: find.byType(Text)),
      )) {
        expect(text.data, isEmpty);
      }
      await _end(tester, app);
    },
  );

  testWidgets(
    'the preview: Done until read, then Background while the engine only '
    'waits, and Working once it works again',
    (tester) async {
      final app = _app();
      await _frame(app, 'a0', background: {'count': 1, 'waits': true});
      app.machineStates['m']!.processingAgentIds.add('a0');
      app.agentUnread.mark('m', 'a0', AlertKind.done);
      await mount(tester, app);
      await _search(tester, 'Release build');
      expect(_previewSays('Done'), findsOneWidget);
      app.markAgentSeen('m', 'a0');
      await tester.pump();
      expect(_previewSays('Background'), findsOneWidget);
      expect(_previewSays('Working'), findsNothing);
      await _frame(app, 'a0', background: {'count': 1});
      await tester.pump();
      expect(_previewSays('Working'), findsOneWidget);
      await _end(tester, app);
    },
  );

  // A stopped harness says Stopped, as everywhere (#6169). One that is
  // starting, of unknown status or whose resume is unconfirmed is Idle here.
  for (final (state, word, set)
      in <(HarnessActivity, String, void Function(MachineState))>[
        (
          HarnessActivity.failed,
          'Failed',
          (machine) => machine.failedTurnAgents.add('a0'),
        ),
        (HarnessActivity.paused, 'Stopped', (_) {}),
        (
          HarnessActivity.unknown,
          'Idle',
          (machine) => machine.unknownActivityAgentIds.add('a0'),
        ),
        (HarnessActivity.starting, 'Idle', (_) {}),
        (HarnessActivity.needsInput, 'Idle', (_) {}),
      ]) {
    testWidgets('the preview says $word for ${state.name}, in its ink', (
      tester,
    ) async {
      final app = _app();
      await _frame(
        app,
        'a0',
        status: state == HarnessActivity.paused ? 'stopped' : 'active',
        launch: switch (state) {
          HarnessActivity.starting => {'state': 'starting'},
          HarnessActivity.needsInput => {
            'state': 'failed',
            'error': 'RESUME_UNCONFIRMED',
          },
          _ => null,
        },
      );
      set(app.machineStates['m']!);
      expect(harnessActivity(app, 'm', 'a0'), state);
      await mount(tester, app);
      await _search(tester, 'Release build');
      expect(_previewSays(word), findsOneWidget);
      final line = tester.widget<Text>(
        find.descendant(
          of: _preview,
          matching: find.byWidgetPredicate(
            (widget) =>
                widget is Text &&
                (widget.textSpan?.toPlainText() ?? '').startsWith('$word · '),
          ),
        ),
      );
      final said = (line.textSpan! as TextSpan).children!.first as TextSpan;
      expect(said.text, word);
      expect(said.style!.color, switch (word) {
        'Idle' => AppPalette.online,
        'Stopped' => DesktopChrome.muted,
        _ => Theme.of(tester.element(_preview)).colorScheme.error,
      });
      await _end(tester, app);
    });
  }

  testWidgets('a project\'s preview: Working, then Background, then Idle', (
    tester,
  ) async {
    final app = _app();
    await _frame(app, 'a0', name: 'Idle one');
    await _frame(
      app,
      'a1',
      name: 'Waiting one',
      background: {'count': 1, 'waits': true},
    );
    await _frame(app, 'a2', name: 'Working one');
    app.machineStates['m']!.processingAgentIds.addAll(['a1', 'a2']);
    await mount(tester, app);
    await _search(tester, '#workbench');
    double top(String name) => tester
        .getTopLeft(find.descendant(of: _preview, matching: find.text(name)))
        .dy;
    expect(top('Working one'), lessThan(top('Waiting one')));
    expect(top('Waiting one'), lessThan(top('Idle one')));
    await _end(tester, app);
  });

  testWidgets(
    'a project\'s preview: Done and Failed stand over Idle, and reading '
    'what finished moves nothing',
    (tester) async {
      final app = _app();
      await _frame(app, 'a0', name: 'Idle one');
      await _frame(app, 'a1', name: 'Finished one', background: {'count': 1});
      await _frame(app, 'a2', name: 'Failed one');
      app.agentUnread.mark('m', 'a1', AlertKind.done);
      app.machineStates['m']!.failedTurnAgents.add('a2');
      await mount(tester, app);
      await _search(tester, '#workbench');
      List<double> tops() => [
        for (final name in ['Finished one', 'Failed one', 'Idle one'])
          tester
              .getTopLeft(
                find.descendant(of: _preview, matching: find.text(name)),
              )
              .dy,
      ];
      final [finished, failed, idle] = tops();
      expect(finished, lessThan(idle));
      expect(failed, lessThan(idle));
      app.markAgentSeen('m', 'a1');
      await tester.pump();
      expect(_previewSays('Background'), findsOneWidget);
      expect(tops(), [finished, failed, idle]);
      await _end(tester, app);
    },
  );

  testWidgets(
    'the List column says Background · 4m · <computer>, and Idle once the '
    'count goes',
    (tester) async {
      final app = _app();
      await _frame(app, 'a0');
      await _frame(app, 'a1', name: 'Other work');
      final panes = [
        for (final id in ['a0', 'a1'])
          app.adoptSessionForTest(terminal(id, [])),
      ];
      app.setPreset(panes.length, PanePreset.list);
      await mount(tester, app);
      final ink = DesktopChrome.metadata().color;
      List<(String, Color?)> line(String state) => [
        (state, paneListActivityInk(HarnessActivity.idle)),
        (' · 4m · Test host', ink),
      ];
      expect(paneListLineInks(tester, panes.first), line('Idle'));
      await _frame(app, 'a0', background: {'count': 1});
      await tester.pump();
      expect(paneListLineInks(tester, panes.first), line('Background'));
      expect(paneListLineInks(tester, panes.last), line('Idle'));
      expect(
        find.byKey(ValueKey('pane-list-alert:${panes.first.id}')),
        findsNothing,
      );
      await _frame(app, 'a0');
      await tester.pump();
      expect(paneListLineInks(tester, panes.first), line('Idle'));
      await _end(tester, app);
    },
  );

  testWidgets('the tooltip and the screen reader say Background', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final app = _app();
    await _frame(app, 'a0', background: {'count': 1});
    // At this size the word itself has no room.
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 900);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_welcome(app, composer: true, scale: 3));
    await _listed(tester);
    expect(_word, findsNothing);
    expect(
      find.byWidgetPredicate(
        (widget) =>
            widget is Tooltip &&
            (widget.message ?? '').startsWith('Background · Last active'),
      ),
      findsOneWidget,
    );
    expect(
      find.bySemanticsLabel(RegExp('Background · Last active')),
      findsWidgets,
    );
    await _end(tester, app);
    semantics.dispose();
  });

  testWidgets(
    'with no room for the word and no time to show, a hover and the screen '
    'reader still say Background',
    (tester) async {
      final semantics = tester.ensureSemantics();
      await tester.pumpWidget(_label(age: null, rowWidth: 80));
      expect(find.text('Background'), findsNothing);
      expect(find.bySemanticsLabel('Background'), findsOneWidget);
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: Offset.zero);
      addTearDown(mouse.removePointer);
      await mouse.moveTo(tester.getCenter(find.byType(SessionActivityLabel)));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('Background'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      semantics.dispose();
    },
  );

  testWidgets('the word stays as the time grows a digit, at any width', (
    tester,
  ) async {
    final shown = <bool>{};
    for (var width = 100.0; width <= 700; width += 2) {
      final words = <bool>[];
      for (final age in ['now', '9m', '10m', '59m', '1h']) {
        await tester.pumpWidget(_label(age: age, rowWidth: width));
        words.add(find.text('Background · $age').evaluate().isNotEmpty);
      }
      expect(words.toSet(), hasLength(1), reason: '$width points: $words');
      shown.add(words.first);
    }
    expect(shown, {false, true});
  });

  for (final (width, scale, whole) in [
    (900.0, 1.0, true),
    (320.0, 1.0, true),
    (320.0, 2.0, false),
    (320.0, 3.0, false),
  ]) {
    testWidgets(
      'the recent harnesses at $width points and ${scale}x text: the '
      'word is ${whole ? 'whole' : 'not there'} and the name keeps its room',
      (tester) async {
        final app = _app();
        await _frame(app, 'a0');
        tester.view.devicePixelRatio = 1;
        tester.view.physicalSize = Size(width, 900);
        addTearDown(tester.view.reset);
        await tester.pumpWidget(_welcome(app, composer: true, scale: scale));
        await _listed(tester);
        final name = find.text(_name);
        final idle = tester.getSize(name).width;
        await _frame(app, 'a0', background: {'count': 1});
        await tester.pump();
        expect(tester.takeException(), isNull);
        expect(_word, whole ? findsOneWidget : findsNothing);
        expect(find.text('4m'), whole ? findsNothing : findsOneWidget);
        final row = find.byKey(
          ValueKey('welcome-session-${agentDestinationId('m', 'a0')}'),
        );
        if (whole) {
          _expectWhole(tester, row);
          // Half of the row at least, or all it needs.
          final drawn = tester.renderObject<RenderParagraph>(
            find.descendant(of: name, matching: find.byType(RichText)),
          );
          expect(
            drawn.size.width,
            greaterThanOrEqualTo(
              math.min(
                tester.getSize(row).width / 2,
                drawn.getMaxIntrinsicWidth(double.infinity),
              ),
            ),
          );
        } else {
          // At large text the time alone takes more than that, Idle or not.
          expect(tester.getSize(name).width, idle);
        }
        await _end(tester, app);
      },
    );
  }

  for (final (width, scale, whole) in [
    (700.0, 1.0, true),
    (400.0, 2.5, false),
  ]) {
    testWidgets('Cmd-P\'s results at $width points and ${scale}x text: the '
        'word is ${whole ? 'whole' : 'not there'}', (tester) async {
      final app = _app();
      await _frame(app, 'a0', background: {'count': 1});
      final search = SwarmSearchController(
        app,
        const [],
        adding: true,
        activityFirst: true,
      );
      await tester.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(context)
                .copyWith(textScaler: TextScaler.linear(scale)),
            child: child!,
          ),
          home: DesktopChrome(
            child: Scaffold(
              body: Align(
                alignment: Alignment.topLeft,
                child: SizedBox(
                  width: width,
                  child: SwarmSearchResults(
                    search: search,
                    onChoose: (_) {},
                    onRefocus: () {},
                    showPreview: false,
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      await _listed(tester);
      expect(tester.takeException(), isNull);
      expect(_word, whole ? findsOneWidget : findsNothing);
      expect(find.text('4m'), whole ? findsNothing : findsOneWidget);
      if (whole) {
        _expectWhole(
          tester,
          find.byKey(ValueKey(agentDestinationId('m', 'a0'))),
        );
      }
      await tester.pumpWidget(const SizedBox());
      search.dispose();
      await _end(tester, app);
    });
  }

  testWidgets('the List column at the largest text: the word is whole', (
    tester,
  ) async {
    final app = _app();
    await _frame(app, 'a0', background: {'count': 1});
    final pane = app.adoptSessionForTest(terminal('a0', []));
    app.setPreset(1, PanePreset.list);
    await tester.pumpWidget(
      MaterialApp(
        home: MediaQuery(
          data: const MediaQueryData(textScaler: TextScaler.linear(2)),
          child: Scaffold(
            body: Align(
              alignment: Alignment.topLeft,
              child: SizedBox(
                width: kPaneListWidth,
                height: 300,
                child: PaneListColumn(app: app),
              ),
            ),
          ),
        ),
      ),
    );
    final line = find.byKey(ValueKey('pane-list-line:${pane.id}'));
    final drawn = tester.renderObject<RenderParagraph>(
      find.descendant(of: line, matching: find.byType(RichText)),
    );
    final word = drawn
        .getBoxesForSelection(
          TextSelection(baseOffset: 0, extentOffset: 'Background'.length),
        )
        .last;
    expect(word.right, lessThan(drawn.size.width));
    await _end(tester, app);
  });

  testWidgets('an agent on another computer reads the same', (tester) async {
    final app = _app();
    for (final (machine, id) in [('m', 'a0'), ('m2', 'b0')]) {
      await _frame(app, id, machine: machine, background: {'count': 1});
    }
    await tester.pumpWidget(_welcome(app, composer: true));
    await _listed(tester);
    expect(_word, findsNWidgets(2));
    expect(
      [
        for (final (i, (machine, id)) in [('m', 'a0'), ('m2', 'b0')].indexed)
          paneListStatus(
            app,
            TerminalPane(id: 900 + i, machineId: machine, agentId: id),
            DateTime.now(),
          ).line,
      ],
      ['Background · 4m · Test host', 'Background · 4m · Second host'],
    );
    await _end(tester, app);
  });

  testWidgets('another account\'s agent keeps today\'s words', (tester) async {
    final app = _app();
    final machine = app.machineStates['theirs'] =
        MachineState(
            const Machine(
              machineId: 'theirs',
              authMode: MachineAuthMode.remote,
              name: 'Their host',
              isShared: true,
              status: 'running',
            ),
          )
          ..nodeOnline = true
          ..connectionStatus = ConnectionStatus.connected
          ..agentLoadStatus = AgentLoadStatus.loaded
          ..agents = [];
    String? line() => paneListStatus(
      app,
      TerminalPane(id: 900, machineId: 'theirs', agentId: 'c0'),
      DateTime.now(),
    ).line;
    await _frame(
      app,
      'c0',
      machine: 'theirs',
      background: {'count': 1, 'waits': true},
    );
    expect(line(), 'Idle · 4m · Their host');
    machine.processingAgentIds.add('c0');
    expect(line(), 'Working · Their host');
    await _end(tester, app);
  });

  testWidgets('no sound and no notice as the count comes and goes', (
    tester,
  ) async {
    final played = <MethodCall>[];
    const channel = MethodChannel('harness/swarm_tabs');
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'playAlert') played.add(call);
      return null;
    });
    final (banners, sounds) = (screenAlertStore.value, alertSoundStore.value);
    screenAlertStore.value = true;
    alertSoundStore.value = true;
    addTearDown(() {
      messenger.setMockMethodCallHandler(channel, null);
      screenAlertStore.value = banners;
      alertSoundStore.value = sounds;
    });
    final app = _app();
    for (final background in [
      null,
      {'count': 1},
      {'count': 2, 'waits': true},
      null,
    ]) {
      await _frame(app, 'a0', background: background);
      await tester.pump();
    }
    expect(played, isEmpty);
    expect(app.agentAlerts.alerts, isEmpty);
    expect(app.agentUnread.newestFirst, isEmpty);

    // The same agent asking something is heard, so silence above was silence.
    await app.handleMachineEventForTest('m', {
      'type': 'commander_question',
      'agentId': 'a0',
      'payload': {
        'requestId': 'd_x',
        'questions': <dynamic>[],
        'dialog': 'account',
        'notification': {'id': 'd_x', 'kind': 'needsYou'},
      },
    });
    await tester.pump();
    expect(played, hasLength(1));
    expect(app.agentAlerts.alerts, hasLength(1));
    await _end(tester, app);
  });
}
