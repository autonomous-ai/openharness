/// Each agent in a list shows its engine's mark (#6164): in Find, at the left of each agent's row and
/// of each conversation Harness didn't start, about 18 points, both lines to the right of it; on the
/// Harnesses page in place of `>_ Claude`. Commands, computers and "Show all tabs" get none. An agent
/// made from a Store harness shows that harness's mark, a stopped one is dimmed with its row, and a
/// screen reader hears the engine's name.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agents_list_page.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/phone_search_controller.dart';
import 'package:harness_mobile/phone/phone_search_results.dart';
import 'package:harness_mobile/phone/phone_search_row.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/widgets/engine_identity.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';

const _long =
    'a harness with a name far too long for any phone to show on one line';

Agent _agent(
  String name, {
  String engine = 'claude',
  String? engineDisplayName,
  String? dsh,
  String? dshName,
  bool stopped = false,
  int minutesAgo = 1,
}) => Agent(
  id: name,
  name: name,
  engine: engine,
  engineDisplayName: engineDisplayName,
  dsh: dsh,
  dshName: dshName,
  status: stopped ? 'stopped' : 'active',
  project: const AgentProject(name: 'site', cwd: '/srv/site'),
  updatedAt: DateTime.now().subtract(Duration(minutes: minutesAgo)),
  // Stopped before its engine saved a conversation: nothing to resume, so its row is dimmed.
  terminalAvailable: !stopped,
);

/// Three engines and more: one with no mark of its own, one made from a Store harness, a stopped one.
List<Agent> _agents() => [
  _agent('alpha', minutesAgo: 1),
  _agent('bravo', engine: 'codex', minutesAgo: 2),
  _agent('charlie', engine: 'opencode', minutesAgo: 3),
  _agent(
    'delta',
    engine: 'gemini',
    engineDisplayName: 'Gemini CLI',
    minutesAgo: 4,
  ),
  _agent('echo', dsh: 'autonomous/kicad', dshName: 'KiCad', minutesAgo: 5),
  _agent('foxtrot', engine: 'codex', stopped: true, minutesAgo: 6),
];

/// A computer whose session index found "dial" in a Claude Code conversation Harness didn't start.
class _Conn extends WsConn {
  _Conn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'box',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type != 'session_search') return {};
    return {
      'hits': [
        if ((payload['query'] as String).startsWith('dial'))
          {
            'agentId': '',
            'sessionId': 'c0ffee',
            'engine': 'claude',
            'field': 'ask',
            'snippet': 'make the \u0002dial\u0003 scroll smoothly',
            'together': true,
            'score': 1,
            'external': {
              'cwd': '/home/u/code/dial',
              'title': 'Fix the dial',
              'origin': 'terminal',
              'open': false,
            },
          },
      ],
    };
  }
}

AppNotifier _app(List<Agent> agents) {
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
    connectionForTest: (_) => _Conn(),
  );
  final box =
      MachineState(
          const Machine(
            machineId: 'box',
            authMode: MachineAuthMode.remote,
            name: 'box',
          ),
        )
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..agents = agents;
  app.machines = [box.machine];
  app.machineStates['box'] = box;
  return app;
}

/// [child] in an app, its text at [scale] (the phone's largest is about 3.1).
Widget _host(Widget child, {double scale = 1}) => MaterialApp(
  builder: (context, app) => MediaQuery(
    data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale)),
    child: app!,
  ),
  home: Scaffold(body: child),
);

Widget _find(AppNotifier app, {double scale = 1}) => _host(
  TerminalSearchOverlay(
    notifier: app,
    animation: const AlwaysStoppedAnimation(1),
    onClose: () {},
  ),
  scale: scale,
);

Finder _title(String name) => find.text(name, findRichText: true);

/// The Find row named [name].
Finder _findRow(String name) =>
    find.ancestor(of: _title(name), matching: find.byType(FindRow)).first;

/// The Harnesses page's row named [name].
Finder _harnessRow(String name) => find
    .ancestor(of: _title(name), matching: find.byType(PhoneSearchRow))
    .first;

/// The mark in [row], if it has one.
Finder _markIn(Finder row) =>
    find.descendant(of: row, matching: find.byType(EngineMark));

/// What a screen reader says of the row named [name].
String _said(WidgetTester tester, String name) =>
    tester.getSemantics(_title(name)).label;

/// How many times [words] is in [text].
int _times(String text, String words) => words.allMatches(text).length;

/// The row's line under its name: the line of text below the title.
Rect _lineTwo(WidgetTester tester, Finder row, String name) {
  final top = tester.getRect(_title(name));
  return tester
      .widgetList<RichText>(
        find.descendant(of: row, matching: find.byType(RichText)),
      )
      .map((each) => tester.getRect(find.byWidget(each)))
      .firstWhere((rect) => rect.top >= top.bottom);
}

/// The page taken down, its clocks run out, so no timer outlives the test.
Future<void> _away(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 30));
}

void main() {
  group('Find', () {
    testWidgets(
      'each agent row has its engine mark, 18 points at the left, both lines right of it',
      (tester) async {
        tester.view.physicalSize = const Size(1200, 2400);
        addTearDown(tester.view.reset);
        final app = _app(_agents());
        addTearDown(app.dispose);
        await tester.pumpWidget(_find(app));
        await tester.pump();

        final marks = <String, String?>{
          for (final name in [
            'alpha',
            'bravo',
            'charlie',
            'delta',
            'echo',
            'foxtrot',
          ])
            name: tester.widget<EngineMark>(_markIn(_findRow(name))).engine,
        };
        expect(marks, {
          'alpha': 'claude',
          'bravo': 'codex',
          'charlie': 'opencode',
          'delta': 'gemini',
          // Made from a Store harness: that harness's mark, as on the Desktop.
          'echo': 'autonomous/kicad',
          'foxtrot': 'codex',
        });

        for (final name in ['alpha', 'bravo', 'delta', 'echo']) {
          final row = _findRow(name);
          final mark = tester.getRect(_markIn(row));
          expect(mark.size, const Size.square(18), reason: name);
          // At the left of the row, where the words started before.
          expect(mark.left, tester.getRect(row).left + 12, reason: name);
          final title = tester.getRect(_title(name));
          final line = _lineTwo(tester, row, name);
          // Both lines start to the right of it, at one place.
          expect(title.left, greaterThan(mark.right), reason: name);
          expect(line.left, title.left, reason: name);
          // Centred on the two lines.
          expect(
            mark.center.dy,
            moreOrLessEquals((title.top + line.bottom) / 2, epsilon: 1),
            reason: name,
          );
        }
      },
    );

    testWidgets(
      'an engine with no mark of its own, or a Store harness, draws its initial',
      (tester) async {
        tester.view.physicalSize = const Size(1200, 2400);
        addTearDown(tester.view.reset);
        final app = _app(_agents());
        addTearDown(app.dispose);
        await tester.pumpWidget(_find(app));
        await tester.pump();

        Finder initialIn(String name, String id, String letter) =>
            find.descendant(
              of: find.descendant(
                of: _findRow(name),
                matching: find.byKey(ValueKey('engine-fallback-$id')),
              ),
              matching: find.text(letter),
            );
        expect(initialIn('delta', 'gemini', 'G'), findsOneWidget);
        expect(initialIn('echo', 'autonomous/kicad', 'K'), findsOneWidget);
      },
    );

    testWidgets('a stopped one is dimmed with its row', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      addTearDown(tester.view.reset);
      final app = _app(_agents());
      addTearDown(app.dispose);
      await tester.pumpWidget(_find(app));
      await tester.pump();

      expect(tester.widget<FindRow>(_findRow('foxtrot')).enabled, isFalse);
      expect(
        tester.widget<EngineMark>(_markIn(_findRow('foxtrot'))).enabled,
        isFalse,
      );
      expect(
        tester.widget<EngineMark>(_markIn(_findRow('bravo'))).enabled,
        isTrue,
      );
    });

    testWidgets(
      'a conversation Harness did not start has the mark in place of the engine at the end of its line',
      (tester) async {
        final app = _app([_agent('alpha')]);
        addTearDown(app.dispose);
        final search = PhoneSearchController(notifier: app, modes: false);
        addTearDown(search.dispose);
        await tester.pumpWidget(
          _host(PhoneSearchResults(notifier: app, controller: search)),
        );
        await tester.pump();
        search.setQuery('dial');
        await tester.pump(const Duration(milliseconds: 300));
        await tester.pump();

        final row = _findRow('Fix the dial');
        expect(tester.widget<EngineMark>(_markIn(row)).engine, 'claude');
        expect(tester.getSize(_markIn(row)), const Size.square(18));
        // The engine is no longer written at the end of its line.
        expect(
          find.descendant(
            of: row,
            matching: find.textContaining('Claude Code', findRichText: true),
          ),
          findsNothing,
        );
        // A screen reader hears it, once.
        expect(_times(_said(tester, 'Fix the dial'), 'Claude Code'), 1);

        await _away(tester);
      },
    );

    testWidgets('commands and computers get no mark', (tester) async {
      final app = _app(_agents());
      addTearDown(app.dispose);
      await tester.pumpWidget(_find(app));
      await tester.pump();

      await tester.enterText(find.byType(TextField), '> all harnesses');
      await tester.pump();
      expect(_title('All harnesses'), findsOneWidget);
      expect(_markIn(_findRow('All harnesses')), findsNothing);

      await tester.enterText(find.byType(TextField), '@');
      await tester.pump();
      expect(_title('box'), findsOneWidget);
      expect(_markIn(_findRow('box')), findsNothing);
    });

    testWidgets('"Show all tabs" gets no mark', (tester) async {
      final app = await deskApp(
        PagerConn(),
        opensTerminals: false,
        tabs: [deskTab('t1', 'Empty', [])],
      );
      addTearDown(app.dispose);
      app.selectDeskTab('t1');
      await tester.pumpWidget(_find(app));
      await tester.pump();

      expect(_title('Show all tabs'), findsWidgets);
      expect(_markIn(_findRow('Show all tabs')), findsNothing);
      await _away(tester);
    });

    testWidgets('a long name and large text cut nothing of the mark', (
      tester,
    ) async {
      // A small phone, at the largest text.
      tester.view.physicalSize = const Size(320 * 3, 2400 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final app = _app([_agent(_long), _agent('bravo', engine: 'codex')]);
      addTearDown(app.dispose);
      await tester.pumpWidget(_find(app, scale: 3.1));
      await tester.pump();

      for (final name in [_long, 'bravo']) {
        final row = tester.getRect(_findRow(name));
        final mark = tester.getRect(_markIn(_findRow(name)));
        expect(mark.size, const Size.square(18), reason: name);
        expect(mark.left, greaterThanOrEqualTo(row.left), reason: name);
        expect(mark.top, greaterThanOrEqualTo(row.top), reason: name);
        expect(mark.bottom, lessThanOrEqualTo(row.bottom), reason: name);
        // The name gives way, not the mark.
        expect(tester.getRect(_title(name)).left, greaterThan(mark.right));
      }
      expect(tester.takeException(), isNull);
    });

    testWidgets('a screen reader hears the engine name, once', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      addTearDown(tester.view.reset);
      final handle = tester.ensureSemantics();
      final app = _app(_agents());
      addTearDown(app.dispose);
      await tester.pumpWidget(_find(app));
      await tester.pump();

      expect(_times(_said(tester, 'alpha'), 'Claude'), 1);
      expect(_times(_said(tester, 'bravo'), 'Codex'), 1);
      expect(_times(_said(tester, 'charlie'), 'OpenCode'), 1);
      expect(_times(_said(tester, 'delta'), 'Gemini CLI'), 1);
      // A Store harness's name, not its engine's, and never its initial alone.
      expect(_times(_said(tester, 'echo'), 'KiCad'), 1);
      expect(_said(tester, 'echo'), isNot(contains('Claude')));
      expect(_said(tester, 'echo').split('\n'), isNot(contains('K')));
      expect(_said(tester, 'delta').split('\n'), isNot(contains('G')));
      handle.dispose();
    });
  });

  group('the Harnesses page', () {
    testWidgets('the mark stands in place of ">_ Claude"', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      addTearDown(tester.view.reset);
      final app = _app(_agents());
      addTearDown(app.dispose);
      await tester.pumpWidget(_host(AgentsListPage(notifier: app)));
      await tester.pump();

      expect(find.text('>_'), findsNothing);
      final marks = <String, String?>{
        for (final name in [
          'alpha',
          'bravo',
          'charlie',
          'delta',
          'echo',
          'foxtrot',
        ])
          name: tester.widget<EngineMark>(_markIn(_harnessRow(name))).engine,
      };
      expect(marks, {
        'alpha': 'claude',
        'bravo': 'codex',
        'charlie': 'opencode',
        'delta': 'gemini',
        'echo': 'autonomous/kicad',
        'foxtrot': 'codex',
      });
      for (final name in ['alpha', 'bravo', 'echo']) {
        final row = _harnessRow(name);
        // The engine is no longer written on the line under its name.
        for (final words in ['Claude', 'Codex']) {
          expect(
            find.descendant(of: row, matching: find.text(words)),
            findsNothing,
            reason: name,
          );
        }
        final mark = tester.getRect(_markIn(row));
        expect(mark.size, const Size.square(18), reason: name);
        final title = tester.getRect(_title(name));
        expect(title.left, greaterThan(mark.right), reason: name);
        // The line under the name starts where the name does.
        expect(
          tester
              .getRect(find.descendant(of: row, matching: find.text('box')))
              .left,
          greaterThan(mark.right),
          reason: name,
        );
      }
      expect(
        find.descendant(
          of: _harnessRow('delta'),
          matching: find.byKey(const ValueKey('engine-fallback-gemini')),
        ),
        findsOneWidget,
      );
      // A stopped one is dimmed with its row, the mark inside the row's own dimming.
      double dimOf(String name) => tester
          .widgetList<Opacity>(
            find.ancestor(
              of: _markIn(_harnessRow(name)),
              matching: find.byType(Opacity),
            ),
          )
          .fold(1.0, (dim, each) => dim * each.opacity);
      expect(dimOf('foxtrot'), lessThan(1));
      expect(dimOf('bravo'), 1);
      await _away(tester);
    });

    testWidgets('a long name and large text cut nothing of the mark', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(320 * 3, 2400 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final app = _app([_agent(_long), _agent('bravo', engine: 'codex')]);
      addTearDown(app.dispose);
      await tester.pumpWidget(_host(AgentsListPage(notifier: app), scale: 3.1));
      await tester.pump();

      for (final name in [_long, 'bravo']) {
        final row = tester.getRect(_harnessRow(name));
        final mark = tester.getRect(_markIn(_harnessRow(name)));
        expect(mark.size, const Size.square(18), reason: name);
        expect(mark.left, greaterThanOrEqualTo(row.left), reason: name);
        expect(mark.top, greaterThanOrEqualTo(row.top), reason: name);
        expect(mark.bottom, lessThanOrEqualTo(row.bottom), reason: name);
        expect(tester.getRect(_title(name)).left, greaterThan(mark.right));
      }
      expect(tester.takeException(), isNull);
      await _away(tester);
    });

    testWidgets('a screen reader hears the engine name, once', (tester) async {
      tester.view.physicalSize = const Size(1200, 2400);
      addTearDown(tester.view.reset);
      final handle = tester.ensureSemantics();
      final app = _app(_agents());
      addTearDown(app.dispose);
      await tester.pumpWidget(_host(AgentsListPage(notifier: app)));
      await tester.pump();

      expect(_times(_said(tester, 'alpha'), 'Claude'), 1);
      expect(_times(_said(tester, 'bravo'), 'Codex'), 1);
      expect(_times(_said(tester, 'delta'), 'Gemini CLI'), 1);
      expect(_times(_said(tester, 'echo'), 'KiCad'), 1);
      expect(_said(tester, 'echo'), isNot(contains('Claude')));
      // Where it works is still said, after the engine.
      expect(_said(tester, 'alpha'), contains('Machine: box'));
      await _away(tester);
      handle.dispose();
    });
  });
}
