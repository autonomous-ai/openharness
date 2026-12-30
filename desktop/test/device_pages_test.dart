// What happens to the account's devices is said on their two pages, Machines and Device history, and
// nowhere else: no band over the window, no system notice. The whole window over a canned daemon,
// clicked through as a person does, and opened again as after a restart.
import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/core/models.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';
import 'package:harness/notify/system_notifications.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/machine_devices.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/widgets/desktop_chrome.dart';

import 'support/devices_app.dart' show QuietConnection;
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

  /// Whether it says how far it has read the account's list, and has not read it once.
  bool sendsHead = true, neverRead = false;

  /// The list is answered after this.
  Completer<void>? listing;

  /// The list as it was when asked for is answered after this.
  Completer<void>? lateAnswer;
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

  /// The same of one device, before [removal].
  final removals = <String, String>{};

  /// The devices asked to be removed.
  final asked = <String>[];

  /// When each device was last seen, by key.
  final lastSeen = <String, int>{};

  /// A removal is answered by nobody: this is thrown.
  Object? removalFailure;

  /// A removal is answered after this.
  Completer<void>? removing;

  /// The machine records deleted.
  final deleted = <String>[];

  /// Why a machine record can't be deleted.
  Object? deleteFailure;

  @override
  Future<void> deleteMachine({required String machineId}) async {
    if (deleteFailure case final failure?) throw failure;
    deleted.add(machineId);
  }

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
  Future<Map<String, dynamic>?> daemonDevices() async {
    await listing?.future;
    final list = _devices();
    await lateAnswer?.future;
    return list;
  }

  Map<String, dynamic>? _devices() => !answers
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
          if (sendsHead)
            'head': neverRead ? null : {'seq': _seq, 'hash': 'h$_seq'},
          'departed': [...departed],
          'conflict': conflict,
          'frozen': frozen,
          'baselineSeen': true,
          'joinedSeq': 0,
          'lastSeen': {...lastSeen},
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
    await removing?.future;
    if (removalFailure case final failure?) throw failure;
    asked.add(pub);
    if (removals[pub] ?? removal case final answer?) return answer;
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
        connectionForTest: (_) => QuietConnection(),
      );

  @override
  bool get accountDevicesReadable => true;

  /// Another number is another account.
  int generation = 0;

  @override
  int get accountGeneration => generation;

  bool _disposed = false;

  /// Also within a test whose computer came up, whose timers end with the app.
  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    super.dispose();
  }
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
          .startsWith('App · New · ');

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

  for (final refused in [true, false]) {
    testWidgets(
      'a computer let in while its page is open, ${refused ? 'refused before' : 'not dialled before'}: the page follows, and a later reconnect reads nothing',
      (tester) async {
        const id = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
        daemon.add('m2.local', kind: 'machine', machineId: id);
        daemon.members.last['waits'] = true;
        final app = await open(tester);
        const machine = Machine(
          machineId: id,
          name: 'M2',
          authMode: MachineAuthMode.remote,
        );
        app
          ..machines = [...app.machines, machine]
          ..machineStates[id] = (MachineState(machine)..nodeOnline = true);
        if (refused) app.localFailureForTest(id, 4404, 'MACHINE_SET_UP_AGAIN');
        await openMachines(tester);
        await selectResource(tester, 'machine:$id');
        await tester.pumpAndSettle();
        String detail() =>
            resourceSearch(tester).rows
                .singleWhere((row) => row.title == 'M2')
                .detail;
        const said = 'M2 needs a new sign-in';
        expect(find.text(said), findsOneWidget);
        expect(detail(), contains('Not connected · New'));
        expect(find.widgetWithText(DesktopPill, 'It’s mine'), findsNothing);

        // The daemon tells nobody that a link landed.
        daemon.members.last['waits'] = false;
        app.connectionStatusForTest(id, ConnectionStatus.connected);
        await tester.pumpAndSettle();
        expect(find.text(said), findsNothing);
        expect(detail(), isNot(contains('Not connected')));
        expect(find.text('Connected · New'), findsOneWidget);
        expect(find.widgetWithText(DesktopPill, 'It’s mine'), findsOneWidget);

        final read = app.devicesRevision;
        app.connectionStatusForTest(id, ConnectionStatus.reconnecting);
        app.connectionStatusForTest(id, ConnectionStatus.connected);
        await tester.pumpAndSettle();
        expect(app.devicesRevision, read);
        // Its timers end with its row.
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      },
    );
  }

  for (final failed in [false, true]) {
    testWidgets(
      'a computer let in while the list is being read, ${failed ? 'which then fails' : 'the first to say it waits'}: the row follows',
      (tester) async {
        const id = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
        daemon.add('m2.local', kind: 'machine', machineId: id);
        daemon.members.last['waits'] = failed;
        final app = await open(tester);
        const machine = Machine(
          machineId: id,
          name: 'M2',
          authMode: MachineAuthMode.remote,
        );
        app
          ..machines = [...app.machines, machine]
          ..machineStates[id] = (MachineState(machine)..nodeOnline = true);
        await openMachines(tester);
        String detail() =>
            resourceSearch(tester).rows
                .singleWhere((row) => row.title == 'M2')
                .detail;
        expect(detail().contains('Not connected'), failed);

        if (failed) {
          daemon
            ..members.last['waits'] = false
            ..answers = false;
          app.connectionStatusForTest(id, ConnectionStatus.connected);
          await tester.pumpAndSettle();
          expect(detail(), contains('Not connected'));
          daemon.answers = true;
          app.connectionStatusForTest(id, ConnectionStatus.reconnecting);
          app.connectionStatusForTest(id, ConnectionStatus.connected);
        } else {
          final answer = daemon.lateAnswer = Completer<void>();
          daemon.members.last['waits'] = true;
          app.devicesRevision++;
          app.notifyListeners();
          await tester.pump();
          daemon.members.last['waits'] = false;
          app.connectionStatusForTest(id, ConnectionStatus.connected);
          await tester.pump();
          daemon.lateAnswer = null;
          answer.complete();
        }
        await tester.pumpAndSettle();
        expect(detail(), isNot(contains('Not connected')));
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      },
    );
  }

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

  for (final answer in ['UNCONFIRMED', 'REFUSED'])
    testWidgets(
      'a removal not confirmed yet, $answer: said on its row until the list settles it',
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
        daemon.removal = answer;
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

  for (final leaves in [false, true]) {
    test(
      'unused apps, the list slow to read: ${leaves ? 'nothing more is asked once the account is another' : 'the refused one waits still'}',
      () async {
        for (final pub in ['Tab', 'iPad', 'Pixel']) {
          daemon
            ..add(pub, isNew: false)
            ..lastSeen[pub] = 1000;
        }
        daemon.removals['Tab'] = 'REFUSED';
        final app = _App(
          disk,
          SystemNotifications(
            store: DesktopNotificationStore(storage: MemoryKeyValueStore()),
            notifier: posted,
          ),
        )..api = daemon;
        addTearDown(app.dispose);
        final page = MachineDevices(app);
        addTearDown(page.dispose);
        page.start();
        await page.load();
        // The read that follows the first answer has the others still, and is over only after they are gone.
        final slow = daemon.lateAnswer = Completer<void>();
        final next = Completer<void>();
        if (leaves) daemon.removing = next;
        app.addListener(() {
          if (daemon.asked.isNotEmpty) daemon.removing = next;
        });
        final done = page.removeUnused((_, _, _) async => true);
        await pumpEventQueue();
        if (leaves) {
          app
            ..generation += 1
            ..clearDeviceNoticeStateForTest();
        }
        // That read alone is slow.
        daemon.lateAnswer = null;
        next.complete();
        await pumpEventQueue();
        slow.complete();
        await done;
        await page.load();
        expect(daemon.asked, leaves ? ['Tab'] : ['Tab', 'iPad', 'Pixel']);
        expect(
          page.error,
          leaves ? isNull : 'Asked to remove Tab. Not confirmed yet.',
        );
        expect(app.removalAsked('Tab', page.devices), !leaves);
      },
    );
  }

  group('unused apps, something else meanwhile:', () {
    late _App app;
    late MachineDevices page;

    setUp(() async {
      for (final pub in ['Tab', 'iPad', 'Pixel']) {
        daemon
          ..add(pub, isNew: false)
          ..lastSeen[pub] = 1000;
      }
      app = _App(
        disk,
        SystemNotifications(
          store: DesktopNotificationStore(storage: MemoryKeyValueStore()),
          notifier: posted,
        ),
      )..api = daemon;
      page = MachineDevices(app)..start();
      addTearDown(app.dispose);
      addTearDown(() => page.dispose());
      await page.load();
    });

    void anotherAccount() => app
      ..generation += 1
      ..clearDeviceNoticeStateForTest();

    test('the account changes while it is asked: nothing goes', () async {
      await page.removeUnused((_, _, _) async {
        anotherAccount();
        return true;
      });
      expect(daemon.asked, isEmpty);
      expect(page.removingUnused, isFalse);
    });

    test('nobody answers: said before the list is read again, gone with the account', () async {
      daemon.removals['Tab'] = 'UNCONFIRMED';
      final slow = Completer<void>();
      app.addListener(() {
        if (daemon.asked.isNotEmpty) daemon.lateAnswer = slow;
      });
      final done = page.removeUnused((_, _, _) async => true);
      await pumpEventQueue();
      expect(page.error, 'Asked to remove Tab. Not confirmed yet.');
      expect(page.removingUnused, isFalse);
      anotherAccount();
      slow.complete();
      await done;
      expect(page.error, isNull);
    });

    // The read that follows the first answer has the others still, and is over only after they are gone.
    Future<void> slowRead(
      Map<String, String> answers,
      void Function() meanwhile,
    ) async {
      daemon.removals.addAll(answers);
      final slow = daemon.lateAnswer = Completer<void>();
      final next = Completer<void>();
      app.addListener(() {
        if (daemon.asked.isNotEmpty) daemon.removing = next;
      });
      final done = page.removeUnused((_, _, _) async => true);
      await pumpEventQueue();
      daemon.lateAnswer = null;
      next.complete();
      await pumpEventQueue();
      expect(daemon.asked, ['Tab', 'iPad', 'Pixel']);
      expect(page.removingUnused, isFalse);
      meanwhile();
      await pumpEventQueue();
      slow.complete();
      await done;
      await pumpEventQueue();
    }

    test('two wait: both are said still', () async {
      await slowRead({'Tab': 'REFUSED', 'Pixel': 'REFUSED'}, () {});
      expect(page.error, 'Asked to remove 2 of them. Not confirmed yet.');
      for (final pub in ['Tab', 'Pixel']) {
        expect(app.removalAsked(pub, page.devices), isTrue);
      }
    });

    test('one failed, one waits: the failed one is said still', () async {
      await slowRead({'Tab': 'REFUSED', 'Pixel': 'NOT_ACTIVE'}, () {});
      expect(page.error, 'Couldn’t remove Pixel. Try again.');
      expect(app.removalAsked('Tab', page.devices), isTrue);
    });

    test('another press while the list is read: its words stay', () async {
      await slowRead({'Tab': 'REFUSED', 'Pixel': 'REFUSED'}, () {
        daemon.readOnly = true;
        unawaited(page.mine(page.byPub('Pixel')!));
      });
      expect(page.error, deviceUnsavedMessage);
      expect(app.removalAsked('Tab', page.devices), isTrue);
    });

    test(
      'another device asked to go while the list is read: that is said still',
      () async {
        daemon.add('Studio', isNew: false);
        await page.load();
        await slowRead({'Tab': 'REFUSED', 'Studio': 'REFUSED'}, () {
          unawaited(page.remove(page.byPub('Studio')!));
        });
        expect(page.error, 'Asked to remove Studio. Not confirmed yet.');
        expect(app.removalAsked('Tab', page.devices), isTrue);
      },
    );

    test('the page closed meanwhile: the next one says it waits', () async {
      final next = MachineDevices(app);
      final closed = page;
      await slowRead({'Tab': 'REFUSED'}, () {
        closed.dispose();
        page = next;
      });
      await next.load();
      expect(next.removalAsked(next.byPub('Tab')!), isTrue);
    });

    test('what another press says stays', () async {
      final next = daemon.removing = Completer<void>();
      final done = page.removeUnused((_, _, _) async => true);
      await pumpEventQueue();
      daemon.readOnly = true;
      await page.mine(page.byPub('Pixel')!);
      expect(page.error, deviceUnsavedMessage);
      next.complete();
      await done;
      expect(daemon.asked, ['Tab', 'iPad', 'Pixel']);
      expect(page.error, deviceUnsavedMessage);
    });
  });

  group('unused apps, removed at once:', () {
    Future<AppNotifier> press(
      WidgetTester tester,
      Map<String, String> answers,
    ) async {
      for (final pub in ['Tab', 'iPad', 'Pixel']) {
        daemon
          ..add(pub, isNew: false)
          ..lastSeen[pub] = 1000;
      }
      daemon.removals.addAll(answers);
      final app = await open(tester);
      await openMachines(tester);
      await tester.tap(find.byKey(const Key('account-devices-remove-unused')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('account-device-confirm')));
      await tester.pumpAndSettle();
      return app;
    }

    List<Object?> left() => [for (final m in daemon.members) m['pub']];
    List<String?> waiting(WidgetTester tester) => [
      for (final row in resourceSearch(tester).rows)
        if (row.detail.contains('Removal not confirmed yet')) row.devicePub,
    ];

    testWidgets('one refused holds up no other', (tester) async {
      final app = await press(tester, {'Tab': 'REFUSED'});
      expect(left(), ['Tab']);
      final said = find.text('Asked to remove Tab. Not confirmed yet.');
      expect(said, findsWidgets);
      expect(waiting(tester), ['Tab']);
      await remove(tester, app, 'Tab', by: 'me');
      expect(said, findsNothing);
    });

    testWidgets('two refused: how many wait is said', (tester) async {
      await press(tester, {'Tab': 'REFUSED', 'iPad': 'REFUSED'});
      expect(left(), ['Tab', 'iPad']);
      expect(
        find.text('Asked to remove 2 of them. Not confirmed yet.'),
        findsWidgets,
      );
      expect(waiting(tester), unorderedEquals(['Tab', 'iPad']));
    });

    testWidgets('no answer: the rest is not asked for', (tester) async {
      await press(tester, {'Tab': 'UNCONFIRMED'});
      expect(daemon.asked, ['Tab']);
      expect(waiting(tester), ['Tab']);
    });
  });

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

  group('Remove on a computer, before the page has read the list', () {
    const machineId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    late _App app;

    setUp(() {
      daemon.add('Book', isNew: false, kind: 'machine', machineId: machineId);
      app = _App(
        disk,
        SystemNotifications(
          store: DesktopNotificationStore(storage: MemoryKeyValueStore()),
          notifier: posted,
        ),
      )..api = daemon;
      const machine = Machine(
        machineId: machineId,
        name: 'Book',
        authMode: MachineAuthMode.remote,
      );
      app
        ..machines = [machine]
        ..machineStates[machineId] = MachineState(machine);
      addTearDown(app.dispose);
    });

    Future<(String?, String?)> press() async {
      final page = MachineDevices(app);
      final said = await page.removeComputer(
        machineId: machineId,
        name: 'Book',
      );
      final error = page.error;
      page.dispose();
      return (said, error);
    }

    test('its key goes first, then its record', () async {
      expect(await press(), (null, null));
      expect(daemon.members, isEmpty);
      expect(daemon.deleted, [machineId]);
    });

    const unread = 'Couldn’t read your devices. Nothing was removed.';
    for (final (name, broken, said) in [
      ('can’t be read', () => daemon.answers = false, unread),
      (
        'the daemon has not read once',
        () {
          daemon
            ..neverRead = true
            ..members.clear();
        },
        unread,
      ),
      (
        'is frozen, without its key',
        () {
          daemon
            ..frozen = {'reason': 'fork'}
            ..members.clear();
        },
        'Your device list needs a review. Nothing was removed.',
      ),
    ]) {
      for (final readBefore in [false, true]) {
        test(
          'a list that $name${readBefore ? ', read well before' : ''}: nothing is removed, and it is said',
          () async {
            final page = MachineDevices(app);
            addTearDown(page.dispose);
            if (readBefore) await page.load();
            broken();
            final kept = [...daemon.members];
            expect(
              await page.removeComputer(machineId: machineId, name: 'Book'),
              said,
            );
            expect(daemon.members, kept);
            expect(daemon.deleted, isEmpty);
          },
        );
      }
    }

    test(
      'a frozen list with its key: the daemon is asked, as before',
      () async {
        daemon
          ..frozen = {'reason': 'fork'}
          ..removal = 'REFUSED';
        expect(await press(), (
          null,
          'Asked to remove Book. Not confirmed yet.',
        ));
        expect(daemon.deleted, isEmpty);
      },
    );

    test('an older daemon that says no head: as before', () async {
      daemon.sendsHead = false;
      expect(await press(), (null, null));
      expect(daemon.members, isEmpty);
      expect(daemon.deleted, [machineId]);
    });

    test('a key that joined after the page read the list goes first', () async {
      final [book] = [...daemon.members];
      daemon.members.clear();
      final page = MachineDevices(app);
      addTearDown(page.dispose);
      await page.load();
      expect(page.forMachine(machineId), isNull);
      // Asked while a read from before it joined is still under way.
      daemon.listing = Completer<void>();
      final before = page.load();
      final pressed = page.removeComputer(machineId: machineId, name: 'Book');
      daemon.members.add(book);
      daemon.listing!.complete();
      expect(await pressed, isNull);
      await before;
      expect(daemon.members, isEmpty);
      expect(daemon.deleted, [machineId]);
    });

    test('the page left while the list is read: it still goes', () async {
      daemon.listing = Completer<void>();
      final page = MachineDevices(app);
      final pressed = page.removeComputer(machineId: machineId, name: 'Book');
      page.dispose();
      daemon.listing!.complete();
      expect(await pressed, isNull);
      expect(daemon.members, isEmpty);
      expect(daemon.deleted, [machineId]);
    });

    test('pressed once the page has gone: the list is read anew too', () async {
      final page = MachineDevices(app);
      await page.load();
      page.dispose();
      daemon.answers = false;
      expect(
        await page.removeComputer(machineId: machineId, name: 'Book'),
        unread,
      );
      expect(daemon.deleted, isEmpty);
      expect(daemon.members, hasLength(1));
    });

    test('this computer is never removed, whoever asks', () async {
      const refused = 'Book is this computer. Nothing was removed.';
      app.ownDaemonMachineIdForTest(machineId);
      expect((await press()).$1, refused);
      // By the list's own word alone, before the daemon is found.
      app.ownDaemonMachineIdForTest(null);
      daemon.registered = false;
      final [book] = daemon.members;
      book['self'] = true;
      expect((await press()).$1, refused);
      // Another key in its place, as its daemon says.
      book['self'] = false;
      daemon.conflict = {
        'pub': 'Book',
        'label': 'Book',
        'fingerprint': 'FP·Book',
        'addedAt': 1000,
        'afterJoin': false,
      };
      expect((await press()).$1, refused);
      expect(daemon.members, hasLength(1));
      expect(daemon.deleted, isEmpty);
    });

    test(
      'its removal is not told as unconfirmed while its answer is on its way',
      () async {
        daemon
          ..removal = 'UNCONFIRMED'
          ..removing = Completer<void>();
        final page = MachineDevices(app);
        addTearDown(page.dispose);
        await page.load();
        final pressed = press();
        await pumpEventQueue();
        final device = page.forMachine(machineId)!;
        expect(page.detail(device), isNot(contains('not confirmed')));
        expect(page.computerRemovalAsked(machineId), isFalse);
        daemon.removing!.complete();
        await pressed;
        expect(page.detail(device), contains('Removal not confirmed yet'));
        expect(page.computerRemovalAsked(machineId), isTrue);
      },
    );

    test('its record waits for a removal still under way', () async {
      daemon
        ..removal = 'UNCONFIRMED'
        ..removing = Completer<void>();
      final first = press();
      await pumpEventQueue();
      // Off a frozen list, which proves nothing of it.
      final members = [...daemon.members];
      daemon
        ..members.clear()
        ..frozen = {'reason': 'fork'};
      const said = 'Asked to remove Book. Not confirmed yet.';
      expect(await press(), (null, said));
      expect(daemon.deleted, isEmpty);
      daemon
        ..members.addAll(members)
        ..frozen = null;
      daemon.removing!.complete();
      expect(await first, (null, said));
      expect(daemon.deleted, isEmpty);
    });

    const removed = 'Book was removed from your account.';
    String? line() => app.whyNotOpened(machineId, device: null)?.line;

    test(
      'a delete that fails says no more than that; the log its kind',
      () async {
        final previous = appLog;
        final log = LogStream();
        appLog = StreamAppLog(log);
        addTearDown(() => appLog = previous);
        const said = 'Couldn’t remove Book. Try again.';
        daemon.removal = 'NOT_ACTIVE';
        expect(await press(), (said, said));
        daemon.removal = 'Book at home';
        expect(await press(), (said, said));
        // Not removed: nothing says so.
        expect(line(), isNull);
        daemon
          ..removal = null
          ..deleteFailure = ApiException('Harness answered 500.', status: 500);
        expect(await press(), (said, said));
        expect(line(), removed);
        // Nobody answered: its key stays.
        daemon
          ..removalFailure = DioException.receiveTimeout(
            timeout: const Duration(seconds: 5),
            requestOptions: RequestOptions(path: '/devices/Book'),
          )
          ..add('Book', isNew: false, kind: 'machine', machineId: machineId);
        expect(await press(), (said, said));
        daemon.removalFailure = ApiException('Book answered', status: 503);
        expect(await press(), (said, said));
        final lines = log.entries.map((e) => e.message).join('\n');
        expect(lines, contains('NOT_ACTIVE'));
        expect(lines, contains('500'));
        expect(lines, contains('Removing a device failed: receiveTimeout'));
        expect(lines, contains('Removing a device failed: 503'));
        for (final private in ['Book', machineId, 'answered']) {
          expect(lines, isNot(contains(private)));
        }
      },
    );

    test(
      'its record stays: removed, until a key of it is on the list again',
      () async {
        daemon.deleteFailure = ApiException('no', status: 500);
        final [book] = [...daemon.members];
        // Read before the removal, and answered after it.
        final late = Completer<void>();
        daemon.lateAnswer = late;
        final before = app.loadDevices();
        await pumpEventQueue();
        daemon.lateAnswer = null;
        await press();
        expect(line(), removed);
        late.complete();
        await before;
        app.localFailureForTest(machineId, 4404, 'MACHINE_SET_UP_AGAIN');
        expect(line(), removed);
        daemon.members.add({...book, 'pub': 'Book again'});
        await app.loadDevices();
        app.localFailureForTest(machineId, 4404, 'MACHINE_SET_UP_AGAIN');
        expect(line(), 'Book needs a new sign-in');
      },
    );

    test('one confirmed later is ours as well', () async {
      app.localFailureForTest(machineId, 4404, 'MACHINE_SET_UP_AGAIN');
      daemon.removal = 'UNCONFIRMED';
      await press();
      expect(line(), 'Book needs a new sign-in');
      daemon.members.clear();
      daemon.frozen = {'reason': 'fork'};
      await app.loadDevices();
      expect(line(), 'Book needs a new sign-in');
      daemon.frozen = null;
      await app.loadDevices();
      expect(line(), removed);
      expect(app.computersAsked, isEmpty);
    });

    group('its removal not confirmed, then its key is off the list:', () {
      late MachineState machine;

      setUp(() async {
        machine = app.stateOf(machineId)!;
        daemon.removal = 'UNCONFIRMED';
        expect(
          await app.removeDevice('Book', machineId: machineId),
          'UNCONFIRMED',
        );
        await app.loadDevices();
      });

      test('taken as asked, it is the removed one', () async {
        daemon.take('Book', by: 'me');
        await app.loadDevices();
        expect(line(), removed);
        expect(app.computersAsked, isEmpty);
      });

      test('still open, it is that only once it has closed', () async {
        machine.connectionStatus = ConnectionStatus.connected;
        daemon.take('Book', by: 'me');
        await app.loadDevices();
        expect(machine.needsLink, isFalse);
        machine.connectionStatus = ConnectionStatus.disconnected;
        await app.loadDevices();
        expect(line(), removed);
      });

      for (final (name, connected, isNew) in [
        ('connected', true, false),
        ('not dialled yet', false, false),
        ('new', false, true),
      ]) {
        test('back under a new key, $name: nothing is said of it', () async {
          if (connected) machine.connectionStatus = ConnectionStatus.connected;
          daemon
            ..take('Book', by: 'me')
            ..add(
              'Book again',
              isNew: isNew,
              kind: 'machine',
              machineId: machineId,
            );
          await app.loadDevices();
          expect(machine.removedHere, isFalse);
          expect(machine.needsLink, isFalse);
          expect(line(), isNull);
          expect(app.computersAsked, isEmpty);
        });
      }

      test('after another change the ask is over: a removal by someone else is theirs', () async {
        daemon.add('Tab', isNew: false);
        await app.loadDevices();
        expect(app.computersAsked, isEmpty);
        daemon.take('Book', by: 'Tab');
        await app.loadDevices();
        expect(machine.removedHere, isFalse);
        expect(machine.needsLink, isFalse);
      });

      test('it is this computer: never', () async {
        app.ownDaemonMachineIdForTest(machineId);
        daemon.take('Book', by: 'me');
        await app.loadDevices();
        expect(machine.removedHere, isFalse);
        expect(machine.needsLink, isFalse);
        expect(app.computersAsked, isEmpty);
      });
    });

    test('its record gone when the answer comes: done', () async {
      // Not there any more, as the account says.
      daemon.deleteFailure = ApiException('Not found', status: 404);
      expect(await press(), (null, null));
      expect(app.stateOf(machineId), isNull);
    });

    test('off the list of machines while its key goes: done', () async {
      daemon.removing = Completer<void>();
      final pressed = press();
      await pumpEventQueue();
      app.machineStates.remove(machineId);
      daemon.removing!.complete();
      expect(await pressed, (null, null));
      expect(daemon.deleted, isEmpty);
    });

    for (final kept in [false, true]) {
      test(
        'another account while its key goes: not done, nor marked there (on it as well: $kept)',
        () async {
          daemon.removing = Completer<void>();
          final pressed = press();
          await pumpEventQueue();
          app.generation++;
          if (!kept) app.machineStates.remove(machineId);
          daemon.removing!.complete();
          expect((await pressed).$1, 'Couldn’t remove Book. Try again.');
          expect(daemon.deleted, isEmpty);
          expect(app.stateOf(machineId)?.removedHere, kept ? isFalse : isNull);
        },
      );
    }

    for (final kept in [false, true]) {
      test(
        'another account while the list is read: nothing is asked of it (on it as well: $kept)',
        () async {
          daemon.listing = Completer<void>();
          final pressed = press();
          await pumpEventQueue();
          app.generation++;
          if (!kept) {
            app.machineStates.remove(machineId);
            daemon.members.removeWhere((m) => m['machineId'] == machineId);
          }
          daemon.listing!.complete();
          expect((await pressed).$1, 'Couldn’t remove Book. Try again.');
          expect(app.computersAsked, isEmpty);
          expect(daemon.deleted, isEmpty);
          if (kept) {
            expect(
              daemon.members.where((m) => m['machineId'] == machineId),
              hasLength(1),
            );
          }
        },
      );
    }

    test('a failure goes once the computer lets this one in', () async {
      const said = 'Couldn’t remove Book. Try again.';
      final page = MachineDevices(app)..start();
      addTearDown(page.dispose);
      daemon.removal = 'NOT_ACTIVE';
      Future<void> fail() async {
        await page.removeComputer(machineId: machineId, name: 'Book');
        expect(page.error, said);
      }

      // One that was never shut: nothing to wait for.
      await fail();
      app.notifyListeners();
      expect(page.error, said);
      app.localFailureForTest(machineId, 4404, 'MACHINE_SET_UP_AGAIN');
      expect(page.error, said);

      await fail();
      app.notifyListeners();
      expect(page.error, said);
      app.stateOf(machineId)!.needsLink = false;
      app.notifyListeners();
      expect(page.error, isNull);
    });

    test('one that asked nobody leaves no note', () async {
      daemon.removal = 'UNAVAILABLE';
      expect((await press()).$1, 'Couldn’t remove Book. Try again.');
      expect(app.computersAsked, isEmpty);
      // An earlier one's stays.
      daemon.removal = 'UNCONFIRMED';
      await press();
      daemon.removal = 'UNAVAILABLE';
      await press();
      expect(app.computersAsked, {machineId: 'Book'});
      expect(app.removalAsked('Book', null), isTrue);
    });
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
