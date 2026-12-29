import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

// Reads the Xcode project, as the other macOS tests do: pull request CI builds no macOS app. Two branches that each
// add a file can pick the same hand-written object ID and still merge cleanly as text; Xcode then refuses the whole
// project ("a member of more than one group"), which only a macOS build shows (#5553, #5626).
void main() {
  test('every object in the macOS project is defined once', () {
    final project = File('macos/Runner.xcodeproj/project.pbxproj')
        .readAsStringSync();
    final defined = RegExp(
      r'^\s*([0-9A-F]{24}) /\*[^*]*\*/ = \{',
      multiLine: true,
    ).allMatches(project).map((m) => m.group(1)!).toList();
    expect(defined, isNotEmpty);
    final twice = <String>{
      for (final id in defined)
        if (defined.where((other) => other == id).length > 1) id,
    };
    expect(twice, isEmpty, reason: 'object IDs defined more than once');
  });
}
