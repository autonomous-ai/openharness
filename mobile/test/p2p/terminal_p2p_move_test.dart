import 'dart:async';
import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/e2ee/replay_window.dart';
import 'package:harness_mobile/e2ee/terminal_cipher.dart';
import 'package:harness_mobile/p2p/link_probe.dart';
import 'package:harness_mobile/p2p/sent_frames.dart';
import 'package:harness_mobile/p2p/terminal_p2p_link.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';

import 'fakes.dart';
import 'terminal_p2p_renew_test.dart' show Booted, flush, onTurn, policyWith;

/// #6191: a key typed on the phone right as its link is moved onto a second one was still on its way on the old one
/// when that closed, and on neither link after.
void main() {
  /// A renewal under way: the old link, and the second one beside it, not yet open. Nothing is unanswered on the
  /// old one; what goes out from here on is, until the test says so.
  (Booted, FakeTerminalP2pLink, FakeTerminalP2pLink) renewing(
    FakeAsync async, {
    bool answersProbe = true,
  }) {
    final b = onTurn(async, answersProbe: answersProbe);
    final old = b.links.created.lastWhere((l) => l.ready)..echoes = true;
    b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
    while (b.links.last.policy.turn?.credential != 'second') {
      async.elapse(const Duration(seconds: 1));
    }
    flush(async);
    old
      ..echoes = false
      ..sent.clear();
    final next = b.links.last..answersProbe = answersProbe;
    expect(next, isNot(old));
    return (b, old, next);
  }

  /// The second link opens, and any screen on its way ends the wait on the old one.
  void open(FakeAsync async, FakeTerminalP2pLink next) {
    next.open(transport: TerminalP2pTransport.relay);
    flush(async);
  }

  void drained(FakeAsync async, FakeTerminalP2pLink old) {
    old.receive(htrl(TerminalBinaryKind.output, streamA, seq: 9));
    flush(async);
  }

  void ack(FakeAsync async, Booted b, FakeTerminalP2pLink next) {
    b.plugin.handleInbound('p2p_promote_ack', {
      'sessionId': next.sessionId,
      'protocolVersion': 1,
    });
    flush(async);
  }

  Uint8List key(int seq) => htrl(TerminalBinaryKind.input, streamA, seq: seq);
  void type(FakeAsync async, Booted b, Uint8List frame) {
    b.host.sendTerminalBinary(frame);
    flush(async);
  }

  List<Object> binary(FakeTerminalP2pLink link) =>
      link.sent.whereType<Uint8List>().toList();

  test('a key on its way as the link moves is on the new link, before what follows', () {
    fakeAsync((async) {
      final (b, old, next) = renewing(async);
      open(async, next);
      type(async, b, key(41));
      expect(old.sent.last, key(41));
      drained(async, old);
      type(async, b, key(42));
      ack(async, b, next);
      expect(old.stopReason, 'renewed');
      expect(binary(next), [key(41), key(42)]);
      expect(b.host.wsBinary, isEmpty);
    });
  });

  test('sealed as they were: each key is typed once, in its order', () {
    fakeAsync((async) {
      final (b, old, next) = renewing(async);
      final seal = Uint8List.fromList(List.generate(32, (i) => i));
      final window = ReplayWindow();
      final typed = <int>[];
      void machine(Object data) {
        if (data is! Uint8List) return;
        final opened = openTerminalBinary(seal, data)!;
        if (!window.allows(opened.counter)) return;
        window.commit(opened.counter);
        typed.add(opened.frame.seq);
      }

      void press(int seq) {
        final local = key(seq);
        final sealed = sealTerminalBinary(
          seal,
          seq,
          decodeTerminalLocal(local)!,
        )!;
        unawaited(b.plugin.sendBinary(local, sealed));
        flush(async);
      }

      open(async, next);
      for (var seq = 1; seq <= 5; seq++) {
        press(seq);
      }
      // Three arrived, and nothing said so yet; the last two never do.
      binary(old).take(3).forEach(machine);
      drained(async, old);
      press(6);
      ack(async, b, next);
      expect(binary(next), hasLength(6));
      next.sent.forEach(machine);
      expect(typed, [1, 2, 3, 4, 5, 6]);
    });
  });

  test('the probe goes on the link the keys go on, behind them and ahead of '
      'the resync', () {
    fakeAsync((async) {
      final (b, old, next) = renewing(async);
      type(async, b, key(41));
      open(async, next);
      final at = old.sent.lastIndexOf(terminalP2pProbe);
      expect(at, greaterThan(old.sent.indexOf(key(41))));
      expect('${old.sent[at + 1]}', contains('terminal_resync'));
      expect(
        next.sent.whereType<String>().where((f) => f == terminalP2pProbe),
        isEmpty,
      );
    });
  });

  test('what its echo says arrived does not go again; a whole screen says '
      'nothing', () {
    fakeAsync((async) {
      final (b, old, next) = renewing(async);
      type(async, b, key(41));
      open(async, next);
      type(async, b, key(42));
      old.receive(terminalP2pProbe);
      type(async, b, key(43));
      old.receive(htrl(TerminalBinaryKind.keyframe, streamA, seq: 9));
      flush(async);
      ack(async, b, next);
      expect(binary(next), [key(42), key(43)]);
    });
  });

  test(
    'a photo sent just before the move is not in the way of the next key',
    () {
      fakeAsync((async) {
        final (b, old, next) = renewing(async);
        final piece = Uint8List.fromList([
          ...htrl(TerminalBinaryKind.input, streamA, seq: 1),
          ...Uint8List(terminalUploadChunkBytes),
        ]);
        for (var i = 0; i < 4; i++) {
          type(async, b, piece);
        }
        expect(binary(old), hasLength(4));
        open(async, next);
        old.receive(terminalP2pProbe);
        drained(async, old);
        type(async, b, key(42));
        final before = next.sent
            .takeWhile((f) => f is! Uint8List || f.length > 1000)
            .fold(0, (n, f) => n + (f is Uint8List ? f.length : '$f'.length));
        printOnFailure('$before bytes before the key');
        expect(before, lessThan(1024));
        expect(binary(next), [key(42)]);
      });
    },
  );

  test('with no terminal open the probe sent as the second link starts clears '
      'what was sent', () {
    fakeAsync((async) {
      final (b, old, next) = renewing(async);
      b.host.sendTerminalFrame('terminal_close', {'streamId': streamA});
      flush(async);
      final closing = old.sent.last;
      expect('$closing', contains('terminal_close'));
      // No drain without a terminal: the move is at once, and what has no answer yet goes again.
      open(async, next);
      expect(next.sent, [closing]);
    });
  });

  test('a frame waiting for room as the link moves goes on the new one, and '
      'drops no link', () {
    fakeAsync((async) {
      final (b, old, next) = renewing(async);
      open(async, next);
      final room = old.room = Completer<void>();
      type(async, b, key(41));
      drained(async, old);
      ack(async, b, next);
      expect(old.stopped, isTrue);
      room.complete();
      flush(async);
      expect(binary(next), [key(41)]);
      expect(next.stopped, isFalse);
      expect(b.host.wsBinary, isEmpty);
    });
  });

  test('to a machine that sends no probe back nothing goes again', () {
    fakeAsync((async) {
      final (b, old, next) = renewing(async, answersProbe: false);
      open(async, next);
      type(async, b, key(41));
      drained(async, old);
      type(async, b, key(42));
      expect(binary(next), [key(42)]);
      expect(old.sent.contains(terminalP2pProbe), isFalse);
    });
  });

  test('a link that fell to the relay hands the next one nothing', () {
    fakeAsync((async) {
      final (b, old, next) = renewing(async);
      type(async, b, key(41));
      old.drop('peer_failed');
      flush(async);
      expect(next.stopped, isTrue);
      async.elapse(const Duration(seconds: 2));
      final fresh = b.links.last;
      expect(fresh, isNot(next));
      fresh.open();
      flush(async);
      expect(binary(fresh), isEmpty);
    });
  });

  group('what is kept', () {
    var at = DateTime(2026, 12, 29);
    late SentFrames sent;
    setUp(() => sent = SentFrames(now: () => at));

    test('at most 1,024 frames, the newest', () {
      for (var i = 0; i < SentFrames.maxFrames + 5; i++) {
        sent.add('$i');
      }
      final taken = sent.take();
      expect(taken.again, hasLength(SentFrames.maxFrames));
      expect(taken.again.first, '5');
      expect(taken.leftOut, 5);
      expect(sent.take().again, isEmpty);
    });

    test('at most 1.5 MiB', () {
      for (var i = 0; i < 8; i++) {
        sent.add(Uint8List(terminalUploadChunkBytes));
      }
      final taken = sent.take();
      expect(taken.again, hasLength(6));
      expect(taken.leftOut, 2);
    });

    test('nothing older than 15 s', () {
      sent.add('old');
      at = at.add(const Duration(seconds: 16));
      sent.add('new');
      expect(sent.take().again, ['new']);
    });

    test('each echo answers its own probe; one nobody asked for, none', () {
      sent
        ..answered()
        ..add('a')
        ..probed()
        ..add('b')
        ..probed()
        ..add('c')
        ..answered();
      expect(sent.take().again, ['b', 'c']);
    });
  });
}
