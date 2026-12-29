/// The phone app's own folder stays on the phone it is on (#6160): left out of the phone's backups
/// on iPhone and Android, and on Android of a transfer to another phone too.
library;

import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/harness_file_store.dart';
import 'package:harness_mobile/core/phone_only_folder.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/logging/log_file.dart';

String _read(String path) => File(path).readAsStringSync();

/// The `<exclude>` lines of one part of an Android rules file, as `domain:path`.
List<String> _excluded(String xml, String part) {
  final body = RegExp('<$part>(.*?)</$part>', dotAll: true).firstMatch(xml);
  expect(body, isNotNull, reason: '<$part> is missing');
  return [
    for (final line in RegExp(
      r'<exclude\s+domain="([^"]+)"\s+path="([^"]+)"\s*/>',
    ).allMatches(body!.group(1)!))
      '${line.group(1)}:${line.group(2)}',
  ];
}

class _Lines implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('${level.name} $category $message');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('test/phone_only_folder');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late Directory home;
  late AppLog previous;
  late _Lines log;

  setUp(() {
    home = Directory.systemTemp.createTempSync('phone-only-folder-');
    previous = appLog;
    log = _Lines();
  });
  tearDown(() {
    messenger.setMockMethodCallHandler(channel, null);
    appLog = previous;
    home.deleteSync(recursive: true);
  });

  test(
    "Android leaves the app's own data out of its backups and transfers",
    () {
      final manifest = _read('android/app/src/main/AndroidManifest.xml');
      // Backups, and on Android 11 and before transfers too.
      expect(manifest, contains('android:allowBackup="false"'));
      // Android 12 on: transfers have a part of their own, and a phone maker's may not heed the line above.
      expect(
        manifest,
        contains('android:dataExtractionRules="@xml/data_extraction_rules"'),
      );
      final rules = _read(
        'android/app/src/main/res/xml/data_extraction_rules.xml',
      );
      const every = [
        'root:.',
        'file:.',
        'database:.',
        'sharedpref:.',
        'external:.',
        'device_root:.',
        'device_file:.',
        'device_database:.',
        'device_sharedpref:.',
      ];
      expect(_excluded(rules, 'cloud-backup'), every);
      expect(_excluded(rules, 'device-transfer'), every);
      expect(rules, isNot(contains('<include')));
    },
  );

  test('on iPhone the folder is marked before the first write there', () async {
    final folder = '${home.path}/.harness';
    final calls = <Object?>[];
    var logsInstalled = false;
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add('${call.method} ${call.arguments}');
      expect(logsInstalled, isFalse, reason: 'the logs came first');
      expect(
        Directory(folder).existsSync() &&
            Directory(folder).listSync().isNotEmpty,
        isFalse,
        reason: 'something was written there first',
      );
      // As iOS does: it makes the folder, marks it and answers it.
      Directory(folder).createSync(recursive: true);
      return folder;
    });
    await keepFolderThenInstallLogs(
      iPhone: true,
      folder: folder,
      channel: channel,
      installLogs: () {
        logsInstalled = true;
        appLog = log;
        File('$folder/logs/app.log')
          ..createSync(recursive: true)
          ..writeAsStringSync('launched');
      },
    );
    expect(calls, ['keep null']);
    expect(logsInstalled, isTrue);
    expect(log.lines, isEmpty);
  });

  test("a refusal of the mark is logged and doesn't stop the app", () async {
    final folder = '${home.path}/.harness';
    messenger.setMockMethodCallHandler(
      channel,
      (call) async => throw PlatformException(code: 'not_marked'),
    );
    var logsInstalled = false;
    await keepFolderThenInstallLogs(
      iPhone: true,
      folder: folder,
      channel: channel,
      installLogs: () {
        logsInstalled = true;
        appLog = log;
      },
    );
    expect(logsInstalled, isTrue);
    expect(log.lines, [
      'warn app the app folder is not left out of backups · not_marked',
    ]);
    expect(log.lines.single, isNot(contains(home.path)));
  });

  test(
    'the folder iOS marked is checked to be the one the app writes in',
    () async {
      final folder = '${home.path}/.harness';
      Directory(folder).createSync();
      // One folder by two names, as iOS's /var and Dart's /private/var.
      final link = Link('${home.path}/by-link')..createSync(home.path);
      var answer = '${link.path}/.harness';
      messenger.setMockMethodCallHandler(channel, (call) async => answer);
      await keepFolderThenInstallLogs(
        iPhone: true,
        folder: folder,
        channel: channel,
        installLogs: () => appLog = log,
      );
      expect(log.lines, isEmpty);

      answer = (Directory('${home.path}/other')..createSync()).path;
      await keepFolderThenInstallLogs(
        iPhone: true,
        folder: folder,
        channel: channel,
        installLogs: () => appLog = log,
      );
      expect(log.lines, [
        'warn app the app folder is not left out of backups · other_folder',
      ]);
    },
  );

  test('Android and other hosts call nothing: the manifest does it', () async {
    var called = false;
    messenger.setMockMethodCallHandler(channel, (call) async {
      called = true;
      return true;
    });
    var logsInstalled = false;
    await keepFolderThenInstallLogs(
      iPhone: false,
      channel: channel,
      installLogs: () => logsInstalled = true,
    );
    expect(called, isFalse);
    expect(logsInstalled, isTrue);
  });

  test("the folder holds the app's own files and its logs", () {
    expect(
      HarnessFileStore.defaultDirectoryPath(),
      startsWith('$phoneOnlyFolder/'),
    );
    expect(DailyLogFile.defaultDirectory.path, startsWith('$phoneOnlyFolder/'));
  });
}
