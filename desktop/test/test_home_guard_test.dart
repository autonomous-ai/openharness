import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/harness_file_store.dart';
import 'package:harness/core/home_dir.dart';
import 'package:path/path.dart' as p;

/// The home of whoever runs the tests: the process's own, not the one each test file gets.
final String _realHome = homeDir(environment: Platform.environment);

/// A store's folder that answers nothing but its path: were the store to touch it, the test
/// fails on the touch instead of the person's state being read or written (#5923).
final class _Untouchable implements Directory {
  @override
  final String path;

  _Untouchable(this.path);

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnimplementedError('touched ${invocation.memberName}');
}

void main() {
  test(
    'a test file has a home of its own, and the shared store lives in it',
    () {
      expect(p.equals(homeDir(), _realHome), isFalse);
      expect(
        p.isWithin(homeDir(), HarnessFileStore.shared.directory.path),
        isTrue,
      );
    },
  );

  test('nothing in the real home can be made', () {
    final state = p.join(_realHome, '.harness', 'desktop-app-v2', 'state.json');
    final refused = throwsA(
      isA<StateError>().having((e) => e.message, 'message', contains(state)),
    );
    expect(() => File(state), refused);
    expect(() => Directory(state), refused);
    expect(() => Link(state), refused);
  });

  test('a store in the real home refuses under flutter test', () async {
    final store = HarnessFileStore(
      directory: _Untouchable(p.join(_realHome, '.harness', 'desktop-app-v2')),
    );
    await expectLater(() => store.read('k'), throwsA(isA<StateError>()));
  });
}
