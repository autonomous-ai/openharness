// THE BADGE HERE AND THE PILL ON THE DIAL SHOW THE SAME NUMBER.
//
// Not a style rule — the two used to disagree in three separate places, and a
// person looking at both saw "2" on the dial and "6" in the window with no way
// to tell which was lying. Each group below pins one of the three.
//
// The daemon is the decider for all three: it already told the cable, and now
// it tells this window on the same events, so neither side re-derives a rule
// the other one owns (`isSubagentSession`, `alreadyOnScreen`, `deviceIsWatching`
// in cli/src/cli.ts).
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/notify/agent_alerts.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/notification_inbox.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/cli_dialog_lines.dart';
import 'support/machine_api.dart';
import 'swarm_state_test.dart' show createApp;

/// Records the frames this window puts on a machine's socket.
///
/// Local by default: this computer's daemon, which is the only one these frames are for. A relayed
/// connection — every one a viewer (web) build has — must hear none of them.
class _Conn extends WsConn {
  _Conn({bool local = true})
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
        transportKind: local
            ? WsTransportKind.localPlaintext
            : WsTransportKind.cloudE2ee,
        localWsUri: local ? Uri.parse('ws://127.0.0.1:1/ws') : null,
      );

  final sent = <({String type, Map<String, dynamic> payload})>[];

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    sent.add((type: type, payload: payload));
    return true;
  }
}

/// A computer that is there, with one agent to list.
class _Computer extends _Conn {
  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => const {
    'agents': [
      {
        'id': 'a1',
        'name': 'Agent 1',
        'engine': 'codex',
        'terminal': {'available': true},
      },
    ],
  };
}

/// The account's list of computers as the backend gives it, or as it was kept ([stale]).
class _Listing extends MachineApi {
  _Listing(this.listed, {bool stale = false}) {
    lastMachinesStale = stale;
  }

  final List<Machine> listed;

  @override
  Future<List<Machine>> machines() async => listed;
}

class _NoDiscovery extends LocalCliDiscovery {
  _NoDiscovery() : super(config: AppConfig.dev);

  @override
  Future<String?> computerId() async => null;

  @override
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async =>
      null;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late AppNotifier app;

  setUp(() {
    app = createApp()
      // Nothing is on screen: `_visibleOnTab` reads the real lifecycle, and a
      // test with no window would otherwise have every agent count as watched.
      ..watchedAgents = () => const [];
  });
  tearDown(() => app.dispose());

  Future<void> readFromDial(
    String agentId,
    String token, {
    String machine = 'm',
  }) => app.handleEventForTest('m', {
    'type': 'dial_notification_read',
    'payload': {'machineId': machine, 'agentId': agentId, 'readToken': token},
  });

  Future<void> completed(String agentId, {bool? subagent, int turn = 0}) =>
      app.handleEventForTest('m', {
        'type': 'turn_summary',
        'agentId': agentId,
        'subagent': ?subagent,
        'payload': <String, dynamic>{
          'summary': 'A real final answer',
          if (subagent != true)
            'notification': {'id': 'result-$agentId-$turn', 'kind': 'done'},
        },
      });

  Future<void> question(String agentId, {String? id}) =>
      app.handleEventForTest('m', {
        'type': 'commander_question',
        'agentId': agentId,
        'payload': <String, dynamic>{
          'requestId': id ?? 'req-$agentId',
          'questions': [
            {
              'key': 'k',
              'q': 'Which one?',
              'options': ['a', 'b'],
            },
          ],
        },
      });

  Future<void> answered(String agentId) => app.handleEventForTest('m', {
    'type': 'commander_question_close',
    'agentId': agentId,
    'payload': <String, dynamic>{'requestId': 'req-$agentId'},
  });

  test('device reads clear only their exact occurrence without changing the workspace', () async {
    await completed('a1');
    final old = app.agentUnread.readTokenFor('m', 'a1')!;
    await completed('a1', turn: 1);
    final current = app.agentUnread.readTokenFor('m', 'a1')!;
    expect(current, isNot(old));
    final tab = app.activeSwarmId;
    final panes = app.activeSwarm.panes.toList();
    await readFromDial('a1', old);
    await readFromDial('a1', current, machine: 'wrong');
    expect(app.agentUnread.count, 1);
    await readFromDial('a1', current);
    await readFromDial('a1', current);
    expect(app.agentUnread.count, 0);
    expect(app.activeSwarmId, tab);
    expect(app.activeSwarm.panes, panes);
  });

  test(
    'reading a question notification does not answer the pending question',
    () async {
      await question('a1');
      final pending = app.machineStates['m']!.blockedAgents['a1'];
      expect(pending, isNotNull);
      final token = app.agentUnread.readTokenFor('m', 'a1')!;
      await readFromDial('a1', token);
      expect(app.agentUnread.count, 0);
      expect(app.machineStates['m']!.blockedAgents['a1'], same(pending));
      expect(notificationInbox(app), isEmpty);
      await question('a1');
      expect(notificationInbox(app), isEmpty);
      app.machineStates['m']!.blockedAgents.clear(); // Reconnect restores it.
      await question('a1');
      expect(app.agentUnread.count, 0);
      expect(notificationInbox(app), isEmpty);
      await answered('a1');
      await question('a1'); // A later occurrence can ask the same words.
      expect(app.agentUnread.count, 1);
      expect(notificationInbox(app), hasLength(1));
      expect(app.agentUnread.readTokenFor('m', 'a1'), isNot(token));
    },
  );

  group('a sub-agent is not news on either screen', () {
    test('a verified final result is counted', () async {
      await completed('a1');
      expect(app.agentUnread.count, 1);
    });

    test('a sub-agent turn end is not', () async {
      await completed('a1', subagent: true);
      expect(app.agentUnread.count, 0);
      expect(app.agentUnread.kindFor('m', 'a1'), isNull);
    });

    test('an Orchestrator project rings once, not once per specialist', () async {
      // Four specialists and a Director that is still busy: the dial draws ONE
      // row, for the wrap-up. This used to be five marks here.
      for (final worker in ['w1', 'w2', 'w3', 'w4']) {
        await completed(worker, subagent: true);
      }
      await completed('director', subagent: true); // still busy
      expect(app.agentUnread.count, 0);

      await completed('director'); // the wrap-up
      expect(app.agentUnread.count, 1);
    });

    test('raw, failed, aborted and replayed turn ends are silent', () async {
      for (final payload in <Map<String, dynamic>>[
        {},
        {'aborted': true},
        {'error': 'Failed'},
      ]) {
        await app.handleEventForTest('m', {
          'type': 'turn_ended',
          'agentId': 'a1',
          'payload': payload,
        });
      }
      await app.handleEventForTest('m', {
        'type': 'turn_summary',
        'agentId': 'a1',
        'payload': {'summary': 'Historical recap'},
      });
      expect(app.agentUnread.count, 0);
    });

    test('redelivery after acknowledgement stays silent', () async {
      await completed('a1');
      app.markAgentSeen('m', 'a1');
      await completed('a1');
      expect(app.agentUnread.count, 0);
    });
  });

  group('a question is counted until it is answered', () {
    test('it counts, device or no device', () async {
      // A blocked agent is waiting on a person whatever else is on the desk.
      await question('a1');
      expect(app.agentUnread.count, 1);
      expect(app.agentUnread.kindFor('m', 'a1'), AlertKind.needsYou);
    });

    test('being looked at is not being answered', () async {
      // The mark for a finished turn goes when its tab comes to the front —
      // there is nothing left to do. A question is not like that: it is still
      // waiting however many times somebody glanced at it.
      await question('a1');
      app.watchedAgents = () => [(machineId: 'm', agentId: 'a1')];
      app.seeWatchedAgents();

      expect(app.agentUnread.count, 1, reason: 'still waiting on a person');
    });

    test('it counts even while its own agent is on screen', () async {
      // Showing a question asks the window to bring that agent forward, so "already
      // on screen" is true by construction — a skip here meant the mark was never
      // raised at all, and looking away later left nothing behind.
      app.watchedAgents = () => [(machineId: 'm', agentId: 'a1')];
      await question('a1');

      expect(app.agentUnread.count, 1);
      expect(app.agentUnread.kindFor('m', 'a1'), AlertKind.needsYou);
    });

    test('a finished turn on screen is still silent', () async {
      // The exception is the QUESTION, not the rule: news about a pane you are
      // looking at is still noise about the pane you are looking at.
      app.watchedAgents = () => [(machineId: 'm', agentId: 'a1')];
      await completed('a1');

      expect(app.agentUnread.count, 0);
    });

    test('answering it takes the mark away', () async {
      await question('a1');
      await answered('a1');

      expect(app.agentUnread.count, 0);
      expect(app.agentUnread.kindFor('m', 'a1'), isNull);
    });

    test('answering clears it even when the turn ended first', () async {
      // A raw turn end can beat the question close. Only the matching close
      // clears the question and its unread mark.
      await question('a1');
      expect(app.agentUnread.count, 1);

      await app.handleEventForTest('m', {
        'type': 'turn_ended',
        'agentId': 'a1',
      });
      await answered('a1'); // …and the close lands after

      expect(app.agentUnread.count, 0, reason: 'answered is answered');
    });

    test('answering clears it when the close arrives first', () async {
      await question('a1');
      await answered('a1');
      expect(app.agentUnread.count, 0);
    });

    test('a stale close does not wipe the question that replaced it', () async {
      // A dialog advancing to its next page closes one request and opens the
      // next; the close for the old one must not take the new one with it.
      await question('a1');
      await app.handleEventForTest('m', {
        'type': 'commander_question_close',
        'agentId': 'a1',
        'payload': <String, dynamic>{'requestId': 'some-older-request'},
      });

      expect(app.agentUnread.count, 1);
    });

    test(
      'redelivering an old question close cannot erase a newer result',
      () async {
        await question('a1');
        await answered('a1');
        await completed('a1');
        await answered('a1');
        expect(app.agentUnread.kindFor('m', 'a1'), AlertKind.done);
      },
    );

    test('the turn that ends WITH the answer is not news', () async {
      // Answering can also produce a raw stop. That stop is not fresh news.
      await question('a1');
      await app.handleEventForTest('m', {
        'type': 'turn_ended',
        'agentId': 'a1',
      });
      expect(app.agentUnread.kindFor('m', 'a1'), AlertKind.needsYou);

      await answered('a1');
      expect(app.agentUnread.count, 0);
    });
  });

  // A dropped line, or the daemon's own restart, says every open question again
  // (#6147). In doubt a request is news: a second alert costs a glance, a missed
  // one an agent that waits for hours.
  group('a request alerts once', () {
    late Set<String> alerted;

    setUp(() {
      app.dispose();
      final computer = _Computer();
      app = createApp(
        connectionForTest: (_) => computer,
        localCliDiscovery: _NoDiscovery(),
      )..watchedAgents = () => const [];
      alerted = {};
      app.agentUnread.addListener(() {
        for (final mark in app.agentUnread.newestFirst) {
          alerted.add(
            app.agentUnread.readTokenFor(mark.machineId, mark.agentId)!,
          );
        }
      });
    });

    void lineDrops() {
      app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      expect(app.questionFor('m', 'a1'), isNull);
    }

    void lineBack() =>
        app.connectionStatusForTest('m', ConnectionStatus.connected);

    /// What the daemon says last as the app connects: its open questions, none
    /// of them read yet just after a restart.
    Future<void> openThere(List<String> ids) => app.handleEventForTest('m', {
      'type': 'commander_questions_open',
      'payload': <String, dynamic>{'requestIds': ids},
    });

    test('over a dropped line and back', () async {
      await question('a1');
      for (var i = 0; i < 3; i++) {
        lineDrops();
        lineBack();
        await question('a1');
        await openThere(['req-a1']);
      }
      expect(alerted, hasLength(1));
      expect(app.agentUnread.kindFor('m', 'a1'), AlertKind.needsYou);
      expect(notificationInbox(app), hasLength(1), reason: 'still open');
    });

    test('over a restart, whose list of open questions is empty', () async {
      await question('a1');
      lineDrops();
      lineBack();
      await openThere([]);
      await question('a1');
      expect(alerted, hasLength(1));
    });

    // Its banner is still up, and is dismissed.
    test('and read while the line is down, it stays read', () async {
      await question('a1');
      lineDrops();
      app.readAgentNotification('m', 'a1');
      lineBack();
      await question('a1');
      expect(app.questionNotificationRead('m', 'a1'), isTrue);
      expect(notificationInbox(app), isEmpty);
      expect(alerted, hasLength(1));
    });

    test('and a result read while the line is down reads no request', () async {
      await question('a1');
      await completed('a1');
      expect(app.agentUnread.kindFor('m', 'a1'), AlertKind.done);
      lineDrops();
      app.readAgentNotification('m', 'a1');
      lineBack();
      await question('a1');
      expect(notificationInbox(app), hasLength(1));
    });

    test('and one with another id is another request', () async {
      await question('a1');
      lineDrops();
      await openThere([]);
      await question('a1', id: 'again');
      expect(alerted, hasLength(2));
    });

    test('until it closes: asked again, it alerts under the same id', () async {
      await question('a1');
      await answered('a1');
      await question('a1');
      expect(alerted, hasLength(2));
      // Its close heard before the question itself was said again.
      lineDrops();
      await answered('a1');
      await question('a1');
      expect(alerted, hasLength(3));
    });

    // A dialog's id is its session and kind, a plain question's its words: one
    // answered while the line was down and asked again days later has the same.
    for (final (what, id, ask) in <(String, String, Future<void> Function())>[
      ('a plain question', 'req-a1', () => question('a1')),
      (
        'a dialog',
        'd_trust',
        () => app.handleEventForTest('m', {
          'type': 'commander_question',
          'agentId': 'a1',
          'payload': <String, dynamic>{
            'requestId': 'd_trust',
            'questions': <dynamic>[],
            'dialog': 'trust',
            'line': 'Trust this folder?',
          },
        }),
      ),
    ]) {
      group('until a list of open questions leaves it out: $what', () {
        late DateTime now;
        setUp(() {
          now = DateTime(2026, 12, 24, 9);
          app.questionClock = () => now;
        });
        void passes(Duration time) => now = now.add(time);

        for (final isRead in [false, true]) {
          final read = isRead ? ', marked read' : '';

          test('back in seconds, it is the same one$read', () async {
            await ask();
            if (isRead) app.readAgentNotification('m', 'a1');
            // Days apart, each restart is one of its own.
            for (var i = 0; i < 2; i++) {
              lineDrops();
              await openThere([]);
              passes(const Duration(seconds: 5));
              await ask();
              expect(alerted, hasLength(1));
              expect(app.questionNotificationRead('m', 'a1'), isRead);
              passes(const Duration(days: 2));
            }
          });

          test('back later, it alerts$read', () async {
            await ask();
            if (isRead) app.readAgentNotification('m', 'a1');
            lineDrops();
            await openThere([]);
            passes(const Duration(minutes: 2));
            await ask();
            expect(alerted, hasLength(2));
            expect(app.questionNotificationRead('m', 'a1'), isFalse);
            expect(notificationInbox(app), hasLength(1));
            // Told anew, it is kept as any other.
            lineDrops();
            await ask();
            expect(alerted, hasLength(2));
          });
        }

        test('the first of several such lists counts', () async {
          await ask();
          lineDrops();
          for (var i = 0; i < 3; i++) {
            await openThere(['another']);
            passes(const Duration(seconds: 40));
          }
          await ask();
          expect(alerted, hasLength(2));
        });

        test('a list that names it again keeps it', () async {
          await ask();
          lineDrops();
          await openThere([]);
          await openThere([id]);
          passes(const Duration(minutes: 2));
          await ask();
          expect(alerted, hasLength(1));
        });

        // The relay to another computer can outlive this window's line to it:
        // back on it, the window is told nothing again.
        test('also where the line came back and no list was said', () async {
          await ask();
          lineDrops();
          lineBack();
          passes(const Duration(minutes: 2));
          await ask();
          expect(alerted, hasLength(2));
        });

        test('but not by a line that was down for hours', () async {
          await ask();
          lineDrops();
          passes(const Duration(hours: 8));
          lineBack();
          await ask();
          await openThere([id]);
          expect(alerted, hasLength(1));
        });

        test('also where the clock was set back meanwhile', () async {
          await ask();
          lineDrops();
          await openThere([]);
          passes(const Duration(hours: -1));
          await ask();
          expect(alerted, hasLength(2));
        });

        // A computer that wakes sets its clock right as its lines come back.
        test('but not where the clock was set right by seconds', () async {
          await ask();
          lineDrops();
          lineBack();
          passes(const Duration(seconds: -2));
          await ask();
          expect(alerted, hasLength(1));
        });

        test('also where this window\'s own line stayed up', () async {
          await ask();
          await openThere([]);
          passes(const Duration(minutes: 2));
          await ask();
          expect(alerted, hasLength(2));
          // Read once it was missing, it is missing all the same.
          await openThere([]);
          app.readAgentNotification('m', 'a1');
          passes(const Duration(minutes: 2));
          await ask();
          expect(alerted, hasLength(3));
        });
      });
    }

    test('until its agent is deleted', () async {
      await question('a1');
      app.readAgentNotification('m', 'a1');
      lineDrops();
      await app.handleEventForTest('m', {
        'type': 'agent_deleted',
        'agentId': 'a1',
        'payload': <String, dynamic>{},
      });
      await question('a1');
      expect(alerted, hasLength(2));
    });

    test('until its computer leaves the account', () async {
      final own = app.stateOf('m')!.machine;
      Future<void> list(List<Machine> machines, {bool stale = false}) async {
        app.api = _Listing(machines, stale: stale);
        expect(await app.refreshMachines(), isTrue);
      }

      await question('a1');
      // A list kept from before says nothing of the account now.
      await list([], stale: true);
      expect(app.stateOf('m'), isNull);
      await list([own]);
      await question('a1');
      expect(alerted, hasLength(1));

      await list([]);
      await list([own]);
      await question('a1');
      expect(alerted, hasLength(2));
    });

    test('until its computer is deleted', () async {
      final own = app.stateOf('m')!;
      app.api = MachineApi();
      await question('a1');
      expect(await app.deleteMachine('m'), isNull);
      app.machines = [own.machine];
      app.machineStates['m'] = own;
      await question('a1');
      expect(alerted, hasLength(2));
    });

    test('and only so many are kept, the oldest forgotten first', () async {
      const agents = AgentUnread.capacity + 1;
      for (var i = 0; i < agents; i++) {
        await question('a$i');
        app.readAgentNotification('m', 'a$i');
      }
      expect(alerted, hasLength(agents));
      lineDrops();
      await question('a${agents - 1}');
      expect(alerted, hasLength(agents));
      await question('a0');
      expect(alerted, hasLength(agents + 1));
    });
  });

  // The `foreground` flag on the roster is asserted where it is READ, in
  // cli/src/localWsServer.spec.ts: true, false and absent all have to mean
  // something, and the roster itself goes out through the pool rather than
  // through `_conn`, which a fake connection cannot stand in for.
  group('what this window tells the daemon', () {
    late _Conn conn;
    late AppNotifier wired;

    setUp(() {
      conn = _Conn();
      wired = createApp(connectionForTest: (_) => conn)
        ..watchedAgents = () => const [];
    });
    tearDown(() => wired.dispose());

    test(
      'looking at a marked harness is announced, so the dial drops its row',
      () async {
        await wired.handleEventForTest('m', {
          'type': 'turn_summary',
          'agentId': 'a1',
          'payload': <String, dynamic>{
            'notification': {'id': 'wired-result', 'kind': 'done'},
          },
        });
        expect(wired.agentUnread.count, 1);
        final token = wired.agentUnread.readTokenFor('m', 'a1');

        wired.markAgentSeen('m', 'a1');
        await Future<void>.delayed(Duration.zero);

        expect(wired.agentUnread.count, 0);
        expect(
          conn.sent.where((f) => f.type == 'agent_seen').map((f) => f.payload),
          [
            {'agentId': 'a1', 'readToken': token},
          ],
        );
      },
    );

    test('a harness with nothing unread is not announced', () async {
      // An ordinary tab switch must not put a frame on every socket.
      wired.markAgentSeen('m', 'a1');
      await Future<void>.delayed(Duration.zero);

      expect(conn.sent.where((f) => f.type == 'agent_seen'), isEmpty);
    });
  });

  // An engine's own dialog reaches this window with no words (#5479). The dial
  // that lost its drawer is handed this window's marks, and a needs-you row
  // with no text reads "done" there: the mark carries the dialog's own line.
  group('a dialog\'s mark, as the dial is told it', () {
    Future<Map<String, dynamic>> told(Map<String, dynamic> payload) async {
      final conn = _Conn();
      final wired = createApp(connectionForTest: (_) => conn, connected: true)
        ..watchedAgents = () => const [];
      addTearDown(wired.dispose);
      wired.adoptPoolConnectionForTest('m', conn);
      await wired.handleEventForTest('m', {
        'type': 'commander_question',
        'agentId': 'a1',
        'payload': payload,
      });
      await Future<void>.delayed(Duration.zero);
      final items =
          conn.sent.lastWhere((f) => f.type == 'app_unread').payload['items']
              as List;
      return items.single as Map<String, dynamic>;
    }

    test('carries the line its daemon sent, for every kind (#5694)', () async {
      for (final MapEntry(key: kind, value: line) in cliDialogLines().entries) {
        final mark = await told({
          'requestId': 'd_$kind',
          'questions': <dynamic>[],
          'dialog': kind,
          'line': line,
        });
        expect(mark['question'], isTrue, reason: kind);
        expect(mark['text'], line, reason: kind);
      }
    });

    test('a daemon that sends no line: Needs you, never a blank', () async {
      final mark = await told({
        'requestId': 'd_1',
        'questions': <dynamic>[],
        'dialog': 'account',
      });
      expect(mark['question'], isTrue);
      expect(mark['text'], 'Needs you');
    });

    // Its mark is told as the line comes back, before its words are.
    test('carries its words again after a dropped line', () async {
      final conn = _Computer();
      final wired = createApp(
        connectionForTest: (_) => conn,
        connected: true,
        localCliDiscovery: _NoDiscovery(),
      )..watchedAgents = () => const [];
      addTearDown(wired.dispose);
      wired.adoptPoolConnectionForTest('m', conn);
      Future<void> ask() => wired.handleEventForTest('m', {
        'type': 'commander_question',
        'agentId': 'a1',
        'payload': <String, dynamic>{
          'requestId': 'd_trust',
          'questions': <dynamic>[],
          'dialog': 'trust',
          'line': 'Trust this folder?',
        },
      });
      Object? words() =>
          ((conn.sent.lastWhere((f) => f.type == 'app_unread').payload['items']
                      as List)
                  .single
              as Map)['text'];
      await ask();
      expect(words(), 'Trust this folder?');
      wired.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      wired.connectionStatusForTest('m', ConnectionStatus.connected);
      expect(words(), '');
      await ask();
      expect(words(), 'Trust this folder?');
    });

    test('a question\'s mark still carries its own words', () async {
      final mark = await told({
        'requestId': 'q_1',
        'questions': [
          {
            'key': 'k',
            'q': 'Which one?',
            'options': ['a', 'b'],
          },
        ],
      });
      expect(mark['text'], 'Which one?');
    });
  });

  // The desk frames are this window's state for the daemon on this computer
  // (cli/src/localWsServer.ts). A relayed connection would carry them to the
  // machine in the clear — refused there as plaintext, and read on the way.
  group('the desk frames stay on this computer', () {
    Future<List<String>> sentOver({required bool local}) async {
      final conn = _Conn(local: local);
      final app = createApp(connectionForTest: (_) => conn, connected: true)
        ..watchedAgents = () => const [];
      addTearDown(app.dispose);
      app.adoptPoolConnectionForTest('m', conn);
      await app.handleEventForTest('m', {
        'type': 'turn_summary',
        'agentId': 'a1',
        'payload': <String, dynamic>{
          'notification': {'id': 'desk-result', 'kind': 'done'},
        },
      });
      app.announceWindowForeground();
      app.markAgentSeen('m', 'a1');
      await Future<void>.delayed(Duration.zero);
      return [for (final frame in conn.sent) frame.type];
    }

    test('this computer\'s daemon hears them', () async {
      expect(
        await sentOver(local: true),
        containsAll(['app_unread', 'app_panes', 'app_swarms', 'agent_seen']),
      );
    });

    test('a relayed machine hears none of them', () async {
      final sent = await sentOver(local: false);
      expect(
        sent.where((type) => type.startsWith('app_') || type == 'agent_seen'),
        isEmpty,
      );
    });
  });
}
