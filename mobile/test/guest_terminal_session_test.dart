import 'dart:convert';
import 'dart:math' show min;
import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

/// The terminal of another account's agent, carried by one of this account's own computers
/// (#5592), as the Desktop's shared pane opens it
/// (`desktop/lib/sharing/shared_harness_panel.dart`). A `read` grant only watches: its opens say
/// nothing of taking, which keeps them on the owner's read path, and no key, size, paste, upload or
/// scroll ever leaves the phone. A `write` grant says on every open whether it takes, as the
/// owner's daemon reads only an open that says so as a guest's (`cli/src/sharing/owner.ts`), takes
/// only when a person asks, and keeps watching whoever takes the terminal from it.
void main() {
  late List<(String, Map<String, dynamic>)> frames;
  late List<TerminalBinaryFrame> binaries;

  setUp(() {
    frames = [];
    binaries = [];
  });

  List<Map<String, dynamic>> sent(String type) => [
    for (final (sentType, payload) in frames)
      if (sentType == type) payload,
  ];

  List<Map<String, dynamic>> opens() => sent('terminal_open');

  /// [disposeAtEnd] false for a test on a fake clock, which disposes the session inside it.
  TerminalSession session({
    bool readOnly = false,
    bool guest = false,
    String engine = 'claude',
    TerminalClientDescriptor? client,
    bool disposeAtEnd = true,
  }) {
    final built = TerminalSession(
      machineId: 'om',
      agentId: 'x',
      agentName: 'x',
      engineId: engine,
      send: (type, payload) async {
        frames.add((type, payload));
        return true;
      },
      sendBinary: (frame) async {
        binaries.add(frame);
        return true;
      },
      client: client,
      readOnly: readOnly,
      guest: guest,
      resyncTimeout: const Duration(seconds: 30),
    );
    if (disposeAtEnd) addTearDown(built.dispose);
    return built;
  }

  var streams = 0;

  /// The carrying computer answering the last open.
  Future<String> ready(
    TerminalSession s, {
    bool readOnly = false,
    Map<String, dynamic>? heldBy,
  }) async {
    final streamId =
        '00000000-0000-4000-8000-${(++streams).toString().padLeft(12, '0')}';
    await s.handleFrame('terminal_ready', {
      'requestId': opens().last['requestId'],
      'agentId': 'x',
      'protocolVersion': TerminalSession.protocolVersion,
      'streamId': streamId,
      if (readOnly) 'readOnly': true,
      'heldBy': ?heldBy,
    });
    return streamId;
  }

  TerminalBinaryFrame keyframe(String streamId) => TerminalBinaryFrame(
    kind: TerminalBinaryKind.keyframe,
    streamId: streamId,
    seq: 0,
    bytes: Uint8List.fromList(utf8.encode('prompt> ')),
    compressed: false,
    cols: 80,
    rows: 24,
  );

  /// A read-only session that opened and drew its first screen on [async]'s clock, answered by a
  /// ready that says it controls: a relay that got the grant wrong, which the phone must not
  /// believe.
  TerminalSession liveReadOnly(FakeAsync async, {String engine = 'claude'}) {
    final s = session(
      readOnly: true,
      guest: true,
      engine: engine,
      disposeAtEnd: false,
    );
    s.open();
    async.flushMicrotasks();
    late String streamId;
    ready(s).then((id) => streamId = id);
    async.flushMicrotasks();
    s.handleBinary(keyframe(streamId));
    async.flushMicrotasks();
    return s;
  }

  const studio = <String, dynamic>{'kind': 'desktop', 'name': 'Studio'};

  /// The terminal frames the carrying computer's relay passes up for a read share (`READ_FRAMES`,
  /// `cli/src/sharing/relay.ts`); it answers anything else `VIEW_ONLY`.
  const readShareFrames = {
    'terminal_capabilities',
    'terminal_open',
    'terminal_alive',
    'terminal_ack',
    'terminal_resync',
    'terminal_close',
  };

  test(
    'read only: the open says nothing of taking, and nothing is ever typed',
    () {
      fakeAsync((async) {
        final s = liveReadOnly(async);
        expect(opens().single.containsKey('takeover'), isFalse);
        expect(s.status, TerminalSessionStatus.controlling);
        expect(s.watching, isFalse, reason: 'the ready said it controls');
        expect(s.acceptsInput, isFalse);

        s.terminal.textInput('x\r');
        s.resize(90, 30);
        async.elapse(const Duration(seconds: 1));

        expect(binaries, isEmpty);
        expect(sent('terminal_resize'), isEmpty);
        s.dispose();
      });
    },
  );

  test('read only: no paste, upload, message, scroll, Esc or ⌃C; the lease is kept', () {
    fakeAsync((async) {
      final s = liveReadOnly(async, engine: 'grok');
      final answers = <Object>[];

      s.pasteText('y').then(answers.add);
      s.pasteImage(Uint8List.fromList([1, 2, 3])).then(answers.add);
      s.pasteFile('notes.txt', Uint8List.fromList([4])).then(answers.add);
      s.sendComposerText('hi').then(answers.add);
      s.clearPrompt();
      s.sendScrollCommand(true, 3);
      s.terminal.textInput('\x1b');
      s.terminal.textInput('\x03');
      // Past the scroll's window, the screen's ack and a heartbeat.
      async.elapse(const Duration(seconds: 6));

      expect(
        answers,
        unorderedEquals([false, false, UploadEnd.notSent, UploadEnd.notSent]),
      );
      expect(binaries, isEmpty);
      expect(
        {for (final (type, _) in frames) type},
        {'terminal_open', 'terminal_ack', 'terminal_alive'},
      );
      expect(
        {for (final (type, _) in frames) type}.difference(readShareFrames),
        isEmpty,
      );
      s.dispose();
    });
  });

  test('read only: neither an arrival nor a take asks to take', () async {
    final s = session(readOnly: true, guest: true);
    s.armArrival();

    await s.open();
    await ready(s, readOnly: true, heldBy: studio);
    await Future<void>.delayed(Duration.zero);
    expect(opens(), hasLength(1), reason: 'an arrival takes nothing');

    s.takeover = true;
    await s.reopen(force: true);

    expect(
      opens().last.containsKey('takeover'),
      isFalse,
      reason: 'the relay answers an open that takes on a read share VIEW_ONLY',
    );
  });

  test(
    'guest: an arrival opens with takeover false, a take with takeover true',
    () async {
      final s = session(guest: true);
      s.armArrival();

      await s.open();
      expect(opens().single['takeover'], isFalse);
      await ready(s, readOnly: true, heldBy: studio);
      await Future<void>.delayed(Duration.zero);
      expect(
        opens(),
        hasLength(1),
        reason: 'arriving never takes the owner\'s terminal',
      );
      expect(s.watching, isTrue);

      // The person here takes control.
      s.takeover = true;
      await s.reopen(force: true);
      expect(opens().last['takeover'], isTrue);

      // Answered, the claim is spent: a reconnect watches again, and says so.
      final streamId = await ready(s);
      await s.handleBinary(keyframe(streamId));
      expect(s.acceptsInput, isTrue);
      s.transportLost();
      await s.reopen();
      expect(opens().last['takeover'], isFalse);
    },
  );

  group(
    'guest: taken over by anyone, it reopens politely and keeps watching',
    () {
      for (final (label, takenBy) in [
        ('the owner\'s desktop', studio),
        (
          'the owner\'s phone',
          <String, dynamic>{'kind': 'phone', 'name': 'Pat'},
        ),
        ('another guest', <String, dynamic>{'kind': 'guest', 'name': 'Dana'}),
        ('nobody named', null),
      ]) {
        test('by $label', () async {
          final s = session(guest: true);
          s.takeover = false;
          await s.open();
          final streamId = await ready(s);
          await s.handleBinary(keyframe(streamId));

          await s.handleFrame('terminal_closed', {
            'streamId': streamId,
            'code': 'TERMINAL_TAKEN_OVER',
            'takenBy': ?takenBy,
          });
          await Future<void>.delayed(Duration.zero);
          expect(opens(), hasLength(2));
          expect(opens().last['takeover'], isFalse);

          await ready(s, readOnly: true, heldBy: takenBy);
          await Future<void>.delayed(Duration.zero);
          expect(opens(), hasLength(2), reason: 'watching takes nothing back');
          expect(s.watching, isTrue);
          expect(s.acceptsInput, isFalse);
        });
      }
    },
  );

  test('the phone\'s own session still sends takeover only as false', () async {
    final s = session(
      client: const TerminalClientDescriptor(kind: 'phone', name: 'Pat'),
    );

    await s.open();
    expect(
      opens().single.containsKey('takeover'),
      isFalse,
      reason: 'absent is the takeover every daemon understands',
    );
    s.takeover = false;
    await s.reopen(force: true);
    expect(opens().last['takeover'], isFalse);

    final streamId = await ready(s);
    await s.handleBinary(keyframe(streamId));
    await s.handleFrame('terminal_closed', {
      'streamId': streamId,
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': studio,
    });
    await Future<void>.delayed(Duration.zero);
    expect(
      opens(),
      hasLength(2),
      reason: 'taken by the owner\'s other app, it waits for a person',
    );
    expect(s.status, TerminalSessionStatus.takenOver);
  });

  group('an upload through the carrying computer', () {
    // The carrying computer passes the owner's progress on at most 9 a minute (#5592,
    // `cli/src/sharing/remoteWindows.ts`). Each says every byte written so far, so the phone keeps
    // more out ahead on a shared agent than on its own, and one progress carries the rest.

    /// A session that controls its agent's terminal: a write guest's on another account's agent, or
    /// the phone's own.
    Future<(TerminalSession, String)> controlling({
      bool guest = true,
      bool disposeAtEnd = true,
    }) async {
      final s = session(guest: guest, disposeAtEnd: disposeAtEnd);
      s.takeover = false;
      await s.open();
      final streamId = await ready(s);
      await s.handleBinary(keyframe(streamId));
      expect(s.acceptsInput, isTrue);
      return (s, streamId);
    }

    List<int> chunksSent() => [
      for (final frame in binaries)
        if (frame.kind == TerminalBinaryKind.imagePaste) frame.seq,
    ];

    Future<void> answer(
      TerminalSession s,
      String streamId,
      String type, [
      Map<String, dynamic> payload = const {},
    ]) async {
      await s.handleFrame(type, {'streamId': streamId, ...payload});
      await Future<void>.delayed(Duration.zero);
    }

    for (final (label, guest, ahead) in [
      ('a shared agent keeps 24 chunks out ahead', true, 24),
      ('the phone\'s own agent keeps 4, as before', false, 4),
    ]) {
      test('$label, and one progress moves them all on', () async {
        final (s, streamId) = await controlling(guest: guest);
        final image = Uint8List(terminalUploadChunkBytes * 40 + 7);
        final pasting = s.pasteImage(image);
        await Future<void>.delayed(Duration.zero);
        await answer(s, streamId, 'terminal_chunked_upload_begin_result', {
          'accepted': true,
        });
        expect(chunksSent(), hasLength(ahead));

        // One progress acknowledges every byte so far: the window moves on all of them.
        await answer(s, streamId, 'terminal_chunked_upload_progress', {
          'bytesWritten': terminalUploadChunkBytes * 20,
          'totalBytes': image.length,
        });
        expect(chunksSent(), hasLength(min(20 + ahead, 41)));
        expect(s.uploadProgress!.bytesWritten, terminalUploadChunkBytes * 20);

        await answer(s, streamId, 'terminal_chunked_upload_progress', {
          'bytesWritten': image.length,
          'totalBytes': image.length,
        });
        expect(chunksSent(), [for (var seq = 0; seq < 41; seq++) seq]);
        await answer(s, streamId, 'terminal_paste_image_result');
        expect(await pasting, UploadEnd.pasted);
        expect(sent('terminal_chunked_upload_cancel'), isEmpty);
      });
    }

    test(
      'ends on the paste\'s result, its last progress still held on the way',
      () async {
        final (s, streamId) = await controlling();
        final image = Uint8List(terminalUploadChunkBytes * 24);
        final pasting = s.pasteImage(image);
        await Future<void>.delayed(Duration.zero);
        await answer(s, streamId, 'terminal_chunked_upload_begin_result', {
          'accepted': true,
        });
        expect(chunksSent(), hasLength(24));
        await answer(s, streamId, 'terminal_paste_image_result');
        expect(await pasting, UploadEnd.pasted);
        expect(s.uploadProgress, isNull);
        expect(sent('terminal_chunked_upload_cancel'), isEmpty);
      },
    );

    test(
      'still gives up after 30 s with no progress, here and on the owner',
      () {
        fakeAsync((async) {
          late (TerminalSession, String) opened;
          controlling(disposeAtEnd: false).then((value) => opened = value);
          async.flushMicrotasks();
          final (s, streamId) = opened;
          final image = Uint8List(terminalUploadChunkBytes * 40);
          UploadEnd? result;
          s.pasteImage(image).then((value) => result = value);
          async.flushMicrotasks();
          s.handleFrame('terminal_chunked_upload_begin_result', {
            'streamId': streamId,
            'accepted': true,
          });
          async.flushMicrotasks();
          expect(chunksSent(), hasLength(24));

          async.elapse(const Duration(seconds: 29, milliseconds: 999));
          expect(result, isNull);
          async.elapse(const Duration(milliseconds: 1));
          expect(result, UploadEnd.notSent);
          expect(s.lastStalledUpload!.bytesWritten, 0);
          expect(sent('terminal_chunked_upload_cancel'), [
            {'streamId': streamId},
          ]);
          s.dispose();
        });
      },
    );
  });
}
