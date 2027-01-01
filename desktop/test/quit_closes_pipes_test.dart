import 'dart:async';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' show AppExitResponse;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/ws/windows_pipe.dart';

import 'swarm_state_test.dart' show createApp;

const _path = r'\\.\pipe\harness-0123456789abcdef0123456789abcdef';

/// A daemon that says nothing: a read waits until it is cancelled, as kernel32's does. Files in
/// [root] carry what happened between the isolates: `cancel`, `closed`, `written`.
class _QuietDaemon implements PipeIo {
  _QuietDaemon(this.root);
  final String root;

  File _file(String name) => File('$root/$name');

  @override
  ({int handle, int error}) create(String path) => (handle: 7, error: 0);

  @override
  bool waitFree(String path, int timeoutMs) => false;

  @override
  ({Uint8List bytes, int error}) read(int handle, int max) {
    _file('reading').writeAsStringSync('yes');
    while (!_file('cancel').existsSync()) {
      sleep(const Duration(milliseconds: 5));
    }
    return (bytes: Uint8List(0), error: errorOperationAborted);
  }

  @override
  ({int count, int error}) write(int handle, Uint8List bytes, int offset) {
    _file('written').writeAsBytesSync(bytes, mode: FileMode.append);
    return (count: bytes.length - offset, error: 0);
  }

  @override
  void cancel(int handle) => _file('cancel').writeAsStringSync('yes');

  @override
  void close(int handle) => _file('closed').writeAsStringSync('yes');

  @override
  void dispose() {}
}

PipeIo Function() _quiet(String root) =>
    () => _QuietDaemon(root);

void main() {
  late Directory dir;
  setUp(() => dir = Directory.systemTemp.createTempSync('hquit-'));
  tearDown(() async {
    // Lets a reader go that a red test left waiting.
    for (final entry in dir.listSync().whereType<Directory>()) {
      File('${entry.path}/cancel').writeAsStringSync('yes');
    }
    await Future<void>.delayed(const Duration(milliseconds: 50));
    dir.deleteSync(recursive: true);
  });

  String daemon(String name) =>
      (Directory('${dir.path}/$name')..createSync()).path;

  // Windows: a reader that still waits for the daemon kept the process 11 to 14 seconds after
  // its window had closed (#6506). The app's own connections end here, so this is the one test of
  // the file that may quit the app.
  testWidgets('quitting sends what is on its way and leaves no pipe open', (
    tester,
  ) async {
    final app = createApp()..status = AppStatus.authenticated;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWithValue(app)],
        child: HarnessApp(authenticatedScreen: (_) => const SizedBox()),
      ),
    );
    await tester.pump();
    final observer =
        tester.state(find.byType(RootShell)) as WidgetsBindingObserver;
    final window = daemon('window'), machine = daemon('machine');

    await tester.runAsync(() async {
      final first = await WindowsPipeConnection.open(_path, io: _quiet(window));
      await WindowsPipeConnection.open(_path, io: _quiet(machine));
      first.add([1, 2, 3]);
      expect(await observer.didRequestAppExit(), AppExitResponse.exit);
      expect(File('$window/written').readAsBytesSync(), [1, 2, 3]);
      expect(File('$window/closed').existsSync(), isTrue);
      expect(File('$machine/closed').existsSync(), isTrue);
      // The lost connection dials again: nothing may wait on a pipe once more.
      await expectLater(
        WindowsPipeConnection.open(_path, io: _quiet(daemon('again'))),
        throwsA(isA<PipeAbsent>()),
      );
    });
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });
}
