// What happens to the account's devices is said on their two pages, Machines and Device history, and
// nowhere else: no band over the window, no system notice. The whole window over a canned daemon,
// clicked through as a person does, and opened again as after a restart.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/core/models.dart';
import 'package:harness/notify/system_notifications.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/machine_devices.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/widgets/desktop_chrome.dart';

import 'support/memory_key_value_store.dart';
import 'support/resource_picker.dart';
import 'support/workspace_tools.dart';

const _here = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

/// This computer's daemon: its list and history, and what it does with what the app writes back.
class _Daemon extends ApiClient {
  _Daemon() : super(config: AppConfig.dev, session: AuthSession());

  final members = <Map<String, Object?>>[];
  final pending = <String>[];
  final departed = <Map<String, Object?>>[];

  /// Whether the daemon answers, and whether this computer's own key is on the account.
  bool answers = true, registered = true;
  final rows = <Map<String, Object?>>[];
  Map<String, Object?>? conflict;
  Map<String, Object?>? frozen;

  /// A daemon from before the History.
  bool noHistory = false;

  /// Whether it can read the History in time.
  bool historyAnswers = true;

  /// Marking a device seen waits for this.
  Completer<void>? saving;

  /// Marking a device seen fails.
  bool readOnly = false;
  int _seq = 0;

  /// What a removal answers instead of being done.
  String? removal;

  void add(
    String pub, {
    bool isNew = true,
    String kind = 'viewer',
    String machineId = '',
    int at = 1000,
  }) {
    members.add({
      'pub': pub,
      'label': pub,
      'kind': kind,
      'machineId': machineId,
      'addedAt': at,
      'fingerprint': 'FP·$pub',
      'self': false,
      'suspended': false,
    });
    if (isNew) pending.add(pub);
    _row('added', pub, at: at);
  }

  void take(
    String pub, {
    String? by,
    int at = 2000,
    Map<String, Object?>? toldBy,
  }) {
    members.removeWhere((m) => m['pub'] == pub);
    if (pending.remove(pub)) {
      departed.add({
        'pub': pub,
        'label': pub,
        'kind': 'viewer',
        'machineId': '',
        'fingerprint': 'FP·$pub',
        'addedAt': 1000,
        'removedAt': at,
        'removedBy': by ?? pub,
        'removedByLabel': by ?? pub,
        'selfRemoved': by == null,
      });
    }
    _row(
      by == null ? 'signedOut' : 'removed',
      pub,
      by: by,
      at: at,
      toldBy: toldBy,
    );
  }

  void _row(
    String op,
    String pub, {
    String? by,
    required int at,
    Map<String, Object?>? toldBy,
  }) => rows.insert(0, {
    'seq': ++_seq,
    'op': op,
    'pub': pub,
    'kind': 'viewer',
    'machineId': '',
    'label': pub,
    'fingerprint': 'FP·$pub',
    'at': at,
    if (by != null) 'by': {'pub': by, 'label': by, 'fingerprint': 'FP·$by'},
    'toldBy': ?toldBy,
  });

  @override
  Future<Map<String, dynamic>?> daemonDevices() async => !answers
      ? null
      : {
          'members': [
            if (registered)
              {
                'pub': 'me',
                'label': 'Studio Mac',
                'kind': 'machine',
                'machineId': _here,
                'addedAt': 1,
                'fingerprint': 'FP·me',
                'self': true,
              },
            for (final m in members)
              {...m, if (!noHistory) 'pending': pending.contains(m['pub'])},
          ],
          if (!noHistory) 'pending': [...pending],
          'head': {'seq': _seq, 'hash': 'h$_seq'},
          'departed': [...departed],
          'conflict': conflict,
          'frozen': frozen,
          'baselineSeen': true,
          'joinedSeq': 0,
        };

  @override
  Future<Map<String, dynamic>?> daemonDeviceHistory() async => !historyAnswers
      ? throw StateError('TIMEOUT')
      : noHistory
      ? null
      : {
          'complete': true,
          'rows': [
            for (final r in rows)
              {
                ...r,
                'thisDevice': false,
                'afterJoin': true,
                'pending':
                    pending.contains(r['pub']) ||
                    departed.any((d) => d['pub'] == r['pub']),
                'active': members.any((m) => m['pub'] == r['pub']),
                'whileFrozen': false,
              },
          ],
        };

  @override
  Future<bool> daemonDismissDevices({
    String? pub,
    List<String>? pubs,
    bool baseline = false,
    bool confirm = false,
  }) async {
    await saving?.future;
    if (readOnly) return false;
    final seen = {?pub, ...?pubs};
    pending.removeWhere(seen.contains);
    departed.removeWhere((d) => seen.contains(d['pub']));
    return true;
  }

  @override
  Future<String?> daemonRemoveDevice(String pub) async {
    if (removal case final answer?) return answer;
    take(pub, by: 'me');
    return null;
  }

  @override
  Future<Map<String, dynamic>?> daemonRebaselineDevices({
    required bool confirm,
    Map<String, Object?>? head,
  }) async {
    if (confirm) frozen = null;
    return {
      'head': {'seq': 1, 'hash': 'h'},
      'added': <Object?>[],
      'removed': <Object?>[],
    };
  }
}

class _Posted implements SystemNotifier {
  final titles = <String>[];

  @override
  bool get supported => true;
  @override
  bool get clickOpensAgent => true;
  @override
  String get deniedAdvice => '';
  @override
  Future<NotificationPermission> authorize() async =>
      NotificationPermission.granted;
  @override
  Future<NotificationPermission> show({
    required String id,
    required String title,
    required String body,
    required String machineId,
    required String agentId,
  }) async {
    titles.add(title);
    return NotificationPermission.granted;
  }

  @override
  Future<void> withdraw(String id) async {}
  @override
  set onTap(void Function(String machineId, String agentId)? handler) {}
}

class _App extends AppNotifier {
  _App(LocalKeyValueStore disk, SystemNotifications notices)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        paneLayoutStore: PaneLayoutStore(storage: disk),
        systemNotifications: notices,
      );

  @override
  bool get accountDevicesReadable => true;
}

void main() {
  late _Daemon daemon;
  late MemoryKeyValueStore disk;
  late _Posted posted;

  setUp(() {
    daemon = _Daemon();
    disk = MemoryKeyValueStore();
    posted = _Posted();
  });

  /// The app opened on what its disk and its daemon keep: again, that is a restart.
  Future<AppNotifier> open(WidgetTester tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 900);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(const SizedBox());
    final notices = SystemNotifications(
      store: DesktopNotificationStore(storage: MemoryKeyValueStore())
        ..value = true,
      notifier: posted,
    );
    final app = _App(disk, notices)..api = daemon;
    addTearDown(app.dispose);
    const machine = Machine(
      machineId: _here,
      name: 'Studio Mac',
      authMode: MachineAuthMode.remote,
    );
    app
      ..machines = [machine]
      ..machineStates[_here] = (MachineState(machine)
        ..localOnly = true
        ..nodeOnline = true
        ..needsLink = false
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..connectionStatus = ConnectionStatus.connected)
      ..ownDaemonMachineIdForTest(_here)
      ..currentUser = const CurrentUserProfile(id: 'u', email: 'a@b.c')
      ..signedIn = true
      ..status = AppStatus.authenticated;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWithValue(app)],
        child: HarnessApp(
          authenticatedScreen: (_) =>
              SwarmScreen(notifier: app, nativeTabs: false),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return app;
  }

  Future<void> say(
    WidgetTester tester,
    AppNotifier app,
    String type, [
    Map<String, Object?> payload = const {},
    String from = _here,
  ]) async {
    await app.handleEventForTest(from, {'type': type, 'payload': payload});
    await tester.pumpAndSettle();
  }

  Future<void> join(WidgetTester tester, AppNotifier app, String pub) {
    daemon.add(pub);
    return say(tester, app, 'device_key_added', {
      'pub': pub,
      'label': pub,
      'kind': 'viewer',
      'fingerprint': 'FP·$pub',
    });
  }

  Future<void> remove(
    WidgetTester tester,
    AppNotifier app,
    String pub, {
    String? by,
    bool told = true,
    int at = 2000,
    String from = _here,
    Map<String, Object?>? toldBy,
  }) async {
    final signerPending = by == null || daemon.pending.contains(by);
    if (told) daemon.take(pub, by: by, at: at, toldBy: toldBy);
    await say(tester, app, 'device_key_removed', {
      'pub': pub,
      'label': pub,
      'kind': 'viewer',
      'fingerprint': 'FP·$pub',
      'signer': by ?? pub,
      'signerLabel': by ?? pub,
      'signerFingerprint': 'FP·${by ?? pub}',
      'signerPending': signerPending,
      'selfRemoved': by == null,
      'toldBy': ?toldBy,
      'at': at,
    }, from);
  }

  /// Nothing over the window, and nothing told to the system.
  void expectQuiet() {
    expect(posted.titles, isEmpty);
    for (final text in ['New device', 'your account', 'iPad', 'Pixel']) {
      expect(find.textContaining(text), findsNothing, reason: text);
    }
  }

  Future<void> openMachines(WidgetTester tester) async {
    await openWorkspaceManagement(tester, 'machines');
    await tester.pumpAndSettle();
    expect(resourceScope('@'), findsOneWidget);
  }

  Future<void> openHistory(WidgetTester tester) async {
    await openMachines(tester);
    await tester.tap(find.byKey(const Key('account-devices-history')));
    await tester.pumpAndSettle();
    expect(find.text('Device history'), findsOneWidget);
  }

  bool isNew(WidgetTester tester, String pub) =>
      resourceSearch(tester).rows
          .firstWhere((row) => row.devicePub == pub)
          .detail
          .endsWith('New');

  /// The History's row that says [sentence], and [text] in it.
  Finder inRow(String sentence, String text) => find.descendant(
    of: find
        .ancestor(
          of: find.text(sentence),
          matching: find.byWidgetPredicate((w) => w.key is ValueKey<Object>),
        )
        .first,
    matching: find.text(text),
  );
  List<String> marks(String sentence) => [
    for (final text in const [
      'Removed by a new device',
      'Left before you looked',
      'New',
      'Review',
      'Got it',
    ])
      if (inRow(sentence, text).evaluate().isNotEmpty) text,
  ];

  testWidgets(
    'a new device: New on its row over visits and a restart, until It’s mine',
    (tester) async {
      final first = await open(tester);
      await join(tester, first, 'iPad');
      expectQuiet();
      await openMachines(tester);
      expect(isNew(tester, 'iPad'), isTrue);

      await open(tester);
      expectQuiet();
      await openMachines(tester);
      expect(isNew(tester, 'iPad'), isTrue);
      await selectResource(tester, 'device:iPad');
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(DesktopPill, 'It’s mine'));
      await tester.pumpAndSettle();
      expect(isNew(tester, 'iPad'), isFalse);

      await open(tester);
      await openHistory(tester);
      expect(marks('iPad added'), isEmpty);
    },
  );

  testWidgets(
    'removed by a new device: red in the History over a restart, also once that device is known, until Got it; Review opens that device',
    (tester) async {
      daemon.add('iPad', isNew: false);
      final first = await open(tester);
      await join(tester, first, 'Pixel');
      await remove(tester, first, 'iPad', by: 'Pixel');
      expectQuiet();
      await openHistory(tester);
      const removal = 'iPad removed by Pixel', red = 'Removed by a new device';
      expect(marks(removal), [red, 'Review', 'Got it']);
      await tester.tap(inRow(removal, 'Review'));
      await tester.pumpAndSettle();
      expect(find.text('FP·Pixel'), findsOneWidget);
      await tester.tap(find.byKey(const Key('device-detail-mine')));
      await tester.pumpAndSettle();
      expect(marks(removal), [red, 'Review', 'Got it']);

      final second = await open(tester);
      expectQuiet();
      await openHistory(tester);
      expect(marks(removal), [red, 'Review', 'Got it']);
      await tester.tap(inRow(removal, 'Got it'));
      await tester.pumpAndSettle();
      expect(marks(removal), isEmpty);
      // The daemon says a removal once; nothing puts the flag back.
      await say(tester, second, 'device_keys_changed');
      expect(marks(removal), isEmpty);

      await open(tester);
      await openHistory(tester);
      expect(marks(removal), isEmpty);
    },
  );

  for (final (signer, what, label, flagged, who, opened) in [
    ('Mac', 'a new one', 'Pixel', true, 'Pixel', 'Pixel'),
    ('Tab', 'a new one', 'Pixel', true, 'Pixel', 'Tab'),
    ('Mac', 'one that cannot be read', '', true, 'an unknown device', 'Mac'),
    ('Mac', 'a known one', 'Mac 2', false, 'Mac 2', null),
  ]) {
    testWidgets(
      'removed by ${signer == 'Tab' ? 'a new' : 'a known'} device, told by $what: ${flagged ? 'red over a restart until Got it; Review opens $opened' : 'only a row'}',
      (tester) async {
        for (final pub in ['iPad', 'Mac', 'Mac 2']) {
          daemon.add(pub, isNew: false);
        }
        final app = await open(tester);
        await join(tester, app, 'Pixel');
        await join(tester, app, 'Tab');
        await remove(
          tester,
          app,
          'iPad',
          by: signer,
          toldBy: {
            'pub': label,
            'label': label,
            'fingerprint': label.isEmpty ? '' : 'FP·$label',
            'flagged': flagged,
          },
        );
        expectQuiet();
        await open(tester);
        await openHistory(tester);
        final removal = 'iPad removed by $signer, told by $who';
        if (opened == null) {
          expect(marks(removal), isEmpty);
          return;
        }
        expect(marks(removal), ['Removed by a new device', 'Review', 'Got it']);
        await tester.tap(inRow(removal, 'Review'));
        await tester.pumpAndSettle();
        expect(find.text('FP·$opened'), findsOneWidget);
        await tester.tap(find.byKey(const Key('device-detail-close')));
        await tester.pumpAndSettle();
        await tester.tap(inRow(removal, 'Got it'));
        await tester.pumpAndSettle();
        expect(marks(removal), isEmpty);

        await open(tester);
        await openHistory(tester);
        expect(marks(removal), isEmpty);
      },
    );
  }

  testWidgets('removed by a known device, or signed out: only a row', (
    tester,
  ) async {
    for (final pub in ['iPad', 'Pixel', 'Tab']) {
      daemon.add(pub, isNew: false);
    }
    final app = await open(tester);
    await remove(tester, app, 'iPad', by: 'Pixel');
    await remove(tester, app, 'Tab');
    expectQuiet();
    await openHistory(tester);
    expect(marks('iPad removed by Pixel'), isEmpty);
    expect(marks('Tab signed out'), isEmpty);
  });

  testWidgets(
    'joined and left before anyone looked: flagged over a restart, until Got it',
    (tester) async {
      final first = await open(tester);
      await join(tester, first, 'Pixel');
      await remove(tester, first, 'Pixel');
      expectQuiet();
      await openMachines(tester);

      await open(tester);
      await openHistory(tester);
      const left = 'Left before you looked';
      expect(marks('Pixel signed out'), [left, 'Got it']);
      expect(marks('Pixel added'), [left]);
      await tester.tap(inRow('Pixel signed out', 'Got it'));
      await tester.pumpAndSettle();
      expect(marks('Pixel signed out'), isEmpty);
      expect(marks('Pixel added'), isEmpty);

      await open(tester);
      await openHistory(tester);
      expect(marks('Pixel signed out'), isEmpty);
    },
  );

  testWidgets(
    'a removal not confirmed yet: said on its row until the list settles it',
    (tester) async {
      daemon
        ..add('iPad', isNew: false)
        ..add('Pixel', isNew: false);
      final app = await open(tester);
      await openMachines(tester);
      bool asked(String pub) =>
          resourceSearch(tester).rows
              .firstWhere((row) => row.devicePub == pub)
              .detail ==
          'App · Removal not confirmed yet';
      Future<void> press() async {
        await selectResource(tester, 'device:iPad');
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(DesktopPill, 'Remove'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('account-device-confirm')));
        await tester.pumpAndSettle();
      }

      final said = find.text('Asked to remove iPad. Not confirmed yet.');
      daemon.removal = 'UNCONFIRMED';
      await press();
      // Under the list, and in the row's own preview.
      expect(said, findsWidgets);
      expect(find.textContaining('Try again'), findsNothing);
      expect(asked('iPad'), isTrue);
      expect(asked('Pixel'), isFalse);

      // Another change of the list, and the iPad still on it: that removal can't be taken any more.
      await join(tester, app, 'Tab');
      expect(asked('iPad'), isFalse);
      expect(said, findsNothing);

      // Taken after all, though its answer was lost: the list says so, and nothing is left to ask.
      await press();
      expect(asked('iPad'), isTrue);
      await remove(tester, app, 'iPad', by: 'me');
      expect(
        resourceSearch(tester).rows.any((row) => row.devicePub == 'iPad'),
        isFalse,
      );
      expect(said, findsNothing);
    },
  );

  testWidgets(
    'a removal nobody answered holds from the next list read, until another change or a sign-out',
    (tester) async {
      daemon.add('iPad', isNew: false);
      final app = await open(tester);
      final before = (await app.loadDevices())!;
      daemon
        ..removal = 'UNCONFIRMED'
        ..answers = false;
      expect(await app.removeDevice('iPad'), 'UNCONFIRMED');
      // The list can't be read, and the page still has the one from before: it holds there.
      expect(app.removalAsked('iPad', before), isTrue);
      // Its first read since is another than the page's.
      daemon
        ..answers = true
        ..add('Pixel', isNew: false);
      final since = (await app.loadDevices())!;
      expect(since.head, isNot(before.head));
      expect(app.removalAsked('iPad', since), isTrue);
      daemon.add('Tab', isNew: false);
      expect(app.removalAsked('iPad', (await app.loadDevices())!), isFalse);

      // The answer is its own: a list of another account's is no proof that it is done.
      daemon.members.clear();
      expect(await app.removeDevice('iPad'), 'UNCONFIRMED');
      daemon.add('iPad', isNew: false);
      expect(await app.removeDevice('iPad'), 'UNCONFIRMED');
      final head = (await app.loadDevices())!;
      expect(app.removalAsked('iPad', head), isTrue);
      app.clearDeviceNoticeStateForTest();
      expect(app.removalAsked('iPad', head), isFalse);

      // A second press that reached nobody says nothing of the first; one refused does.
      expect(await app.removeDevice('iPad'), 'UNCONFIRMED');
      daemon.removal = 'UNAVAILABLE';
      expect(await app.removeDevice('iPad'), 'UNAVAILABLE');
      expect(app.removalAsked('iPad', head), isTrue);
      daemon.removal = 'NOT_ACTIVE';
      expect(await app.removeDevice('iPad'), 'NOT_ACTIVE');
      expect(app.removalAsked('iPad', head), isFalse);

      // Answered after a sign-out: nothing of it is the next account's.
      daemon.removal = 'UNCONFIRMED';
      final late = app.removeDevice('iPad');
      app.clearDeviceNoticeStateForTest();
      await late;
      expect(app.removalAsked('iPad', head), isFalse);

      // A list that never had it proves nothing.
      daemon.removal = 'NOT_IN_LOG';
      expect(await app.removeDevice('iPad'), 'NOT_IN_LOG');
      daemon.removal = 'NOT_ACTIVE';
      expect(await app.removeDevice('iPad'), 'NOT_ACTIVE');
    },
  );

  testWidgets(
    'a removal not confirmed yet: a frozen list without the device settles nothing',
    (tester) async {
      daemon.add('iPad', isNew: false);
      final app = await open(tester);
      await openMachines(tester);
      daemon.removal = 'UNCONFIRMED';
      await selectResource(tester, 'device:iPad');
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(DesktopPill, 'Remove'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('account-device-confirm')));
      await tester.pumpAndSettle();
      final said = find.text('Asked to remove iPad. Not confirmed yet.');
      expect(said, findsWidgets);
      daemon
        ..members.clear()
        ..frozen = {'reason': 'fork'};
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(said, findsWidgets);
      daemon.frozen = null;
      app.devicesRevision++;
      app.notifyListeners();
      await tester.pumpAndSettle();
      expect(said, findsNothing);
    },
  );

  test('a computer’s record waits for a list that proves its removal, wherever that was asked', () async {
    const machineId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    daemon
      ..add('Book', isNew: false, kind: 'machine', machineId: machineId)
      ..removal = 'UNCONFIRMED';
    final app = _App(
      disk,
      SystemNotifications(
        store: DesktopNotificationStore(storage: MemoryKeyValueStore()),
        notifier: posted,
      ),
    )..api = daemon;
    addTearDown(app.dispose);
    // As its page in the History asks.
    expect(await app.removeDevice('Book', machineId: machineId), 'UNCONFIRMED');
    await app.loadDevices();
    Future<bool> waits() async {
      final page = MachineDevices(app);
      await page.load();
      final waits = page.computerRemovalAsked(machineId);
      page.dispose();
      return waits;
    }

    // The page opened again: before its list is read, while it can't be, and on a frozen one.
    expect(MachineDevices(app).computerRemovalAsked(machineId), isTrue);
    daemon.answers = false;
    expect(await waits(), isTrue);
    daemon
      ..answers = true
      ..members.clear()
      ..frozen = {'reason': 'fork'};
    expect(await waits(), isTrue);
    daemon.frozen = null;
    expect(await waits(), isFalse);
  });

  testWidgets('a new one removed here did not leave before anyone looked', (
    tester,
  ) async {
    final app = await open(tester);
    await join(tester, app, 'Pixel');
    await openMachines(tester);
    await selectResource(tester, 'device:Pixel');
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(DesktopPill, 'Remove'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('account-device-confirm')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('account-devices-history')));
    await tester.pumpAndSettle();
    expect(marks('Pixel removed by me'), isEmpty);
    expect(marks('Pixel added'), isEmpty);
  });

  testWidgets('a frozen list: said in Machines, and trusted again there', (
    tester,
  ) async {
    final app = await open(tester);
    daemon.frozen = {'reason': 'fork', 'at': 1};
    await say(tester, app, 'device_keys_changed');
    expectQuiet();
    await openMachines(tester);
    expect(find.byKey(const Key('account-devices-frozen')), findsOneWidget);
    await tester.tap(find.byKey(const Key('account-devices-review')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('account-device-confirm')));
    await tester.pumpAndSettle();
    expect(daemon.frozen, isNull);
    expect(find.byKey(const Key('account-devices-frozen')), findsNothing);
  });

  testWidgets(
    'another key holds this computer’s id: said in Machines while it lasts',
    (tester) async {
      final app = await open(tester);
      daemon
        ..add('Old install', isNew: false, kind: 'machine', machineId: _here)
        ..registered = false
        ..conflict = {
          'pub': 'Old install',
          'label': 'Old install',
          'fingerprint': 'FP·Old install',
          'addedAt': 5,
          'afterJoin': true,
        };
      await say(tester, app, 'device_conflict', daemon.conflict!);
      expectQuiet();
      await openMachines(tester);
      final line = find.byKey(const Key('account-devices-conflict'));
      expect(
        tester.widget<Text>(line).data,
        startsWith(
          'Another key took this computer’s place on your account after it joined: Old install · FP·Old install. ',
        ),
      );

      daemon.conflict = null;
      await say(tester, app, 'device_keys_changed');
      expect(line, findsNothing);
    },
  );

  testWidgets(
    'a removal the history does not have yet has a row of its own; a time no calendar has is drawn',
    (tester) async {
      const at = 9007199254740991;
      final app = await open(tester);
      daemon.add('iPad', isNew: false, at: at);
      await join(tester, app, 'Pixel');
      await remove(tester, app, 'iPad', by: 'Pixel', told: false, at: at);
      await openHistory(tester);
      expect(marks('iPad removed by Pixel'), [
        'Removed by a new device',
        'Review',
        'Got it',
      ]);
      expect(tester.takeException(), isNull);
      await tester.tap(inRow('iPad removed by Pixel', 'Got it'));
      await tester.pumpAndSettle();
      expect(find.text('iPad removed by Pixel'), findsNothing);
    },
  );

  testWidgets('It’s mine that could not be saved: still New', (tester) async {
    final app = await open(tester);
    await join(tester, app, 'iPad');
    daemon.readOnly = true;
    await openMachines(tester);
    await selectResource(tester, 'device:iPad');
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(DesktopPill, 'It’s mine'));
    await tester.pumpAndSettle();
    expect(isNew(tester, 'iPad'), isTrue);
    expect(find.byKey(const Key('account-devices-error')), findsOneWidget);

    // The same from its own page.
    await tester.tap(find.byKey(const Key('account-devices-history')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('iPad added'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('device-detail-mine')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('device-detail-error')), findsOneWidget);
    daemon.readOnly = false;
    await tester.tap(find.byKey(const Key('device-detail-mine')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('device-detail-mine')), findsNothing);
    expect(marks('iPad added'), isEmpty);
  });

  testWidgets('It’s mine pressed twice closes its own page alone', (
    tester,
  ) async {
    final app = await open(tester);
    await join(tester, app, 'iPad');
    await openHistory(tester);
    await tester.tap(find.text('iPad added'));
    await tester.pumpAndSettle();
    final mine = find.byKey(const Key('device-detail-mine'));
    final saving = daemon.saving = Completer<void>();
    await tester.tap(mine);
    await tester.pump();
    await tester.tap(mine);
    await tester.pump();
    saving.complete();
    await tester.pumpAndSettle();
    expect(mine, findsNothing);
    expect(find.text('Device history'), findsOneWidget);
  });

  testWidgets(
    'Got it that could not be saved: the flag is back, and it says so',
    (tester) async {
      final app = await open(tester);
      await join(tester, app, 'Pixel');
      await remove(tester, app, 'Pixel');
      daemon.readOnly = true;
      await openHistory(tester);
      await tester.tap(inRow('Pixel signed out', 'Got it'));
      await tester.pumpAndSettle();
      expect(marks('Pixel signed out'), ['Left before you looked', 'Got it']);
      expect(find.text('Couldn’t save that. Try again.'), findsOneWidget);
      daemon.readOnly = false;
      await tester.tap(inRow('Pixel signed out', 'Got it'));
      await tester.pumpAndSettle();
      expect(marks('Pixel signed out'), isEmpty);
      expect(find.text('Couldn’t save that. Try again.'), findsNothing);
    },
  );

  testWidgets(
    'a read that fails takes nothing off Machines, and says so; Try again reads it',
    (tester) async {
      final app = await open(tester);
      await join(tester, app, 'iPad');
      daemon.frozen = {'reason': 'fork', 'at': 1};
      await openMachines(tester);
      daemon.answers = false;
      await say(tester, app, 'device_keys_changed');
      expect(isNew(tester, 'iPad'), isTrue);
      expect(find.byKey(const Key('account-devices-frozen')), findsOneWidget);
      expect(find.byKey(const Key('account-devices-unread')), findsOneWidget);
      daemon.answers = true;
      await tester.tap(find.byKey(const Key('account-devices-retry')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('account-devices-unread')), findsNothing);
      expect(isNew(tester, 'iPad'), isTrue);
    },
  );

  testWidgets(
    'a history that cannot be read still shows the removals by a new device',
    (tester) async {
      daemon.add('iPad', isNew: false);
      final app = await open(tester);
      await join(tester, app, 'Pixel');
      await remove(tester, app, 'iPad', by: 'Pixel');
      daemon.historyAnswers = false;
      await openHistory(tester);
      expect(find.byKey(const Key('device-history-error')), findsOneWidget);
      expect(inRow('iPad removed by Pixel', 'Got it'), findsOneWidget);
      expect(inRow('iPad removed by Pixel', 'Review'), findsOneWidget);

      daemon.historyAnswers = true;
      await tester.tap(find.byKey(const Key('device-history-retry')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('device-history-error')), findsNothing);
      expect(find.text('Pixel added'), findsOneWidget);
      expect(inRow('iPad removed by Pixel', 'Got it'), findsOneWidget);

      // What is on screen stays when a later read fails, and a removal told meanwhile joins it.
      daemon.historyAnswers = false;
      await join(tester, app, 'TV');
      await remove(tester, app, 'TV', by: 'Pixel');
      expect(find.text('Pixel added'), findsOneWidget);
      expect(find.byKey(const Key('device-history-error')), findsOneWidget);
      expect(inRow('iPad removed by Pixel', 'Got it'), findsOneWidget);
      await tester.tap(inRow('TV removed by Pixel', 'Got it'));
      await tester.pumpAndSettle();
      expect(find.text('TV removed by Pixel'), findsNothing);
      expect(inRow('iPad removed by Pixel', 'Got it'), findsOneWidget);
    },
  );

  testWidgets('the history opens also when the devices were never read', (
    tester,
  ) async {
    daemon.add('iPad', isNew: false);
    final app = await open(tester);
    await join(tester, app, 'Pixel');
    await remove(tester, app, 'iPad', by: 'Pixel');
    daemon
      ..answers = false
      ..historyAnswers = false;
    await openHistory(tester);
    expect(inRow('iPad removed by Pixel', 'Got it'), findsOneWidget);
  });

  testWidgets(
    'Review while the list cannot be read does not say the device is gone',
    (tester) async {
      daemon.add('iPad', isNew: false);
      final app = await open(tester);
      await join(tester, app, 'Pixel');
      await remove(tester, app, 'iPad', by: 'Pixel');
      await openHistory(tester);
      daemon.answers = false;
      await tester.tap(inRow('iPad removed by Pixel', 'Review'));
      await tester.pumpAndSettle();
      expect(
        find.text('Couldn’t load this device. Try again.'),
        findsOneWidget,
      );
      daemon.answers = true;
      await tester.tap(find.byKey(const Key('device-detail-retry')));
      await tester.pumpAndSettle();
      expect(find.text('FP·Pixel'), findsOneWidget);
    },
  );

  testWidgets(
    'a removal or a join another computer’s frame tells of is not taken',
    (tester) async {
      const other = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      daemon.add('iPad', isNew: false);
      final app = await open(tester);
      await join(tester, app, 'Pixel');
      await remove(tester, app, 'iPad', by: 'Pixel', from: other);
      final joins = <String>[];
      final heard = app.deviceJoins.listen((d) => joins.add(d.pub));
      addTearDown(heard.cancel);
      for (final from in [other, _here]) {
        await say(tester, app, 'device_key_added', {
          'pub': 'of $from',
          'label': 'Tab',
          'kind': 'viewer',
        }, from);
      }
      expect(joins, ['of $_here']);
      await openHistory(tester);
      expect(marks('iPad removed by Pixel'), isEmpty);
    },
  );

  testWidgets('a daemon from before the history says what to do', (
    tester,
  ) async {
    daemon.noHistory = true;
    daemon.add('iPad');
    await open(tester);
    await openMachines(tester);
    expect(
      resourceSearch(tester).rows.map((row) => row.devicePub),
      contains('iPad'),
    );
    expect(
      find.byTooltip('Update Harness on this computer to see history.'),
      findsOneWidget,
    );
  });
}
