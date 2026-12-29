import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/p2p/terminal_p2p_policy.dart';

void main() {
  test('null unless enabled at this protocol version', () {
    expect(TerminalP2pPolicy.parse(null), isNull);
    expect(
      TerminalP2pPolicy.parse({'enabled': false, 'protocolVersion': 1}),
      isNull,
    );
    expect(
      TerminalP2pPolicy.parse({'enabled': true, 'protocolVersion': 2}),
      isNull,
    );
    expect(
      TerminalP2pPolicy.parse({'enabled': true, 'protocolVersion': 1}),
      isNotNull,
    );
  });

  test('keeps only stun urls, at most ten, in order', () {
    final policy = TerminalP2pPolicy.parse({
      'enabled': true,
      'protocolVersion': 1,
      'stunUrls': [
        'stun:a',
        'turn:b',
        7,
        'STUNS:c',
        for (var i = 0; i < 12; i++) 'stun:many$i',
      ],
    })!;
    expect(policy.stunUrls.length, 10);
    expect(policy.stunUrls.take(2), ['stun:a', 'STUNS:c']);
  });

  test('openWaitMs defaults to 1500 and clamps to 0..5000', () {
    TerminalP2pPolicy parse(Object? wait) => TerminalP2pPolicy.parse({
      'enabled': true,
      'protocolVersion': 1,
      'openWaitMs': wait,
    })!;
    expect(parse(null).openWaitMs, 1500);
    expect(parse('x').openWaitMs, 1500);
    expect(parse(-5).openWaitMs, 0);
    expect(parse(9000).openWaitMs, 5000);
    expect(parse(2500.4).openWaitMs, 2500);
  });

  test(
    'a credential ends by this phone\'s clock, and is left out once it has',
    () {
      final now = DateTime.utc(2026, 12, 25, 12);
      TerminalP2pPolicy parse(Object? left) => TerminalP2pPolicy.parse({
        'enabled': true,
        'protocolVersion': 1,
        'stunUrls': ['stun:x'],
        'turn': {
          'urls': ['turn:x'],
          'username': 'u',
          'credential': 'c',
          'expiresInMs': left,
        },
      }, now: now)!;
      final policy = parse(60000);
      final end = now.add(const Duration(minutes: 1));
      expect(policy.turn!.endsAt, end);
      expect(policy.turn!.handedAt, now);
      // The peer is told what it was: the offer carries no clock.
      expect(policy.turn!.toJson().keys, {'urls', 'username', 'credential'});
      final before = end.subtract(const Duration(milliseconds: 1));
      expect(policy.usableAt(before).turn, isNotNull);
      expect(policy.usableAt(end).turn, isNull);
      expect(policy.usableAt(end).stunUrls, ['stun:x']);
      // No longer than a credential can be; and one that says nothing readable has no known end.
      expect(parse(1e15).turn!.endsAt, now.add(const Duration(hours: 48)));
      for (final left in [null, 'soon', -1, double.nan, double.infinity]) {
        expect(parse(left).turn!.endsAt, isNull);
        expect(parse(left).usableAt(DateTime.utc(2100)).turn, isNotNull);
      }
    },
  );

  test('a malformed turn block degrades to stun-only', () {
    TerminalP2pTurn? turn(Object? raw) => TerminalP2pPolicy.parse({
      'enabled': true,
      'protocolVersion': 1,
      'turn': raw,
    })!.turn;
    expect(turn(null), isNull);
    expect(
      turn({
        'urls': ['turn:x'],
        'username': '',
        'credential': 'c',
      }),
      isNull,
    );
    expect(
      turn({
        'urls': ['turn:x'],
        'username': 'u',
      }),
      isNull,
    );
    expect(
      turn({
        'urls': ['stun:x'],
        'username': 'u',
        'credential': 'c',
      }),
      isNull,
    );
    expect(
      turn({
        'urls': ['turn:x'],
        'username': 'u' * 513,
        'credential': 'c',
      }),
      isNull,
    );
    final ok = turn({
      'urls': ['turn:x?transport=udp', 'turns:y:443', 'stun:z', 'turn:9'],
      'username': 'u',
      'credential': 'c',
    })!;
    expect(ok.urls, ['turn:x?transport=udp', 'turns:y:443', 'turn:9']);
    expect(ok.toJson(), {
      'urls': ['turn:x?transport=udp', 'turns:y:443', 'turn:9'],
      'username': 'u',
      'credential': 'c',
    });
  });
}
