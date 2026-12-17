import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

/// The owner's phone on a harness shared with write permission (#5035): an
/// arrival opens politely and takes the pane only when no guest holds it, and
/// a pane a guest takes keeps watching.
void main() {
  late List<(String, Map<String, dynamic>)> frames;

  setUp(() => frames = []);

  List<Map<String, dynamic>> opens() => [
    for (final (type, payload) in frames)
      if (type == 'terminal_open') payload,
  ];

  TerminalSession session() {
    final built = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: 'claude',
      send: (type, payload) async {
        frames.add((type, payload));
        return true;
      },
      sendBinary: (_) async => true,
      client: const TerminalClientDescriptor(kind: 'phone', name: 'Pat'),
      resyncTimeout: const Duration(seconds: 30),
    );
    addTearDown(built.dispose);
    return built;
  }

  var streams = 0;

  /// The daemon answering the last open.
  Future<String> ready(
    TerminalSession s, {
    bool readOnly = false,
    Map<String, dynamic>? heldBy,
  }) async {
    final streamId =
        '00000000-0000-4000-8000-${(++streams).toString().padLeft(12, '0')}';
    await s.handleFrame('terminal_ready', {
      'requestId': opens().last['requestId'],
      'agentId': 'a',
      'protocolVersion': TerminalSession.protocolVersion,
      'streamId': streamId,
      if (readOnly) 'readOnly': true,
      'heldBy': ?heldBy,
    });
    return streamId;
  }

  Future<String> live(TerminalSession s) async {
    await s.open();
    final streamId = await ready(s);
    await s.handleBinary(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.keyframe,
        streamId: streamId,
        seq: 0,
        bytes: Uint8List.fromList(utf8.encode('prompt> ')),
        compressed: false,
        cols: 80,
        rows: 24,
      ),
    );
    return streamId;
  }

  test('an arrival watches a pane a guest holds', () async {
    final s = session();
    s.armArrival();

    await s.open();
    expect(opens().single['takeover'], isFalse);
    await ready(s, readOnly: true, heldBy: {'kind': 'guest', 'name': 'Dana'});
    await Future<void>.delayed(Duration.zero);

    expect(opens(), hasLength(1));
    expect(s.watching, isTrue);
    expect(s.heldByGuest, isTrue);
  });

  group('an arrival takes a pane another app of the owner holds', () {
    for (final (label, heldBy) in [
      ('a desktop', <String, dynamic>{'kind': 'desktop', 'name': 'Studio'}),
      ('nobody named', null),
    ]) {
      test('held by $label', () async {
        final s = session();
        s.armArrival();

        await s.open();
        await ready(s, readOnly: true, heldBy: heldBy);
        await Future<void>.delayed(Duration.zero);

        expect(opens(), hasLength(2));
        expect(opens().last['takeover'], isNot(isFalse));
        expect(s.heldByGuest, isFalse);
      });
    }

    test('and spends the arrival once answered', () async {
      final s = session();
      s.armArrival();
      await s.open();
      await ready(
        s,
        readOnly: true,
        heldBy: {'kind': 'desktop', 'name': 'Studio'},
      );
      await Future<void>.delayed(Duration.zero);

      await ready(
        s,
        readOnly: true,
        heldBy: {'kind': 'desktop', 'name': 'Studio'},
      );
      await Future<void>.delayed(Duration.zero);

      expect(opens(), hasLength(2), reason: 'one arrival takes once');
    });
  });

  test('hears that the guest let go of the terminal it watches', () async {
    final s = session();
    s.armArrival();
    await s.open();
    final streamId = await ready(
      s,
      readOnly: true,
      heldBy: {'kind': 'guest', 'name': 'Dana'},
    );
    var told = 0;
    s.addListener(() => told++);

    await s.handleFrame('terminal_free', {
      'protocolVersion': TerminalSession.protocolVersion,
      'streamId': 'another',
    });
    expect(s.heldByGuest, isTrue);

    await s.handleFrame('terminal_free', {
      'protocolVersion': TerminalSession.protocolVersion,
      'streamId': streamId,
    });
    expect(s.heldBy, isNull);
    expect(s.heldByGuest, isFalse);
    expect(s.watching, isTrue, reason: 'read only until a person takes it');
    expect(told, 1);
  });

  // Desktop `terminal_session.dart` `holderLeft`: the band says nobody controls it, until the next
  // open or the end of the stream says otherwise.
  test(
    'remembers the holder let go, until the next open or the stream ends',
    () async {
      final s = session();
      await s.open();
      var streamId = await ready(
        s,
        readOnly: true,
        heldBy: {'kind': 'desktop', 'name': 'Studio'},
      );
      expect(s.holderLeft, isFalse);

      await s.handleFrame('terminal_free', {
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': streamId,
      });
      expect(s.holderLeft, isTrue);

      unawaited(s.reopen(force: true));
      await Future<void>.delayed(Duration.zero);
      expect(s.holderLeft, isFalse, reason: 'an open asks who holds it now');

      streamId = await ready(s, readOnly: true);
      await s.handleFrame('terminal_free', {
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': streamId,
      });
      expect(s.holderLeft, isTrue);
      await s.handleFrame('terminal_closed', {
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': streamId,
        'reason': 'pane exited',
      });
      expect(
        s.holderLeft,
        isFalse,
        reason: 'nobody holds a stream that is gone',
      );
    },
  );

  test('a free pane is opened once by an arrival', () async {
    final s = session();
    s.armArrival();

    await s.open();
    await ready(s);
    await Future<void>.delayed(Duration.zero);

    expect(opens(), hasLength(1));
    expect(s.watching, isFalse);
  });

  test('a polite reopen after its own takeover stays a watcher after an earlier arrival', () async {
    final s = session();
    final streamId = await live(s);
    // An arrival no open has answered yet: the claim the reopen writes replaces it.
    s.armArrival();

    await s.handleFrame('terminal_closed', {
      'streamId': streamId,
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': {'kind': 'phone', 'name': 'Pat'},
    });
    await Future<void>.delayed(Duration.zero);
    expect(opens(), hasLength(2));
    expect(opens().last['takeover'], isFalse);

    await ready(
      s,
      readOnly: true,
      heldBy: {'kind': 'desktop', 'name': 'Studio'},
    );
    await Future<void>.delayed(Duration.zero);

    expect(
      opens(),
      hasLength(2),
      reason: 'a reopen after its own takeover never takes from anybody',
    );
    expect(s.watching, isTrue);
  });

  group('keeps watching after a guest takes the pane', () {
    test('taken by a guest: one polite open at once', () async {
      final s = session();
      final streamId = await live(s);

      await s.handleFrame('terminal_closed', {
        'streamId': streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': {'kind': 'guest', 'name': 'Dana'},
      });
      await Future<void>.delayed(Duration.zero);

      expect(opens(), hasLength(2));
      expect(opens().last['takeover'], isFalse);
      expect(s.takeover, isFalse);

      await ready(s, readOnly: true, heldBy: {'kind': 'guest', 'name': 'Dana'});
      await Future<void>.delayed(Duration.zero);
      expect(opens(), hasLength(2));
      expect(s.watching, isTrue);
      expect(s.heldByGuest, isTrue);
    });

    test('taken by a guest twice: no cooldown between', () async {
      final s = session();
      var streamId = await live(s);
      for (var i = 0; i < 2; i++) {
        await s.handleFrame('terminal_closed', {
          'streamId': streamId,
          'code': 'TERMINAL_TAKEN_OVER',
          'takenBy': {'kind': 'guest', 'name': 'Dana'},
        });
        await Future<void>.delayed(Duration.zero);
        streamId = await ready(
          s,
          readOnly: true,
          heldBy: {'kind': 'guest', 'name': 'Dana'},
        );
      }

      expect(opens(), hasLength(3));
    });

    test('taken by a desktop: today\'s dead end, no open', () async {
      final s = session();
      final streamId = await live(s);

      await s.handleFrame('terminal_closed', {
        'streamId': streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': {'kind': 'desktop', 'name': 'Studio'},
      });
      await Future<void>.delayed(Duration.zero);

      expect(opens(), hasLength(1));
      expect(s.status, TerminalSessionStatus.takenOver);
      expect(s.heldByGuest, isFalse);
    });
  });
}
