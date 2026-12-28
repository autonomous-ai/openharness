import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/linux_app_image.dart';
import 'package:harness/logging/app_log.dart';

/// Every message logged, as it would be written.
class _RecordedLog implements AppLog {
  final messages = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => messages.add(message);
}

void main() {
  late Directory root;
  late String home, bundle;

  setUp(() {
    root = Directory.systemTemp.createTempSync('harness-appimage-');
    home = '${root.path}/home';
    bundle = '${root.path}/mount/usr/bin';
    Directory(bundle).createSync(recursive: true);
    File('$bundle/harness.png').writeAsBytesSync([1, 2, 3]);
    File('$bundle/harness').writeAsStringSync('');
  });
  tearDown(() => root.deleteSync(recursive: true));

  // The entry is written under a POSIX home only, and Windows' temporary
  // folder is none: there these tests would find no entry.
  final posixHome = Platform.isWindows
      ? 'needs a POSIX home: the entry is written under one only'
      : null;

  File entry() => File('$home/.local/share/applications/harness.desktop');

  /// Starts [appImage]; [version] is the one packaged beside its executable,
  /// none in a development build.
  Future<void> launch(String appImage, {String? version}) async {
    File(appImage)
      ..parent.createSync(recursive: true)
      ..writeAsStringSync('');
    final stamp = File('$bundle/version.txt');
    if (version != null) {
      stamp.writeAsStringSync('$version\n');
    } else if (stamp.existsSync()) {
      stamp.deleteSync();
    }
    await registerAppImageLauncher(
      environment: {'APPIMAGE': appImage, 'HOME': home},
      executable: '$bundle/harness',
    );
  }

  test('an AppImage started from Downloads lands in the app list', () async {
    await launch('$home/Downloads/Harness-linux-x64.AppImage');
    final text = entry().readAsStringSync();
    expect(
      text,
      contains('Exec=$home/Downloads/Harness-linux-x64.AppImage %u\n'),
    );
    // The app list shows the app's name; its files and ids keep Harness.
    expect(text, contains('\nName=Tim\n'));
    expect(text, contains('MimeType=x-scheme-handler/harness;\n'));
    expect(text, contains('StartupWMClass=com.autonomous.harness\n'));
    expect(text, contains('Icon=$home/.local/share/icons/harness.png\n'));
    expect(File('$home/.local/share/icons/harness.png').readAsBytesSync(), [
      1,
      2,
      3,
    ]);
  }, skip: posixHome);

  test("launcherDataHome is the vectors'", () {
    final vectors = jsonDecode(
      File('../tests/fixtures/app-list-entry-vectors.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    for (final vector in (vectors['dataHome'] as List).cast<Map>()) {
      final environment = (vector['env'] as Map).cast<String, String>();
      expect(
        launcherDataHome(environment),
        vector['dataHome'],
        reason: '$environment',
      );
    }
  });

  // The path holds the person's name, which no log line may carry. Windows
  // skips: its temporary folder is no POSIX home.
  test('the log names no path', () async {
    final previous = appLog;
    final log = _RecordedLog();
    appLog = log;
    addTearDown(() => appLog = previous);

    await launch('$home/Nguyễn Văn A/Harness.AppImage');

    expect(entry().existsSync(), isTrue);
    expect(log.messages, isNotEmpty);
    for (final message in log.messages) {
      expect(message, isNot(contains('Nguyễn')));
      expect(message, isNot(contains(root.path)));
    }
  }, skip: Platform.isWindows);

  test('a path with spaces is quoted for the launcher', () async {
    await launch('$home/My Apps/Harness.AppImage');
    expect(
      entry().readAsStringSync(),
      contains('Exec="$home/My Apps/Harness.AppImage" %u\n'),
    );
  }, skip: posixHome);

  // The Desktop Entry spec reserves % for field codes: GLib would read %o in
  // 50%off as one and start another path. Windows skips: its temporary
  // folder's backslashes are quoted.
  test('a % in the path is written %% for the launcher', () async {
    await launch('$home/50%off/Harness.AppImage');
    expect(
      entry().readAsStringSync(),
      contains('Exec=$home/50%%off/Harness.AppImage %u\n'),
    );
  }, skip: Platform.isWindows);

  test("an entry today's Desktop wrote with a single % is its own, and is "
      'written again with %%', () async {
    final path = '$home/50%off/Harness.AppImage';
    await launch(path);
    entry().writeAsStringSync(
      '[Desktop Entry]\nType=Application\nExec=$path %u\n'
      'MimeType=x-scheme-handler/harness;\n',
    );
    await launch(path);
    expect(
      entry().readAsStringSync(),
      contains('Exec=$home/50%%off/Harness.AppImage %u\n'),
    );
  }, skip: Platform.isWindows);

  test('Exec= reads back every path it was written with', () {
    for (final path in [
      '/home/p/Harness.AppImage',
      '/home/p q/Harness.AppImage',
      '/home/50%off/Harness.AppImage',
      '/home/50%%off now/Harness.AppImage',
      '/home/a"b/Harness.AppImage',
      r'/home/a\b/Harness.AppImage',
      r'/home/a$b`c/Harness.AppImage',
    ]) {
      expect(
        launcherExecTarget(
          '[Desktop Entry]\nExec=${quoteLauncherExec(path)} %u\n',
        ),
        path,
        reason: path,
      );
    }
  });

  test('an entry for a copy still on disk is not taken over', () async {
    await launch('$home/.local/opt/Harness.AppImage');
    await launch('$home/Downloads/Harness-linux-x64.AppImage');
    expect(
      entry().readAsStringSync(),
      contains('Exec=$home/.local/opt/Harness.AppImage %u\n'),
    );
  }, skip: posixHome);

  test('an existing launcher for this copy gains the fork protocol', () async {
    final path = '$home/Applications/Harness.AppImage';
    await launch(path);
    entry().writeAsStringSync(
      '[Desktop Entry]\nType=Application\nExec=$path\n',
    );
    await launch(path);
    expect(entry().readAsStringSync(), contains('Exec=$path %u\n'));
    expect(
      entry().readAsStringSync(),
      contains('MimeType=x-scheme-handler/harness;'),
    );
  }, skip: posixHome);

  // Read as the Device app reads its entry: the byte as U+FFFD, the rule
  // applied, and nothing thrown.
  test(
    'an entry with a byte that is not UTF-8 is read, and written again',
    () async {
      final path = '$home/Applications/Harness.AppImage';
      await launch(path);
      entry().writeAsBytesSync([
        ...utf8.encode('[Desktop Entry]\nType=Application\nExec=$path\n'),
        ...'X-Odd='.codeUnits,
        0xff,
        10,
      ]);

      await launch(path);

      expect(entry().readAsStringSync(), contains('Exec=$path %u\n'));
    },
    skip: posixHome,
  );

  // Each a new file renamed over the old one, as the Device app's entry is:
  // a dock reading the old one keeps it whole. Windows skips: it renames over
  // no open file.
  test('the entry and its icon are written whole', () async {
    final path = '$home/Applications/Harness.AppImage';
    await launch(path);
    final icon = File('$home/.local/share/icons/harness.png');
    // An earlier Desktop's entry, so this launch writes both again.
    final older = '[Desktop Entry]\nType=Application\nExec=$path\n';
    entry().writeAsStringSync(older);
    final entryReader = entry().openSync();
    final iconReader = icon.openSync();
    addTearDown(entryReader.closeSync);
    addTearDown(iconReader.closeSync);
    File('$bundle/harness.png').writeAsBytesSync([4, 5]);

    await launch(path);

    expect(utf8.decode(entryReader.readSync(4096)), older);
    expect(iconReader.readSync(16), [1, 2, 3]);
    expect(icon.readAsBytesSync(), [4, 5]);
    expect(
      Directory('$home/.local/share/applications')
          .listSync()
          .map((file) => file.uri.pathSegments.last),
      ['harness.desktop'],
    );
  }, skip: Platform.isWindows);

  // An update keeps the AppImage's path, MimeType= and Exec=: the entry an
  // earlier Desktop wrote, named Harness, and its old icon are replaced by this
  // build's (#5407).
  test('an earlier version\'s entry for this copy is renamed Tim, its icon '
      'replaced', () async {
    final path = '$home/Applications/Harness.AppImage';
    await launch(path);
    final icon = File('$home/.local/share/icons/harness.png');
    entry().writeAsStringSync(
      entry().readAsStringSync().replaceFirst('Name=Tim\n', 'Name=Harness\n'),
    );
    icon.writeAsBytesSync([9, 9]);

    await launch(path);

    expect(entry().readAsStringSync(), contains('\nName=Tim\n'));
    expect(entry().readAsStringSync(), isNot(contains('Name=Harness')));
    expect(icon.readAsBytesSync(), [1, 2, 3]);
  }, skip: posixHome);

  test('an earlier version\'s icon alone is replaced', () async {
    final path = '$home/Applications/Harness.AppImage';
    await launch(path);
    final icon = File('$home/.local/share/icons/harness.png');
    icon.writeAsBytesSync([9, 9]);

    await launch(path);

    expect(icon.readAsBytesSync(), [1, 2, 3]);
  }, skip: posixHome);

  test('an up-to-date entry and icon are not written again', () async {
    final path = '$home/Applications/Harness.AppImage';
    await launch(path);
    final icon = File('$home/.local/share/icons/harness.png');
    final when = DateTime(2020);
    entry().setLastModifiedSync(when);
    icon.setLastModifiedSync(when);
    final log = _RecordedLog();
    final previous = appLog;
    appLog = log;
    addTearDown(() => appLog = previous);

    await launch(path);

    expect(entry().lastModifiedSync(), when);
    expect(icon.lastModifiedSync(), when);
    expect(log.messages, isEmpty);
  }, skip: posixHome);

  // The CLI reads the installed version here, without starting Tim (#6375).
  test('a new entry says which version it starts', () async {
    await launch('$home/Applications/Tim.AppImage', version: '1.5.3');

    expect(
      entry().readAsLinesSync().where((line) => line.startsWith('X-Harness-')),
      ['X-Harness-Version=1.5.3'],
    );
  }, skip: posixHome);

  test('an update at the same path writes its version', () async {
    final path = '$home/Applications/Tim.AppImage';
    await launch(path, version: '1.5.3');
    final before = entry().readAsStringSync();

    await launch(path, version: '1.5.4');

    expect(entry().readAsStringSync(), before.replaceFirst('1.5.3', '1.5.4'));
    expect(before, contains('\nX-Harness-Version=1.5.3\n'));
  }, skip: posixHome);

  test("this copy's entry without a version gains it", () async {
    // An older Tim's entry, or the website installer's.
    final path = '$home/Applications/Tim.AppImage';
    await launch(path);
    expect(entry().readAsStringSync(), isNot(contains('X-Harness-Version')));

    await launch(path, version: '1.5.3');

    expect(entry().readAsStringSync(), contains('\nX-Harness-Version=1.5.3\n'));
  }, skip: posixHome);

  test(
    'an entry that already says this version is not written again',
    () async {
      final path = '$home/Applications/Tim.AppImage';
      await launch(path, version: '1.5.3');
      final when = DateTime(2020);
      entry().setLastModifiedSync(when);

      await launch(path, version: '1.5.3');

      expect(entry().lastModifiedSync(), when);
      expect(
        entry().readAsStringSync(),
        contains('\nX-Harness-Version=1.5.3\n'),
      );
    },
    skip: posixHome,
  );

  test('a build with no version of its own claims none', () async {
    final path = '$home/Applications/Tim.AppImage';
    await launch(path, version: '1.5.3');

    // The same path, now a development build: the old version would be false.
    await launch(path);
    expect(entry().readAsStringSync(), isNot(contains('X-Harness-Version')));

    await launch(path, version: '');
    expect(entry().readAsStringSync(), isNot(contains('X-Harness-Version')));
  }, skip: posixHome);

  test("another copy's entry keeps its version", () async {
    await launch('$home/.local/opt/Tim.AppImage', version: '1.5.3');
    final before = entry().readAsStringSync();

    await launch('$home/Downloads/Tim-linux-x64.AppImage', version: '1.5.4');

    expect(entry().readAsStringSync(), before);
    expect(before, contains('\nX-Harness-Version=1.5.3\n'));
  }, skip: posixHome);

  test('an entry whose AppImage is gone follows the one running', () async {
    await launch('$home/My Apps/Harness.AppImage');
    File('$home/My Apps/Harness.AppImage').deleteSync();
    await launch('$home/Downloads/Harness-linux-x64.AppImage');
    expect(
      entry().readAsStringSync(),
      contains('Exec=$home/Downloads/Harness-linux-x64.AppImage %u\n'),
    );
  }, skip: posixHome);

  test('an AppImage no longer where it started is never written in', () async {
    // The install move renamed it (install_move.dart): the entry is the
    // renamed copy's to write, when it starts.
    final moved = '$home/.local/opt/Harness.AppImage';
    await launch(moved);
    File(moved).renameSync('$home/.local/opt/Tim.AppImage');
    final before = entry().readAsStringSync();
    await registerAppImageLauncher(
      environment: {'APPIMAGE': moved, 'HOME': home},
      executable: '$bundle/harness',
    );
    expect(entry().readAsStringSync(), before);
    entry().deleteSync();
    await registerAppImageLauncher(
      environment: {'APPIMAGE': moved, 'HOME': home},
      executable: '$bundle/harness',
    );
    expect(entry().existsSync(), isFalse);
  }, skip: posixHome);

  test('not started from an AppImage, nothing is written', () async {
    await registerAppImageLauncher(
      environment: {'HOME': home},
      executable: '$bundle/harness',
    );
    expect(entry().existsSync(), isFalse);
  });
}
