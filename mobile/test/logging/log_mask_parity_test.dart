// The phone and the Desktop each mask a sign-in's keys and token-shaped runs in
// every log line they write (#5910), from copies of one list and one scan. A
// key added to one copy only stays on the other's disk, so this reads the
// Desktop's source and holds it to the phone's.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/logging/redact.dart';

const _phone = 'lib/logging/redact.dart';
const _desktop = '../desktop/lib/logging/redact.dart';

String _read(String path) {
  final file = File(path);
  if (!file.existsSync()) {
    fail('$path missing — run from mobile/ in the monorepo');
  }
  return file.readAsStringSync();
}

/// The masking code from [maskLogText] to the end of the file, comments and
/// blank lines left out: the scans and the token-shape bounds (32 characters,
/// 4.3 bits, 0.4 and 0.2 of neighbours) are written in place there.
List<String> _maskCode(String source, String path) {
  final start = source.indexOf('String maskLogText(');
  if (start < 0) fail('maskLogText is gone from $path');
  return [
    for (final line in source.substring(start).split('\n'))
      if (line.trim().isNotEmpty && !line.trim().startsWith('//')) line,
  ];
}

void main() {
  test("the Desktop masks the phone's sign-in keys", () {
    final source = _read(_desktop);
    final list = RegExp(r'const Set<String> signInKeys = \{([^}]*)\};')
        .firstMatch(source);
    if (list == null) fail('signInKeys is gone from $_desktop');
    final desktop = {
      for (final key in RegExp(r"'([^']*)'").allMatches(list[1]!)) key[1]!,
    };

    final onlyDesktop = desktop.difference(signInKeys);
    final onlyPhone = signInKeys.difference(desktop);
    expect([
      for (final key in onlyDesktop)
        'the Desktop masks $key and the phone does not: add it to '
            'signInKeys in mobile/$_phone',
      for (final key in onlyPhone)
        'the phone masks $key and the Desktop does not: add it to '
            'signInKeys in desktop/lib/logging/redact.dart',
    ], isEmpty);
  });

  test("the Desktop's mask code is the phone's", () {
    final phone = _maskCode(_read(_phone), _phone);
    final desktop = _maskCode(_read(_desktop), _desktop);
    for (var i = 0; i < phone.length && i < desktop.length; i++) {
      if (phone[i] != desktop[i]) {
        fail(
          'the masks differ: carry the change to both copies\n'
          '  phone   (mobile/$_phone): ${phone[i].trim()}\n'
          '  Desktop (desktop/lib/logging/redact.dart): '
          '${desktop[i].trim()}',
        );
      }
    }
    expect(
      desktop.length,
      phone.length,
      reason:
          'one mask has code the other lacks at its end: carry it to both '
          'copies',
    );
  });
}
