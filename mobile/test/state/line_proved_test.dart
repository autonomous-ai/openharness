import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/phone_status.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../viewer_app_fixture.dart';

/// Which line to a computer the phone may go by, and what it knows of who works there: nothing from
/// the moment the app goes into a pocket until the line is proved on the way back, and nothing on a
/// new line until its computer listed its agents (#6179).
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  /// A signed-in phone whose computers, [ids], are connected, each running agent `a`, which rests.
  _Phone phone(FakeAsync async, {List<String> ids = const ['m']}) {
    final rig = viewerApp();
    rig.app.syncClock = async.getClock(DateTime(2026, 12, 25)).now;
    for (final id in ids) {
      rig.conns[id] = _Line(clock: rig.app.syncClock);
    }
    rig.api.onMachines = () async => [for (final id in ids) remoteMachine(id)];
    final phone = _Phone(async, rig);
    for (final id in ids) {
      phone.line(id).answers['terminal_capabilities'] = (_) => capabilities();
      phone.lists('idle', id);
    }
    unawaited(rig.app.bootstrap());
    async.flushMicrotasks();
    for (final id in ids) {
      phone.status(ConnectionStatus.connected, id);
    }
    return phone;
  }

  /// [body] with a [phone], whose app is gone after it.
  void onPhone(
    void Function(_Phone phone) body, {
    List<String> ids = const ['m'],
  }) => fakeAsync((async) {
    final its = phone(async, ids: ids);
    body(its);
    its.app.dispose();
  });

  group('the line', () {
    test('is proved as it comes up, not in a pocket, and by an answer on the '
        'way back, which is told', () {
      onPhone((phone) {
        expect(phone.app.lineProved('m'), isTrue);
        expect(phone.app.lineProved('ghost'), isFalse);

        phone.app.handleAppPaused();
        expect(phone.app.lineProved('m'), isFalse);

        final asked = phone.holds('terminal_capabilities');
        phone.app.handleAppResumed();
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('m'), isFalse);

        final told = <bool>[];
        phone.app.addListener(() => told.add(phone.app.lineProved('m')));
        asked.single.complete(capabilities());
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('m'), isTrue);
        expect(told, contains(true));
      });
    });

    test("is proved by an older computer's error", () {
      onPhone((phone) {
        phone.line().answers['terminal_capabilities'] = (_) =>
            throw refusal('UNSUPPORTED');
        phone.awayAndBack();

        expect(phone.app.lineProved('m'), isTrue);
      });
    });

    test('is not proved by the answer to the return before', () {
      onPhone((phone) {
        final asked = phone.holds('terminal_capabilities');
        phone.awayAndBack();
        phone.awayAndBack();
        expect(asked, hasLength(2));

        asked.first.complete(capabilities());
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('m'), isFalse);

        asked.last.complete(capabilities());
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('m'), isTrue);
      });
    });

    test('is not proved by an answer that comes in a pocket', () {
      onPhone((phone) {
        final asked = phone.holds('terminal_capabilities');
        phone.awayAndBack();
        phone.app.handleAppPaused();
        asked.single.complete(capabilities());
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('m'), isFalse);

        phone.app.handleAppResumed();
        phone.async.flushMicrotasks();
        expect(asked, hasLength(2));
        expect(phone.app.lineProved('m'), isFalse);
      });
    });

    test('unanswered is dialled anew, and proved as the new one is up', () {
      onPhone((phone) {
        phone.unanswered('terminal_capabilities');
        phone.awayAndBack();
        phone.async.elapse(const Duration(seconds: 3));
        expect(phone.line().redials, 1);
        expect(phone.app.lineProved('m'), isFalse);

        phone.dialledAnew();
        expect(phone.app.lineProved('m'), isTrue);
      });
    });

    test('that talks though it does not answer is asked again, and dialled '
        'anew once it is silent for a whole question', () {
      onPhone((phone) {
        phone.unanswered('terminal_capabilities');
        phone.awayAndBack();
        for (var beat = 0; beat < 4; beat++) {
          phone.async.elapse(const Duration(milliseconds: 900));
          phone.beats();
        }
        expect(phone.line().redials, 0);
        expect(phone.app.lineProved('m'), isFalse);

        // Asked for the third and last time at 6 s; the last beat was at 3.6.
        phone.async.elapse(const Duration(milliseconds: 5399));
        expect(phone.line().redials, 0);
        phone.async.elapse(const Duration(milliseconds: 1));
        expect(phone.line().redials, 1);
        phone.async.elapse(const Duration(seconds: 10));
        expect(phone.line().redials, 1);
      });
    });

    test('that talks is proved by the answer to the question asked '
        'again', () {
      onPhone((phone) {
        phone.unanswered('terminal_capabilities');
        phone.awayAndBack();
        phone.async.elapse(const Duration(seconds: 1));
        phone.beats();
        phone.line().answers['terminal_capabilities'] = (_) => capabilities();
        phone.async.elapse(const Duration(milliseconds: 1999));
        expect(phone.app.lineProved('m'), isFalse);

        phone.async.elapse(const Duration(milliseconds: 1));
        expect(phone.app.lineProved('m'), isTrue);
        expect(phone.line().redials, 0);
      });
    });

    test('that talks all the time and never answers is dialled anew once, by '
        'the first question that runs out 20 s after the return', () {
      onPhone((phone) {
        phone.unanswered('terminal_capabilities');
        final dialled = <Duration>[];
        final back = phone.async.elapsed;
        phone.line().onRedial = () => dialled.add(phone.async.elapsed - back);
        phone.awayAndBack();
        for (var beat = 0; beat < 40; beat++) {
          phone.async.elapse(const Duration(milliseconds: 900));
          phone.beats();
        }

        // Asked every 3 s, for the last time at 18.
        expect(dialled, const [Duration(seconds: 21)]);
      });
    });

    test('that talks and answers 15 s after the return is not dialled '
        'anew', () {
      onPhone((phone) {
        phone.unanswered('terminal_capabilities');
        phone.awayAndBack();
        for (var beat = 0; beat < 40; beat++) {
          if (beat == 16) {
            // 14.4 s; asked again at 15.
            phone.line().answers['terminal_capabilities'] = (_) =>
                capabilities();
          }
          phone.async.elapse(const Duration(milliseconds: 900));
          phone.beats();
        }

        expect(phone.app.lineProved('m'), isTrue);
        expect(phone.line().redials, 0);
      });
    });

    // The computer answers one line's requests in order, so the question waits behind them.
    for (final looks in [1, 2]) {
      test('that was asked for a restart before $looks short look(s) away is '
          'given the time for it, and the restart is not lost', () {
        onPhone((phone) {
          final line = phone.line();
          final restarted = phone.holds('agent_restart');
          line.answers['terminal_capabilities'] = (_) async {
            await restarted.single.future.timeout(
              line.timeouts['terminal_capabilities']!,
              onTimeout: () =>
                  throw const WsRequestTimeout('terminal_capabilities'),
            );
            return capabilities();
          };
          line.onRedial = () => restarted.single.completeError(
            Exception('forcing relay reconnect'),
          );
          RestartAgentResult? said;
          unawaited(phone.app.restartAgent('m', 'a').then((r) => said = r));
          for (var look = 0; look < looks; look++) {
            phone.async.elapse(const Duration(seconds: 1));
            phone.awayAndBack();
          }
          phone.async.elapse(const Duration(milliseconds: 9999));
          expect(said, isNull);
          expect(line.redials, 0);

          restarted.single.complete({});
          phone.async.flushMicrotasks();
          expect(said!.error, isNull);
          expect(phone.app.lineProved('m'), isTrue);
          expect(line.redials, 0);
        });
      });
    }

    test('silent for 10 s with a request from before the look away still '
        'waiting is dialled anew', () {
      onPhone((phone) {
        phone
          ..holds('agent_restart')
          ..unanswered('terminal_capabilities');
        unawaited(phone.app.restartAgent('m', 'a'));
        phone.async.elapse(const Duration(seconds: 1));
        phone.awayAndBack();
        phone.async.elapse(const Duration(milliseconds: 9999));
        expect(phone.line().redials, 0);
        phone.async.elapse(const Duration(milliseconds: 1));
        expect(phone.line().redials, 1);
      });
    });

    test('has 10 s for the question asked again only while that request '
        'waits', () {
      for (final (waits, dialledAt) in [
        (true, const Duration(seconds: 20)),
        (false, const Duration(seconds: 13)),
      ]) {
        onPhone((phone) {
          final restarted = phone.holds('agent_restart');
          phone.unanswered('terminal_capabilities');
          unawaited(phone.app.restartAgent('m', 'a'));
          phone.async.elapse(const Duration(seconds: 1));
          phone.awayAndBack();
          phone.async.elapse(const Duration(seconds: 1));
          phone.beats();
          if (!waits) restarted.single.complete({});
          const instant = Duration(milliseconds: 1);
          phone.async.elapse(dialledAt - const Duration(seconds: 1) - instant);
          expect(phone.line().redials, 0, reason: 'waits: $waits');
          phone.async.elapse(instant);
          expect(phone.line().redials, 1, reason: 'waits: $waits');
        });
      }
    });

    test('has 3 s after minutes away, whatever waits from before', () {
      onPhone((phone) {
        phone.app.resumeRedialAfter = Duration.zero;
        phone
          ..holds('agent_restart')
          ..unanswered('terminal_capabilities');
        unawaited(phone.app.restartAgent('m', 'a'));
        phone.async.elapse(const Duration(seconds: 1));
        phone.awayAndBack();
        phone.async.elapse(const Duration(seconds: 3));
        expect(phone.line().redials, 1);
      });
    });

    test('has 3 s after minutes away, though a short look away came after '
        'them', () {
      onPhone((phone) {
        phone
          ..holds('agent_restart')
          ..unanswered('terminal_capabilities');
        unawaited(phone.app.restartAgent('m', 'a'));
        phone.async.elapse(const Duration(seconds: 1));
        phone.app.handleAppPaused();
        phone.async.elapse(const Duration(minutes: 5));
        phone.app.handleAppResumed();
        phone.async.elapse(const Duration(seconds: 2));
        phone.awayAndBack();
        phone.async.elapse(const Duration(seconds: 3));
        expect(phone.line().redials, 1);
      });
    });

    test('has 3 s after a second return too, though what was asked on the '
        'first still waits', () {
      onPhone((phone) {
        phone
          ..holds('agent_restart')
          ..unanswered('terminal_capabilities')
          ..awayAndBack();
        unawaited(phone.app.restartAgent('m', 'a'));
        phone.async.elapse(const Duration(seconds: 2));
        phone.awayAndBack();
        phone.async.elapse(const Duration(milliseconds: 2999));
        expect(phone.line().redials, 0);
        phone.async.elapse(const Duration(milliseconds: 1));
        expect(phone.line().redials, 1);
      });
    });

    test('has 3 s for each question, whatever is asked on the return '
        'itself', () {
      onPhone((phone) {
        phone
          ..holds('agent_restart')
          ..unanswered('terminal_capabilities')
          ..awayAndBack();
        unawaited(phone.app.restartAgent('m', 'a'));
        phone.async.elapse(const Duration(seconds: 1));
        phone.beats();
        phone.async.elapse(const Duration(milliseconds: 4999));
        expect(phone.line().redials, 0);
        phone.async.elapse(const Duration(milliseconds: 1));
        expect(phone.line().redials, 1);
      });
    });

    for (final (name, leaves) in <(String, Future<void> Function(_Phone))>[
      (
        'to a computer that left the account',
        (phone) {
          phone.rig.api.onMachines = () async => const [];
          return phone.app.refreshMachines();
        },
      ),
      ('of a phone that signed out', (phone) => phone.app.logout()),
    ]) {
      test('$name under the question is not dialled anew, and an answer '
          'proves nothing', () {
        onPhone((phone) {
          phone
            ..unanswered('terminal_capabilities')
            ..awayAndBack();
          unawaited(leaves(phone));
          phone.async.elapse(const Duration(seconds: 3));
          expect(phone.app.stateOf('m'), isNull);
          expect(phone.line().redials, 0);
        });
        onPhone((phone) {
          final asked = phone.holds('terminal_capabilities');
          phone.awayAndBack();
          unawaited(leaves(phone));
          phone.async.elapse(const Duration(seconds: 1));
          expect(phone.app.stateOf('m'), isNull);

          var told = 0;
          phone.app.addListener(() => told++);
          asked.single.complete(capabilities());
          phone.async.flushMicrotasks();
          expect(told, 0);
        });
      });
    }

    test('to a computer that is off is asked and dialled anew as any, and the '
        'computer stays off', () {
      onPhone((phone) {
        phone.rig.api.onMachines = () async => [
          remoteMachine('m', status: 'offline'),
        ];
        phone
          ..says('node_status', {'online': false})
          ..unanswered('terminal_capabilities');
        phone.line().requests.clear();
        phone.awayAndBack();
        phone.async.elapse(const Duration(seconds: 3));
        expect(phone.line().asked, ['terminal_capabilities']);
        expect(phone.line().redials, 1);
        expect(phone.app.stateOf('m')!.nodeOnline, isFalse);

        phone.status(ConnectionStatus.connecting);
        phone.async.elapse(const Duration(seconds: 10));
        expect(phone.line().redials, 1);
        expect(phone.app.stateOf('m')!.nodeOnline, isFalse);
      });
    });

    test('in the middle of a dial is left to it, and proved as it '
        'connects', () {
      onPhone((phone) {
        phone.app.handleAppPaused();
        phone.line().ready = false;
        phone.status(ConnectionStatus.reconnecting);
        final asked = phone.holds('terminal_capabilities');
        phone.app.handleAppResumed();
        phone.async.elapse(const Duration(seconds: 10));
        expect(asked, isEmpty);
        expect(phone.line().redials, 0);
        expect(phone.app.lineProved('m'), isFalse);

        phone.line().ready = true;
        phone.status(ConnectionStatus.connected);
        expect(phone.app.lineProved('m'), isTrue);
      });
    });

    test('that came up in a pocket is asked on the way back', () {
      onPhone((phone) {
        phone.app.handleAppPaused();
        phone.dialledAnew();
        expect(phone.app.lineProved('m'), isFalse);

        final asked = phone.holds('terminal_capabilities');
        phone.app.handleAppResumed();
        phone.async.flushMicrotasks();
        expect(asked, hasLength(1));
        expect(phone.app.lineProved('m'), isFalse);

        asked.single.complete(capabilities());
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('m'), isTrue);
      });
    });

    test('to a computer first seen in a pocket is asked on the way back', () {
      onPhone((phone) {
        phone.app.handleAppPaused();
        phone.rig.conns['n'] = _Line(clock: phone.app.syncClock);
        phone.rig.api.onMachines = () async => [
          remoteMachine('m'),
          remoteMachine('n'),
        ];
        unawaited(phone.app.refreshMachines());
        phone.async.flushMicrotasks();
        phone.status(ConnectionStatus.connected, 'n');
        expect(phone.app.lineProved('n'), isFalse);

        final asked = phone.holds('terminal_capabilities', 'n');
        phone.app.handleAppResumed();
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('n'), isFalse);
        asked.single.complete(capabilities());
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('n'), isTrue);
      });
    });

    test('lost is not proved; nor is one the app dials anew, from that '
        'moment', () {
      onPhone((phone) {
        phone.status(ConnectionStatus.reconnecting);
        expect(phone.app.lineProved('m'), isFalse);
        phone.status(ConnectionStatus.connected);
        expect(phone.app.lineProved('m'), isTrue);

        unawaited(phone.app.selectAgent('m', 'a'));
        phone.async.flushMicrotasks();
        final session = phone.app.paneOfAgent('m', 'a')!.session!;
        expect(session.onTransportSilent!(), isTrue);
        expect(phone.app.lineProved('m'), isFalse);
        phone.dialledAnew();
        expect(phone.app.lineProved('m'), isTrue);
      });
    });

    test("to the sample's computers, which nobody signed in to, stands", () {
      fakeAsync((async) {
        final app = viewerApp().app;
        app.machineStates['m'] = MachineState(remoteMachine('m'))
          ..connectionStatus = ConnectionStatus.connected;
        app.handleAppPaused();
        app.handleAppResumed();
        expect(app.lineProved('m'), isTrue);
        expect(app.workKnown('m'), isTrue);
        app.dispose();
      });
    });

    test("is each computer's own: one that answers proves no other", () {
      onPhone(ids: ['m', 'n'], (phone) {
        phone.unanswered('terminal_capabilities', 'n');
        phone.awayAndBack();
        expect(phone.app.lineProved('m'), isTrue);
        expect(phone.app.lineProved('n'), isFalse);

        phone.async.elapse(const Duration(seconds: 3));
        expect(phone.line().redials, 0);
        expect(phone.line('n').redials, 1);
      });
    });
  });

  group('who works is known', () {
    test('on a new line once its list is answered', () {
      onPhone((phone) {
        expect(phone.app.workKnown('m'), isTrue);

        final lists = phone.holds('agents_list');
        phone.dialledAnew();
        expect(phone.app.lineProved('m'), isTrue);
        expect(phone.app.workKnown('m'), isFalse);

        lists.single.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.app.workKnown('m'), isTrue);
      });
    });

    test('on a line that was kept, with its proof', () {
      onPhone((phone) {
        final asked = phone.holds('terminal_capabilities');
        phone.awayAndBack();
        expect(phone.app.workKnown('m'), isFalse);

        asked.single.complete(capabilities());
        phone.async.flushMicrotasks();
        expect(phone.app.workKnown('m'), isTrue);
      });
    });

    test('though the list times out on a computer that is only slow', () {
      onPhone((phone) {
        phone.line().answers['agents_list'] = (_) async {
          await Future<void>.delayed(const Duration(seconds: 5));
          phone.line().heard = phone.app.syncClock();
          await Future<void>.delayed(const Duration(seconds: 5));
          throw const WsRequestTimeout('agents_list');
        };
        phone.dialledAnew();
        phone.async.elapse(const Duration(seconds: 9));
        expect(phone.app.workKnown('m'), isFalse);

        phone.async.elapse(const Duration(seconds: 1));
        expect(phone.line().redials, 0);
        expect(phone.app.workKnown('m'), isTrue);
      });
    });

    test('though the computer refuses its list', () {
      onPhone((phone) {
        phone.line().answers['agents_list'] = (_) =>
            throw refusal('UNAVAILABLE');
        phone.dialledAnew();

        expect(phone.app.workKnown('m'), isTrue);
      });
    });

    test('not by a list asked on the line before, whose end lets the new '
        'line ask its own', () {
      for (final end in <void Function(Completer<Map<String, dynamic>>)>[
        (asked) => asked.complete(_agents('working')),
        (asked) => asked.completeError(Exception('WS disconnected')),
      ]) {
        onPhone((phone) {
          final lists = phone.holds('agents_list');
          phone
            ..dialledAnew()
            ..dialledAnew();
          expect(lists, hasLength(1), reason: 'one list at a time');

          end(lists.first);
          phone.async.flushMicrotasks();
          expect(phone.app.workKnown('m'), isFalse);
          expect(phone.app.agentIsProcessing('m', 'a'), isFalse);
          expect(lists, hasLength(2));

          lists.last.complete(_agents('working'));
          phone.async.flushMicrotasks();
          expect(phone.app.workKnown('m'), isTrue);
          expect(phone.app.agentIsProcessing('m', 'a'), isTrue);
          expect(lists, hasLength(2));
        });
      }
    });

    test('not of a computer that went off, until it is back and has listed '
        'them, on a line that stayed', () {
      onPhone((phone) {
        phone.says('node_status', {'online': false});
        expect(phone.app.workKnown('m'), isFalse);

        final lists = phone.holds('agents_list');
        phone.says('node_status', {'online': true});
        expect(phone.app.lineProved('m'), isTrue);
        expect(phone.app.workKnown('m'), isFalse);
        lists.single.complete(_agents('working'));
        phone.async.flushMicrotasks();
        expect(phone.app.workKnown('m'), isTrue);
        expect(phone.app.agentIsProcessing('m', 'a'), isTrue);
      });
    });

    test('by the one list of a load that waited for the line to come up', () {
      onPhone((phone) {
        phone.status(ConnectionStatus.reconnecting);
        final up = phone.line().comingUp = Completer<void>();
        final lists = phone.holds('agents_list');
        unawaited(phone.app.reloadMachineData('m'));
        phone.async.flushMicrotasks();
        expect(lists, isEmpty);

        phone.status(ConnectionStatus.connected);
        up.complete();
        phone.async.flushMicrotasks();
        lists.single.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.app.workKnown('m'), isTrue);
        expect(lists, hasLength(1));
      });
    });

    test('of nobody on a computer that went off under its list, which is not '
        'asked again', () {
      onPhone((phone) {
        final lists = phone.holds('agents_list');
        unawaited(phone.app.reloadMachineData('m'));
        phone.async.flushMicrotasks();
        phone.says('node_status', {'online': false});
        lists.single.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.app.workKnown('m'), isFalse);
        expect(lists, hasLength(1));
      });
    });

    test('though it went off and came back under a list being read', () {
      onPhone((phone) {
        final lists = phone.holds('agents_list');
        unawaited(phone.app.reloadMachineData('m'));
        phone.async.flushMicrotasks();
        phone
          ..says('node_status', {'online': false})
          ..says('node_status', {'online': true});
        lists.first.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.app.workKnown('m'), isFalse);

        lists.last.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.app.workKnown('m'), isTrue);
      });
    });
  });

  group('a line that is lost', () {
    test('lets the turn the phone knew stand until the next one has listed, '
        'and on where that says so', () {
      for (final state in ['working', 'idle']) {
        onPhone((phone) {
          phone.says('turn_started');
          phone.async.elapse(const Duration(seconds: 8));
          final works = <bool>[];
          phone.app.addListener(() => works.add(phone.works));
          phone.status(ConnectionStatus.reconnecting);
          phone.async.elapse(const Duration(seconds: 3));
          phone.status(ConnectionStatus.reconnecting);

          final lists = phone.holds('agents_list');
          phone.status(ConnectionStatus.connected);
          // Past the time it had left when the line came up.
          phone.async.elapse(const Duration(seconds: 2));
          expect(works, isNot(contains(false)));
          expect(phone.works, isTrue);
          expect(phone.app.workKnown('m'), isFalse);

          lists.single.complete(_agents(state));
          phone.async.flushMicrotasks();
          expect(phone.works, state == 'working');
        });
      }
    });

    test('for good leaves nobody at work 12 s after the last beat', () {
      for (final lost in [
        ConnectionStatus.reconnecting,
        ConnectionStatus.disconnected,
      ]) {
        onPhone((phone) {
          phone.says('turn_started');
          phone.async.elapse(const Duration(seconds: 8));
          phone.status(lost);
          phone.async.elapse(const Duration(milliseconds: 3999));
          expect(phone.works, isTrue);
          phone.async.elapse(const Duration(milliseconds: 1));
          expect(phone.works, isFalse);
        });
      }
    });

    test('in a pocket lets the turn stand until the list on the way '
        'back', () {
      onPhone((phone) {
        phone.says('turn_started');
        phone.app.handleAppPaused();
        phone.status(ConnectionStatus.reconnecting);
        phone.async.elapse(const Duration(minutes: 10));
        phone.app.handleAppResumed();
        final lists = phone.holds('agents_list');
        phone.status(ConnectionStatus.connected);
        expect(phone.works, isTrue);

        lists.single.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.works, isFalse);
      });
    });

    test('lets go at once of the turn of an agent the phone could not name '
        'yet', () {
      onPhone((phone) {
        phone
          ..says('turn_started', {'agentId': null, 'sessionId': 's-b'})
          ..status(ConnectionStatus.reconnecting);

        // Said before the line was lost, and opened only now.
        phone.says('agent_synced', {
          'agentId': null,
          'agent': agentJson('b', sessionId: 's-b'),
        });
        expect(phone.app.agentIsProcessing('m', 'b'), isFalse);
      });
    });

    test('has a turn that goes on over it counted once', () {
      onPhone((phone) {
        var told = 0;
        void count() => told++;
        phone.app.stats.addListener(count);
        phone
          ..lists('working')
          ..says('turn_started')
          ..status(ConnectionStatus.reconnecting)
          ..status(ConnectionStatus.connected);
        unawaited(
          phone.app.handleMachineEventForTest('m', {
            'type': 'turn_started',
            'replay': true,
            'payload': {'agentId': 'a'},
          }),
        );
        phone.async.flushMicrotasks();
        expect(told, 1, reason: 'its start');

        phone.says('turn_ended');
        expect(told, 2);
        phone.app.stats.removeListener(count);
      });
    });

    test('says Background of a turn that only waits for its commands as long '
        'as the turn stands', () {
      onPhone((phone) {
        PhoneActivity activity() {
          final machine = phone.app.stateOf('m')!;
          return phoneActivityOf(machine, machine.agents.single);
        }

        phone
          ..says('agent_synced', {
            'agent': agentJson(
              'a',
              extra: {
                'background': {'count': 1, 'waits': true},
              },
            ),
          })
          ..says('turn_started')
          ..status(ConnectionStatus.reconnecting);
        phone.async.elapse(const Duration(seconds: 11));
        expect(activity(), PhoneActivity.background);

        phone.async.elapse(const Duration(seconds: 1));
        expect(activity(), PhoneActivity.idle);
      });
    });
  });

  group('a new line', () {
    test('ends the turn the phone knew once its list says that the agent '
        'rests', () {
      onPhone((phone) {
        phone.says('turn_started');
        expect(phone.works, isTrue);

        final lists = phone.holds('agents_list');
        phone.dialledAnew();
        expect(phone.works, isTrue, reason: 'nobody said yet that it ended');
        expect(phone.app.workKnown('m'), isFalse);
        lists.single.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.works, isFalse);
      });
    });

    test('lets the turn the phone knew stand all along where its list says '
        'that the agent works', () {
      onPhone((phone) {
        phone.says('turn_started');
        phone.async.elapse(const Duration(seconds: 11));
        final works = <bool>[];
        phone.app.addListener(() => works.add(phone.works));

        final lists = phone.holds('agents_list');
        phone.dialledAnew();
        // Past the time it had left when the line came up.
        phone.async.elapse(const Duration(seconds: 2));
        lists.single.complete(_agents('working'));
        phone.async.flushMicrotasks();
        expect(phone.works, isTrue);
        expect(works, isNot(contains(false)));
        phone.async.elapse(const Duration(seconds: 12));
        expect(phone.works, isFalse, reason: 'no beat for 12 s');
      });
    });

    for (final said in ['turn_started', 'turn_heartbeat']) {
      test('lets the turn stand that a $said told since, whatever the list '
          'says that was read before', () {
        onPhone((phone) {
          phone.says('turn_started');
          final lists = phone.holds('agents_list');
          phone
            ..dialledAnew()
            ..says(said);
          lists.single.complete(_agents('idle'));
          phone.async.flushMicrotasks();
          expect(phone.works, isTrue);
        });
      });
    }

    test('ends the turn the phone knew as its list is refused', () {
      onPhone((phone) {
        phone.says('turn_started');
        final lists = phone.holds('agents_list');
        phone.dialledAnew();
        expect(phone.works, isTrue);
        lists.single.completeError(refusal('UNAVAILABLE'));
        phone.async.flushMicrotasks();
        expect(phone.works, isFalse);
        expect(phone.app.workKnown('m'), isTrue);
      });
    });

    test('ends it as its list times out on a computer that is only slow, and '
        'not the turn of one that beats', () {
      for (final beats in [false, true]) {
        onPhone((phone) {
          phone
            ..says('turn_started')
            ..unanswered('agents_list')
            ..dialledAnew();
          phone.async.elapse(const Duration(seconds: 9));
          expect(phone.works, isTrue);
          phone.line().heard = phone.app.syncClock();
          if (beats) phone.beats();
          phone.async.elapse(const Duration(seconds: 1));
          expect(phone.app.workKnown('m'), isTrue);
          expect(phone.works, beats);
        });
      }
    });

    test('dialled anew under its list lets the turn stand until the next one '
        'has listed', () {
      onPhone((phone) {
        phone.says('turn_started');
        final lists = phone.holds('agents_list');
        phone
          ..dialledAnew()
          ..status(ConnectionStatus.connecting);
        lists.single.completeError(StateError('WS disconnected'));
        phone.async.flushMicrotasks();
        expect(phone.works, isTrue);

        phone.status(ConnectionStatus.connected);
        expect(phone.works, isTrue);
        lists.last.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.works, isFalse);
      });
    });

    test('ends one of an agent the phone could not name yet', () {
      onPhone((phone) {
        phone.says('turn_started', {'agentId': null, 'sessionId': 's-b'});
        phone.line().answers['agents_list'] = (_) => {
          'agents': [agentJson('b', sessionId: 's-b')],
        };
        phone.dialledAnew();

        expect(phone.app.agentIsProcessing('m', 'b'), isFalse);
      });
    });

    test('says who works by its list, with no beat, and the beats go on from '
        'there', () {
      onPhone((phone) {
        phone
          ..lists('working')
          ..dialledAnew();
        expect(phone.works, isTrue);

        phone.async.elapse(const Duration(seconds: 11));
        phone.says('turn_heartbeat');
        phone.async.elapse(const Duration(seconds: 11));
        expect(phone.works, isTrue);
        phone.async.elapse(const Duration(seconds: 1));
        expect(phone.works, isFalse, reason: 'no beat for 12 s');
      });
    });

    test('says no work of an agent whose activity is another, or none', () {
      for (final state in ['idle', 'unknown', null]) {
        onPhone((phone) {
          phone
            ..lists(state)
            ..dialledAnew();
          expect(phone.works, isFalse, reason: '$state');
        });
      }
    });

    for (final (name, end) in <(String, void Function(_Phone))>[
      ("a turn's end", (phone) => phone.says('turn_ended')),
      (
        'a cancel, told by the word idle alone',
        (phone) => phone.says('agent_activity', {
          'activity': {'state': 'idle'},
        }),
      ),
    ]) {
      test('$name that overtakes the list wins over it', () {
        onPhone((phone) {
          final lists = phone.holds('agents_list');
          phone.dialledAnew();
          end(phone);
          lists.single.complete(_agents('working'));
          phone.async.flushMicrotasks();

          expect(phone.works, isFalse);
          expect(phone.app.workKnown('m'), isTrue);
        });
      });
    }

    test('goes by its first list alone', () {
      onPhone((phone) {
        phone
          ..dialledAnew()
          ..lists('working');
        unawaited(phone.app.reloadMachineData('m'));
        phone.async.flushMicrotasks();
        unawaited(phone.app.syncAgentsForTest('m'));
        phone.async.flushMicrotasks();

        expect(phone.works, isFalse);
      });
    });

    test("goes by the safety net's list where that is the first, and tells "
        'it', () {
      onPhone((phone) {
        phone.line().answers['agents_list'] = (_) =>
            throw refusal('UNAVAILABLE');
        phone.dialledAnew();
        phone.lists('working');
        var told = 0;
        phone.app.addListener(() => told++);
        unawaited(phone.app.syncAgentsForTest('m'));
        phone.async.flushMicrotasks();

        expect(phone.works, isTrue);
        expect(told, 1);
      });
    });
  });

  group('the word failed', () {
    test('goes once the first list of a new line says that the agent is at '
        'another turn', () {
      onPhone((phone) {
        phone.fails();
        final lists = phone.holds('agents_list');
        phone.dialledAnew();
        expect(phone.failed, isTrue, reason: 'nobody told of another turn yet');

        lists.single.complete(_agents('working'));
        phone.async.flushMicrotasks();
        expect(phone.failed, isFalse);
        expect(phone.works, isTrue);
      });
    });

    // An agent whose turn failed rests, and its computer lists it as any that rests
    // (cli/src/lib/turnActivity.ts), its last turn failed: only work says that another turn came.
    for (final state in ['idle', 'unknown', null]) {
      test('stands where that list says $state', () {
        onPhone((phone) {
          phone
            ..fails()
            ..lists(state, 'm', true)
            ..dialledAnew();
          expect(phone.app.workKnown('m'), isTrue);
          expect(phone.failed, isTrue);
        });
      });
    }

    test('stands where the line told that the turn failed before its list, '
        'which was read while the turn went on', () {
      onPhone((phone) {
        final lists = phone.holds('agents_list');
        phone
          ..dialledAnew()
          ..fails();
        lists.single.complete(_agents('working'));
        phone.async.flushMicrotasks();
        expect(phone.failed, isTrue);
        expect(phone.works, isFalse);
      });
    });

    test('goes by a beat, though the start of its turn was never told', () {
      onPhone((phone) {
        phone.fails();
        final lists = phone.holds('agents_list');
        phone
          ..dialledAnew()
          ..beats();
        expect(phone.failed, isFalse);

        lists.single.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.failed, isFalse);
        expect(phone.works, isTrue);
      });
    });

    test('is never said of an agent at its next turn over a line that is '
        'lost', () {
      for (final said in ['turn_started', 'turn_heartbeat']) {
        onPhone((phone) {
          phone
            ..fails()
            ..says(said);
          final failed = <bool>[];
          phone.app.addListener(() => failed.add(phone.failed));
          phone.status(ConnectionStatus.reconnecting);
          // Past the 12 s its mark has with no beat.
          phone.async.elapse(const Duration(seconds: 13));
          expect(phone.works, isFalse);
          phone
            ..lists('working')
            ..status(ConnectionStatus.connected);
          expect(phone.works, isTrue);
          expect(failed, isNot(contains(true)), reason: said);
        });
      }
    });
  });

  group('a computer that went off and came back on the same line', () {
    test('works no more at the turn from before, where its list says it '
        'rests', () {
      onPhone((phone) {
        phone
          ..says('turn_started')
          ..says('node_status', {'online': false});
        phone.async.elapse(const Duration(seconds: 3));
        phone.says('node_status', {'online': true});

        expect(phone.app.workKnown('m'), isTrue);
        expect(phone.works, isFalse);
      });
    });

    test('works at it until that list, and on where it says so', () {
      for (final state in ['working', 'idle']) {
        onPhone((phone) {
          phone.says('turn_started');
          phone.async.elapse(const Duration(seconds: 8));
          final lists = phone.holds('agents_list');
          phone.says('node_status', {'online': false});
          expect(phone.works, isTrue);
          phone.async.elapse(const Duration(seconds: 3));
          phone.says('node_status', {'online': true});
          phone.async.elapse(const Duration(seconds: 2));
          expect(phone.works, isTrue);
          expect(phone.app.workKnown('m'), isFalse);

          lists.single.complete(_agents(state));
          phone.async.flushMicrotasks();
          expect(phone.works, state == 'working');
        });
      }
    });

    test('works at it until then, though a list asked before it went off is '
        'refused', () {
      onPhone((phone) {
        phone.says('turn_started');
        final lists = phone.holds('agents_list');
        unawaited(phone.app.reloadMachineData('m'));
        phone.async.flushMicrotasks();
        phone
          ..says('node_status', {'online': false})
          ..says('node_status', {'online': true});
        lists.first.completeError(refusal('UNAVAILABLE'));
        phone.async.flushMicrotasks();
        expect(lists, hasLength(2));
        expect(phone.works, isTrue);

        lists.last.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.works, isFalse);
      });
    });

    test('nor where it went off in a pocket', () {
      onPhone((phone) {
        phone.says('turn_started');
        phone.app.handleAppPaused();
        phone.says('node_status', {'online': false});
        phone.async.elapse(const Duration(minutes: 10));
        phone.app.handleAppResumed();
        phone.says('node_status', {'online': true});

        expect(phone.app.workKnown('m'), isTrue);
        expect(phone.works, isFalse);
      });
    });

    test('nor at one of an agent the phone could not name yet', () {
      onPhone((phone) {
        phone
          ..says('turn_started', {'agentId': null, 'sessionId': 's-b'})
          ..says('node_status', {'online': false});
        phone.line().answers['agents_list'] = (_) => {
          'agents': [agentJson('b', sessionId: 's-b')],
        };
        phone.says('node_status', {'online': true});

        expect(phone.app.workKnown('m'), isTrue);
        expect(phone.app.agentIsProcessing('m', 'b'), isFalse);
      });
    });
  });

  group('in a pocket', () {
    test('a turn stands still, and has its full time once the line that was '
        'kept is proved', () {
      onPhone((phone) {
        phone.says('turn_started');
        phone.async.elapse(const Duration(seconds: 11));
        phone.app.handleAppPaused();
        phone.async.elapse(const Duration(hours: 1));
        expect(phone.works, isTrue);

        final asked = phone.holds('terminal_capabilities');
        phone.app.handleAppResumed();
        phone.async.elapse(const Duration(milliseconds: 2900));
        asked.single.complete(capabilities());
        phone.async.elapse(const Duration(milliseconds: 11900));
        expect(phone.works, isTrue);
        phone.async.elapse(const Duration(milliseconds: 100));
        expect(phone.works, isFalse, reason: 'no beat for 12 s');
      });
    });

    test('a turn from before a line that came up there ends as the list says '
        'so after the return', () {
      onPhone((phone) {
        phone.says('turn_started');
        phone.app.handleAppPaused();
        final lists = phone.holds('agents_list');
        phone.dialledAnew();
        phone.app.handleAppResumed();
        phone.async.flushMicrotasks();
        expect(phone.app.lineProved('m'), isTrue);
        expect(phone.works, isTrue);

        lists.single.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.works, isFalse);
      });
    });

    test('a beat keeps the turn and starts no clock, and its end ends '
        'it', () {
      onPhone((phone) {
        phone.app.handleAppPaused();
        phone.says('turn_heartbeat');
        expect(phone.works, isTrue);
        phone.async.elapse(const Duration(hours: 1));
        expect(phone.works, isTrue);

        phone.says('turn_ended');
        expect(phone.works, isFalse);
      });
    });

    test('a turn on a line nothing asks has its time from the return', () {
      onPhone((phone) {
        phone.says('turn_started');
        phone.app.handleAppPaused();
        // Being dialled anew, which says only that it connects.
        phone.line().ready = false;
        phone.status(ConnectionStatus.connecting);
        phone.app.handleAppResumed();
        phone.async.elapse(const Duration(seconds: 11));
        expect(phone.works, isTrue);
        phone.async.elapse(const Duration(seconds: 1));
        expect(phone.works, isFalse);
      });
    });
  });

  // A turn that waits on the person is listed as `unknown`, and no beat of it is told
  // (cli/src/lib/turnActivity.ts, cli/src/core/turns/heartbeats.ts).
  group('an agent whose work its computer lists as unknown', () {
    for (final (name, asksFirst) in [
      ('its question told before the list', true),
      ('its question told right after the list', false),
    ]) {
      test('goes on at the turn the phone knew, $name', () {
        onPhone((phone) {
          phone.says('turn_started');
          final works = phone.worksFromNow();
          final lists = phone.holds('agents_list');
          phone.dialledAnew();
          if (asksFirst) phone.asks('q1');
          lists.single.complete(_agents('unknown'));
          phone.async.flushMicrotasks();
          expect(phone.works, isTrue);
          if (!asksFirst) phone.asks('q1');
          phone.stillOpen(['q1']);

          phone.async.elapse(const Duration(minutes: 1));
          expect(phone.works, isTrue);
          expect(works, isNot(contains(false)));
        });
      });

      test('is at a turn that nobody told of, $name', () {
        onPhone((phone) {
          final lists = phone.holds('agents_list');
          phone.dialledAnew();
          if (asksFirst) phone.asks('q1');
          expect(phone.works, isFalse);
          lists.single.complete(_agents('unknown'));
          phone.async.flushMicrotasks();
          expect(phone.works, asksFirst);
          if (!asksFirst) phone.asks('q1');
          expect(phone.works, isTrue);

          phone.async.elapse(const Duration(minutes: 1));
          expect(phone.works, isTrue);
          phone.says('turn_ended');
          expect(phone.works, isFalse);
        });
      });
    }

    test('goes on at the turn the phone knew for 12 s with no question, and '
        'longer by a beat', () {
      for (final beats in [false, true]) {
        onPhone((phone) {
          phone.says('turn_started');
          phone.async.elapse(const Duration(seconds: 8));
          phone
            ..lists('unknown')
            ..dialledAnew();
          phone.async.elapse(const Duration(seconds: 5));
          if (beats) phone.beats();
          phone.async.elapse(const Duration(milliseconds: 6999));
          expect(phone.works, isTrue);
          phone.async.elapse(const Duration(milliseconds: 1));
          expect(phone.works, beats);
        });
      }
    });

    for (final (name, end) in <(String, void Function(_Phone))>[
      ("a turn's end", (phone) => phone.says('turn_ended')),
      ('the word idle alone', (phone) => phone.rests()),
    ]) {
      test('is at none once $name was told, before the list or after it, '
          "whatever it asks: the engine's own dialog outlives its turn", () {
        for (final endsFirst in [true, false]) {
          onPhone((phone) {
            final lists = phone.holds('agents_list');
            phone.dialledAnew();
            if (endsFirst) {
              phone.asksItself();
              end(phone);
              expect(phone.question, 'd1');
            }
            lists.single.complete(_agents('unknown'));
            phone.async.flushMicrotasks();
            if (!endsFirst) end(phone);
            phone.asksItself();
            expect(phone.works, isFalse);
          });
        }
      });
    }

    test("is at no turn for the engine's own dialog, told before the list or "
        'after it, and at one for a question that comes once that closed', () {
      for (final asksFirst in [true, false]) {
        onPhone((phone) {
          final lists = phone.holds('agents_list');
          phone.dialledAnew();
          if (asksFirst) phone.asksItself();
          lists.single.complete(_agents('unknown'));
          phone.async.flushMicrotasks();
          if (!asksFirst) phone.asksItself();
          expect(phone.question, 'd1');
          expect(phone.works, isFalse);

          phone.says('commander_question_close', {'requestId': 'd1'});
          expect(phone.works, isFalse);
          phone.asks('q1');
          expect(phone.works, isTrue);
        });
      }
    });

    test("is not one it lists as idle, which the engine's own dialog holds "
        'up', () {
      onPhone((phone) {
        phone
          ..says('turn_started')
          ..asksItself()
          ..dialledAnew();
        expect(phone.question, 'd1');
        expect(phone.works, isFalse);

        phone.asksItself();
        expect(phone.works, isFalse);
      });
    });
  });

  group('a question open at work', () {
    test('holds the turn however long it stands, and then the turn has its '
        'full time to be heard of', () {
      for (final (closes, beats) in <(void Function(_Phone), bool)>[
        (
          (phone) =>
              phone.says('commander_question_close', {'requestId': 'q1'}),
          false,
        ),
        (
          (phone) =>
              phone.says('commander_question_close', {'requestId': 'q1'}),
          true,
        ),
        ((phone) => phone.stillOpen([]), false),
        ((phone) => phone.stillOpen([]), true),
      ]) {
        onPhone((phone) {
          phone
            ..says('turn_started')
            ..asks('q1');
          phone.async.elapse(const Duration(minutes: 1));
          expect(phone.works, isTrue);

          closes(phone);
          expect(phone.question, isNull);
          phone.async.elapse(const Duration(seconds: 5));
          if (beats) phone.beats();
          phone.async.elapse(const Duration(milliseconds: 6999));
          expect(phone.works, isTrue);
          phone.async.elapse(const Duration(milliseconds: 1));
          expect(phone.works, beats);
        });
      }
    });

    for (final (name, end) in <(String, void Function(_Phone))>[
      ("the turn's end", (phone) => phone.says('turn_ended')),
      ('the word idle alone', (phone) => phone.rests()),
    ]) {
      test('holds nothing against $name, and brings no turn back as it closes, '
          'before that or after', () {
        for (final closesFirst in [true, false]) {
          onPhone((phone) {
            void closes() =>
                phone.says('commander_question_close', {'requestId': 'q1'});
            phone
              ..says('turn_started')
              ..asks('q1');
            phone.async.elapse(const Duration(minutes: 1));
            if (closesFirst) closes();
            expect(phone.works, isTrue);
            end(phone);
            expect(phone.works, isFalse);
            if (!closesFirst) closes();
            expect(phone.works, isFalse);
          });
        }
      });
    }

    test('and answered elsewhere while the phone was away goes, and the turn '
        'goes on in every step', () {
      for (final state in ['working', 'unknown']) {
        onPhone((phone) {
          phone
            ..says('turn_started')
            ..asks('q1');
          phone.async.elapse(const Duration(minutes: 1));
          final works = phone.worksFromNow();
          final lists = phone.holds('agents_list');
          phone
            ..dialledAnew()
            ..stillOpen([]);
          expect(phone.question, isNull);
          lists.single.complete(_agents(state));
          phone.async.elapse(const Duration(seconds: 5));
          phone.beats();
          phone.async.elapse(const Duration(seconds: 11));
          expect(phone.works, isTrue, reason: state);
          expect(works, isNotEmpty);
          expect(works, isNot(contains(false)), reason: state);
        });
      }
    });

    test('whose turn was stopped while the phone was away goes, and the turn '
        'with the list', () {
      onPhone((phone) {
        phone
          ..says('turn_started')
          ..asks('q1');
        final lists = phone.holds('agents_list');
        phone
          ..dialledAnew()
          ..stillOpen([]);
        expect(phone.works, isTrue);
        lists.single.complete(_agents('idle'));
        phone.async.flushMicrotasks();
        expect(phone.works, isFalse);
      });
    });
  });

  // The computer tells a line that came up each question still open, then which are open at all
  // (cli/src/core/questions.ts `reannounceRemote`); down a line that was kept, each as it comes.
  group('the open question', () {
    test('that opened while away, on a new line', () {
      onPhone((phone) {
        phone
          ..dialledAnew()
          ..asks('q1')
          ..stillOpen(['q1']);

        expect(phone.question, 'q1');
      });
    });

    for (final (name, ends) in <(String, void Function(_Phone))>[
      (
        'whose socket closed',
        (phone) => phone.status(ConnectionStatus.reconnecting),
      ),
      (
        'that was given back',
        (phone) => phone.status(ConnectionStatus.disconnected),
      ),
      (
        'that the app dials anew',
        (phone) => phone.status(ConnectionStatus.connecting),
      ),
    ]) {
      test('stands over a line $name, until the next one says that it was '
          'answered elsewhere', () {
        onPhone((phone) {
          phone.asks('q1');
          ends(phone);
          expect(phone.question, 'q1');
          phone.status(ConnectionStatus.connected);
          expect(phone.question, 'q1', reason: 'the computer has yet to say');

          phone.stillOpen([]);
          expect(phone.question, isNull);
        });
      });
    }

    for (final (name, leaves) in <(String, Future<void> Function(_Phone))>[
      (
        'of a computer that leaves the account',
        (phone) {
          phone.rig.api.onMachines = () async => const [];
          return phone.app.refreshMachines();
        },
      ),
      ('of a phone that signs out', (phone) => phone.app.logout()),
    ]) {
      test('$name goes at once, and its turn with it', () {
        onPhone((phone) {
          phone
            ..says('turn_started')
            ..asks('q1');
          final machine = phone.app.stateOf('m')!;
          unawaited(leaves(phone));
          phone.async.flushMicrotasks();
          expect(machine.blockedAgents, isEmpty);
          expect(machine.processingAgentIds, isEmpty);
        });
      });
    }

    test('that took the place of one answered elsewhere, on a new line', () {
      onPhone((phone) {
        phone
          ..asks('q1')
          ..dialledAnew()
          ..asks('q2')
          ..stillOpen(['q2']);

        expect(phone.question, 'q2');
      });
    });

    test('that opened, and that was answered, on a line that was kept', () {
      onPhone((phone) {
        phone
          ..awayAndBack()
          ..asks('q1');
        expect(phone.question, 'q1');

        phone.awayAndBack();
        expect(phone.question, 'q1');
        phone.says('commander_question_close', {'requestId': 'q1'});
        expect(phone.question, isNull);
      });
    });
  });
}

/// A computer's list: agent `a`, whose row says [state], or no activity at all.
/// The computer's list: `a` at [state], its last turn [failed] or not (#6170).
Map<String, dynamic> _agents(String? state, {bool failed = false}) => {
  'agents': [
    agentJson(
      'a',
      extra: {
        'activity': state == null ? null : {'state': state},
        if (failed) 'lastTurn': 'failed',
      },
    ),
  ],
};

/// A computer's socket that may dial again, which is counted and never done.
class _Line extends ScriptedConn {
  _Line({super.clock});

  /// When it last heard its machine ([WsConn.lastHeardFromMachineAt]).
  DateTime? heard;

  /// When each request still waiting for its answer was asked, the oldest first.
  final List<DateTime> _waiting = [];

  /// What a dial does to the requests still waiting.
  void Function()? onRedial;

  /// Done as the line is up, for a load that waits for it.
  Completer<void>? comingUp;

  @override
  DateTime? get lastHeardFromMachineAt => heard;

  @override
  DateTime? get waitingSince => _waiting.firstOrNull;

  @override
  Future<void> waitUntilReady({required Duration timeout}) =>
      comingUp?.future ?? super.waitUntilReady(timeout: timeout);

  @override
  bool get canForceReconnect => true;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final asked = clock();
    _waiting.add(asked);
    try {
      return await super.request(type, payload: payload, timeout: timeout);
    } finally {
      _waiting.remove(asked);
    }
  }

  @override
  Future<void> forceReconnect() async {
    await super.forceReconnect();
    onRedial?.call();
  }
}

/// The phone, its computers' lines, and what they say.
class _Phone {
  _Phone(this.async, this.rig);

  final FakeAsync async;
  final ViewerRig rig;

  AppNotifier get app => rig.app;

  _Line line([String id = 'm']) => rig.conns[id]! as _Line;

  bool get works => app.agentIsProcessing('m', 'a');
  bool get failed => app.stateOf('m')!.failedTurnAgents.contains('a');
  String? get question => app.questionFor('m', 'a')?.requestId;

  void status(ConnectionStatus status, [String id = 'm']) {
    app.connectionStatusForTest(id, status);
    async.flushMicrotasks();
  }

  /// A forced dial, which says only that it connects (`WsConn.forceReconnect`), and is up.
  void dialledAnew() {
    status(ConnectionStatus.connecting);
    status(ConnectionStatus.connected);
  }

  void awayAndBack() {
    app.handleAppPaused();
    app.handleAppResumed();
    async.flushMicrotasks();
  }

  /// Each [type] from now on waits for the test's own answer.
  List<Completer<Map<String, dynamic>>> holds(String type, [String id = 'm']) {
    final asked = <Completer<Map<String, dynamic>>>[];
    line(id).answers[type] = (_) {
      asked.add(Completer());
      return asked.last.future;
    };
    return asked;
  }

  /// Each [type] from now on runs out its time.
  void unanswered(String type, [String id = 'm']) =>
      line(id).answers[type] = (_) async {
        await Future<void>.delayed(line(id).timeouts[type]!);
        throw WsRequestTimeout(type);
      };

  void lists(String? state, [String id = 'm', bool failed = false]) =>
      line(id).answers['agents_list'] = (_) => _agents(state, failed: failed);

  void says(String type, [Map<String, dynamic> payload = const {}]) {
    unawaited(push(rig, 'm', type, {'agentId': 'a', ...payload}));
    async.flushMicrotasks();
  }

  /// A turn that ends in an error.
  void fails() {
    says('turn_started');
    says('turn_ended', {'error': true});
  }

  /// A beat of a turn, which the relay carries as any frame of the computer's.
  void beats() {
    line()
      ..heard = app.syncClock()
      ..heardOverRelay = app.syncClock();
    says('turn_heartbeat');
  }

  void asks(String requestId) => says('commander_question', {
    'requestId': requestId,
    'questions': [
      {
        'q': 'Proceed?',
        'options': ['Yes', 'No'],
      },
    ],
  });

  /// The engine's own dialog, which is of no turn.
  void asksItself() => says('commander_question', {
    'requestId': 'd1',
    'questions': <Object?>[],
    'dialog': 'trust',
    'line': 'Trust this folder?',
  });

  /// The word idle, with no turn's end.
  void rests() => says('agent_activity', {
    'activity': {'state': 'idle'},
  });

  /// Whether the agent works, at each change told from now on.
  List<bool> worksFromNow() {
    final seen = <bool>[];
    app.addListener(() => seen.add(works));
    return seen;
  }

  void stillOpen(List<String> requestIds) =>
      says('commander_questions_open', {'requestIds': requestIds});
}
