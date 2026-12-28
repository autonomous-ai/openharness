import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/core/models.dart';
import 'package:harness/settings/sections/chief_section.dart';
import 'package:harness/settings/settings_screen.dart';
import 'package:harness/shared/theme/app_theme.dart';
import 'package:harness/shared/widgets/app_menu.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/chief_settings.dart';
import 'package:harness/state/dial_status.dart';
import 'package:harness/ws/ws_conn.dart';

import 'devices_lock_test.dart' show FakePoster, FakeSessionLock;
import 'swarm_state_test.dart' show createApp;

class _Host extends WsConn {
  _Host(String id)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final requests = <Map<String, dynamic>>[];
  String? refusal;
  Duration? lastTimeout;
  Map<String, dynamic>? reply;
  Completer<Map<String, dynamic>>? held;
  final settings = <String, dynamic>{
    'revision': 7,
    'modes': {'alerts': 'ask', 'followups': 'recommend', 'replies': 'act'},
    'preferences': [
      {'id': 'summary', 'text': 'Keep summaries short.'},
    ],
    'history': [
      {'id': 'h2', 'text': 'Wait for the tests before following up.'},
      {'id': 'h1', 'text': 'Save the update for tomorrow.'},
    ],
  };

  Map<String, dynamic> get snapshot => {'ok': true, 'chief': settings};

  @override
  bool get isReady => true;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    lastTimeout = timeout;
    requests.add({'type': type, ...payload});
    if (refusal case final code?) {
      throw WsRequestFailure(responseType: '${type}_result', code: code);
    }
    return held?.future ?? reply ?? snapshot;
  }
}

Map<String, dynamic> _request(Map<String, Object> op) => {
  'type': 'harness_device_settings',
  'id': 'chief',
  'patch': {'chief': op},
};

Future<AppNotifier> _open(
  WidgetTester tester,
  Map<String, _Host> hosts, {
  String? pro,
  FakeSessionLock? lock,
}) async {
  final app = createApp(connected: true, connectionForTest: (id) => hosts[id]!);
  addTearDown(() async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });
  app.currentUser = const CurrentUserProfile(id: 'a', email: 'a@example.test');
  app.machineStates['m']!.localOnly = true;
  for (final id in hosts.keys.where((id) => id != 'm')) {
    app.machineStates[id] =
        MachineState(
            Machine.fromJson({
              'machineId': id,
              'name': id,
              'shared': id == 'Shared',
              if (id == 'Guest') 'share': {'via': 'email'},
              if (id == 'Team') 'sessionKind': 'team',
            }),
          )
          ..nodeOnline = id != 'Offline'
          ..connectionStatus = ConnectionStatus.connected;
  }
  app.notifyListeners();
  if (pro != null) {
    app.deviceHosts.receive(
      pro,
      const DialStatus(attached: true, board: 'pro'),
    );
  }
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(1100, 820);
  addTearDown(tester.view.reset);
  if (lock == null) {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(brightness: Brightness.light),
        home: BrightnessScope(child: SettingsScreen(notifier: app)),
      ),
    );
  } else {
    app.status = AppStatus.authenticated;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWith((ref) => app)],
        child: HarnessApp(
          sessionLock: lock,
          devicesLock: FakePoster(),
          authenticatedScreen: (_) => SettingsScreen(notifier: app),
        ),
      ),
    );
  }
  await tester.pumpAndSettle();
  expect(find.text('Chief'), findsOneWidget);
  await tester.tap(find.text('Chief'));
  await tester.pumpAndSettle();
  return app;
}

Finder get _question => find.descendant(
  of: find.byType(ChiefSection),
  matching: find.byType(TextField),
);

Future<void> _ask(WidgetTester tester, String question) async {
  await tester.enterText(_question, question);
  await tester.pump();
  await tester.tap(find.text('Ask Chief'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('Test help requires its own grant on the selected computer', (
    tester,
  ) async {
    final host = _Host('m');
    host.settings['modes']['testHelp'] = 'ask';
    await _open(tester, {'m': host});
    await tester.ensureVisible(find.text('Test help'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Show repeated test failures'), findsOneWidget);
    await tester.tap(find.text('Ask').last);
    await tester.pumpAndSettle();
    expect(find.textContaining('compare settings'), findsOneWidget);
    host.settings['revision'] = 8;
    host.settings['modes']['testHelp'] = 'act';
    await tester.tap(find.text('Act').hitTestable().last);
    await tester.pumpAndSettle();
    expect(
      host.requests.last,
      _request({
        'op': 'mode',
        'category': 'testHelp',
        'mode': 'act',
        'revision': 7,
      }),
    );
    expect(find.text('Follow-ups'), findsOneWidget);
    expect(find.textContaining('compare settings'), findsOneWidget);
    await tester.tap(find.text('Act').last);
    await tester.pumpAndSettle();
    host.settings['revision'] = 9;
    host.settings['modes']['testHelp'] = 'ask';
    await tester.tap(find.text('Ask').hitTestable().last);
    await tester.pumpAndSettle();
    expect(
      host.requests.last,
      _request({
        'op': 'mode',
        'category': 'testHelp',
        'mode': 'ask',
        'revision': 8,
      }),
    );
    expect(find.textContaining('Show repeated test failures'), findsOneWidget);
  }, variant: TargetPlatformVariant.desktop());

  testWidgets('an older computer keeps the explicit Follow-ups control alone', (
    tester,
  ) async {
    await _open(tester, {'m': _Host('m')});
    expect(find.text('Test help'), findsNothing);
    expect(find.text('Follow-ups'), findsOneWidget);
  });

  testWidgets(
    'Ask Chief reads one project answer on the chosen computer without a Pro',
    (tester) async {
      final local = _Host('m');
      final studio = _Host('Studio');
      await _open(tester, {'m': local, 'Studio': studio});
      await tester.tap(find.text('Test host'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Studio'));
      await tester.pumpAndSettle();
      expect(find.text('Ask about a project'), findsOneWidget);
      expect(
        find.bySemanticsLabel(RegExp('Question for Chief')),
        findsOneWidget,
      );
      expect(find.textContaining('Read-only'), findsOneWidget);
      studio.held = Completer();
      await _ask(tester, '  What blocked Orchard?  ');
      expect(find.text('Asking…'), findsOneWidget);
      expect(find.text('Saving…'), findsNothing);
      expect(find.text('Keep summaries short.'), findsOneWidget);
      await tester.tap(find.text('Asking…'));
      await tester.pump();
      expect(studio.lastTimeout, const Duration(seconds: 12));
      expect(studio.requests, [
        _request({'op': 'get'}),
        _request({'op': 'ask', 'text': 'What blocked Orchard?'}),
      ]);
      studio.held!.complete({
        'ok': true,
        'answer': 'Orchard needs a test fixture.',
      });
      studio.held = null;
      await tester.pumpAndSettle();
      expect(find.text('Orchard needs a test fixture.'), findsOneWidget);
      expect(find.text('Recent decisions'), findsOneWidget);
      expect(studio.requests, hasLength(2));
      expect(local.requests, [
        _request({'op': 'get'}),
      ]);

      // Asking must leave the original editable revision in place.
      await tester.tap(find.text('Ask'));
      await tester.pumpAndSettle();
      studio.settings['revision'] = 8;
      await tester.tap(find.text('Recommend').hitTestable().last);
      await tester.pumpAndSettle();
      expect(
        studio.requests.last,
        _request({
          'op': 'mode',
          'category': 'alerts',
          'mode': 'recommend',
          'revision': 7,
        }),
      );
      expect(studio.requests, hasLength(3));
    },
    variant: TargetPlatformVariant.desktop(),
  );

  testWidgets(
    'a project question cannot become a settings read or edit on failure',
    (tester) async {
      final host = _Host('m');
      await _open(tester, {'m': host});
      const text = 'Who needs a decision?';
      host.reply = {'error': 'CHIEF_UNAVAILABLE'};
      await _ask(tester, text);
      expect(find.textContaining('Chief is unavailable'), findsOneWidget);
      expect(find.text(text), findsOneWidget);
      for (final bad in [
        {'error': 'CHIEF_CHANGED', 'answer': 'Hidden'},
        {'answer': 'Hidden'},
        {'ok': true, 'answer': '   '},
        {
          'ok': true,
          'answer': ['Hidden'],
        },
        {'ok': true, 'answer': 'Hidden' * 350},
      ]) {
        host.reply = bad;
        await tester.tap(find.text('Ask Chief'));
        await tester.pumpAndSettle();
        expect(find.textContaining('Hidden'), findsNothing);
        expect(find.textContaining('Try again'), findsOneWidget);
        expect(find.text('Keep summaries short.'), findsOneWidget);
      }
      host.refusal = 'private details';
      await tester.tap(find.text('Ask Chief'));
      await tester.pumpAndSettle();
      expect(find.textContaining('private details'), findsNothing);
      expect(find.textContaining('Try again'), findsOneWidget);
      expect(
        host.requests.skip(1),
        everyElement(_request({'op': 'ask', 'text': text})),
      );
      expect(host.requests, hasLength(8));
    },
  );

  testWidgets(
    'Enter asks a bounded question once and a late timeout cannot replace its retry',
    (tester) async {
      final host = _Host('m');
      await _open(tester, {'m': host});
      for (final invalid in ['   ', 'x' * 1601, '𝄞' * 801]) {
        await tester.enterText(_question, invalid);
        await tester.testTextInput.receiveAction(TextInputAction.done);
        await tester.pumpAndSettle();
        expect(host.requests, hasLength(1));
      }
      final late = host.held = Completer<Map<String, dynamic>>();
      final longest = 'x' * 1600;
      await tester.enterText(_question, longest);
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pump();
      expect(host.requests.last, _request({'op': 'ask', 'text': longest}));
      await tester.pump(const Duration(seconds: 12));
      await tester.pumpAndSettle();
      expect(find.textContaining('Try again'), findsOneWidget);
      expect(find.text('Keep summaries short.'), findsOneWidget);
      host.held = null;
      host.reply = {'ok': true, 'answer': 'a' * 210};
      await tester.tap(find.text('Ask Chief'));
      await tester.pumpAndSettle();
      late.complete({'ok': true, 'answer': 'Late result'});
      await tester.pump();
      expect(find.text('Late result'), findsNothing);
      expect(find.text('a' * 210), findsOneWidget);
      expect(host.requests, hasLength(3));
      await tester.enterText(_question, 'Another project?');
      await tester.pump();
      expect(find.text('a' * 210), findsNothing);
    },
  );

  testWidgets('switching computers drops the question and never forwards it', (
    tester,
  ) async {
    final local = _Host('m');
    final studio = _Host('Studio');
    await _open(tester, {'m': local, 'Studio': studio});
    local.held = Completer();
    await _ask(tester, 'Where is Orchard?');
    await tester.tap(find.text('Test host'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Studio'));
    await tester.pumpAndSettle();
    expect(find.text('Where is Orchard?'), findsNothing);
    studio.reply = {'ok': true, 'answer': 'Juniper is ready.'};
    await _ask(tester, 'How is Juniper?');
    local.held!.complete({'ok': true, 'answer': 'Orchard is ready.'});
    await tester.pumpAndSettle();
    expect(find.text('Orchard is ready.'), findsNothing);
    expect(find.text('Juniper is ready.'), findsOneWidget);
    expect(studio.requests, [
      _request({'op': 'get'}),
      _request({'op': 'ask', 'text': 'How is Juniper?'}),
    ]);
    await tester.tap(find.text('About'));
    await tester.pumpAndSettle();
    studio.reply = null;
    local.held = null;
    await tester.tap(find.text('Chief'));
    await tester.pumpAndSettle();
    expect(find.text('How is Juniper?'), findsNothing);
    expect(find.text('Juniper is ready.'), findsNothing);
  });

  testWidgets(
    'a changed connection cannot keep a question or deliver its answer',
    (tester) async {
      final first = _Host('m');
      final hosts = {'m': first};
      await _open(tester, hosts);
      first.held = Completer();
      await _ask(tester, 'Where is Orchard?');
      final replacement = hosts['m'] = _Host('m');
      first.held!.complete({'ok': true, 'answer': 'Late result'});
      await tester.pumpAndSettle();
      expect(find.text('Late result'), findsNothing);
      expect(find.text('Where is Orchard?'), findsNothing);
      expect(find.textContaining('Reconnect'), findsOneWidget);
      expect(replacement.requests, isEmpty);
    },
  );

  testWidgets(
    'a lock invalidates the read even if unlocked before it finishes',
    (tester) async {
      final local = _Host('m');
      final lock = FakeSessionLock(true);
      final app = await _open(tester, {'m': local}, lock: lock);
      expect(_question, findsNothing);
      await expectLater(
        app.askChief('m', 'Orchard?'),
        throwsA(ChiefFailure.unavailable),
      );
      expect(local.requests, isEmpty);
      lock.unlock();
      await tester.pumpAndSettle();
      expect(_question, findsOneWidget);
      local.held = Completer();
      final result = app.askChief('m', 'Orchard?');
      lock.lock();
      lock.unlock();
      await tester.pump();
      local.held!.complete({'ok': true, 'answer': 'Late result'});
      await expectLater(result, throwsA(ChiefFailure.unavailable));
    },
  );

  testWidgets('each Chief mode explains its own effect before selection', (
    tester,
  ) async {
    final local = _Host('m');
    await _open(tester, {'m': local});
    for (final (mode, details) in [
      (
        'Ask',
        [
          'Keep the usual local order.',
          'Rank waiting decisions.',
          'Rank decisions and quietly group routine results. Questions stay visible.',
        ],
      ),
      (
        'Recommend',
        [
          'You choose the wording.',
          'Draft a status check. You press Send.',
          'Send one session a fixed status check only on your exact request.',
        ],
      ),
      (
        'Act',
        [
          'You choose the wording.',
          'Offer a draft when you open a question.',
          'Say “Reply, …” to send your exact words to the selected question.',
        ],
      ),
    ]) {
      await tester.tap(find.text(mode));
      await tester.pumpAndSettle();
      for (final detail in details) {
        final line = find.descendant(
          of: find.byType(AppMenuItem),
          matching: find.text(detail),
        );
        expect(line, findsOneWidget);
        expect(
          tester.renderObject<RenderParagraph>(line).didExceedMaxLines,
          isFalse,
        );
      }
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
    }
    expect(local.requests, [
      _request({'op': 'get'}),
    ]);
  });

  testWidgets(
    'locking clears the question and rejects replies even after unlock',
    (tester) async {
      final local = _Host('m');
      final lock = FakeSessionLock(false);
      await _open(tester, {'m': local}, lock: lock);
      local.held = Completer();
      await _ask(tester, 'What blocked Orchard?');
      lock.lock();
      await tester.pumpAndSettle();
      expect(_question, findsNothing);
      expect(find.text('What blocked Orchard?'), findsNothing);
      lock.unlock();
      await tester.pumpAndSettle();
      local.held!.complete({'ok': true, 'answer': 'Late result'});
      await tester.pumpAndSettle();
      expect(find.text('Late result'), findsNothing);
      expect(find.text('What blocked Orchard?'), findsNothing);
      expect(_question, findsOneWidget);
      expect(find.text('Keep summaries short.'), findsOneWidget);
      expect(local.requests, hasLength(2));
    },
  );

  testWidgets(
    'Chief finds the paired computer and edits only its current revision',
    (tester) async {
      final local = _Host('m')..refusal = 'CHIEF_UNAVAILABLE';
      final pro = _Host('Studio');
      final excluded = [
        'Shared',
        'Guest',
        'Team',
        'Offline',
      ].map(_Host.new).toList();
      final app = await _open(tester, {
        'm': local,
        for (final host in excluded) host.machineId: host,
        'Studio': pro,
      });
      expect(find.text('Studio'), findsOneWidget);
      expect(find.text('Keep summaries short.'), findsOneWidget);
      expect(
        tester
            .getTopLeft(find.text('Wait for the tests before following up.'))
            .dy,
        lessThan(
          tester.getTopLeft(find.text('Save the update for tomorrow.')).dy,
        ),
      );
      expect(pro.requests, [
        _request({'op': 'get'}),
      ]);

      await tester.tap(find.text('Ask'));
      await tester.pumpAndSettle();
      pro.settings['revision'] = 8;
      pro.settings['modes']['alerts'] = 'recommend';
      await tester.tap(find.text('Recommend').hitTestable().last);
      await tester.pumpAndSettle();
      expect(
        pro.requests.last,
        _request({
          'op': 'mode',
          'category': 'alerts',
          'mode': 'recommend',
          'revision': 7,
        }),
      );
      expect(find.text('Recommend'), findsNWidgets(2));
      expect(find.text('Forget'), findsNWidgets(3));
      await tester.tap(find.text('Forget').first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(pro.requests, hasLength(2));
      await tester.tap(find.text('Forget').first);
      await tester.pumpAndSettle();
      pro.settings['revision'] = 9;
      pro.settings['preferences'] = [];
      await tester.tap(find.text('Forget').hitTestable().last);
      await tester.pumpAndSettle();
      expect(
        pro.requests.last,
        _request({'op': 'forget', 'id': 'summary', 'revision': 8}),
      );
      expect(find.text('Keep summaries short.'), findsNothing);
      expect(find.text('Personal preferences'), findsNothing);
      expect(find.text('Recent decisions'), findsOneWidget);
      await tester.tap(find.text('Forget').first);
      await tester.pumpAndSettle();
      expect(find.text('Forget decision?'), findsOneWidget);
      pro.settings['revision'] = 10;
      pro.settings['history'].removeAt(0);
      await tester.tap(find.text('Forget').hitTestable().last);
      await tester.pumpAndSettle();
      expect(
        pro.requests.last,
        _request({'op': 'forget', 'id': 'h2', 'revision': 9}),
      );
      expect(
        find.text('Wait for the tests before following up.'),
        findsNothing,
      );
      expect(find.text('Save the update for tomorrow.'), findsOneWidget);
      expect(local.requests, [
        _request({'op': 'get'}),
      ]);
      for (final host in excluded) {
        await expectLater(
          app.askChief(host.machineId, 'Orchard?'),
          throwsA(ChiefFailure.offline),
        );
        await expectLater(
          app.chiefRequest(host.machineId, {'op': 'get'}),
          throwsA(ChiefFailure.offline),
        );
        expect(host.requests, isEmpty);
      }
    },
    variant: TargetPlatformVariant.desktop(),
  );

  testWidgets(
    'Chief prefers the attached Pro and never reroutes a refused edit',
    (tester) async {
      final local = _Host('m');
      final pro = _Host('Studio');
      await _open(tester, {'m': local, 'Studio': pro}, pro: 'Studio');
      expect(local.requests, isEmpty);
      expect(find.text('Studio'), findsOneWidget);
      await tester.tap(find.text('Recommend'));
      await tester.pumpAndSettle();
      pro.held = Completer();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(
        pro.requests.last,
        _request({
          'op': 'mode',
          'category': 'followups',
          'mode': 'act',
          'revision': 7,
        }),
      );
      expect(find.text('Saving…'), findsOneWidget);
      expect(
        tester
            .widget<TextButton>(find.widgetWithText(TextButton, 'Forget').first)
            .onPressed,
        isNull,
      );
      expect(local.requests, isEmpty);

      pro.settings['revision'] = 8;
      pro.settings['history'] = [];
      pro.held!.complete({'error': 'CHIEF_CHANGED'});
      pro.held = null;
      await tester.pumpAndSettle();
      expect(find.textContaining('Chief changed'), findsOneWidget);
      expect(pro.requests.last, _request({'op': 'get'}));
      expect(find.text('Recent decisions'), findsNothing);
      expect(find.text('Forget'), findsOneWidget);

      await tester.tap(find.text('Studio'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Test host'));
      await tester.pumpAndSettle();
      expect(local.requests, [
        _request({'op': 'get'}),
      ]);
      expect(find.text('Recent decisions'), findsOneWidget);
      expect(pro.requests, hasLength(3));
    },
  );

  testWidgets(
    'Chief drops an offline snapshot and ignores a late reply across sign-in',
    (tester) async {
      final host = _Host('m');
      final app = await _open(tester, {'m': host});
      final machine = app.machineStates['m']!;
      expect(find.text('Keep summaries short.'), findsOneWidget);
      machine.nodeOnline = false;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(find.text('Keep summaries short.'), findsNothing);
      expect(find.textContaining('Reconnect'), findsOneWidget);
      machine.nodeOnline = true;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(host.requests, hasLength(1));
      host.held = Completer();
      await tester.tap(find.text('Refresh'));
      await tester.pump();
      expect(host.requests, hasLength(2));
      expect(find.bySemanticsLabel('Loading Chief'), findsOneWidget);
      app.currentUser = const CurrentUserProfile(
        id: 'b',
        email: 'b@example.test',
      );
      host.held!.complete(host.snapshot);
      await tester.pumpAndSettle();
      expect(find.text('Keep summaries short.'), findsNothing);
      expect(find.text('Forget'), findsNothing);
    },
  );

  testWidgets('a late Forget confirmation cannot edit a replacement computer', (
    tester,
  ) async {
    final host = _Host('m');
    final app = await _open(tester, {'m': host});
    await tester.tap(find.text('Forget').first);
    await tester.pumpAndSettle();
    app.machineStates['m'] = MachineState(app.machineStates['m']!.machine)
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected;
    app.notifyListeners();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Forget').hitTestable().last);
    await tester.pumpAndSettle();
    expect(host.requests, [
      _request({'op': 'get'}),
    ]);
    expect(find.text('Keep summaries short.'), findsNothing);
  });

  testWidgets(
    'an edit interrupted by reconnect needs a fresh read and is never replayed',
    (tester) async {
      final first = _Host('m');
      final connections = {'m': first};
      await _open(tester, connections);
      first.held = Completer();
      await tester.tap(find.text('Act'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Ask').hitTestable().last);
      await tester.pumpAndSettle();
      expect(
        first.requests.last,
        _request({
          'op': 'mode',
          'category': 'replies',
          'mode': 'ask',
          'revision': 7,
        }),
      );
      final replacement = connections['m'] = _Host('m');
      first.settings['revision'] = 8;
      first.settings['modes']['replies'] = 'ask';
      first.held!.complete(first.snapshot);
      await tester.pumpAndSettle();
      expect(find.textContaining('Reconnect'), findsOneWidget);
      expect(find.text('Keep summaries short.'), findsNothing);
      expect(replacement.requests, isEmpty);
      await tester.tap(find.text('Refresh'));
      await tester.pumpAndSettle();
      expect(replacement.requests, [
        _request({'op': 'get'}),
      ]);
      expect(find.text('Act'), findsOneWidget);
    },
  );

  testWidgets(
    'unpaired computers can be refreshed without exposing a host error',
    (tester) async {
      final host = _Host('m')..refusal = 'CHIEF_UNAVAILABLE';
      await _open(tester, {'m': host});
      expect(find.textContaining('Chief is unavailable'), findsOneWidget);
      host.refusal = 'private details';
      await tester.tap(find.text('Refresh'));
      await tester.pumpAndSettle();
      expect(find.textContaining('private details'), findsNothing);
      expect(find.textContaining('Couldn’t confirm'), findsOneWidget);
      host.refusal = null;
      await tester.tap(find.text('Refresh'));
      await tester.pumpAndSettle();
      expect(find.text('Ask'), findsOneWidget);
    },
  );

  test('invalid modes, revisions and oversized or ambiguous entries never enable edits', () {
    final host = _Host('m');
    final preference = host.settings['preferences'].first;
    for (final change in [
      {'revision': -1},
      {
        'modes': {...host.settings['modes'] as Map, 'replies': 'unknown'},
      },
      {
        'preferences': [preference, preference],
      },
      {
        'preferences': [
          {'id': 'p', 'text': 'x' * 241},
        ],
      },
      {
        'history': [preference],
      },
      {
        'history': List.generate(21, (i) => {'id': 'h$i', 'text': 'test'}),
      },
      {
        'preferences': List.generate(33, (i) => {'id': 'p$i', 'text': 'test'}),
      },
    ]) {
      expect(
        () => ChiefSettings.fromReply({
          'ok': true,
          'chief': {...host.settings, ...change},
        }),
        throwsA(ChiefFailure.invalid),
      );
    }
  });
}
