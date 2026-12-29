import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/bootstrap/windows_self_install.dart';
import 'package:harness/core/snapshot_store.dart';
import 'package:path/path.dart' as p;

/// A record whose writes are lost, as FileSnapshotStore's are on a full or
/// read-only disk: it swallows the error.
class _Unwritable extends MemorySnapshotStore {
  @override
  Future<void> write(String value) async {}
}

void main() {
  late Directory dir;
  late String zip;
  late String install;
  late String legacy;
  late List<(String, List<String>)> started;
  late List<String> cleaned;
  late SnapshotStore moves;

  String layout(String root, String version, {String launcher = 'Tim.exe'}) {
    final folder = Directory(p.join(root, 'app', version))
      ..createSync(recursive: true);
    final exe = p.join(folder.path, 'harness-desktop.exe');
    File(exe).writeAsStringSync('');
    File(p.join(root, launcher)).writeAsStringSync('');
    File(p.join(root, 'current')).writeAsStringSync('$version\r\n');
    return exe;
  }

  setUp(() {
    dir = Directory.systemTemp.createTempSync('self-install-');
    final profile = p.join(dir.path, "Nguyễn Văn A' & 100% !x");
    zip = p.join(profile, 'Downloads', 'harness-desktop-1.2.3-windows-x64');
    install = p.join(profile, 'Programs', 'Tim');
    legacy = p.join(profile, 'Programs', 'Harness');
    started = [];
    cleaned = [];
    moves = MemorySnapshotStore();
  });

  tearDown(() => dir.deleteSync(recursive: true));

  WindowsSelfInstall subject(
    String exe, {
    bool isWindows = true,
    bool releaseMode = true,
    Object? failStart,
    Future<void> Function(String)? cleanUp,
  }) => WindowsSelfInstall(
    isWindows: isWindows,
    releaseMode: releaseMode,
    executablePath: exe,
    installRoot: install,
    pid: 4242,
    start: (command, args) async {
      if (failStart != null) throw failStart;
      started.add((command, args));
    },
    cleanUp: cleanUp ?? (root) async => cleaned.add(root),
    moves: moves,
  );

  test('zip copy starts its launcher with the exact install argv', () async {
    final exe = layout(zip, '1.2.3');
    expect(
      await subject(exe).ensureInstalled(),
      SelfInstallOutcome.relaunching,
    );
    expect(started.single.$1, p.join(zip, 'Tim.exe'));
    expect(started.single.$2, ['--install', '--wait-pid', '4242']);
    expect(cleaned, isEmpty);
  });

  test('a zip from before the app was Tim starts its Harness.exe', () async {
    final exe = layout(zip, '1.2.3', launcher: 'Harness.exe');
    expect(
      await subject(exe).ensureInstalled(),
      SelfInstallOutcome.relaunching,
    );
    expect(started.single.$1, p.join(zip, 'Harness.exe'));
  });

  test('the install goes to Programs\\Tim, beside the legacy Harness', () {
    final installer = WindowsSelfInstall(
      isWindows: true,
      environment: {'HARNESS_DESKTOP_INSTALL_ROOT': install},
    );
    expect(installer.legacyRoot(), legacy);
    final other = WindowsSelfInstall(
      isWindows: true,
      environment: {'HARNESS_DESKTOP_INSTALL_ROOT': legacy},
    );
    expect(other.legacyRoot(), isNull);
  });

  test('a legacy install hands itself over once per version', () async {
    final exe = layout(legacy, '1.2.3', launcher: 'Harness.exe');
    expect(
      await subject(exe).ensureInstalled(),
      SelfInstallOutcome.relaunching,
    );
    expect(started.single.$1, p.join(legacy, 'Harness.exe'));
    expect(started.single.$2, ['--install', '--wait-pid', '4242']);
    expect(cleaned, isEmpty);
    // The move failed and the launcher opened it here again: it stays, and
    // its own update cleanup goes on.
    expect(
      await subject(exe).ensureInstalled(),
      SelfInstallOutcome.alreadyInstalled,
    );
    expect(started, hasLength(1));
    expect(cleaned, [legacy]);
    // The next version tries again.
    final next = layout(legacy, '1.2.4', launcher: 'Harness.exe');
    expect(
      await subject(next).ensureInstalled(),
      SelfInstallOutcome.relaunching,
    );
    expect(started, hasLength(2));
  });

  test('a hand-over that fails leaves the legacy install as it was', () async {
    final exe = layout(legacy, '1.2.3', launcher: 'Harness.exe');
    final result = await subject(
      exe,
      failStart: const ProcessException('Harness.exe', [], 'denied', 5),
    ).ensureInstalled();
    // Not a failure that turns updates off for the run: it is an install, as
    // it was before.
    expect(result, SelfInstallOutcome.alreadyInstalled);
    expect(cleaned, [legacy]);
  });

  test('a hand-over it cannot record is not made, so it cannot loop', () async {
    moves = _Unwritable();
    final exe = layout(legacy, '1.2.3', launcher: 'Harness.exe');
    expect(
      await subject(exe).ensureInstalled(),
      SelfInstallOutcome.alreadyInstalled,
    );
    expect(started, isEmpty);
    expect(cleaned, [legacy]);
  });

  group('once Tim has drawn a window from its new folder', () {
    String started_(String root, String version) {
      final marker = File(p.join(root, 'app', version, '.started'))
        ..writeAsStringSync('');
      return marker.path;
    }

    test(
      'its launcher finishes the move while the legacy install is there',
      () async {
        final exe = layout(install, '1.2.3');
        layout(legacy, '1.2.2', launcher: 'Harness.exe');
        started_(install, '1.2.3');
        expect(await subject(exe).finishMove(), isTrue);
        expect(started.single.$1, p.join(install, 'Tim.exe'));
        expect(started.single.$2, ['--finish-move']);
      },
    );

    test(
      'a legacy folder whose removal began is finished with, whatever is left',
      () async {
        final exe = layout(install, '1.2.3');
        started_(install, '1.2.3');
        // The removal stopped at a file still open: Harness.exe went.
        Directory(p.join(legacy, 'app', '1.2.2')).createSync(recursive: true);
        File(p.join(install, 'legacy-removal')).writeAsStringSync('');
        expect(await subject(exe).finishMove(), isTrue);
        expect(started.single.$2, ['--finish-move']);
      },
    );

    test('nothing to finish before its first window, without a legacy install, '
        'or away from the Tim install', () async {
      final exe = layout(install, '1.2.3');
      layout(legacy, '1.2.2', launcher: 'Harness.exe');
      expect(await subject(exe).finishMove(), isFalse, reason: 'no window yet');
      started_(install, '1.2.3');
      final fromLegacy = layout(legacy, '1.2.2', launcher: 'Harness.exe');
      started_(legacy, '1.2.2');
      expect(await subject(fromLegacy).finishMove(), isFalse);
      File(p.join(legacy, 'Harness.exe')).deleteSync();
      expect(await subject(exe).finishMove(), isFalse, reason: 'none beside');
      expect(await subject(exe, releaseMode: false).finishMove(), isFalse);
      expect(started, isEmpty);
    });
  });

  test('installed copy schedules cleanup without waiting for it', () async {
    final exe = layout(install, '1.2.3');
    final pending = Completer<void>();
    final installer = subject(
      exe,
      cleanUp: (root) {
        cleaned.add(root);
        return pending.future;
      },
    );
    expect(
      await installer.ensureInstalled(),
      SelfInstallOutcome.alreadyInstalled,
    );
    expect(cleaned, [install]);
    expect(started, isEmpty);
    pending.complete();
    await installer.lastCleanUp;
  });

  test('installed copy with a missing launcher reports failure', () async {
    final exe = layout(install, '1.2.3');
    File(p.join(install, 'Tim.exe')).deleteSync();

    final result = await subject(exe).ensureInstalled();

    expect(result, isA<SelfInstallFailed>());
    expect((result as SelfInstallFailed).message, contains('has no Tim.exe'));
    expect(started, isEmpty);
    expect(cleaned, isEmpty);
  });

  test('cleanup failure is contained after installed startup', () async {
    final installer = subject(
      layout(install, '1.2.3'),
      cleanUp: (_) async => throw const FileSystemException('held'),
    );
    expect(
      await installer.ensureInstalled(),
      SelfInstallOutcome.alreadyInstalled,
    );
    await installer.lastCleanUp;
  });

  test('installed path comparison handles case, separator and alias', () async {
    final exe = layout(install, '1.2.3');
    final upper = WindowsSelfInstall(
      isWindows: true,
      releaseMode: true,
      executablePath: exe,
      installRoot: '${install.toUpperCase()}${Platform.pathSeparator}',
      start: (command, args) async => started.add((command, args)),
      cleanUp: (_) async {},
    );
    expect(await upper.ensureInstalled(), SelfInstallOutcome.alreadyInstalled);
    if (!Platform.isWindows) {
      final alias = p.join(dir.path, 'install-alias');
      Link(alias).createSync(install);
      expect(sameFolder(alias, install), isTrue);
    }
    expect(sameFolder('$install-other', install), isFalse);
    expect(started, isEmpty);
  });

  test('Windows extended path prefix compares like the launcher', () {
    expect(
      sameFolder(
        r'\\?\C:\Users\A\Programs\Harness\',
        r'c:\users\a\programs\harness',
      ),
      isTrue,
    );
    expect(
      sameFolder(
        r'\\?\C:\Users\A\Programs\Harness2',
        r'C:\Users\A\Programs\Harness',
      ),
      isFalse,
    );
  });

  test('other hosts, development and non-layout builds do nothing', () async {
    final exe = layout(zip, '1.2.3');
    expect(
      await subject(exe, isWindows: false).ensureInstalled(),
      SelfInstallOutcome.alreadyInstalled,
    );
    expect(
      await subject(exe, releaseMode: false).ensureInstalled(),
      SelfInstallOutcome.alreadyInstalled,
    );
    final built = p.join(
      dir.path,
      'build',
      'windows',
      'runner',
      'Release',
      'harness-desktop.exe',
    );
    expect(
      await subject(built).ensureInstalled(),
      SelfInstallOutcome.alreadyInstalled,
    );
    expect(started, isEmpty);
    expect(cleaned, isEmpty);
  });

  test('missing launcher and refused spawn report a usable fallback', () async {
    final exe = layout(zip, '1.2.3');
    File(p.join(zip, 'Tim.exe')).deleteSync();
    final missing = await subject(exe).ensureInstalled();
    expect((missing as SelfInstallFailed).message, contains('has no Tim.exe'));
    layout(zip, '1.2.3');
    final refused = await subject(
      exe,
      failStart: const ProcessException(
        'Harness.exe',
        [],
        'Access is denied',
        5,
      ),
    ).ensureInstalled();
    expect(
      (refused as SelfInstallFailed).message,
      contains('could not start its installer'),
    );
    expect(started, isEmpty);
  });

  test('malformed packaged pointer reports failure without spawning', () async {
    final exe = layout(zip, '1.2.3');
    File(p.join(zip, 'current')).deleteSync();
    final missing = await subject(exe).ensureInstalled();
    expect(missing, isA<SelfInstallFailed>());
    expect((missing as SelfInstallFailed).message, contains('current'));
    Directory(p.join(zip, 'current')).createSync();
    final unreadable = await subject(exe).ensureInstalled();
    expect(unreadable, isA<SelfInstallFailed>());
    expect(started, isEmpty);
  });

  test(
    'known-folder failure from an injected Windows host falls through',
    () async {
      final installer = WindowsSelfInstall(
        isWindows: true,
        releaseMode: true,
        executablePath: layout(zip, '1.2.3'),
        environment: const {},
        start: (command, args) async => started.add((command, args)),
      );
      // This host is macOS; production's known-folder lookup is Windows only.
      if (!Platform.isWindows) {
        expect(await installer.ensureInstalled(), isA<SelfInstallFailed>());
        expect(started, isEmpty);
      }
    },
  );

  test('install root override matches the launcher setting', () {
    final installer = WindowsSelfInstall(
      isWindows: true,
      environment: {'HARNESS_DESKTOP_INSTALL_ROOT': install},
    );
    expect(installer.installRoot(), install);
  });
}
