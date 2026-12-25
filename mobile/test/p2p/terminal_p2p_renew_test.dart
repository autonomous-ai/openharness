import 'dart:convert';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/p2p/terminal_p2p_link.dart';
import 'package:harness_mobile/p2p/terminal_p2p_plugin.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';

import 'fakes.dart';

/// #6191 on the phone. The TURN credential of a link through TURN ends, and the link with it: the terminal said
/// Restoring until the connection was given up on, and every redial gathered with the ended credential, because
/// the phone read the policy once, in the answer to its select.
Map<String, dynamic> policyWith(String credential, [Duration? left]) => {
  ...enabledPolicy,
  'turn': {
    'urls': ['turn:turn.example:3478?transport=udp'],
    'username': 'the-user-name',
    'credential': credential,
    if (left != null) 'expiresInMs': left.inMilliseconds,
  },
};

typedef Booted = ({
  TerminalP2pPlugin plugin,
  FakeHost host,
  FakeLinkFactory links,
});

void flush(FakeAsync async) => async.flushMicrotasks();

String? credentialOf(FakeTerminalP2pLink link) => link.policy.turn?.credential;

/// A link up through TURN on a credential with [left], [streamA] on it.
Booted onTurn(
  FakeAsync async, {
  Duration? left = const Duration(hours: 2),
  bool answersProbe = false,
  double spread = 0,
}) {
  final b = bootPlugin(
    async: async,
    policy: policyWith('first', left),
    random: () => spread,
  );
  flush(async);
  b.links.last
    ..answersProbe = answersProbe
    ..open(transport: TerminalP2pTransport.relay);
  flush(async);
  b.host.sendTerminalFrame('terminal_open', {'requestId': 'r1'});
  flush(async);
  b.links.last.receive(
    jsonEncode({
      'type': 'terminal_ready',
      'payload': {'streamId': streamA, 'requestId': 'r1', 'agentId': 'a'},
    }),
  );
  flush(async);
  expect(b.plugin.linkModeFor(streamA), 'turn');
  // Its trials for a direct pair come up on nothing and go by themselves, beside what is tested here.
  return b;
}

List<FakeTerminalP2pLink> withCredential(Booted b, String credential) =>
    b.links.created.where((l) => credentialOf(l) == credential).toList();

/// Renewals that were given up, told from the trials for a direct pair by why they were stopped.
int failedRenewals(Booted b) =>
    b.links.created.where((l) => l.stopReason == 'renew_failed').length;

/// The cutover's three words from the machine: the keyframe over the old link, then the ack.
void cutOver(FakeAsync async, Booted b, FakeTerminalP2pLink old) {
  final shadow = b.links.last;
  shadow.open(transport: TerminalP2pTransport.relay);
  flush(async);
  old.receive(htrl(TerminalBinaryKind.keyframe, streamA, seq: 9));
  flush(async);
  b.plugin.handleInbound('p2p_promote_ack', {
    'sessionId': shadow.sessionId,
    'protocolVersion': 1,
  });
  flush(async);
}

void main() {
  group('a redial', () {
    test('asks for the policy of this moment and gathers with it', () {
      fakeAsync((async) {
        final b = onTurn(async, left: const Duration(minutes: 5));
        b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
        async.elapse(const Duration(minutes: 5));
        final asks = b.host.policyAsks;
        final made = b.links.created.length;
        // The link it had goes with its credential.
        b.links.created
            .lastWhere((l) => !l.stopped && l.ready)
            .drop('peer_failed');
        flush(async);
        async.elapse(const Duration(seconds: 1));
        expect(b.links.created.length, made + 1);
        expect(credentialOf(b.links.last), 'second');
        expect(b.host.policyAsks - asks, lessThanOrEqualTo(1));
      });
    });

    test('never gathers with a credential it knows has ended', () {
      fakeAsync((async) {
        final b = onTurn(async, left: const Duration(minutes: 5));
        b.host.serverSilent = true;
        async.elapse(const Duration(minutes: 6));
        b.links.first.drop('peer_failed');
        flush(async);
        final made = b.links.created.length;
        // No answer comes: it goes on after 3 s, for a direct pair only.
        async.elapse(const Duration(seconds: 5));
        expect(b.links.created.length, made + 1);
        expect(b.links.last.policy.turn, isNull);
        expect(b.links.last.policy.stunUrls, isNotEmpty);
      });
    });

    test(
      'an older server refuses the ask: as before, and it is asked once',
      () {
        fakeAsync((async) {
          final b = onTurn(async, left: null);
          for (var drop = 0; drop < 3; drop++) {
            b.links.last.drop('peer_failed');
            flush(async);
            async.elapse(const Duration(seconds: 16));
            expect(credentialOf(b.links.last), 'first');
            b.links.last.open(transport: TerminalP2pTransport.relay);
            flush(async);
          }
          expect(b.host.policyAsks, 1);
        });
      },
    );

    test('a credential with hours left is used again without an ask', () {
      fakeAsync((async) {
        final b = onTurn(async, left: const Duration(hours: 40));
        b.links.last.drop('peer_failed');
        flush(async);
        async.elapse(const Duration(seconds: 1));
        expect(b.links.created, hasLength(2));
        expect(b.host.policyAsks, 0);
      });
    });
  });

  group('a live link through TURN', () {
    test('is moved onto the new credential before its own ends', () {
      fakeAsync((async) {
        final b = onTurn(async);
        final old = b.links.first;
        b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
        // The margin is a fifth of its life, at most 10 minutes.
        async.elapse(const Duration(minutes: 109, seconds: 59));
        expect(b.host.policyAsks, 0);
        expect(withCredential(b, 'second'), isEmpty);
        async.elapse(const Duration(seconds: 1));
        expect(b.host.policyAsks, 1);
        expect(withCredential(b, 'second'), hasLength(1));
        expect(b.links.last.upgrade, isTrue);
        expect(old.stopped, isFalse);
        cutOver(async, b, old);
        expect(old.stopReason, 'renewed');
        expect(b.plugin.linkModeFor(streamA), 'turn');
        expect(b.host.dispatched, isNot(contains(linkMode(streamA, 'relay'))));
        // A renewal is no fall, and no new link either, in what the server counts.
        final results = b.host.sends
            .where((s) => s.$1['type'] == 'p2p_result')
            .map((s) => (s.$1['payload'] as Map)['outcome']);
        expect(results, ['direct']);
        // And the next one follows from the new credential's own end.
        b.host.serverPolicy = policyWith('third', const Duration(hours: 2));
        async.elapse(const Duration(minutes: 110));
        expect(b.host.policyAsks, 2);
        expect(withCredential(b, 'third'), hasLength(1));
      });
    });

    test('a trial that does not come up leaves it as it is, tried again a '
        'minute later', () {
      fakeAsync((async) {
        final b = onTurn(async);
        b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
        async.elapse(const Duration(minutes: 110));
        expect(withCredential(b, 'second'), hasLength(1));
        // It never opens: given up after 15 s.
        async.elapse(const Duration(seconds: 15));
        expect(failedRenewals(b), 1);
        expect(b.links.first.stopped, isFalse);
        expect(b.plugin.linkModeFor(streamA), 'turn');
        async.elapse(const Duration(seconds: 75));
        expect(failedRenewals(b), 2);
        expect(b.host.policyAsks, 1);
      });
    });

    test('phones spread their asks over the first half of the margin', () {
      fakeAsync((async) {
        final b = onTurn(async, spread: 0.999);
        async.elapse(const Duration(minutes: 114, seconds: 58));
        expect(b.host.policyAsks, 0);
        async.elapse(const Duration(seconds: 2));
        expect(b.host.policyAsks, 1);
      });
    });

    test('with no ack the old link is kept; its failure is no fall', () {
      fakeAsync((async) {
        final b = onTurn(async);
        final old = b.links.first;
        b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
        async.elapse(const Duration(minutes: 110));
        b.links.last.open(transport: TerminalP2pTransport.relay);
        flush(async);
        old.receive(htrl(TerminalBinaryKind.keyframe, streamA, seq: 9));
        flush(async);
        async.elapse(const Duration(seconds: 6));
        expect(old.stopped, isFalse);
        old.drop('peer_failed');
        flush(async);
        expect(b.plugin.linkModeFor(streamA), 'turn');
        expect(withCredential(b, 'second').first.stopped, isFalse);
      });
    });

    for (final (how, end) in [
      ('drops', (Booted b) => b.links.last.drop('peer_failed')),
      ('is closed', (Booted b) => b.plugin.dispose()),
    ]) {
      test('a new link that $how before the ack leaves no old one behind', () {
        fakeAsync((async) {
          final b = onTurn(async);
          final old = b.links.first;
          b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
          async.elapse(const Duration(minutes: 110));
          b.links.last.open(transport: TerminalP2pTransport.relay);
          flush(async);
          old.receive(htrl(TerminalBinaryKind.keyframe, streamA, seq: 9));
          flush(async);
          end(b);
          flush(async);
          async.elapse(const Duration(seconds: 6));
          expect(old.stopped, isTrue);
        });
      });
    }

    test('the same credential still: no move, asked again a minute later', () {
      fakeAsync((async) {
        final b = onTurn(async, left: const Duration(minutes: 30));
        async.elapse(const Duration(minutes: 23));
        final made = b.links.created.length;
        b.host.serverPolicy = policyWith('first', const Duration(minutes: 6));
        async.elapse(const Duration(minutes: 1));
        expect(b.host.policyAsks, 1);
        b.host.serverPolicy = policyWith('first', const Duration(minutes: 5));
        async.elapse(const Duration(minutes: 1));
        expect(b.host.policyAsks, 2);
        expect(b.links.created.length, made);
      });
    });

    test('a server that refuses the ask leaves it as it is', () {
      fakeAsync((async) {
        final b = onTurn(async);
        async.elapse(const Duration(minutes: 116));
        expect(b.host.policyAsks, 1);
        expect(b.links.first.stopped, isFalse);
        expect(b.plugin.linkModeFor(streamA), 'turn');
      });
    });

    test('a direct link needs no credential: nothing is asked', () {
      fakeAsync((async) {
        final b = bootPlugin(
          async: async,
          policy: policyWith('first', const Duration(minutes: 5)),
        );
        flush(async);
        b.links.last.open();
        flush(async);
        async.elapse(const Duration(hours: 1));
        expect(b.host.policyAsks, 0);
        expect(b.links.created, hasLength(1));
      });
    });

    test('in a pocket nothing is asked; back in front it is moved at once', () {
      fakeAsync((async) {
        final b = onTurn(async);
        b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
        b.plugin.pause();
        async.elapse(const Duration(minutes: 118));
        expect(b.host.policyAsks, 0);
        expect(b.links.created, hasLength(1));
        b.plugin.kickRetry();
        flush(async);
        async.elapse(const Duration(seconds: 90));
        expect(withCredential(b, 'second'), isNotEmpty);
        expect(b.links.first.stopped, isFalse);
      });
    });

    test('back in front after its credential ended, it is known gone: the '
        'relay at once, and a new link on a new credential', () {
      fakeAsync((async) {
        final b = onTurn(async);
        b.host.serverPolicy = policyWith('second', const Duration(hours: 2));
        b.plugin.pause();
        async.elapse(const Duration(hours: 3));
        expect(b.plugin.linkModeFor(streamA), 'turn');
        b.plugin.kickRetry();
        flush(async);
        expect(b.plugin.linkModeFor(streamA), 'relay');
        async.elapse(const Duration(seconds: 1));
        expect(credentialOf(b.links.last), 'second');
      });
    });
  });

  group('a quiet link', () {
    Iterable<Object> probes(FakeTerminalP2pLink link) =>
        link.sent.where((f) => f == 'p2p_probe');

    void key(FakeAsync async, Booted b) {
      b.host.sendTerminalBinary(htrl(TerminalBinaryKind.input, streamA));
      flush(async);
    }

    test('is left for the relay 8 s after a key that got nothing back', () {
      fakeAsync((async) {
        final b = onTurn(async, answersProbe: true);
        final link = b.links.first;
        key(async, b);
        async.elapse(const Duration(milliseconds: 1999));
        expect(probes(link), isEmpty);
        async.elapse(const Duration(milliseconds: 1));
        expect(probes(link), hasLength(1));
        expect(b.host.policyAsks, 0);
        // Half the wait gone with no answer: the relay is asked too, or the verdict could be the network's.
        async.elapse(const Duration(seconds: 3));
        expect(b.host.policyAsks, 1);
        async.elapse(const Duration(milliseconds: 2999));
        expect(b.plugin.linkModeFor(streamA), 'turn');
        async.elapse(const Duration(milliseconds: 1));
        expect(b.plugin.linkModeFor(streamA), 'relay');
        expect(link.stopReason, 'quiet_link');
        expect(b.host.wsTypes, contains('terminal_resync'));
      });
    });

    test('stays when the relay is silent as well: that is the network', () {
      fakeAsync((async) {
        final b = onTurn(async, answersProbe: true);
        b.host.serverSilent = true;
        key(async, b);
        async.elapse(const Duration(seconds: 30));
        expect(b.plugin.linkModeFor(streamA), 'turn');
        expect(b.links.first.stopped, isFalse);
      });
    });

    test('one that answers is asked once in 10 s, costs the relay nothing, and '
        'the answer is no frame of a terminal', () {
      fakeAsync((async) {
        final b = onTurn(async, answersProbe: true);
        final link = b.links.first;
        final delivered = b.host.delivered.length;
        final dispatched = b.host.dispatched.length;
        for (var second = 0; second < 59; second++) {
          final before = probes(link).length;
          async.elapse(const Duration(seconds: 1));
          if (probes(link).length > before) link.receive('p2p_probe');
          flush(async);
        }
        expect(probes(link), hasLength(5));
        expect(b.host.policyAsks, 0);
        expect(b.host.delivered, hasLength(delivered));
        expect(b.host.dispatched, hasLength(dispatched));
        expect(b.plugin.linkModeFor(streamA), 'turn');
      });
    });

    test(
      'nothing is sent in a pocket, and one probe goes as the app is back',
      () {
        fakeAsync((async) {
          final b = onTurn(async, answersProbe: true);
          final link = b.links.first;
          b.plugin.pause();
          async.elapse(const Duration(minutes: 20));
          expect(probes(link), isEmpty);
          b.plugin.kickRetry();
          flush(async);
          expect(probes(link), hasLength(1));
        });
      },
    );

    test('a machine that does not send probes back is never probed', () {
      fakeAsync((async) {
        final b = onTurn(async);
        key(async, b);
        async.elapse(const Duration(seconds: 50));
        expect(probes(b.links.first), isEmpty);
        expect(b.plugin.linkModeFor(streamA), 'turn');
      });
    });

    test('a link with no terminal on it is not probed', () {
      fakeAsync((async) {
        final b = onTurn(async, answersProbe: true);
        b.host.sendTerminalFrame('terminal_close', {'streamId': streamA});
        flush(async);
        async.elapse(const Duration(seconds: 50));
        expect(probes(b.links.first), isEmpty);
      });
    });
  });
}
