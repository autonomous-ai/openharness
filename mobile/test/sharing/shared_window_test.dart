import 'dart:async';
import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/ws/ws_conn.dart' show WsRequestTimeout;

import 'fake_shared_dial.dart';

/// Another account's harness reaches the phone through one of the account's own computers: the
/// window picks the computer, opens the share there, and moves on when that computer cannot carry
/// it. The relay and the carrying computer are played by the test ([FakeSharedDial]).
void main() {
  SharedHarness grant({String permission = 'write', String id = 'g1'}) =>
      SharedHarness(
        id: id,
        agentId: 'x',
        name: 'Launch',
        permission: permission,
      );

  late FakeSharedDial dial;
  late List<String> computers;
  late int changes, shareChanges, terminalAsks;
  late List<(String, Map<String, dynamic>)> frames;
  late List<Uint8List> output;

  SharedWindow window({
    SharedHarness? share,
    String owner = 'om',
    List<String> own = const ['m1', 'm2', 'm3'],
  }) {
    dial = FakeSharedDial();
    computers = [...own];
    changes = shareChanges = terminalAsks = 0;
    frames = [];
    output = [];
    return SharedWindow(
      ownerMachineId: owner,
      grant: share ?? grant(),
      computers: () => computers,
      dial: dial.call,
      onChanged: () => changes++,
      onFrame: (type, payload) => frames.add((type, payload)),
      onBinary: (frame) async => output.add(frame),
      onShareChanged: () => shareChanges++,
      askTerminal: () => terminalAsks++,
    );
  }

  /// [window] open and live through [machineId].
  SharedWindow live(
    FakeAsync async, {
    SharedHarness? share,
    String machineId = 'm1',
    bool readOnly = false,
  }) {
    final shared = window(share: share);
    unawaited(shared.open());
    async.flushMicrotasks();
    dial[machineId].up();
    dial[machineId].answer(readOnly: readOnly);
    async.flushMicrotasks();
    expect(shared.status, SharedWindowStatus.live);
    return shared;
  }

  final keys = Uint8List.fromList([1, 2, 3]);

  test('the computer carrying it is taken out: another one carries it', () {
    fakeAsync((async) {
      final shared = live(async);
      shared.computerGone('m2');
      async.flushMicrotasks();
      expect(dial.dialled, ['m1']);
      computers.remove('m1');
      shared.computerGone('m1');
      async.flushMicrotasks();
      expect(dial.dialled, ['m1', 'm2']);
      expect(shared.status, isNot(SharedWindowStatus.live));
      unawaited(shared.close());
      async.flushMicrotasks();
    });
  });

  test('opens the share through the first of the account\'s own computers', () {
    fakeAsync((async) {
      final shared = window(own: ['om', 'm1', 'm2']);
      unawaited(shared.open());
      async.flushMicrotasks();
      // The owner's machine is another account's: never dialled, even listed.
      expect(dial.dialled, ['m1']);
      expect(shared.status, SharedWindowStatus.connecting);
      expect(shared.readOnly, isTrue);

      dial['m1'].up();
      expect(dial['m1'].payloadsOf(sharedWindowOpen), [
        {'machineId': 'om', 'shareId': 'g1'},
      ]);
      dial['m1'].answer(readOnly: false);
      async.flushMicrotasks();
      expect(
        (shared.status, shared.readOnly),
        (SharedWindowStatus.live, false),
      );
      expect(changes, greaterThan(0));
      expect(dial.dialled, ['m1']);
    });
  });

  test('the window\'s frames and keys go to the carrying computer, and its frames and output come back', () {
    fakeAsync((async) {
      final shared = live(async);
      final m1 = dial['m1'];
      m1.heard = DateTime.utc(2026, 12, 17);
      expect(shared.lastHeardAt, DateTime.utc(2026, 12, 17));

      late bool sent, typed;
      shared
          .sendFrame('terminal_open', {'agentId': 'x', 'takeover': false})
          .then((ok) => sent = ok);
      shared.sendBinary(keys).then((ok) => typed = ok);
      async.flushMicrotasks();
      expect((sent, typed), (true, true));
      expect(m1.frames.single.$1, 'terminal_open');
      expect(m1.frames.single.$2, {'agentId': 'x', 'takeover': false});
      expect(m1.bytes, [keys]);

      unawaited(
        m1.event('terminal_ready', {'requestId': 't', 'streamId': 's'}),
      );
      unawaited(m1.onBinary(keys));
      async.flushMicrotasks();
      expect(frames.single.$1, 'terminal_ready');
      expect(frames.single.$2, {'requestId': 't', 'streamId': 's'});
      expect(output, [keys]);
    });
  });

  test('nothing goes up before it is open', () {
    fakeAsync((async) {
      final shared = window();
      unawaited(shared.open());
      async.flushMicrotasks();
      dial['m1'].up();
      late bool sent, typed;
      shared
          .sendFrame('terminal_open', {'agentId': 'x'})
          .then((ok) => sent = ok);
      shared.sendBinary(keys).then((ok) => typed = ok);
      async.flushMicrotasks();
      expect((sent, typed), (false, false));
      expect(dial['m1'].frames, isEmpty);
      expect(dial['m1'].bytes, isEmpty);
    });
  });

  // A shared agent's chat is asked of the owner through the carrying computer, as its terminal is.
  group('a request', () {
    const read = 'observer_chat_read';

    /// [shared]'s chat read as far as it went: its answer, its error, or null while it waits.
    Object? Function() asking(SharedWindow shared) {
      Object? outcome;
      shared
          .request(read, {'agentId': 'x'})
          .then<void>(
            (answer) => outcome = answer,
            onError: (Object error) => outcome = error,
          );
      return () => outcome;
    }

    test(
      'goes on the carrying connection while live, and its answer comes back',
      () {
        fakeAsync((async) {
          final shared = live(async);
          final m1 = dial['m1'];
          final outcome = asking(shared);
          async.flushMicrotasks();
          expect(m1.payloadsOf(read), [
            {'agentId': 'x'},
          ]);

          m1.requests.last.answer.complete({
            'requestId': 'r',
            'events': const [],
            'more': false,
          });
          async.flushMicrotasks();
          expect(outcome(), {'requestId': 'r', 'events': [], 'more': false});
        });
      },
    );

    test('unanswered, fails after 30 s', () {
      fakeAsync((async) {
        final shared = live(async);
        final outcome = asking(shared);
        async.elapse(const Duration(seconds: 29));
        expect(outcome(), isNull);
        async.elapse(const Duration(seconds: 1));
        expect(outcome(), isA<WsRequestTimeout>());
      });
    });

    test('connecting, owner away, a connection not ready, or ended: throws, and nothing is asked', () {
      fakeAsync((async) {
        final shared = window();
        unawaited(shared.open());
        async.flushMicrotasks();
        final m1 = dial['m1'];
        Object? now() {
          final outcome = asking(shared);
          async.flushMicrotasks();
          return outcome();
        }

        expect(now(), isStateError);
        m1.up();
        expect(shared.status, SharedWindowStatus.connecting);
        expect(now(), isStateError);

        m1.refuse('OWNER_OFFLINE');
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.ownerAway);
        expect(now(), isStateError);

        async.elapse(const Duration(seconds: 1));
        m1.answer(readOnly: false);
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.live);
        // Not ready before its status says so (a redial on its way): the request would wait in
        // the connection's queue and leave on its next session, which carries no window.
        m1.ready = false;
        expect(now(), isStateError);
        m1.ready = true;

        unawaited(m1.event(sharedWindowClosed, {'code': 'ACCESS_REMOVED'}));
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.ended);
        expect(now(), isStateError);
        expect(m1.payloadsOf(read), isEmpty);
      });
    });
  });

  test('a read grant stays read whatever the computer says; nothing typed leaves the phone', () {
    fakeAsync((async) {
      final shared = live(async, share: grant(permission: 'read'));
      expect(shared.readOnly, isTrue);
      late bool sent, typed;
      shared
          .sendFrame('terminal_open', {'agentId': 'x'})
          .then((ok) => sent = ok);
      shared.sendBinary(keys).then((ok) => typed = ok);
      async.flushMicrotasks();
      // It watches; it never types.
      expect((sent, typed), (true, false));
      expect(dial['m1'].bytes, isEmpty);
    });
  });

  test('a write grant the carrying computer answers read is read', () {
    fakeAsync((async) {
      final shared = live(async, readOnly: true);
      expect(shared.readOnly, isTrue);
      late bool typed;
      shared.sendBinary(keys).then((ok) => typed = ok);
      async.flushMicrotasks();
      expect(typed, isFalse);
      expect(dial['m1'].bytes, isEmpty);
    });
  });

  test('an older computer, a refusal, or a full one: the next computer', () {
    fakeAsync((async) {
      final shared = window(own: ['m1', 'm2', 'm3', 'm4']);
      unawaited(shared.open());
      async.flushMicrotasks();
      for (final (machineId, code) in [
        ('m1', 'UNSUPPORTED'),
        ('m2', 'NOT_ALLOWED'),
        ('m3', 'BUSY'),
      ]) {
        dial[machineId].up();
        dial[machineId].refuse(code);
        async.flushMicrotasks();
        // A computer's refusal is never the share ending.
        expect(shared.status, SharedWindowStatus.connecting);
        expect(dial[machineId].closed, isTrue);
      }
      expect(dial.dialled, ['m1', 'm2', 'm3', 'm4']);

      dial['m4'].up();
      dial['m4'].answer(readOnly: false);
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.live);
    });
  });

  // A computer from before shared chat opens the share and says nothing of Chat: its terminal works,
  // and only another of the account's computers can pass the agent's Chat (AGENTS.md 14).
  group('a computer from before shared chat', () {
    /// [machineId] up, and the share open there: by default from a computer from before shared
    /// chat, else [chat] as [ScriptedConn.answer] says it.
    void opens(FakeAsync async, String machineId, {bool? chat}) {
      dial[machineId].up();
      dial[machineId].answer(readOnly: false, chat: chat);
      async.flushMicrotasks();
    }

    /// A window over [own], its first computer one from before shared chat: open there, and let go.
    SharedWindow passedOver(
      FakeAsync async, {
      List<String> own = const ['m1', 'm2', 'm3'],
    }) {
      final shared = window(own: own);
      unawaited(shared.open());
      async.flushMicrotasks();
      opens(async, own[0]);
      expect(dial.dialled, [own[0], own[1]]);
      return shared;
    }

    test('is let go while another is left, before it carries anything; one '
        'that speaks for the owner is kept, passing Chat or not', () {
      for (final passes in [true, false]) {
        fakeAsync((async) {
          final shared = passedOver(async);
          expect(shared.status, SharedWindowStatus.connecting);
          expect(changes, 0);
          expect(dial['m1'].closed, isTrue);

          opens(async, 'm2', chat: passes);
          expect(
            (shared.status, shared.chat, shared.readOnly),
            (SharedWindowStatus.live, passes, false),
          );
          expect(dial.dialled, ['m1', 'm2']);
        });
      }
    });

    test(
      'every one of them: the last to open carries it, typing, with no Chat',
      () {
        fakeAsync((async) {
          final shared = passedOver(async, own: ['m1', 'm2']);
          opens(async, 'm2');
          expect(
            (shared.status, shared.chat, shared.readOnly),
            (SharedWindowStatus.live, false, false),
          );
          expect(dial.dialled, ['m1', 'm2']);
          expect(dial['m2'].closed, isFalse);
        });
      },
    );

    test('let go, and none of the rest opens it: carried by it again', () {
      fakeAsync((async) {
        final shared = passedOver(async);
        dial['m2'].up();
        dial['m2'].refuse('NOT_ALLOWED');
        async.flushMicrotasks();
        dial['m3'].refuseLink();
        async.flushMicrotasks();
        expect(dial.dialled, ['m1', 'm2', 'm3', 'm1']);
        opens(async, 'm1');
        expect(
          (shared.status, shared.chat, shared.readOnly),
          (SharedWindowStatus.live, false, false),
        );
      });
    });

    test('carried again once a round: should it not open, none is left', () {
      fakeAsync((async) {
        final shared = passedOver(async, own: ['m1', 'm2']);
        dial['m2'].refuseLink();
        async.flushMicrotasks();
        expect(dial.dialled, ['m1', 'm2', 'm1']);
        dial['m1'].refuseLink();
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.noComputer);
        async.elapse(const Duration(hours: 1));
        expect(dial.dialled, ['m1', 'm2', 'm1']);
      });
    });

    test('one gone from the list meanwhile is not dialled again', () {
      fakeAsync((async) {
        final shared = passedOver(async, own: ['m1', 'm2']);
        computers = ['m2'];
        dial['m2'].refuseLink();
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.noComputer);
        expect(dial.dialled, ['m1', 'm2']);
      });
    });

    test('carrying it, keeps it through a lost connection', () {
      fakeAsync((async) {
        final shared = passedOver(async, own: ['m1', 'm2']);
        opens(async, 'm2');
        dial['m2'].lose();
        opens(async, 'm2');
        expect(shared.status, SharedWindowStatus.live);
        expect(dial['m2'].payloadsOf(sharedWindowOpen), hasLength(2));
        expect(dial.dialled, ['m1', 'm2']);
      });
    });
  });

  // The carrying computer's relay waits 15 s for the owner's machine once it has read the list of
  // shares (cli/src/sharing/relay.ts), so an owner already away is answered after that: the answer
  // is the computer's, and says the owner is away, not that this computer cannot carry it.
  test('the computer\'s answer after 16 s that the owner is away keeps that computer', () {
    fakeAsync((async) {
      final shared = window();
      unawaited(shared.open());
      async.flushMicrotasks();
      final m1 = dial['m1']..up();
      async.elapse(const Duration(seconds: 16));
      expect(shared.status, SharedWindowStatus.connecting);
      expect(dial.dialled, ['m1']);

      m1.refuse('SHARE_UNAVAILABLE');
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.ownerAway);
      expect(m1.closed, isFalse);
      async.elapse(const Duration(seconds: 1));
      expect(m1.payloadsOf(sharedWindowOpen), hasLength(2));
      expect(dial.dialled, ['m1']);
    });
  });

  // Its open may still run there (a slow list of shares, then its relay's 15 s for the owner), and a
  // computer carries one window a connection (remoteWindows.ts): asked again on the same connection
  // it answers BUSY, and the phone passed it over, to noComputer and no timer.
  test('a computer that does not answer in 30 s: owner away there, asked again on a fresh connection to it', () {
    fakeAsync((async) {
      final shared = window();
      unawaited(shared.open());
      async.flushMicrotasks();
      final m1 = dial['m1']..up();
      async.elapse(const Duration(seconds: 29));
      expect(shared.status, SharedWindowStatus.connecting);
      async.elapse(const Duration(seconds: 1));
      expect(shared.status, SharedWindowStatus.ownerAway);
      expect(m1.closed, isFalse);
      expect(dial.dialled, ['m1']);

      async.elapse(const Duration(seconds: 1));
      expect(m1.forcedRedials, 1);
      expect(m1.payloadsOf(sharedWindowOpen), hasLength(1));
      m1.up();
      expect(m1.payloadsOf(sharedWindowOpen), hasLength(2));
      m1.answer(readOnly: false);
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.live);
      expect(dial.dialled, ['m1']);

      // The same from a pocket: back in front, a fresh connection asks.
      m1.lose();
      m1.up();
      async.elapse(SharedWindow.openTimeout);
      expect(shared.status, SharedWindowStatus.ownerAway);
      shared.pause();
      shared.resume();
      expect(m1.forcedRedials, 2);
      expect(m1.payloadsOf(sharedWindowOpen), hasLength(3));
    });
  });

  test('the carrying computer goes offline: the next computer carries it', () {
    fakeAsync((async) {
      final shared = live(async);
      // The socket drops, and its redial is refused: that computer is off.
      dial['m1'].lose();
      expect(shared.status, SharedWindowStatus.connecting);
      unawaited(
        dial['m1'].event('machine_select_error', {
          'machineId': 'm1',
          'error': 'MACHINE_OFFLINE',
        }),
      );
      async.flushMicrotasks();
      expect(dial['m1'].closed, isTrue);
      expect(dial.dialled, ['m1', 'm2']);
      computers = ['m2', 'm3'];

      dial['m2'].up();
      dial['m2'].answer(readOnly: false);
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.live);

      // The relay says the carrying computer went away, the socket still up.
      unawaited(
        dial['m2'].event('node_status', {
          'online': false,
          'reason': 'unreachable',
        }),
      );
      async.flushMicrotasks();
      expect(dial['m2'].closed, isTrue);
      expect(dial.dialled, ['m1', 'm2', 'm3']);
      expect(shared.status, SharedWindowStatus.connecting);

      // A computer this phone holds no link to stops its connection for good.
      dial['m3'].refuseLink();
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.noComputer);
    });
  });

  test('no computer of the account can carry it: noComputer, and only a new machine list, the way back or a retry tries again', () {
    fakeAsync((async) {
      final shared = window(own: []);
      unawaited(shared.open());
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.noComputer);
      expect(dial.dialled, isEmpty);

      computers = ['m1'];
      shared.computersChanged();
      async.flushMicrotasks();
      dial['m1'].up();
      dial['m1'].refuse('UNSUPPORTED');
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.noComputer);

      // No timer of its own: nothing is dialled while nothing says to.
      async.elapse(const Duration(hours: 1));
      expect(dial.dialled, ['m1']);

      computers = ['m1', 'm2'];
      shared.computersChanged();
      async.flushMicrotasks();
      expect(dial.dialled, ['m1', 'm1']);
      dial['m1'].up();
      dial['m1'].refuse('UNSUPPORTED');
      async.flushMicrotasks();
      expect(dial.dialled, ['m1', 'm1', 'm2']);
      dial['m2'].refuseLink();
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.noComputer);

      shared.resume();
      async.flushMicrotasks();
      expect(dial.dialled, ['m1', 'm1', 'm2', 'm1']);
      dial['m1'].refuseLink();
      async.flushMicrotasks();
      dial['m2'].refuseLink();
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.noComputer);

      // The person's retry.
      unawaited(shared.open());
      async.flushMicrotasks();
      expect(dial.dialled, ['m1', 'm1', 'm2', 'm1', 'm2', 'm1']);
      dial['m1'].up();
      dial['m1'].answer(readOnly: false);
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.live);

      // A new list while it is carried changes nothing.
      shared.computersChanged();
      async.flushMicrotasks();
      expect(dial.dialled, hasLength(6));
    });
  });

  test('owner away: asked again 1 s, 2 s, 4 s … 30 s after each answer, on the same connection', () {
    fakeAsync((async) {
      final shared = window();
      unawaited(shared.open());
      async.flushMicrotasks();
      final m1 = dial['m1']..up();
      int opens() => m1.payloadsOf(sharedWindowOpen).length;

      // As the computer answers for an owner who is not there: once its relay stopped waiting for
      // the owner's machine, 15 s after its list read.
      void away(String code) {
        async.elapse(const Duration(seconds: 16));
        m1.refuse(code);
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.ownerAway);
      }

      away('OWNER_OFFLINE');
      for (final (wait, code) in [
        (1, 'SHARE_UNAVAILABLE'),
        (2, 'OWNER_OFFLINE'),
        (4, 'OWNER_OFFLINE'),
        (8, 'OWNER_OFFLINE'),
        (16, 'OWNER_OFFLINE'),
        (30, 'OWNER_OFFLINE'),
        (30, 'OWNER_OFFLINE'),
      ]) {
        final before = opens();
        async.elapse(Duration(milliseconds: wait * 1000 - 1));
        expect(opens(), before, reason: 'not before $wait s');
        async.elapse(const Duration(milliseconds: 1));
        expect(opens(), before + 1, reason: 'at $wait s');
        away(code);
      }
      async.elapse(const Duration(seconds: 30));
      m1.answer(readOnly: false);
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.live);

      // Away again: the waits start over.
      unawaited(m1.event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}));
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.ownerAway);
      final before = opens();
      async.elapse(const Duration(seconds: 1));
      expect(opens(), before + 1);
      expect(dial.dialled, ['m1']);
    });
  });

  for (final (code, words) in [
    ('SHARING_ENDED', 'Sharing ended'),
    ('ACCESS_REMOVED', 'Access removed'),
  ]) {
    for (final refused in [true, false]) {
      test(
        '$code ${refused ? 'refusing the open' : 'closing it'} ends it for good',
        () {
          fakeAsync((async) {
            final shared = refused ? window() : live(async);
            if (refused) {
              unawaited(shared.open());
              async.flushMicrotasks();
              dial['m1'].up();
              dial['m1'].refuse(code);
            } else {
              unawaited(dial['m1'].event(sharedWindowClosed, {'code': code}));
            }
            async.flushMicrotasks();
            expect(shared.status, SharedWindowStatus.ended);
            expect(shared.endedText, words);
            expect(dial['m1'].closed, isTrue);

            final opens = dial['m1'].payloadsOf(sharedWindowOpen).length;
            shared.computersChanged();
            shared.resume();
            unawaited(shared.open());
            async.elapse(const Duration(hours: 1));
            expect(dial.dialled, ['m1']);
            expect(dial['m1'].payloadsOf(sharedWindowOpen), hasLength(opens));
            late bool sent;
            shared.sendFrame('terminal_open', {}).then((ok) => sent = ok);
            async.flushMicrotasks();
            expect(sent, isFalse);
          });
        },
      );
    }
  }

  test(
    'sharedEndText says Access removed for that code, else Sharing ended',
    () {
      expect(sharedEndText('ACCESS_REMOVED'), 'Access removed');
      expect(sharedEndText('SHARING_ENDED'), 'Sharing ended');
      expect(sharedEndText('anything else'), 'Sharing ended');
    },
  );

  test('WRITE_REMOVED turns it read for good', () {
    fakeAsync((async) {
      final shared = live(async);
      expect(shared.readOnly, isFalse);
      final before = changes;
      unawaited(
        dial['m1'].event('terminal_closed', {
          'streamId': 's',
          'code': 'WRITE_REMOVED',
        }),
      );
      async.flushMicrotasks();
      expect(shared.readOnly, isTrue);
      expect(changes, greaterThan(before));
      // The window's to act on, not the terminal's.
      expect(frames, isEmpty);

      late bool typed;
      shared.sendBinary(keys).then((ok) => typed = ok);
      async.flushMicrotasks();
      expect(typed, isFalse);

      // Even a later open the computer answers write.
      dial['m1'].lose();
      dial['m1'].up();
      dial['m1'].answer(readOnly: false);
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.live);
      expect(shared.readOnly, isTrue);
    });
  });

  test(
    'the owner\'s word that the share changed is the page\'s to read again',
    () {
      fakeAsync((async) {
        final shared = live(async);
        unawaited(dial['m1'].event('observer_share_changed'));
        async.flushMicrotasks();
        expect(shareChanges, 1);
        expect(frames, isEmpty);
        expect(shared.status, SharedWindowStatus.live);
      });
    },
  );

  test('a lost connection opens again on its next connected', () {
    fakeAsync((async) {
      final shared = live(async);
      dial['m1'].lose();
      expect(shared.status, SharedWindowStatus.connecting);
      async.elapse(const Duration(minutes: 1));
      expect(dial['m1'].payloadsOf(sharedWindowOpen), hasLength(1));
      dial['m1'].up();
      expect(dial['m1'].payloadsOf(sharedWindowOpen), hasLength(2));
      dial['m1'].answer(readOnly: false);
      async.flushMicrotasks();
      expect(shared.status, SharedWindowStatus.live);
      expect(dial.dialled, ['m1']);
    });
  });

  test(
    'a stalled open dials the carrying connection again, and only a live one',
    () {
      fakeAsync((async) {
        final shared = window();
        unawaited(shared.open());
        async.flushMicrotasks();
        late bool redialled;
        shared.forceReconnect().then((did) => redialled = did);
        async.flushMicrotasks();
        expect(redialled, isFalse);
        expect(dial['m1'].forcedRedials, 0);

        dial['m1'].up();
        dial['m1'].answer(readOnly: false);
        async.flushMicrotasks();
        shared.forceReconnect().then((did) => redialled = did);
        async.flushMicrotasks();
        expect(redialled, isTrue);
        expect(dial['m1'].forcedRedials, 1);
        expect(shared.status, SharedWindowStatus.connecting);
        dial['m1'].up();
        expect(dial['m1'].payloadsOf(sharedWindowOpen), hasLength(2));
      });
    },
  );

  test('in a pocket it opens nothing; back in front, at once', () {
    fakeAsync((async) {
      final shared = window();
      unawaited(shared.open());
      async.flushMicrotasks();
      final m1 = dial['m1'];

      // Connected while away: the open waits for the way back.
      shared.pause();
      m1.up();
      expect(m1.payloadsOf(sharedWindowOpen), isEmpty);
      shared.resume();
      expect(m1.redialsNow, 1);
      expect(m1.payloadsOf(sharedWindowOpen), hasLength(1));

      // The owner away: no reopen while in a pocket.
      m1.refuse('OWNER_OFFLINE');
      async.flushMicrotasks();
      shared.pause();
      async.elapse(const Duration(minutes: 5));
      expect(m1.payloadsOf(sharedWindowOpen), hasLength(1));
      shared.resume();
      expect(m1.payloadsOf(sharedWindowOpen), hasLength(2));

      // A computer passed over while away: the next one is dialled only on the way back.
      m1.refuse('BUSY');
      shared.pause();
      async.flushMicrotasks();
      expect(m1.closed, isTrue);
      expect(dial.dialled, ['m1']);
      shared.computersChanged();
      async.elapse(const Duration(minutes: 5));
      expect(dial.dialled, ['m1']);
      shared.resume();
      async.flushMicrotasks();
      expect(dial.dialled, ['m1', 'm1']);
    });
  });

  // Desktop `shared_terminal_watch.dart`: a terminal the owner's machine answered is not running is
  // asked for again every 10 s, the label sticky across the asks; once it runs, never again.
  group('the owner\'s terminal not running', () {
    test('is asked for again every 10 s, sticky, until it runs', () {
      fakeAsync((async) {
        final shared = live(async);
        expect(shared.terminalStopped, isFalse);

        shared.terminalStopped = true;
        async.elapse(const Duration(seconds: 9));
        expect(terminalAsks, 0);
        async.elapse(const Duration(seconds: 1));
        expect(terminalAsks, 1);
        // Told again by every answer that it still is not: still one clock.
        shared.terminalStopped = true;
        shared.terminalStopped = true;
        expect(async.periodicTimerCount, 1);
        async.elapse(const Duration(seconds: 10));
        expect(terminalAsks, 2);
        expect(shared.terminalStopped, isTrue);

        shared.terminalStopped = false;
        async.elapse(const Duration(minutes: 5));
        expect(terminalAsks, 2);
        expect(async.periodicTimerCount, 0);
      });
    });

    test('asks nothing in a pocket; back in front, every 10 s again', () {
      fakeAsync((async) {
        final shared = live(async);
        shared.terminalStopped = true;
        shared.pause();
        async.elapse(const Duration(minutes: 5));
        expect(terminalAsks, 0);
        expect(async.periodicTimerCount, 0);

        shared.resume();
        async.elapse(const Duration(seconds: 10));
        expect(terminalAsks, 1);
      });
    });

    test('asks nothing once the window is not live', () {
      fakeAsync((async) {
        final shared = live(async);
        shared.terminalStopped = true;
        unawaited(
          dial['m1'].event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}),
        );
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.ownerAway);
        expect(async.periodicTimerCount, 0);
        async.elapse(const Duration(seconds: 30));
        expect(terminalAsks, 0);
      });
    });

    test('asks nothing once the share ends', () {
      fakeAsync((async) {
        final shared = live(async);
        shared.terminalStopped = true;
        unawaited(
          dial['m1'].event(sharedWindowClosed, {'code': 'SHARING_ENDED'}),
        );
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.ended);
        async.elapse(const Duration(minutes: 5));
        expect(terminalAsks, 0);
        expect(async.periodicTimerCount, 0);
      });
    });

    test('asks nothing once the window closes', () {
      fakeAsync((async) {
        final shared = live(async);
        shared.terminalStopped = true;
        unawaited(shared.close());
        async.flushMicrotasks();
        async.elapse(const Duration(minutes: 5));
        expect(terminalAsks, 0);
        expect(async.periodicTimerCount, 0);
        shared.terminalStopped = true;
        expect(async.periodicTimerCount, 0);
      });
    });
  });

  test('close lets the connection go, and nothing opens after', () {
    fakeAsync((async) {
      final shared = window();
      unawaited(shared.open());
      async.flushMicrotasks();
      dial['m1'].up();
      dial['m1'].refuse('OWNER_OFFLINE');
      async.flushMicrotasks();
      unawaited(shared.close());
      async.flushMicrotasks();
      expect(dial['m1'].closed, isTrue);
      async.elapse(const Duration(minutes: 5));
      shared.resume();
      shared.computersChanged();
      unawaited(shared.open());
      async.flushMicrotasks();
      expect(dial.dialled, ['m1']);
      expect(dial['m1'].payloadsOf(sharedWindowOpen), hasLength(1));
    });
  });

  test(
    'its log lines name no share id and no name, and computers by 8 characters',
    () {
      final lines = <String>[];
      final before = appLog;
      appLog = _Log(lines);
      addTearDown(() => appLog = before);
      const shareId = 'share-7f3a9c2e-secret';
      const owner = 'owner-machine-5d1e8b40';
      const first = 'mine-first-0a1b2c3d';
      const second = 'mine-second-4e5f6a7b';
      fakeAsync((async) {
        final shared = window(
          share: grant(id: shareId),
          owner: owner,
          own: [first, second],
        );
        unawaited(shared.open());
        async.flushMicrotasks();
        dial[first].up();
        dial[first].refuse('BUSY');
        async.flushMicrotasks();
        dial[second].up();
        dial[second].answer(readOnly: false);
        async.flushMicrotasks();
        unawaited(
          dial[second].event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}),
        );
        async.elapse(const Duration(seconds: 1));
        dial[second].refuse('ACCESS_REMOVED');
        async.flushMicrotasks();
        expect(shared.status, SharedWindowStatus.ended);
      });
      expect(lines, isNotEmpty);
      for (final line in lines) {
        for (final secret in [
          shareId,
          'Launch',
          owner,
          owner.substring(0, 8),
          first,
          second,
        ]) {
          expect(line, isNot(contains(secret)));
        }
      }
      expect(
        lines.where((line) => line.contains(second.substring(0, 8))),
        isNotEmpty,
      );
    },
  );
}

class _Log implements AppLog {
  _Log(this.lines);
  final List<String> lines;

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('$category $message ${error ?? ''}');
}
