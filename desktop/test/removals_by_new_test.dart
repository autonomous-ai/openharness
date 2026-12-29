// The removals by a new device this app keeps until "Got it": what a restart, a disk that cannot be
// read and a record someone else wrote do to them.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/removals_by_new.dart';
import 'package:harness/viewer/device_history.dart';

import 'support/memory_key_value_store.dart';

class _Disk extends MemoryKeyValueStore {
  bool unreadable = false;

  @override
  Future<String?> read(String key) async =>
      unreadable ? throw StateError('unreadable') : values[key];
}

void main() {
  late _Disk disk;
  setUp(() => disk = _Disk());

  DeviceLogDeparted removal(String pub) => DeviceLogDeparted.fromJson({
    'pub': pub,
    'label': pub,
    'kind': 'viewer',
    'machineId': '',
    'fingerprint': 'FP·$pub',
    'addedAt': 0,
    'removedAt': 1000,
    'removedBy': 'x',
    'removedByLabel': 'X',
    'removedByFingerprint': 'FP·x',
    'selfRemoved': false,
  })!;
  Future<List<String>> held(RemovalsByNew kept, [String on = 'a']) async => [
    for (final r in await kept.of(on)) r.pub,
  ];

  test(
    'kept over a restart until closed, each for its own computer id',
    () async {
      final first = RemovalsByNew(disk);
      await first.add('a', removal('p'));
      await first.add('b', removal('p'));
      await first.add('a', removal('q'));
      await first.add('a', removal('p'));
      expect(await held(first), ['q', 'p']);

      final second = RemovalsByNew(disk);
      expect(await held(second), ['q', 'p']);
      await second.close('a', 'p');
      expect(await held(second), ['q']);

      final third = RemovalsByNew(disk);
      expect(await held(third), ['q']);
      expect(await held(third, 'b'), ['p']);
    },
  );

  test('the newest 32 are kept', () async {
    final kept = RemovalsByNew(disk);
    for (var i = 0; i < 33; i++) {
      await kept.add('a', removal('$i'));
    }
    final pubs = await held(RemovalsByNew(disk));
    expect((pubs.length, pubs.first, pubs.last), (32, '1', '32'));
  });

  test('a record that cannot be read is not written over; what came meanwhile joins it', () async {
    await RemovalsByNew(disk).add('a', removal('old'));
    disk.unreadable = true;
    final kept = RemovalsByNew(disk);
    await kept.add('a', removal('new'));
    await kept.add('a', removal('closed'));
    await kept.close('a', 'closed');
    expect(await held(kept), ['new']);
    expect(await held(RemovalsByNew(disk..unreadable = false)), ['old']);

    expect(await held(kept), ['old', 'new']);
    expect(await held(RemovalsByNew(disk)), ['old', 'new']);
  });

  test('a record that is not one: the parts that read are kept', () async {
    const key = 'device_removals_by_new';
    for (final junk in [
      '{',
      '7',
      '{"on":"a"}',
      '[1,null,{"on":3},{"on":"a"}]',
    ]) {
      disk.values[key] = junk;
      expect(await held(RemovalsByNew(disk)), isEmpty, reason: junk);
    }
    disk.values[key] = jsonEncode([
      5,
      {...removal('p').toJson(), 'on': 'a'},
    ]);
    expect(await held(RemovalsByNew(disk)), ['p']);
  });
}
