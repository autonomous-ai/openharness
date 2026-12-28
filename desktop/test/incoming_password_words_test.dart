// Signing in to the same account is what links a person's computers (#6349):
// neither the installers nor the docs send anyone to set this computer's
// remote password. Someone who set one before still learns how to clear it.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final asks = [
    RegExp('remote-password set'),
    RegExp('this computer[\'’]s password', caseSensitive: false),
    RegExp('per-machine remote password', caseSensitive: false),
    RegExp('with a password', caseSensitive: false),
    RegExp('let your other machines reach this one', caseSensitive: false),
  ];

  for (final path in [
    '../cli/scripts/install.sh',
    '../cli/scripts/install.ps1',
    '../README.md',
    '../docs/app.md',
    '../docs/keyboard.md',
  ]) {
    test('$path sends no one to set this computer\'s password', () {
      final text = File(path).readAsStringSync();
      for (final ask in asks) {
        expect(
          ask.allMatches(text).map((match) => match[0]),
          isEmpty,
          reason: ask.pattern,
        );
      }
    });
  }

  test('docs/app.md names how to clear a password set before', () {
    final text = File('../docs/app.md').readAsStringSync();
    expect(text, contains('harness remote-password clear'));
    expect(text, contains('same account'));
  });
}
