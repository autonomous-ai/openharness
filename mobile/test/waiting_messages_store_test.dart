import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/snapshot_store.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/state/sent_message_words.dart';
import 'package:harness_mobile/state/waiting_messages_store.dart';

WaitingMessage _message(
  String text, {
  Attached? attached,
  String? session,
  bool sent = false,
}) => (
  id: 'id of ${text.length > 20 ? text.length : text}',
  machineId: 'm',
  agentId: 'a',
  text: text,
  at: DateTime(2026, 12, 24, 9, 30, 0, 250),
  attached: attached,
  session: session,
  sent: sent,
);

/// A disk that takes nothing.
class _Full extends MemorySnapshotStore {
  @override
  Future<void> write(String value) async =>
      throw FileSystemException('No space left on device: $value');
}

class _Log implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('${level.name} $category $message $error');
}

void main() {
  test('what is written is read, by another launch too', () async {
    final file = MemorySnapshotStore();
    final messages = [
      _message('fix the footer\n\nthen "this"', sent: true),
      _message('one', session: 'session'),
      _message('this row', attached: Attached.picture),
    ];
    await WaitingMessagesStore(file).write(messages);
    expect(await WaitingMessagesStore(file).read(), messages);
  });

  test('none is no file', () async {
    final file = MemorySnapshotStore();
    final store = WaitingMessagesStore(file);
    expect(await store.read(), isEmpty);
    await store.write([_message('one')]);
    await store.write(const []);
    expect(file.isEmpty, isTrue);
    await store.write([_message('one')]);
    await store.clear();
    expect(file.isEmpty, isTrue);
  });

  for (final (what, contents) in [
    ('empty', ''),
    ('cut short', '{"version":1,"messages":[{"id":"1"'),
    ('of another version', '{"version":2,"messages":[]}'),
    ('of another shape', '[1]'),
    ('with no message in it', '{"version":1,"messages":[1,{"id":"1"}]}'),
  ]) {
    test('an unreadable file is none: one $what', () async {
      final store = WaitingMessagesStore(MemorySnapshotStore(contents));
      expect(await store.read(), isEmpty);
    });
  }

  test('past 50 the oldest leaves the file', () async {
    final store = WaitingMessagesStore(MemorySnapshotStore());
    final messages = [for (var i = 0; i < 53; i++) _message('$i')];
    await store.write(messages);
    expect(await store.read(), messages.sublist(3));
  });

  test('past 200,000 characters the oldest leaves the file', () async {
    final store = WaitingMessagesStore(MemorySnapshotStore());
    final [first, second, third] = [
      for (final length in [100000, 60000, 40000]) _message('x' * length),
    ];
    await store.write([first, second, third]);
    expect(await store.read(), hasLength(3));
    await store.write([first, second, third, _message('y')]);
    expect(await store.read(), [second, third, _message('y')]);
    // One alone over it is not kept, and takes none with it.
    await store.write([second, _message('x' * 200001), third]);
    expect(await store.read(), [second, third]);
  });

  test('what is asked last is what the file holds', () async {
    final file = MemorySnapshotStore();
    final store = WaitingMessagesStore(file);
    final done = [
      store.write([_message('one')]),
      store.write([_message('two')]),
    ];
    final read = store.read();
    done.add(store.clear());
    expect(await read, [_message('two')]);
    await Future.wait(done);
    expect(file.isEmpty, isTrue);
  });

  test('a failed write is one line, without the words', () async {
    final log = _Log(), before = appLog;
    appLog = log;
    addTearDown(() => appLog = before);
    final store = WaitingMessagesStore(_Full());
    await store.write([_message('fix the footer')]);
    expect(log.lines, hasLength(1));
    expect(log.lines.single, startsWith('warn sent '));
    expect(log.lines.single, isNot(contains('footer')));
    // And the next goes on.
    await store.clear();
    expect(await store.read(), isEmpty);
  });

  test('on the phone it is one file, whole each time', () async {
    final folder = await Directory.systemTemp.createTemp('sent-waiting');
    addTearDown(() => folder.delete(recursive: true));
    final file = FileSnapshotStore('sent-waiting', directory: folder);
    final store = WaitingMessagesStore(file);
    await store.write([_message('one')]);
    await store.write([_message('two')]);
    expect(
      [for (final entry in folder.listSync()) entry.path],
      [file.file.path],
    );
    expect((jsonDecode(file.file.readAsStringSync()) as Map)['version'], 1);
    await store.clear();
    expect(folder.listSync(), isEmpty);
  });
}
