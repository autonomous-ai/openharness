import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/settings/settings_screen.dart';
import 'package:harness/shared/theme/app_theme.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/chief_settings.dart';
import 'package:harness/state/dial_status.dart';
import 'package:harness/ws/ws_conn.dart';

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
    requests.add({'type': type, ...payload});
    if (refusal case final code?) {
      throw WsRequestFailure(responseType: '${type}_result', code: code);
    }
    return held?.future ?? snapshot;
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
  await tester.pumpWidget(
    MaterialApp(
      theme: buildAppTheme(brightness: Brightness.light),
      home: BrightnessScope(child: SettingsScreen(notifier: app)),
    ),
  );
  await tester.pumpAndSettle();
  expect(find.text('Chief'), findsOneWidget);
  await tester.tap(find.text('Chief'));
  await tester.pumpAndSettle();
  return app;
}

void main() {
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
