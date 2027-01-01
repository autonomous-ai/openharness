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
  ({int handle, int error}) create(String path) {
    _file('opening').writeAsStringSync('yes');
    while (_file('slow-open').existsSync()) {
      sleep(const Duration(milliseconds: 5));
    }
    return (handle: 7, error: 0);
  }

  @override
  bool waitFree(String path, int timeoutMs) => false;

  @override
  ({Uint8List bytes, int error}) read(int handle, int max) {
    _file('reading').writeAsStringSync('yes');
    while (!_file('cancel').existsSync()) {
      sleep(const Duration(milliseconds: 5));
    }
    _file('ended').writeAsStringSync('yes');
    return (bytes: Uint8List(0), error: errorOperationAborted);
  }

  @override
  ({int count, int error}) write(int handle, Uint8List bytes, int offset) {
    _file('writing').writeAsStringSync('yes');
    while (_file('stuck').existsSync() && !_file('cancel').existsSync()) {
      sleep(const Duration(milliseconds: 5));
    }
    _file('written').writeAsBytesSync(bytes, mode: FileMode.append);
    return (count: bytes.length - offset, error: 0);
  }

  @override
  void cancel(int handle) {
    if (!_file('deaf').existsSync()) _file('cancel').writeAsStringSync('yes');
  }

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
  String daemon(String name, {String? being}) {
    final root = (Directory('${dir.path}/$name')..createSync()).path;
    if (being != null) File('$root/$being').writeAsStringSync('yes');
    return root;
  }

  Future<void> seen(String path) async {
    final waited = Stopwatch()..start();
    while (!File(path).existsSync()) {
      if (waited.elapsed > const Duration(seconds: 15)) fail('no $path');
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
  }

  tearDown(() async {
    // Lets a reader go that a red test left waiting.
    for (final entry in dir.listSync().whereType<Directory>()) {
      File('${entry.path}/cancel').writeAsStringSync('yes');
      if (File('${entry.path}/reading').existsSync()) {
        await seen('${entry.path}/ended');
      }
    }
    dir.deleteSync(recursive: true);
  });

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

  test('a daemon that takes nothing in keeps no read waiting, also of a '
      'connection that was closing already', () async {
    final pipes = OpenPipes();
    final roots = [
      for (final n in ['a', 'b']) daemon(n, being: 'stuck'),
    ];
    final connections = [
      for (final root in roots)
        await WindowsPipeConnection.open(_path, io: _quiet(root), pipes: pipes),
    ];
    for (final connection in connections) {
      connection.add([1]);
    }
    for (final root in roots) {
      await seen('$root/writing');
    }
    unawaited(connections.first.close());
    // Less than the two seconds that a close by itself gives its last bytes.
    const limit = Duration(milliseconds: 1800);
    expect(await pipes.closeAll(limit: limit), isTrue);
    for (final root in roots) {
      expect(File('$root/closed').existsSync(), isTrue);
    }
  });

  test(
    'a connection that is still opening is closed once it is open',
    () async {
      final pipes = OpenPipes(), root = daemon('slow', being: 'slow-open');
      final opened = WindowsPipeConnection.open(
        _path,
        io: _quiet(root),
        pipes: pipes,
      );
      await seen('$root/opening');
      final closed = pipes.closeAll(limit: const Duration(seconds: 15));
      File('$root/slow-open').deleteSync();
      await opened;
      expect(await closed, isTrue);
      expect(File('$root/closed').existsSync(), isTrue);
    },
  );

  test('a read that will not be cancelled holds the quit for its limit, and is '
      'told', () async {
    final pipes = OpenPipes(), root = daemon('deaf', being: 'deaf');
    await WindowsPipeConnection.open(_path, io: _quiet(root), pipes: pipes);
    final waited = Stopwatch()..start();
    expect(await pipes.closeAll(), isFalse);
    expect(waited.elapsed, lessThan(const Duration(seconds: 3)));
    File('$root/cancel').writeAsStringSync('yes');
    await seen('$root/closed');
  });

  testWidgets('with nothing open, as on macOS and Linux, a quit waits for '
      'nothing', (tester) async {
    bool? closed;
    unawaited(OpenPipes().closeAll().then((all) => closed = all));
    await tester.pump(); // no time goes by
    expect(closed, isTrue);
  });
}
