// Settings ▸ About ▸ Export logs (#6301): the zip reaches the phone's share sheet once, and is gone after it.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/logging/log_export.dart';
import 'package:harness_mobile/logging/log_file.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/settings_row.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:share_plus/share_plus.dart';

import 'edge_fixture.dart';

/// The real export, which also says when it is over: the clear after its write has ended.
class _Export extends PhoneLogExport {
  _Export({super.logs, super.temporary, super.clock, super.share});

  int writes = 0;

  /// The zip each write made, as it was on disk.
  final made = <File>[];

  /// Thrown once the zip is on disk, as by a disk that filled up in the middle of it.
  Object? failure;

  Completer<void> _over = Completer();
  Future<void> get over => _over.future;
  bool _written = false;

  @override
  Future<File?> write() async {
    writes++;
    _over = Completer();
    _written = false;
    try {
      final zip = await super.write();
      if (zip != null && zip.existsSync()) made.add(zip);
      if (failure case final failure?) throw failure;
      return zip;
    } finally {
      _written = true;
    }
  }

  @override
  Future<void> clear({bool pluginCopy = false}) async {
    await super.clear(pluginCopy: pluginCopy);
    if (_written && !_over.isCompleted) _over.complete();
  }
}

void main() {
  late Directory dir, logs, temporary;
  late _Export export;
  late List<ShareParams> shared;
  late Completer<void> sheetUp, sheetReturns;
  late bool sheetFails;

  /// Holds the export at its first step until it completes.
  late Completer<void> hold;
  late bool holding;
  final now = DateTime(2026, 12, 27, 10);
  final row = find.widgetWithText(SettingsRow, 'Export logs');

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
    dir = Directory.systemTemp.createTempSync('settings_export_logs_test');
    logs = Directory('${dir.path}/logs')..createSync();
    temporary = Directory('${dir.path}/temporary')..createSync();
    shared = [];
    sheetUp = Completer();
    sheetReturns = Completer();
    sheetFails = false;
    // Made here, in the real clock's zone: one made in a test would only complete with the next pump.
    hold = Completer();
    holding = false;
    // A tap that missed the row would pass for one that did nothing.
    WidgetController.hitTestWarningShouldBeFatal = true;
    addTearDown(() => WidgetController.hitTestWarningShouldBeFatal = false);
    export = _Export(
      logs: logs,
      temporary: () async {
        if (holding) await hold.future;
        return temporary;
      },
      clock: () => now,
      share: (params) async {
        shared.add(params);
        sheetUp.complete();
        await sheetReturns.future;
        // Thrown here: an error does not cross from the test's zone into the tap's.
        if (sheetFails) throw StateError('no sheet');
      },
    );
  });

  tearDown(() {
    appLog = const NoopAppLog();
    dir.deleteSync(recursive: true);
  });

  void plantLog() => File('${logs.path}/app-20261227.log')
      .writeAsStringSync('[2026-12-27 09:00:00] INFO  voice   take started\n');

  NavigatorState navigator(WidgetTester tester) =>
      tester.state<NavigatorState>(find.byType(Navigator).first);

  Future<void> pushSettings(WidgetTester tester, AppNotifier app) async {
    unawaited(
      navigator(tester).push(
        MaterialPageRoute<void>(
          builder: (_) =>
              SettingsPage(notifier: app, large: false, logExport: export),
        ),
      ),
    );
    // Until the page stands still: a tap on a row still moving misses it.
    await frames(tester, count: 8);
  }

  Future<AppNotifier> openSettings(WidgetTester tester) async {
    setPhone(tester, largePhone);
    final app = edgeApp();
    await tester.pumpWidget(phoneApp(const Scaffold(body: Text('focus'))));
    await pushSettings(tester, app);
    return app;
  }

  /// Taps the row with the real clock running, as the files and the isolate behind it need.
  Future<void> tapExport(WidgetTester tester, {int times = 1}) async {
    if (row.evaluate().isEmpty) {
      await tester.scrollUntilVisible(
        row,
        200,
        scrollable: find.byType(Scrollable).last,
      );
    }
    await tester.ensureVisible(row);
    await tester.pump();
    await tester.runAsync(() async {
      for (var i = 0; i < times; i++) {
        await tester.tap(row);
      }
    });
  }

  Future<void> waitFor(WidgetTester tester, Future<void> future) async {
    await tester.runAsync(() => future);
    await frames(tester);
  }

  Future<void> close(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }

  testWidgets('Settings, Export logs, one zip to the share sheet', (
    tester,
  ) async {
    final app = await openSettings(tester);
    appLog =
        FileAppLog(
            DailyLogFile(
              logs,
              'app',
              batch: const Duration(hours: 1),
              clock: () => now,
            ),
            clock: () => now,
          )
          ..debug('ws', '→ agent_create {name: zorblat, cwd: /Users/zorblat}')
          ..info('voice', 'the last line');

    await tapExport(tester);
    await waitFor(tester, sheetUp.future);

    final params = shared.single;
    final zip = File(params.files!.single.path);
    expect(zip.uri.pathSegments.last, 'harness-phone-logs-20261227-1000.zip');
    expect(params.sharePositionOrigin, tester.getRect(row));
    if (Platform.isMacOS || Platform.isLinux) {
      final text = Process.runSync('unzip', ['-p', zip.path]).stdout as String;
      expect(text, contains('the last line'));
      expect(text, isNot(contains('zorblat')));
    }

    sheetReturns.complete();
    await waitFor(tester, export.over);
    expect(temporary.listSync(), isEmpty);
    // A sheet that was dismissed or used says nothing.
    expect(find.byType(SnackBar), findsNothing);
    await close(tester, app);
  });

  testWidgets('two taps, one sheet', (tester) async {
    plantLog();
    final app = await openSettings(tester);

    await tapExport(tester, times: 2);
    await waitFor(tester, sheetUp.future);
    await tapExport(tester);
    // Nor from a second Settings page while the first one's sheet is up.
    await pushSettings(tester, app);
    await tapExport(tester);

    expect(export.writes, 1);
    expect(shared, hasLength(1));
    sheetReturns.complete();
    await waitFor(tester, export.over);
    await close(tester, app);
  });

  testWidgets('no logs, and a tap after it works again', (tester) async {
    final app = await openSettings(tester);

    await tapExport(tester);
    await waitFor(tester, export.over);

    expect(find.text('No logs yet'), findsOneWidget);
    expect(shared, isEmpty);
    expect(temporary.listSync(), isEmpty);

    plantLog();
    await tapExport(tester);
    await waitFor(tester, sheetUp.future);
    expect(shared, hasLength(1));
    sheetReturns.complete();
    await waitFor(tester, export.over);
    await close(tester, app);
  });

  testWidgets('a failure, and a tap after it works again', (tester) async {
    plantLog();
    final app = await openSettings(tester);
    appLog = FileAppLog(
      DailyLogFile(logs, 'said', clock: () => now),
      clock: () => now,
    );
    export.failure = const FileSystemException('full', '/zorblat');

    await tapExport(tester);
    await waitFor(tester, export.over);

    expect(find.text("Couldn't export logs"), findsOneWidget);
    expect(shared, isEmpty);
    expect(export.made, hasLength(1));
    expect(temporary.listSync(), isEmpty);
    final said = File('${logs.path}/said-20261227.log').readAsStringSync();
    expect(said, contains('export failed · FileSystemException'));
    expect(said, isNot(contains('zorblat')));

    export.failure = null;
    await tapExport(tester);
    await waitFor(tester, sheetUp.future);
    expect(shared, hasLength(1));
    sheetReturns.complete();
    await waitFor(tester, export.over);
    await close(tester, app);
  });

  testWidgets('the sheet fails', (tester) async {
    plantLog();
    final app = await openSettings(tester);

    await tapExport(tester);
    await waitFor(tester, sheetUp.future);
    sheetFails = true;
    sheetReturns.complete();
    await waitFor(tester, export.over);

    expect(find.text("Couldn't export logs"), findsOneWidget);
    expect(temporary.listSync(), isEmpty);
    await close(tester, app);
  });

  group('leaving Settings opens no sheet:', () {
    for (final (name, leave) in <(String, void Function(NavigatorState))>[
      ('back', (navigator) => navigator.pop()),
      (
        'another page over it',
        (navigator) => unawaited(
          navigator.push(
            MaterialPageRoute<void>(builder: (_) => const Scaffold()),
          ),
        ),
      ),
    ]) {
      testWidgets(name, (tester) async {
        plantLog();
        final app = await openSettings(tester);
        holding = true;

        await tapExport(tester);
        leave(navigator(tester));
        await frames(tester, count: 6);
        hold.complete();
        await waitFor(tester, export.over);

        expect(export.made, hasLength(1));
        expect(shared, isEmpty);
        expect(temporary.listSync(), isEmpty);
        expect(find.byType(SnackBar), findsNothing);
        await close(tester, app);
      });
    }
  });

  // The list drops a row far out of sight: the export the person asked for still ends in its sheet.
  testWidgets('scrolled out of sight, the sheet still opens', (tester) async {
    plantLog();
    final app = await openSettings(tester);
    holding = true;

    await tapExport(tester);
    await tester.drag(find.byType(Scrollable).last, const Offset(0, 5000));
    await frames(tester);
    expect(row, findsNothing);
    hold.complete();
    await waitFor(tester, sheetUp.future);

    expect(shared, hasLength(1));
    sheetReturns.complete();
    await waitFor(tester, export.over);
    await close(tester, app);
  });
}
