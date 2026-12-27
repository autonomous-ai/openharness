// The zip `Export logs` shares (#6301): which days are in it, what its README says, and that nothing of it stays behind.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/logging/install.dart';
import 'package:harness_mobile/logging/log_export.dart';
import 'package:harness_mobile/logging/log_file.dart';
import 'package:harness_mobile/logging/log_stream.dart';
import 'package:harness_mobile/logging/log_stream_sinks.dart';
import 'package:package_info_plus/package_info_plus.dart';

/// Each file of [zip] by its name, in order, as the central directory lists them.
Map<String, String> _unzip(File zip) {
  final all = zip.readAsBytesSync();
  final bytes = ByteData.sublistView(all);
  int u16(int at) => bytes.getUint16(at, Endian.little);
  int u32(int at) => bytes.getUint32(at, Endian.little);

  final end = all.length - 22;
  final files = <String, String>{};
  var at = u32(end + 16);
  while (at < end) {
    final name = utf8.decode(all.sublist(at + 46, at + 46 + u16(at + 28)));
    final local = u32(at + 42);
    final body = local + 30 + u16(local + 26);
    final packed = all.sublist(body, body + u32(at + 20));
    files[name] = utf8.decode(
      u16(at + 10) == 8 ? ZLibDecoder(raw: true).convert(packed) : packed,
    );
    at += 46 + u16(at + 28);
  }
  return files;
}

void main() {
  late Directory dir, logs, temporary, ours;
  late DateTime now;

  setUpAll(
    () => PackageInfo.setMockInitialValues(
      appName: 'Harness',
      packageName: 'ai.autonomous.harness',
      version: '1.2.3',
      buildNumber: '456',
      buildSignature: '',
    ),
  );

  setUp(() {
    dir = Directory.systemTemp.createTempSync('log_export_test');
    // A person's name is in the path the logs are read from.
    logs = Directory('${dir.path}/zorblat/logs')..createSync(recursive: true);
    temporary = Directory('${dir.path}/temporary')..createSync();
    ours = Directory('${temporary.path}/harness-phone-logs');
    now = DateTime(2026, 12, 27, 10, 0, 5);
  });

  tearDown(() {
    appLog = const NoopAppLog();
    debugDefaultTargetPlatformOverride = null;
    dir.deleteSync(recursive: true);
  });

  PhoneLogExport export({int mostBytes = 10 << 20}) => PhoneLogExport(
    logs: logs,
    temporary: () async => temporary,
    clock: () => now,
    mostBytes: mostBytes,
  );

  String line(String message, {String tag = 'voice'}) =>
      '[2026-12-27 09:00:00] INFO  ${tag.padRight(7)} $message\n';

  File day(String stamp, String text) =>
      File('${logs.path}/app-$stamp.log')..writeAsStringSync(text);

  Future<Map<String, String>> files({int mostBytes = 10 << 20}) async =>
      _unzip((await export(mostBytes: mostBytes).write())!);

  test('the lines still waiting are in the zip', () async {
    final daily = DailyLogFile(
      logs,
      'app',
      batch: const Duration(hours: 1),
      clock: () => now,
    );
    // The sink of a build with the Debug screen, the file inside it.
    appLog = FanoutAppLog([
      FileAppLog(daily, clock: () => now),
      StreamAppLog(LogStream()),
    ]);
    appLog.info('voice', 'take started');
    expect(daily.currentFile.existsSync(), isFalse);

    final zip = (await export().write())!;

    expect(zip.path, '${ours.path}/harness-phone-logs-20261227-1000.zip');
    expect(
      _unzip(zip)['app-20261227.log'],
      '[2026-12-27 10:00:05] INFO  voice   take started\n',
    );
  });

  test('seven days by the calendar', () async {
    // The clocks went back on 2026-10-25 in Europe: six times 24 hours before this is the 23rd.
    now = DateTime(2026, 10, 28, 23, 30);
    for (var date = 20; date <= 29; date++) {
      day('202610$date', line('day $date'));
    }

    final read = await files();

    expect(read.keys, [
      for (var date = 28; date >= 22; date--) 'app-202610$date.log',
      'README.txt',
    ]);
    expect(read['app-20261022.log'], line('day 22'));
  });

  test('10 MB newest first, cut at a whole line', () async {
    final today = line('today');
    final kept = line('kept');
    day('20261227', today);
    day('20261225', line('older'));
    // Three bytes a letter, one more byte after them each time: two of the three cuts land inside a letter.
    for (final pad in ['', 'x', 'xx']) {
      day('20261226', '${line('${'ế' * 100}$pad')}$kept');

      final read = await files(mostBytes: 200);

      expect(read.keys, ['app-20261227.log', 'app-20261226.log', 'README.txt']);
      expect(read['app-20261227.log'], today);
      expect(read['app-20261226.log'], kept);
      expect(read['README.txt'], contains('app-20261226.log: cut for size'));
      expect(
        read['README.txt'],
        contains('app-20261225.log: left out for size'),
      );
      // The half line at the cut is not an error's text.
      expect(read['README.txt'], contains('0 lines of error text left out'));
    }

    // A cut where a line starts keeps that line; one byte less, and no whole line is left.
    final room = today.length + kept.length;
    expect((await files(mostBytes: room))['app-20261226.log'], kept);
    final less = await files(mostBytes: room - 1);
    expect(less.keys, ['app-20261227.log', 'README.txt']);
    expect(less['README.txt'], contains('app-20261226.log: left out for size'));
  });

  test('a link is never read', () async {
    final outside = File('${dir.path}/outside.log')
      ..writeAsStringSync(line('zorblat'));
    Link('${logs.path}/app-20261227.log').createSync(outside.path);
    day('20261226', line('mine'));

    final read = await files();

    expect(read.keys, ['app-20261226.log', 'README.txt']);
    expect('$read', isNot(contains('zorblat')));
  }, skip: Platform.isWindows ? 'a link needs rights on Windows' : false);

  test('errors.log stays out', () async {
    day('20261227', line('mine'));
    for (final folder in [logs, logs.parent]) {
      File('${folder.path}/errors.log').writeAsStringSync(line('zorblat'));
    }

    final read = await files();

    expect(read.keys, ['app-20261227.log', 'README.txt']);
    expect('$read', isNot(contains('zorblat')));
  });

  test('no logs', () async {
    logs.deleteSync();
    expect(await export().write(), isNull);

    logs.createSync();
    day('20261227', '');
    day('20261226', '');
    expect(await export().write(), isNull);
    expect(temporary.listSync(), isEmpty);
  });

  test('the README says what it is and what was left out', () async {
    day('20261227', '${line('one', tag: 'gadget')}zorblat\n');
    day('20261226', '${line('two', tag: 'gadget')}${line('mine')}\nzorblat\n');

    for (final (platform, name) in [
      (TargetPlatform.iOS, 'iOS'),
      (TargetPlatform.android, 'Android'),
    ]) {
      debugDefaultTargetPlatformOverride = platform;
      final readme = (await files())['README.txt']!;

      expect(readme, contains('2026-12-27 10:00:05'));
      expect(readme, contains('1.2.3 (456), $name'));
      expect(
        readme,
        contains('names, folders, file names, messages and addresses'),
      );
      expect(
        readme,
        contains('shown as <…>, or left out with its field or line'),
      );
      expect(readme, contains('2 lines of an unknown kind left out'));
      // The empty line counts; the end of each file does not.
      expect(readme, contains('3 lines of error text left out'));
      expect(readme, isNot(contains('for size')));
    }
  });

  test('nothing planted is in any file of the zip', () async {
    appLog = FileAppLog(DailyLogFile(logs, 'app', clock: () => now));
    appLog
      ..warn(
        'attach',
        'Q4 zorblat.xlsx did not reach 0a1b2c3d-0000-4000-8000-000000000000',
      )
      ..debug('ws', '→ agent_create {name: zorblat, cwd: /Users/zorblat/work}')
      ..failure(
        'flutter',
        'uncaught',
        error: const FormatException('bad zorblat', 'zorblat@example.com'),
      )
      ..info('voice', 'take started');

    final read = await files();

    expect(read['app-20261227.log'], contains('take started'));
    expect(read['app-20261227.log'], contains('FormatException'));
    expect('$read', isNot(contains('zorblat')));
  });

  test('a leftover goes at the next export', () async {
    ours.createSync();
    File('${ours.path}/harness-phone-logs-20261226-0900.zip').createSync();
    day('20261227', line('mine'));

    final zip = (await export().write())!;

    expect(ours.listSync().map((each) => each.path), [zip.path]);
  });

  test('a failure leaves nothing', () async {
    day('20261227', line('mine'));
    // A file where the temporary folder should be: the zip has nowhere to go.
    final file = File('${dir.path}/file')..writeAsStringSync('kept');
    await expectLater(
      PhoneLogExport(
        logs: logs,
        temporary: () async => Directory(file.path),
        clock: () => now,
      ).write(),
      throwsA(isA<FileSystemException>()),
    );
    expect(file.readAsStringSync(), 'kept');

    // A day that can't be read.
    if (Platform.isWindows) return;
    final locked = day('20261226', line('mine'));
    expect(Process.runSync('chmod', ['000', locked.path]).exitCode, 0);
    await expectLater(export().write(), throwsA(isA<FileSystemException>()));
    expect(temporary.listSync(), isEmpty);
  });

  test(
    'the start clears our zip, and Android\'s copy only when asked',
    () async {
      final plugin = Directory('${temporary.path}/share_plus');
      final other = File('${temporary.path}/other')..createSync();
      void plant() {
        for (final folder in [ours, plugin]) {
          folder.createSync();
          File('${folder.path}/logs.zip').createSync();
        }
      }

      plant();
      await export().clear();
      expect(ours.existsSync(), isFalse);
      expect(plugin.listSync(), hasLength(1));

      plant();
      await export().clear(pluginCopy: true);
      expect(ours.existsSync(), isFalse);
      expect(plugin.existsSync(), isFalse);
      expect(other.existsSync(), isTrue);

      // Nothing there, and no temporary folder to be had: it never throws.
      await export().clear(pluginCopy: true);
      await PhoneLogExport(
        temporary: () async => throw const FileSystemException('none'),
      ).clear(pluginCopy: true);
    },
  );

  test('an export waits for the start\'s clear', () async {
    day('20261227', line('mine'));
    final found = Completer<Directory>();
    final start = PhoneLogExport(temporary: () => found.future).clear();
    var begun = false;
    final writing = PhoneLogExport(
      logs: logs,
      temporary: () async {
        begun = true;
        return temporary;
      },
      clock: () => now,
    ).write();
    await pumpEventQueue();
    // Begun now, its zip would go with the leftover.
    expect(begun, isFalse);

    found.complete(temporary);
    await start;

    expect((await writing)!.existsSync(), isTrue);
  });

  test('clear follows no link', () async {
    final outside = Directory('${dir.path}/outside')..createSync();
    final kept = File('${outside.path}/kept')..createSync();
    final plugin = Directory('${temporary.path}/share_plus')..createSync();
    Link(ours.path).createSync(outside.path);
    Link('${plugin.path}/inside').createSync(outside.path);

    await export().clear(pluginCopy: true);

    expect(kept.existsSync(), isTrue);
    expect(temporary.listSync(followLinks: false), isEmpty);
  }, skip: Platform.isWindows ? 'a link needs rights on Windows' : false);

  // Under the suite's throwaway home (`flutter_test_config.dart`), never the developer's.
  testWidgets('the app\'s start clears what a killed app left', (tester) async {
    const paths = MethodChannel('plugins.flutter.io/path_provider');
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(paths, (_) async => temporary.path);
    addTearDown(() => messenger.setMockMethodCallHandler(paths, null));
    ours.createSync();
    File('${ours.path}/harness-phone-logs-20261226-0900.zip').createSync();
    final plugin = Directory('${temporary.path}/share_plus')..createSync();

    installFileLogs();
    await tester.pumpWidget(const SizedBox());
    // The real file system answers in the real clock, the start's own steps in the test's.
    final waited = Stopwatch()..start();
    while (ours.existsSync() && waited.elapsed.inSeconds < 10) {
      await tester.runAsync(pumpEventQueue);
      await tester.pump();
    }

    expect(ours.existsSync(), isFalse);
    // Android's copy is cleared on Android alone.
    expect(plugin.existsSync(), isTrue);
    // The start's own lines wait on a timer.
    flushAppLog();
  });
}
