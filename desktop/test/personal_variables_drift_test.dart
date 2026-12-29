import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/test_run.dart';

/// Every path the CLI takes from the environment is a folder or a file of the person's, so a test
/// home moves it and the guard keeps the real one out (#5923). The CLI names them all in one map,
/// `HARNESS_PATH_SETTINGS` in cli/src/config/localPath.ts, each `NAME: 'path'` (a `'program'` is a
/// command, not a place of the person's). The parse takes the map's body, from its name to the
/// first line that is a lone `}`, and every `NAME: 'path'` in it; a map it cannot find, or one
/// with far fewer names, fails here instead of passing empty.
void main() {
  test("every path the CLI reads is in the test home's lists", () {
    final source = File('../cli/src/config/localPath.ts').readAsStringSync();
    final body = RegExp(r'HARNESS_PATH_SETTINGS\b[^{]*\{([\s\S]*?)\n\}')
        .firstMatch(source)?[1];
    expect(body, isNotNull, reason: 'HARNESS_PATH_SETTINGS in localPath.ts');
    final paths = {
      for (final match in RegExp(
        r"\b([A-Z][A-Z0-9_]*): 'path'",
      ).allMatches(body!))
        match[1]!,
    };
    expect(paths.length, greaterThan(40));
    final listed = {...personalFolderVariables, ...personalFileVariables};
    expect(paths.difference(listed), isEmpty);
  });
}
