// How much of the desk queue one write carries: the route refuses a write of
// more than 200 ops or a body over its byte bound, and a refusal drops the
// whole write, so the client never sends one it would refuse. An op the
// route refused is remembered, so it is never sent again (#4966, Task D3).
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/desk_sync.dart';

/// The body as Dio sends it, in UTF-8 bytes.
int body(List<Map<String, dynamic>> ops) =>
    utf8.encode(jsonEncode({'ops': ops})).length;

Map<String, dynamic> rename(int i, String name) => {
  'op': 'tab.rename',
  'id': 't$i',
  'name': name,
  'nameIsCustom': true,
};

void main() {
  group('deskWriteLength', () {
    test('an empty queue writes nothing', () {
      expect(deskWriteLength([]), 0);
    });

    test('a short queue goes in one write', () {
      final ops = [for (var i = 0; i < 3; i++) rename(i, 'Tab $i')];
      expect(deskWriteLength(ops), 3);
    });

    test('a write carries at most 200 ops', () {
      final ops = [for (var i = 0; i < 250; i++) rename(i, 'Tab $i')];
      expect(deskWriteLength(ops), 200);
      expect(deskWriteLength(ops.sublist(200)), 50);
    });

    test('the body stays within the bound, counted in UTF-8 bytes', () {
      final ops = [for (var i = 0; i < 12; i++) rename(i, '漢字' * 20)];

      final n = deskWriteLength(ops, maxBytes: 1000);
      expect(n, greaterThan(0));
      expect(n, lessThan(ops.length));
      expect(body(ops.sublist(0, n)), lessThanOrEqualTo(1000));
      expect(body(ops.sublist(0, n + 1)), greaterThan(1000));

      // Within the bound in UTF-16 units, over it in bytes: a count by
      // String.length would send four ops the route refuses.
      final units = jsonEncode({'ops': ops.sublist(0, 4)}).length;
      expect(body(ops.sublist(0, 4)), greaterThan(units));
      final m = deskWriteLength(ops, maxBytes: units);
      expect(m, lessThan(4));
      expect(body(ops.sublist(0, m)), lessThanOrEqualTo(units));
      expect(body(ops.sublist(0, m + 1)), greaterThan(units));
    });

    test('a body of exactly the bound goes whole', () {
      final ops = [for (var i = 0; i < 5; i++) rename(i, 'Tab $i')];
      expect(deskWriteLength(ops, maxBytes: body(ops)), 5);
      expect(deskWriteLength(ops, maxBytes: body(ops) - 1), 4);
    });

    test('one op over the bound goes alone', () {
      final ops = [
        rename(0, 'a' * 5000),
        for (var i = 1; i < 4; i++) rename(i, 'Tab $i'),
      ];
      expect(body(ops.sublist(0, 1)), greaterThan(5000));
      expect(deskWriteLength(ops, maxBytes: 1000), 1);
    });
  });

  test('remembers refused ops by their JSON, 50 at most, the oldest forgotten first', () {
    final desk = DeskSyncState();
    final ops = [for (var i = 0; i < 51; i++) rename(i, 'Tab $i')];
    expect(desk.rememberRefused(ops.take(50)), isFalse);
    expect(ops.take(50).every(desk.wasRefused), isTrue);

    expect(desk.rememberRefused([ops[50]]), isTrue);
    expect(desk.wasRefused(ops.first), isFalse);
    expect(ops.skip(1).every(desk.wasRefused), isTrue);
    expect(desk.wasRefused(rename(50, 'Tab 50')), isTrue);

    desk.reset();
    expect(ops.any(desk.wasRefused), isFalse);
  });
}
