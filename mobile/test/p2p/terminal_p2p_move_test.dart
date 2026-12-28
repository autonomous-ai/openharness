import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/p2p/terminal_p2p_link.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';

import 'fakes.dart';
import 'terminal_p2p_renew_test.dart' show Booted, flush, onTurn, policyWith;

/// #6191: a key typed on the phone right as its link is moved onto a second one was still on its way on the old one
/// when that closed, and on neither link after.
void main() {
  /// A renewal under way: the old link, and the second one open beside it and not yet the live one.
  (Booted, FakeTerminalP2pLink, FakeTerminalP2pLink) moving(FakeAsync async) {
    final b = onTurn(async);
    final old = b.links.created.lastWhere((l) => l.ready);
    b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
    async.elapse(const Duration(minutes: 110, seconds: 1));
    final next = b.links.last;
    expect(next, isNot(old));
    next.open(transport: TerminalP2pTransport.relay);
    flush(async);
    return (b, old, next);
  }

  void ack(FakeAsync async, Booted b, FakeTerminalP2pLink next) {
    b.plugin.handleInbound('p2p_promote_ack', {
      'sessionId': next.sessionId,
      'protocolVersion': 1,
    });
    flush(async);
  }

  test('a key on its way as the link moves is on the new link, before what follows', () {
    fakeAsync((async) {
      final (b, old, next) = moving(async);
      final key = htrl(TerminalBinaryKind.input, streamA, seq: 41);
      b.host.sendTerminalBinary(key);
      flush(async);
      expect(old.sent.last, key);
      // A screen that was already on its way ends the wait on the old link: it says nothing of the key.
      old.receive(htrl(TerminalBinaryKind.output, streamA, seq: 9));
      flush(async);
      final after = htrl(TerminalBinaryKind.input, streamA, seq: 42);
      b.host.sendTerminalBinary(after);
      flush(async);
      ack(async, b, next);
      expect(old.stopReason, 'renewed');
      expect(next.sent.whereType<List<int>>(), [key, after]);
      expect(b.host.wsBinary, isEmpty);
    });
  });
}
