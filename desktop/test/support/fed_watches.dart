import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:path/path.dart' as p;

/// The directory events code under test hears, handed in by the test through
/// [IOOverrides]: a watch is live the moment the code subscribes, and an event
/// arrives when the test sends it. What is under test is what the code does
/// with events, not how late the OS delivers them; under fseventsd load
/// FSEvents took 15 s or never delivered (#5528).
class FedWatches {
  FedWatches({this.recursive = false});

  /// Whether the code under test should ask for recursive watches.
  final bool recursive;
  final streams = <String, List<StreamController<FileSystemEvent>>>{};

  /// The [IOOverrides] `fsWatch` hook.
  Stream<FileSystemEvent> watch(String path, int events, bool recursive) {
    expect(recursive, this.recursive);
    final controller = StreamController<FileSystemEvent>();
    (streams[path] ??= []).add(controller);
    return controller.stream;
  }

  /// Runs [body] with every [Directory.watch] answered here.
  Future<T> run<T>(Future<T> Function() body) =>
      IOOverrides.runZoned(body, fsWatch: watch);

  /// A content change to [path], to whoever watches [directory].
  void change(String directory, String path) {
    emit(directory, FileSystemModifyEvent(path, false, true));
  }

  /// [event] to whoever watches [directory], if anyone does.
  void emit(String directory, FileSystemEvent event) {
    for (final stream in _watching(directory)) {
      if (stream.hasListener) stream.add(event);
    }
  }

  /// The watches on [directory], however its separators are spelled: code
  /// watches `C:\x\y` on Windows where a test writes `C:\x/y`.
  Iterable<StreamController<FileSystemEvent>> _watching(String directory) => [
    for (final entry in streams.entries)
      if (p.equals(entry.key, directory)) ...entry.value,
  ];

  /// [event] to the live watch on [directory]: none there means the code
  /// would never have heard it, and the test fails.
  void send(String directory, FileSystemEvent event) {
    expect(
      _watching(directory).any((stream) => stream.hasListener),
      isTrue,
      reason: 'Nothing watches $directory',
    );
    emit(directory, event);
  }

  Future<void> dispose() async {
    for (final stream in streams.values.expand((streams) => streams)) {
      await stream.close();
    }
  }
}
