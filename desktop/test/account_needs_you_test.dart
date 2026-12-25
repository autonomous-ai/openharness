/// An agent at its usage limit asks its owner what to do (#5661): one entry in Needs you and one alert for each stop,
/// gone on every window once it is answered, wherever that was.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/accounts_models.dart';
import 'package:harness/core/models.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/notification_inbox.dart';
import 'package:harness/widgets/notification_inbox.dart';
import 'package:harness/ws/ws_conn.dart';

import 'notification_inbox_test.dart'
    show entryDrawn, entryWords, expectPlaceWhole, tooltipWords;
import 'swarm_state_test.dart' show createApp;

typedef _Json = Map<String, dynamic>;

/// What this computer's daemon is told, and what it answers a tap.
class _Daemon extends WsConn {
  _Daemon()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
        transportKind: WsTransportKind.localPlaintext,
        localWsUri: Uri.parse('ws://127.0.0.1:1/ws'),
      );

  final sent = <(String, _Json)>[];

  /// Its accounts, each by its id and the person's name for it, once [reading] completes.
  Map<String, String?> accounts = const {};
  Completer<void>? reading;

  /// Holds what it answers a tap, when set.
  Completer<void>? answering;

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'accounts_switch') {
      await answering?.future;
      throw WsRequestFailure(
        responseType: '${type}_result',
        code: 'STALE_STOP',
      );
    }
    if (type != 'accounts_list' || accounts.isEmpty) return const {};
    await reading?.future;
    return {
      'engines': [
        for (final engine in ['claude', 'codex'])
          {
            'engine': engine,
            'accounts': [
              for (final MapEntry(key: id, value: name) in accounts.entries)
                {'id': id, 'key': id, 'name': name, 'state': 'in'},
            ],
          },
      ],
    };
  }

  @override
  Future<bool> sendTerminalFrame(String type, _Json payload) async {
    sent.add((type, payload));
    return true;
  }
}

class _Window {
  _Window({_Daemon? daemon}) {
    app = createApp(
      connectionForTest: daemon == null ? null : (_) => daemon,
      connected: daemon != null,
      agents: 3,
    )..watchedAgents = () => const [];
    if (daemon != null) app.adoptPoolConnectionForTest('m', daemon);
    addTearDown(app.dispose);
    app.agentUnread.addListener(() {
      final token = app.agentUnread.readTokenFor('m', 'a1');
      if (token != null) _alerts.add(token);
    });
  }

  late final AppNotifier app;
  final _alerts = <String>{};

  /// How often `a1` alerted the person.
  int get alerts => _alerts.length;

  List<(String, AlertKind)> get inbox => [
    for (final each in notificationInbox(app)) (each.agentId, each.kind),
  ];

  Future<void> account(_Json? state, {String engine = 'claude'}) =>
      app.handleEventForTest('m', {
        'type': 'agent_synced',
        'payload': {
          'agent': {
            'id': 'a1',
            'name': 'Builder',
            'engine': engine,
            'terminal': {'available': true},
            'accountState': ?state,
          },
        },
      });

  Future<void> question(
    String id, {
    String words = 'What do you want to do?',
  }) => app.handleEventForTest('m', {
    'type': 'commander_question',
    'agentId': 'a1',
    'payload': {
      'requestId': id,
      'questions': [
        {
          'key': 'k',
          'q': words,
          'options': ['Stop and wait', 'Upgrade'],
        },
      ],
    },
  });

  Future<void> turnStarted() => app.handleEventForTest('m', {
    'type': 'turn_started',
    'agentId': 'a1',
    'payload': const <String, dynamic>{},
  });

  /// Its turn ended, with [payload]: empty where it went well, and where it was refused at a limit as well.
  Future<void> turnEnded([_Json payload = const {}]) => app.handleEventForTest(
    'm',
    {'type': 'turn_ended', 'agentId': 'a1', 'payload': payload},
  );

  /// The daemon's recap of the turn that ended last, which comes about 1.5 s after its end and says it is finished: so it
  /// does of a turn that the limit refused.
  Future<void> recap(String id) => app.handleEventForTest('m', {
    'type': 'turn_summary',
    'agentId': 'a1',
    'payload': {
      'summary': 'made up',
      'notification': {'id': id, 'kind': 'done'},
    },
  });

  /// A turn of its own work, from its start to its recap.
  Future<void> works(String id) async {
    await turnStarted();
    await turnEnded();
    await recap(id);
  }

  /// The person writes to it, and the turn that begins is refused at that limit: [state] is told about a second after its
  /// end, or before.
  Future<void> refusedAgain(_Json state, {bool endFirst = true}) async {
    await account(null);
    await turnStarted();
    if (endFirst) await turnEnded();
    await account(state);
    if (!endFirst) await turnEnded();
  }

  static final _row = find.byKey(const ValueKey('notification:m/a1'));

  /// Opens Needs you.
  Future<void> open(WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: NotificationInbox(
            app: app,
            onOpen: (_) async => false,
            onClose: () {},
          ),
        ),
      ),
    );
    await tester.pump();
  }

  /// What its entry says under the agent's name, in the list, its tooltip and to a screen reader.
  Future<String> said(WidgetTester tester, {String state = 'Needs you'}) async {
    // What the window reads of an agent as a frame comes waits a moment.
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump();
    final line = entryWords(tester, _row);
    final about = tooltipWords(
      tester.widget(
        find.descendant(of: _row, matching: find.byType(Tooltip)).first,
      ),
    );
    final [...need, where] = line.split(' · ');
    expect(about, ['Builder', where, ...need].join('\n'));
    expect(find.bySemanticsLabel('Builder, $state, $line'), findsOneWidget);
    return line;
  }

  Future<void> closed(String id) => app.handleEventForTest('m', {
    'type': 'commander_question_close',
    'agentId': 'a1',
    'payload': {'requestId': id},
  });
}

const _choice = <String, dynamic>{
  'show': 'choice',
  'stop': 'stop-1',
  'from': 'default',
  'to': 'work',
};
const _entry = [('a1', AlertKind.needsYou)];
const _finished = [('a1', AlertKind.done)];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('a stop is one entry and one alert, however often it is told', () async {
    final w = _Window();
    await w.account(_choice);
    expect(w.inbox, _entry);
    expect(w.alerts, 1);
    expect(notificationInbox(w.app).single.label, 'Needs you');
    await w.account(_choice);
    await w.account({..._choice, 'commands': 2});
    await w.account({..._choice, 'show': 'none'});
    await w.account({..._choice, 'show': 'refused', 'why': 'draft'});
    expect(w.inbox, _entry);
    expect(w.alerts, 1);
    await w.account({..._choice, 'stop': 'stop-2', 'from': 'lab'});
    expect(w.inbox, _entry);
    expect(w.alerts, 2);
  });

  test("its agent's word is Needs you until it is answered, read or not, and "
      'never while a switch is planned or runs (#6170)', () async {
    final w = _Window(daemon: _Daemon());
    HarnessActivity? word() => harnessActivity(w.app, 'm', 'a1');
    expect(word(), HarnessActivity.idle);
    for (final asks in <_Json>[
      _choice,
      {..._choice, 'show': 'none'},
      {..._choice, 'show': 'refused', 'why': 'went_back'},
    ]) {
      await w.account(asks);
      expect(word(), HarnessActivity.needsInput, reason: '$asks');
    }
    // Looked at, it still waits for its answer.
    w.app.readAgentNotification('m', 'a1');
    expect(w.inbox, isEmpty);
    expect(word(), HarnessActivity.needsInput);
    for (final answered in <_Json?>[
      {..._choice, 'show': 'waiting'},
      {..._choice, 'show': 'moving'},
      {..._choice, 'show': 'moved'},
      {..._choice, 'show': 'refused', 'why': 'stopped'},
      null,
    ]) {
      await w.account(_choice);
      expect(word(), HarnessActivity.needsInput);
      await w.account(answered);
      expect(word(), HarnessActivity.idle, reason: '$answered');
    }
    // A turn at work says so, whatever was asked before it.
    await w.account(_choice);
    await w.turnStarted();
    expect(word(), HarnessActivity.working);
  });

  test('it is gone on every window once it was answered on one', () async {
    for (final next in <_Json?>[
      null,
      {..._choice, 'show': 'waiting'},
      {..._choice, 'show': 'moving'},
      {..._choice, 'show': 'moved'},
    ]) {
      final windows = [_Window(), _Window()];
      for (final w in windows) {
        await w.account(_choice);
        expect(w.inbox, _entry);
        await w.account(next);
        expect(w.inbox, isEmpty, reason: '$next');
        expect(w.app.agentUnread.count, 0);
      }
    }
  });

  test('what needs no answer is no entry', () async {
    final w = _Window();
    for (final state in <_Json>[
      {'show': 'waiting', 'to': 'work'},
      {'show': 'moving', 'to': 'work'},
      {'show': 'moved', 'to': 'work', 'stop': 'stop-1'},
      {'show': 'refused', 'why': 'busy'},
      {'show': 'refused', 'why': 'stopped', 'stop': 'stop-1'},
      {'show': 'postponed', 'stop': 'stop-1'},
    ]) {
      await w.account(state);
      expect(w.inbox, isEmpty, reason: '$state');
    }
    expect(w.alerts, 0);
  });

  test('a switch that was not made asks again, with no second alert', () async {
    final w = _Window();
    await w.account(_choice);
    w.app.readAgentNotification('m', 'a1');
    expect(w.inbox, isEmpty);
    await w.account({..._choice, 'show': 'moving'});
    await w.account({..._choice, 'show': 'refused', 'why': 'went_back'});
    expect(w.inbox, _entry);
    expect(w.alerts, 1);
    // Another account is offered by then.
    await w.account({..._choice, 'show': 'moving'});
    await w.account({..._choice, 'to': 'lab'});
    expect(w.inbox, _entry);
    expect(w.alerts, 1);
  });

  test(
    'one that was opened stays read, also when its service comes back',
    () async {
      final w = _Window();
      await w.account(_choice);
      w.app.readAgentNotification('m', 'a1');
      await w.account(_choice);
      expect(w.inbox, isEmpty);
      await w.account(null);
      await w.account(_choice);
      expect(w.inbox, isEmpty);
      expect(w.alerts, 1);
    },
  );

  test('a dropped connection takes nothing away', () async {
    final w = _Window();
    await w.account(_choice);
    w.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
    expect(w.inbox, _entry);
  });

  group('with the engine\'s own question about the same limit', () {
    test('whichever comes first, it is one entry and one alert', () async {
      for (final stopFirst in [true, false]) {
        final w = _Window();
        if (stopFirst) await w.account(_choice);
        await w.question('q');
        await w.account(_choice);
        expect(w.inbox, _entry);
        expect(w.alerts, 1);
        // Closed in the terminal: the stop has still no answer.
        await w.closed('q');
        expect(w.inbox, _entry);
        await w.account(null);
        expect(w.inbox, isEmpty);
        expect(w.app.agentUnread.count, 0);
      }
    });

    test('an answer to the stop is one to it as well', () async {
      final w = _Window();
      await w.question('q');
      await w.account(_choice);
      await w.account(null);
      expect(w.inbox, isEmpty);
      expect(w.app.questionFor('m', 'a1'), isNotNull);
      await w.closed('q');
      await w.question('another');
      expect(w.inbox, _entry);
      expect(w.alerts, 2);
    });

    test('opened, neither comes back', () async {
      final w = _Window();
      await w.account(_choice);
      w.app.readAgentNotification('m', 'a1');
      await w.question('q');
      expect(w.inbox, isEmpty);
      expect(w.alerts, 1);
    });

    test('told again after a lost link, it is still the limit\'s', () async {
      final w = _Window();
      final notMade = {..._choice, 'show': 'refused', 'why': 'went_back'};
      await w.account(_choice);
      await w.question('q');
      await w.account(notMade);
      w.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
      expect(w.app.questionFor('m', 'a1'), isNull);
      await w.account(notMade);
      await w.question('q');
      expect(w.inbox, _entry);
      expect(w.alerts, 1);
      await w.account(null);
      expect(w.app.questionFor('m', 'a1'), isNotNull);
      expect(w.inbox, isEmpty);
    });
  });

  // #6147: the question alerted before the limit did, and is not told again.
  test('a limit that came while the link was lost takes the question told '
      'before it', () async {
    final w = _Window();
    await w.question('q');
    w.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
    await w.account(_choice);
    expect(w.alerts, 2);
    await w.question('q');
    expect(w.inbox, _entry);
    expect(w.alerts, 2);
    await w.account(null);
    expect(w.app.questionFor('m', 'a1'), isNotNull);
    expect(w.inbox, isEmpty);
  });

  group('a question of the agent\'s own, at a limit with no answer yet', () {
    for (final (what, goesOn) in [
      for (final why in ['went_back', 'unsure', 'draft'])
        (
          'while a switch that was not made is said ($why)',
          (_Window w) async {
            await w.account({..._choice, 'show': 'moving'});
            await w.account({..._choice, 'show': 'refused', 'why': why});
          },
        ),
      (
        'once the agent has gone on by hand',
        (_Window w) async {
          await w.turnStarted();
          await w.account({..._choice, 'commands': 1});
        },
      ),
    ]) {
      test('$what: each alerts, and stays until it is answered', () async {
        for (final isRead in [false, true]) {
          final w = _Window();
          await w.account(_choice);
          await goesOn(w);
          if (isRead) w.app.readAgentNotification('m', 'a1');
          await w.question('may it edit');
          expect(w.inbox, _entry);
          expect(w.alerts, 2);
          await w.closed('may it edit');
          expect(w.inbox, isRead ? isEmpty : _entry);
          await w.question('may it run');
          expect(w.inbox, _entry);
          expect(w.alerts, 3);
          // The limit is answered: that says nothing of this.
          await w.account(null);
          expect(w.inbox, _entry);
          expect(w.app.agentUnread.count, 1);
          await w.closed('may it run');
          expect(w.inbox, isEmpty);
          expect(w.app.agentUnread.count, 0);
        }
      });
    }

    test('heard of before the limit, it stays until it is answered', () async {
      final w = _Window();
      await w.question('may it edit');
      await w.account({..._choice, 'show': 'refused', 'why': 'went_back'});
      expect(w.inbox, _entry);
      // The limit is answered: that says nothing of this.
      await w.account(null);
      expect(w.app.questionNotificationRead('m', 'a1'), isFalse);
      expect(w.inbox, _entry);
      expect(w.alerts, 1);
      await w.closed('may it edit');
      expect(w.inbox, isEmpty);
    });

    // The agents can be listed before a daemon that started again reads the
    // question (#6147).
    test('the limit answered while the link was lost, it stays', () async {
      final w = _Window();
      await w.account(_choice);
      await w.turnStarted();
      await w.question('may it edit');
      expect(w.alerts, 2);
      w.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
      await w.account(null);
      expect(w.app.agentUnread.count, 0);
      await w.question('may it edit');
      expect(w.inbox, _entry);
    });

    test('the limit read while the link was lost reads only that', () async {
      final w = _Window();
      await w.question('may it edit');
      w.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
      await w.account({..._choice, 'show': 'refused', 'why': 'went_back'});
      expect(w.alerts, 2);
      w.app.readAgentNotification('m', 'a1');
      expect(w.inbox, isEmpty);
      await w.question('may it edit');
      expect(w.app.questionNotificationRead('m', 'a1'), isFalse);
      expect(w.inbox, _entry);
      expect(w.alerts, 3);
    });

    test('read before the limit is heard of, it does not read that', () async {
      final w = _Window();
      await w.question('may it edit');
      w.app.readAgentNotification('m', 'a1');
      await w.account({..._choice, 'show': 'refused', 'why': 'went_back'});
      expect(w.inbox, _entry);
      await w.closed('may it edit');
      expect(w.inbox, _entry);
      await w.account(null);
      expect(w.inbox, isEmpty);
    });
  });

  group('its entry says the limit first, then where', () {
    for (final (engine, lab) in [
      ('claude', 'Claude Code'),
      ('codex', 'Codex'),
    ]) {
      testWidgets('of a $lab agent, until it is answered', (tester) async {
        final w = _Window(
          daemon: _Daemon()..accounts = {'default': 'Ada', 'work': 'Work'},
        );
        const limit = 'System default hit its limit · Test host';
        await w.account(_choice, engine: engine);
        await w.open(tester);
        expect(await w.said(tester), limit);
        await w.account({
          ..._choice,
          'commands': 2,
          'resetsAt': DateTime.now()
              .add(const Duration(hours: 2))
              .millisecondsSinceEpoch,
        }, engine: engine);
        expect(await w.said(tester), limit);
        // The engine's own question is about it as well.
        await w.question('q');
        expect(await w.said(tester), limit);
        await w.account({..._choice, 'show': 'none'}, engine: engine);
        expect(
          await w.said(tester),
          'Every ${engine == 'codex' ? 'Codex' : 'Claude'} account hit its limit · Test host',
        );
        await w.account({
          ..._choice,
          'show': 'refused',
          'why': 'went_back',
        }, engine: engine);
        expect(await w.said(tester), limit);
        await w.account({
          ..._choice,
          'from': 'work',
          'stop': 'stop-2',
        }, engine: engine);
        expect(await w.said(tester), 'Work hit its limit · Test host');
        // With no other account nobody knows a name for this one.
        await w.account(
          {..._choice, 'stop': 'stop-2'}..remove('to'),
          engine: engine,
        );
        expect(await w.said(tester), '$lab hit its limit · Test host');
      });
    }

    testWidgets('before its name is known it is this account', (tester) async {
      final reading = Completer<void>();
      final w = _Window(
        daemon: _Daemon()
          ..accounts = {'default': null}
          ..reading = reading,
      );
      await w.account(_choice);
      await w.open(tester);
      expect(await w.said(tester), 'This account hit its limit · Test host');
      reading.complete();
      expect(await w.said(tester), 'System default hit its limit · Test host');
    });

    testWidgets('a long one is cut at its end', (tester) async {
      final name = 'The account of the lab ' * 6;
      final w = _Window(
        daemon: _Daemon()..accounts = {'default': null, 'long': name},
      );
      await w.account({..._choice, 'from': 'long'});
      await w.open(tester);
      final line = await w.said(tester);
      expect(line, endsWith(' hit its limit · Test host'));
      final need = entryDrawn(tester, _Window._row).need!;
      expect(need.didExceedMaxLines, isTrue);
      expect(need.overflow, TextOverflow.ellipsis);
      expectPlaceWhole(tester, _Window._row, ' · Test host');
    });

    testWidgets('a question at no limit says its own words', (tester) async {
      final w = _Window(daemon: _Daemon());
      await w.account(null);
      await w.question('q');
      await w.open(tester);
      expect(await w.said(tester), 'What do you want to do? · Test host');
    });
  });

  group('with a question of the agent\'s own as well, its entry says', () {
    const limit = 'System default hit its limit · Test host';
    const question = 'May it edit login.ts? · Test host';
    final notMade = {..._choice, 'show': 'refused', 'why': 'went_back'};
    _Window window() =>
        _Window(daemon: _Daemon()..accounts = {'default': null});

    testWidgets('the question, and the limit once that is answered', (
      tester,
    ) async {
      final w = window();
      await w.account(_choice);
      await w.open(tester);
      expect(await w.said(tester), limit);
      await w.account({..._choice, 'show': 'moving'});
      await w.account(notMade);
      expect(await w.said(tester), limit);
      await w.question('edit', words: 'May it edit login.ts?');
      expect(await w.said(tester), question);
      await w.account({...notMade, 'commands': 1});
      expect(await w.said(tester), question);
      await w.closed('edit');
      expect(await w.said(tester), limit);
      await w.question('run', words: 'May it run the tests?');
      expect(await w.said(tester), 'May it run the tests? · Test host');
      // The limit is answered: that says nothing of this.
      await w.account(null);
      expect(await w.said(tester), 'May it run the tests? · Test host');
    });

    testWidgets('the question also where a window hears of that first', (
      tester,
    ) async {
      final w = window();
      await w.question('edit', words: 'May it edit login.ts?');
      await w.account(notMade);
      await w.open(tester);
      expect(await w.said(tester), question);
      expect(w.alerts, 1);
      await w.account(null);
      expect(await w.said(tester), question);
    });

    testWidgets('the limit while the link is lost, then the question again', (
      tester,
    ) async {
      final w = window();
      await w.account(_choice);
      await w.account({..._choice, 'show': 'moving'});
      await w.account(notMade);
      await w.question('edit', words: 'May it edit login.ts?');
      await w.open(tester);
      expect(await w.said(tester), question);
      w.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      // Once the drop has outlasted the hold, it can't be opened, and says what it needs all the same.
      await tester.pump(AppNotifier.reachHold);
      expect(await w.said(tester, state: 'Needs you · Offline'), limit);
      expect(tester.widget<InkWell>(_Window._row).onTap, isNull);
      w.app.machineStates['m']!
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected;
      await w.account(notMade);
      await w.question('edit', words: 'May it edit login.ts?');
      expect(await w.said(tester), question);
    });

    testWidgets('the limit, where the question is the limit\'s own', (
      tester,
    ) async {
      final w = window();
      await w.question('q');
      await w.account(_choice);
      await w.open(tester);
      expect(await w.said(tester), limit);
      await w.account(notMade);
      expect(await w.said(tester), limit);
    });

    testWidgets('the limit, where the question was read already', (
      tester,
    ) async {
      final w = window();
      await w.account(_choice);
      await w.account({..._choice, 'show': 'moving'});
      await w.account(notMade);
      await w.question('edit', words: 'May it edit login.ts?');
      w.app.readAgentNotification('m', 'a1');
      await w.account({..._choice, 'show': 'moving'});
      expect(w.inbox, isEmpty);
      await w.account(notMade);
      await w.open(tester);
      expect(w.app.questionFor('m', 'a1'), isNotNull);
      expect(await w.said(tester), limit);
    });
  });

  group('a turn refused again at the same limit', () {
    final resetsAt = DateTime.now()
        .add(const Duration(hours: 2))
        .millisecondsSinceEpoch;
    _Json at(int stop, {bool alone = false}) =>
        {..._choice, 'stop': 'stop-$stop', 'resetsAt': resetsAt}
          ..removeWhere((key, _) => alone && key == 'to');

    for (final alone in [true, false]) {
      test(
        'is its entry again and no alert, ${alone ? 'with one account' : 'with several'}',
        () async {
          for (final (what, then) in <(String, Future<void> Function(_Window))>[
            ('unread', (w) async {}),
            ('read', (w) async => w.app.readAgentNotification('m', 'a1')),
            ('answered', (w) => w.account(null)),
          ]) {
            final w = _Window();
            await w.account(at(1, alone: alone));
            // Its own end, also where that is heard last.
            await w.turnEnded();
            for (final stop in [2, 3, 4]) {
              await then(w);
              await w.refusedAgain(
                at(stop, alone: alone),
                endFirst: stop.isEven,
              );
              expect(w.inbox, _entry, reason: '$what, $stop');
              expect(w.alerts, 1, reason: '$what, $stop');
            }
            await w.account(null);
            expect(w.inbox, isEmpty);
            expect(w.app.agentUnread.count, 0);
          }
        },
      );
    }

    test('nor does one that nothing was told between, or that ended in another way', () async {
      final w = _Window();
      await w.account(at(1));
      await w.account(at(2));
      for (final end in <_Json>[
        {'aborted': true},
        {'error': 'made up'},
      ]) {
        await w.turnStarted();
        await w.turnEnded(end);
      }
      // A subagent's end and a turn of the history say nothing of this one.
      for (final each in ['subagent', 'replay']) {
        await w.app.handleEventForTest('m', {
          'type': 'turn_ended',
          'agentId': 'a1',
          each: true,
          'payload': const <String, dynamic>{},
        });
      }
      await w.refusedAgain(at(3));
      expect(w.inbox, _entry);
      expect(w.alerts, 1);
    });

    test('alerts after a turn that ended well', () async {
      final w = _Window();
      await w.account(at(1));
      await w.account(null);
      await w.turnStarted();
      await w.turnEnded();
      await w.refusedAgain(at(2));
      expect(w.alerts, 2);
      await w.refusedAgain(at(3));
      expect(w.inbox, _entry);
      expect(w.alerts, 2);
    });

    test(
      'at another limit it alerts: another account\'s, or another reset',
      () async {
        final w = _Window();
        await w.account(at(1));
        await w.refusedAgain({...at(2), 'from': 'work', 'to': 'default'});
        expect(w.alerts, 2);
        await w.refusedAgain({
          ...at(3),
          'from': 'work',
          'resetsAt': resetsAt + const Duration(days: 4).inMilliseconds,
        });
        expect(w.inbox, _entry);
        expect(w.alerts, 3);
      },
    );

    test(
      'a switch that was not made for want of room is no other limit',
      () async {
        final w = _Window();
        await w.account(at(1));
        await w.account({
          ...at(1),
          'show': 'refused',
          'why': 'no_room',
          'resetsAt': resetsAt + 1000,
        });
        await w.refusedAgain(at(2));
        expect(w.alerts, 1);
      },
    );

    test('nor does the engine\'s menu for it, whichever comes first', () async {
      for (final stopFirst in [true, false]) {
        final w = _Window();
        // Its id is made of its words, which say the same reset.
        await w.account(at(1));
        await w.question('menu');
        for (final stop in [2, 3]) {
          await w.closed('menu');
          await w.turnStarted();
          await w.account(null);
          if (stopFirst) await w.account(at(stop));
          await w.question('menu');
          await w.turnEnded();
          await w.account(at(stop));
          expect(w.inbox, _entry);
          expect(w.alerts, 1, reason: 'the menu $stop, $stopFirst');
        }
        // What the agent asks for itself is news.
        await w.closed('menu');
        await w.turnStarted();
        await w.question('may it edit');
        expect(w.alerts, 2);
      }
    });

    test('a window opened since alerts once', () async {
      final w = _Window();
      await w.account(null);
      await w.refusedAgain(at(2));
      await w.refusedAgain(at(3));
      expect(w.inbox, _entry);
      expect(w.alerts, 1);
    });
  });

  group('the recap of the turn that the limit refused', () {
    final alone = {..._choice}..remove('to');
    for (final (what, engine, limit) in [
      ('Claude Code', 'claude', _choice),
      ('Claude Code with one account', 'claude', alone),
      ('Codex', 'codex', _choice),
      ('Codex with one account', 'codex', alone),
    ]) {
      test('is no Done, and the next turn\'s is: $what', () async {
        for (final isRead in [false, true]) {
          final w = _Window();
          await w.turnStarted();
          await w.turnEnded();
          await w.account(limit, engine: engine);
          if (isRead) w.app.readAgentNotification('m', 'a1');
          await w.recap('refused');
          expect(w.inbox, isRead ? isEmpty : _entry);
          expect(w.alerts, 1);
          await w.account(null, engine: engine);
          expect(w.inbox, isEmpty);
          expect(w.app.agentUnread.count, 0);
          await w.works('next');
          expect(w.inbox, _finished);
          expect(w.alerts, 2);
        }
      });
    }

    test('is none after an answer that was faster', () async {
      for (final answer in <_Json?>[
        null,
        {..._choice, 'show': 'moving'},
        {..._choice, 'show': 'moved'},
      ]) {
        final w = _Window();
        await w.account(_choice);
        await w.account(answer);
        await w.recap('refused');
        expect(w.inbox, isEmpty, reason: '$answer');
        expect(w.alerts, 1, reason: '$answer');
        // It goes on, on the other account as well.
        await w.works('next');
        expect(w.inbox, _finished, reason: '$answer');
      }
    });

    test('heard before the limit, leaves nothing after the answer', () async {
      final w = _Window();
      await w.turnStarted();
      await w.turnEnded();
      await w.recap('refused');
      expect(w.inbox, _finished);
      await w.account(_choice);
      expect(w.inbox, _entry);
      expect(w.alerts, 2);
      // The same limit refuses the next one: no alert of its own takes that Done away.
      await w.account(null);
      await w.works('refused again');
      await w.account({..._choice, 'stop': 'stop-2'});
      expect(w.inbox, _entry);
      await w.account(null);
      expect(w.inbox, isEmpty);
      expect(w.app.agentUnread.count, 0);
    });

    test('is none for each turn that the same limit refuses', () async {
      final w = _Window();
      await w.account(_choice);
      await w.recap('refused');
      for (final stop in [2, 3]) {
        await w.refusedAgain({..._choice, 'stop': 'stop-$stop'});
        await w.recap('refused $stop');
        expect(w.inbox, _entry);
        expect(w.alerts, 1);
      }
      await w.account(null);
      expect(w.inbox, isEmpty);
    });

    test(
      'is the only one: a turn since is told, with the limit still open',
      () async {
        final turns = <String, Future<void> Function(_Window)>{
          'began here': (w) => w.turnStarted(),
          'was picked up midway': (w) => w.app.handleEventForTest('m', {
            'type': 'turn_started',
            'agentId': 'a1',
            'replay': true,
            'payload': const <String, dynamic>{},
          }),
          'began while the link was lost': (w) async {
            w.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
            w.app.connectionStatusForTest('m', ConnectionStatus.connected);
            await w.account(_choice);
          },
        };
        for (final MapEntry(key: what, value: begins) in turns.entries) {
          final w = _Window(daemon: _Daemon());
          await w.account(_choice);
          await w.recap('refused');
          expect(w.alerts, 1);
          await begins(w);
          await w.turnEnded();
          await w.recap('done');
          expect(w.alerts, 2, reason: what);
          await w.account(null);
          expect(w.inbox, _finished, reason: what);
        }
      },
    );
  });

  test('a Codex agent asks as well, with no word of a switch', () async {
    final rows = <Object>[];
    for (final engine in ['codex', 'claude']) {
      final w = _Window();
      await w.account(_choice, engine: engine);
      expect(w.inbox, _entry);
      expect(w.alerts, 1);
      final row = notificationInbox(w.app).single;
      rows.add((row.title, row.detail, row.label));
      expect('${rows.last}', isNot(contains('witch')));
      await w.account(null, engine: engine);
      expect(w.inbox, isEmpty);
    }
    expect(rows.first, rows.last);
  });

  test('an agent of someone else\'s is nothing for this person', () async {
    final w = _Window();
    w.app.machineStates['m']!.machine = const Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      machineShare: MachineShare(
        ownerName: 'Grace',
        ownerEmail: 'grace@example.invalid',
        via: 'email',
        added: true,
      ),
    );
    await w.account(_choice);
    expect(w.inbox, isEmpty);
    expect(w.alerts, 0);
    // Told of no limit, the window says what it always said.
    await w.recap('refused');
    expect(w.alerts, 1);
  });

  test(
    'a tap that finds the limit over takes the entry with the line',
    () async {
      final w = _Window(daemon: _Daemon());
      await w.account(_choice);
      expect(w.inbox, _entry);
      final accounts = w.app.accounts;
      await accounts.answer(accounts.choice('m', 'a1')!, SwitchTap.dismiss);
      expect(w.inbox, isEmpty);
      await w.account(_choice);
      expect(w.inbox, isEmpty);
      expect(w.alerts, 1);
    },
  );

  test(
    'one that finds the same limit asked about in another way leaves its entry',
    () async {
      for (final frameFirst in [true, false]) {
        final daemon = _Daemon()..answering = Completer();
        final w = _Window(daemon: daemon);
        await w.account(_choice);
        final accounts = w.app.accounts;
        final tap = accounts.answer(accounts.choice('m', 'a1')!, SwitchTap.go);
        final none = {..._choice, 'show': 'none'};
        if (frameFirst) await w.account(none);
        daemon.answering!.complete();
        await tap;
        if (!frameFirst) await w.account(none);
        expect(accounts.choice('m', 'a1')!.state.show, AgentAccountShow.none);
        expect(w.inbox, _entry);
        expect(w.alerts, 1);
        // It is read as any entry is.
        w.app.readAgentNotification('m', 'a1');
        await w.account(_choice);
        expect(w.inbox, isEmpty);
      }
    },
  );

  test(
    'the dial has the choice from its own service, not from this window',
    () async {
      final daemon = _Daemon();
      final w = _Window(daemon: daemon);
      await w.account(_choice);
      await pumpEventQueue();
      List<Object?> told() =>
          daemon.sent.lastWhere((each) => each.$1 == 'app_unread').$2['items']
              as List;
      expect(told(), isEmpty);
      await w.question('q');
      w.app.agentUnread.mark('m', 'a2', AlertKind.done, fresh: true);
      await pumpEventQueue();
      expect(
        [for (final each in told()) (each as Map)['agentId']],
        ['a2', 'a1'],
      );
    },
  );
}
