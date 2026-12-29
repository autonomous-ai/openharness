import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/home_dir.dart';
import 'package:path/path.dart' as p;

import '../support/real_home_guard.dart';

/// The home of whoever runs the tests: the process's own, not the one each test file gets.
final String _realHome = homeDir(environment: Platform.environment);

void main() {
  // This folder's config makes no binding, so a test here needs none either (#5923).
  test(
    'a test file here has a home of its own, and the real one is guarded',
    () {
      expect(p.equals(homeDir(), _realHome), isFalse);
      expect(
        () => File(p.join(_realHome, '.harness', 'computer-id')),
        throwsStateError,
      );
      expect(expectNothingRefused, throwsA(isA<TestFailure>()));
    },
  );
}
