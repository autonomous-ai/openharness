/// What Now costs, said under it (#6398): on the line of a switch that waits, and in Move all.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_lines.dart';
import 'package:harness/accounts/accounts_models.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/settings/sections/accounts/account_menu.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/terminal/terminal_text.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/widgets/pane_note.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/real_fonts.dart';

/// A computer with System default and Work, whose agents switch.
class _Computer extends WsConn {
  _Computer(String id)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// Whether its agents switch: an older Harness's Codex agents don't (#5982).
  bool switches = true;
  String engine = 'claude', name = 'Work';

  /// The switches it was asked for.
  final switched = <Map<String, dynamic>>[];

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => switch (type) {
    'accounts_switch' => () {
      switched.add(payload);
      return const {'ok': true};
    }(),
    'accounts_choices' => {
      'choices': [
        {
          'agentId': 'a1',
          'state': _waiting,
          'from': 'System default',
          'to': name,
          'codex': false,
        },
      ],
    },
    _ when type.startsWith('accounts_') => {
      'engines': [
        {
          'engine': engine,
          if (switches) 'switchesAgents': true,
          'accounts': [
            {'id': 'default', 'key': 'd', 'name': 'Ada', 'state': 'in'},
            {'id': 'work', 'key': 'w', 'name': name, 'state': 'in'},
          ],
        },
      ],
    },
    _ => const {},
  };
}

const _waiting = {
  'show': 'waiting',
  'from': 'default',
  'to': 'work',
  'commands': 2,
};

/// As long as an account's name can be.
const _long =
    'The work account that the whole design team shares, 2 of 3 there';

/// The common size; and twice and the most that Windows makes an app's text.
const _scales = [1.0, 2.0, 2.25];

Widget _app(Widget home, {double scale = 1}) => MaterialApp(
  key: UniqueKey(),
  debugShowCheckedModeBanner: false,
  theme: grid.buildAppTheme(brightness: Brightness.dark),
  builder: (context, child) => MediaQuery.withClampedTextScaling(
    minScaleFactor: scale,
    maxScaleFactor: scale,
    child: grid.BrightnessScope(child: child!),
  ),
  home: Scaffold(body: home),
);

/// The terminal of [agentId], open.
TerminalSession _session(String agentId, {String engine = 'claude'}) {
  final session =
      TerminalSession(
          machineId: 'studio',
          agentId: agentId,
          agentName: 'Builder',
          engineId: engine,
          send: (_, _) async => true,
          sendBinary: (_) async => true,
        )
        ..status = TerminalSessionStatus.controlling
        ..streamId = 'stream-$agentId';
  return session;
}

/// A window with [computer], whose agent `a1` is in [state].
Future<AppNotifier> _window(
  WidgetTester tester,
  _Computer computer,
  Map<String, dynamic> state, {
  Size size = const Size(1200, 800),
}) async {
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
    connectionForTest: (_) => computer,
  )..hasNavigationRail = false;
  addTearDown(app.dispose);
  const machine = Machine(
    machineId: 'studio',
    name: 'Mac Studio',
    authMode: MachineAuthMode.remote,
    status: 'online',
  );
  app.machines.add(machine);
  app.machineStates['studio'] = MachineState(machine)
    ..nodeOnline = true
    ..localOnly = true
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..connectionStatus = ConnectionStatus.connected;
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await app.handleEventForTest('studio', {
    'type': 'agent_synced',
    'payload': {
      'agent': {
        'id': 'a1',
        'name': 'Builder',
        'engine': computer.engine,
        'terminal': {'available': true},
        'accountState': state,
      },
    },
  });
  return app;
}

/// The pane of an agent in [state], [width] wide, on a computer whose Work is called [name].
Future<void> _pane(
  WidgetTester tester,
  Map<String, dynamic> state, {
  required double width,
  double height = 420,
  double scale = 1,
  bool switches = true,
  String engine = 'claude',
  String name = 'Work',
}) async {
  final computer = _Computer('studio')
    ..switches = switches
    ..engine = engine
    ..name = name;
  final app = await _window(tester, computer, state);
  final session = _session('a1', engine: engine);
  addTearDown(session.dispose);
  await tester.pumpWidget(
    _app(
      Align(
        alignment: Alignment.topLeft,
        child: SizedBox(
          width: width,
          height: height,
          child: ListenableBuilder(
            listenable: app,
            builder: (context, _) =>
                // As a tab's tile draws it.
                TerminalPanel(
                  notifier: app,
                  session: session,
                  focused: true,
                  compactHeader: true,
                  viewportSize: Size(width, height),
                ),
          ),
        ),
      ),
      scale: scale,
    ),
  );
  for (var i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

EngineAccount _work(String name) => EngineAccount(
  id: 'work',
  engine: AccountEngine.claude,
  isDefault: false,
  number: 1,
  name: name,
  state: AccountState.signedIn,
);

Future<void> _moveAll(
  WidgetTester tester, {
  int count = 6,
  int working = 2,
  Size window = const Size(560, 320),
  double scale = 1,
  String name = 'Work',
}) async {
  tester.view
    ..physicalSize = window
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    _app(
      Builder(
        builder: (context) => TextButton(
          onPressed: () => askMoveAll(
            context,
            (id: 'm', name: 'Mac Studio', here: true, online: true),
            _work(name),
            count: count,
            working: working,
          ),
          child: const Text('open'),
        ),
      ),
      scale: scale,
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

Finder _button(String label) => find.ancestor(
  of: find.text(label),
  matching: find.byWidgetPredicate((widget) => widget is ButtonStyleButton),
);

/// Where some of [now] can be pressed while some of [line], what it costs, is out of sight: at every place that the
/// [Scrollable]s around the two stand at. [now], [line]: what takes the press, and each text of the line.
Future<List<String>> nowWithoutItsLine(
  WidgetTester tester, {
  required Finder now,
  required Finder line,
}) async {
  bool hits(Offset at, RenderObject target) =>
      tester.hitTestOnBinding(at).path.any((entry) => entry.target == target);
  final wrong = <String>[];
  var pressed = false;
  void look(String at) {
    final button = tester.renderObject(now), box = tester.getRect(now);
    final canPress = [
      for (var y = box.top + 1; y < box.bottom; y += 2)
        for (var x = box.left + 1; x < box.right; x += 4) Offset(x, y),
    ].any((each) => hits(each, button));
    pressed |= canPress;
    if (!canPress) return;
    for (final text in line.evaluate()) {
      final its = tester.getRect(find.byElementPredicate((e) => e == text));
      final words = tester.renderObject(
        find.descendant(
          of: find.byElementPredicate((e) => e == text),
          matching: find.byType(RichText),
        ),
      );
      final corners = its.deflate(0.5);
      if ([
        corners.topLeft,
        corners.topRight,
        corners.bottomLeft,
        corners.bottomRight,
      ].any((each) => !hits(each, words))) {
        return wrong.add('$at: ${box.top.round()} to ${its.bottom.round()}');
      }
    }
  }

  expect(line, findsWidgets);
  look('at rest');
  final around = find.ancestor(of: now, matching: find.byType(Scrollable));
  for (var i = 0; i < around.evaluate().length; i++) {
    final position = tester.state<ScrollableState>(around.at(i)).position;
    final before = position.pixels;
    for (var to = 0.0; to <= position.maxScrollExtent; to += 3) {
      position.jumpTo(to);
      await tester.pump();
      look('scrolled ${to.round()}');
    }
    position.jumpTo(before);
    await tester.pump();
  }
  // Else it could be pressed nowhere, and nothing was looked at.
  if (!pressed) wrong.add('Now can\'t be pressed');
  return wrong;
}

/// What is wrong with Now and its line, [said], as they are drawn [at]: what didn't fit, and where it can't be seen.
Future<List<String>> _unseen(
  WidgetTester tester,
  String said,
  String at,
) async {
  final error = tester.takeException();
  final unseen = await nowWithoutItsLine(
    tester,
    now: _button(kNow),
    line: find.text(said),
  );
  return [
    if (error != null) '$at: ${'$error'.split('\n').first}',
    if (unseen.isNotEmpty) '$at: ${unseen.first}',
  ];
}

/// The least a tile is (`_MinTile` in pane_grid.dart): 40 columns by 12 rows of the terminal's text under its header.
Size _least() {
  final style = terminalFontStore.value;
  final painter = TextPainter(
    text: TextSpan(
      text: 'mmmmmmmmmm',
      style: terminalTextStyle(height: style.height),
    ),
    textDirection: TextDirection.ltr,
  )..layout();
  final chrome = terminalChrome(compact: true);
  final least = Size(
    4 * painter.width + chrome.width,
    12 * painter.height.ceilToDouble() + chrome.height,
  );
  painter.dispose();
  return least;
}

void main() {
  setUpAll(loadRealFonts);

  testWidgets('a waiting switch: the line under Now', (tester) async {
    for (final width in [300.0, 640.0]) {
      await _pane(tester, _waiting, width: width);
      final now = tester.getRect(_button('Now'));
      final line = tester.getRect(find.text(nowLine()));
      final note = tester.getRect(find.byType(PaneNote));
      expect(line.top, greaterThanOrEqualTo(now.bottom));
      expect(line.left, now.left + 6);
      expect(note.contains(line.topLeft), isTrue);
      expect(note.right, greaterThanOrEqualTo(line.right));
      expect(note.bottom, greaterThanOrEqualTo(line.bottom));
      // The terminal has the rest.
      expect(note.bottom, lessThan(line.bottom + 10));
    }
  });

  // A press of it stops everything the agent runs: only where that is said (#6398).
  testWidgets('Now can be pressed only with the whole of its line in sight, in '
      'the least pane', (tester) async {
    final font = terminalFontStore.value;
    addTearDown(() => terminalFontStore.value = font);
    final wrong = <String>[];
    for (final size in [TerminalFontStore.minSize, font.fontSize]) {
      terminalFontStore.value = font.copyWith(fontSize: size);
      final least = _least();
      for (final scale in _scales) {
        for (final engine in ['claude', 'codex']) {
          await _pane(
            tester,
            {..._waiting, 'commands': 7},
            width: least.width,
            height: least.height,
            scale: scale,
            engine: engine,
            name: _long,
          );
          expect(find.textContaining(_long), findsOneWidget);
          wrong.addAll(
            await _unseen(
              tester,
              nowLine(),
              '${least.width.round()}x${least.height.round()} x$scale $engine',
            ),
          );
        }
      }
    }
    expect(wrong, isEmpty);
  });

  // Tiles that don't fit scroll, so an edge of the pane area can cut the line off under its button (#6398).
  for (final sideways in [false, true]) {
    testWidgets(
      'Now with its line cut off by the ${sideways ? 'right' : 'lower'} '
      'edge of the pane area brings it into view, and switches at the next '
      'press',
      (tester) async {
        final computer = _Computer('studio');
        final app = await _window(
          tester,
          computer,
          _waiting,
          size: const Size(560, 340),
        );
        for (final id in ['a0', 'b0', 'c0', 'a1']) {
          app.adoptSessionForTest(_session(id));
        }
        app.setPreset(4, PanePreset.cols2);
        // Sized by hand, a tile keeps its 40 columns.
        app.activeSwarm.savePaneSizes(
          '4:manual',
          PaneArrangement(PanePreset.cols2.tilesFor(4)),
        );
        await tester.pumpWidget(_app(PaneGrid(notifier: app, swarmMode: true)));
        Future<void> settle() async {
          for (var i = 0; i < 6; i++) {
            await tester.pump(const Duration(milliseconds: 50));
          }
        }

        await settle();
        final now = _button(kNow), line = find.text(nowLine());
        final area = tester.getRect(find.byType(PaneGrid));
        ScrollPosition along(Axis axis) => Scrollable.of(
          tester.element(find.byType(PaneNote)),
          axis: axis,
        ).position;
        // The whole note in view, then its edge at the middle of the line.
        await tester.ensureVisible(line);
        await settle();
        final cut = tester.getRect(line);
        sideways
            ? along(Axis.horizontal).jumpTo(
                along(Axis.horizontal).pixels + cut.center.dx - area.right,
              )
            : along(Axis.vertical).jumpTo(
                along(Axis.vertical).pixels + cut.center.dy - area.bottom,
              );
        await settle();
        bool inView(Finder of) {
          final its = tester.getRect(of);
          return area.contains(its.topLeft) &&
              area.right >= its.right &&
              area.bottom >= its.bottom;
        }

        expect((inView(now), inView(line)), (true, false));
        await tester.tap(now);
        await settle();
        expect(computer.switched, isEmpty);
        expect((inView(now), inView(line)), (true, true));
        await tester.tap(now);
        await settle();
        expect(computer.switched.single, {
          'agentId': 'a1',
          'action': 'now',
          'mayEnd': 2,
          'stopsWork': true,
        });
        await tester.pumpWidget(const SizedBox());
      },
    );
  }

  testWidgets('no line where Now is not offered', (tester) async {
    await _pane(tester, _waiting, width: 640, switches: false, engine: 'codex');
    expect(find.byType(PaneNote), findsOneWidget);
    expect(_button('Now'), findsNothing);
    expect(find.text(nowLine()), findsNothing);
    await _pane(tester, {
      ..._waiting,
      'show': 'choice',
      'stop': 'stop-1',
    }, width: 640);
    expect(find.byType(PaneNote), findsOneWidget);
    expect(find.text(nowLine()), findsNothing);
  });

  testWidgets('Move all: the line under Now, of one agent and of several', (
    tester,
  ) async {
    await _moveAll(tester);
    final now = tester.getRect(_button('Now'));
    final line = tester.getRect(find.text(nowLine(6)));
    expect(line.top, greaterThanOrEqualTo(now.bottom));
    expect(line.right, now.right);
    await _moveAll(tester, count: 1, working: 1);
    expect(find.text(nowLine()), findsOneWidget);
    // Now is not offered.
    await _moveAll(tester, working: 0);
    expect(_button('Move'), findsOneWidget);
    expect(find.text(nowLine(6)), findsNothing);
  });

  testWidgets('Move all: Now can be pressed only with the whole of its line in '
      'sight', (tester) async {
    final wrong = <String>[];
    for (final window in const [Size(560, 320), Size(800, 600)]) {
      for (final scale in _scales) {
        await _moveAll(
          tester,
          window: window,
          scale: scale,
          count: 12,
          working: 11,
          name: _long,
        );
        wrong.addAll(
          await _unseen(
            tester,
            nowLine(12),
            '${window.width.round()}x${window.height.round()} x$scale',
          ),
        );
      }
    }
    expect(wrong, isEmpty);
  });
}
