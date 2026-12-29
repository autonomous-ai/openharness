// A harness's viewer tile: opened to the left of its agent's terminal when the
// agent's frame names a viewer, navigated when that URL changes, left closed
// once the person closes it, and taken down with the agent.

import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:harness/settings/settings_screen.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/widgets/new_harness_form.dart';

import 'keymap_host_test.dart' show key, MemoryKeymap;
import 'keymap_runtime_test.dart' as configured;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/open_in_browser.dart';
import 'package:harness/core/runtime_platform.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_monitor_controller.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/widgets/agent_drag.dart';
import 'package:harness/widgets/web_pane_panel.dart';
import 'package:harness/widgets/native_webview_host.dart';
import 'package:harness/widgets/pane_menu.dart';
import 'package:harness/widgets/transient_menus.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'support/fake_webview.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

Map<String, dynamic> _frame(
  String id, {
  bool terminalAvailable = true,
  String? viewerUrl,
  String? viewerError,
  String? viewerName,
  Map<String, dynamic>? verdict,
  Object? background,
  String dsh = 'autonomous/autonomous-circuit',
}) => {
  'id': id,
  'name': 'Agent $id',
  'engine': 'claude',
  'dsh': dsh,
  'dshName': 'Autonomous Circuit',
  'viewerUrl': ?viewerUrl,
  'viewerError': ?viewerError,
  'viewerName': ?viewerName,
  'verdict': ?verdict,
  'background': ?background,
  'terminal': {
    'available': terminalAvailable,
    if (terminalAvailable)
      'runtimes': [
        {'backend': 'tmux', 'paneId': '%1'},
      ],
  },
};

Future<void> _synced(
  AppNotifier app,
  String id, {
  bool terminalAvailable = true,
  String? viewerUrl,
  String? viewerError,
  String? viewerName,
  Map<String, dynamic>? verdict,
  Object? background,
  String? dsh,
}) => app.handleEventForTest('m', {
  'type': 'agent_synced',
  'payload': {
    'agent': _frame(
      id,
      terminalAvailable: terminalAvailable,
      viewerUrl: viewerUrl,
      viewerError: viewerError,
      viewerName: viewerName,
      verdict: verdict,
      background: background,
      dsh: dsh ?? 'autonomous/autonomous-circuit',
    ),
  },
});

/// What the app logged, by category.
class _RecordedLog implements AppLog {
  final lines = <(String, String)>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add((category, message));
}

List<TerminalPane> _viewers(AppNotifier app) =>
    app.panes.where((pane) => pane.isWeb).toList();

void main() {
  test('a transient terminal-unavailable sync retains the terminal pane until deletion', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final pane = app.adoptSessionForTest(
      terminal('a0', <TerminalBinaryFrame>[]),
    );

    await _synced(app, 'a0', terminalAvailable: false);

    expect(app.panes, [pane]);
    expect(
      app
          .stateOf('m')!
          .agents
          .firstWhere((agent) => agent.id == 'a0')
          .terminalAvailable,
      isFalse,
    );

    await _synced(app, 'a0');
    expect(app.panes, [pane]);
    expect(
      app
          .stateOf('m')!
          .agents
          .firstWhere((agent) => agent.id == 'a0')
          .terminalAvailable,
      isTrue,
    );

    await app.handleEventForTest('m', {
      'type': 'agent_deleted',
      'agentId': 'a0',
      'payload': {'agentId': 'a0'},
    });
    expect(app.panes, isEmpty);
  });

  testWidgets(
    'remote viewer update guidance can be dismissed and recovers to a forwarded URL',
    (tester) async {
      final app = createApp();
      addTearDown(app.dispose);
      app.stateOf('m')!.nodeOnline = true;
      app.adoptSessionForTest(terminal('a0', <TerminalBinaryFrame>[]));
      await mount(tester, app);
      const error = 'Update Harness on the remote machine to show its viewer.';
      await _synced(app, 'a0', viewerError: error);
      await tester.pump();
      expect(find.text(error), findsOneWidget);
      expect(_viewers(app).single.url, isNull);
      await app.closePane(_viewers(app).single.id);
      await _synced(app, 'a0', viewerError: error);
      expect(_viewers(app), isEmpty);
      await app.toggleViewerPane('m', 'a0');
      expect(_viewers(app).single.viewerError, error);
      await _synced(
        app,
        'a0',
        viewerUrl: 'http://127.0.0.1:4180/__harness_viewer/token?path=%2F',
      );
      await tester.pump();
      expect(find.text(error), findsNothing);
      expect(_viewers(app).single.viewerError, isNull);
      await tester.pump(const Duration(milliseconds: 300));
      expect(tester.takeException(), isNull);
    },
  );

  test('a viewer opens to the left of its agent and follows the URL', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final input = <TerminalBinaryFrame>[];
    final first = app.adoptSessionForTest(terminal('a0', input));
    final second = app.adoptSessionForTest(terminal('a1', input));
    app.focusPane(first.id);

    // A frame with no viewer opens nothing.
    await _synced(app, 'a0');
    expect(_viewers(app), isEmpty);

    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    final viewer = _viewers(app).single;
    expect(viewer.ownerAgentId, 'a0');
    expect(viewer.agentId, isNull, reason: 'a viewer is not the agent\'s tile');
    expect(viewer.url, 'http://127.0.0.1:4179/');
    expect(app.panes.map((p) => p.id), [viewer.id, first.id, second.id]);
    expect(app.focusedPaneId, first.id, reason: 'never steals focus');
    expect(
      app.activeSwarm.paneSizes['2:manual'],
      isNull,
      reason: 'three tiles: the grid decides, not the harness split',
    );

    // The same URL again is nothing new; a different one navigates in place.
    var updates = 0;
    app.addListener(() => updates++);
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(_viewers(app).single.id, viewer.id);
    expect(
      updates,
      0,
      reason: 'an unchanged viewer must not repaint the workspace',
    );
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/?file=a.step');
    expect(_viewers(app).single.id, viewer.id);
    expect(_viewers(app).single.url, 'http://127.0.0.1:4179/?file=a.step');
    expect(app.panes.length, 3);

    // A frame that drops the viewer takes the tile down.
    await _synced(app, 'a0');
    expect(_viewers(app), isEmpty);
    expect(app.panes.map((p) => p.id), [first.id, second.id]);
  });

  test('alone with its terminal, the viewer takes 70 percent', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final input = <TerminalBinaryFrame>[];
    final terminalPane = app.adoptSessionForTest(terminal('a0', input));
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    final viewer = _viewers(app).single;
    expect(app.panes.map((p) => p.id), [viewer.id, terminalPane.id]);
    final split = app.activeSwarm.paneSizes['2:manual'];
    expect(split, isNotNull);
    expect(split!.tiles.map((t) => t.left), [0, .7]);
    expect(split.tiles.map((t) => t.right), [.7, 1]);
    expect(split.tiles.map((t) => t.height), [1, 1]);
    // The viewer going away takes the pair's layout with it, the way any
    // removal does; a new viewer starts the split afresh.
    await _synced(app, 'a0');
    expect(app.activeSwarm.paneSizes['2:manual'], isNull);
    expect(app.panes.map((p) => p.id), [terminalPane.id]);
  });

  test('a pair the user sized by hand keeps its sizes', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final input = <TerminalBinaryFrame>[];
    app.adoptSessionForTest(terminal('a0', input));
    final theirs = PaneArrangement(const [
      Rect.fromLTRB(0, 0, 0.5, 1),
      Rect.fromLTRB(0.5, 0, 1, 1),
    ]);
    app.activeSwarm.savePaneSizes('2:manual', theirs);
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(_viewers(app), hasLength(1));
    expect(app.activeSwarm.paneSizes['2:manual'], same(theirs));
  });

  test(
    'the viewer is beside the terminal in every tab that shows it',
    () async {
      final app = createApp();
      addTearDown(app.dispose);
      final input = <TerminalBinaryFrame>[];
      final first = app.adoptSessionForTest(terminal('a0', input));
      final one = app.activeSwarm;
      app.newSwarm(name: 'Second');
      final second = app.adoptSessionForTest(terminal('a0', input));
      final two = app.activeSwarm;
      await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
      expect(app.allPanes.where((p) => p.isWeb), hasLength(2));
      expect(one.panes.map((p) => p.isWeb), [true, false]);
      expect(two.panes.map((p) => p.isWeb), [true, false]);
      expect(one.panes.last, same(first));
      expect(two.panes.last, same(second));
      // A tab that loses the terminal loses the viewer on the next frame; the
      // other tab keeps its pair.
      two.remove(second);
      await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
      expect(two.panes, isEmpty);
      expect(one.panes.map((p) => p.isWeb), [true, false]);
    },
  );

  test('closing the terminal by hand takes its viewer with it', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final input = <TerminalBinaryFrame>[];
    final terminalPane = app.adoptSessionForTest(terminal('a0', input));
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(_viewers(app), hasLength(1));
    await app.closePane(terminalPane.id);
    expect(app.panes, isEmpty);
    // Not a dismissal: the next open of the agent brings the viewer back.
    app.adoptSessionForTest(terminal('a0', input));
    var updates = 0;
    app.addListener(() => updates++);
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(_viewers(app), hasLength(1));
    expect(
      updates,
      greaterThan(0),
      reason: 'restoring a viewer is a visible change',
    );
  });

  test('the header control hides the viewer and brings it back', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final input = <TerminalBinaryFrame>[];
    app.adoptSessionForTest(terminal('a0', input));
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(app.viewerPaneShown('m', 'a0'), isTrue);
    await app.toggleViewerPane('m', 'a0');
    expect(app.viewerPaneShown('m', 'a0'), isFalse);
    // Hidden is a dismissal: the same page does not creep back on a frame.
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(app.viewerPaneShown('m', 'a0'), isFalse);
    await app.toggleViewerPane('m', 'a0');
    expect(app.viewerPaneShown('m', 'a0'), isTrue);
    expect(app.panes.map((p) => p.isWeb), [true, false]);
  });

  test('a viewer closed by hand stays closed until the URL changes', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final input = <TerminalBinaryFrame>[];
    app.adoptSessionForTest(terminal('a0', input));
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    final viewer = _viewers(app).single;
    await app.closePane(viewer.id);
    expect(_viewers(app), isEmpty);
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(_viewers(app), isEmpty, reason: 'the same page does not pop back');
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4180/');
    expect(_viewers(app).single.url, 'http://127.0.0.1:4180/');
  });

  test('a viewer is never persisted, and goes with its agent', () async {
    final app = createApp();
    addTearDown(app.dispose);
    final input = <TerminalBinaryFrame>[];
    app.adoptSessionForTest(terminal('a0', input));
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(_viewers(app), hasLength(1));
    final saved = app.activeSwarm.toJson();
    expect((saved['panes'] as List).length, 1);
    expect(saved.toString(), isNot(contains('4179')));

    await app.handleEventForTest('m', {
      'type': 'agent_deleted',
      'agentId': 'a0',
      'payload': {'agentId': 'a0'},
    });
    expect(app.panes, isEmpty);
  });

  test('a viewer waits for a terminal tile to hang beside', () async {
    final app = createApp();
    addTearDown(app.dispose);
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    expect(app.panes, isEmpty, reason: 'no terminal on any desk');
    await app.addAgentToSwarm('m', 'a0');
    expect(app.panes.map((p) => p.isWeb), [true, false]);
  });

  testWidgets(
    'the Flutter fallback remains behind dialogs and after dismissal',
    (tester) async {
      final app = createApp();
      addTearDown(app.dispose);
      app.stateOf('m')!.nodeOnline = true;
      app.adoptSessionForTest(terminal('a0', <TerminalBinaryFrame>[]));
      await mount(tester, app);
      await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
      await tester.pump();
      final context = tester.element(find.byType(WebPanePanel));
      final placeholder = find.byKey(const ValueKey('web-pane-placeholder'));
      expect(placeholder, findsOneWidget);
      final dialog = showDialog<void>(
        context: context,
        builder: (_) => const AlertDialog(title: Text('Close tab?')),
      );
      await tester.pumpAndSettle();
      expect(find.text('Close tab?'), findsOneWidget);
      // Flutter notices composite beneath routes normally; only the native
      // WebViewWidget needs detaching (covered by the webview route test).
      expect(placeholder, findsOneWidget);
      Navigator.of(tester.element(find.text('Close tab?'))).pop();
      await dialog;
      await tester.pumpAndSettle();
      expect(placeholder, findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('the tile renders a header and, under test, the URL in words', (
    tester,
  ) async {
    final app = createApp();
    addTearDown(app.dispose);
    app.stateOf('m')!.nodeOnline = true;
    final input = <TerminalBinaryFrame>[];
    app.adoptSessionForTest(terminal('a0', input));
    await mount(tester, app);
    await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
    await tester.pump();
    expect(WebPanePanel.webviewAvailable, isFalse);
    expect(find.byType(WebPanePanel), findsOneWidget);
    if (RuntimePlatform.isLinux) {
      // The native GTK overlay hides itself under any rounded ancestor clip.
      expect(
        find.ancestor(
          of: find.byType(WebPanePanel),
          matching: find.byType(ClipRRect),
        ),
        findsNothing,
      );
      expect(
        find.ancestor(
          of: find.byType(WebPanePanel),
          matching: find.byType(ClipRect),
        ),
        findsWidgets,
      );
    }

    expect(find.byKey(const ValueKey('web-pane-placeholder')), findsOneWidget);
    expect(find.textContaining('http://127.0.0.1:4179/'), findsOneWidget);
    // With no embedded webview the page opens in the browser instead
    // (openharness#108 — a Linux desktop, or WSLg, has none today).
    final opened = <Uri>[];
    final previousOpener = browserOpener;
    browserOpener = (url) async {
      opened.add(url);
      return true;
    };
    addTearDown(() => browserOpener = previousOpener);
    await tester.tap(find.byKey(const ValueKey('web-pane-open-in-browser')));
    await tester.pump();
    expect(opened, [Uri.parse('http://127.0.0.1:4179/')]);
    // Its own close control, and no way to end an agent from it.
    final closeViewer = find.byTooltip(RegExp(r'^Close viewer(?: · .+)?$'));
    expect(closeViewer, findsOneWidget);
    // Stop remains a command, not a pane-header control. Viewer visibility
    // is also available through View and command search.
    expect(find.byTooltip('Stop Harness'), findsNothing);
    expect(
      find.descendant(
        of: find.byType(WebPanePanel),
        matching: find.byTooltip('Stop Harness'),
      ),
      findsNothing,
    );
    expect(find.byKey(const ValueKey('pane-status')), findsNothing);
    await _synced(
      app,
      'a0',
      viewerUrl: 'http://127.0.0.1:4179/',
      verdict: {
        'ready': false,
        'warnings': 1,
        'phases': [
          {'name': 'Build', 'state': 'done'},
          {'name': 'Checks', 'state': 'active'},
        ],
      },
    );
    await tester.pump();
    // One status in the viewer's title, and nothing on the terminal's: the
    // phase under way here, since the deck is neither ready nor failing.
    final viewerHeader = find.ancestor(
      of: closeViewer,
      matching: find.byType(WebPanePanel),
    );
    expect(
      find.descendant(
        of: viewerHeader,
        matching: find.byKey(const ValueKey('pane-status')),
      ),
      findsOneWidget,
    );
    expect(find.byKey(const ValueKey('pane-status')), findsOneWidget);
    expect(find.text('Checks'), findsOneWidget);
    expect(find.text('Build'), findsNothing);
    expect(find.text('1 warning'), findsNothing, reason: 'the phase wins');
    expect(find.textContaining('·  Viewer'), findsNothing);
    await tester.tap(closeViewer);
    await tester.pumpAndSettle();
    expect(_viewers(app), isEmpty);
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'the viewer is called what it is, not the harness again — the harness name moves to the tooltip',
    (tester) async {
      final app = createApp();
      addTearDown(app.dispose);
      app.stateOf('m')!.nodeOnline = true;
      final input = <TerminalBinaryFrame>[];
      app.adoptSessionForTest(terminal('a0', input));
      await mount(tester, app);
      await _synced(
        app,
        'a0',
        viewerUrl: 'http://127.0.0.1:4179/',
        viewerName: '3D Viewer',
      );
      await tester.pump();
      final header = find.byType(WebPanePanel);
      expect(
        find.descendant(of: header, matching: find.text('3D Viewer')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: header, matching: find.text('Agent a0')),
        findsNothing,
      );
      expect(
        find.descendant(
          of: header,
          matching: find.byTooltip('Agent a0\nhttp://127.0.0.1:4179/'),
        ),
        findsOneWidget,
      );
      // A daemon that predates viewerName: the harness's name and Viewer.
      await _synced(app, 'a0', viewerUrl: 'http://127.0.0.1:4179/');
      await tester.pump();
      expect(
        find.descendant(
          of: header,
          matching: find.text('Autonomous Circuit Viewer'),
        ),
        findsOneWidget,
      );
      // Let the terminal's batched resize run out.
      await tester.pump(const Duration(milliseconds: 300));
    },
  );

  testWidgets(
    'a working agent\'s viewer says Working, keeps the last check for its tooltip, and goes back when the turn ends',
    (tester) async {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      final input = <TerminalBinaryFrame>[];
      app.adoptSessionForTest(terminal('a0', input));
      await mount(tester, app);
      await _synced(
        app,
        'a0',
        viewerUrl: 'http://127.0.0.1:4179/',
        verdict: {'ready': true, 'summary': 'deck.pdf · 5 slides'},
      );
      await tester.pump();
      final status = find.byKey(const ValueKey('pane-status'));
      expect(
        find.descendant(of: status, matching: find.text('Ready')),
        findsOneWidget,
      );

      Future<void> turn(String type) => app.handleEventForTest('m', {
        'type': type,
        'agentId': 'a0',
        'payload': {'agentId': 'a0'},
      });
      await turn('turn_started');
      await tester.pump();
      expect(
        find.descendant(of: status, matching: find.text('Working')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: status, matching: find.text('Ready')),
        findsNothing,
      );
      expect(
        find.byWidgetPredicate(
          (widget) =>
              widget is Tooltip &&
              widget.message ==
                  'The agent is working · last check: deck.pdf · 5 slides',
        ),
        findsOneWidget,
      );

      // It asks something in the middle of the turn, which stays open (#6127).
      await app.handleEventForTest('m', {
        'type': 'commander_question',
        'agentId': 'a0',
        'payload': {
          'requestId': 'd_x',
          'questions': <dynamic>[],
          'dialog': 'account',
        },
      });
      await tester.pump();
      expect(app.stateOf('m')!.blockedAgents, contains('a0'));
      expect(
        find.descendant(of: status, matching: find.text('Working')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: status, matching: find.text('Ready')),
        findsNothing,
      );
      await app.handleEventForTest('m', {
        'type': 'commander_question_close',
        'agentId': 'a0',
        'payload': {'requestId': 'd_x'},
      });
      await tester.pump();

      // Its engine holds the turn open only to wait for its commands (#6127),
      // then it works again, a command beside it.
      for (final (background, label) in [
        ({'count': 1, 'waits': true}, 'Ready'),
        ({'count': 1}, 'Working'),
      ]) {
        await _synced(
          app,
          'a0',
          viewerUrl: 'http://127.0.0.1:4179/',
          verdict: {'ready': true, 'summary': 'deck.pdf · 5 slides'},
          background: background,
        );
        await tester.pump();
        expect(
          find.descendant(of: status, matching: find.text(label)),
          findsOneWidget,
          reason: '$background',
        );
      }

      await turn('turn_ended');
      await tester.pump();
      expect(
        find.descendant(of: status, matching: find.text('Ready')),
        findsOneWidget,
      );
      // Let the tile's working ring wind down.
      await tester.pump(const Duration(milliseconds: 300));
      expect(tester.takeException(), isNull);
    },
  );

  group('with a webview', () {
    late FakeWebViewPlatform platform;
    setUp(() {
      final previous = WebViewPlatform.instance;
      platform = FakeWebViewPlatform();
      WebViewPlatform.instance = platform;
      WebPanePanel.webviewAvailableForTest = true;
      addTearDown(() {
        WebPanePanel.webviewAvailableForTest = null;
        if (previous != null) WebViewPlatform.instance = previous;
      });
    });

    Future<AppNotifier> open(
      WidgetTester tester, {
      String? dsh,
      bool shortcuts = false,
      MemoryKeymap? keymap,
      bool nativeTabs = false,
      String url = 'http://127.0.0.1:4179/',
      Map<String, dynamic>? verdict,
      List<TerminalBinaryFrame>? typed,
    }) async {
      final app = createApp();
      addTearDown(app.dispose);
      app.stateOf('m')!.nodeOnline = true;
      app.adoptSessionForTest(terminal('a0', typed ?? <TerminalBinaryFrame>[]));
      if (shortcuts || keymap != null) {
        await configured.mount(tester, app, keymap ?? MemoryKeymap());
      } else {
        await mount(tester, app, nativeTabs: nativeTabs);
      }
      await _synced(app, 'a0', viewerUrl: url, dsh: dsh, verdict: verdict);
      await tester.pump();
      return app;
    }

    testWidgets(
      'New Harness detaches the native page and restores its controller',
      (tester) async {
        final prior = newHarnessOpensInBox;
        newHarnessOpensInBox = true;
        addTearDown(() => newHarnessOpensInBox = prior);
        final app = await open(tester, shortcuts: true);
        app.machineStates['m']!.localOnly = true;
        app.gitProjectReaderForTest = (_, _) async => {'isGit': false};
        await app.agentPreference.remember('codex');
        await app.projectHistory.select('m', '/work/openharness');
        final controller = platform.controllers.single;
        controller.delegate!.onPageFinished!('http://127.0.0.1:4179/');
        await tester.pumpAndSettle();
        final loads = controller.loads.length;
        expect(
          find.byKey(const ValueKey('fake-webview'), skipOffstage: false),
          findsOneWidget,
        );
        await key(tester, LogicalKeyboardKey.keyN, cmd: true);
        await tester.pumpAndSettle();
        expect(find.byType(NewHarnessForm), findsOneWidget);
        expect(
          find.byKey(const ValueKey('fake-webview'), skipOffstage: false),
          findsNothing,
        );
        await tester.tap(find.byKey(const ValueKey('new-harness-close')));
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('fake-webview'), skipOffstage: false),
          findsOneWidget,
        );
        expect(platform.controllers.single, same(controller));
        expect(controller.loads, hasLength(loads));
      },
      skip: !RuntimePlatform.isLinux && !RuntimePlatform.isWindows,
    );

    testWidgets(
      'inactive tabs and Settings detach native pages without reloading',
      (tester) async {
        final app = await open(tester);
        final controller = platform.controllers.single;
        controller.delegate!.onPageFinished!('http://127.0.0.1:4179/');
        await tester.pumpAndSettle();
        final tab = app.activeSwarm.id;
        final loads = controller.loads.length;
        app.newSwarm(name: 'New Tab');
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('fake-webview'), skipOffstage: false),
          findsNothing,
        );
        app.selectSwarm(tab);
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('fake-webview'), skipOffstage: false),
          findsOneWidget,
        );
        final context = tester.element(find.byType(WebPanePanel));
        unawaited(
          showSettingsScreen(context, app, source: 'native-viewer-regression'),
        );
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('fake-webview'), skipOffstage: false),
          findsNothing,
        );
        await tester.tap(find.text('Back to app'));
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('fake-webview'), skipOffstage: false),
          findsOneWidget,
        );
        expect(platform.controllers.single, same(controller));
        expect(controller.loads, hasLength(loads));
      },
      skip: !RuntimePlatform.isLinux && !RuntimePlatform.isWindows,
    );

    testWidgets(
      'a web harness\'s pane reads as a browser: the page\'s path, back, forward, typed paths, and no other host',
      (tester) async {
        const gateway =
            'http://127.0.0.1:61000/__harness_viewer/tok?path=%2Fmenu';
        await open(
          tester,
          dsh: 'autonomous/web-studio',
          url: gateway,
          verdict: {'ready': false, 'preview': 'http://127.0.0.1:8123/'},
        );
        final controller = platform.controllers.single;
        expect(
          find.byKey(const ValueKey('web-pane-browser-bar')),
          findsOneWidget,
        );
        // The page under the bar is told so, and a viewer's own toolbar hides (preview.html): each new document,
        // and only then.
        Iterable<String> told() => controller.scripts.where(
          (s) => s.contains("setAttribute('data-harness-browser-bar'"),
        );
        controller.delegate!.onPageFinished!(gateway);
        await tester.pump();
        final stamps = told().length;
        expect(stamps, greaterThan(0));
        await tester.pump();
        expect(told(), hasLength(stamps), reason: 'nothing new to say');
        controller.delegate!.onPageFinished!(gateway);
        expect(told(), hasLength(stamps + 1), reason: 'a reload is a new page');
        // Carried by its header like a terminal: the viewer beside the terminal moves too.
        expect(
          find.descendant(
            of: find.byType(WebPanePanel),
            matching: find.byWidgetPredicate(
              (w) => w is Draggable<PaneDragRef>,
            ),
          ),
          findsOneWidget,
        );
        // The gateway redirects to the page; the bar names the page's path on the agent's machine.
        controller.backward = true;
        controller.delegate!.onUrlChange!(
          const UrlChange(url: 'http://127.0.0.1:61000/menu?day=mon'),
        );
        await tester.pump();
        final address = tester.widget<TextField>(
          find.byKey(const ValueKey('web-pane-address')),
        );
        expect(
          tester
              .widget<Text>(find.byKey(const ValueKey('viewer-pane-title')))
              .data,
          'Preview',
        );
        // The full address, at the agent's own dev server, as its terminal names it.
        expect(address.controller!.text, 'http://127.0.0.1:8123/menu?day=mon');
        await tester.tap(find.byKey(const ValueKey('web-pane-back')));
        expect(controller.backs, 1);
        // Forward cannot go anywhere yet.
        await tester.tap(find.byKey(const ValueKey('web-pane-forward')));
        expect(controller.forwards, 0);
        // A typed path opens on the same page's host; another host stays out of the pane.
        await tester.enterText(
          find.byKey(const ValueKey('web-pane-address')),
          '/about',
        );
        await tester.testTextInput.receiveAction(TextInputAction.done);
        expect(
          controller.loads.last,
          Uri.parse('http://127.0.0.1:61000/about'),
        );
        // The agent's own full address of a page opens that page here, through the gateway.
        await tester.enterText(
          find.byKey(const ValueKey('web-pane-address')),
          'http://127.0.0.1:8123/contact#map',
        );
        await tester.testTextInput.receiveAction(TextInputAction.done);
        expect(
          controller.loads.last,
          Uri.parse('http://127.0.0.1:61000/contact#map'),
        );
        final loads = controller.loads.length;
        await tester.enterText(
          find.byKey(const ValueKey('web-pane-address')),
          'example.com',
        );
        await tester.testTextInput.receiveAction(TextInputAction.done);
        await tester.pump();
        expect(controller.loads, hasLength(loads));
        await tester.tap(find.byKey(const ValueKey('web-pane-reload-page')));
        expect(controller.reloads, 1);
        // A phone's and a tablet's width, and back to the whole pane, on the same webview.
        double pageWidth() =>
            tester.getSize(find.byKey(const ValueKey('web-pane-page'))).width;
        final full = pageWidth();
        await tester.tap(find.byKey(const ValueKey('web-pane-size-mobile')));
        await tester.pump();
        expect(pageWidth(), full < 390 ? full : 390);
        await tester.tap(find.byKey(const ValueKey('web-pane-size-tablet')));
        await tester.pump();
        expect(pageWidth(), full < 820 ? full : 820);
        await tester.tap(find.byKey(const ValueKey('web-pane-size-desktop')));
        await tester.pump();
        expect(pageWidth(), full);
        expect(platform.controllers, [controller]);
        expect(tester.takeException(), isNull);
      },
    );

    testWidgets('a viewer that is not a web page keeps its header alone', (
      tester,
    ) async {
      await open(tester);
      expect(find.byKey(const ValueKey('web-pane-browser-bar')), findsNothing);
      final controller = platform.controllers.single;
      controller.delegate!.onPageFinished!(controller.loads.single.toString());
      await tester.pump();
      expect(
        controller.scripts.where((s) => s.contains('data-harness-browser-bar')),
        isEmpty,
        reason: 'a viewer with no bar over it keeps its own toolbar',
      );
      // The terminal's resize is coalesced against the wall clock, so a layout soon after the first one leaves its
      // 50 ms timer pending; the session (and its dispose) belongs to the app, torn down only after this check.
      await tester.pump(const Duration(milliseconds: 50));
    });

    testWidgets('Linux pane menu detaches the viewer and restores its page', (
      tester,
    ) async {
      await open(tester);
      final controller = platform.controllers.single;
      controller.delegate!.onPageFinished!(controller.loads.single.toString());
      await tester.pump();
      final initialLoads = controller.loads.length;
      final context = tester.element(find.byType(WebPanePanel));
      final menu = showPaneMenu<String>(
        context: context,
        position: const RelativeRect.fromLTRB(20, 100, 20, 0),
        children: (close) => [
          paneMenuItem(
            onTap: () => close('keep'),
            child: const Text('Keep viewer open'),
          ),
        ],
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('pane-menu-surface')), findsOneWidget);
      expect(transientMenusVisible.value, isTrue);
      if (RuntimePlatform.isLinux) {
        expect(find.byKey(const ValueKey('fake-webview')), findsNothing);
      }
      await tester.tap(find.text('Keep viewer open'));
      expect(await menu, 'keep');
      await tester.pumpAndSettle();
      expect(transientMenusVisible.value, isFalse);
      expect(find.byKey(const ValueKey('fake-webview')), findsOneWidget);
      expect(platform.controllers, [controller]);
      expect(controller.loads, hasLength(initialLoads));
      expect(tester.takeException(), isNull);
    });

    testWidgets('Linux dialogs and routes preserve the loaded controller', (
      tester,
    ) async {
      await open(tester);
      final controller = platform.controllers.single;
      controller.delegate!.onPageFinished!(controller.loads.single.toString());
      await tester.pump();
      final initialLoads = controller.loads.length;
      final context = tester.element(find.byType(WebPanePanel));
      final navigator = Navigator.of(context);
      final dialog = showDialog<void>(
        context: context,
        builder: (_) => const AlertDialog(title: Text('Close tab?')),
      );
      await tester.pumpAndSettle();
      expect(find.text('Close tab?'), findsOneWidget);
      if (RuntimePlatform.isLinux) {
        expect(find.byKey(const ValueKey('fake-webview')), findsNothing);
      }
      navigator.pop();
      await dialog;
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('fake-webview')), findsOneWidget);
      final route = navigator.push<void>(
        MaterialPageRoute<void>(
          builder: (_) => const Scaffold(body: Text('Other page')),
        ),
      );
      await tester.pumpAndSettle();
      navigator.pop();
      await route;
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('fake-webview')), findsOneWidget);
      expect(platform.controllers, [controller]);
      expect(controller.loads, hasLength(initialLoads));
      expect(tester.takeException(), isNull);
    });

    testWidgets(
      'Harness Monitor loads its page once, though the tile rebuilds while its channel is added',
      (tester) async {
        final gate = platform.channelGate = Completer<void>();
        final app = await open(tester, dsh: harnessMonitorId);
        final controller = platform.controllers.single;
        // The workspace repaints before the native channel call returns.
        app.notifyListeners();
        await tester.pump();
        gate.complete();
        await tester.pump();

        // A second load cancelled the first (-999), and that read as a failed viewer load.
        expect(controller.loads, [Uri.parse('http://127.0.0.1:4179/')]);
        // Let the terminal's batched resize run out.
        await tester.pump(const Duration(milliseconds: 300));
      },
    );

    testWidgets(
      'Harness Monitor is told when it is out of sight, so its page stops reading the fleet',
      (tester) async {
        final app = await open(tester, dsh: harnessMonitorId);
        final controller = platform.controllers.single;
        const url = 'http://127.0.0.1:4179/';
        controller.delegate!
          ..onPageStarted!(url)
          ..onPageFinished!(url);
        await tester.pump();
        // What the page last heard: `data-host-visible` on its root, then the event it listens for.
        bool? told() {
          for (final script in controller.scripts.reversed) {
            final match = RegExp(
              r"dataset\.hostVisible='(true|false)';document\.dispatchEvent\(new Event\('harness-host-visibility'\)\)",
            ).firstMatch(script);
            if (match != null) return match[1] == 'true';
          }
          return null;
        }

        expect(told(), isTrue, reason: 'a page that loads in front is told so');
        final monitorTab = app.activeSwarm.id;

        app.newSwarm(name: 'Other');
        await tester.pump();
        expect(told(), isFalse, reason: 'another tab in front');

        app.selectSwarm(monitorTab);
        await tester.pump();
        expect(told(), isTrue);

        app.appLifecycleChanged(AppLifecycleState.inactive);
        await tester.pump();
        expect(
          told(),
          isTrue,
          reason: 'a window behind another app can still be seen',
        );
        app.appLifecycleChanged(AppLifecycleState.hidden);
        await tester.pump();
        expect(told(), isFalse, reason: 'a minimised or hidden window cannot');
        app.appLifecycleChanged(AppLifecycleState.resumed);
        await tester.pump();
        expect(told(), isTrue);

        final stamps = controller.scripts.length;
        app.notifyListeners();
        await tester.pump();
        expect(
          controller.scripts,
          hasLength(stamps),
          reason: 'nothing new to say, nothing said',
        );

        // A reload is a new page: it hears where it stands.
        controller.delegate!
          ..onPageStarted!(url)
          ..onPageFinished!(url);
        await tester.pump();
        expect(controller.scripts.length, greaterThan(stamps));
        expect(told(), isTrue);
        await tester.pump(const Duration(milliseconds: 300));
      },
    );

    testWidgets(
      "closing the Monitor's tab takes its page down, and with it the page's connection",
      (tester) async {
        final app = await open(tester, dsh: harnessMonitorId);
        expect(find.byKey(const ValueKey('fake-webview')), findsOneWidget);
        final tab = app.activeSwarm;
        unawaited(app.requestCloseSwarm(tab.id));
        await tester.pumpAndSettle();
        expect(app.swarms, isNot(contains(tab)));
        expect(find.byType(WebPanePanel), findsNothing);
        expect(find.byKey(const ValueKey('fake-webview')), findsNothing);
        expect(
          app.stateOf('m')!.agents.firstWhere((a) => a.id == 'a0').isStopped,
          isFalse,
          reason: 'its assistant stays for the next open',
        );
      },
    );

    testWidgets('a viewer other than the Monitor is not told anything', (
      tester,
    ) async {
      final app = await open(tester);
      final controller = platform.controllers.single;
      const url = 'http://127.0.0.1:4179/';
      controller.delegate!
        ..onPageStarted!(url)
        ..onPageFinished!(url);
      await tester.pump();
      app.newSwarm(name: 'Other');
      await tester.pump();
      expect(
        controller.scripts.where((s) => s.contains('hostVisible')),
        isEmpty,
      );
      await tester.pump(const Duration(milliseconds: 300));
    });

    testWidgets(
      'a viewer that refuses is tried again by itself; a cancelled navigation shows nothing',
      (tester) async {
        await open(tester);
        final controller = platform.controllers.single;
        final delegate = controller.delegate!;
        const url = 'http://127.0.0.1:4179/';
        expect(controller.loads, [Uri.parse(url)]);

        delegate.onPageStarted!(url);
        delegate.onWebResourceError!(
          const WebResourceError(
            errorCode: -999,
            description: 'cancelled',
            isForMainFrame: true,
            url: url,
          ),
        );
        await tester.pump();
        expect(find.byKey(const ValueKey('web-pane-waiting')), findsNothing);

        delegate.onWebResourceError!(
          const WebResourceError(
            errorCode: -1004,
            description: 'Could not connect to the server.',
            isForMainFrame: true,
            url: url,
          ),
        );
        await tester.pump();
        expect(find.byKey(const ValueKey('web-pane-waiting')), findsOneWidget);
        expect(find.text('Could not connect to the server.'), findsOneWidget);
        if (RuntimePlatform.isLinux || RuntimePlatform.isWindows) {
          expect(
            find.byKey(const ValueKey('fake-webview'), skipOffstage: false),
            findsNothing,
          );
        }

        await tester.pump(const Duration(seconds: 1));
        expect(controller.loads, [Uri.parse(url), Uri.parse(url)]);

        delegate.onPageStarted!(url);
        delegate.onPageFinished!(url);
        await tester.pump();
        expect(find.byKey(const ValueKey('web-pane-waiting')), findsNothing);
        await tester.pump(const Duration(milliseconds: 300));
      },
    );

    testWidgets(
      "Reload loads the pane's address, never the webview's own reload",
      (tester) async {
        await open(tester);
        final controller = platform.controllers.single;
        const url = 'http://127.0.0.1:4179/';
        controller.delegate!
          ..onPageStarted!(url)
          ..onPageFinished!(url);
        await tester.pump();

        await tester.tap(find.byTooltip(RegExp(r'^Reload viewer(?: · .+)?$')));
        await tester.pump();

        expect(controller.reloads, 0);
        expect(controller.loads, [Uri.parse(url), Uri.parse(url)]);
        await tester.pump(const Duration(milliseconds: 300));
      },
    );

    // #6414: the computer's keyboard moves into a page after a real press on it (macOS tells Dart with
    // pageKeyboard); the pane frame goes where the keys go, and nothing in Flutter types.
    group('a page with the keyboard', () {
      const channel = MethodChannel('harness/page_keyboard');
      late List<Map> asked;

      /// How many times the page was told to give the keyboard back to Flutter.
      late int released;

      /// How many focusPage asks the native side refuses before it takes one: a menu or a barrier still fading
      /// over the page fails its hit test.
      late int refusals;

      /// Each pageKeys the runner was sent.
      late List<Map> pageKeysSent;

      /// While set, the native side's answer to focusPage reaches Dart only once it completes: the person's next
      /// key reaches Dart before the answer does. The native side acts on each call as it arrives, in order.
      Completer<void>? answerHeld;

      /// Each move of the keys on the native side (a grant, a release, a press), with the page's frame it names (a
      /// release for an ask: true) and how many text input calls Flutter had made by then.
      late List<(String, Object?, int)> moves;

      /// What the terminal a0 sent as typed.
      late List<TerminalBinaryFrame> typed;
      setUp(() {
        asked = [];
        released = 0;
        refusals = 0;
        pageKeysSent = [];
        answerHeld = null;
        moves = [];
        typed = [];
      });

      /// Where the computer's keys are, as macOS's window moves them: a page (by its frame) has them after focusPage's
      /// yes or a press, and keeps them at Flutter's clearClient and hide; releasePage gives them to Flutter's view,
      /// for an ask only from the page the last focusPage gave them to; Flutter's text input (a terminal's, a box's)
      /// takes them at its show, from a page too.
      Object keysAt(WidgetTester tester) {
        final log = tester.testTextInput.log;
        Object at = 'flutter';
        var call = 0;
        void textInputUpTo(int end) {
          for (; call < end; call++) {
            final method = log[call].method;
            if (method == 'TextInput.show') at = 'input';
            if ((method == 'TextInput.hide' ||
                    method == 'TextInput.clearClient') &&
                at == 'input') {
              at = 'flutter';
            }
          }
        }

        Object? asked;
        for (final (move, page, calls) in moves) {
          textInputUpTo(calls);
          if (move == 'releasePage') {
            final holder = at, last = asked;
            if (holder is Map &&
                (page == null || (last is Map && mapEquals(holder, last)))) {
              at = 'flutter';
            }
          } else {
            at = page!;
            if (move == 'focusPage') asked = page;
          }
        }
        textInputUpTo(log.length);
        return at;
      }

      void answerFocusPage(WidgetTester tester) {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          channel,
          (call) async {
            final log = tester.testTextInput.log;
            if (call.method == 'releasePage') {
              released++;
              moves.add(('releasePage', call.arguments, log.length));
            }
            if (call.method == 'pageKeys') {
              pageKeysSent.add(call.arguments as Map);
            }
            if (call.method != 'focusPage') return null;
            asked.add(call.arguments as Map);
            final taken = refusals == 0;
            if (taken) {
              moves.add(('focusPage', call.arguments as Map, log.length));
            } else {
              refusals--;
            }
            await answerHeld?.future;
            return taken;
          },
        );
        addTearDown(
          () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
            channel,
            null,
          ),
        );
      }

      Map<String, double> frame(Rect rect) => {
        'x': rect.left,
        'y': rect.top,
        'width': rect.width,
        'height': rect.height,
      };

      /// What the native side sends once the keyboard moved into the web view drawn at [rect].
      Future<void> pageKeyboard(WidgetTester tester, Rect rect) async {
        moves.add(('press', frame(rect), tester.testTextInput.log.length));
        final done = Completer<void>();
        tester.binding.defaultBinaryMessenger.handlePlatformMessage(
          channel.name,
          const StandardMethodCodec().encodeMethodCall(
            MethodCall('pageKeyboard', frame(rect)),
          ),
          (_) => done.complete(),
        );
        await done.future;
        await tester.pump();
      }

      /// What the Linux runner sends for a stroke in [PageKeyboard]'s pageKeys that it took from the page.
      Future<void> pageKey(
        WidgetTester tester,
        String stroke, {
        bool repeat = false,
      }) async {
        final done = Completer<void>();
        tester.binding.defaultBinaryMessenger.handlePlatformMessage(
          channel.name,
          const StandardMethodCodec().encodeMethodCall(
            MethodCall('pageKey', {
              'stroke': stroke,
              'repeat': ?(repeat ? true : null),
            }),
          ),
          (_) => done.complete(),
        );
        await done.future;
        await tester.pump();
      }

      Finder page({bool skipOffstage = true}) => find.byKey(
        const ValueKey('fake-webview'),
        skipOffstage: skipOffstage,
      );

      TerminalPane terminalOf(AppNotifier app, String agentId) =>
          app.panes.firstWhere((pane) => pane.agentId == agentId);

      // The focused terminal's caret blinks, so pumpAndSettle never settles: a menu's or a dialog's
      // transition is over well inside this.
      Future<void> settle(WidgetTester tester) async {
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
      }

      Future<AppNotifier> withTerminalFocused(
        WidgetTester tester, {
        String? dsh,
        bool nativeTabs = false,
        MemoryKeymap? keymap,
      }) async {
        answerFocusPage(tester);
        if (nativeTabs) {
          tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
            configured.nativeChannel,
            (_) async => null,
          );
          addTearDown(
            () => tester.binding.defaultBinaryMessenger
                .setMockMethodCallHandler(configured.nativeChannel, null),
          );
        }
        final app = await open(
          tester,
          dsh: dsh,
          nativeTabs: nativeTabs,
          keymap: keymap,
          typed: typed,
        );
        app.focusPane(terminalOf(app, 'a0').id);
        await tester.pump();
        expect(
          tester.testTextInput.hasAnyClients,
          isTrue,
          reason: 'the terminal has the keyboard first',
        );
        return app;
      }

      testWidgets(
        'the keyboard in a page focuses its pane and closes the terminal\'s input',
        (tester) async {
          final app = await withTerminalFocused(tester);
          final viewer = _viewers(app).single;

          await pageKeyboard(tester, tester.getRect(page()));

          expect(app.focusedPaneId, viewer.id);
          expect(
            tester.testTextInput.hasAnyClients,
            isFalse,
            reason: 'nothing in Flutter types while the page has the keys',
          );
          final holder = FocusManager.instance.primaryFocus!;
          expect(
            holder.context!.findAncestorWidgetOfExactType<WebPanePanel>(),
            isNotNull,
            reason: 'Flutter\'s focus is on the page',
          );
          expect(asked, isEmpty, reason: 'the page already has the keyboard');
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a rect no page in sight is drawn at does nothing: a zoomed pane over it, another tab, a pixel off',
        (tester) async {
          final app = await withTerminalFocused(tester);
          final terminal = terminalOf(app, 'a0');
          final viewer = _viewers(app).single;
          final drawn = tester.getRect(page());

          await pageKeyboard(tester, drawn.shift(const Offset(6, 0)));
          expect(app.focusedPaneId, terminal.id);

          app.toggleZoomPane();
          await tester.pump();
          await pageKeyboard(tester, drawn);
          expect(app.focusedPaneId, terminal.id);
          expect(tester.testTextInput.hasAnyClients, isTrue);
          app.toggleZoomPane();
          await tester.pump();

          app.newSwarm(name: 'Other');
          await tester.pump();
          final other = app.activeSwarm.id;
          await pageKeyboard(tester, drawn);
          expect(app.activeSwarm.id, other);
          expect(app.focusedPaneId, isNot(viewer.id));
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets('a frame no page is drawn at is logged by its counts alone', (
        tester,
      ) async {
        final previous = appLog;
        final log = _RecordedLog();
        appLog = log;
        addTearDown(() => appLog = previous);
        final app = await withTerminalFocused(tester);
        final drawn = tester.getRect(page());

        await pageKeyboard(tester, drawn.shift(const Offset(40, 0)));

        expect(app.focusedPaneId, terminalOf(app, 'a0').id);
        final lines = [
          for (final (category, message) in log.lines)
            if (category == 'page_keyboard') message,
        ];
        expect(lines, hasLength(1));
        expect(
          lines.single,
          isNot(contains(drawn.top.toString())),
          reason: 'counts only, never where the page is',
        );
        await tester.pump(const Duration(milliseconds: 300));
      });

      testWidgets(
        'an earlier listener that stops leaves the window\'s later one answering',
        (tester) async {
          final app = await withTerminalFocused(tester);
          final stopEarlier = PageKeyboard.listen(app);
          final stopLater = PageKeyboard.listen(app);
          addTearDown(stopLater);
          stopEarlier();

          await pageKeyboard(tester, tester.getRect(page()));

          expect(app.focusedPaneId, _viewers(app).single.id);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets('two pages: the one drawn at the rect takes the pane', (
        tester,
      ) async {
        final app = await withTerminalFocused(tester);
        app.adoptSessionForTest(terminal('a1', <TerminalBinaryFrame>[]));
        await _synced(app, 'a1', viewerUrl: 'http://127.0.0.1:4180/');
        await tester.pump();
        expect(_viewers(app), hasLength(2));
        final second = _viewers(app)
            .firstWhere((pane) => pane.ownerAgentId == 'a1');
        final rect = tester.getRect(
          find.descendant(
            of: find.byKey(ValueKey('web-pane-${second.id}')),
            matching: page(),
          ),
        );

        await pageKeyboard(tester, tester.getRect(page().first));
        await pageKeyboard(tester, rect);

        expect(app.focusedPaneId, second.id);
        expect(
          released,
          0,
          reason: 'the keyboard went from one page to the other',
        );
        await tester.pump(const Duration(milliseconds: 300));
      });

      testWidgets(
        'a page given the keys after a held pane key moved on to the terminal gives them to the terminal: abc arrives',
        (tester) async {
          final app = await withTerminalFocused(tester, nativeTabs: true);
          final viewer = _viewers(app).single;
          final terminal = terminalOf(app, 'a0');
          final answer = answerHeld = Completer<void>();

          await configured.native(tester, 'keymapCommand', {
            'command': 'pane.focus_left',
          });
          await tester.pump();
          await tester.pump();
          expect(app.focusedPaneId, viewer.id);
          expect(asked, hasLength(1), reason: 'the page is asked for the keys');

          // The key's next repeat, before the native side has answered.
          await configured.native(tester, 'keymapCommand', {
            'command': 'pane.focus_right',
          });
          await tester.pump();
          expect(app.focusedPaneId, terminal.id);

          answer.complete();
          await tester.pump();
          await tester.pump();

          expect(app.focusedPaneId, terminal.id);
          expect(
            released,
            1,
            reason: 'the page took the keys after the frame left it: they go back where the frame is',
          );
          expect(
            keysAt(tester),
            'input',
            reason: 'the page took the keys after the frame left it: they go to the terminal the frame is on',
          );
          expect(tester.testTextInput.hasAnyClients, isTrue);
          tester.testTextInput.updateEditingValue(
            const TextEditingValue(
              text: 'abc',
              selection: TextSelection.collapsed(offset: 3),
            ),
          );
          await tester.pump(const Duration(milliseconds: 30));
          expect(utf8.decode(typed.expand((f) => f.bytes).toList()), 'abc');
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a page whose tab was left while it was asked gives the keys back',
        (tester) async {
          final app = await withTerminalFocused(tester, nativeTabs: true);
          final viewer = _viewers(app).single;
          final answer = answerHeld = Completer<void>();

          await configured.native(tester, 'keymapCommand', {
            'command': 'pane.focus_left',
          });
          await tester.pump();
          await tester.pump();
          expect(app.focusedPaneId, viewer.id);
          expect(asked, hasLength(1));

          app.newSwarm(name: 'Other');
          await tester.pump();
          expect(
            released,
            1,
            reason: 'the release lands after the grant, whose answer is late',
          );

          answer.complete();
          await tester.pump();
          await tester.pump();

          expect(released, 1, reason: 'once');
          expect(keysAt(tester), 'flutter');
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a held pane key from one page to the next leaves the keys in the next: the first one\'s release is its own',
        (tester) async {
          final app = await withTerminalFocused(tester);
          app.adoptSessionForTest(terminal('a1', <TerminalBinaryFrame>[]));
          await _synced(app, 'a1', viewerUrl: 'http://127.0.0.1:4180/');
          await tester.pump();
          final first = _viewers(app)
              .firstWhere((pane) => pane.ownerAgentId != 'a1');
          final second = _viewers(app)
              .firstWhere((pane) => pane.ownerAgentId == 'a1');
          Rect rectOf(TerminalPane pane) => tester.getRect(
            find.descendant(
              of: find.byKey(ValueKey('web-pane-${pane.id}')),
              matching: page(),
            ),
          );
          final answer = answerHeld = Completer<void>();

          app.focusPane(first.id);
          PageKeyboard.pointedAt(app);
          await tester.pump();
          await tester.pump();
          // The key's next repeat, before the native side's answer for the first page is back.
          app.focusPane(second.id);
          PageKeyboard.pointedAt(app);
          await tester.pump();
          await tester.pump();
          expect(asked, [frame(rectOf(first)), frame(rectOf(second))]);

          answer.complete();
          for (var frame = 0; frame < 3; frame++) {
            await tester.pump();
          }

          expect(app.focusedPaneId, second.id);
          expect(keysAt(tester), frame(rectOf(second)));
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a page whose pane closed while it was asked gives the keys back once',
        (tester) async {
          final app = await withTerminalFocused(tester, nativeTabs: true);
          final viewer = _viewers(app).single;
          final answer = answerHeld = Completer<void>();

          await configured.native(tester, 'keymapCommand', {
            'command': 'pane.focus_left',
          });
          await tester.pump();
          await tester.pump();
          expect(app.focusedPaneId, viewer.id);
          expect(asked, hasLength(1));

          await tester.tap(find.byTooltip(RegExp(r'^Close viewer')));
          await tester.pump();
          await tester.pump();
          expect(_viewers(app), isEmpty);

          answer.complete();
          await tester.pump();
          await tester.pump();

          expect(tester.takeException(), isNull);
          expect(released, 1);
          expect(keysAt(tester), isNot(isA<Map>()));
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a page given the keys after a press put them in another page gives them to that page',
        (tester) async {
          final app = await withTerminalFocused(tester);
          app.adoptSessionForTest(terminal('a1', <TerminalBinaryFrame>[]));
          await _synced(app, 'a1', viewerUrl: 'http://127.0.0.1:4180/');
          await tester.pump();
          final first = _viewers(app)
              .firstWhere((pane) => pane.ownerAgentId != 'a1');
          final second = _viewers(app)
              .firstWhere((pane) => pane.ownerAgentId == 'a1');
          Rect rectOf(TerminalPane pane) => tester.getRect(
            find.descendant(
              of: find.byKey(ValueKey('web-pane-${pane.id}')),
              matching: page(),
            ),
          );
          final answer = answerHeld = Completer<void>();

          app.focusPane(first.id);
          PageKeyboard.pointedAt(app);
          await tester.pump();
          await tester.pump();
          expect(asked, [frame(rectOf(first))]);

          // A press on the second page, before the native side has answered for the first.
          await pageKeyboard(tester, rectOf(second));
          answer.complete();
          for (var frame = 0; frame < 3; frame++) {
            await tester.pump();
          }

          expect(app.focusedPaneId, second.id);
          expect(asked, [
            frame(rectOf(first)),
            frame(rectOf(second)),
          ], reason: 'the keys go back to the page the press chose');
          expect(released, 0);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      for (final refused in [false, true]) {
        testWidgets('a page holding the keys gives them back when focus moves to another page by anything but a press '
            '(the other page refusing: $refused)', (tester) async {
          final app = await withTerminalFocused(tester);
          app.adoptSessionForTest(terminal('a1', <TerminalBinaryFrame>[]));
          await _synced(app, 'a1', viewerUrl: 'http://127.0.0.1:4180/');
          await tester.pump();
          final second = _viewers(app)
              .firstWhere((pane) => pane.ownerAgentId == 'a1');
          await pageKeyboard(tester, tester.getRect(page().first));
          expect(app.focusedPaneId, isNot(second.id));
          if (refused) refusals = 5;

          // A pane key or focus-follows-mouse: no press on the page, so no pageKeyboard.
          app.focusPane(second.id);
          if (refused) PageKeyboard.pointedAt(app);
          for (var frame = 0; frame < 7; frame++) {
            await tester.pump();
          }

          expect(app.focusedPaneId, second.id);
          expect(released, 1, reason: 'the keys must not stay in the first');
          if (refused) expect(asked, hasLength(5));
          await tester.pump(const Duration(milliseconds: 300));
        });
      }

      testWidgets(
        'a menu or a dialog closed over the page gives it the keyboard back, once each, at its rect',
        (tester) async {
          final app = await withTerminalFocused(tester);
          final rect = tester.getRect(page());
          await pageKeyboard(tester, rect);

          final context = tester.element(find.byType(WebPanePanel));
          final menu = showPaneMenu<String>(
            context: context,
            position: const RelativeRect.fromLTRB(20, 100, 20, 0),
            children: (close) => [
              paneMenuItem(
                onTap: () => close('keep'),
                child: const Text('Keep viewer open'),
              ),
            ],
          );
          await settle(tester);
          expect(asked, isEmpty);
          expect(released, 1, reason: 'the menu has the keys');
          refusals = 1;
          await tester.tap(find.text('Keep viewer open'));
          expect(await menu, 'keep');
          await settle(tester);
          expect(asked, [
            frame(rect),
            frame(rect),
          ], reason: 'a refused ask is asked again a frame later');

          final dialog = showDialog<void>(
            context: context,
            builder: (context) => AlertDialog(
              title: const Text('Close tab?'),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(context),
                  child: const Text('Close'),
                ),
              ],
            ),
          );
          await settle(tester);
          expect(
            released,
            2,
            reason: 'a dialog with buttons only has the keys',
          );
          await tester.sendKeyEvent(LogicalKeyboardKey.escape);
          await dialog;
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 16));
          expect(
            asked,
            hasLength(2),
            reason: 'the dialog\'s barrier still fades over the page',
          );
          // The fade ends in one frame; the page is asked in the next.
          await settle(tester);
          await tester.pump();
          expect(find.text('Close tab?'), findsNothing);
          expect(asked, [frame(rect), frame(rect), frame(rect)]);

          // Another app and back: the computer puts its own keyboard back.
          app.appLifecycleChanged(AppLifecycleState.inactive);
          await tester.pump();
          app.appLifecycleChanged(AppLifecycleState.resumed);
          await tester.pump();
          expect(asked, hasLength(3));
          expect(tester.testTextInput.hasAnyClients, isFalse);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a page\'s JavaScript message moves no pane and no keyboard',
        (tester) async {
          final app = await withTerminalFocused(tester, dsh: harnessMonitorId);
          final viewer = _viewers(app).single;
          final controller = platform.controllers.single;
          controller.delegate!.onPageFinished!(
            controller.loads.single.toString(),
          );
          await tester.pump();
          await pageKeyboard(tester, tester.getRect(page()));
          expect(app.focusedPaneId, viewer.id);

          // The Monitor's own Ask assistant would focus its terminal; from a page that went elsewhere it is not the
          // Monitor's.
          controller.navigatedTo = 'https://elsewhere.example/';
          controller.channels.single.onMessageReceived(
            const JavaScriptMessage(message: '{"action":"assistant"}'),
          );
          await tester.pump();
          await tester.pump();

          expect(app.focusedPaneId, viewer.id);
          expect(released, 0);
          expect(asked, isEmpty);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'Harness\'s own command onto a page pane gives the page the keys; a tab switch onto one does not',
        (tester) async {
          final app = await withTerminalFocused(tester, nativeTabs: true);
          final viewer = _viewers(app).single;
          final rect = tester.getRect(page());

          await configured.native(tester, 'keymapCommand', {
            'command': 'pane.focus_left',
          });
          await tester.pump();
          await tester.pump();
          expect(app.focusedPaneId, viewer.id);
          expect(asked, [frame(rect)]);

          await configured.native(tester, 'keymapCommand', {
            'command': 'pane.focus_right',
          });
          await tester.pump();
          await configured.native(tester, 'keymapCommand', {
            'command': 'pane.last',
          });
          await tester.pump();
          await tester.pump();
          expect(app.focusedPaneId, viewer.id);
          expect(asked, [
            frame(rect),
            frame(rect),
          ], reason: 'the last pane is a page');

          final pageTab = app.activeSwarm.id;
          app.newSwarm(name: 'Other');
          await tester.pump();
          app.selectSwarm(pageTab);
          await tester.pump();
          await tester.pump();
          expect(app.focusedPaneId, viewer.id);
          expect(asked, [
            frame(rect),
            frame(rect),
          ], reason: 'a tab switch points at no page');
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a press on the page keeps the keys from the terminal; a shortcut to the terminal gives them back',
        (tester) async {
          final app = await withTerminalFocused(tester, nativeTabs: true);
          final viewer = _viewers(app).single;
          final rect = tester.getRect(page());
          // On macOS the press reaches Dart as the web view takes the keyboard.
          await tester.tapAt(rect.center);
          await pageKeyboard(tester, rect);
          await tester.tapAt(rect.center);
          await tester.pump();
          expect(app.focusedPaneId, viewer.id);
          expect(tester.testTextInput.hasAnyClients, isFalse);
          expect(
            FocusManager.instance.primaryFocus!.context!
                .findAncestorWidgetOfExactType<WebPanePanel>(),
            isNotNull,
          );

          // From a page, macOS sends a bound chord's command, not its key.
          await configured.native(tester, 'keymapCommand', {
            'command': 'pane.focus_right',
          });
          await tester.pump();
          expect(app.focusedPaneId, terminalOf(app, 'a0').id);
          expect(tester.testTextInput.hasAnyClients, isTrue);
          expect(asked, isEmpty);
          expect(released, 1);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a page leaving with the keyboard gives it back: its tab switched away, its pane closed',
        (tester) async {
          final app = await withTerminalFocused(tester);
          await pageKeyboard(tester, tester.getRect(page()));
          final pageTab = app.activeSwarm.id;

          app.newSwarm(name: 'Other');
          await tester.pump();
          expect(released, 1);

          app.selectSwarm(pageTab);
          await tester.pump();
          await pageKeyboard(tester, tester.getRect(page()));
          await tester.tap(find.byTooltip(RegExp(r'^Close viewer')));
          await tester.pump();
          await tester.pump();
          expect(_viewers(app), isEmpty);
          expect(released, 2);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      // Linux and Windows: a page holding the keyboard hands Harness the strokes in pageKeys (the runner eats
      // them, so the page never sees one), and Harness runs each through the one keymap dispatch.
      MemoryKeymap pageBindings() => MemoryKeymap()
        ..apply('''{"bindings": [
          {"keys": "ctrl+alt+p", "command": "pane.zoom"},
          {"keys": "ctrl+alt+n", "command": "swarm.next"},
          {"keys": "ctrl+alt+k l", "command": "pane.zoom"}
        ]}''');

      testWidgets(
        'a Harness key a page hands over runs its command once, and a stroke bound to nothing runs none',
        (tester) async {
          final app = await withTerminalFocused(tester, keymap: pageBindings());
          final viewer = _viewers(app).single;
          await pageKeyboard(tester, tester.getRect(page()));
          expect(app.zoomedPaneId, isNull);

          await pageKey(tester, 'ctrl+alt+p');
          expect(app.zoomedPaneId, viewer.id, reason: 'once: twice unzooms');

          await pageKey(tester, 'ctrl+alt+q');
          expect(app.zoomedPaneId, viewer.id);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a held Harness key repeats from a page as from a terminal: only a repeatable command',
        (tester) async {
          final app = await withTerminalFocused(tester, keymap: pageBindings());
          final viewer = _viewers(app).single;
          final pageTab = app.activeSwarm.id;
          app.newSwarm(name: 'Second');
          app.newSwarm(name: 'Third');
          app.selectSwarm(pageTab);
          await tester.pump();
          await pageKeyboard(tester, tester.getRect(page()));

          await pageKey(tester, 'ctrl+alt+p');
          await pageKey(tester, 'ctrl+alt+p', repeat: true);
          expect(app.zoomedPaneId, viewer.id, reason: 'zoom does not repeat');

          final tabs = [for (final swarm in app.swarms) swarm.id];
          await pageKey(tester, 'ctrl+alt+n');
          await pageKey(tester, 'ctrl+alt+n', repeat: true);
          expect(
            app.activeSwarm.id,
            tabs[(tabs.indexOf(pageTab) + 2) % tabs.length],
          );
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'a prefix the runner handed over that starts no sequence here gives the page the keys back at once',
        (tester) async {
          final app = await withTerminalFocused(tester, keymap: pageBindings());
          final rect = tester.getRect(page());
          await pageKeyboard(tester, rect);

          // The runner took ctrl+alt+j as a prefix from a keymap Dart has since changed.
          await pageKey(tester, 'ctrl+alt+j');
          for (var frame = 0; frame < 3; frame++) {
            await tester.pump();
          }

          expect(asked, [frame(rect)]);
          expect(app.focusedPaneId, _viewers(app).single.id);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets('a click back into the page ends a sequence begun there', (
        tester,
      ) async {
        final app = await withTerminalFocused(tester, keymap: pageBindings());
        await pageKeyboard(tester, tester.getRect(page()));
        await pageKey(tester, 'ctrl+alt+k');
        await tester.pump();

        // The pending keys' hint may move the page: the press is where it is drawn now.
        await pageKeyboard(tester, tester.getRect(page()));
        await tester.sendKeyEvent(LogicalKeyboardKey.keyL);
        await tester.pump();

        expect(app.zoomedPaneId, isNull);
        await tester.pump(const Duration(milliseconds: 300));
      });

      testWidgets(
        'a sequence begun in a page goes on with Flutter\'s keys, then the page has the keys back',
        (tester) async {
          final app = await withTerminalFocused(tester, keymap: pageBindings());
          final viewer = _viewers(app).single;
          final rect = tester.getRect(page());
          await pageKeyboard(tester, rect);

          // The runner moved the keys to Flutter for the rest of the sequence.
          await pageKey(tester, 'ctrl+alt+k');
          expect(app.zoomedPaneId, isNull);
          await tester.pump(const Duration(milliseconds: 100));
          expect(asked, isEmpty, reason: 'the sequence is not over');

          await tester.sendKeyEvent(LogicalKeyboardKey.keyL);
          for (var frame = 0; frame < 3; frame++) {
            await tester.pump();
          }

          expect(app.zoomedPaneId, viewer.id);
          expect(asked, [frame(tester.getRect(page()))]);
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      testWidgets(
        'the runner is told the page keys on Linux and Windows, again when the keymap changes',
        (tester) async {
          final keymap = pageBindings();
          await withTerminalFocused(tester, keymap: keymap);
          expect(pageKeysSent.last['ahead'], contains('ctrl+alt+p'));
          expect(pageKeysSent.last['prefixes'], ['ctrl+alt+k']);

          keymap.apply('{"bindings": []}');
          await tester.pump();
          expect(pageKeysSent.last['ahead'], isNot(contains('ctrl+alt+p')));
          expect(pageKeysSent.last['prefixes'], isEmpty);
          await tester.pump(const Duration(milliseconds: 300));
        },
        skip: !RuntimePlatform.isLinux && !RuntimePlatform.isWindows,
      );

      testWidgets(
        'a page the runner took the keys from by itself leaves Flutter\'s focus, and is not told to release',
        (tester) async {
          final app = await withTerminalFocused(tester);
          final viewer = _viewers(app).single;
          await pageKeyboard(tester, tester.getRect(page()));

          // A prompt in the page closed and its field went: GTK left the keys with nobody, and the runner gave them
          // to Flutter's view.
          final done = Completer<void>();
          tester.binding.defaultBinaryMessenger.handlePlatformMessage(
            channel.name,
            const StandardMethodCodec().encodeMethodCall(
              MethodCall('pageReleased'),
            ),
            (_) => done.complete(),
          );
          await done.future;
          await tester.pump();

          final focus = FocusManager.instance.primaryFocus;
          expect(
            focus?.context?.findAncestorWidgetOfExactType<NativeWebViewHost>(),
            isNull,
            reason: 'Flutter\'s focus is off the page',
          );
          expect(app.focusedPaneId, viewer.id, reason: 'the frame stays');
          expect(released, 0, reason: 'the runner already took them');
          await tester.pump(const Duration(milliseconds: 300));
        },
      );

      Future<void> runnerReleased(WidgetTester tester) async {
        final done = Completer<void>();
        tester.binding.defaultBinaryMessenger.handlePlatformMessage(
          channel.name,
          const StandardMethodCodec().encodeMethodCall(
            MethodCall('pageReleased'),
          ),
          (_) => done.complete(),
        );
        await done.future;
        await tester.pump();
      }

      testWidgets(
        'a menu that left Flutter\'s focus on the page gives it the keyboard back as it closes',
        (tester) async {
          await withTerminalFocused(tester);
          final rect = tester.getRect(page());
          await pageKeyboard(tester, rect);

          // The menu bar's History menu: the press on it gave GTK's focus to Flutter's view, and Flutter's stays
          // on the page.
          final closeMenu = registerTransientMenu();
          await settle(tester);
          expect(asked, isEmpty);
          closeMenu();
          await settle(tester);
          expect(asked, [frame(rect)]);
          await tester.pump(const Duration(milliseconds: 300));
        },
        skip: !RuntimePlatform.isLinux && !RuntimePlatform.isWindows,
      );

      testWidgets(
        'a page hidden under a menu keeps its claim when the runner takes the keys, and has them back after',
        (tester) async {
          final app = await withTerminalFocused(tester);
          final viewer = _viewers(app).single;
          final rect = tester.getRect(page());
          await pageKeyboard(tester, rect);

          final closeMenu = registerTransientMenu();
          await settle(tester);
          // The hidden page lost GTK's focus to nobody, and the runner gave it to Flutter's view.
          await runnerReleased(tester);
          final focus = FocusManager.instance.primaryFocus;
          expect(
            focus?.context?.findAncestorWidgetOfExactType<NativeWebViewHost>(),
            isNotNull,
            reason: 'the page keeps Flutter\'s focus under the menu',
          );
          closeMenu();
          await settle(tester);
          expect(asked, [frame(rect)]);
          expect(app.focusedPaneId, viewer.id);
          await tester.pump(const Duration(milliseconds: 300));
        },
        skip: !RuntimePlatform.isLinux && !RuntimePlatform.isWindows,
      );

      testWidgets('macOS keeps its keymap natively and is told no page keys', (
        tester,
      ) async {
        await withTerminalFocused(tester, keymap: pageBindings());
        expect(pageKeysSent, isEmpty);
        await tester.pump(const Duration(milliseconds: 300));
      }, skip: !RuntimePlatform.isMacOS);
    });
  });
}
