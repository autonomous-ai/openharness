import 'dart:convert';
import 'dart:io';
import 'dart:ui';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/terminal_theme.dart';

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

  // On a light ground the ramp's yellow is a brown too near the name's black (#6171).
  test('needs you has an ink of its own on a light ground', () {
    final own = _list['needsYouOnLight'] as String;
    String hex(Color color) =>
        '#${(color.toARGB32() & 0xffffff).toRadixString(16).padLeft(6, '0')}';
    expect(hex(needsYouInk(lightTerminalTheme)), own);
    expect(needsYouInk(darkTerminalTheme), darkTerminalTheme.yellow);
    // Find's heading and word, and the title's `api-fix needs you`, take it.
    for (final path in [
      'lib/phone/phone_search_results.dart',
      'lib/phone/terminal_title.dart',
    ]) {
      final lines = File(path).readAsLinesSync();
      expect(
        lines.where(
          (line) =>
              line.contains('tty.yellow') &&
              (line.contains('needs you') || line.contains('asking')),
        ),
        isEmpty,
        reason: path,
      );
      expect(lines.join(), contains('tty.needsYou'), reason: path);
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
