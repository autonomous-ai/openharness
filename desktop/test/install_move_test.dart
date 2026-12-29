/// The install moves from Harness to Tim in place (#5407): Harness.app becomes
/// Tim.app beside it, and a Harness AppImage a Tim one, once the old updater
/// is done with them. Every file system and process step is a fake here.
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/other_copies.dart';
import 'package:harness/core/snapshot_store.dart';
import 'package:harness/update/install_move.dart';
import 'package:path/path.dart' as p;

/// A computer as the move sees it: paths that exist, folders it can write,
/// the bundles' facts, and what the move did to them.
class FakeHost implements MoveHost {
  final paths = <String>{};
  final unwritable = <String>{};
  final bundles = <String, BundleFacts>{};

  /// Paths that go when waited for (the old helper removing its backup).
  final goneOnWait = <String>{};
  final waited = <String>[];

  /// How long ago each path changed; a fresh backup when not given.
  final ages = <String, Duration>{};
  final renamed = <(String, String)>[];
  final trashed = <String>[];
  final helpers = <String>[];
  bool failRename = false;
  bool failTrash = false;

  @override
  bool exists(String path) => paths.contains(path);

  @override
  bool canWriteIn(String folder) => !unwritable.contains(folder);

  @override
  Future<BundleFacts?> bundle(String app) async => bundles[app];

  @override
  Duration? age(String path) =>
      paths.contains(path) ? ages[path] ?? Duration.zero : null;

  @override
  Future<bool> waitGone(String path, Duration limit) async {
    waited.add(path);
    if (goneOnWait.contains(path)) paths.remove(path);
    return !paths.contains(path);
  }

  @override
  void rename(String from, String to) {
    if (failRename) throw const MoveFailed('Operation not permitted');
    renamed.add((from, to));
    paths
      ..remove(from)
      ..add(to);
    final facts = bundles.remove(from);
    if (facts != null) bundles[to] = facts;
  }

  @override
  Future<void> trash(String path) async {
    if (failTrash) throw const MoveFailed('the Trash refused it');
    trashed.add(path);
    paths.remove(path);
  }

  bool failHelper = false;

  @override
  Future<void> startHelper(String script) async {
    if (failHelper) throw const MoveFailed('no temp folder');
    helpers.add(script);
  }

  /// The other copies of ours open now, by bundle, as macOS lists them.
  final open = <String>[];
  late final copies = OtherCopies(
    list: () async => [
      for (final (i, bundle) in open.indexed) OpenCopy(bundle, 500 + i),
    ],
    quit: (_) async {},
  );

  /// The copy open from [app] quits, and macOS says so.
  Future<void> quits(String app) async {
    open.remove(app);
    await copies.refresh();
  }
}

const ours = 'ai.autonomous.harness';

/// A record whose writes are lost, as FileSnapshotStore's are on a full or
/// read-only disk: it swallows the error.
class _Unwritable extends MemorySnapshotStore {
  @override
  Future<void> write(String value) async {}
}

void main() {
  late FakeHost host;
  late MemorySnapshotStore record;
  late List<String> logged;

  InstallMove move() => InstallMove(
    host: host,
    record: record,
    pid: 4242,
    log: logged.add,
    copies: host.copies,
  );

  setUp(() {
    host = FakeHost();
    record = MemorySnapshotStore();
    logged = [];
  });

  group('macOS', () {
    const harness = '/Applications/Harness.app';
    const tim = '/Applications/Tim.app';

    setUp(() {
      host.paths.add(harness);
      host.bundles[harness] = const BundleFacts(ours, '1.5.0+100');
    });

    test('renames Harness.app to Tim.app and opens it from there', () async {
      expect(await move().mac(running: harness, version: '1.5.0'), isTrue);
      expect(host.renamed, [(harness, tim)]);
      expect(host.trashed, isEmpty);
      final helper = host.helpers.single;
      // After this app has quit: LaunchServices learns the new path, the
      // copy there opens, and the old path is forgotten.
      expect(
        helper,
        startsWith(
          'while /bin/kill -0 4242 2>/dev/null; do /bin/sleep 0.2; done\n',
        ),
      );
      expect(helper, contains("lsregister -f '/Applications/Tim.app'"));
      expect(helper, contains("/usr/bin/open -n '/Applications/Tim.app'"));
      expect(helper, contains("lsregister -u '/Applications/Harness.app'"));
      expect(jsonDecode((await record.read())!), {
        'from': harness,
        'version': '1.5.0',
      });
      expect(logged.single, 'moving Harness.app to Tim.app');
    });

    test(
      'its log lines name no folder, which can hold the person\'s name',
      () async {
        const mine = '/Users/Nguyễn Văn A/Applications/Harness.app';
        host.paths.add(mine);
        host.unwritable.add('/Users/Nguyễn Văn A/Applications');
        await move().mac(running: mine, version: '1.5.0');
        expect(logged.single, isNot(contains('Nguyễn')));
      },
    );

    test('rolls the name back when Tim does not start from Tim.app', () async {
      await move().mac(running: harness, version: '1.5.0');
      final helper = host.helpers.single;
      // Not running 3 s after it was opened: the rename undone and the app
      // opened where it was.
      expect(
        helper,
        contains(
          "/bin/sleep 3\n"
          r"if ! /usr/bin/pgrep -f '/Applications/Tim\.app/Contents/MacOS/' >/dev/null; then",
        ),
      );
      expect(
        helper,
        contains(
          "/bin/mv '/Applications/Tim.app' '/Applications/Harness.app' && "
          "/usr/bin/open -n '/Applications/Harness.app'",
        ),
      );
      final rollback = helper.indexOf('/bin/mv');
      expect(helper.indexOf('lsregister -u'), greaterThan(rollback));
    });

    test('waits for the old updater to finish with its backup first', () async {
      host.paths.add('$harness.prev');
      host.goneOnWait.add('$harness.prev');
      expect(await move().mac(running: harness, version: '1.5.0'), isTrue);
      expect(host.waited, ['$harness.prev']);
      expect(host.renamed, [(harness, tim)]);
    });

    test(
      'a backup that stays means no move this time, and no record',
      () async {
        host.paths.add('$harness.prev');
        expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
        expect(host.renamed, isEmpty);
        expect(host.helpers, isEmpty);
        expect(
          await record.read(),
          isNull,
          reason: 'the next start tries again',
        );
        expect(logged.single, contains("the update's backup"));
      },
    );

    test('one attempt per version: a recorded try is not repeated', () async {
      await record.write(jsonEncode({'from': harness, 'version': '1.5.0'}));
      expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
      expect(host.renamed, isEmpty);
      expect(host.helpers, isEmpty);
      expect(logged.single, contains('already tried'));
      // The next version tries again.
      expect(await move().mac(running: harness, version: '1.5.1'), isTrue);
      expect(host.renamed, [(harness, tim)]);
    });

    test('a move already tried does not wait for a backup again', () async {
      await record.write(jsonEncode({'from': harness, 'version': '1.5.0'}));
      host.paths.add('$harness.prev');
      expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
      expect(host.waited, isEmpty);
    });

    test(
      'a helper that cannot start undoes the rename, and the app stays',
      () async {
        host.failHelper = true;
        expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
        expect(host.renamed, [(harness, tim), (tim, harness)]);
        expect(host.paths, contains(harness));
        expect(logged.single, contains('no temp folder'));
        // Handing over to a newer Tim.app beside it, nothing was renamed.
        await record.clear();
        logged.clear();
        host.paths.add(tim);
        host.bundles[tim] = const BundleFacts(ours, '9.0.0+1');
        expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
        expect(host.renamed, hasLength(2));
        expect(logged.single, contains('no temp folder'));
      },
    );

    test('a backup left by an update long ago is not waited for', () async {
      host.paths.add('$harness.prev');
      host.ages['$harness.prev'] = const Duration(days: 3);
      expect(await move().mac(running: harness, version: '1.5.0'), isTrue);
      expect(host.waited, isEmpty);
      expect(host.renamed, [(harness, tim)]);
    });

    test(
      'an attempt it cannot record is not made, so it cannot loop',
      () async {
        final unwritable = _Unwritable();
        final move = InstallMove(
          host: host,
          record: unwritable,
          pid: 4242,
          log: logged.add,
        );
        expect(await move.mac(running: harness, version: '1.5.0'), isFalse);
        expect(host.renamed, isEmpty);
        expect(host.helpers, isEmpty);
        expect(logged.single, contains('could not record'));
      },
    );

    test('a folder it cannot write is left as it is', () async {
      host.unwritable.add('/Applications');
      expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
      expect(host.renamed, isEmpty);
      expect(host.helpers, isEmpty);
      expect(logged.single, contains('cannot write in its folder'));
    });

    test('a rename that fails keeps the app running where it is', () async {
      host.failRename = true;
      expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
      expect(host.helpers, isEmpty);
      expect(host.paths, contains(harness));
      expect(logged.single, contains('Operation not permitted'));
      expect(jsonDecode((await record.read())!), {
        'from': harness,
        'version': '1.5.0',
      }, reason: 'a failed rename is an attempt too');
    });

    test('another app called Tim.app stops the move', () async {
      host.paths.add(tim);
      host.bundles[tim] = const BundleFacts('com.example.tim', '9.0.0+1');
      expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
      expect(host.renamed, isEmpty);
      expect(host.trashed, isEmpty);
      expect(logged.single, contains('another app'));
      host.bundles.remove(tim);
      await record.clear();
      expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
      expect(logged.last, contains('another app'));
      expect(host.trashed, isEmpty, reason: 'an unreadable bundle is not ours');
    });

    test(
      'an older Tim.app of ours goes to the Trash, then the rename',
      () async {
        host.paths.add(tim);
        host.bundles[tim] = const BundleFacts(ours, '1.4.9+99');
        expect(await move().mac(running: harness, version: '1.5.0'), isTrue);
        expect(host.trashed, [tim]);
        expect(host.renamed, [(harness, tim)]);
      },
    );

    test('a newer or same Tim.app of ours opens instead', () async {
      host.paths.add(tim);
      host.bundles[tim] = const BundleFacts(ours, '1.5.0+100');
      expect(await move().mac(running: harness, version: '1.5.0'), isTrue);
      expect(host.renamed, isEmpty);
      expect(
        host.trashed,
        isEmpty,
        reason: 'Tim trashes this one once it runs',
      );
      final helper = host.helpers.single;
      expect(helper, contains("/usr/bin/open -n '/Applications/Tim.app'"));
      expect(helper, isNot(contains('/bin/mv')));
      expect(helper, contains("/usr/bin/open -n '/Applications/Harness.app'"));
    });

    test('Tim.app trashes an older or same Harness.app beside it', () async {
      host.paths.add(tim);
      host.bundles[tim] = const BundleFacts(ours, '1.5.0+100');
      expect(await move().mac(running: tim, version: '1.5.0'), isFalse);
      expect(host.trashed, [harness]);
      expect(logged.single, 'moved Harness.app beside Tim.app to the Trash');
    });

    test('Tim.app keeps a newer or foreign Harness.app beside it', () async {
      host.paths.add(tim);
      host.bundles[tim] = const BundleFacts(ours, '1.4.0+1');
      expect(await move().mac(running: tim, version: '1.4.0'), isFalse);
      host.bundles[harness] = const BundleFacts('com.example', '1.0.0+1');
      expect(await move().mac(running: tim, version: '1.4.0'), isFalse);
      expect(host.trashed, isEmpty);
      host.failTrash = true;
      host.bundles[harness] = const BundleFacts(ours, '1.0.0+1');
      expect(await move().mac(running: tim, version: '1.4.0'), isFalse);
      expect(logged.last, contains('the Trash refused it'));
    });

    // #5407: Tim opened beside a Harness that was still open trashed it and
    // restarted its daemon; a minute later every agent's terminal had ended.
    group('while Harness.app is open', () {
      setUp(() {
        host.paths.add(tim);
        host.bundles[tim] = const BundleFacts(ours, '1.5.0+100');
        host.open.add(harness);
      });

      test(
        'Tim.app never trashes it; it waits, then trashes it as before',
        () async {
          expect(await move().mac(running: tim, version: '1.5.0'), isFalse);
          expect(host.trashed, isEmpty);
          expect(logged.single, 'Harness.app is open; waiting for it to quit');
          await pumpEventQueue();
          expect(host.trashed, isEmpty);

          await host.quits(harness);
          await pumpEventQueue();
          expect(host.trashed, [harness]);
          expect(logged.last, 'moved Harness.app beside Tim.app to the Trash');
        },
      );

      test('one reopened as the first quit is waited for too', () async {
        expect(await move().mac(running: tim, version: '1.5.0'), isFalse);
        // macOS reports the quit; by the time the move looks, it is back.
        host.open.remove(harness);
        host.copies.update(const []);
        host.open.add(harness);
        await pumpEventQueue();
        expect(host.trashed, isEmpty);
        await host.quits(harness);
        await pumpEventQueue();
        expect(host.trashed, [harness]);
      });

      test(
        'one open elsewhere is waited for too; it stays where it is',
        () async {
          const downloads = '/Users/a/Downloads/Harness.app';
          host.open
            ..clear()
            ..add(downloads);
          expect(await move().mac(running: tim, version: '1.5.0'), isFalse);
          expect(host.trashed, isEmpty);
          await host.quits(downloads);
          await pumpEventQueue();
          expect(host.trashed, [harness], reason: 'only the one beside Tim');
        },
      );

      test('another Tim open is not waited for', () async {
        host.open
          ..clear()
          ..add('/Volumes/Tim/Tim.app');
        expect(await move().mac(running: tim, version: '1.5.0'), isFalse);
        expect(host.trashed, [harness]);
      });
    });

    test(
      'Harness.app does not move while another copy of ours is open',
      () async {
        host.paths.add(tim);
        host.bundles[tim] = const BundleFacts(ours, '1.4.9+99');
        host.open.add(tim);
        expect(await move().mac(running: harness, version: '1.5.0'), isFalse);
        expect(host.trashed, isEmpty);
        expect(host.renamed, isEmpty);
        expect(host.helpers, isEmpty);
        expect(logged.single, 'another copy is open; staying');
        expect(await record.read(), isNull, reason: 'tried again next start');
      },
    );

    test(
      'nothing else is moved: a renamed copy or a Tim without a Harness',
      () async {
        host.paths.add('/Users/a/Applications/Harness 2.app');
        expect(
          await move().mac(
            running: '/Users/a/Applications/Harness 2.app',
            version: '1.5.0',
          ),
          isFalse,
        );
        host.paths.remove(harness);
        host.paths.add(tim);
        expect(await move().mac(running: tim, version: '1.5.0'), isFalse);
        expect(host.renamed, isEmpty);
        expect(host.trashed, isEmpty);
        expect(host.helpers, isEmpty);
        expect(logged, isEmpty);
      },
    );

    test('a path with quotes and regex characters stays data', () async {
      const odd = "/Users/o'brien (1)/Apps+/Harness.app";
      host.paths.add(odd);
      host.bundles[odd] = const BundleFacts(ours, '1.5.0+100');
      expect(await move().mac(running: odd, version: '1.5.0'), isTrue);
      final helper = host.helpers.single;
      expect(
        helper,
        contains(r"/usr/bin/open -n '/Users/o'\''brien (1)/Apps+/Tim.app'"),
      );
      expect(
        helper,
        contains(
          r"/usr/bin/pgrep -f '/Users/o'\''brien \(1\)/Apps\+/Tim\.app/Contents/MacOS/'",
        ),
      );
    });
  });

  group('Linux', () {
    const harness = '/home/a/.local/opt/Harness.AppImage';
    const tim = '/home/a/.local/opt/Tim.AppImage';

    setUp(() => host.paths.add(harness));

    test(
      'renames a Harness AppImage to Tim in its folder and starts it',
      () async {
        expect(await move().linux(appImage: harness, version: '1.5.0'), isTrue);
        expect(host.renamed, [(harness, tim)]);
        final helper = host.helpers.single;
        expect(helper, contains("nohup '$tim' >/dev/null 2>&1 &"));
        expect(
          helper,
          contains(r"pgrep -f '/home/a/\.local/opt/Tim\.AppImage'"),
        );
        expect(
          helper,
          contains(
            "mv '$tim' '$harness' && nohup '$harness' >/dev/null 2>&1 &",
          ),
        );
      },
    );

    test('a helper that cannot start undoes the rename', () async {
      host.failHelper = true;
      expect(await move().linux(appImage: harness, version: '1.5.0'), isFalse);
      expect(host.renamed, [(harness, tim), (tim, harness)]);
      expect(host.paths, contains(harness));
    });

    test('the download name keeps its architecture', () async {
      const download = '/home/a/Downloads/Harness-linux-x64.AppImage';
      host.paths.add(download);
      expect(await move().linux(appImage: download, version: '1.5.0'), isTrue);
      expect(host.renamed, [
        (download, '/home/a/Downloads/Tim-linux-x64.AppImage'),
      ]);
    });

    test('waits for the backup, keeps a Tim already there, and writes nowhere it cannot', () async {
      host.paths.add('$harness.prev');
      expect(await move().linux(appImage: harness, version: '1.5.0'), isFalse);
      expect(host.waited, ['$harness.prev']);
      host.paths.remove('$harness.prev');
      host.paths.add(tim);
      expect(await move().linux(appImage: harness, version: '1.5.0'), isFalse);
      expect(logged.last, contains('already there'));
      host.paths.remove(tim);
      host.unwritable.add('/home/a/.local/opt');
      await record.clear();
      expect(await move().linux(appImage: harness, version: '1.5.0'), isFalse);
      expect(logged.last, contains('cannot write'));
      expect(host.renamed, isEmpty);
      expect(host.helpers, isEmpty);
    });

    test('an AppImage not named Harness is left alone', () async {
      for (final name in [
        '/home/a/Tim.AppImage',
        '/home/a/MyHarness.AppImage',
        '/home/a/Harness.AppImage.bak',
      ]) {
        host.paths.add(name);
        expect(await move().linux(appImage: name, version: '1.5.0'), isFalse);
      }
      expect(host.renamed, isEmpty);
      expect(logged, isEmpty);
    });
  });

  group('Windows hand-over', () {
    test('records one attempt per version and install', () async {
      final moves = MoveRecord(record);
      expect(await moves.tried(r'C:\P\Harness', '1.5.0'), isFalse);
      expect(await moves.remember(r'C:\P\Harness', '1.5.0'), isTrue);
      expect(await moves.tried(r'C:\P\Harness', '1.5.0'), isTrue);
      expect(
        await MoveRecord(_Unwritable()).remember(r'C:\P\Harness', '1.5.0'),
        isFalse,
      );
      expect(await moves.tried(r'C:\P\Harness', '1.5.1'), isFalse);
      expect(await moves.tried(r'C:\Q\Harness', '1.5.0'), isFalse);
      await record.write('not json');
      expect(await moves.tried(r'C:\P\Harness', '1.5.0'), isFalse);
    });
  });

  group('this computer', () {
    late Directory dir;
    setUp(() => dir = Directory.systemTemp.createTempSync('install-move-'));
    tearDown(() => dir.deleteSync(recursive: true));

    group('the Linux helper, as sh and pgrep run it', () {
      /// An executable sh script standing in for an AppImage.
      void appImage(String path, String body) {
        File(path).writeAsStringSync('#!/bin/sh\n$body\n');
        Process.runSync('/bin/chmod', ['+x', path]);
      }

      /// A process id that is already gone: the helper's wait for this app
      /// is over at once.
      Future<int> gonePid() async {
        final process = await Process.start('/usr/bin/true', []);
        await process.exitCode;
        return process.pid;
      }

      /// The helper the move starts for [harness], run to its end as the app
      /// runs it, with [path] first on its PATH where set.
      Future<ProcessResult> runHelper(String harness, {String? path}) async {
        final fake = FakeHost()..paths.add(harness);
        await InstallMove(
          host: fake,
          record: MemorySnapshotStore(),
          pid: await gonePid(),
          log: (_) {},
          settleSeconds: 1,
        ).linux(appImage: harness, version: '1.5.0');
        final command = IoMoveHost.helperCommand(fake.helpers.single);
        // Linux's pgrep, unlike macOS's, finds its own ancestors: a helper
        // whose command line named the new copy would always find it running.
        expect(command.join(' '), isNot(contains('Tim.AppImage')));
        return Process.run(
          command.first,
          command.sublist(1),
          environment: path == null
              ? null
              : {'PATH': '$path:${Platform.environment['PATH']}'},
        );
      }

      Future<void> eventually(bool Function() condition) async {
        final deadline = DateTime.now().add(const Duration(seconds: 10));
        while (!condition()) {
          if (DateTime.now().isAfter(deadline)) fail('timed out');
          await Future<void>.delayed(const Duration(milliseconds: 50));
        }
      }

      test(
        'renames back and opens the old name when Tim does not start',
        () async {
          final harness = p.join(dir.path, 'Harness.AppImage');
          final tim = p.join(dir.path, 'Tim.AppImage');
          // The renamed copy ends at once; opened under its old name again, it
          // says so.
          appImage(
            tim,
            r'case "$0" in *Harness.AppImage) touch "$0.reopened";; esac',
          );
          // pgrep finds nothing, and says what it was asked. The real one
          // can still find the copy that "ends at once": a Mac that checks a
          // new program before its first run (over a second on one of ours)
          // holds it past the helper's one-second look.
          final bin = Directory(p.join(dir.path, 'bin'))..createSync();
          final asked = p.join(dir.path, 'pgrep.args');
          appImage(
            p.join(bin.path, 'pgrep'),
            'printf "%s\\n" "\$@" > \'$asked\'\nexit 1',
          );
          final result = await runHelper(harness, path: bin.path);
          expect(result.exitCode, 0, reason: '${result.stderr}');
          // It looked for the renamed copy by its whole path.
          expect(File(asked).readAsLinesSync(), [
            '-f',
            tim.replaceAll('.', r'\.'),
          ]);
          expect(File(tim).existsSync(), isFalse);
          expect(File(harness).existsSync(), isTrue);
          await eventually(() => File('$harness.reopened').existsSync());
        },
      );

      test('keeps Tim\'s name when Tim runs from it', () async {
        final harness = p.join(dir.path, 'Harness.AppImage');
        final tim = p.join(dir.path, 'Tim.AppImage');
        appImage(tim, 'sleep 5');
        addTearDown(() => Process.runSync('pkill', ['-f', tim]));
        final result = await runHelper(harness);
        expect(result.exitCode, 0, reason: '${result.stderr}');
        expect(File(tim).existsSync(), isTrue);
        expect(File(harness).existsSync(), isFalse);
      });
    }, skip: Platform.isWindows ? 'sh and pgrep are macOS and Linux' : null);

    test('waits for a backup to go by the folder\'s events, bounded', () async {
      final real = IoMoveHost();
      final backup = Directory(p.join(dir.path, 'Harness.app.prev'))
        ..createSync();
      expect(
        await real.waitGone(backup.path, const Duration(milliseconds: 50)),
        isFalse,
      );
      final waiting = real.waitGone(backup.path, const Duration(seconds: 20));
      backup.deleteSync();
      expect(await waiting, isTrue);
      expect(await real.waitGone(backup.path, Duration.zero), isTrue);
    });

    test('renames a bundle or a file, and says why one cannot', () {
      final real = IoMoveHost();
      final app = Directory(p.join(dir.path, 'Harness.app'))..createSync();
      real.rename(app.path, p.join(dir.path, 'Tim.app'));
      expect(real.exists(p.join(dir.path, 'Tim.app')), isTrue);
      final image = File(p.join(dir.path, 'Harness.AppImage'))
        ..writeAsStringSync('x');
      real.rename(image.path, p.join(dir.path, 'Tim.AppImage'));
      expect(real.exists(p.join(dir.path, 'Tim.AppImage')), isTrue);
      expect(
        () => real.rename(image.path, p.join(dir.path, 'again')),
        throwsA(isA<MoveFailed>()),
      );
      expect(real.canWriteIn(dir.path), isTrue);
      expect(real.canWriteIn(p.join(dir.path, 'missing')), isFalse);
      expect(dir.listSync().map((e) => p.basename(e.path)).toSet(), {
        'Tim.app',
        'Tim.AppImage',
      });
    });
  });

  test('versions compare by their numbers', () {
    expect(compareBundleVersions('1.10.0+1', '1.9.9+999'), greaterThan(0));
    expect(compareBundleVersions('1.5.0+100', '1.5.0+100'), 0);
    expect(compareBundleVersions('1.5.0+99', '1.5.0+100'), lessThan(0));
    expect(compareBundleVersions('1.5', '1.5.0'), lessThan(0));
  });
}
