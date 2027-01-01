import 'dart:io';
import 'dart:isolate';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/harness_cli_runner.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_append.dart';
import 'package:harness/logging/log_export.dart';
import 'package:harness/logging/log_file.dart';
import 'package:harness/logging/log_write.dart';
import 'package:harness/logging/log_writer.dart';

const _slow = Duration(seconds: 1);

/// How long a call may hold the app while the disk is slow: far under one slow
/// write, and far over the few milliseconds a line waits for its write.
const _held = Duration(milliseconds: 500);

/// Longer than any test here keeps the disk busy: its files are then done with.
const _all = Duration(seconds: 30);

// Top-level, as the log's thread is handed them.
void _slowAppend(File file, String contents) {
  sleep(_slow);
  appendLog(file, contents);
}

void _sluggishAppend(File file, String contents) {
  sleep(const Duration(milliseconds: 10));
  appendLog(file, contents);
}

void _sluggishDurableAppend(File file, String contents) {
  sleep(const Duration(milliseconds: 10));
  appendDurableLog(file, contents);
}

void _slowDurableAppend(File file, String contents) {
  sleep(_slow);
  appendDurableLog(file, contents);
}

/// The first write is slow, so the rest wait for it together; the next fails
/// once, as while another program holds the file.
void _failsOnceAppend(File file, String contents) {
  if (contents == '0\n') sleep(const Duration(milliseconds: 300));
  final fail = File('${file.parent.path}/fail');
  if (contents != '0\n' && fail.existsSync()) {
    fail.deleteSync();
    throw FileSystemException('held', file.path);
  }
  appendLog(file, contents);
}

/// As when the bytes went out and the fsync after them failed.
void _failsAfterAppend(File file, String contents) {
  if (contents == '0\n') sleep(const Duration(milliseconds: 300));
  appendLog(file, contents);
  throw FileSystemException('not synced', file.path);
}

/// A log file that goes away just as its length is asked for.
class _GoneFile extends Fake implements File {
  _GoneFile(this.path);

  @override
  final String path;

  @override
  Directory get parent => File(path).parent;

  @override
  bool existsSync() => true;

  @override
  int lengthSync() => throw FileSystemException('gone', path);
}

void _endsThread(File file, String contents) => Isolate.exit();

void _slowFirstAppend(File file, String contents) {
  if (contents == '0\n') sleep(const Duration(milliseconds: 300));
  appendLog(File(file.path), contents);
}

void main() {
  late Directory dir;
  late LogWriter writer;

  setUp(() async {
    dir = Directory.systemTemp.createTempSync('harness-log-writer-');
    writer = LogWriter(patienceAtQuit: _all);
    await writer.start();
  });
  tearDown(() {
    writer.finish();
    dir.deleteSync(recursive: true);
  });

  DailyLogFile slow([String base = 'app']) => DailyLogFile(
    dir,
    base,
    clock: () => DateTime(2026, 10, 1, 12),
    writer: writer,
    appendFile: _slowDurableAppend,
    appendFileUnsynced: _slowAppend,
  );

  DailyLogFile sluggish([String base = 'app']) => DailyLogFile(
    dir,
    base,
    clock: () => DateTime(2026, 10, 1, 12),
    writer: writer,
    appendFile: _sluggishDurableAppend,
    appendFileUnsynced: _sluggishAppend,
  );

  DailyLogFile real([String base = 'app']) => DailyLogFile(
    dir,
    base,
    clock: () => DateTime(2026, 10, 1, 12),
    writer: writer,
  );

  Duration time(void Function() call) {
    final watch = Stopwatch()..start();
    call();
    return watch.elapsed;
  }

  group('a slow disk does not hold the app', () {
    test('when a batch is written', () {
      final file = slow()..append('batched', buffered: true);
      expect(time(file.flush), lessThan(_held));
    });

    test('when a line is written at once, or an error synced', () {
      final file = slow();
      expect(time(() => file.append('info')), lessThan(_held));
      expect(time(() => file.append('warn')), lessThan(_held));
      expect(time(() => file.append('error', durable: true)), lessThan(_held));
      writer.finish();
      expect(file.currentFile.readAsStringSync(), 'info\nwarn\nerror\n');
    });

    test('and only the first of many lines waits for it', () {
      final file = sluggish();
      expect(
        time(() {
          // Four milliseconds each would be a second.
          for (var i = 0; i < 250; i++) {
            file.append('line $i');
          }
        }),
        lessThan(_held),
      );
    });
  });

  test('a line written at once is on disk when the call returns', () async {
    writer = LogWriter(patience: const Duration(seconds: 10));
    await writer.start();
    final file = real();
    for (var i = 0; i < 200; i++) {
      file.append('line $i');
      expect(file.currentFile.readAsStringSync(), endsWith('line $i\n'));
    }
  });

  test('quitting waits for all that was handed over, in order', () {
    final app = sluggish();
    final cli = sluggish('cli');
    app.append('one');
    cli.append('command');
    app.append('two', buffered: true);
    app.flush(durable: true);
    expect(app.currentFile.readAsStringSync(), 'one\ntwo\n');
    expect(cli.currentFile.readAsStringSync(), 'command\n');
  });

  test('lines from before the thread was up come first', () async {
    writer = LogWriter(patience: const Duration(seconds: 10));
    final file = real();
    final up = writer.start();
    file.append('before');
    expect(file.currentFile.readAsStringSync(), 'before\n');
    await up;
    file.append('after');
    expect(file.currentFile.readAsStringSync(), 'before\nafter\n');
  });

  test(
    'lines that waited for a slow write go together, each file in order',
    () {
      final app = slow();
      final cli = DailyLogFile(
        dir,
        'cli',
        clock: () => DateTime(2026, 10, 1, 12),
        writer: writer,
      );
      for (var i = 0; i < 100; i++) {
        app.append('app $i');
        cli.append('cli $i');
      }
      // The first alone, and the hundred behind it in one or two.
      expect(time(writer.finish), lessThan(_slow * 5));
      expect(
        app.currentFile.readAsLinesSync(),
        List.generate(100, (i) => 'app $i'),
      );
      expect(
        cli.currentFile.readAsLinesSync(),
        List.generate(100, (i) => 'cli $i'),
      );
    },
  );

  test('a slow spell costs one wait, until all is written', () async {
    writer = LogWriter(patience: _held, patienceAtQuit: _all);
    await writer.start();
    final file = slow()..append('0');
    expect(time(() => file.append('1')), lessThan(_held * 0.5));
    // The first is written, the second just begun.
    while (!file.currentFile.existsSync()) {
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    expect(time(() => file.append('2')), lessThan(_held * 0.5));
    await writer.written();
    expect(time(() => file.append('3')), greaterThan(_held * 0.9));
  });

  test('too far behind, the app waits and drops nothing', () async {
    writer = LogWriter(mostBehind: 2, patienceAtQuit: _all);
    await writer.start();
    final file = slow()
      ..append('0')
      ..append('1');
    expect(time(() => file.append('2')), greaterThan(_held));
    writer.finish();
    expect(file.currentFile.readAsStringSync(), '0\n1\n2\n');
  });

  test(
    'too far behind, it waits for one write, not for all that wait',
    () async {
      writer = LogWriter(mostBehind: 5, patienceAtQuit: _all);
      await writer.start();
      final files = [
        for (final base in ['a', 'b', 'c', 'd']) slow(base),
      ];
      final first = slow()..append('0');
      for (final file in files) {
        file.append('1');
      }
      // Waits for the first; the four behind it then go to four files.
      first.append('2');
      expect(time(() => first.append('3')), lessThan(_slow * 2.5));
    },
  );

  test(
    'a disk that does not come back holds the quit for a while only',
    () async {
      writer = LogWriter(patienceAtQuit: _held);
      await writer.start();
      slow()
        ..append('0')
        ..append('1');
      expect(time(writer.finish), lessThan(_held * 1.6));
      await writer.written();
    },
  );

  test('nor does it with as much waiting as may wait', () async {
    writer = LogWriter(mostBehind: 2, patienceAtQuit: _held);
    await writer.start();
    final file = slow()
      ..append('0')
      ..append('1')
      ..append('2', buffered: true);
    expect(time(() => file.flush(durable: true)), lessThan(_held * 1.6));
    await writer.written();
  });

  for (final (failing, append) in [
    ('that fails once', _failsOnceAppend),
    ('that fails with its bytes out', _failsAfterAppend),
  ]) {
    test('a write of many lines $failing keeps each once', () {
      File('${dir.path}/fail').createSync();
      final file = DailyLogFile(
        dir,
        'app',
        clock: () => DateTime(2026, 10, 1, 12),
        writer: writer,
        appendFileUnsynced: append,
      );
      for (var i = 0; i < 60; i++) {
        file.append('$i');
      }
      writer.finish();
      expect(
        file.currentFile.readAsLinesSync(),
        List.generate(60, (i) => '$i'),
      );
    });
  }

  test('a disk that does not come back holds the app once', () async {
    writer = LogWriter(mostBehind: 2, patienceAtQuit: _held);
    await writer.start();
    final file = slow()
      ..append('0')
      ..append('1');
    expect(time(() => file.append('2')), lessThan(_held * 1.6));
    expect(time(() => file.append('3')), lessThan(_held * 0.5));
    await writer.written();
  });

  test('a thread that ended holds the app once', () async {
    writer = LogWriter(mostBehind: 2, patienceAtQuit: _held);
    await writer.start();
    final file = DailyLogFile(
      dir,
      'app',
      writer: writer,
      appendFileUnsynced: _endsThread,
    );
    expect(
      time(() {
        for (var i = 0; i < 20; i++) {
          file.append('$i');
        }
      }),
      lessThan(_held * 1.6),
    );
  });

  test('a file that goes away does not end the thread', () async {
    writer = LogWriter(patienceAtQuit: const Duration(seconds: 2));
    await writer.start();
    final file = _GoneFile('${dir.path}/app.log');
    for (var i = 0; i < 5; i++) {
      writer.add(LogWrite(file, '$i\n', _slowFirstAppend));
    }
    writer.finish();
    expect(File(file.path).readAsStringSync(), '0\n1\n2\n3\n4\n');
  });

  test('a write that fails leaves the next one to work', () async {
    writer = LogWriter(patience: const Duration(seconds: 10));
    await writer.start();
    final blocker = File('${dir.path}/logs')..writeAsStringSync('x');
    final file = DailyLogFile(Directory(blocker.path), 'app', writer: writer)
      ..append('lost');
    blocker.deleteSync();
    file.append('kept');
    expect(file.currentFile.readAsStringSync(), 'kept\n');
  });

  test('an export waits for the lines without holding the app', () async {
    final previous = appLog;
    addTearDown(() => appLog = previous);
    await logWriter.start();
    final file = DailyLogFile(dir, 'app', appendFileUnsynced: _slowAppend);
    appLog = FileAppLog(file, bufferDebug: true)..debug('ws', 'newest');
    var turns = 0;
    var exported = '';
    final result = exportLogs(
      _ExportRunner(() => exported = file.currentFile.readAsStringSync()),
    );
    while (exported.isEmpty) {
      await Future<void>.delayed(const Duration(milliseconds: 10));
      turns++;
    }
    await result;
    expect(exported, contains('newest'));
    expect(turns, greaterThan(5));
  });
}

class _ExportRunner extends HarnessCliRunner {
  _ExportRunner(this.beforeExport);
  final void Function() beforeExport;

  @override
  Future<ProcessResult> run(List<String> arguments) async {
    beforeExport();
    return ProcessResult(0, 0, '{"path":"/fixture/logs.zip"}', '');
  }
}
