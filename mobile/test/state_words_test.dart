import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

// An agent's state has one word on every platform (#6169). The list is the Desktop's too
// (cli/src/lib/__fixtures__/state-words.json, docs/naming-system.md), so the two apps can't drift apart again.
final Map<String, dynamic> _list = jsonDecode(
  File('../cli/src/lib/__fixtures__/state-words.json').readAsStringSync(),
) as Map<String, dynamic>;

void main() {
  final states = (_list['states'] as List).cast<Map<String, dynamic>>();

  test(
    'the phone says each state in the Desktop\'s word, in small letters',
    () {
      for (final row in states) {
        final phone = row['phone'] as String?;
        // Null: the phone has no such state. Empty: it has it and says nothing.
        if (phone == null || phone.isEmpty) continue;
        expect(phone, (row['desktop'] as String).toLowerCase());
      }
    },
  );

  test('a row of Find says the list\'s words', () {
    final find = File('lib/phone/phone_search_results.dart').readAsStringSync();
    for (final row in states) {
      final phone = row['phone'] as String?;
      if (phone == null || phone.isEmpty) continue;
      expect(find, contains("'$phone'"), reason: row['state'] as String);
    }
  });

  // A state's place is a string that is the word and nothing else. An account that is paused is no agent's state.
  test('no old word stands as a state anywhere in the app', () {
    final old = ((_list['old'] as Map)['phone'] as List).cast<String>();
    final found = <String>[];
    final sources = Directory('lib')
        .listSync(recursive: true)
        .whereType<File>()
        .where((file) => file.path.endsWith('.dart'));
    for (final file in sources) {
      final path = file.path.replaceAll(r'\', '/');
      if (path.startsWith('lib/accounts/')) continue;
      final lines = file.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        for (final word in old) {
          if (lines[i].contains("'$word'") || lines[i].contains('"$word"')) {
            found.add('$path:${i + 1}: $word');
          }
        }
      }
    }
    expect(found, isEmpty);
  });
}
